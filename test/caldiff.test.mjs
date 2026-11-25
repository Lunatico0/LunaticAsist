import "./helpers/profile.mjs";
import { test } from "node:test";
import assert from "node:assert/strict";
import { diffCalendars } from "../lib/caldiff.mjs";

const now = new Date("2026-11-18T12:00:00Z"); // miércoles 09:00 AR
const range = { rangeStart: "2026-11-16T03:00:00.000Z", rangeEnd: "2026-11-30T03:00:00.000Z" };
const ev = (id, subject, start, end, over = {}) => ({ id, subject, start, end, isAllDay: false, isCancelled: false, ...over });
const daily = ev("d1", "Project - Estudio Daily", "2026-11-19T19:00:00Z", "2026-11-19T19:15:00Z");
const ux = ev("u1", "UX Meeting Kiosko", "2026-11-19T17:30:00Z", "2026-11-19T17:45:00Z");

test("evento nuevo: 'Te agendaron X el jue 19 a las 14:30'", () => {
  const out = diffCalendars({ ...range, events: [daily] }, { ...range, events: [daily, ux] }, { now });
  assert.deepEqual(out, [{ change: "added", id: "u1", subject: "UX Meeting Kiosko", text: "Te agendaron UX Meeting Kiosko el jue 19 a las 14:30" }]);
});

test("evento movido el mismo día: 'Movieron X de 16:00 a 17:30'", () => {
  const moved = { ...daily, start: "2026-11-19T20:30:00Z", end: "2026-11-19T20:45:00Z" };
  const out = diffCalendars({ ...range, events: [daily] }, { ...range, events: [moved] }, { now });
  assert.deepEqual(out.map((x) => x.text), ["Movieron Project - Estudio Daily de 16:00 a 17:30 (jue 19)"]);
});

test("evento movido a otro día", () => {
  const moved = { ...daily, start: "2026-11-20T19:00:00Z", end: "2026-11-20T19:15:00Z" };
  const out = diffCalendars({ ...range, events: [daily] }, { ...range, events: [moved] }, { now });
  assert.deepEqual(out.map((x) => x.text), ["Movieron Project - Estudio Daily del jue 19 16:00 al vie 20 16:00"]);
});

test("cancelado (marcado o desaparecido): 'Se canceló X'", () => {
  const cancelled = { ...daily, isCancelled: true };
  assert.deepEqual(diffCalendars({ ...range, events: [daily] }, { ...range, events: [cancelled] }, { now }).map((x) => x.text), ["Se canceló Project - Estudio Daily (jue 19 16:00)"]);
  assert.deepEqual(diffCalendars({ ...range, events: [daily, ux] }, { ...range, events: [ux] }, { now }).map((x) => x.change), ["cancelled"]);
});

test("no avisa cambios de eventos que ya pasaron ni fuera del rango que ambos conocían", () => {
  const past = ev("p1", "Ayer", "2026-11-17T14:00:00Z", "2026-11-17T14:30:00Z");
  assert.deepEqual(diffCalendars({ ...range, events: [past] }, { ...range, events: [] }, { now }), []);
  // El rango nuevo agrega una semana: lo que aparece después del rango viejo no es "nuevo".
  const later = ev("l1", "Ana 1-On-1", "2026-12-01T19:00:00Z", "2026-12-01T19:30:00Z");
  const next = { rangeStart: "2026-11-23T03:00:00.000Z", rangeEnd: "2026-12-07T03:00:00.000Z", events: [daily, later] };
  assert.deepEqual(diffCalendars({ ...range, events: [daily] }, next, { now }), []);
});

test("sin calendario anterior o con datos de ejemplo no inventa novedades", () => {
  assert.deepEqual(diffCalendars(null, { ...range, events: [daily] }, { now }), []);
  assert.deepEqual(diffCalendars({ source: "seed", ...range, events: [] }, { ...range, events: [daily] }, { now }), []);
});

test("cambio de título solo: 'Cambiaron el nombre de X a Y'", () => {
  const renamed = { ...daily, subject: "Estudio Daily (demo)" };
  assert.deepEqual(diffCalendars({ ...range, events: [daily] }, { ...range, events: [renamed] }, { now }).map((x) => x.text), ["Cambiaron el nombre de Project - Estudio Daily a Estudio Daily (demo)"]);
});
