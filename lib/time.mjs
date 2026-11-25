// Fechas y zona horaria. Todo lo que se guarda va en UTC (ISO con Z); todo lo
// que se muestra o se decide ("¿es día hábil?", "¿son las 18?") va en la zona
// del usuario (locale.timezone del perfil; sin zona, la del sistema). Las fechas de
// calendario se manejan como claves "YYYY-MM-DD".
// Archivo compartido con la UI (public/app.js lo importa por /lib/time.mjs): en Node la zona
// sale del perfil; en el navegador el server agrega setTimeZone(...) al servir este archivo.

const inNode = typeof process === "object" && Boolean(process.versions && process.versions.node);
const systemTz = () => { try { return Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC"; } catch { return "UTC"; } };
export let TZ = inNode ? (await import("./profile.mjs")).getProfile().locale.timezone : systemTz();

/** Cambia la zona por defecto (la UI la recibe del server). Una zona inválida no cambia nada. */
export function setTimeZone(tz) {
  try { new Intl.DateTimeFormat("en-US", { timeZone: tz }); } catch { return; }
  if (tz) TZ = tz;
}

const fmtCache = new Map();
function partsFormatter(tz) {
  if (!fmtCache.has(tz)) {
    fmtCache.set(tz, new Intl.DateTimeFormat("en-US", {
      timeZone: tz, hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit",
      hour: "2-digit", minute: "2-digit", second: "2-digit", weekday: "short",
    }));
  }
  return fmtCache.get(tz);
}

const WD = { Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 };

/** Partes de una fecha en la zona dada. weekday: 0 domingo a 6 sábado. */
export function zonedParts(date, tz = TZ) {
  const out = {};
  for (const p of partsFormatter(tz).formatToParts(date)) out[p.type] = p.value;
  return {
    year: +out.year, month: +out.month, day: +out.day,
    hour: +out.hour % 24, minute: +out.minute, second: +out.second, weekday: WD[out.weekday],
  };
}

const pad = (n) => String(n).padStart(2, "0");

export function localDateKey(date = new Date(), tz = TZ) {
  const p = zonedParts(date, tz);
  return `${p.year}-${pad(p.month)}-${pad(p.day)}`;
}

export function localTime(date = new Date(), tz = TZ) {
  const p = zonedParts(date, tz);
  return `${pad(p.hour)}:${pad(p.minute)}`;
}

/** Minutos desde la medianoche local. */
export function localMinutes(date = new Date(), tz = TZ) {
  const p = zonedParts(date, tz);
  return p.hour * 60 + p.minute;
}

export function parseHHMM(s) {
  const m = /^(\d{1,2}):(\d{2})$/.exec(String(s || ""));
  if (!m) return null;
  const h = +m[1], mi = +m[2];
  if (h > 23 || mi > 59) return null;
  return h * 60 + mi;
}

function offsetMs(date, tz) {
  const p = zonedParts(date, tz);
  const asUtc = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second);
  return asUtc - Math.floor(date.getTime() / 1000) * 1000;
}

/** "2026-11-18" + "08:00" en la zona dada -> Date (instante UTC). */
export function zonedToUtc(dateKey, hhmm = "00:00", tz = TZ) {
  const [y, m, d] = dateKey.split("-").map(Number);
  const [h, mi] = hhmm.split(":").map(Number);
  const guess = Date.UTC(y, m - 1, d, h, mi);
  let t = guess - offsetMs(new Date(guess), tz);
  t = guess - offsetMs(new Date(t), tz);
  return new Date(t);
}

function keyToUtcNoon(key) {
  const [y, m, d] = key.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, d, 12));
}
function utcToKey(d) {
  return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`;
}

export function addDays(key, n) {
  const d = keyToUtcNoon(key);
  d.setUTCDate(d.getUTCDate() + n);
  return utcToKey(d);
}

export function weekdayOf(key) {
  return keyToUtcNoon(key).getUTCDay();
}

/** Lunes de la semana de esa fecha. */
export function weekStart(key) {
  const wd = weekdayOf(key);
  return addDays(key, wd === 0 ? -6 : 1 - wd);
}

export function weekDays(key) {
  const s = weekStart(key);
  return Array.from({ length: 7 }, (_, i) => addDays(s, i));
}

/** 42 días (6 semanas, de lunes) que cubren el mes de esa fecha. */
export function monthGrid(key) {
  const first = key.slice(0, 8) + "01";
  const s = weekStart(first);
  return Array.from({ length: 42 }, (_, i) => addDays(s, i));
}

export function isValidIsoUtc(s) {
  return typeof s === "string" && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]00:00)$/.test(s) && !Number.isNaN(Date.parse(s));
}

/** Map dateKey -> eventos de ese día local, ordenados por inicio. */
export function groupEventsByDay(events, tz = TZ) {
  const map = new Map();
  const push = (k, e) => { if (!map.has(k)) map.set(k, []); map.get(k).push(e); };
  for (const e of events || []) {
    if (!e || e.isCancelled) continue;
    const s = Date.parse(e.start), en = Date.parse(e.end);
    if (Number.isNaN(s) || Number.isNaN(en)) continue;
    if (e.isAllDay) {
      // Un evento de todo el día ya viene por fecha: se usa la fecha tal cual.
      let k = String(e.start).slice(0, 10);
      const endKey = String(e.end).slice(0, 10);
      let guard = 0;
      do { push(k, e); k = addDays(k, 1); } while (k < endKey && ++guard < 60);
      continue;
    }
    push(localDateKey(new Date(s), tz), e);
  }
  for (const list of map.values()) list.sort((a, b) => Date.parse(a.start) - Date.parse(b.start));
  return new Map([...map.entries()].sort((a, b) => (a[0] < b[0] ? -1 : 1)));
}

/** Próximo evento que todavía no terminó. ongoing: ya empezó. */
export function nextEvent(events, now = new Date()) {
  const t = now.getTime();
  const list = (events || [])
    .filter((e) => e && !e.isCancelled && !e.isAllDay && Date.parse(e.end) > t)
    .sort((a, b) => Date.parse(a.start) - Date.parse(b.start));
  if (!list.length) return null;
  return { event: list[0], ongoing: Date.parse(list[0].start) <= t };
}

export function formatCountdown(ms) {
  const min = Math.floor(ms / 60000);
  if (min < 1) return "menos de 1 min";
  const h = Math.floor(min / 60), m = min % 60;
  if (!h) return `${m} min`;
  return m ? `${h} h ${m} min` : `${h} h`;
}

const DIAS = ["domingo", "lunes", "martes", "miércoles", "jueves", "viernes", "sábado"];
const DIAS_CORTOS = ["dom", "lun", "mar", "mié", "jue", "vie", "sáb"];
const MESES = ["enero", "febrero", "marzo", "abril", "mayo", "junio", "julio", "agosto", "septiembre", "octubre", "noviembre", "diciembre"];

export function dayName(key) { return DIAS[weekdayOf(key)]; }
export function dayShort(key) { return DIAS_CORTOS[weekdayOf(key)]; }
export function monthName(key) { return MESES[+key.slice(5, 7) - 1]; }
/** "martes 17 de noviembre" */
export function longDate(key) { return `${dayName(key)} ${+key.slice(8, 10)} de ${monthName(key)}`; }
/** "17/11" */
export function shortDate(key) { return `${+key.slice(8, 10)}/${key.slice(5, 7)}`; }
