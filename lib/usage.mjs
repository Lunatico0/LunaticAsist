// Uso de Claude (sesión de 5 h y semanal) a partir del rate_limit_event que Claude Code ya
// emite en el stream-json de cada claude -p que corre el asistente (chat, syncs, leer completo,
// proceso vivo). No hace llamadas extra: solo se actualiza cuando corre Claude.
// Lo usan el server y el navegador (se sirve en /lib/usage.mjs).
import { localDateKey, localTime, dayShort } from "./time.mjs";

const LABELS = { five_hour: "Sesión 5 h", seven_day: "Semanal" };

function iso(v) {
  const n = Number(v);
  if (!Number.isFinite(n) || n <= 0) return null;
  return new Date(n < 1e12 ? n * 1000 : n).toISOString();
}
function win(w) {
  if (!w || typeof w !== "object") return null;
  const u = Number(w.utilization);
  if (!Number.isFinite(u)) return null;
  return { pct: Math.round(u * 100), resetsAt: iso(w.resetsAt) };
}

/** rate_limit_event -> { status, windows: { five_hour: { pct, resetsAt }, seven_day: ..., <otras> } } o null. */
export function parseRateLimitEvent(ev) {
  if (!ev || ev.type !== "rate_limit_event") return null;
  const info = ev.rate_limit_info || {};
  const windows = {};
  if (info.unifiedWindows && typeof info.unifiedWindows === "object") {
    for (const [name, w] of Object.entries(info.unifiedWindows)) { const x = win(w); if (x) windows[name] = x; }
  } else if (info.rateLimitType) {
    const x = win(info);
    if (x) windows[info.rateLimitType] = x;
  }
  if (!Object.keys(windows).length) return null;
  return { status: info.status || null, windows };
}

/** Guarda el último valor de cada ventana con la hora en que llegó. */
export function mergeUsage(prev, parsed, now = new Date()) {
  const at = now.toISOString();
  const out = { status: (prev && prev.status) || null, at: (prev && prev.at) || null, windows: { ...((prev && prev.windows) || {}) } };
  if (!parsed) return out;
  for (const [name, w] of Object.entries(parsed.windows)) out.windows[name] = { ...w, at };
  out.status = parsed.status;
  out.at = at;
  return out;
}

/** Umbrales: advertencia desde 80 %, peligro desde 95 %. Siempre con texto, no solo color. */
export function usageLevel(pct) {
  if (pct >= 100) return { level: "danger", text: "Sin uso" };
  if (pct >= 95) return { level: "danger", text: "Casi sin uso" };
  if (pct >= 80) return { level: "warn", text: "Cerca del tope" };
  return { level: "ok", text: "" };
}

function resetText(resetsAt, now, past) {
  const d = new Date(resetsAt);
  const time = localTime(d).replace(/^0/, "");
  if (past) return `se reinició a las ${time}`;
  if (localDateKey(d) === localDateKey(now)) return `se reinicia a las ${time}`;
  const key = localDateKey(d);
  return `se reinicia el ${dayShort(key)} ${+key.slice(8, 10)} ${time}`;
}

function ago(at, now) {
  if (!at) return "sin datos todavía";
  const min = Math.max(0, Math.round((now - new Date(at)) / 60000));
  if (min < 1) return "actualizado recién";
  if (min < 60) return `actualizado hace ${min} min`;
  const h = Math.round(min / 60);
  return h < 24 ? `actualizado hace ${h} h` : `actualizado hace ${Math.round(h / 24)} d`;
}

/** Lo que muestran el medidor del sidebar, Ajustes y el widget. */
export function usageView(usage, now = new Date()) {
  const out = { updated: ago(usage && usage.at, now) };
  for (const name of ["five_hour", "seven_day"]) {
    const w = usage && usage.windows && usage.windows[name];
    if (!w) { out[name] = { label: LABELS[name], pct: null, level: "ok", levelText: "", reset: "", stale: false }; continue; }
    const past = Boolean(w.resetsAt && now >= new Date(w.resetsAt));
    const pct = past ? null : w.pct;
    const lv = pct === null ? { level: "ok", text: "" } : usageLevel(pct);
    out[name] = { label: LABELS[name], pct, level: lv.level, levelText: lv.text, reset: w.resetsAt ? resetText(w.resetsAt, now, past) : "", stale: past };
  }
  return out;
}

/** Clave de la semana a avisar (su resetsAt) si la semanal pasó el 95 % y todavía no se avisó. */
export function weeklyAlertKey(usage, alerted) {
  const w = usage && usage.windows && usage.windows.seven_day;
  if (!w || !(w.pct >= 95)) return null;
  const key = w.resetsAt || "sin-fecha";
  return key === alerted ? null : key;
}

/** Texto del tooltip del widget. */
export function usageSummary(usage, now = new Date()) {
  const v = usageView(usage, now);
  if (!usage || !usage.at) return "Uso de Claude: sin datos todavía";
  const line = (w) => `${w.label}: ${w.pct === null ? "sin dato" : w.pct + " %"}${w.levelText ? " (" + w.levelText.toLowerCase() + ")" : ""}${w.reset ? ", " + w.reset : ""}`;
  return ["Uso de Claude", line(v.five_hour), line(v.seven_day), v.updated].join("\n");
}
