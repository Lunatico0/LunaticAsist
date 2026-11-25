// Validación de los JSON de data/. El sync solo reemplaza un archivo si el
// resultado pasa estas reglas; si no, se conserva el anterior y se muestra el error.
import { isValidIsoUtc } from "./time.mjs";

const isObj = (v) => v !== null && typeof v === "object" && !Array.isArray(v);
const isStr = (v) => typeof v === "string";
const nonEmpty = (v) => isStr(v) && v.trim().length > 0;
const DATE_KEY = /^\d{4}-\d{2}-\d{2}$/;
const HHMM = /^([01]\d|2[0-3]):[0-5]\d$/;

export const INBOX_STATUSES = ["pendiente", "decidido", "respondido", "descartado"];

function person(p, where, errors) {
  if (p === null || p === undefined) return;
  if (!isObj(p) || !isStr(p.name ?? "") || (p.email !== undefined && p.email !== null && !isStr(p.email))) {
    errors.push(`${where}: debe ser { name, email }`);
  }
}

export function validateCalendar(data) {
  const errors = [];
  if (!isObj(data)) return { ok: false, errors: ["El calendario no es un objeto JSON."] };
  if (data.version !== 1) errors.push("version debe ser 1");
  if (data.syncedAt !== undefined && data.syncedAt !== null && !isValidIsoUtc(data.syncedAt)) errors.push("syncedAt debe ser ISO UTC");
  if (!Array.isArray(data.events)) return { ok: false, errors: [...errors, "events debe ser una lista"] };
  const ids = new Set();
  data.events.forEach((e, i) => {
    const w = `events[${i}]`;
    if (!isObj(e)) { errors.push(`${w}: no es un objeto`); return; }
    if (!nonEmpty(e.id)) errors.push(`${w}.id vacío`);
    else if (ids.has(e.id)) errors.push(`${w}.id repetido (${e.id})`);
    else ids.add(e.id);
    if (!nonEmpty(e.subject)) errors.push(`${w}.subject vacío`);
    if (!isValidIsoUtc(e.start)) errors.push(`${w}.start debe ser ISO UTC con Z (${e.start})`);
    if (!isValidIsoUtc(e.end)) errors.push(`${w}.end debe ser ISO UTC con Z (${e.end})`);
    if (isValidIsoUtc(e.start) && isValidIsoUtc(e.end) && Date.parse(e.end) < Date.parse(e.start)) errors.push(`${w}: end antes que start`);
    person(e.organizer, `${w}.organizer`, errors);
    if (e.attendees !== undefined && !Array.isArray(e.attendees)) errors.push(`${w}.attendees debe ser lista`);
    else (e.attendees || []).forEach((a, j) => person(a, `${w}.attendees[${j}]`, errors));
    if (e.teamsUrl !== undefined && e.teamsUrl !== null && !(isStr(e.teamsUrl) && /^https:\/\//.test(e.teamsUrl))) errors.push(`${w}.teamsUrl debe ser https o null`);
  });
  return { ok: errors.length === 0, errors };
}

export function validateInbox(data) {
  const errors = [];
  if (!isObj(data)) return { ok: false, errors: ["El inbox no es un objeto JSON."] };
  if (data.version !== 1) errors.push("version debe ser 1");
  if (!Array.isArray(data.items)) return { ok: false, errors: [...errors, "items debe ser una lista"] };
  const ids = new Set();
  data.items.forEach((it, i) => {
    const w = `items[${i}]`;
    if (!isObj(it)) { errors.push(`${w}: no es un objeto`); return; }
    if (!nonEmpty(it.id)) errors.push(`${w}.id vacío`);
    else if (ids.has(it.id)) errors.push(`${w}.id repetido`);
    else ids.add(it.id);
    if (!nonEmpty(it.from)) errors.push(`${w}.from vacío`);
    if (!nonEmpty(it.text)) errors.push(`${w}.text vacío`);
    if (!INBOX_STATUSES.includes(it.status)) errors.push(`${w}.status inválido (${it.status})`);
    if (it.date !== undefined && it.date !== null && !isValidIsoUtc(it.date)) errors.push(`${w}.date debe ser ISO UTC`);
    if (it.draft !== undefined && it.draft !== null && !isStr(it.draft)) errors.push(`${w}.draft debe ser texto`);
    if (it.link !== undefined && it.link !== null && !(isStr(it.link) && /^https:\/\//.test(it.link))) errors.push(`${w}.link debe ser https o null`);
  });
  return { ok: errors.length === 0, errors };
}

/**
 * Mezcla un inbox recién sincronizado con el actual: los items manuales se
 * quedan; los de Teams se reemplazan, pero conservan el estado y el borrador
 * que el usuario haya editado.
 */
export function mergeInbox(prev, fresh) {
  const old = new Map(((prev && prev.items) || []).map((i) => [i.id, i]));
  const items = [];
  for (const it of (prev && prev.items) || []) if (it.source === "manual") items.push(it);
  for (const it of fresh.items || []) {
    const before = old.get(it.id);
    if (before && before.source === "manual") continue;
    const merged = { ...it, source: it.source || "teams" };
    if (before) {
      if (before.status && before.status !== "pendiente") merged.status = before.status;
      if (before.draft) merged.draft = before.draft;
    }
    items.push(merged);
  }
  return { version: 1, syncedAt: fresh.syncedAt || new Date().toISOString(), source: fresh.source || "teams", items };
}

export function validatePlan(data) {
  const errors = [];
  if (!isObj(data)) return { ok: false, errors: ["El plan no es un objeto JSON."] };
  if (data.version !== 1) errors.push("version debe ser 1");
  if (!isObj(data.days)) return { ok: false, errors: [...errors, "days debe ser un objeto { 'YYYY-MM-DD': [...] }"] };
  for (const [k, list] of Object.entries(data.days)) {
    if (!DATE_KEY.test(k)) { errors.push(`días: clave inválida ${k}`); continue; }
    if (!Array.isArray(list)) { errors.push(`${k}: debe ser lista`); continue; }
    list.forEach((it, i) => {
      const w = `${k}[${i}]`;
      if (!isObj(it)) { errors.push(`${w}: no es un objeto`); return; }
      if (!nonEmpty(it.id)) errors.push(`${w}.id vacío`);
      if (!nonEmpty(it.text)) errors.push(`${w}.text vacío`);
      if (it.time !== null && it.time !== undefined && !HHMM.test(it.time)) errors.push(`${w}.time debe ser HH:MM o null`);
      if (typeof it.done !== "boolean") errors.push(`${w}.done debe ser booleano`);
      if (it.meetingRef !== undefined && it.meetingRef !== null) {
        const r = it.meetingRef;
        if (!isObj(r) || (!nonEmpty(r.id) && !nonEmpty(r.subject))) errors.push(`${w}.meetingRef necesita id o subject`);
        else if (r.date !== undefined && !DATE_KEY.test(r.date)) errors.push(`${w}.meetingRef.date debe ser AAAA-MM-DD`);
      }
      if (it.leadMin !== undefined && it.leadMin !== null && !(Number.isInteger(it.leadMin) && it.leadMin >= 0 && it.leadMin <= 24 * 60)) errors.push(`${w}.leadMin debe ser minutos (0 a 1440) o null`);
    });
  }
  return { ok: errors.length === 0, errors };
}

/** Saca el primer objeto JSON de un texto (bloque ```json o suelto). */
export function extractJson(text) {
  if (!isStr(text)) return null;
  const fence = /```(?:json)?\s*([\s\S]*?)```/i.exec(text);
  const candidates = [];
  if (fence) candidates.push(fence[1]);
  const a = text.indexOf("{"), b = text.lastIndexOf("}");
  if (a >= 0 && b > a) candidates.push(text.slice(a, b + 1));
  for (const c of candidates) {
    try { return JSON.parse(c); } catch { /* sigue */ }
  }
  return null;
}
