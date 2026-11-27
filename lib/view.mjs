// Vista (6.1): ver lo que hacen las sesiones (HTML con su CSS e imágenes, SVG, imágenes, PDF,
// Markdown y video) sin salir del asistente y sin gastar Claude. Solo archivos dentro de
// workspace.roots, resueltos con realpath (symlinks y junctions incluidos).
//
// La URL lleva la carpeta: /api/view/<raíz>/<ruta relativa>. El plan decía /api/view?path=...,
// pero así un <link href="style.css"> del HTML se resuelve contra /api/ y pide /api/style.css:
// la query no forma parte de la base de las URLs relativas. Con la carpeta en la ruta, el CSS y
// las imágenes relativas caen en /api/view/<raíz>/<carpeta>/style.css y cargan solos.
//
// Lo puro arriba (con fs inyectable); el vigía de cambios abajo.
import { realpathSync, statSync, readdirSync, watch as fsWatch } from "node:fs";
import path from "node:path";
import { ALLOWED_ROOTS, inside, inRoots } from "./opensession.mjs";
import { replyInstruction } from "./agentinbox.mjs";
import { quoteClipboard } from "../public/md.js";

const win = path.win32;
export const VIEW_PREFIX = "/api/view/";
export const VIEW_WATCH_PREFIX = "/api/vista/watch/";
// Espera después del último cambio antes de avisar: un guardado suele ser varias escrituras.
export const VIEW_RELOAD_DEBOUNCE_MS = 250;
// Tope de archivos por sesión en la lista de hoy, y de archivos sacados de una carpeta nueva.
export const VIEW_GROUP_MAX = 50;
export const VIEW_SCAN_MAX = 50;
export const VIEW_SCAN_DEPTH = 3;

// Lo que Vista lista (kind) y lo que sirve (type). Los recursos de un HTML (CSS, JS, fuentes) se
// sirven para que la página cargue, pero no se listan. Cualquier otra extensión: 403.
const TYPES = {
  html: ["html", "text/html; charset=utf-8"], htm: ["html", "text/html; charset=utf-8"],
  svg: ["svg", "image/svg+xml"],
  png: ["image", "image/png"], jpg: ["image", "image/jpeg"], jpeg: ["image", "image/jpeg"], gif: ["image", "image/gif"],
  pdf: ["pdf", "application/pdf"],
  md: ["md", "text/html; charset=utf-8"], // se sirve renderizado a HTML escapado
  mp4: ["video", "video/mp4"], webm: ["video", "video/webm"],
  css: [null, "text/css; charset=utf-8"], js: [null, "text/javascript; charset=utf-8"], mjs: [null, "text/javascript; charset=utf-8"],
  json: [null, "application/json; charset=utf-8"], txt: [null, "text/plain; charset=utf-8"],
  webp: [null, "image/webp"], ico: [null, "image/x-icon"],
  woff: [null, "font/woff"], woff2: [null, "font/woff2"], ttf: [null, "font/ttf"], otf: [null, "font/otf"],
};
// "Ver código": estos se pueden pedir como texto plano (?raw=1).
const TEXT = new Set(["html", "htm", "svg", "md", "css", "js", "mjs", "json", "txt"]);

const extOf = (file) => win.extname(String(file || "")).slice(1).toLowerCase();
/** Qué es para Vista: html, svg, image, pdf, md, video; null si no se lista. */
export const viewKind = (file) => (TYPES[extOf(file)] || [null])[0];
/** Content-Type por extensión; raw: el texto plano de un archivo de texto. null: no se sirve. */
export function contentTypeOf(file, { raw = false } = {}) {
  const e = extOf(file);
  if (!TYPES[e]) return null;
  return raw && TEXT.has(e) ? "text/plain; charset=utf-8" : TYPES[e][1];
}
export const isRawable = (file) => TEXT.has(extOf(file));
/**
 * Content-Security-Policy de la respuesta. sandbox le da a la página un origen opaco aunque se
 * abra sola en otra ventana: sus scripts no pueden usar la API del asistente. Nunca allow-same-origin.
 */
export function cspFor(file) {
  const k = viewKind(file);
  if (k === "html") return "sandbox allow-scripts";
  if (k === "svg" || k === "md") return "sandbox";
  return null;
}

const HIDDEN_FIX = "<style>[hidden]{display:none!important}</style>";
/**
 * HTML de un artifact con [hidden] que siempre esconde. Un ".lb{display:grid}" del propio artifact
 * pisa el atributo hidden y su visor de imágenes queda abierto sin poder cerrarse. Va dentro del
 * head, o después de <html> o del doctype, para no pasar la página a modo quirks.
 */
export function withHiddenFix(html) {
  const s = String(html);
  const m = /<head(?:\s[^>]*)?>/i.exec(s) || /<html(?:\s[^>]*)?>/i.exec(s) || /^\s*<!doctype[^>]*>/i.exec(s);
  if (!m) return HIDDEN_FIX + s;
  const at = m.index + m[0].length;
  return s.slice(0, at) + HIDDEN_FIX + s.slice(at);
}

const no = (status, error) => ({ status, error });
const DEVICE_RE = /^(con|prn|aux|nul|com[0-9¹²³]|lpt[0-9¹²³]|conin\$|conout\$)(\.|$)/i;
/** Un tramo de ruta que se puede usar tal cual: sin '..', separadores, ':' (unidad o stream), dispositivos ni control. */
function safeSegment(s) {
  if (!s || s === "." || s === ".." || s.length > 255) return false;
  if (/[\\/:*?"<>|\x00-\x1f]/.test(s)) return false;
  if (/[. ]$/.test(s)) return false; // Windows los recorta: "a.html." sería otro nombre para a.html
  return !DEVICE_RE.test(s);
}
const realRoots = (roots, realpath) => roots.map((r) => { const x = win.resolve(r); try { return realpath(x); } catch { return x; } });

/** Ruta real del archivo, dentro de alguna raíz real, que existe, es archivo y es de un tipo servido. */
function finish(full, roots, { realpath, stat }) {
  let real;
  try { real = realpath(full); } catch (e) { return no(e && (e.code === "ENOENT" || e.code === "ENOTDIR") ? 404 : 403, "No existe ese archivo."); }
  if (!inRoots(real, realRoots(roots, realpath))) return no(403, "Ese archivo está fuera de las carpetas permitidas.");
  let st;
  try { st = stat(real); } catch { return no(404, "No existe ese archivo."); }
  if (!st.isFile()) return no(404, "No existe ese archivo.");
  if (!contentTypeOf(real)) return no(403, "Vista no sirve ese tipo de archivo.");
  return { status: 200, file: real, size: st.size, mtimeMs: st.mtimeMs };
}

/**
 * GET /api/view/<raíz>/<ruta>: la ruta CRUDA del pedido (sin normalizar, así un '..' se ve y se
 * rechaza). Devuelve { status: 200, file, size, mtimeMs } o { status: 400|403|404, error }.
 */
export function resolveView(pathname, { roots = ALLOWED_ROOTS, realpath = realpathSync.native, stat = statSync, prefix = VIEW_PREFIX } = {}) {
  const raw = String(pathname || "");
  if (!raw.startsWith(prefix)) return no(404, "No existe.");
  const parts = raw.slice(prefix.length).split("/");
  const idx = parts.shift();
  if (!/^\d{1,3}$/.test(idx) || Number(idx) >= roots.length || !parts.length) return no(404, "No existe esa carpeta.");
  const segs = [];
  for (const p of parts) {
    let s;
    try { s = decodeURIComponent(p); } catch { return no(400, "La ruta tiene un % mal formado."); }
    if (!safeSegment(s)) return no(403, "Ruta no permitida.");
    segs.push(s);
  }
  const root = win.resolve(roots[Number(idx)]);
  const full = win.join(root, ...segs);
  if (!inside(full, root)) return no(403, "Ruta no permitida.");
  return finish(full, roots, { realpath, stat });
}

/**
 * GET /api/vista/local/<id>/<ruta>: el HTML de un artifact local (y lo que esté al lado, CSS o
 * imágenes) sin exponer el resto del disco. La única raíz permitida es la carpeta de ESE artifact
 * (dirname de su path en el índice); findItem(id) -> { url, path } o null/undefined si no existe.
 */
export function resolveLocalArtifact(pathname, findItem, { prefix, realpath = realpathSync.native, stat = statSync } = {}) {
  const raw = String(pathname || "");
  if (!raw.startsWith(prefix)) return no(404, "No existe.");
  const parts = raw.slice(prefix.length).split("/");
  const rawId = parts.shift();
  if (!rawId || !parts.length) return no(404, "No existe ese artifact.");
  let id;
  try { id = decodeURIComponent(rawId); } catch { return no(400, "La ruta tiene un % mal formado."); }
  const item = findItem(id);
  if (!item || !item.path) return no(404, "No existe ese artifact.");
  const root = win.resolve(win.dirname(item.path));
  const segs = [];
  for (const p of parts) {
    let s;
    try { s = decodeURIComponent(p); } catch { return no(400, "La ruta tiene un % mal formado."); }
    if (!safeSegment(s)) return no(403, "Ruta no permitida.");
    segs.push(s);
  }
  const full = win.join(root, ...segs);
  if (!inside(full, root)) return no(403, "Ruta no permitida.");
  return finish(full, [root], { realpath, stat });
}

/** Una ruta absoluta (de un pedido de cambio): misma regla que resolveView. */
export function resolveAbsolute(file, { roots = ALLOWED_ROOTS, realpath = realpathSync.native, stat = statSync } = {}) {
  const s = String(file || "");
  if (!/^[a-zA-Z]:[\\/]/.test(s) || s.slice(2).includes(":") || /[\x00-\x1f]/.test(s)) return no(403, "Ruta no permitida.");
  const full = win.resolve(s);
  if (!inRoots(full, roots.map((r) => win.resolve(r)))) return no(403, "Ese archivo está fuera de las carpetas permitidas.");
  return finish(full, roots, { realpath, stat });
}

/** URL de Vista para una ruta absoluta (cada tramo codificado), o null si no está en una raíz. */
export function viewUrl(file, roots = ALLOWED_ROOTS) {
  const full = win.resolve(String(file || ""));
  for (let i = 0; i < roots.length; i++) {
    const root = win.resolve(roots[i]);
    if (!inside(full, root)) continue;
    const rel = win.relative(root, full);
    if (!rel) return null;
    return `${VIEW_PREFIX}${i}/${rel.split(/[\\/]/).map(encodeURIComponent).join("/")}`;
  }
  return null;
}

/** Range: bytes=a-b, a- o -n. null sin header; "invalid" si no se puede cumplir (416). Un solo rango. */
export function parseRange(header, size) {
  if (header === undefined || header === null || header === "") return null;
  const m = /^bytes=(\d*)-(\d*)$/.exec(String(header).trim());
  if (!m || (m[1] === "" && m[2] === "")) return "invalid";
  let start, end;
  if (m[1] === "") {
    const n = Number(m[2]);
    if (!n) return "invalid";
    start = Math.max(0, size - n); end = size - 1;
  } else {
    start = Number(m[1]);
    end = m[2] === "" ? size - 1 : Math.min(Number(m[2]), size - 1);
  }
  if (start >= size || start > end) return "invalid";
  return { start, end };
}

const escHtml = (s) => String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
/** Markdown como página: el render del chat (escapa todo el HTML), sin botones, con estilo legible. */
export function markdownPage(src, title) {
  const body = quoteClipboard(String(src || "")).html;
  return `<!doctype html><html lang="es"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${escHtml(title)}</title>
<style>body{font:16px/1.6 system-ui,-apple-system,"Segoe UI",sans-serif;color:#1f2328;background:#fff;max-width:46rem;margin:0 auto;padding:24px 16px}h2,h3,h4{line-height:1.25}code{font-family:ui-monospace,Consolas,monospace;font-size:14px;background:#f2f3f5;padding:1px 4px;border-radius:4px}pre{background:#f2f3f5;padding:12px;border-radius:8px;overflow:auto}pre code{background:none;padding:0}table{border-collapse:collapse}td,th{border:1px solid #d0d7de;padding:4px 8px}blockquote{border-left:3px solid #d0d7de;margin:0;padding-left:12px;color:#424a53}a{color:#0757c5}</style></head><body>${body}</body></html>`;
}

const keyOf = (name) => String(name || "").replace(/\s+/g, " ").trim().toLowerCase();

/**
 * Lo de hoy para Vista, agrupado por sesión. Fuentes: los "files" de las respuestas de hoy (inbox)
 * y los archivos nuevos o cambiados de git de cada sesión (viewFiles), estos solo si cambiaron hoy.
 * Sin repetir, solo dentro de las raíces, solo los que existen. Grupos y archivos, lo más nuevo primero.
 * dayKey(fecha) -> "AAAA-MM-DD" en la zona del perfil; stat(ruta) -> { mtimeMs, isFile() } o tira.
 */
export function vistaToday({ inbox = [], sessions = [], today, dayKey, stat = statSync, roots = ALLOWED_ROOTS, session = null } = {}) {
  const groups = new Map();
  const want = session ? keyOf(session) : null;
  const add = (name, project, file, source, anyDay) => {
    if (typeof file !== "string" || !file.trim() || !name) return;
    const k = keyOf(name);
    if (want && k !== want) return;
    const full = win.resolve(file);
    const kind = viewKind(full);
    const url = kind ? viewUrl(full, roots) : null;
    if (!url) return;
    let st = null;
    try { st = stat(full); } catch { st = null; }
    if (!st || (typeof st.isFile === "function" && !st.isFile())) return;
    if (!anyDay && dayKey(st.mtimeMs) !== today) return;
    const g = groups.get(k) || { session: String(name), project: project || null, files: new Map() };
    if (!g.project && project) g.project = project;
    groups.set(k, g);
    const fk = full.toLowerCase();
    const f = g.files.get(fk);
    if (f) { if (!f.sources.includes(source)) f.sources.push(source); return; }
    const rootIdx = Number(url.slice(VIEW_PREFIX.length).split("/")[0]);
    g.files.set(fk, {
      path: full, name: win.basename(full), rel: win.relative(win.resolve(roots[rootIdx]), full).replace(/\\/g, "/"),
      ext: extOf(full), kind, url, mtimeMs: st.mtimeMs, mtime: new Date(st.mtimeMs).toISOString(), sources: [source],
    });
  };
  for (const it of Array.isArray(inbox) ? inbox : []) {
    if (!it || !Array.isArray(it.files) || !it.at || dayKey(it.at) !== today) continue;
    for (const f of it.files) add(it.from, it.project, f, "inbox", true);
  }
  for (const s of Array.isArray(sessions) ? sessions : []) {
    for (const f of (s && s.viewFiles) || []) add(s.name, s.project, f, "git", false);
  }
  const out = [...groups.values()].map((g) => {
    const files = [...g.files.values()].sort((a, b) => b.mtimeMs - a.mtimeMs).slice(0, VIEW_GROUP_MAX).map(({ mtimeMs, ...f }) => f);
    return { session: g.session, project: g.project, files, newest: files.length ? files[0].mtime : null };
  }).filter((g) => g.files.length).sort((a, b) => Date.parse(b.newest) - Date.parse(a.newest));
  return { groups: out, count: out.reduce((n, g) => n + g.files.length, 0) };
}

const SKIP = new Set(["node_modules", ".git", "build", "dist", ".dart_tool"]);
/** Los archivos que Vista lista dentro de una carpeta nueva (git la muestra entera), con tope de profundidad y cantidad. */
export function scanViewable(dir, { readdir = (p) => readdirSync(p, { withFileTypes: true }), maxDepth = VIEW_SCAN_DEPTH, max = VIEW_SCAN_MAX } = {}) {
  const out = [];
  const walk = (d, depth) => {
    if (out.length >= max) return;
    let list;
    try { list = readdir(d); } catch { return; }
    for (const e of list) {
      if (out.length >= max) return;
      const p = win.join(d, e.name);
      // Los junctions y symlinks no son isDirectory(): no se sigue ninguno.
      if (e.isDirectory()) { if (depth < maxDepth && !SKIP.has(e.name)) walk(p, depth + 1); }
      else if (e.isFile() && viewKind(e.name)) out.push(p);
    }
  };
  walk(win.resolve(dir), 0);
  return out;
}

/**
 * El pedido de cambio para la sesión que hizo el archivo: "en <archivo>, <pedido>", la ruta
 * completa y, al final, cómo contestarle al asistente (como las recetas, 3.4).
 */
export function changeRequestText({ file, text, convId, liveName = null }) {
  const name = win.basename(String(file || ""));
  return `en ${name}, ${String(text || "").trim()}\n\nEl archivo: ${file}\n${replyInstruction(convId, liveName || null)}`;
}

/**
 * Vigía de cambios para la recarga en vivo: un fs.watch por carpeta (cubre el archivo visto, su
 * CSS y sus imágenes, y también al editor que guarda reemplazando el archivo), con debounce. Se
 * cierra cuando nadie mira. subscribe(archivo, cb) devuelve la función para dejar de mirar.
 */
export function createWatchHub({ watch = fsWatch, debounceMs = VIEW_RELOAD_DEBOUNCE_MS } = {}) {
  const dirs = new Map();
  return {
    subscribe(file, cb) {
      const dir = win.dirname(win.resolve(String(file)));
      const key = dir.toLowerCase();
      let d = dirs.get(key);
      if (!d) {
        d = { subs: new Set(), timer: null, watcher: null };
        const entry = d;
        const fire = () => {
          clearTimeout(entry.timer);
          entry.timer = setTimeout(() => {
            entry.timer = null;
            for (const s of [...entry.subs]) { try { s.cb(); } catch { /* un oyente roto no frena a los demás */ } }
          }, debounceMs);
        };
        try {
          d.watcher = watch(dir, { persistent: false }, fire);
          if (d.watcher && typeof d.watcher.on === "function") d.watcher.on("error", () => {});
        } catch { d.watcher = null; }
        dirs.set(key, d);
      }
      const sub = { file, cb };
      d.subs.add(sub);
      let done = false;
      return () => {
        if (done) return;
        done = true;
        d.subs.delete(sub);
        if (d.subs.size) return;
        clearTimeout(d.timer);
        try { if (d.watcher) d.watcher.close(); } catch { /* ya cerrado */ }
        dirs.delete(key);
      };
    },
    size: () => [...dirs.values()].reduce((n, d) => n + d.subs.size, 0),
  };
}
