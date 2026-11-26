// 6.2 Vista a artifact: un HTML de Vista enlazado a un artifact de Claude, solo de ida.
// claude -p no tiene la herramienta Artifact, así que publica la sesión interactiva que hizo el
// archivo: el asistente le manda el pedido (como una receta, 3.4) y ella contesta por el inbox
// HTTP con el campo "artifact". El enlace vive en data/artifacts.json.
//
// La bandera "dirty" se prende por el vigía de archivos o por los "files" de una respuesta, y queda
// solo si el hash actual difiere del publicado. En modo auto, un tick cada 2 minutos publica lo
// sucio que lleva 2 minutos quieto; sin bandera el tick no hace nada (ni lee archivos).
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";
import { ALLOWED_ROOTS, inside } from "./opensession.mjs";
import { resolveAbsolute } from "./view.mjs";
import { replyInstruction } from "./agentinbox.mjs";

const win = path.win32;
export const ARTIFACTS_FILE = "artifacts.json";
export const ARTIFACT_MODES = ["auto", "manual"];
export const DEFAULT_SYNC_MODE = "auto";
// Quieto este tiempo después del último cambio antes de publicar solo (un guardado son varias escrituras).
export const ARTIFACT_QUIET_MS = 2 * 60 * 1000;
// Cada cuánto mira el tick automático.
export const ARTIFACT_TICK_MS = 2 * 60 * 1000;
// Un pedido sin respuesta en este tiempo vence: pasa a error y se puede volver a pedir.
export const ARTIFACT_PENDING_TIMEOUT_MS = 20 * 60 * 1000;
// Tope de recursos relativos por página (CSS, imágenes, scripts).
export const ARTIFACT_RESOURCES_MAX = 50;
export const ARTIFACT_STATUSES = ["published", "conflict", "error", "no-session"];

// ---------- recursos relativos y hash ----------
const TAG_RE = /<(link|script|img|source|video|audio|image|use|input|embed|track)\b[^>]*>/gi;
const ATTR_RE = /\b(href|src|poster|srcset|xlink:href)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+))/gi;
const CSS_URL_RE = /url\(\s*(?:"([^"]*)"|'([^']*)'|([^)"'\s]+))\s*\)/gi;
const CSS_IMPORT_RE = /@import\s+(?:"([^"]*)"|'([^']*)')/gi;

/** Una referencia relativa usable: sin esquema (http:, data:), sin '//', sin '/' inicial ni '#'. Sin ?query ni #hash. */
function relRef(ref) {
  let s = String(ref || "").trim();
  if (!s || s.startsWith("#") || s.startsWith("/") || s.startsWith("\\") || /^[a-z][a-z0-9+.-]*:/i.test(s)) return null;
  s = s.replace(/[?#].*$/, "");
  if (!s) return null;
  try { s = decodeURIComponent(s); } catch { return null; }
  return s;
}
function refsOfHtml(html) {
  const out = [];
  for (const tag of html.match(TAG_RE) || []) {
    for (const m of tag.matchAll(ATTR_RE)) {
      const v = m[2] ?? m[3] ?? m[4] ?? "";
      if (m[1].toLowerCase() === "srcset") out.push(...v.split(",").map((x) => x.trim().split(/\s+/)[0]));
      else out.push(v);
    }
  }
  return [...out, ...refsOfCss(html)];
}
function refsOfCss(css) {
  const out = [];
  for (const m of css.matchAll(CSS_URL_RE)) out.push(m[1] ?? m[2] ?? m[3]);
  for (const m of css.matchAll(CSS_IMPORT_RE)) out.push(m[1] ?? m[2]);
  return out;
}

/**
 * Los recursos relativos de un HTML que van con la página: los de sus etiquetas y url(), y los
 * url() e @import de sus CSS (un nivel). Solo dentro de la carpeta del HTML (así la ruta publicada
 * es relativa sin '..') y con la misma regla de Vista (raíces, realpath, tipo servido).
 * Devuelve { resources: [{ rel, file }], missing: [rel] } ordenado por rel.
 */
export function artifactResources(htmlFile, { roots = ALLOWED_ROOTS, readFile = readFileSync, html = null } = {}) {
  const page = resolveAbsolute(htmlFile, { roots });
  if (page.status !== 200) return { resources: [], missing: [] };
  const dir = win.dirname(page.file);
  const found = new Map(), missing = new Set();
  const add = (fromDir, ref, depth) => {
    const r = relRef(ref);
    if (!r || found.size >= ARTIFACT_RESOURCES_MAX) return;
    const full = win.resolve(fromDir, r);
    if (!inside(full, dir) || full.toLowerCase() === page.file.toLowerCase()) return;
    const rel = win.relative(dir, full).replace(/\\/g, "/");
    if (!rel || found.has(rel.toLowerCase())) return;
    const res = resolveAbsolute(full, { roots });
    if (res.status !== 200 || !inside(res.file, dir)) { if (res.status === 404) missing.add(rel); return; }
    found.set(rel.toLowerCase(), { rel, file: res.file });
    if (depth === 0 && /\.css$/i.test(res.file)) {
      let css = "";
      try { css = String(readFile(res.file, "utf8")); } catch { css = ""; }
      for (const x of refsOfCss(css)) add(win.dirname(res.file), x, 1);
    }
  };
  let src = html;
  if (src === null) { try { src = String(readFile(page.file, "utf8")); } catch { src = ""; } }
  for (const ref of refsOfHtml(src)) add(dir, ref, 0);
  const resources = [...found.values()].sort((a, b) => (a.rel < b.rel ? -1 : a.rel > b.rel ? 1 : 0));
  return { resources, missing: [...missing].sort() };
}

const sha = (buf) => createHash("sha256").update(buf).digest("hex");
/**
 * sha256 del HTML y de sus recursos relativos (cada uno con su ruta). Un recurso que falta suma
 * una marca, así crearlo después cambia el hash. { hash: null } si el HTML no se puede leer.
 */
export function artifactHash(htmlFile, { roots = ALLOWED_ROOTS, readFile = readFileSync } = {}) {
  const page = resolveAbsolute(htmlFile, { roots });
  if (page.status !== 200) return { hash: null, resources: [] };
  let html;
  try { html = readFile(page.file); } catch { return { hash: null, resources: [] }; }
  const { resources, missing } = artifactResources(page.file, { roots, readFile, html: String(html) });
  const h = createHash("sha256").update("html\0").update(html);
  for (const r of resources) {
    let part;
    try { part = sha(readFile(r.file)); } catch { part = "unreadable"; }
    h.update(`\0${r.rel}\0${part}`);
  }
  for (const m of missing) h.update(`\0missing:${m}`);
  return { hash: h.digest("hex"), resources };
}

// ---------- el pedido a la sesión dueña ----------
/**
 * Lo que la sesión que hizo el archivo tiene que hacer: publicarlo con Artifact y sus recursos en
 * files; la primera vez sin url, después con la guardada; nunca force; apagar el watch apenas
 * publica; contestar por el inbox HTTP con el campo artifact (por SendMessage se perdería).
 */
export function artifactRequestText({ file, resources = [], url = null, convId }) {
  const res = resources.length
    ? [`Recursos relativos que van con la página, en "files" (ruta publicada <- archivo local):`, ...resources.map((r) => `- ${r.rel} <- ${r.file}`)]
    : ["Recursos relativos: ninguno."];
  const example = { path: file, url: "<url del artifact>", status: "published", detail: "" };
  return [
    "Publicá este archivo como artifact de Claude con la herramienta Artifact (action publish):",
    `Delegá esta publicación en tu subagente implementer (modelo sonnet). Si no lo tenés o no tiene la herramienta Artifact, publicala vos.`,
    `Archivo: ${file}`,
    ...res,
    url
      ? `Ya está publicado en ${url}: publicalo con url "${url}" para actualizar ese mismo artifact.`
      : "Es la primera vez: publicalo sin url (artifact nuevo y privado).",
    `Nunca uses force. Si Artifact rechaza la publicación porque hay una versión más nueva en claude.ai, no la pises: contestame con status "conflict" y contá en detail qué pasó.`,
    `Apenas publiques, apagá el watch que abre la publicación: ArtifactComments con action "watch", on: false y la url del artifact.`,
    `Contestame por el inbox HTTP de abajo (no por SendMessage) sumando el campo "artifact": ${JSON.stringify(example)}`,
    `status es "published", "conflict" o "error"; en conflict o error poné en detail qué pasó.`,
    `Este archivo queda enlazado al artifact: si más adelante lo cambiás (o su CSS o sus imágenes), sumalo en "files" de tu respuesta para que se vuelva a publicar.`,
    replyInstruction(convId, null),
  ].join("\n");
}

// ---------- data/artifacts.json ----------
const isObj = (v) => v !== null && typeof v === "object" && !Array.isArray(v);
const num = (v) => (typeof v === "number" && Number.isFinite(v) ? v : null);
const strOrNull = (v) => (typeof v === "string" && v.trim() ? v.trim() : null);
const isAbs = (p) => typeof p === "string" && /^[a-zA-Z]:[\\/]/.test(p) && !/[\x00-\x1f]/.test(p);
const httpsUrl = (u) => { try { return typeof u === "string" && new URL(u).protocol === "https:" ? u : null; } catch { return null; } };
const keyOf = (p) => win.resolve(String(p || "")).toLowerCase();

/** El documento tal cual se guarda: { version: 1, links: [...] }. Lo roto se descarta; lo que falta va por defecto. */
export function validateArtifactsDoc(raw) {
  const links = [], seen = new Set();
  for (const l of isObj(raw) && Array.isArray(raw.links) ? raw.links : []) {
    if (!isObj(l) || !isAbs(l.path) || !strOrNull(l.session)) continue;
    const k = keyOf(l.path);
    if (seen.has(k)) continue;
    seen.add(k);
    const pending = isObj(l.pending) && num(l.pending.at) !== null && strOrNull(l.pending.hash) ? { at: l.pending.at, hash: l.pending.hash } : null;
    links.push({
      path: win.resolve(l.path), session: strOrNull(l.session), project: strOrNull(l.project),
      url: httpsUrl(l.url), mode: ARTIFACT_MODES.includes(l.mode) ? l.mode : DEFAULT_SYNC_MODE,
      publishedHash: strOrNull(l.publishedHash), currentHash: strOrNull(l.currentHash), dirty: l.dirty === true,
      lastChange: num(l.lastChange), lastPublishedAt: num(l.lastPublishedAt),
      status: ARTIFACT_STATUSES.includes(l.status) ? l.status : null, statusAt: num(l.statusAt), detail: strOrNull(l.detail),
      pending,
    });
  }
  return { version: 1, links };
}

// ---------- el motor ----------
const NO_REPLY = `La sesión no contestó en ${Math.round(ARTIFACT_PENDING_TIMEOUT_MS / 60000)} minutos.`;
const MISSING = "El archivo ya no existe o no se puede leer.";

/**
 * Todo inyectado: load/save del documento, computeHash(ruta) -> { hash, resources },
 * send({ link, text }) -> { ok } | { ok: false, busy?, error }, ownerAlive(sesión), now() en ms,
 * watch(archivo, cb) -> dejar de mirar, onChange() después de cada escritura (para avisar a la UI).
 */
export function createArtifactSync({
  load, save, computeHash, send, ownerAlive, now = Date.now, watch = null, onChange = () => {},
  requestText = (link, resources) => artifactRequestText({ file: link.path, resources, url: link.url, convId: null }),
}) {
  let doc = { version: 1, links: [] };
  const watching = new Map(); // ruta -> { sig, offs }
  const find = (p) => doc.links.find((l) => keyOf(l.path) === keyOf(p)) || null;
  const persist = async () => { await save(doc); try { onChange(); } catch { /* un aviso roto no frena */ } };

  /** Mira el HTML y sus recursos; solo rearma si cambió la lista. */
  function rewatch(link, resources) {
    if (!watch) return;
    const files = [link.path, ...resources.map((r) => r.file)];
    const sig = files.map((f) => f.toLowerCase()).join("|");
    const k = keyOf(link.path);
    const old = watching.get(k);
    if (old && old.sig === sig) return;
    const offs = files.map((f) => watch(f, () => fileChanged(link.path).catch(() => false)));
    if (old) for (const off of old.offs) { try { off(); } catch { /* ya cerrado */ } }
    watching.set(k, { sig, offs });
  }
  function hashOf(link) {
    const h = computeHash(link.path) || { hash: null, resources: [] };
    rewatch(link, h.resources || []);
    return h;
  }

  async function init() {
    doc = validateArtifactsDoc(await load());
    let changed = false;
    for (const link of doc.links) {
      const h = hashOf(link);
      if (h.hash !== link.currentHash) {
        link.currentHash = h.hash;
        link.lastChange = now();
        link.dirty = link.currentHash !== link.publishedHash;
        changed = true;
      }
    }
    if (changed) await persist();
  }

  /** Cambió el archivo (o un recurso): la bandera queda solo si el hash difiere del publicado. */
  async function fileChanged(p) {
    const link = find(p);
    if (!link) return false;
    const h = hashOf(link);
    if (h.hash === link.currentHash) return false;
    link.currentHash = h.hash;
    link.lastChange = now();
    link.dirty = link.currentHash !== link.publishedHash;
    await persist();
    return true;
  }

  async function sendNow(link, { auto = false } = {}) {
    if (link.pending) return { ok: false, reason: "pending", link: { ...link } };
    if (!(await ownerAlive(link.session))) {
      Object.assign(link, { status: "no-session", statusAt: now(), detail: null });
      await persist();
      return { ok: false, reason: "no-session", link: { ...link } };
    }
    const h = hashOf(link);
    if (!h.hash) {
      Object.assign(link, { status: "error", statusAt: now(), detail: MISSING });
      await persist();
      return { ok: false, reason: "missing", link: { ...link } };
    }
    const moved = h.hash !== link.currentHash;
    if (moved) { link.currentHash = h.hash; link.lastChange = now(); }
    link.dirty = link.currentHash !== link.publishedHash;
    // Solo: si cambió algo que el vigía no vio todavía, espera a que quede quieto.
    if (auto && (moved || !link.dirty)) { await persist(); return { ok: false, reason: moved ? "changed" : "clean", link: { ...link } }; }
    const at = now();
    link.pending = { at, hash: h.hash };
    await persist();
    let text;
    try { text = await requestText({ ...link }, h.resources || []); } catch (e) { link.pending = null; Object.assign(link, { status: "error", statusAt: now(), detail: String((e && e.message) || e) }); await persist(); return { ok: false, reason: "error", link: { ...link } }; }
    const sending = (async () => {
      let r;
      try { r = await send({ link: { ...link }, text }); } catch (e) { r = { ok: false, error: String((e && e.message) || e) }; }
      const cur = find(link.path);
      if (!cur || !cur.pending || cur.pending.at !== at || (r && r.ok)) return;
      cur.pending = null;
      // Ocupado (el chat tiene otra respuesta en curso): no es un error, el tick siguiente reintenta.
      if (!(r && r.busy)) Object.assign(cur, { status: "error", statusAt: now(), detail: (r && r.error) || "No se pudo mandar el pedido." });
      await persist();
    })();
    return { ok: true, link: { ...link }, sending };
  }

  return {
    init,
    fileChanged,
    list: () => doc.links.map((l) => ({ ...l })),
    get: (p) => { const l = find(p); return l ? { ...l } : null; },

    /** "Publicar como artifact": crea el enlace (si no está) y le manda el pedido a la sesión dueña. */
    async publish(p, session, { project = null } = {}) {
      let link = find(p);
      if (!link) {
        link = validateArtifactsDoc({ links: [{ path: p, session, project }] }).links[0];
        if (!link) return { ok: false, reason: "invalid" };
        doc.links.push(link);
      } else if (strOrNull(session)) {
        link.session = session.trim();
        if (project) link.project = project;
      }
      return sendNow(link, { auto: false });
    },

    /** "Sincronizar ahora": manda aunque esté en manual, en conflicto o en modo ahorro. */
    async syncNow(p) {
      const link = find(p);
      if (!link) return { ok: false, reason: "not-linked" };
      return sendNow(link, { auto: false });
    },

    async setMode(p, mode) {
      const link = find(p);
      if (!link) return { ok: false, reason: "not-linked" };
      if (!ARTIFACT_MODES.includes(mode)) return { ok: false, reason: "invalid-mode" };
      if (link.mode !== mode) { link.mode = mode; await persist(); }
      return { ok: true, link: { ...link } };
    },

    /**
     * Una respuesta del inbox: el campo artifact cierra el pedido; files con una ruta enlazada prende
     * la bandera. onlyPending: la respuesta repite una anterior (el inbox la descarta por duplicada),
     * así que solo cuenta si cierra un pedido en curso.
     */
    async onReply(reply, { onlyPending = false } = {}) {
      const a = reply && reply.artifact;
      const link = a && a.path ? find(a.path) : null;
      if (link && (!onlyPending || link.pending)) {
        const t = now();
        if (a.status === "published") {
          link.url = httpsUrl(a.url) || link.url;
          link.publishedHash = (link.pending && link.pending.hash) || link.currentHash;
          link.dirty = link.currentHash !== link.publishedHash;
          Object.assign(link, { pending: null, status: "published", statusAt: t, lastPublishedAt: t, detail: null });
        } else if (a.status === "conflict" || a.status === "error") {
          if (httpsUrl(a.url) && !link.url) link.url = httpsUrl(a.url);
          Object.assign(link, { pending: null, status: a.status, statusAt: t, detail: strOrNull(a.detail) });
        }
        await persist();
      }
      if (onlyPending) return;
      for (const f of (reply && Array.isArray(reply.files) ? reply.files : [])) if (find(f)) await fileChanged(f);
    },

    /**
     * El tick automático. Vence los pedidos sin respuesta; publica lo sucio en modo auto que ya
     * tiene url, lleva ARTIFACT_QUIET_MS quieto y no está en conflicto (ni en error sin un cambio
     * nuevo). Con el trabajo de fondo cortado (modo ahorro) no publica: lo devuelve en held.
     */
    async tick({ backgroundAllowed = true } = {}) {
      const t = now();
      const out = { sent: [], held: [], sending: [] };
      let changed = false;
      for (const link of doc.links) {
        if (link.pending) {
          if (t - link.pending.at > ARTIFACT_PENDING_TIMEOUT_MS) {
            Object.assign(link, { pending: null, status: "error", statusAt: t, detail: NO_REPLY });
            changed = true;
          }
          continue;
        }
        if (!link.dirty || link.mode !== "auto" || !link.url || link.status === "conflict") continue;
        if (link.status === "error" && !((link.lastChange || 0) > (link.statusAt || 0))) continue;
        if (t - (link.lastChange || 0) < ARTIFACT_QUIET_MS) continue;
        if (!backgroundAllowed) { out.held.push(link.path); continue; }
        const r = await sendNow(link, { auto: true });
        if (r.ok) { out.sent.push(link.path); out.sending.push(r.sending); }
      }
      if (changed) await persist();
      return out;
    },
  };
}
