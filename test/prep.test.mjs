import "./helpers/profile.mjs";
import { test } from "node:test";
import assert from "node:assert/strict";
import { resolveMeeting, computePrep, recomputePlanTimes, dueReminders, describePrep, setMeetingPrep, meetingPrepState, snoozePrep, prepRemindersDue, meetingItems } from "../lib/prep.mjs";
import { applyPlan } from "../lib/actions.mjs";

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

// ----- preparación configurable por reunión (desde el Calendario) -----
const ACME = { id: "AAMk-acme", subject: "Daily Acme", start: "2026-11-20T13:00:00Z", end: "2026-11-20T13:15:00Z", isAllDay: false, isCancelled: false };
const KIOSKO = { id: "AAMk-kiosko", subject: "Revisión Kiosko", start: "2026-11-20T18:00:00Z", end: "2026-11-20T19:00:00Z", isAllDay: false, isCancelled: false };
const cal = [ACME, KIOSKO];
const NOW = new Date("2026-11-19T12:00:00Z");
const opts = (over = {}) => ({ defaultLead: 120, now: NOW, events: cal, newId: "p-nuevo", applyPlan, ...over });
const empty = () => ({ version: 1, days: {} });

test("setMeetingPrep: prender sin item crea la preparación ligada en la fecha local de la reunión", () => {
  const before = empty();
  const r = setMeetingPrep(before, KIOSKO, { enabled: true, leadMin: 30 }, opts());
  assert.equal(r.changed, true);
  assert.deepEqual(before, empty(), "no muta el plan de entrada");
  const list = r.plan.days["2026-11-20"];
  assert.equal(list.length, 1);
  assert.equal(r.item, list[0]);
  assert.deepEqual(
    { id: r.item.id, text: r.item.text, done: r.item.done, leadMin: r.item.leadMin, time: r.item.time, prepAt: r.item.prepAt, ref: r.item.meetingRef },
    { id: "p-nuevo", text: "Preparar Revisión Kiosko", done: false, leadMin: 30, time: "14:30", prepAt: "2026-11-20T17:30:00.000Z", ref: { id: "AAMk-kiosko", subject: "Revisión Kiosko", date: "2026-11-20" } },
  );
});

test("setMeetingPrep: sin leadMin usa la de Ajustes (null) y respeta el texto propio", () => {
  const r = setMeetingPrep(empty(), ACME, { enabled: true, text: "Repasar tablero" }, opts());
  assert.equal(r.item.leadMin, null);
  assert.equal(r.item.text, "Repasar tablero");
  assert.equal(r.item.time, "08:00", "2 h antes de las 10:00");
});

test("setMeetingPrep: la fecha es la local de la reunión, no la UTC", () => {
  const late = { ...KIOSKO, id: "AAMk-tarde", start: "2026-11-21T01:00:00Z", end: "2026-11-21T02:00:00Z" };
  const r = setMeetingPrep(empty(), late, { enabled: true, leadMin: 60 }, opts({ events: [late] }));
  assert.deepEqual(Object.keys(r.plan.days), ["2026-11-20"]);
  assert.equal(r.item.meetingRef.date, "2026-11-20");
  assert.equal(r.item.time, "21:00");
});

test("setMeetingPrep: prender con item ya ligado solo cambia la anticipación", () => {
  const first = setMeetingPrep(empty(), KIOSKO, { enabled: true, leadMin: 30 }, opts()).plan;
  const r = setMeetingPrep(first, KIOSKO, { enabled: true, leadMin: 90 }, opts({ newId: "p-otro" }));
  assert.equal(r.changed, true);
  assert.equal(r.plan.days["2026-11-20"].length, 1, "no duplica");
  assert.equal(r.item.id, "p-nuevo");
  assert.equal(r.item.leadMin, 90);
  assert.equal(r.item.time, "13:30");
  const same = setMeetingPrep(r.plan, KIOSKO, { enabled: true, leadMin: 90 }, opts());
  assert.equal(same.changed, false, "misma anticipación no cambia nada");
  assert.equal(same.plan, r.plan);
});

test("setMeetingPrep: apagar quita el item ligado pendiente y deja los demás", () => {
  const plan = { version: 1, days: { "2026-11-20": [{ id: "p-x", time: "09:00", text: "Deploy", done: false }] } };
  const on = setMeetingPrep(plan, ACME, { enabled: true }, opts()).plan;
  const r = setMeetingPrep(on, ACME, { enabled: false }, opts());
  assert.equal(r.changed, true);
  assert.equal(r.item, null);
  assert.deepEqual(r.plan.days["2026-11-20"].map((i) => i.id), ["p-x"]);
  const again = setMeetingPrep(r.plan, ACME, { enabled: false }, opts());
  assert.equal(again.changed, false, "apagar sin item no hace nada");
});

test("setMeetingPrep: apagar no toca una preparación hecha y lo informa", () => {
  const on = setMeetingPrep(empty(), ACME, { enabled: true }, opts()).plan;
  const done = { version: 1, days: { "2026-11-20": [{ ...on.days["2026-11-20"][0], done: true }] } };
  const r = setMeetingPrep(done, ACME, { enabled: false }, opts());
  assert.equal(r.changed, false);
  assert.equal(r.plan, done);
  assert.equal(r.keptDone.length, 1);
  assert.equal(r.item.id, "p-nuevo");
  assert.match(r.reason, /hecha/);
});

test("setMeetingPrep: dos reuniones con el mismo título el mismo día siguen la regla de computePrep", () => {
  const am = { ...ACME, id: "AAMk-am" };
  const pm = { ...ACME, id: "AAMk-pm", start: "2026-11-20T19:00:00Z", end: "2026-11-20T19:15:00Z" };
  const events2 = [am, pm];
  // Ref solo por título (como la arma el chat): computePrep la resuelve a la primera.
  const plan = { version: 1, days: { "2026-11-20": [{ id: "p-chat", time: null, text: "Preparar daily", done: false, meetingRef: { subject: "Daily Acme", date: "2026-11-20" }, leadMin: null }] } };
  assert.equal(meetingPrepState(plan, am, 120, events2).itemId, "p-chat");
  assert.equal(meetingPrepState(plan, pm, 120, events2).enabled, false, "la de la tarde no se queda con el item de la mañana");
  const r = setMeetingPrep(plan, pm, { enabled: true, leadMin: 15 }, opts({ events: events2 }));
  assert.equal(r.plan.days["2026-11-20"].length, 2, "crea uno propio para la de la tarde");
  assert.equal(r.item.meetingRef.id, "AAMk-pm");
  assert.equal(meetingPrepState(r.plan, pm, 120, events2).itemId, "p-nuevo");
  assert.equal(meetingPrepState(r.plan, am, 120, events2).itemId, "p-chat");
});

test("setMeetingPrep: valida la anticipación y no prepara reuniones canceladas", () => {
  assert.throws(() => setMeetingPrep(empty(), ACME, { enabled: true, leadMin: -5 }, opts()), /leadMin/);
  assert.throws(() => setMeetingPrep(empty(), ACME, { enabled: true, leadMin: 1441 }, opts()), /leadMin/);
  assert.throws(() => setMeetingPrep(empty(), { ...ACME, isCancelled: true }, { enabled: true }, opts()), /cancelada/);
  assert.throws(() => setMeetingPrep(empty(), ACME, { enabled: "si" }, opts()), /enabled/);
});

test("meetingPrepState: estado para el calendario", () => {
  assert.deepEqual(meetingPrepState(empty(), ACME, 120, cal), { enabled: false, leadMin: 120, itemId: null, date: null, at: null, done: false });
  const plan = setMeetingPrep(empty(), KIOSKO, { enabled: true, leadMin: 45 }, opts()).plan;
  assert.deepEqual(meetingPrepState(plan, KIOSKO, 120, cal), { enabled: true, leadMin: 45, itemId: "p-nuevo", date: "2026-11-20", at: "2026-11-20T17:15:00.000Z", done: false });
  const def = setMeetingPrep(empty(), ACME, { enabled: true }, opts()).plan;
  assert.equal(meetingPrepState(def, ACME, 60, cal).leadMin, 60, "null sigue la de Ajustes");
  assert.equal(meetingPrepState(def, ACME, 60, cal).at, "2026-11-20T12:00:00.000Z");
  assert.equal(meetingPrepState(def, ACME, 60).itemId, "p-nuevo", "sin lista de eventos usa solo la reunión");
});

// ----- "Avisame en 10 min" del widget -----
test("snoozePrep: guarda { key, until } una vez por key y valida los minutos", () => {
  const at = new Date("2026-11-18T15:31:00Z");
  const s = snoozePrep([], "p18-3@2026-11-18T15:30:00.000Z", 10, at);
  assert.deepEqual(s, [{ key: "p18-3@2026-11-18T15:30:00.000Z", until: "2026-11-18T15:41:00.000Z" }]);
  const again = snoozePrep(s, "p18-3@2026-11-18T15:30:00.000Z", 5, at);
  assert.deepEqual(again, [{ key: "p18-3@2026-11-18T15:30:00.000Z", until: "2026-11-18T15:36:00.000Z" }], "la misma key se reemplaza");
  assert.throws(() => snoozePrep([], "", 10, at), /key/);
  assert.throws(() => snoozePrep([], "k", 0, at), /minutos/);
  assert.throws(() => snoozePrep([], "k", 1.5, at), /minutos/);
});

test("prepRemindersDue: el pospuesto vuelve a su hora con dueReminders y se descarta si ya no vale", () => {
  const plan = recomputePlanTimes({ version: 1, days: { "2026-11-18": [item()] } }, events, 120).plan;
  const first = dueReminders(plan, events, new Date("2026-11-18T15:30:30Z"), new Set(), 120);
  const key = first[0].key;
  const sent = new Set([key]);
  const snoozes = snoozePrep([], key, 10, new Date("2026-11-18T15:31:00Z"));
  const early = prepRemindersDue(plan, events, new Date("2026-11-18T15:35:00Z"), sent, snoozes, 120);
  assert.deepEqual(early, { due: [], snoozes }, "todavía no es la hora");
  const ripe = prepRemindersDue(plan, events, new Date("2026-11-18T15:41:00Z"), sent, snoozes, 120);
  assert.deepEqual(ripe.due.map((d) => [d.key, d.snoozed]), [[key, true]]);
  assert.equal(ripe.due[0].text, first[0].text, "el mismo aviso de dueReminders");
  assert.deepEqual(ripe.snoozes, [], "se consume");
  const late = prepRemindersDue(plan, events, new Date("2026-11-18T17:40:00Z"), sent, snoozes, 120);
  assert.deepEqual(late, { due: [], snoozes: [] }, "la reunión ya empezó: se descarta");
  const fresh = prepRemindersDue(plan, events, new Date("2026-11-18T15:30:30Z"), new Set(), [], 120);
  assert.deepEqual(fresh.due.map((d) => [d.key, d.snoozed]), [[key, false]], "los nuevos siguen saliendo");
});

test("dueReminders trae la reunión entera (el brief la necesita)", () => {
  const plan = { version: 1, days: { "2026-11-18": [item()] } };
  const [d] = dueReminders(plan, events, new Date("2026-11-18T16:00:00Z"), new Set(), 120);
  assert.equal(d.event, UX);
});

test("meetingItems: los items del plan ligados a la reunión, con fecha y estado", () => {
  const plan = { version: 1, days: { "2026-11-18": [item(), { id: "p18-1", time: "08:00", text: "Deploy", done: false }, item({ id: "p18-4", text: "Mandar la minuta", done: true, time: "12:00" })] } };
  assert.deepEqual(meetingItems(plan, UX, events), [
    { date: "2026-11-18", id: "p18-3", text: "Pretest de la demo de UX", time: null, done: false },
    { date: "2026-11-18", id: "p18-4", text: "Mandar la minuta", time: "12:00", done: true },
  ]);
  assert.deepEqual(meetingItems(plan, DAILY, events), []);
  assert.deepEqual(meetingItems(null, UX, events), []);
});
