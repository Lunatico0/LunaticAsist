// Notas de mejora (data/notes.json): ideas de fixes y mejoras chicas que el usuario dicta
// sobre las apps, para proponer. No son tareas ni van por día. Lógica pura: la usan las
// acciones (lib/actions.mjs), el contexto del modelo y la vista Hoy (se sirve en /lib/notes.mjs).
import { localDateKey, shortDate } from "./time.mjs";

export const EMPTY_NOTES = Object.freeze({ version: 1, notes: Object.freeze([]) });
export const NOTE_TEXT_MAX = 1000;
export const NOTE_PROJECT_MAX = 60;
const ISO_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?Z$/;
const isObj = (v) => v !== null && typeof v === "object" && !Array.isArray(v);
const isIso = (v) => typeof v === "string" && ISO_RE.test(v) && !Number.isNaN(Date.parse(v));

function cleanText(t) {
  const s = String(t ?? "").replace(/\s+/g, " ").trim();
  if (!s) throw new Error("La nota necesita texto.");
  if (s.length > NOTE_TEXT_MAX) throw new Error(`El texto de la nota es demasiado largo (máximo ${NOTE_TEXT_MAX}).`);
  return s;
}

/** null, undefined o vacío: sin proyecto. */
function cleanProject(p) {
  if (p === undefined || p === null) return null;
  if (typeof p !== "string") throw new Error("El proyecto de la nota es un texto.");
  const s = p.replace(/\s+/g, " ").trim();
  if (s.length > NOTE_PROJECT_MAX) throw new Error(`El proyecto de la nota es demasiado largo (máximo ${NOTE_PROJECT_MAX}).`);
  return s || null;
}

const docOf = (doc) => (doc && Array.isArray(doc.notes) ? doc : { version: 1, notes: [] });

function findIndex(doc, id) {
  const i = doc.notes.findIndex((n) => n.id === id);
  if (i < 0) throw new Error(`No existe la nota ${id}.`);
  return i;
}

/** Nota nueva, abierta. Tira Error con el motivo. */
export function makeNote(input, { id, now = new Date() }) {
  const ts = now.toISOString();
  return { id, text: cleanText(input && input.text), project: cleanProject(input && input.project), createdAt: ts, updatedAt: ts, doneAt: null };
}

export function validateNotes(doc) {
  const errors = [];
  if (!isObj(doc)) return { ok: false, errors: ["Las notas no son un objeto."] };
  if (doc.version !== 1) errors.push("version debe ser 1");
  if (!Array.isArray(doc.notes)) return { ok: false, errors: [...errors, "notes debe ser una lista"] };
  const ids = new Set();
  doc.notes.forEach((n, i) => {
    const w = `notes[${i}]`;
    if (!isObj(n)) return errors.push(`${w}: no es un objeto`);
    if (typeof n.id !== "string" || !n.id) errors.push(`${w}.id vacío`);
    else if (ids.has(n.id)) errors.push(`${w}.id repetido`);
    else ids.add(n.id);
    if (typeof n.text !== "string" || !n.text.trim()) errors.push(`${w}.text vacío`);
    if (n.project !== null && typeof n.project !== "string") errors.push(`${w}.project es texto o null`);
    if (!isIso(n.createdAt) || !isIso(n.updatedAt)) errors.push(`${w}: createdAt y updatedAt en ISO UTC con Z`);
    if (n.doneAt !== null && !isIso(n.doneAt)) errors.push(`${w}.doneAt es null o ISO UTC con Z`);
  });
  return { ok: errors.length === 0, errors };
}

/** Cambia solo lo pedido (text, project). project null la deja sin proyecto. */
export function updateNote(doc, id, patch, now = new Date()) {
  const base = docOf(doc);
  const i = findIndex(base, id);
  const before = base.notes[i];
  const after = { ...before };
  if ("text" in patch) after.text = cleanText(patch.text);
  if ("project" in patch) after.project = cleanProject(patch.project);
  after.updatedAt = now.toISOString();
  const notes = base.notes.slice();
  notes[i] = after;
  return { doc: { ...base, notes }, before, after };
}

/** Marca o desmarca. Marcar una ya hecha no le cambia la fecha; at fuerza la fecha (deshacer). */
export function setNoteDone(doc, id, done, now = new Date(), { at = null } = {}) {
  const base = docOf(doc);
  const i = findIndex(base, id);
  const before = base.notes[i];
  const doneAt = done ? (at || before.doneAt || now.toISOString()) : null;
  const after = doneAt === before.doneAt ? before : { ...before, doneAt, updatedAt: now.toISOString() };
  const notes = base.notes.slice();
  notes[i] = after;
  return { doc: { ...base, notes }, before, after };
}

export function removeNote(doc, id) {
  const base = docOf(doc);
  const removed = base.notes[findIndex(base, id)];
  return { doc: { ...base, notes: base.notes.filter((n) => n.id !== id) }, removed };
}

export function restoreNote(doc, note) {
  const base = docOf(doc);
  if (base.notes.some((n) => n.id === note.id)) throw new Error("Esa nota ya existe.");
  return { ...base, notes: [...base.notes, note] };
}

const byCreated = (a, b) => String(a.createdAt).localeCompare(String(b.createdAt));

/**
 * Lo que muestra la vista Hoy: todas las abiertas y las hechas HOY (zona del perfil), la más
 * vieja primero. Una hecha queda en su lugar (tachada) y desaparece al día siguiente.
 */
export function visibleNotes(doc, now = new Date()) {
  const today = localDateKey(now);
  return docOf(doc).notes
    .filter((n) => !n.doneAt || localDateKey(new Date(n.doneAt)) === today)
    .sort(byCreated);
}

const dayNumber = (key) => Date.UTC(+key.slice(0, 4), +key.slice(5, 7) - 1, +key.slice(8, 10)) / 86400000;

/** "desde hoy", "desde ayer", "desde hace N días" (hasta 13) o "desde el D/MM". */
export function noteAgeLabel(note, now = new Date()) {
  const key = localDateKey(new Date(note.createdAt));
  const days = dayNumber(localDateKey(now)) - dayNumber(key);
  if (days <= 0) return "desde hoy";
  if (days === 1) return "desde ayer";
  if (days < 14) return `desde hace ${days} días`;
  return `desde el ${shortDate(key)}`;
}

const clip = (s, n) => (s.length > n ? s.slice(0, n - 3).trimEnd() + "..." : s);

/** Notas abiertas para el contexto del modelo: una línea compacta por nota, con su id. "" si no hay. */
export function openNotesPrompt(doc) {
  const open = docOf(doc).notes.filter((n) => !n.doneAt).sort(byCreated);
  if (!open.length) return "";
  return ["Notas de mejora abiertas (id [proyecto]: texto):", ...open.map((n) => `- ${n.id}${n.project ? ` [${clip(n.project, 60)}]` : ""}: ${clip(n.text, 160)}`)].join("\n");
}
