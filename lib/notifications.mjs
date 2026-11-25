// Novedades de Teams y Outlook sin pollear la nube y sin gastar tokens: lee las
// notificaciones que Windows ya recibió, de su base local
// %LOCALAPPDATA%\Microsoft\Windows\Notifications\wpndatabase.db (SQLite en modo WAL).
//
// Medido en esta PC (CLI de Node 24, 17/11/2026):
// - fs.watch sobre esa carpeta NO dispara cuando llega un toast (el servicio tiene el
//   archivo abierto y no actualiza la fecha de modificación): 0 eventos en 4 s.
// - Abrirla en solo lectura con node:sqlite funciona y tarda ~2 ms, sin bloquear al servicio.
// Por eso: una consulta local barata cada pocos segundos (sin red, sin tokens), más
// fs.watch como acelerador por si en otra máquina sí dispara.
import { DatabaseSync } from "node:sqlite";
import { watch, existsSync } from "node:fs";
import path from "node:path";

export const DEFAULT_DB = process.env.LOCALAPPDATA
  ? path.join(process.env.LOCALAPPDATA, "Microsoft", "Windows", "Notifications", "wpndatabase.db")
  : null;

const EPOCH_DIFF_MS = 11644473600000n;

export function filetimeToIso(ft) {
  if (ft === null || ft === undefined) return null;
  const v = BigInt(ft);
  if (v <= 0n) return null;
  return new Date(Number(v / 10000n - EPOCH_DIFF_MS)).toISOString();
}

const decode = (s) => s.replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&apos;/g, "'")
  .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(+n)).replace(/&#x([0-9a-f]+);/gi, (_, n) => String.fromCodePoint(parseInt(n, 16))).replace(/&amp;/g, "&");

/** Textos de un toast. null si no es un toast (badge, tile). */
export function parseToastXml(xml) {
  const s = String(xml || "");
  if (!/<toast[\s>]/.test(s)) return null;
  const texts = [];
  let attribution = null;
  const re = /<text\b([^>]*)>([\s\S]*?)<\/text>/g;
  let m;
  while ((m = re.exec(s))) {
    const val = decode(m[2].replace(/<[^>]+>/g, "")).trim();
    if (/placement\s*=\s*"attribution"/.test(m[1])) attribution = val;
    else if (val) texts.push(val);
  }
  const launch = /<toast\b[^>]*\blaunch="([^"]*)"/.exec(s);
  return { texts, attribution, launch: launch ? decode(launch[1]) : null };
}

const CAL_RE = /\b(invit|meeting|reuni[oó]n|calendar|calendario|cancel|updated|actualiz|accepted|acept[oó]|declin|rechaz|rescheduled|reprogram|moved|movi[oó]|new time|nueva hora|evento)/i;

export function classifyNotification(app, texts) {
  const a = String(app || "");
  const all = (texts || []).join(" ");
  let source = "otra";
  if (/MSTeams|Microsoft\.Teams|Teams\.exe/i.test(a)) source = "teams";
  else if (/Outlook/i.test(a)) source = "outlook";
  if (source === "otra") return { source, kind: "otra" };
  return { source, kind: CAL_RE.test(all) ? "calendar" : "message" };
}

/** Fila de la base -> novedad para la UI. null si no es un toast. */
export function toNovedad({ order, app, arrival, payload }) {
  const t = parseToastXml(typeof payload === "string" ? payload : Buffer.from(payload || []).toString("utf8"));
  if (!t || !t.texts.length) return null;
  const c = classifyNotification(app, t.texts);
  return { id: `wpn-${order}-${arrival}`, source: c.source, kind: c.kind, title: t.texts[0], body: t.texts.slice(1).join("\n"), at: filetimeToIso(arrival), app };
}

/**
 * Lee las notificaciones nuevas. Solo lectura.
 * cursor: número ([Order]) o { order, arrival }. Hace falta la hora de llegada porque
 * SQLite reusa el [Order] más alto cuando se borra esa fila (Teams borra el toast al leerlo).
 * Devuelve { items, maxOrder, cursor }.
 */
export function readNewNotifications(file, cursor = 0) {
  const c = typeof cursor === "object" && cursor ? cursor : { order: Number(cursor) || 0, arrival: 0n };
  const afterArrival = BigInt(c.arrival || 0);
  const db = new DatabaseSync(file, { readOnly: true });
  try {
    const st = db.prepare(`SELECT n.[Order] AS ord, n.Type AS type, n.Payload AS payload, n.ArrivalTime AS arrival, h.PrimaryId AS app
      FROM Notification n LEFT JOIN NotificationHandler h ON h.RecordId = n.HandlerId
      WHERE n.[Order] > ? OR (? > 0 AND n.ArrivalTime > ?) ORDER BY n.ArrivalTime ASC, n.[Order] ASC LIMIT 200`);
    st.setReadBigInts(true);
    const rows = st.all(BigInt(c.order || 0), afterArrival, afterArrival);
    let order = Number(c.order || 0), arrival = afterArrival;
    const items = [];
    for (const r of rows) {
      if (Number(r.ord) > order) order = Number(r.ord);
      if (r.arrival > arrival) arrival = r.arrival;
      if (r.type !== "toast") continue;
      const n = toNovedad({ order: r.ord, app: r.app, arrival: r.arrival, payload: r.payload });
      if (n) items.push(n);
    }
    return { items, maxOrder: order, cursor: { order, arrival } };
  } finally {
    db.close();
  }
}

/** Dónde arrancar: la última notificación que ya tiene la base (no inunda con lo viejo). */
export function readCursor(file) {
  const db = new DatabaseSync(file, { readOnly: true });
  try {
    const st = db.prepare("SELECT max([Order]) AS o, max(ArrivalTime) AS a FROM Notification");
    st.setReadBigInts(true);
    const r = st.get();
    return { order: Number(r.o || 0n), arrival: r.a || 0n };
  } finally {
    db.close();
  }
}
export const readMaxOrder = (file) => readCursor(file).order;

/**
 * Vigía: arranca desde lo que ya había (no inunda con lo viejo) y avisa cada
 * notificación nueva con onNew(novedad). Costo: una consulta local cada intervalMs.
 */
export class NotificationWatcher {
  constructor({ file = DEFAULT_DB, intervalMs = 4000, onNew = () => {}, onError = () => {} } = {}) {
    Object.assign(this, { file, intervalMs, onNew, onError });
    this.last = 0;
    this.cursor = { order: 0, arrival: 0n };
    this.timer = null;
    this.fsw = null;
    this.stats = { checks: 0, found: 0, lastCheck: null, error: null, startedAt: null, available: false };
  }

  start({ fromOrder = null } = {}) { // fromOrder: cursor guardado { order, arrival } o null
    if (!this.file || !existsSync(this.file)) {
      this.stats.error = "No encontré la base de notificaciones de Windows.";
      return false;
    }
    try {
      this.cursor = fromOrder && typeof fromOrder === "object" ? { order: Number(fromOrder.order) || 0, arrival: BigInt(fromOrder.arrival || 0) } : readCursor(this.file);
      this.last = this.cursor.order;
    } catch (e) {
      this.stats.error = e.message;
      return false;
    }
    this.stats.available = true;
    this.stats.startedAt = new Date().toISOString();
    this.timer = setInterval(() => this.check(), this.intervalMs);
    try {
      let t = null;
      this.fsw = watch(path.dirname(this.file), () => { clearTimeout(t); t = setTimeout(() => this.check(), 300); });
    } catch { /* sin fs.watch: queda la consulta periódica */ }
    return true;
  }

  check() {
    this.stats.checks++;
    this.stats.lastCheck = new Date().toISOString();
    try {
      const r = readNewNotifications(this.file, this.cursor);
      this.cursor = r.cursor;
      this.last = r.cursor.order;
      this.stats.error = null;
      for (const n of r.items) { this.stats.found++; this.onNew(n); }
    } catch (e) {
      this.stats.error = e.message;
      this.onError(e);
    }
  }

  stop() {
    clearInterval(this.timer);
    if (this.fsw) this.fsw.close();
  }
}
