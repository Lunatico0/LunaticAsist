// Calendario PERSONAL del usuario (data/personal.json). Es solo local: nunca se
// sincroniza ni se manda a Microsoft. Lógica pura: validar, crear, editar,
// borrar, solapamientos y conversión al formato de eventos del calendario.
import { zonedToUtc, isValidIsoUtc } from "./time.mjs";

export const EMPTY_PERSONAL = Object.freeze({ version: 1, events: Object.freeze([]) });
const MAX_MS = 7 * 24 * 60 * 60 * 1000;
const isObj = (v) => v !== null && typeof v === "object" && !Array.isArray(v);

/** Hora a ISO UTC. Sin zona se toma en la zona del perfil. Devuelve null si no se entiende. */
export function normalizeTime(value) {
  if (typeof value !== "string") return null;
  const s = value.trim();
  const local = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2}))?$/.exec(s);
  if (local) {
    const [, y, mo, d, h, mi] = local.map(Number);
    if (mo < 1 || mo > 12 || d < 1 || d > 31 || h > 23 || mi > 59) return null;
    if (new Date(Date.UTC(y, mo - 1, d)).getUTCDate() !== d) return null; // 30/02 y similares
    return zonedToUtc(`${local[1]}-${local[2]}-${local[3]}`, `${local[4]}:${local[5]}`).toISOString();
  }
  if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:\d{2})$/.test(s)) {
    const t = Date.parse(s);
    return Number.isNaN(t) ? null : new Date(t).toISOString();
  }
  return null;
}

function checkTimes(start, end) {
  if (!start) throw new Error("La hora de inicio no es válida (usá AAAA-MM-DDTHH:MM).");
  if (!end) throw new Error("La hora de fin no es válida (usá AAAA-MM-DDTHH:MM).");
  const d = Date.parse(end) - Date.parse(start);
  if (d <= 0) throw new Error("El fin tiene que ser después del inicio.");
  if (d > MAX_MS) throw new Error("Un evento personal no puede durar más de 7 días.");
}

function cleanTitle(t) {
  const s = String(t ?? "").replace(/\s+/g, " ").trim();
  if (!s) throw new Error("Falta el título.");
  if (s.length > 200) throw new Error("El título es demasiado largo.");
  return s;
}

/** Evento nuevo a partir de lo que manda la UI o el asistente. Tira Error con el motivo. */
// createdBy: "user" (lo cargó el usuario) o "asistente". Los eventos viejos guardados con
// otro valor siguen valiendo tal cual: nada valida ni compara ese campo.
export function makeEvent(input, { id, now = new Date(), by = "user" }) {
  const title = cleanTitle(input && input.title);
  const start = normalizeTime(input && input.start);
  const end = normalizeTime(input && input.end);
  checkTimes(start, end);
  const ts = now.toISOString();
  const ev = { id, title, start, end, notes: String((input && input.notes) || "").slice(0, 2000), createdBy: by, createdAt: ts, updatedAt: ts };
  // Bloque de foco (4.3): el modo foco lo trata como una reunión. Solo se guarda si viene true.
  if (input && input.focus === true) ev.focus = true;
  return ev;
}

export function validatePersonal(doc) {
  const errors = [];
  if (!isObj(doc)) return { ok: false, errors: ["El calendario personal no es un objeto."] };
  if (doc.version !== 1) errors.push("version debe ser 1");
  if (!Array.isArray(doc.events)) return { ok: false, errors: [...errors, "events debe ser una lista"] };
  const ids = new Set();
  doc.events.forEach((e, i) => {
    const w = `events[${i}]`;
    if (!isObj(e)) return errors.push(`${w}: no es un objeto`);
    if (typeof e.id !== "string" || !e.id) errors.push(`${w}.id vacío`);
    else if (ids.has(e.id)) errors.push(`${w}.id repetido`);
    else ids.add(e.id);
    if (typeof e.title !== "string" || !e.title.trim()) errors.push(`${w}.title vacío`);
    if (!isValidIsoUtc(e.start) || !isValidIsoUtc(e.end)) errors.push(`${w}: start y end en ISO UTC con Z`);
    else if (Date.parse(e.end) <= Date.parse(e.start)) errors.push(`${w}: end tiene que ser después de start`);
    if ("focus" in e && e.focus !== undefined && typeof e.focus !== "boolean") errors.push(`${w}.focus tiene que ser true o false`);
  });
  return { ok: errors.length === 0, errors };
}

/** Cambia solo los campos pedidos (title, start, end, notes). */
export function updateEvent(doc, id, patch, now = new Date()) {
  const i = doc.events.findIndex((e) => e.id === id);
  if (i < 0) throw new Error(`No existe el evento personal ${id}.`);
  const before = doc.events[i];
  const after = { ...before };
  if ("title" in patch) after.title = cleanTitle(patch.title);
  if ("start" in patch) after.start = normalizeTime(patch.start);
  if ("end" in patch) after.end = normalizeTime(patch.end);
  if ("notes" in patch) after.notes = String(patch.notes || "").slice(0, 2000);
  checkTimes(after.start, after.end);
  after.updatedAt = now.toISOString();
  const events = doc.events.slice();
  events[i] = after;
  return { doc: { ...doc, events }, before, after };
}

export function removeEvent(doc, id) {
  const removed = doc.events.find((e) => e.id === id);
  if (!removed) throw new Error(`No existe el evento personal ${id}.`);
  return { doc: { ...doc, events: doc.events.filter((e) => e.id !== id) }, removed };
}

export function restoreEvent(doc, event) {
  if (doc.events.some((e) => e.id === event.id)) throw new Error("Ese evento ya existe.");
  return { ...doc, events: [...doc.events, event] };
}

/** Eventos (de cualquier capa) que se pisan con ev. Tocarse en el borde no cuenta. */
export function findOverlaps(ev, others) {
  const s = Date.parse(ev.start), e = Date.parse(ev.end);
  return (others || []).filter((o) => o && o.id !== ev.id && !o.isCancelled && !o.isAllDay
    && Date.parse(o.start) < e && Date.parse(o.end) > s);
}

/** Al formato de eventos que usa el calendario (como los de Outlook, con kind: "personal"; focus: true si es un bloque de foco). */
export function toCalendarEvents(doc) {
  return ((doc && doc.events) || []).map((e) => {
    const ev = { id: e.id, subject: e.title, start: e.start, end: e.end, isAllDay: false, kind: "personal", notes: e.notes || "" };
    if (e.focus === true) ev.focus = true;
    return ev;
  });
}
