// Mails de las personas (data/people.json): nombre normalizado -> mail. Los llena el sync de
// menciones (search_people, una vez por persona) y los usa el link 1:1 de Teams para abrir el
// chat con el borrador. Lo puro arriba; readPeople y savePeople van dentro de runSerialized.
import { readJson, writeJsonAtomic } from "./store.mjs";
import { norm } from "./importance.mjs";

export const EMPTY_PEOPLE = Object.freeze({ version: 1, people: Object.freeze({}) });
const MAIL_RE = /^[^\s@<>"?&]+@[^\s@<>"?&]+\.[^\s@<>"?&]+$/;
const isObj = (v) => v !== null && typeof v === "object" && !Array.isArray(v);

/** La clave de una persona: el mismo norm que importance (sin acentos, minúsculas, espacios colapsados). */
export const personKey = (name) => norm(name);
export const isMail = (s) => typeof s === "string" && MAIL_RE.test(s.trim());

const peopleOf = (doc) => (isObj(doc) && isObj(doc.people) ? doc.people : {});

/** Suma [{ name, email }]: ignora nombres vacíos y mails inválidos; un mail nuevo reemplaza al viejo. */
export function mergePeople(doc, entries) {
  const people = { ...peopleOf(doc) };
  let changed = false;
  for (const e of entries || []) {
    const key = personKey(e && e.name);
    if (!key || !isMail(e.email)) continue;
    const mail = e.email.trim();
    if (people[key] === mail) continue;
    people[key] = mail;
    changed = true;
  }
  return { doc: { version: 1, people }, changed };
}

export function emailFor(doc, name) {
  const key = personKey(name);
  return (key && peopleOf(doc)[key]) || null;
}

/** Las personas con mail conocido (para no volver a buscarlas con search_people). */
export const knownPeople = (doc) => Object.keys(peopleOf(doc));

export function validatePeople(doc) {
  const errors = [];
  if (!isObj(doc)) return { ok: false, errors: ["people.json no es un objeto."] };
  if (doc.version !== 1) errors.push("version debe ser 1");
  if (!isObj(doc.people)) return { ok: false, errors: [...errors, "people debe ser un objeto"] };
  for (const [k, v] of Object.entries(doc.people)) {
    if (!k || personKey(k) !== k) errors.push(`clave sin normalizar: ${k}`);
    if (!isMail(v)) errors.push(`mail inválido para ${k}`);
  }
  return { ok: errors.length === 0, errors };
}

export async function readPeople() {
  const doc = await readJson("people.json");
  return doc && validatePeople(doc).ok ? doc : { version: 1, people: {} };
}

/** Lee, suma y guarda solo si cambió. Llamar dentro de runSerialized. */
export async function savePeople(entries) {
  const r = mergePeople(await readPeople(), entries);
  if (r.changed) await writeJsonAtomic("people.json", r.doc);
  return { changed: r.changed };
}
