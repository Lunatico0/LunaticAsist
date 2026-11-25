// Puente con lib/uia-teams.ps1: lanza el vigía de banners de Teams (UI Automation, por
// eventos), lee sus líneas JSON y las convierte en novedades. Si el proceso muere, lo
// reinicia con espera creciente. Lo crudo queda en data/uia-raw.jsonl (para ajustar el
// parser con banners reales).
import { spawn } from "node:child_process";
import { appendFile, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { ROOT, DATA_DIR } from "./store.mjs";
import { classifyNotification } from "./notifications.mjs";

const SCRIPT = path.join(ROOT, "lib", "uia-teams.ps1");
const RAW = path.join(DATA_DIR, "uia-raw.jsonl");
// Banner real del Teams nuevo (capturado el 18/11/2026): ventana TeamsWebView de título
// exacto "Microsoft Teams" (372x136 la prueba, 372x176 un mensaje). Árbol de un mensaje
// directo real:
//   "Microsoft Teams", "Microsoft Teams - Web content",
//   "<texto> <remitente> <cuenta> - <tenant>", "<texto> <remitente>", "<cuenta> - <tenant>",
//   "Más opciones", "Enviar reacción", "Descartar notificación", "<remitente>", "<texto>",
//   "Envía una respuesta rápida", "Respuesta"
// "<cuenta> - <tenant>" es la cuenta del usuario (quien recibe), no el remitente. La
// notificación de prueba trae además "Vista previa del mensaje. <texto>".
// La ventana principal de Teams tiene otro título ("Chat | ... | Microsoft Teams").
const BANNER_TITLE = "Microsoft Teams";
const MAX_BANNER = { w: 700, h: 400 };
const NOISE = /^(microsoft teams|microsoft teams - web content|teams|cerrar|close|descartar|descartar notificaci[oó]n|dismiss|dismiss notification|responder|respuesta|reply|me gusta|like|ver|view|abrir|open|m[aá]s opciones|more options|enviar reacci[oó]n|send reaction|env[ií]a una respuesta r[aá]pida|send a quick reply|quick reply|notificaci[oó]n|notification|configuraci[oó]n|settings|silenciar|mute|unirse|join|aceptar|accept|rechazar|decline|vista previa del mensaje\.?|message preview\.?)$/i;
const PREVIEW_RE = /^(?:vista previa del mensaje|message preview)\.\s*([\s\S]+)$/i;
const HEADER_RE = /^(.+) - ([^-]+)$/;
const TEST_RE = /notificaci[oó]n de prueba|test notification/i;

/** Remitente, tenant, chat (si es un grupo) y texto, sin ruido ni repetidos. */
export function parseBannerTexts(texts) {
  const lines = [];
  for (const raw of texts || []) {
    const t = String(raw ?? "").trim();
    if (t && !lines.includes(t)) lines.push(t);
  }
  const content = lines.filter((l) => !NOISE.test(l));
  // La línea de cuenta es la más corta con forma "x - tenant" (las otras la traen pegada al final).
  const accountLine = content.filter((l) => !PREVIEW_RE.test(l) && HEADER_RE.test(l)).sort((x, y) => x.length - y.length)[0] || null;
  const tenant = accountLine ? HEADER_RE.exec(accountLine)[2].trim() : null;
  const plain = content.filter((l) => !PREVIEW_RE.test(l) && l !== accountLine && !(accountLine && l.endsWith(" " + accountLine)));
  // El remitente es la línea suelta que aparece pegada después del texto: "<texto> <remitente>".
  let sender = null, preview = null;
  for (const s of plain) {
    for (const p of plain) {
      if (p !== s && plain.includes(`${p} ${s}`)) { sender = s; preview = p; }
    }
  }
  if (!preview) {
    const pv = content.map((l) => PREVIEW_RE.exec(l)).filter(Boolean).map((m) => m[1].trim())
      .map((x) => (accountLine && x.endsWith(" " + accountLine) ? x.slice(0, -(accountLine.length + 1)).trim() : x));
    preview = pv.length ? pv.reduce((x, y) => (y.length < x.length ? y : x)) : null;
  }
  const used = new Set([sender, preview, sender && preview ? `${preview} ${sender}` : null].filter(Boolean));
  const rest = plain.filter((l) => !used.has(l) && !(preview && l.startsWith(preview)));
  // Grupo (banner real 18/11): el encabezado es el nombre del chat y el texto trae "Remitente: "
  // adelante. En un directo el texto viene solo, así que un "Ojo:" o "FYI:" no cuenta.
  const g = sender && preview ? GROUP_PREFIX_RE.exec(preview) : null;
  if (g && !NOT_A_NAME.has(g[1].toLowerCase())) return { sender: g[1], tenant, chat: sender, preview: g[2] };
  return { sender, tenant, chat: rest.length ? rest[0] : null, preview };
}
// "Bruno: texto", "TOMAS: texto", "Juan Perez: texto": de 1 a 4 palabras de nombre, sin números.
const GROUP_PREFIX_RE = /^(\p{Lu}[\p{L}'.-]*(?: [\p{L}'.-]+){0,3}): (.+)$/su;
const NOT_A_NAME = new Set(["ojo", "nota", "pd", "ps", "fyi", "update", "importante", "ok", "dale", "che", "link", "re", "fw", "todo", "tip", "ah", "eh", "error", "bug", "info", "aviso", "recordatorio", "reminder", "note", "heads up", "urgente", "pregunta", "duda"]);

export function parseUiaLine(line) {
  try {
    const o = JSON.parse(String(line || "").trim());
    return o && typeof o === "object" && typeof o.type === "string" ? o : null;
  } catch {
    return null;
  }
}

/** Evento "show" del vigía -> novedad o null si no es un banner. */
export function bannerFromUia(evt) {
  if (!evt || evt.type !== "show" || evt.title !== BANNER_TITLE) return null;
  const [, , w, h] = evt.rect || [0, 0, 0, 0];
  if (!(w > 0 && h > 0 && w <= MAX_BANNER.w && h <= MAX_BANNER.h)) return null;
  const p = parseBannerTexts(evt.texts);
  if (!p.preview && !p.sender) return null;
  const title = p.sender || p.chat || "Teams";
  const body = p.preview || "";
  const all = [title, body, p.chat || ""];
  const kind = TEST_RE.test(body) ? "test" : classifyNotification("MSTeams_8wekyb3d8bbwe!MSTeams", all).kind;
  return { id: `uia-${Date.parse(evt.at) || Date.now()}-${evt.hwnd || 0}`, source: "teams", kind, title, body, sender: p.sender, chat: p.chat, tenant: p.tenant, at: evt.at, app: "ms-teams.exe", via: "banner", hwnd: evt.hwnd || 0 };
}

/**
 * Teams reusa la misma ventana y la reposiciona: el mismo hwnd con el mismo texto
 * dentro de la ventana es el mismo aviso. La ventana se corre con cada aparición.
 */
export class BannerDeduper {
  constructor(windowMs = 60000) { this.windowMs = windowMs; this.seen = new Map(); }
  isNew(n, now = Date.now()) {
    const k = `${n.hwnd || 0}\n${n.title}\n${n.body}`;
    for (const [key, t] of this.seen) if (now - t > this.windowMs) this.seen.delete(key);
    const isNew = !this.seen.has(k);
    this.seen.set(k, now);
    return isNew;
  }
}

/** Espera antes de reiniciar el vigía: 2 s, 4 s, ... hasta 60 s; si vivió más de 5 min, vuelve a 2 s. */
export function nextBackoff(prevMs, aliveMs) {
  if (aliveMs > 5 * 60 * 1000 || !prevMs) return 2000;
  return Math.min(60000, prevMs * 2);
}

export class UiaWatcher {
  constructor({ onBanner = () => {}, onRaw = () => {} } = {}) {
    Object.assign(this, { onBanner, onRaw });
    this.child = null;
    this.backoff = 0;
    this.stopped = false;
    this.dedupe = new BannerDeduper();
    this.stats = { available: process.platform === "win32", running: false, pid: null, startedAt: null, restarts: 0, shows: 0, banners: 0, lastEvent: null, error: null };
  }

  start() {
    if (process.platform !== "win32" || this.stopped) return;
    const t0 = Date.now();
    const child = spawn("powershell.exe", ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", SCRIPT], { windowsHide: true, stdio: ["ignore", "pipe", "pipe"] });
    this.child = child;
    let buf = "";
    child.stdout.setEncoding("utf8");
    child.stdout.on("data", (d) => {
      buf += d;
      let i;
      while ((i = buf.indexOf("\n")) >= 0) {
        const line = buf.slice(0, i); buf = buf.slice(i + 1);
        this.handle(parseUiaLine(line));
      }
    });
    child.stderr.setEncoding("utf8");
    child.stderr.on("data", (d) => { this.stats.error = String(d).slice(0, 300); });
    child.on("error", (e) => { this.stats.error = e.message; });
    child.on("exit", () => {
      this.stats.running = false;
      this.child = null;
      if (this.stopped) return;
      this.backoff = nextBackoff(this.backoff, Date.now() - t0);
      this.stats.restarts++;
      setTimeout(() => this.start(), this.backoff);
    });
  }

  handle(evt) {
    if (!evt) return;
    if (evt.type === "ready") {
      Object.assign(this.stats, { running: true, pid: evt.pid, startedAt: new Date().toISOString(), error: null });
      return;
    }
    if (evt.type === "error") { this.stats.error = evt.error; return; }
    if (evt.type !== "show") return;
    this.stats.shows++;
    this.stats.lastEvent = evt.at;
    this.onRaw(evt);
    const n = bannerFromUia(evt);
    if (n && this.dedupe.isNew(n, Date.parse(evt.at) || Date.now())) { this.stats.banners++; this.onBanner(n); }
  }

  stop() {
    this.stopped = true;
    if (this.child) { try { this.child.kill(); } catch { /* ya terminó */ } }
  }
}

/** Guarda lo crudo (últimos 200 eventos) para ajustar el parser con banners reales. */
export async function logRaw(evt) {
  await appendFile(RAW, JSON.stringify(evt) + "\n", "utf8");
  try {
    const lines = (await readFile(RAW, "utf8")).split("\n").filter(Boolean);
    if (lines.length > 220) await writeFile(RAW, lines.slice(-200).join("\n") + "\n", "utf8");
  } catch { /* se recorta la próxima */ }
}
