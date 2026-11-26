import "./helpers/profile.mjs";
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  normalizeTime, makeEvent, validatePersonal, updateEvent, removeEvent, restoreEvent, findOverlaps, toCalendarEvents, EMPTY_PERSONAL,
} from "../lib/personal.mjs";
import { groupEventsByDay } from "../lib/time.mjs";

const now = new Date("2026-11-17T22:00:00Z");

test("normalizeTime: hora local Argentina sin zona pasa a UTC; ISO con Z queda igual", () => {
  assert.equal(normalizeTime("2026-11-18T09:00"), "2026-11-18T12:00:00.000Z");
  assert.equal(normalizeTime("2026-11-18T09:00:00"), "2026-11-18T12:00:00.000Z");
  assert.equal(normalizeTime("2026-11-18T12:00:00Z"), "2026-11-18T12:00:00.000Z");
  assert.equal(normalizeTime("2026-11-18T09:00:00-03:00"), "2026-11-18T12:00:00.000Z");
  assert.equal(normalizeTime("mañana a las 9"), null);
  assert.equal(normalizeTime("2026-13-40T09:00"), null);
});

test("makeEvent arma un evento válido y lo marca como personal", () => {
  const e = makeEvent({ title: " Gimnasio ", start: "2026-11-18T19:00", end: "2026-11-18T20:00", notes: "llevar toalla" }, { id: "p1", now, by: "user" });
  assert.deepEqual(e, {
    id: "p1", title: "Gimnasio", start: "2026-11-18T22:00:00.000Z", end: "2026-11-18T23:00:00.000Z",
    notes: "llevar toalla", createdBy: "user", createdAt: now.toISOString(), updatedAt: now.toISOString(),
  });
});

test("makeEvent rechaza título vacío, horas inválidas y fin antes del inicio", () => {
  assert.throws(() => makeEvent({ title: "", start: "2026-11-18T19:00", end: "2026-11-18T20:00" }, { id: "x", now }), /título/);
  assert.throws(() => makeEvent({ title: "a", start: "cuando sea", end: "2026-11-18T20:00" }, { id: "x", now }), /inicio/);
  assert.throws(() => makeEvent({ title: "a", start: "2026-11-18T20:00", end: "2026-11-18T19:00" }, { id: "x", now }), /después/);
  assert.throws(() => makeEvent({ title: "a", start: "2026-11-18T20:00", end: "2026-11-27T20:00" }, { id: "x", now }), /7 días/);
});

test("validatePersonal valida el documento entero", () => {
  const e = makeEvent({ title: "Médico", start: "2026-11-19T10:00", end: "2026-11-19T11:00" }, { id: "p1", now });
  assert.equal(validatePersonal({ version: 1, events: [e] }).ok, true);
  assert.equal(validatePersonal({ version: 1, events: [e, e] }).ok, false, "ids repetidos");
  assert.equal(validatePersonal({ version: 1, events: [{ ...e, end: e.start }] }).ok, false);
  assert.equal(validatePersonal({ version: 2, events: [] }).ok, false);
  assert.deepEqual(EMPTY_PERSONAL, { version: 1, events: [] });
});

test("updateEvent cambia solo lo pedido, revalida y devuelve el antes", () => {
  const e = makeEvent({ title: "Médico", start: "2026-11-19T10:00", end: "2026-11-19T11:00" }, { id: "p1", now });
  const later = new Date("2026-11-17T23:00:00Z");
  const r = updateEvent({ version: 1, events: [e] }, "p1", { start: "2026-11-19T10:30", end: "2026-11-19T11:30" }, later);
  assert.equal(r.after.start, "2026-11-19T13:30:00.000Z");
  assert.equal(r.after.title, "Médico");
  assert.equal(r.after.updatedAt, later.toISOString());
  assert.deepEqual(r.before, e);
  assert.throws(() => updateEvent({ version: 1, events: [e] }, "nope", { title: "x" }, later), /No existe/);
  assert.throws(() => updateEvent({ version: 1, events: [e] }, "p1", { end: "2026-11-19T09:00" }, later), /después/);
});

test("removeEvent y restoreEvent son inversos", () => {
  const e = makeEvent({ title: "Médico", start: "2026-11-19T10:00", end: "2026-11-19T11:00" }, { id: "p1", now });
  const r = removeEvent({ version: 1, events: [e] }, "p1");
  assert.deepEqual(r.doc.events, []);
  assert.deepEqual(r.removed, e);
  assert.deepEqual(restoreEvent(r.doc, e).events, [e]);
  assert.throws(() => restoreEvent({ version: 1, events: [e] }, e), /ya existe/);
});

test("findOverlaps encuentra solapamientos con Outlook y con otros personales", () => {
  const p = makeEvent({ title: "Gimnasio", start: "2026-11-18T15:20", end: "2026-11-18T16:10" }, { id: "p1", now });
  const outlook = [
    { id: "o1", subject: "Project - Estudio Daily", start: "2026-11-18T18:30:00Z", end: "2026-11-18T18:45:00Z" }, // 15:30 AR
    { id: "o2", subject: "Development Daily", start: "2026-11-18T19:30:00Z", end: "2026-11-18T19:45:00Z" }, // 16:30 AR
    { id: "o3", subject: "Cancelada", start: "2026-11-18T18:30:00Z", end: "2026-11-18T19:00:00Z", isCancelled: true },
  ];
  const otro = makeEvent({ title: "Llamada", start: "2026-11-18T16:00", end: "2026-11-18T16:30" }, { id: "p2", now });
  const tocaJusto = makeEvent({ title: "Después", start: "2026-11-18T16:10", end: "2026-11-18T16:20" }, { id: "p3", now });
  const hits = findOverlaps(p, [...outlook, ...toCalendarEvents({ version: 1, events: [p, otro, tocaJusto] })]);
  assert.deepEqual(hits.map((h) => h.id), ["o1", "p2"]);
});

test("toCalendarEvents se agrupa por día local junto a Outlook", () => {
  const p = makeEvent({ title: "Cena", start: "2026-11-18T22:30", end: "2026-11-18T23:30" }, { id: "p1", now });
  const evs = toCalendarEvents({ version: 1, events: [p] });
  assert.deepEqual(evs[0], { id: "p1", subject: "Cena", start: p.start, end: p.end, isAllDay: false, kind: "personal", notes: "" });
  assert.deepEqual([...groupEventsByDay(evs).keys()], ["2026-11-18"]);
});

test("foco (4.3): makeEvent guarda focus: true solo si viene true; toCalendarEvents lo lleva; validatePersonal exige booleano", () => {
  const f = makeEvent({ title: "Foco", start: "2026-11-18T15:00", end: "2026-11-18T16:00", focus: true }, { id: "pf", now, by: "asistente" });
  assert.equal(f.focus, true);
  assert.equal("focus" in makeEvent({ title: "Cena", start: "2026-11-18T22:30", end: "2026-11-18T23:30", focus: "si" }, { id: "p2", now }), false);
  assert.equal(toCalendarEvents({ version: 1, events: [f] })[0].focus, true);
  assert.equal("focus" in toCalendarEvents({ version: 1, events: [{ ...f, focus: undefined }] })[0], false);
  assert.equal(validatePersonal({ version: 1, events: [f] }).ok, true);
  assert.equal(validatePersonal({ version: 1, events: [{ ...f, focus: "si" }] }).ok, false);
  const u = updateEvent({ version: 1, events: [f] }, "pf", { title: "Foco largo" }, now);
  assert.equal(u.after.focus, true, "editar no le saca la marca");
});
