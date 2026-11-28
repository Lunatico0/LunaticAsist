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

// ---------- uso del día ----------
// Claude no da un uso diario: se deduce de la semanal. La primera vez que se ve el uso en el día
// local queda la base (weeklyStartPct); lo usado hoy es el pct actual menos esa base. Lo que otras
// sesiones de Claude Code gastaron antes de ese primer dato del día queda dentro de la base.

const DEFAULT_WORKDAYS = [1, 2, 3, 4, 5];
const DAY_MS = 24 * 3600000;

/** Presupuesto diario en % de la semanal: el ajuste dailyUsagePct, o 100 / días hábiles si es null (automático). */
export function dailyBudgetPct(settings) {
  const s = settings || {};
  const n = Number(s.dailyUsagePct);
  if (s.dailyUsagePct !== null && s.dailyUsagePct !== undefined && s.dailyUsagePct !== "" && Number.isFinite(n) && n > 0) return n;
  const days = Array.isArray(s.workdays) ? s.workdays.length : DEFAULT_WORKDAYS.length;
  return days > 0 ? Math.round(100 / days) : 100;
}

/**
 * Base del uso de hoy: { date, weeklyStartPct, resetsAt }. La primera vez que se ve la semanal en el
 * día local guarda su pct. Si la semanal se reinicia en el día (el pct baja, o su resetsAt salta una
 * semana), la base pasa a 0. Sin dato semanal devuelve prevSnap tal cual (o null).
 */
export function dailyUsageSnapshot(prevSnap, usage, now = new Date()) {
  const w = usage && usage.windows && usage.windows.seven_day;
  if (!w || !Number.isFinite(w.pct)) return prevSnap || null;
  const date = localDateKey(now);
  const resetsAt = w.resetsAt || null;
  if (!prevSnap || prevSnap.date !== date) return { date, weeklyStartPct: w.pct, resetsAt };
  const jumped = Boolean(resetsAt && prevSnap.resetsAt && Date.parse(resetsAt) - Date.parse(prevSnap.resetsAt) >= DAY_MS);
  if (w.pct < prevSnap.weeklyStartPct || jumped) return { date, weeklyStartPct: 0, resetsAt };
  return resetsAt === prevSnap.resetsAt ? prevSnap : { ...prevSnap, resetsAt };
}

/**
 * Registro por día de la semanal: { "YYYY-MM-DD": { startPct, pct } }. snap es la base de hoy ya
 * actualizada. Sin pct o con snap de otro día devuelve prevLog tal cual. Guarda las 14 fechas más nuevas. No muta.
 */
export function usageDayLog(prevLog, snap, usage, now = new Date()) {
  const w = usage && usage.windows && usage.windows.seven_day;
  const date = localDateKey(now);
  if (!w || !Number.isFinite(w.pct) || !snap || snap.date !== date) return prevLog || {};
  const log = { ...(prevLog || {}), [date]: { startPct: snap.weeklyStartPct, pct: w.pct } };
  const keep = Object.keys(log).sort().slice(-14);
  return Object.fromEntries(keep.map((k) => [k, log[k]]));
}

/** { usedTodayPct, budgetPct, over }. usedTodayPct null si la base no es de hoy o la semanal está vencida. */
export function dailyUsageView(snap, usage, budgetPct, now = new Date()) {
  const w = usage && usage.windows && usage.windows.seven_day;
  const stale = Boolean(w && w.resetsAt && now >= new Date(w.resetsAt));
  if (!snap || snap.date !== localDateKey(now) || !w || !Number.isFinite(w.pct) || stale) return { usedTodayPct: null, budgetPct, over: false };
  const usedTodayPct = Math.max(0, w.pct - snap.weeklyStartPct);
  return { usedTodayPct, budgetPct, over: usedTodayPct > budgetPct };
}

/**
 * Lo que muestran el medidor del sidebar, Ajustes y el widget. Con opts.dailySnap (la base del día,
 * state.usageDaily) suma daily: { usedTodayPct, budgetPct, over } con opts.dailyBudgetPct.
 */
export function usageView(usage, now = new Date(), opts = {}) {
  const out = { updated: ago(usage && usage.at, now) };
  if (opts && opts.dailySnap) out.daily = dailyUsageView(opts.dailySnap, usage, opts.dailyBudgetPct, now);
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

/** Umbral por defecto del aviso de uso semanal (ajuste usageAlertPct, 50 a 100). */
export const DEFAULT_USAGE_ALERT_PCT = 80;

/** Clave de la semana a avisar (su resetsAt) si la semanal llegó al umbral y todavía no se avisó. */
export function weeklyAlertKey(usage, alerted, alertPct = DEFAULT_USAGE_ALERT_PCT) {
  const w = usage && usage.windows && usage.windows.seven_day;
  if (!w || !(w.pct >= alertPct)) return null;
  const key = w.resetsAt || "sin-fecha";
  return key === alerted ? null : key;
}

// ---------- modo ahorro (1.4) ----------
// Ritmo semanal: el % semanal usado contra el % de semana que ya pasó desde el último reinicio
// (resetsAt menos 7 días). "Adelantado" es la diferencia en puntos. Todo lo de fondo (syncs,
// despertares, lecturas completas, turnos de sesión) consume este estado; el chat con el usuario no.

export const SAVING_AHEAD_PTS = 15; // prende con MÁS de 15 puntos adelantado
export const SAVING_WINDOW_PCT = 80; // o con la ventana de 5 h desde el 80 %
export const SAVING_CUT_PCT = 95; // desde acá, nada de fondo
export const USAGE_STALE_MS = 2 * 3600000; // un dato de más de 2 h es viejo
export const SAVING_MODEL = "haiku";
const WEEK_MS = 7 * DAY_MS;

/** pct de una ventana: 0 si su reinicio ya pasó, null sin dato. */
function windowPctNow(w, now) {
  if (!w || !Number.isFinite(w.pct)) return null;
  return w.resetsAt && now >= new Date(w.resetsAt) ? 0 : w.pct;
}
function windowReset(w, now) {
  return Boolean(w && w.resetsAt && now >= new Date(w.resetsAt));
}

/**
 * Estado del modo ahorro. setting: "auto" | "always" | "never". prev: la última decisión automática
 * tomada con datos frescos ({ on, reasons, at }, se guarda en state.saving).
 * Devuelve { on, reason, reasons, aheadPts, windowPct, weeklyPct, stale, staleHours,
 * backgroundAllowed, backgroundModel, intervalFactor, setting, decision }.
 * Datos viejos (más de 2 h) no prenden ni apagan el modo: queda prev. Lo único que se sabe sin dato
 * nuevo es que una ventana se reinició (su hora pasó): esa razón se cae sola.
 */
export function savingState({ usage = null, now = new Date(), setting = "auto", prev = null } = {}) {
  const wins = (usage && usage.windows) || {};
  const five = wins.five_hour, seven = wins.seven_day;
  const windowPct = windowPctNow(five, now);
  const weeklyPct = windowPctNow(seven, now);
  let aheadPts = null;
  if (weeklyPct !== null && seven.resetsAt) {
    const reset = Date.parse(seven.resetsAt);
    // Semana reiniciada sin dato nuevo: la semana arrancó en ese reinicio.
    const start = windowReset(seven, now) ? reset : reset - WEEK_MS;
    const elapsed = Math.min(1, Math.max(0, (now.getTime() - start) / WEEK_MS));
    aheadPts = Math.round(weeklyPct - elapsed * 100);
  }
  const age = usage && usage.at ? now.getTime() - Date.parse(usage.at) : null;
  const stale = age !== null && age > USAGE_STALE_MS;
  const staleHours = stale ? Math.floor(age / 3600000) : null;

  // Decisión automática: con datos frescos se recalcula; con viejos (o sin datos) queda la anterior.
  let decision;
  if (age !== null && !stale) {
    const reasons = [];
    if (aheadPts !== null && aheadPts > SAVING_AHEAD_PTS) reasons.push("adelantado");
    if (windowPct !== null && windowPct >= SAVING_WINDOW_PCT) reasons.push("ventana");
    decision = { on: reasons.length > 0, reasons, at: usage.at };
  } else {
    decision = prev && typeof prev === "object" ? prev : { on: false, reasons: [], at: null };
  }
  let autoReasons = (decision.reasons || []).filter((r) => !(r === "ventana" && windowReset(five, now)) && !(r === "adelantado" && windowReset(seven, now)));
  if (!decision.on) autoReasons = [];

  let reasons;
  if (setting === "always") reasons = ["siempre"];
  else if (setting === "never") reasons = [];
  else reasons = autoReasons;
  const on = reasons.length > 0;
  // "never" apaga el modo Y el corte del 95 %: lo pidió explícito el usuario (todo corre como siempre).
  const backgroundAllowed = setting === "never" || !(weeklyPct !== null && weeklyPct >= SAVING_CUT_PCT);
  // Con el corte el modo cuenta como prendido (lo dice el chat), salvo con "never".
  const cutOn = !backgroundAllowed && !on;
  return {
    on: on || cutOn, reason: on ? reasons[0] : cutOn ? "corte" : null, reasons: cutOn ? ["corte"] : reasons,
    aheadPts, windowPct, weeklyPct, stale, staleHours,
    backgroundAllowed, backgroundModel: on || cutOn ? SAVING_MODEL : null, intervalFactor: on || cutOn ? 2 : 1,
    setting: setting === "always" || setting === "never" ? setting : "auto", decision,
  };
}

/** Aviso del chat y del medidor; "" con el modo apagado. */
export function savingText(sv) {
  if (!sv || !sv.on) return "";
  if (!sv.backgroundAllowed) return `Modo ahorro: semanal al ${sv.weeklyPct} %, no corro nada de fondo hasta el reinicio. Lo manual sigue andando.`;
  if (sv.reason === "siempre") return "Modo ahorro: prendido a mano en Ajustes.";
  const parts = [];
  if (sv.reasons.includes("adelantado")) parts.push(`vas ${sv.aheadPts} puntos adelantado esta semana`);
  if (sv.reasons.includes("ventana")) parts.push(`ventana de 5 h al ${sv.windowPct} %`);
  return parts.length ? `Modo ahorro: ${parts.join(" y ")}.` : "Modo ahorro.";
}

/** Chip del dato viejo: "uso de hace 3 h", o "" si el dato sirve. */
export function staleText(sv) {
  return sv && sv.stale ? `uso de hace ${sv.staleHours} h` : "";
}

/**
 * Ajustes efectivos para lo de fondo: con el modo prendido, Haiku para syncs, lecturas, turnos de
 * sesión que arrancan sesión y el brief de reunión, y la mitad de despertares y lecturas automáticas.
 * Con el corte del 95 %, cero. El chat con el usuario, "¿Cómo salió?" y el repaso del viernes no
 * cambian de modelo acá (lib/models.mjs modelFor). No muta settings.
 */
export function backgroundSettings(settings, sv) {
  const s = { ...(settings || {}) };
  if (!sv) return s;
  if (sv.backgroundModel) s.models = { ...(s.models || {}), sync: sv.backgroundModel, wake: sv.backgroundModel, brief: sv.backgroundModel };
  const f = sv.intervalFactor > 1 ? sv.intervalFactor : 1;
  for (const k of ["autoWakeDailyMax", "fullReadDailyMax"]) {
    if (typeof s[k] !== "number") continue;
    if (!sv.backgroundAllowed) s[k] = 0;
    else if (f > 1) s[k] = Math.floor(s[k] / f);
  }
  return s;
}

/** Texto del tooltip del widget. Con opts.dailySnap suma la línea del uso de hoy (ver usageView). */
export function usageSummary(usage, now = new Date(), opts = {}) {
  const v = usageView(usage, now, opts);
  if (!usage || !usage.at) return "Uso de Claude: sin datos todavía";
  const line = (w) => `${w.label}: ${w.pct === null ? "sin dato" : w.pct + " %"}${w.levelText ? " (" + w.levelText.toLowerCase() + ")" : ""}${w.reset ? ", " + w.reset : ""}`;
  const d = v.daily;
  const daily = d && d.usedTodayPct !== null ? [`Hoy: ${d.usedTodayPct} % de ${d.budgetPct} %${d.over ? " (pasaste el presupuesto del día)" : ""}`] : [];
  return ["Uso de Claude", line(v.five_hour), line(v.seven_day), ...daily, v.updated].join("\n");
}
