import "./helpers/profile.mjs";
import { test } from "node:test";
import assert from "node:assert/strict";
import { validateCalendar, validateInbox, validatePlan, mergeInbox, extractJson } from "../lib/validate.mjs";

const okEvent = {
  id: "e1", subject: "Development Daily", start: "2026-11-17T19:30:00Z", end: "2026-11-17T19:45:00Z",
  isAllDay: false, organizer: { name: "Susana Lopez", email: "susana@acme.com" },
  attendees: [{ name: "Ana Torres", email: "ana.torres@acme.com" }], location: "", teamsUrl: null,
};

test("validateCalendar acepta un calendario válido", () => {
  const r = validateCalendar({ version: 1, syncedAt: "2026-11-17T12:00:00Z", source: "outlook", events: [okEvent] });
  assert.equal(r.ok, true, r.errors.join("; "));
});

test("validateCalendar rechaza lo que no es objeto o no tiene events", () => {
  assert.equal(validateCalendar(null).ok, false);
  assert.equal(validateCalendar({ version: 1 }).ok, false);
  assert.equal(validateCalendar("hola").ok, false);
});

test("validateCalendar rechaza fechas que no son ISO UTC y fin antes del inicio", () => {
  const bad1 = validateCalendar({ version: 1, syncedAt: "2026-11-17T12:00:00Z", events: [{ ...okEvent, start: "mañana" }] });
  assert.equal(bad1.ok, false);
  assert.match(bad1.errors[0], /start/);
  const bad2 = validateCalendar({ version: 1, syncedAt: "2026-11-17T12:00:00Z", events: [{ ...okEvent, end: "2026-11-17T19:00:00Z" }] });
  assert.equal(bad2.ok, false);
  const bad3 = validateCalendar({ version: 1, syncedAt: "2026-11-17T12:00:00Z", events: [{ ...okEvent, start: "2026-11-17T19:30:00" }] });
  assert.equal(bad3.ok, false, "sin Z no se sabe la zona");
});

test("validateCalendar rechaza ids repetidos y subject vacío", () => {
  const r = validateCalendar({ version: 1, syncedAt: "2026-11-17T12:00:00Z", events: [okEvent, okEvent] });
  assert.equal(r.ok, false);
  assert.equal(validateCalendar({ version: 1, syncedAt: "2026-11-17T12:00:00Z", events: [{ ...okEvent, subject: " " }] }).ok, false);
});

test("validateCalendar acepta un calendario vacío (semana sin reuniones)", () => {
  assert.equal(validateCalendar({ version: 1, syncedAt: "2026-11-17T12:00:00Z", events: [] }).ok, true);
});

const okItem = { id: "i1", from: "Sofia Ruiz", where: "Kiosko", date: "2026-11-16T15:00:00Z", text: "Dos preguntas", status: "pendiente", draft: "", source: "teams" };

test("validateInbox acepta items válidos y rechaza estados desconocidos", () => {
  assert.equal(validateInbox({ version: 1, syncedAt: "2026-11-17T12:00:00Z", items: [okItem] }).ok, true);
  assert.equal(validateInbox({ version: 1, syncedAt: "2026-11-17T12:00:00Z", items: [{ ...okItem, status: "quizás" }] }).ok, false);
  assert.equal(validateInbox({ version: 1, items: [{ ...okItem, from: "" }] }).ok, false);
});

test("mergeInbox conserva los manuales y el estado y borrador editados", () => {
  const prev = {
    version: 1, items: [
      { ...okItem, id: "manual-1", source: "manual", text: "Avisar a Juan" },
      { ...okItem, id: "t-1", status: "respondido", draft: "ya está" },
      { ...okItem, id: "t-viejo" },
    ],
  };
  const fresh = { version: 1, syncedAt: "2026-11-17T16:00:00Z", items: [{ ...okItem, id: "t-1", text: "texto nuevo" }, { ...okItem, id: "t-2" }] };
  const out = mergeInbox(prev, fresh);
  const ids = out.items.map((i) => i.id);
  assert.deepEqual(ids.sort(), ["manual-1", "t-1", "t-2"]);
  const t1 = out.items.find((i) => i.id === "t-1");
  assert.equal(t1.status, "respondido");
  assert.equal(t1.draft, "ya está");
  assert.equal(t1.text, "texto nuevo");
  assert.equal(out.syncedAt, "2026-11-17T16:00:00Z");
});

test("validatePlan: días con items que tienen texto y done booleano", () => {
  const plan = { version: 1, days: { "2026-11-18": [{ id: "p1", time: "08:00", text: "Deploy", done: false }] } };
  assert.equal(validatePlan(plan).ok, true);
  assert.equal(validatePlan({ version: 1, days: { "18/11": [] } }).ok, false);
  assert.equal(validatePlan({ version: 1, days: { "2026-11-18": [{ id: "p1", time: "8", text: "x", done: false }] } }).ok, false);
  assert.equal(validatePlan({ version: 1, days: { "2026-11-18": [{ id: "p1", time: null, text: "x", done: "no" }] } }).ok, false);
});

test("extractJson saca el JSON de un texto con bloque de código o suelto", () => {
  assert.deepEqual(extractJson('Listo:\n```json\n{"a":1}\n```\nchau'), { a: 1 });
  assert.deepEqual(extractJson('{"a":[1,2]}'), { a: [1, 2] });
  assert.equal(extractJson("no hay nada"), null);
});

test("validatePlan acepta items ligados a una reunión", () => {
  const plan = { version: 1, days: { "2026-11-18": [{ id: "p", time: "12:30", text: "Pretest", done: false, meetingRef: { id: "AAMk", subject: "UX", date: "2026-11-18" }, leadMin: null, prepAt: "2026-11-18T15:30:00.000Z" }] } };
  assert.equal(validatePlan(plan).ok, true, validatePlan(plan).errors.join("; "));
  const bad = { version: 1, days: { "2026-11-18": [{ id: "p", time: null, text: "x", done: false, meetingRef: { date: "18/11" }, leadMin: "dos" }] } };
  assert.equal(validatePlan(bad).ok, false);
});
