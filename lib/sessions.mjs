// Registro de sesiones (data/sessions.json): índice DERIVADO de los eventos que ya pasan por
// el server, sin heartbeat. Eventos: "in" (mensaje entrante de una sesión: agent-reply o
// transcript), "out" (pedido saliente hacia una sesión), "open" (session.open), "close" (la cerrás
// a mano) y "reopen". El estado de cada sesión no se guarda: se calcula con sessionState.
// "inactiva" es sin actividad en más de 24 horas, no proceso cerrado; "cerrada" es la que cerraste
// vos (closedAt) y se reabre sola si llega actividad posterior. Lógica pura.
import { isValidIsoUtc, localDateKey } from "./time.mjs";
import { openItems } from "./queue.mjs";

export const EMPTY_SESSIONS = Object.freeze({ version: 1, sessions: Object.freeze({}) });
export const SESSION_EVENT_TYPES = ["in", "out", "open", "close", "reopen"];
export const OPENED_BY = ["asistente", "usuario"];
// Quién cerró: "usuario" con el botón, "auto" lo cierra lib/liveness.mjs al ver que el proceso murió.
export const CLOSED_BY = ["usuario", "auto"];
// En orden de prioridad: el primero que aplica gana.
export const SESSION_STATES = ["cerrada", "te necesita", "respondió", "trabajando", "inactiva", "en espera"];
export const IDLE_HOURS = 4;
export const INACTIVE_HOURS = 24;
const SUMMARY_MAX = 200;

const isObj = (v) => v !== null && typeof v === "object" && !Array.isArray(v);
const str = (v) => (typeof v === "string" ? v.replace(/\s+/g, " ").trim() : "");
const clip = (s, n) => (s.length > n ? s.slice(0, n - 3).trimEnd() + "..." : s);
// Espacios colapsados, sin bordes y en minúsculas: el registro guarda el nombre con str() y la
// cola guarda el from tal cual, así "Acme  API" y "acme api" son la misma sesión. public/hoy.js
// (sessionKey) usa la misma regla.
export const keyOf = (name) => String(name).replace(/\s+/g, " ").trim().toLowerCase();
const ms = (iso) => (iso ? Date.parse(iso) : NaN);
const docOf = (doc) => (doc && isObj(doc.sessions) ? doc : EMPTY_SESSIONS);
const later = (a, b) => (!a || ms(b) > ms(a) ? b : a);

/**
 * Aplica un evento y devuelve el índice nuevo (no muta). event: { type, name, at (ISO UTC),
 * project?, cwd?, openedBy? (solo open), by? (solo close: "usuario" o "auto"), summary? o text? (solo in) }. Un evento más viejo que
 * lo registrado no retrocede las fechas. "open" cuenta como pedido saliente: lleva un prompt.
 */
export function applySessionEvent(index, event) {
  if (!isObj(event)) throw new Error("El evento de sesión tiene que ser un objeto.");
  const errors = [];
  if (!SESSION_EVENT_TYPES.includes(event.type)) errors.push(`type de evento inválido: ${event.type} (va in, out, open, close o reopen).`);
  const name = str(event.name);
  if (!name) errors.push("El evento necesita name (el nombre de la sesión).");
  else if (name.length > 100) errors.push("name es demasiado largo.");
  if (!isValidIsoUtc(event.at)) errors.push("at tiene que ser una fecha ISO UTC.");
  if (event.type === "close" && event.by !== undefined && !CLOSED_BY.includes(event.by)) errors.push(`by inválido: ${event.by} (va usuario o auto).`);
  if (event.type === "open" && !OPENED_BY.includes(event.openedBy)) errors.push(`openedBy inválido: ${event.openedBy} (va asistente o usuario).`);
  if (errors.length) throw new Error(errors.join(" "));
  const base = docOf(index);
  const key = keyOf(name);
  const prev = base.sessions[key] || { name, project: null, cwd: null, openedBy: null, lastInAt: null, lastOutAt: null, lastSummary: null, closedAt: null, closedBy: null };
  // Una entrada vieja cerrada sin closedBy cuenta como cerrada a mano.
  const e = { ...prev, closedAt: prev.closedAt || null, closedBy: prev.closedAt ? prev.closedBy || "usuario" : null };
  // Actividad posterior al cierre la reabre; una más vieja (transcript reimportado) no la toca.
  if (e.closedAt && ["in", "out", "open"].includes(event.type) && ms(event.at) > ms(e.closedAt)) { e.closedAt = null; e.closedBy = null; }
  if (event.type === "close") { e.closedAt = event.at; e.closedBy = event.by || "usuario"; }
  if (event.type === "reopen") { e.closedAt = null; e.closedBy = null; }
  if (str(event.project)) e.project = str(event.project);
  if (str(event.cwd)) e.cwd = String(event.cwd).trim();
  if (event.type === "in" && later(prev.lastInAt, event.at) === event.at) {
    e.lastInAt = event.at;
    const summary = str(event.summary) || str(event.text);
    if (summary) e.lastSummary = clip(summary, SUMMARY_MAX);
  }
  if (event.type === "out" || event.type === "open") e.lastOutAt = later(prev.lastOutAt, event.at);
  if (event.type === "open") e.openedBy = event.openedBy;
  return { ...base, sessions: { ...base.sessions, [key]: e } };
}

const lastActivity = (e) => Math.max(...[ms(e.lastInAt), ms(e.lastOutAt)].filter((n) => !Number.isNaN(n)), -Infinity);

/**
 * Estado calculado, el primero que aplica gana:
 *  "cerrada"      la cerraste a mano (closedAt) y no llegó actividad nueva: gana sobre todo,
 *  "te necesita"  tiene un ítem abierto en la cola (con los movidos que reaparecen hoy),
 *  "respondió"    la última respuesta es posterior al último pedido y llegó en las últimas idleHours,
 *  "trabajando"   el último pedido es posterior a la última respuesta y tiene menos de 24 horas,
 *  "inactiva"     más de 24 horas sin actividad (o ninguna registrada),
 *  "en espera"    el resto.
 */
export function sessionState(entry, queue, now = new Date(), { idleHours = IDLE_HOURS } = {}) {
  if (entry.closedAt) return "cerrada";
  const key = keyOf(entry.name);
  if (openItems(queue, localDateKey(now)).some((i) => keyOf(i.from || "") === key)) return "te necesita";
  const inAt = ms(entry.lastInAt), outAt = ms(entry.lastOutAt);
  const t = now.getTime();
  const hasIn = !Number.isNaN(inAt), hasOut = !Number.isNaN(outAt);
  if (hasIn && (!hasOut || inAt > outAt) && t - inAt <= idleHours * 3600 * 1000) return "respondió";
  if (hasOut && (!hasIn || outAt > inAt) && t - outAt < INACTIVE_HOURS * 3600 * 1000) return "trabajando";
  const last = lastActivity(entry);
  if (last === -Infinity || t - last > INACTIVE_HOURS * 3600 * 1000) return "inactiva";
  return "en espera";
}

/** Todas las sesiones con su estado, la de actividad más reciente primero. */
export function listSessions(index, queue, now = new Date(), opts = {}) {
  return Object.values(docOf(index).sessions)
    .map((e) => ({ ...e, state: sessionState(e, queue, now, opts) }))
    .sort((a, b) => lastActivity(b) - lastActivity(a) || a.name.localeCompare(b.name));
}

export function validateSessions(doc) {
  const errors = [];
  if (!isObj(doc)) return { ok: false, errors: ["El registro de sesiones no es un objeto."] };
  if (doc.version !== 1) errors.push("version debe ser 1");
  if (!isObj(doc.sessions)) return { ok: false, errors: [...errors, "sessions debe ser un objeto { nombre: sesión }"] };
  for (const [k, e] of Object.entries(doc.sessions)) {
    const w = `sessions[${k}]`;
    if (!isObj(e)) { errors.push(`${w}: no es un objeto`); continue; }
    if (!str(e.name)) errors.push(`${w}.name vacío`);
    else if (keyOf(e.name) !== k) errors.push(`${w}: la clave tiene que ser el nombre en minúsculas`);
    for (const f of ["project", "cwd", "lastSummary"]) if (e[f] !== null && typeof e[f] !== "string") errors.push(`${w}.${f} es texto o null`);
    if (e.openedBy !== null && !OPENED_BY.includes(e.openedBy)) errors.push(`${w}.openedBy es asistente, usuario o null`);
    if (e.closedAt !== undefined && e.closedAt !== null && !isValidIsoUtc(e.closedAt)) errors.push(`${w}.closedAt es null o ISO UTC`);
    if (e.closedBy !== undefined && e.closedBy !== null && !CLOSED_BY.includes(e.closedBy)) errors.push(`${w}.closedBy es usuario, auto o null`);
    for (const f of ["lastInAt", "lastOutAt"]) if (e[f] !== null && !isValidIsoUtc(e[f])) errors.push(`${w}.${f} es null o ISO UTC`);
  }
  return { ok: errors.length === 0, errors };
}
