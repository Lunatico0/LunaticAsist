import "./helpers/profile.mjs";
import { test } from "node:test";
import assert from "node:assert/strict";
import { resolveMeeting, computePrep, recomputePlanTimes, dueReminders, describePrep } from "../lib/prep.mjs";

const UX = { id: "AAMk-ux", subject: "UX Meet Estudio", start: "2026-11-18T17:30:00Z", end: "2026-11-18T17:45:00Z", isAllDay: false, isCancelled: false };
const DAILY = { id: "AAMk-d", subject: "Project - Estudio Daily", start: "2026-11-18T18:30:00Z", end: "2026-11-18T18:45:00Z", isAllDay: false, isCancelled: false };
const events = [UX, DAILY];
const item = (over = {}) => ({ id: "p18-3", time: null, text: "Pretest de la demo de UX", done: false, meetingRef: { id: "AAMk-ux", subject: "UX Meet Estudio", date: "2026-11-18" }, leadMin: null, ...over });

test("resolveMeeting: por id, y si no, por título y fecha local", () => {
  assert.equal(resolveMeeting({ id: "AAMk-ux" }, events), UX);
  assert.equal(resolveMeeting({ id: "otro", subject: "ux meet estudio", date: "2026-11-18" }, events), UX, "si el id cambió, cae al título");
  assert.equal(resolveMeeting({ subject: "UX Meet Estudio", date: "2026-11-19" }, events), null, "otro día no");
  assert.equal(resolveMeeting({ subject: "UX Meet", date: "2026-11-18" }, events), UX, "por inclusión si no hay exacto");
  assert.equal(resolveMeeting({ id: "AAMk-ux" }, [{ ...UX, isCancelled: true }]), null, "cancelada no cuenta");
});

test("computePrep: 2 h antes por defecto, en hora Argentina", () => {
  const p = computePrep(item(), events, 120);
  assert.deepEqual({ at: p.at, time: p.time, lead: p.leadMin, subject: p.meeting.subject, missing: p.missing }, { at: "2026-11-18T15:30:00.000Z", time: "12:30", lead: 120, subject: "UX Meet Estudio", missing: false });
});

test("computePrep: la anticipación del item gana a la de Ajustes", () => {
  assert.equal(computePrep(item({ leadMin: 45 }), events, 120).time, "13:45");
});

test("computePrep: reunión que ya no está queda marcada y conserva la última hora", () => {
  const p = computePrep(item({ time: "12:30" }), [DAILY], 120);
  assert.equal(p.missing, true);
  assert.equal(p.time, "12:30");
});

test("recomputePlanTimes recalcula cuando la reunión se mueve y avisa qué cambió", () => {
  const plan = { version: 1, days: { "2026-11-18": [item({ time: "12:30", prepAt: "2026-11-18T15:30:00.000Z" }), { id: "p18-1", time: "08:00", text: "Deploy", done: false }] } };
  const moved = [{ ...UX, start: "2026-11-18T19:00:00Z", end: "2026-11-18T19:15:00Z" }, DAILY];
  const r = recomputePlanTimes(plan, moved, 120);
  const it = r.plan.days["2026-11-18"][0];
  assert.equal(it.time, "14:00");
  assert.equal(it.prepAt, "2026-11-18T17:00:00.000Z");
  assert.deepEqual(r.changes, [{ date: "2026-11-18", id: "p18-3", from: "12:30", to: "14:00", text: "Pretest de la demo de UX" }]);
  assert.equal(r.plan.days["2026-11-18"][1].time, "08:00", "los items sin reunión no se tocan");
});

test("recomputePlanTimes: reunión borrada marca el item sin inventar hora", () => {
  const plan = { version: 1, days: { "2026-11-18": [item({ time: "12:30", prepAt: "2026-11-18T15:30:00.000Z" })] } };
  const r = recomputePlanTimes(plan, [DAILY], 120);
  assert.equal(r.plan.days["2026-11-18"][0].meetingMissing, true);
  assert.equal(r.plan.days["2026-11-18"][0].time, "12:30");
  assert.deepEqual(r.changes, []);
});

test("dueReminders: avisa una vez entre la hora de preparación y la reunión", () => {
  const plan = recomputePlanTimes({ version: 1, days: { "2026-11-18": [item()] } }, events, 120).plan;
  assert.deepEqual(dueReminders(plan, events, new Date("2026-11-18T15:29:00Z"), new Set(), 120), []);
  const due = dueReminders(plan, events, new Date("2026-11-18T15:30:30Z"), new Set(), 120);
  assert.equal(due.length, 1);
  assert.equal(due[0].key, "p18-3@2026-11-18T15:30:00.000Z");
  assert.match(due[0].text, /12:30.*UX Meet Estudio a las 14:30/);
  const dot = dueReminders(recomputePlanTimes({ version: 1, days: { "2026-11-18": [item({ text: "Pretest." })] } }, events, 120).plan, events, new Date("2026-11-18T15:30:30Z"), new Set(), 120);
  assert.doesNotMatch(dot[0].text, /\.\./, "sin doble punto");
  assert.deepEqual(dueReminders(plan, events, new Date("2026-11-18T15:31:00Z"), new Set([due[0].key]), 120), [], "ya avisado");
  assert.deepEqual(dueReminders(plan, events, new Date("2026-11-18T17:40:00Z"), new Set(), 120), [], "la reunión ya empezó");
  const done = { version: 1, days: { "2026-11-18": [{ ...plan.days["2026-11-18"][0], done: true }] } };
  assert.deepEqual(dueReminders(done, events, new Date("2026-11-18T15:30:30Z"), new Set(), 120), [], "hecho no avisa");
});

test("describePrep: '12:30, 2 h antes de UX Meet Estudio'", () => {
  assert.equal(describePrep(computePrep(item(), events, 120)), "12:30, 2 h antes de UX Meet Estudio");
  assert.equal(describePrep(computePrep(item({ leadMin: 45 }), events, 120)), "13:45, 45 min antes de UX Meet Estudio");
  assert.equal(describePrep(computePrep(item({ leadMin: 90 }), events, 120)), "13:00, 1 h 30 min antes de UX Meet Estudio");
  assert.equal(describePrep(computePrep(item({ time: "12:30" }), [], 120)), "12:30, la reunión UX Meet Estudio ya no está en el calendario");
});
