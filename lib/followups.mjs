// Seguimientos (data/followups.json): "avisame si Beto no contesta". Cada uno espera un mensaje
// de esa persona hasta una hora; si llega (watcher de Teams o sync de menciones) se cierra solo,
// y si vence es una tarjeta de Te necesitan. Todo por reloj local, sin tokens.
// Lo puro arriba; los helpers de archivo van dentro de runSerialized (no se encolan solos).
import { readJson, writeJsonAtomic } from "./store.mjs";
import { norm, matchPerson } from "./importance.mjs";
import { localTime } from "./time.mjs";

export const EMPTY_FOLLOWUPS = Object.freeze({ version: 1, items: Object.freeze([]) });
export const FOLLOWUP_STATUSES = ["open", "answered", "overdue"];
export const FOLLOWUP_DEFAULT_MINUTES = 120;
export const FOLLOWUP_MAX_MINUTES = 10080; // una semana
export const FOLLOWUP_WHO_MAX = 100;
export const FOLLOWUP_ABOUT_MAX = 300;
const ISO_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?Z$/;
const isObj = (v) => v !== null && typeof v === "object" && !Array.isArray(v);
const isIso = (v) => typeof v === "string" && ISO_RE.test(v) && !Number.isNaN(Date.parse(v));
const clean = (s) => String(s ?? "").replace(/\s+/g, " ").trim();
const docOf = (doc) => (doc && Array.isArray(doc.items) ? doc : { version: 1, items: [] });

/** Minutos válidos de espera: entero de 1 a una semana. */
export const isFollowupMinutes = (m) => Number.isInteger(m) && m >= 1 && m <= FOLLOWUP_MAX_MINUTES;

/** Seguimiento nuevo, abierto. input: { who, about, minutes? (120), source? ("chat") }. Tira Error. */
export function makeFollowup(input, { id, now = new Date() }) {
  const who = clean(input && input.who), about = clean(input && input.about);
  if (!who) throw new Error("El seguimiento necesita a quién esperar.");
  if (who.length > FOLLOWUP_WHO_MAX) throw new Error(`El nombre es demasiado largo (máximo ${FOLLOWUP_WHO_MAX}).`);
  if (!about) throw new Error("El seguimiento necesita sobre qué es.");
  if (about.length > FOLLOWUP_ABOUT_MAX) throw new Error(`El tema es demasiado largo (máximo ${FOLLOWUP_ABOUT_MAX}).`);
  const minutes = input.minutes === undefined || input.minutes === null ? FOLLOWUP_DEFAULT_MINUTES : input.minutes;
  if (!isFollowupMinutes(minutes)) throw new Error(`Los minutos de espera van de 1 a ${FOLLOWUP_MAX_MINUTES}.`);
  const source = clean(input.source) || "chat";
  return { id, who, about, since: now.toISOString(), until: new Date(now.getTime() + minutes * 60000).toISOString(), status: "open", source };
}

export function addFollowup(doc, input, { id, now = new Date() }) {
  const base = docOf(doc);
  if (base.items.some((f) => f.id === id)) throw new Error(`id de seguimiento repetido: ${id}`);
  const item = makeFollowup(input, { id, now });
  return { doc: { ...base, items: [...base.items, item] }, item };
}

export function removeFollowup(doc, id) {
  const base = docOf(doc);
  const removed = base.items.find((f) => f.id === id);
  if (!removed) throw new Error(`No existe el seguimiento ${id}.`);
  return { doc: { ...base, items: base.items.filter((f) => f !== removed) }, removed };
}

/** La misma persona: mismo nombre normalizado, o uno dentro del otro por palabras enteras. */
export function samePerson(who, from) {
  if (!norm(who) || !norm(from)) return false;
  return norm(who) === norm(from) || matchPerson(from, [who]) || matchPerson(who, [from]);
}

/**
 * Un mensaje de esa persona, posterior al alta, cierra sus seguimientos abiertos (answered).
 * Los vencidos quedan como están: su tarjeta ya está en Te necesitan. Sin cambios: el mismo doc.
 */
export function closeOnMessage(doc, msg) {
  const base = docOf(doc);
  const at = Date.parse(msg && msg.at);
  if (Number.isNaN(at)) return { doc, closed: [] };
  const closed = [];
  const items = base.items.map((f) => {
    if (f.status !== "open" || at < Date.parse(f.since) || !samePerson(f.who, msg.from)) return f;
    const next = { ...f, status: "answered" };
    closed.push(next);
    return next;
  });
  return closed.length ? { doc: { ...base, items }, closed } : { doc, closed };
}

/** Abiertos cuyo plazo ya pasó a esta hora. */
export const dueFollowups = (doc, now = new Date()) => docOf(doc).items.filter((f) => f.status === "open" && Date.parse(f.until) <= now.getTime());

/** Marca vencidos los ids dados; extra se suma a cada uno (ej. { queueId }). */
export function markOverdue(doc, ids, extra = {}) {
  const base = docOf(doc);
  const set = new Set(ids);
  return { ...base, items: base.items.map((f) => (set.has(f.id) && f.status === "open" ?{ ...f, ...extra, status: "overdue" } : f)) };
}

/** La tarjeta de Te necesitan de un seguimiento vencido (entrada para normalizeQueueItem). */
export function followupCard(f) {
  return { kind: "followup", from: f.who, title: `Sin respuesta de ${f.who}`, detail: `Esperabas respuesta desde las ${localTime(new Date(f.since))}.`, text: f.about };
}

export function validateFollowups(doc) {
  const errors = [];
  if (!isObj(doc)) return { ok: false, errors: ["followups.json no es un objeto."] };
  if (doc.version !== 1) errors.push("version debe ser 1");
  if (!Array.isArray(doc.items)) return { ok: false, errors: [...errors, "items debe ser una lista"] };
  const ids = new Set();
  doc.items.forEach((f, i) => {
    const w = `items[${i}]`;
    if (!isObj(f)) return errors.push(`${w}: no es un objeto`);
    if (typeof f.id !== "string" || !f.id) errors.push(`${w}.id vacío`);
    else if (ids.has(f.id)) errors.push(`${w}.id repetido`);
    else ids.add(f.id);
    if (!clean(f.who)) errors.push(`${w}.who vacío`);
    if (!clean(f.about)) errors.push(`${w}.about vacío`);
    if (!isIso(f.since) || !isIso(f.until)) errors.push(`${w}: since y until en ISO UTC con Z`);
    if (!FOLLOWUP_STATUSES.includes(f.status)) errors.push(`${w}.status inválido: ${f.status}`);
    if (typeof f.source !== "string" || !f.source) errors.push(`${w}.source vacío`);
  });
  return { ok: errors.length === 0, errors };
}

export async function readFollowups() {
  const doc = await readJson("followups.json");
  return doc && validateFollowups(doc).ok ? doc : { version: 1, items: [] };
}

export async function writeFollowups(doc) {
  const ok = validateFollowups(doc);
  if (!ok.ok) throw new Error(ok.errors.join("; "));
  await writeJsonAtomic("followups.json", doc);
}

/** Cierra en el archivo los seguimientos de quienes escribieron ([{ from, at }]). Dentro de runSerialized. */
export async function closeFollowupsFor(messages) {
  if (!Array.isArray(messages) || !messages.length) return [];
  const before = await readFollowups();
  let doc = before;
  const closed = [];
  for (const m of messages) {
    const r = closeOnMessage(doc, m);
    doc = r.doc;
    closed.push(...r.closed);
  }
  if (closed.length) await writeFollowups(doc);
  return closed;
}
