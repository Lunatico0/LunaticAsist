// Lógica pura de "¿corresponde correr ahora?". Sin IO: recibe la hora, los
// ajustes y el estado, devuelve decisiones. Todo se decide en la zona del perfil.
import { localDateKey, localMinutes, parseHHMM, zonedParts, TZ } from "./time.mjs";
import { DEFAULT_IMPORTANT_GROUPS, DEFAULT_IMPORTANT_PEOPLE } from "./importance.mjs";
import { DEFAULT_USAGE_ALERT_PCT } from "./usage.mjs";

export const DEFAULT_SETTINGS = Object.freeze({
  active: true,
  vacationUntil: null, // "YYYY-MM-DD" inclusive
  workdays: [1, 2, 3, 4, 5], // 0 domingo a 6 sábado
  closeTime: "18:00",
  provider: "claude", // "claude" | "openai"
  autoFallback: true,
  // Modelo de Claude por tipo de trabajo (lib/models.mjs modelFor): vacío usa el recomendado de cada uno.
  models: {},
  openai: { baseUrl: "http://localhost:11434/v1", model: "llama3.1", apiKeyEnv: "" },
  theme: "dark",
  // Grupos y personas importantes de arranque: los del perfil (teams). Ajustes los pisa.
  importantGroups: DEFAULT_IMPORTANT_GROUPS.map((g) => ({ ...g })),
  importantPeople: [...DEFAULT_IMPORTANT_PEOPLE],
  importanceVersion: 4,
  fullReadDailyMax: 20,
  prepLeadMinutes: 120,
  widget: true,
  widgetSound: true,
  teamsBubble: "importantes",
  // Modo foco (lib/focus.mjs): durante una reunión del calendario el widget junta los avisos que no son urgentes.
  focusMode: true,
  // Brief antes de la reunión (lib/brief.mjs): tope de llamadas por día para leer Teams.
  briefDailyMax: 6,
  // "¿Cómo salió?" al terminar una reunión de Outlook (lib/debrief.mjs).
  debriefPrompt: true,
  liveChat: true,
  // Tareas de Planner (lib/planner.mjs): con false no se crean tarjetas; las tareas siguen sin marcar.
  plannerTasks: true,
  autoWakeDailyMax: 15,
  // Respuesta de sesión con la conversación fría: "esperar" (al próximo mensaje) o "preguntar" (ítem de cola con el costo estimado).
  coldPolicy: "esperar",
  usageAlertPct: DEFAULT_USAGE_ALERT_PCT, // aviso de uso semanal desde este %, de 50 a 100
  dailyUsagePct: null, // presupuesto diario en % de la semanal; null: 100 / días hábiles
  // Modo ahorro (lib/usage.mjs savingState): "auto" | "always" | "never". "never" también saca el corte del 95 %.
  savingMode: "auto",
});

/**
 * Jobs automáticos: una vez por día, al arrancar o desde las 08:00 si el server ya estaba prendido.
 * mail (2.2) además repite cada everyMinutes en horario laboral (de from a closeTime); en modo
 * ahorro el intervalo se multiplica por intervalFactor (2: cada 4 h).
 */
export const JOBS = Object.freeze({
  calendar: Object.freeze({ daily: true, from: "08:00" }),
  inbox: Object.freeze({ daily: true, from: "08:00" }),
  mail: Object.freeze({ from: "08:00", everyMinutes: 120 }),
});

const SNOOZE_MS = 30 * 60 * 1000;

/**
 * ¿El asistente está encendido para lo automático? reason dice por qué no.
 * state.workToday ("Trabajo hoy", fecha local) gana sobre vacaciones y día no hábil solo ese día:
 * a las 00:00 deja de coincidir con hoy y se vence sola. No prende un asistente inactivo ni
 * deshace "Cerrar todo".
 */
export function assistantStatus(now, settings, state = {}) {
  const s = { ...DEFAULT_SETTINGS, ...(settings || {}) };
  const today = localDateKey(now);
  if (!s.active) return { on: false, reason: "inactivo" };
  if (state && state.personalToday === today) return { on: false, reason: "personal" };
  const workToday = Boolean(state && state.workToday === today);
  if (!workToday) {
    if (s.vacationUntil && today <= s.vacationUntil) return { on: false, reason: "vacaciones" };
    const wd = zonedParts(now, TZ).weekday;
    if (!s.workdays.includes(wd)) return { on: false, reason: "no-habil" };
  }
  const c = state && state.closing;
  if (c && c.date === today && c.closedForToday) return { on: false, reason: "cerrado-hoy" };
  return { on: true, reason: null };
}

const STATUS_REASON = Object.freeze({ inactivo: "asistente inactivo", vacaciones: "vacaciones", "no-habil": "día no hábil", "cerrado-hoy": "cerrado por hoy", personal: "sin trabajo hoy" });

/** La pregunta unica de si corre lo de trabajo (Teams, Outlook, Planner, vigias, arranque, cierre). */
export function workFlowOn(now, settings, state) {
  return assistantStatus(now, settings, state || {}).on;
}

/**
 * Por qué el proceso vivo no corresponde ahora (null si corresponde). Cada corte tiene su nombre
 * para que server.log diga cuál fue. La hora de cierre no corta nada: solo "Cerrar" (cerrado por hoy).
 * wakeOk viene de wakeAllowed (lib/livechat.mjs). backgroundOk es savingState().backgroundAllowed
 * (lib/usage.mjs): desde el 95 % semanal el vivo no queda despierto, sus despertares son de fondo.
 */
export function liveBlockReason(now, settings, state = {}, { wakeOk = true, convId = null, backgroundOk = true } = {}) {
  const s = { ...DEFAULT_SETTINGS, ...(settings || {}) };
  if (s.liveChat === false) return "chat vivo apagado";
  if (s.provider === "openai") return "proveedor openai";
  const st = assistantStatus(now, s, state || {});
  if (!st.on) return STATUS_REASON[st.reason] || st.reason;
  if (!backgroundOk) return "modo ahorro: semanal al 95 %";
  if (!wakeOk) return "tope de despertares del día";
  if (!convId) return "sin conversación activa";
  return null;
}

/**
 * ¿Hay que correr el job ahora? Una vez por día (zona del perfil), aunque falle: el reintento es manual.
 * Un job con everyMinutes, ya corrido hoy, repite cuando pasó ese intervalo (por intervalFactor) y
 * solo en horario laboral; arrancar el server no saltea el intervalo.
 */
export function isJobDue(job, { now, settings, state = {}, startup = false, running = false, intervalFactor = 1 }) {
  if (running) return false;
  if (!assistantStatus(now, settings, state).on) return false;
  const def = JOBS[job];
  if (!def) throw new Error(`Job desconocido: ${job}`);
  const last = state.lastRuns && state.lastRuns[job];
  if (last && localDateKey(new Date(last)) === localDateKey(now)) {
    if (!def.everyMinutes) return false;
    const mins = localMinutes(now);
    const close = parseHHMM({ ...DEFAULT_SETTINGS, ...(settings || {}) }.closeTime);
    if (mins < parseHHMM(def.from) || (close !== null && mins >= close)) return false;
    const f = intervalFactor > 1 ? intervalFactor : 1;
    return now.getTime() - Date.parse(last) >= def.everyMinutes * f * 60000;
  }
  if (startup) return true;
  return localMinutes(now) >= parseHHMM(def.from);
}

/**
 * Los jobs que tocan ahora. saving: savingState() (lib/usage.mjs). En el corte del 95 % semanal
 * (backgroundAllowed false) ninguno; en modo ahorro los que repiten van más espaciados.
 * isRunning(job): si ese sync ya está corriendo.
 */
export function dueJobs({ now, settings, state = {}, startup = false, saving = null, isRunning = () => false }) {
  if (saving && saving.backgroundAllowed === false) return [];
  const intervalFactor = (saving && saving.intervalFactor) || 1;
  return Object.keys(JOBS).filter((job) => isJobDue(job, { now, settings, state, startup, running: isRunning(job), intervalFactor }));
}

/**
 * Cierre del día. Devuelve:
 *  "prompt"  hay que preguntar ahora,
 *  "pending" ya se preguntó y no contestó,
 *  "none"    nada que hacer.
 */
export function closingDecision(now, settings, closing = {}, state = {}) {
  const s = { ...DEFAULT_SETTINGS, ...(settings || {}) };
  const st = assistantStatus(now, s, { ...(state || {}), closing });
  if (!st.on) return "none";
  const today = localDateKey(now);
  const close = parseHHMM(s.closeTime);
  if (close === null || localMinutes(now) < close) return "none";
  const c = closing && closing.date === today ? closing : {};
  if (c.workLate || c.closedForToday) return "none";
  if (c.pending) return "pending";
  if (c.snoozeUntil && now.getTime() < Date.parse(c.snoozeUntil)) return "none";
  return "prompt";
}

/** Día del repaso semanal (5.4): viernes (0 domingo a 6 sábado). */
export const WEEKLY_WEEKDAY = 5;

/**
 * Repaso del viernes (lib/weekly.mjs): ¿hay que armarlo ahora? El viernes desde la hora del cierre,
 * con el asistente encendido, una sola vez por semana (state.weekly.date es la fecha del último).
 * weekday solo lo cambia un server de test (ASISTENTE_WEEKLY_DAY), para probarlo cualquier día.
 */
export function weeklyDue(now, settings, state = {}, { weekday = WEEKLY_WEEKDAY } = {}) {
  const s = { ...DEFAULT_SETTINGS, ...(settings || {}) };
  if (!assistantStatus(now, s, state || {}).on) return false;
  if (zonedParts(now, TZ).weekday !== weekday) return false;
  const close = parseHHMM(s.closeTime);
  if (close === null || localMinutes(now) < close) return false;
  return !(state && state.weekly && state.weekly.date === localDateKey(now));
}

/** Estado del cierre después de preguntar o de una respuesta. */
export function applyClosingAnswer(closing, answer, now) {
  const today = localDateKey(now);
  const base = closing && closing.date === today ? { ...closing } : { date: today };
  base.date = today;
  switch (answer) {
    case "prompted":
      return { ...base, pending: true, promptedAt: now.toISOString(), snoozeUntil: null };
    case "snooze":
      return { ...base, pending: false, snoozeUntil: new Date(now.getTime() + SNOOZE_MS).toISOString() };
    case "late":
      return { ...base, pending: false, workLate: true, snoozeUntil: null };
    case "close":
      return { ...base, pending: false, closedForToday: true, snoozeUntil: null };
    case "reopen":
      return { ...base, pending: false, closedForToday: false, snoozeUntil: null };
    default:
      throw new Error(`Respuesta de cierre desconocida: ${answer}`);
  }
}

/** Para start.bat --morning: ¿abrimos el asistente hoy? state lleva la marca workToday. */
export function morningShouldStart(now, settings, state = {}) {
  return assistantStatus(now, settings, state || {}).on;
}

/** "Trabajo hoy": on la marca con la fecha local de hoy, off la borra. Son opuestos del modo personal. */
export function applyWorkToday(state, on, now) {
  const next = { ...(state || {}) };
  if (on) { next.workToday = localDateKey(now); delete next.personalToday; }
  else delete next.workToday;
  return next;
}

/**
 * "Sin trabajo hoy" (campo personalToday por compatibilidad): saca a la app del flujo de trabajo
 * (workFlowOn) hasta las 00:00, cualquier día sea hábil o no. on la marca con la fecha local de hoy
 * y borra "Trabajo hoy" (son opuestos); off la borra.
 */
export function applyPersonalMode(state, on, now) {
  const next = { ...(state || {}) };
  if (on) { next.personalToday = localDateKey(now); delete next.workToday; }
  else delete next.personalToday;
  return next;
}

