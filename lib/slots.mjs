// Reservar foco y proponer horarios (4.3), pedidos en lenguaje natural desde el chat.
// - "Reservame foco a la tarde": UNA llamada corta con outlook_find_available_time busca un hueco
//   libre de verdad. El conector no crea eventos: la respuesta trae "Abrir en Outlook" con el evento
//   cargado y el usuario toca Guardar. Si el bloque es personal, se guarda directo en el calendario
//   personal con focus: true (el modo foco lo trata como una reunión).
// - "Proponele a X tres horarios": find_meeting_availability con su mail (de people.json, nunca
//   adivinado) y el mensaje listo para abrir en Teams (2.1).
// Lo que se entiende del pedido, la ventana y la elección del hueco son puros; la llamada recibe run
// inyectable. Son pedidos del usuario: van en primer plano (el modelo de Ajustes, sin modo ahorro).
import { buildSyncArgs, runClaude } from "./claude.mjs";
import { zonedToUtc, localDateKey, localTime, localMinutes, addDays, weekdayOf, dayName, shortDate } from "./time.mjs";
import { getProfile, utcOffsetLabel } from "./profile.mjs";
import { toCalendarEvents } from "./personal.mjs";
import { findPerson } from "./people.mjs";
import { FOCUS_SUBJECT, outlookEventLink, teamsChatLink, mdUrl } from "../public/hoy.js";
import { effectiveModel } from "./models.mjs";

const P = getProfile();
const USER = P.user.displayName;
const M365 = "mcp__claude_ai_Microsoft_365__";
export const FOCUS_TOOL = `${M365}outlook_find_available_time`;
export const PROPOSE_TOOL = `${M365}find_meeting_availability`;

// Valores por defecto (la fuente no los define): hora local del perfil.
export const FOCUS_MINUTES = 60;
export const PERIODS = { manana: { from: "09:00", to: "13:00" }, tarde: { from: "14:00", to: "19:00" }, dia: { from: "09:00", to: "19:00" } };
export const PROPOSE_COUNT = 3;
export const PROPOSE_MINUTES = 30;
export const PROPOSE_SEARCH_DAYS = 5; // días corridos desde hoy en los que se buscan horarios
export const WORK_HOURS = { from: "09:00", to: "18:00" };
export const WORK_DAYS = [1, 2, 3, 4, 5]; // lunes a viernes
const MIN_MINUTES = 15, MAX_MINUTES = 480; // lo que aceptan las herramientas
const MAX_CANDIDATES = 20;
const CALL_TIMEOUT_MS = 90 * 1000;
const STEP_MS = 15 * 60000;

const SLOTS_ROLE = `Sos un proceso del ${P.app.name}. Solo leés disponibilidad de Microsoft 365 y la devolvés con StructuredOutput. Nunca creás eventos ni mandás mensajes, mails o invitaciones. No inventes datos.`;

export const SLOTS_SCHEMA = {
  type: "object",
  required: ["slots"],
  properties: {
    slots: { type: "array", items: { type: "object", required: ["start", "end"], properties: { start: { type: "string" }, end: { type: "string" } } } },
  },
};

/** Minúsculas, sin acentos, espacios colapsados y sin puntuación en los bordes. */
const normText = (s) => String(s || "").toLowerCase().normalize("NFD").replace(/\p{M}/gu, "").replace(/\s+/g, " ").trim()
  .replace(/^[¡¿\s,]+/, "").replace(/[\s.!?,;:…]+$/, "");

const WORD_NUM = { un: 1, una: 1, dos: 2, tres: 3, cuatro: 4, cinco: 5, seis: 6, siete: 7, ocho: 8 };
const clampMinutes = (n) => Math.min(MAX_MINUTES, Math.max(MIN_MINUTES, Math.round(n)));

/** Duración pedida en minutos ("2 horas", "hora y media", "45 min", "media hora"), o null si no dice. */
function durationOf(t) {
  let total = 0, found = false;
  const h = /\b(\d{1,3}|un|una|dos|tres|cuatro|cinco|seis|siete|ocho)\s*(?:h|hs|horas?)\b(\s+y\s+media)?/.exec(t);
  if (h) { total += (/^\d/.test(h[1]) ? Number(h[1]) : WORD_NUM[h[1]]) * 60 + (h[2] ? 30 : 0); found = true; }
  else if (/\bmedia\s+hora\b/.test(t)) { total += 30; found = true; }
  const m = /\b(\d{1,3})\s*(?:m|min|mins|minutos?)\b/.exec(t);
  if (m) { total += Number(m[1]); found = true; }
  return found && total > 0 ? clampMinutes(total) : null;
}

const FOCUS_VERB = /^(?:che\s+)?(?:reserv(?:a|ame|ar|ate)|bloque(?:a|ame|ar))\b/;

/**
 * "Reservame foco a la tarde" -> { personal, period: "manana"|"tarde"|"dia", dayOffset: 0|1|2, minutes }.
 * null si no es un pedido de foco (tiene que empezar con reservar o bloquear y decir foco).
 */
export function parseFocusRequest(text) {
  const t = normText(text);
  if (!FOCUS_VERB.test(t) || !/\bfoco\b/.test(t)) return null;
  let period = "dia";
  if (/\b(?:a|por|en|de)\s+la\s+tarde\b/.test(t)) period = "tarde";
  else if (/\b(?:a|por|en|de)\s+la\s+manana\b/.test(t)) period = "manana";
  const rest = t.replace(/\b(?:a|por|en|de)\s+la\s+manana\b/g, " ");
  const dayOffset = /\bpasado\s+manana\b/.test(rest) ? 2 : /\bmanana\b/.test(rest) ? 1 : 0;
  return { personal: /\bpersonal\b/.test(t), period, dayOffset, minutes: durationOf(t) || FOCUS_MINUTES };
}

const PROPOSE_RE = /^(?:che,?\s+)?(?:propon[eé]le|propon[eé]|ofrec[eé]le|pasale|mandale)\s+a\s+(.+?)\s+(?:(?:tres|3|unos|algunos|un\s+par\s+de)\s+)?(?:horarios?|opciones\s+de\s+horario)\b(.*)$/i;

/** "Proponele a Ana Gomez tres horarios" -> { name: "Ana Gomez", minutes }. null si no es ese pedido. */
export function parseProposeRequest(text) {
  const m = PROPOSE_RE.exec(String(text || "").replace(/\s+/g, " ").trim());
  if (!m) return null;
  const name = m[1].replace(/^@/, "").trim();
  if (!name) return null;
  return { name, minutes: durationOf(normText(m[2])) || PROPOSE_MINUTES };
}

const ceilStep = (ms) => Math.ceil(ms / STEP_MS) * STEP_MS;
const iso = (ms) => new Date(ms).toISOString();
const utcArg = (s) => String(s).replace(/\.\d{3}Z$/, "Z");

/**
 * La ventana de búsqueda del foco: la franja del día pedido en la zona del perfil. Hoy arranca desde
 * ahora (redondeado a 15 min). Si no entra el bloque pedido, null (la franja ya pasó).
 */
export function focusWindow({ period = "dia", dayOffset = 0, minutes = FOCUS_MINUTES } = {}, now = new Date()) {
  const p = PERIODS[period] || PERIODS.dia;
  const dateKey = addDays(localDateKey(now), dayOffset);
  let start = zonedToUtc(dateKey, p.from).getTime();
  const end = zonedToUtc(dateKey, p.to).getTime();
  if (dayOffset === 0) start = Math.max(start, ceilStep(now.getTime()));
  if (end - start < minutes * 60000) return null;
  return { start: iso(start), end: iso(end), dateKey };
}

/** Los huecos que devolvió la llamada: solo los válidos, ordenados por inicio y sin repetidos. */
export function parseSlots(value) {
  const seen = new Set();
  return ((value && Array.isArray(value.slots)) ? value.slots : [])
    .map((s) => ({ s: Date.parse(s && s.start), e: Date.parse(s && s.end) }))
    .filter((x) => Number.isFinite(x.s) && Number.isFinite(x.e) && x.e > x.s && !seen.has(x.s) && seen.add(x.s))
    .sort((a, b) => a.s - b.s);
}

const asRanges = (slots) => (Array.isArray(slots) && slots.length && "s" in slots[0] ? slots : parseSlots({ slots }));

/**
 * El primer hueco de `minutes` dentro de la ventana que no pisa nada de busy (eventos personales o
 * del calendario, sin cancelados ni de día completo). Si pisa algo, corre el inicio al fin de eso.
 */
export function pickFocusSlot(slots, { window, minutes, busy = [] }) {
  const ws = Date.parse(window.start), we = Date.parse(window.end), len = minutes * 60000;
  const blocks = (busy || []).filter((b) => b && !b.isCancelled && !b.isAllDay)
    .map((b) => ({ s: Date.parse(b.start), e: Date.parse(b.end) })).filter((b) => Number.isFinite(b.s) && Number.isFinite(b.e));
  for (const r of asRanges(slots)) {
    let a = Math.max(r.s, ws);
    const b = Math.min(r.e, we);
    while (a + len <= b) {
      const hit = blocks.filter((x) => x.s < a + len && x.e > a);
      if (!hit.length) return { start: iso(a), end: iso(a + len) };
      a = ceilStep(Math.max(...hit.map((x) => x.e)));
    }
  }
  return null;
}

/**
 * Hasta `count` horarios de `minutes` en horario laboral (WORK_HOURS, WORK_DAYS, zona del perfil),
 * desde ahora. Primero uno por día; si faltan, completa con otros del mismo día. Ordenados.
 */
export function pickProposals(slots, { now = new Date(), minutes = PROPOSE_MINUTES, count = PROPOSE_COUNT } = {}) {
  const from = toMin(WORK_HOURS.from), to = toMin(WORK_HOURS.to), len = minutes * 60000;
  const ok = asRanges(slots).filter((r) => {
    if (r.s < now.getTime() || r.e - r.s < len) return false;
    const day = localDateKey(new Date(r.s));
    if (!WORK_DAYS.includes(weekdayOf(day))) return false;
    const m = localMinutes(new Date(r.s));
    return m >= from && m + minutes <= to;
  }).map((r) => ({ start: iso(r.s), end: iso(r.s + len), day: localDateKey(new Date(r.s)) }));
  const picked = [], days = new Set();
  for (const s of ok) if (picked.length < count && !days.has(s.day)) { picked.push(s); days.add(s.day); }
  for (const s of ok) if (picked.length < count && !picked.includes(s)) picked.push(s);
  return picked.sort((a, b) => Date.parse(a.start) - Date.parse(b.start)).map(({ start, end }) => ({ start, end }));
}

/** Largo mínimo del hueco que se ofrece en el Calendario, y el tope de lo que se reserva de un tirón. */
export const FOCUS_SLOT_MINUTES = 90;
export const FOCUS_MAX_MINUTES = 180;
export const FOCUS_SEARCH_DAYS = 5; // días corridos desde hoy

/**
 * Huecos libres para reservar foco, sacados de los eventos que ya hay (Outlook y personal), sin llamar
 * a nadie. Dentro de WORK_HOURS y WORK_DAYS, de al menos `minutes`, sin pisar busy (sin cancelados ni
 * de día completo, igual que pickFocusSlot). Hoy arranca desde ahora (redondeado a 15 min). Cada hueco
 * se corta en FOCUS_MAX_MINUTES. Hasta `count`: primero uno por día y después el resto. Ordenados.
 */
export function freeFocusSlots(busy, { now = new Date(), minutes = FOCUS_SLOT_MINUTES, count = PROPOSE_COUNT, days = FOCUS_SEARCH_DAYS } = {}) {
  const len = minutes * 60000, cap = Math.max(len, FOCUS_MAX_MINUTES * 60000);
  const blocks = (busy || []).filter((b) => b && !b.isCancelled && !b.isAllDay)
    .map((b) => ({ s: Date.parse(b.start), e: Date.parse(b.end) })).filter((b) => Number.isFinite(b.s) && Number.isFinite(b.e))
    .sort((a, b) => a.s - b.s);
  const today = localDateKey(now);
  const perDay = [];
  for (let i = 0; i < days; i++) {
    const key = addDays(today, i);
    if (!WORK_DAYS.includes(weekdayOf(key))) continue;
    let cur = zonedToUtc(key, WORK_HOURS.from).getTime();
    const end = zonedToUtc(key, WORK_HOURS.to).getTime();
    if (i === 0) cur = Math.max(cur, ceilStep(now.getTime()));
    const gaps = [];
    for (const b of blocks) {
      if (b.e <= cur) continue;
      if (b.s >= end) break;
      if (b.s - cur >= len) gaps.push({ s: cur, e: b.s });
      cur = Math.max(cur, b.e);
    }
    if (end - cur >= len) gaps.push({ s: cur, e: end });
    if (gaps.length) perDay.push(gaps.map((g) => ({ start: iso(g.s), end: iso(Math.min(g.e, g.s + cap)) })));
  }
  const picked = perDay.map((g) => g[0]).slice(0, count);
  for (const g of perDay) for (const x of g.slice(1)) if (picked.length < count) picked.push(x);
  return picked.sort((a, b) => Date.parse(a.start) - Date.parse(b.start));
}

function toMin(hhmm) {
  const [h, m] = hhmm.split(":").map(Number);
  return h * 60 + m;
}

const dayLabel = (isoStr) => {
  const key = localDateKey(new Date(isoStr));
  return `${dayName(key)} ${shortDate(key)}`;
};
const range = (s) => `${localTime(new Date(s.start))} a ${localTime(new Date(s.end))}`;
const COUNT_WORDS = ["", "un horario", "dos horarios", "tres horarios"];

/** El mensaje para la otra persona: saludo con el nombre de pila y un horario por línea. */
export function proposeMessage(name, slots, minutes = PROPOSE_MINUTES) {
  const first = String(name || "").trim().split(/\s+/)[0] || "";
  const what = COUNT_WORDS[slots.length] || `${slots.length} horarios`;
  const head = `Hola${first ? " " + first : ""}, te paso ${what} para una reunión de ${minutes} min (${P.locale.tzLabel}). ¿Te queda bien ${slots.length === 1 ? "ese" : "alguno"}?`;
  return [head, ...slots.map((s) => `- ${dayLabel(s.start)}, ${range(s)}`)].join("\n");
}

// ----- las llamadas -----

/** Buscar foco en el calendario propio. */
export function focusPrompt({ window, minutes, now = new Date() }) {
  return [
    `Tarea: buscar huecos libres en el calendario de Outlook de ${USER} para un bloque de foco de ${minutes} minutos.`,
    `1. Cargá la herramienta con ToolSearch: select:${FOCUS_TOOL}`,
    `2. Llamala UNA vez con afterDateTime ${utcArg(window.start)}, beforeDateTime ${utcArg(window.end)}, durationMinutes ${minutes}, maxCandidates ${MAX_CANDIDATES} y participants vacío (su propio calendario). ${USER} está en ${P.locale.tzLabel} (${utcOffsetLabel(P.locale.timezone, now)}).`,
    "3. Devolvé con StructuredOutput { slots: [{ start, end }] } con los huecos que devolvió, start y end en UTC ISO 8601 terminado en Z (la herramienta los da en hora local con su timeZone: convertilos). Si no hay ninguno, slots vacío.",
  ].join("\n");
}

/** Horarios libres en común con otra persona. */
export function proposePrompt({ email, after, before, minutes, now = new Date() }) {
  return [
    `Tarea: buscar horarios libres en común entre ${USER} y otra persona para una reunión de ${minutes} minutos.`,
    `1. Cargá la herramienta con ToolSearch: select:${PROPOSE_TOOL}`,
    `2. Llamala UNA vez con participants ["${email}"] (${USER} entra sola como organizadora), afterDateTime ${utcArg(after)}, beforeDateTime ${utcArg(before)}, duration ${minutes} y maxCandidates ${MAX_CANDIDATES}. ${USER} está en ${P.locale.tzLabel} (${utcOffsetLabel(P.locale.timezone, now)}).`,
    "3. Devolvé con StructuredOutput { slots: [{ start, end }] } con los horarios que devolvió, start y end en UTC ISO 8601 terminado en Z (la herramienta los da en hora local con su timeZone: convertilos). Si no hay ninguno, slots vacío.",
  ].join("\n");
}

const defaultRun = ({ prompt, model, tools }) => runClaude({
  args: buildSyncArgs({ schema: SLOTS_SCHEMA, tools, model, systemPrompt: SLOTS_ROLE }),
  prompt, cwd: P.workspace.cwd, timeoutMs: CALL_TIMEOUT_MS,
}).promise;

/** Una llamada: { ok, slots, cost, usage } o { ok: false, text } con el motivo para el usuario. */
async function callSlots({ prompt, tools, settings, run, saving = false }) {
  let res;
  try { res = await run({ prompt, model: effectiveModel(settings, "sync", { saving }), tools }); } catch (e) {
    return { ok: false, text: `No pude consultar el calendario: ${String((e && e.message) || e).slice(0, 200)}` };
  }
  const r = (res && res.result) || {};
  const cost = r.cost, usage = r.usage;
  if (!res) return { ok: false, text: "No pude consultar el calendario." };
  if (res.limited) return { ok: false, text: "Claude Code se quedó sin uso disponible: no pude consultar el calendario.", cost, usage };
  if (res.timedOut) return { ok: false, text: "La consulta al calendario tardó demasiado y la corté.", cost, usage };
  let s = r.structured;
  if (s === undefined && r.text) { try { s = JSON.parse(r.text); } catch { s = null; } }
  if (!r.ok || !s || !Array.isArray(s.slots)) return { ok: false, text: "La consulta al calendario no devolvió horarios.", cost, usage };
  return { ok: true, slots: parseSlots(s), cost, usage };
}

const PERIOD_WORDS = { manana: "la mañana", tarde: "la tarde", dia: "el día" };
const whenWord = (dayOffset) => (dayOffset === 0 ? "de hoy" : dayOffset === 1 ? "de mañana" : "de pasado mañana");

/**
 * "Reservame foco": busca el hueco y, si es personal, lo guarda (apply: la cadena de acciones) con
 * focus: true; si no, devuelve el link de Outlook. { ok, text, actions?, cost, usage }.
 * events: el calendario de Outlook; personal: data/personal.json (para no pisar lo personal).
 */
export async function focusTurn({ args, now = new Date(), settings = {}, saving = false, events = [], personal = null, apply, run = defaultRun }) {
  const req = { personal: false, period: "dia", dayOffset: 0, minutes: FOCUS_MINUTES, ...(args || {}) };
  const window = focusWindow(req, now);
  if (!window) return { ok: true, text: `${capital(PERIOD_WORDS[req.period] || "el día")} ${whenWord(req.dayOffset)} ya pasó (o no entra un bloque de ${req.minutes} min). Pedímelo para mañana, por ejemplo "reservame foco mañana a la tarde".` };
  const r = await callSlots({ prompt: focusPrompt({ window, minutes: req.minutes, now }), tools: [FOCUS_TOOL], settings, run, saving });
  if (!r.ok) return r;
  const busy = [...(Array.isArray(events) ? events : []), ...toCalendarEvents(personal)];
  const slot = pickFocusSlot(r.slots, { window, minutes: req.minutes, busy });
  const base = { cost: r.cost, usage: r.usage };
  if (!slot) return { ok: true, text: `No encontré un hueco libre de ${req.minutes} min en ${PERIOD_WORDS[req.period]} ${whenWord(req.dayOffset)}.`, ...base };
  const when = `${dayLabel(slot.start)}, de ${range(slot)}`;
  if (req.personal) {
    const res = await apply({ type: "personal.add", title: FOCUS_SUBJECT, start: slot.start, end: slot.end, notes: "Reservado por el asistente.", focus: true });
    const action = { type: "personal.add", ok: Boolean(res && res.ok), summary: (res && res.summary) || null, error: (res && res.error) || null, undo: (res && res.undo) || null, undone: false };
    if (!action.ok) return { ok: false, text: `Encontré ${when} pero no pude guardarlo: ${action.error || "error desconocido"}.`, ...base };
    return { ok: true, text: `Listo: reservé foco el ${when} en tu calendario personal. Mientras dure, los avisos que no son urgentes esperan.`, actions: [action], ...base };
  }
  const link = outlookEventLink({ subject: FOCUS_SUBJECT, start: slot.start, end: slot.end, body: "Bloque de foco reservado desde el asistente." });
  return { ok: true, text: `Encontré un hueco libre el ${when}.\n\n[Abrir en Outlook](${link})\n\nOutlook se abre con el evento cargado: tocá Guardar para reservarlo.`, ...base };
}

const capital = (s) => s.charAt(0).toUpperCase() + s.slice(1);

/**
 * "Proponele a X tres horarios": busca a X en people.json (nunca adivina el mail), una llamada con
 * find_meeting_availability y el mensaje listo para Teams. { ok, text, cost?, usage? }.
 */
export async function proposeTurn({ args, now = new Date(), settings = {}, saving = false, people, run = defaultRun }) {
  const name = String((args && args.name) || "").trim();
  const minutes = (args && args.minutes) || PROPOSE_MINUTES;
  const who = findPerson(people, name);
  if (!who) return { ok: true, text: `No encontré a ${name} en people.json, así que no tengo su mail y no lo voy a adivinar. Se guarda solo cuando el sync de Teams ve un mensaje suyo.` };
  if (who.ambiguous) return { ok: true, text: `Hay varias personas que coinciden con "${name}": ${who.ambiguous.join(", ")}. Decime cuál con el nombre completo.` };
  const after = iso(ceilStep(now.getTime()));
  const before = zonedToUtc(addDays(localDateKey(now), PROPOSE_SEARCH_DAYS), "00:00").toISOString();
  const r = await callSlots({ prompt: proposePrompt({ email: who.email, after, before, minutes, now }), tools: [PROPOSE_TOOL], settings, run, saving });
  if (!r.ok) return r;
  const base = { cost: r.cost, usage: r.usage };
  const slots = pickProposals(r.slots, { now, minutes });
  if (!slots.length) return { ok: true, text: `No encontré horarios libres en común con ${name} en horario laboral en los próximos ${PROPOSE_SEARCH_DAYS} días.`, ...base };
  const message = proposeMessage(name, slots, minutes);
  const link = mdUrl(teamsChatLink(who.email, message));
  const quote = message.split("\n").map((l) => `> ${l}`).join("\n");
  const open = link ? `\n\n[Abrir en Teams](${link})` : "";
  return { ok: true, text: `Horarios libres para vos y ${name}:\n\n${quote}${open}`, ...base };
}
