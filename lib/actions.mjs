// Acciones que el asistente pide desde el chat, sin tener permiso de escritura:
// termina su respuesta con bloques ```asistente-action {json}```, el server los
// parsea, los valida contra este esquema y los aplica. Todo lo de acá es puro.
import { INBOX_STATUSES } from "./validate.mjs";
import { makeEvent, updateEvent, removeEvent, restoreEvent, normalizeTime } from "./personal.mjs";
import { makeNote, updateNote, setNoteDone, removeNote, NOTE_TEXT_MAX, NOTE_PROJECT_MAX } from "./notes.mjs";
import { getProfile } from "./profile.mjs";
import { localTime } from "./time.mjs";
import { addFollowup, removeFollowup, isFollowupMinutes, FOLLOWUP_WHO_MAX, FOLLOWUP_ABOUT_MAX, FOLLOWUP_MAX_MINUTES } from "./followups.mjs";
import { sanitizeProject, appendMemory, MEMORY_TEXT_MAX } from "./memory.mjs";

const TZ_LABEL = getProfile().locale.tzLabel;
const hhmm = (iso) => localTime(new Date(iso));

export const ACTION_TYPES = ["sync.calendar", "sync.inbox", "inbox.setStatus", "plan.toggle", "plan.add", "plan.remove", "plan.move", "plan.update", "personal.add", "personal.update", "personal.remove", "session.open", "note.add", "note.update", "note.done", "followup.add", "memory.add"];
// Solo para deshacer: el modelo no las puede pedir.
const INTERNAL_TYPES = ["plan.restore", "personal.restore", "note.remove", "followup.remove", "memory.restore"];

const BLOCK_RE = /```asistente-action[ \t]*\r?\n([\s\S]*?)```/g;
const DATE_KEY = /^\d{4}-\d{2}-\d{2}$/;
const HHMM = /^([01]\d|2[0-3]):[0-5]\d$/;
const isObj = (v) => v !== null && typeof v === "object" && !Array.isArray(v);
const str = (v) => typeof v === "string" && v.trim().length > 0;
const ISO_UTC = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?Z$/;
/** Errores de text y project de una nota (los dos opcionales acá; note.add exige text aparte). */
function noteFieldErrors(a, type) {
  const out = [];
  if ("text" in a && !str(a.text)) out.push(`${type}: text no puede estar vacío.`);
  else if ("text" in a && a.text.trim().length > NOTE_TEXT_MAX) out.push(`${type}: text demasiado largo (máximo ${NOTE_TEXT_MAX}).`);
  if ("project" in a && a.project !== null && typeof a.project !== "string") out.push(`${type}: project es texto o null.`);
  else if (typeof a.project === "string" && a.project.trim().length > NOTE_PROJECT_MAX) out.push(`${type}: project demasiado largo (máximo ${NOTE_PROJECT_MAX}).`);
  return out;
}

/** Separa el texto visible de las acciones. items: [{ action } | { error, raw }]. */
export function parseActions(text) {
  const items = [];
  const clean = String(text ?? "").replace(BLOCK_RE, (_, body) => {
    try {
      const v = JSON.parse(body.trim());
      for (const a of Array.isArray(v) ? v : [v]) items.push({ action: a });
    } catch (e) {
      items.push({ error: `JSON inválido en la acción: ${e.message}`, raw: body.trim().slice(0, 300) });
    }
    return "";
  }).replace(/\n{3,}/g, "\n\n").trim();
  return { clean, items };
}

/** Valida una acción. internal: permite los tipos de deshacer. */
export function validateAction(a, { internal = false } = {}) {
  const errors = [];
  if (!isObj(a)) return { ok: false, errors: ["La acción no es un objeto."] };
  const allowed = internal ? [...ACTION_TYPES, ...INTERNAL_TYPES] : ACTION_TYPES;
  if (!allowed.includes(a.type)) return { ok: false, errors: [`Tipo de acción desconocido: ${a.type}`] };
  switch (a.type) {
    case "sync.calendar":
    case "sync.inbox":
      break;
    case "inbox.setStatus":
      if (!str(a.id) && !str(a.from)) errors.push("inbox.setStatus necesita id o from.");
      if (!INBOX_STATUSES.includes(a.status)) errors.push(`Estado inválido: ${a.status}`);
      break;
    case "plan.toggle":
      if (!DATE_KEY.test(a.date || "")) errors.push("plan.toggle necesita date AAAA-MM-DD.");
      if (!str(a.id) && !str(a.text)) errors.push("plan.toggle necesita id o text.");
      if (typeof a.done !== "boolean") errors.push("plan.toggle necesita done true o false.");
      break;
    case "plan.add":
      if (!DATE_KEY.test(a.date || "")) errors.push("plan.add necesita date AAAA-MM-DD.");
      if (a.time !== undefined && a.time !== null && !HHMM.test(a.time)) errors.push("plan.add: time es HH:MM o null.");
      if (!str(a.text)) errors.push("plan.add necesita text.");
      if ("meeting" in a && !str(a.meeting)) errors.push("plan.add: meeting es el título (o id) de la reunión.");
      if (a.leadMin !== undefined && a.leadMin !== null && !(Number.isInteger(a.leadMin) && a.leadMin >= 0 && a.leadMin <= 1440)) errors.push("plan.add: leadMin son minutos (0 a 1440).");
      break;
    case "plan.remove":
      if (!DATE_KEY.test(a.date || "")) errors.push("plan.remove necesita date AAAA-MM-DD.");
      if (!str(a.id) && !str(a.text)) errors.push("plan.remove necesita id o text.");
      break;
    case "plan.move":
      if (!DATE_KEY.test(a.date || "")) errors.push("plan.move necesita date AAAA-MM-DD.");
      if (!str(a.id)) errors.push("plan.move necesita id.");
      if (!DATE_KEY.test(a.toDate || "")) errors.push("plan.move necesita toDate AAAA-MM-DD.");
      if (a.time !== undefined && a.time !== null && !HHMM.test(a.time)) errors.push("plan.move: time es HH:MM o null.");
      break;
    case "plan.update":
      if (!DATE_KEY.test(a.date || "")) errors.push("plan.update necesita date AAAA-MM-DD.");
      if (!str(a.id)) errors.push("plan.update necesita id.");
      if (!["text", "time"].some((k) => k in a)) errors.push("plan.update no cambia nada.");
      if ("text" in a && !str(a.text)) errors.push("plan.update: text no puede estar vacío.");
      if ("time" in a && a.time !== null && !HHMM.test(a.time)) errors.push("plan.update: time es HH:MM o null.");
      break;
    case "plan.restore":
      if (!DATE_KEY.test(a.date || "") || !isObj(a.item) || !str(a.item.id)) errors.push("plan.restore necesita date y el item.");
      break;
    case "personal.add":
      if (!str(a.title)) errors.push("personal.add necesita title.");
      if (!normalizeTime(a.start)) errors.push(`personal.add necesita start (AAAA-MM-DDTHH:MM, ${TZ_LABEL}).`);
      if (!normalizeTime(a.end)) errors.push(`personal.add necesita end (AAAA-MM-DDTHH:MM, ${TZ_LABEL}).`);
      break;
    case "personal.update":
      if (!str(a.id)) errors.push("personal.update necesita id.");
      if (!["title", "start", "end", "notes"].some((k) => k in a)) errors.push("personal.update no cambia nada.");
      if ("start" in a && !normalizeTime(a.start)) errors.push("personal.update: start inválido.");
      if ("end" in a && !normalizeTime(a.end)) errors.push("personal.update: end inválido.");
      break;
    case "personal.remove":
      if (!str(a.id)) errors.push("personal.remove necesita id.");
      break;
    case "session.open":
      if (!str(a.prompt)) errors.push("session.open necesita prompt (el pedido completo para la sesión nueva).");
      else if (a.prompt.length > 8000) errors.push("session.open: prompt demasiado largo (máximo 8000).");
      if (!str(a.project) && !str(a.path)) errors.push("session.open necesita project o path.");
      if ("name" in a && (!str(a.name) || a.name.length > 60 || /[\r\n]/.test(a.name))) errors.push("session.open: name es un nombre corto de una línea.");
      break;
    case "personal.restore":
      if (!isObj(a.event) || !str(a.event.id)) errors.push("personal.restore necesita el evento.");
      break;
    case "note.add":
      if (!("text" in a)) errors.push("note.add necesita text.");
      errors.push(...noteFieldErrors(a, "note.add"));
      break;
    case "note.update":
      if (!str(a.id)) errors.push("note.update necesita id.");
      if (!["text", "project"].some((k) => k in a)) errors.push("note.update no cambia nada.");
      errors.push(...noteFieldErrors(a, "note.update"));
      break;
    case "note.done":
      if (!str(a.id)) errors.push("note.done necesita id.");
      if (typeof a.done !== "boolean") errors.push("note.done necesita done true o false.");
      // doneAt solo viaja en el deshacer: devuelve la fecha original al volver a marcarla.
      if ("doneAt" in a && (!internal || !ISO_UTC.test(String(a.doneAt)))) errors.push("note.done no lleva doneAt.");
      break;
    case "note.remove":
      if (!str(a.id)) errors.push("note.remove necesita id.");
      break;
    case "followup.add":
      if (!str(a.who)) errors.push("followup.add necesita who (a quién esperar).");
      else if (a.who.trim().length > FOLLOWUP_WHO_MAX) errors.push(`followup.add: who demasiado largo (máximo ${FOLLOWUP_WHO_MAX}).`);
      if (!str(a.about)) errors.push("followup.add necesita about (sobre qué).");
      else if (a.about.trim().length > FOLLOWUP_ABOUT_MAX) errors.push(`followup.add: about demasiado largo (máximo ${FOLLOWUP_ABOUT_MAX}).`);
      if (a.minutes !== undefined && a.minutes !== null && !isFollowupMinutes(a.minutes)) errors.push(`followup.add: minutes es un entero de 1 a ${FOLLOWUP_MAX_MINUTES}.`);
      if ("source" in a && !str(a.source)) errors.push("followup.add: source es texto.");
      break;
    case "followup.remove":
      if (!str(a.id)) errors.push("followup.remove necesita id.");
      break;
    case "memory.add":
      if (!sanitizeProject(a.project)) errors.push("memory.add necesita project (el nombre del proyecto).");
      if (!str(a.text)) errors.push("memory.add necesita text.");
      else if (a.text.trim().length > MEMORY_TEXT_MAX) errors.push(`memory.add: text demasiado largo (máximo ${MEMORY_TEXT_MAX}).`);
      break;
    case "memory.restore":
      if (!sanitizeProject(a.project) || typeof a.content !== "string") errors.push("memory.restore necesita project y content.");
      break;
  }
  return { ok: errors.length === 0, errors, action: a };
}

const LABEL = { pendiente: "pendiente", decidido: "decidido", respondido: "respondido", descartado: "descartado" };

export function applyInbox(doc, a) {
  const items = doc.items || [];
  let target = a.id ? items.find((i) => i.id === a.id) : null;
  if (!target && a.from) {
    const q = String(a.from).toLowerCase();
    const hits = items.filter((i) => String(i.from).toLowerCase().includes(q));
    const pend = hits.filter((i) => i.status === "pendiente");
    const pool = pend.length ? pend : hits;
    if (pool.length > 1) throw new Error(`Hay ${pool.length} items de "${a.from}": decime cuál por id.`);
    target = pool[0];
  }
  if (!target) throw new Error(`No encontré en "Para responder" nada de ${a.id || a.from}.`);
  const prev = target.status;
  const next = { ...doc, items: items.map((i) => (i === target ? { ...i, status: a.status } : i)) };
  return { doc: next, summary: `${target.from}: ${LABEL[a.status]}`, undo: { type: "inbox.setStatus", id: target.id, status: prev } };
}

const byTime = (x, y) => (x.time ? 0 : 1) - (y.time ? 0 : 1) || String(x.time || "").localeCompare(String(y.time || ""));

/** El item por id o, si no, por texto (uno solo). */
function findPlanItem(list, a) {
  let it = a.id ? list.find((i) => i.id === a.id) : null;
  if (!it && a.text) {
    const q = String(a.text).toLowerCase();
    const hits = list.filter((i) => i.text.toLowerCase().includes(q));
    if (hits.length > 1) throw new Error(`Hay ${hits.length} items del plan que dicen "${a.text}".`);
    it = hits[0];
  }
  if (!it) throw new Error(`No encontré ese item en el plan del ${a.date}.`);
  return it;
}

// La hora de un item ligado la pone la reunión (prep.mjs): cambiarla a mano se perdería en el próximo sync.
const notLinked = (it, what) => {
  if (it.meetingRef) throw new Error(`"${it.text.slice(0, 60)}" está ligado a la reunión ${it.meetingRef.subject || it.meetingRef.id}: su hora sale de la reunión, no se puede ${what}.`);
};

export function applyPlan(doc, a, { newId } = {}) {
  const days = { ...(doc.days || {}) };
  const list = (days[a.date] || []).slice();
  if (a.type === "plan.toggle") {
    const it = findPlanItem(list, a);
    days[a.date] = list.map((i) => (i === it ? { ...i, done: a.done } : i));
    return { doc: { ...doc, days }, summary: `Plan: "${it.text.slice(0, 60)}" ${a.done ? "hecho" : "pendiente"}`, undo: { type: "plan.toggle", date: a.date, id: it.id, done: it.done } };
  }
  if (a.type === "plan.add") {
    const it = { id: newId, time: a.time || null, text: String(a.text).trim(), done: false };
    if (a.meeting) {
      // La hora real la pone el server al recalcular contra el calendario.
      it.meetingRef = /^AAM/i.test(a.meeting) ? { id: a.meeting, date: a.date } : { subject: String(a.meeting).trim(), date: a.date };
      it.leadMin = Number.isInteger(a.leadMin) ? a.leadMin : null;
    }
    days[a.date] = [...list, it].sort(byTime);
    return { doc: { ...doc, days }, summary: `Plan del ${a.date}: agregué "${it.text.slice(0, 60)}"`, undo: { type: "plan.remove", date: a.date, id: newId } };
  }
  if (a.type === "plan.remove") {
    const it = findPlanItem(list, a);
    const index = list.indexOf(it);
    days[a.date] = list.filter((i) => i !== it);
    return { doc: { ...doc, days }, summary: `Plan: saqué "${it.text.slice(0, 60)}"`, undo: { type: "plan.restore", date: a.date, item: it, index } };
  }
  if (a.type === "plan.restore") {
    if (list.some((i) => i.id === a.item.id)) throw new Error("Ese item ya está en el plan.");
    // Vuelve tal cual (id, hora, estado, reunión ligada) y en la posición que tenía.
    const at = Number.isInteger(a.index) ? Math.min(Math.max(a.index, 0), list.length) : list.length;
    days[a.date] = [...list.slice(0, at), { ...a.item }, ...list.slice(at)];
    return { doc: { ...doc, days }, summary: `Plan: volví a poner "${a.item.text.slice(0, 60)}"`, undo: { type: "plan.remove", date: a.date, id: a.item.id } };
  }
  if (a.type === "plan.move") {
    const it = findPlanItem(list, { date: a.date, id: a.id });
    notLinked(it, "mover");
    const target = a.toDate === a.date ? list.filter((i) => i !== it) : (days[a.toDate] || []).slice();
    if (target.some((i) => i.id === it.id)) throw new Error(`Ya hay un item ${it.id} en el plan del ${a.toDate}.`);
    const moved = { ...it, time: a.time === undefined ? it.time ?? null : a.time };
    if (a.toDate !== a.date) days[a.date] = list.filter((i) => i !== it);
    days[a.toDate] = [...target, moved].sort(byTime);
    const when = a.toDate === a.date ? `a las ${moved.time || "sin hora"}` : `al ${a.toDate}${moved.time ? ` a las ${moved.time}` : ""}`;
    return { doc: { ...doc, days }, summary: `Plan: pasé "${it.text.slice(0, 60)}" ${when}`, undo: { type: "plan.move", date: a.toDate, id: it.id, toDate: a.date, time: it.time ?? null } };
  }
  if (a.type === "plan.update") {
    const it = findPlanItem(list, { date: a.date, id: a.id });
    if ("time" in a) notLinked(it, "cambiar su hora");
    const next = { ...it };
    const undo = { type: "plan.update", date: a.date, id: it.id };
    if ("text" in a) { next.text = String(a.text).trim(); undo.text = it.text; }
    if ("time" in a) { next.time = a.time; undo.time = it.time ?? null; }
    const rest = list.map((i) => (i === it ? next : i));
    days[a.date] = "time" in a ? rest.sort(byTime) : rest;
    return { doc: { ...doc, days }, summary: `Plan: cambié "${next.text.slice(0, 60)}"${"time" in a ? ` (${next.time || "sin hora"})` : ""}`, undo };
  }
  throw new Error(`applyPlan no maneja ${a.type}`);
}

export function applyPersonal(doc, a, { newId, now = new Date(), by = "asistente" } = {}) {
  const base = doc && Array.isArray(doc.events) ? doc : { version: 1, events: [] };
  if (a.type === "personal.add") {
    const ev = makeEvent(a, { id: newId, now, by });
    return { doc: { ...base, events: [...base.events, ev] }, summary: `Personal: agregué "${ev.title}"`, undo: { type: "personal.remove", id: ev.id }, event: ev };
  }
  if (a.type === "personal.update") {
    const patch = {};
    for (const k of ["title", "start", "end", "notes"]) if (k in a) patch[k] = a[k];
    const r = updateEvent(base, a.id, patch, now);
    const b = r.before;
    return { doc: r.doc, summary: `Personal: cambié "${r.after.title}"`, undo: { type: "personal.update", id: b.id, title: b.title, start: b.start, end: b.end, notes: b.notes || "" }, event: r.after };
  }
  if (a.type === "personal.remove") {
    const r = removeEvent(base, a.id);
    return { doc: r.doc, summary: `Personal: borré "${r.removed.title}"`, undo: { type: "personal.restore", event: r.removed } };
  }
  if (a.type === "personal.restore") {
    return { doc: restoreEvent(base, a.event), summary: `Personal: volví a poner "${a.event.title}"`, undo: { type: "personal.remove", id: a.event.id } };
  }
  throw new Error(`applyPersonal no maneja ${a.type}`);
}

const noteLabel = (n) => `"${n.text.length > 60 ? n.text.slice(0, 57).trimEnd() + "..." : n.text}"`;

export function applyNotes(doc, a, { newId, now = new Date() } = {}) {
  const base = doc && Array.isArray(doc.notes) ? doc : { version: 1, notes: [] };
  if (a.type === "note.add") {
    const n = makeNote(a, { id: newId, now });
    return { doc: { ...base, notes: [...base.notes, n] }, summary: `Nota: agregué ${noteLabel(n)}`, undo: { type: "note.remove", id: n.id }, note: n };
  }
  if (a.type === "note.update") {
    const patch = {};
    for (const k of ["text", "project"]) if (k in a) patch[k] = a[k];
    const r = updateNote(base, a.id, patch, now);
    return { doc: r.doc, summary: `Nota: cambié ${noteLabel(r.after)}`, undo: { type: "note.update", id: r.before.id, text: r.before.text, project: r.before.project }, note: r.after };
  }
  if (a.type === "note.done") {
    const r = setNoteDone(base, a.id, a.done, now, { at: a.doneAt || null });
    const undo = r.before.doneAt ? { type: "note.done", id: r.before.id, done: true, doneAt: r.before.doneAt } : { type: "note.done", id: r.before.id, done: false };
    return { doc: r.doc, summary: `Nota: ${noteLabel(r.after)} ${a.done ? "hecha" : "pendiente de nuevo"}`, undo, note: r.after };
  }
  if (a.type === "note.remove") {
    const r = removeNote(base, a.id);
    return { doc: r.doc, summary: `Nota: saqué ${noteLabel(r.removed)}`, undo: null };
  }
  throw new Error(`applyNotes no maneja ${a.type}`);
}

export function applyFollowups(doc, a, { newId, now = new Date() } = {}) {
  if (a.type === "followup.add") {
    const r = addFollowup(doc, { who: a.who, about: a.about, minutes: a.minutes, source: a.source }, { id: newId, now });
    return { doc: r.doc, summary: `Seguimiento: te aviso si ${r.item.who} no contesta antes de las ${hhmm(r.item.until)}`, undo: { type: "followup.remove", id: r.item.id }, followup: r.item };
  }
  if (a.type === "followup.remove") {
    const r = removeFollowup(doc, a.id);
    return { doc: r.doc, summary: `Seguimiento: saqué el de ${r.removed.who}`, undo: null };
  }
  throw new Error(`applyFollowups no maneja ${a.type}`);
}

/** Memoria del proyecto (5.1): content es el texto actual del archivo. Tira MEMORY_FULL pasado el tope. */
export function applyMemory(content, a) {
  const cur = String(content || "");
  if (a.type === "memory.add") {
    const text = String(a.text).replace(/\s+/g, " ").trim();
    return { content: appendMemory(cur, text, a.project), summary: `Memoria de ${a.project}: agregué "${text}"`, undo: { type: "memory.restore", project: a.project, content: cur } };
  }
  if (a.type === "memory.restore") {
    return { content: a.content, summary: `Memoria de ${a.project}: volvió a como estaba`, undo: null };
  }
  throw new Error(`applyMemory no maneja ${a.type}`);
}
