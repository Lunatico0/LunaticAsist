import "./helpers/profile.mjs";
// Reservar foco y proponer horarios (4.3): el pedido en lenguaje natural, la ventana de búsqueda, el
// hueco elegido, el link de Outlook o el bloque personal con focus: true, y los tres horarios con el
// mensaje listo para Teams. Claude falso inyectado y data temporal: no gasta uso real.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

process.env.ASISTENTE_DATA = mkdtempSync(path.join(tmpdir(), "asis-slots-"));
const S = await import("../lib/slots.mjs");
const { applyAction, readPersonal } = await import("../lib/actions-io.mjs");

// Jueves 26/11/2026, 10:00 en Argentina (UTC-3).
const NOW = new Date("2026-11-26T13:00:00Z");
const fakeRun = (slots, calls = []) => async (opts) => {
  calls.push(opts);
  return { result: { ok: true, structured: { slots }, cost: 0.01, usage: { input_tokens: 10, output_tokens: 5 } } };
};

test("parseFocusRequest: reservar o bloquear foco, con franja, día, duración y si es personal", () => {
  assert.deepEqual(S.parseFocusRequest("Reservame foco a la tarde"), { personal: false, period: "tarde", dayOffset: 0, minutes: 60 });
  assert.deepEqual(S.parseFocusRequest("reservá 2 horas de foco mañana a la mañana"), { personal: false, period: "manana", dayOffset: 1, minutes: 120 });
  assert.deepEqual(S.parseFocusRequest("Bloqueame una hora y media de foco personal pasado mañana"), { personal: true, period: "dia", dayOffset: 2, minutes: 90 });
  assert.deepEqual(S.parseFocusRequest("reservame media hora de foco por la tarde."), { personal: false, period: "tarde", dayOffset: 0, minutes: 30 });
  assert.equal(S.parseFocusRequest("reservame 10 horas de foco").minutes, 480, "tope de la herramienta");
  for (const t of ["foco", "qué es el modo foco", "reservame una sala", "hola", ""]) assert.equal(S.parseFocusRequest(t), null, t);
});

test("parseProposeRequest: el nombre tal cual lo escribiste y la duración", () => {
  assert.deepEqual(S.parseProposeRequest("Proponele a Ana Gomez tres horarios"), { name: "Ana Gomez", minutes: 30 });
  assert.deepEqual(S.parseProposeRequest("proponele a Bruno Díaz 3 horarios para una reunión de 45 min"), { name: "Bruno Díaz", minutes: 45 });
  assert.deepEqual(S.parseProposeRequest("Ofrecele a Zoe unos horarios de una hora"), { name: "Zoe", minutes: 60 });
  for (const t of ["proponele algo", "tres horarios", "Proponele a  horarios", ""]) assert.equal(S.parseProposeRequest(t), null, t);
});

test("focusWindow: la franja en la zona del perfil; hoy arranca desde ahora redondeado a 15 min; pasada, null", () => {
  assert.deepEqual(S.focusWindow({ period: "tarde", dayOffset: 0, minutes: 60 }, NOW), { start: "2026-11-26T17:00:00.000Z", end: "2026-11-26T22:00:00.000Z", dateKey: "2026-11-26" });
  assert.deepEqual(S.focusWindow({ period: "manana", dayOffset: 1, minutes: 60 }, NOW), { start: "2026-11-27T12:00:00.000Z", end: "2026-11-27T16:00:00.000Z", dateKey: "2026-11-27" });
  assert.equal(S.focusWindow({ period: "tarde", dayOffset: 0, minutes: 60 }, new Date("2026-11-26T18:07:00Z")).start, "2026-11-26T18:15:00.000Z");
  assert.equal(S.focusWindow({ period: "tarde", dayOffset: 0, minutes: 60 }, new Date("2026-11-26T21:30:00Z")), null, "quedan 30 min");
  assert.equal(S.focusWindow({ period: "manana", dayOffset: 0, minutes: 60 }, NOW).start, "2026-11-26T13:00:00.000Z");
});

test("pickFocusSlot: dentro de la ventana, del largo pedido y sin pisar un evento personal", () => {
  const window = { start: "2026-11-26T17:00:00.000Z", end: "2026-11-26T22:00:00.000Z" };
  const slots = [{ start: "2026-11-26T16:30:00Z", end: "2026-11-26T18:00:00Z" }, { start: "2026-11-26T19:00:00Z", end: "2026-11-26T21:00:00Z" }];
  assert.deepEqual(S.pickFocusSlot(slots, { window, minutes: 60, busy: [] }), { start: "2026-11-26T17:00:00.000Z", end: "2026-11-26T18:00:00.000Z" });
  const busy = [{ id: "pe-1", start: "2026-11-26T17:00:00Z", end: "2026-11-26T17:30:00Z" }];
  assert.deepEqual(S.pickFocusSlot(slots, { window, minutes: 30, busy }), { start: "2026-11-26T17:30:00.000Z", end: "2026-11-26T18:00:00.000Z" }, "corre el inicio después del evento");
  assert.deepEqual(S.pickFocusSlot(slots, { window, minutes: 60, busy }), { start: "2026-11-26T19:00:00.000Z", end: "2026-11-26T20:00:00.000Z" });
  assert.equal(S.pickFocusSlot([], { window, minutes: 60, busy: [] }), null);
});

test("focusTurn de trabajo: una llamada a outlook_find_available_time y el link de Outlook con el evento cargado", async () => {
  const calls = [];
  const r = await S.focusTurn({
    args: { personal: false, period: "tarde", dayOffset: 0, minutes: 60 }, now: NOW, settings: {},
    events: [], personal: { version: 1, events: [] }, run: fakeRun([{ start: "2026-11-26T18:00:00Z", end: "2026-11-26T20:00:00Z" }], calls),
  });
  assert.equal(r.ok, true, r.text);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].model, "haiku", "pedido por el usuario: primer plano, el sync recomendado");
  assert.deepEqual(calls[0].tools, ["mcp__claude_ai_Microsoft_365__outlook_find_available_time"]);
  assert.match(calls[0].prompt, /afterDateTime 2026-11-26T17:00:00Z/);
  assert.match(calls[0].prompt, /beforeDateTime 2026-11-26T22:00:00Z/);
  assert.match(calls[0].prompt, /durationMinutes 60/);
  assert.match(r.text, /15:00 a 16:00/);
  const m = /\[Abrir en Outlook\]\(([^)\s]+)\)/.exec(r.text);
  assert.ok(m, r.text);
  const u = new URL(m[1]);
  assert.equal(u.origin + u.pathname, "https://outlook.office.com/calendar/0/deeplink/compose");
  assert.equal(u.searchParams.get("subject"), "Foco");
  assert.equal(u.searchParams.get("startdt"), "2026-11-26T18:00:00Z");
  assert.equal(u.searchParams.get("enddt"), "2026-11-26T19:00:00Z");
  assert.equal(r.actions, undefined, "no guarda nada: Outlook lo guarda el usuario");
  assert.equal(r.cost, 0.01);
});

test("focusTurn personal: se guarda directo en el calendario personal con focus: true y se puede deshacer", async () => {
  const r = await S.focusTurn({
    args: { personal: true, period: "tarde", dayOffset: 0, minutes: 60 }, now: NOW, settings: { syncModel: "haiku" },
    events: [], personal: await readPersonal(), apply: (a) => applyAction(a, { by: "asistente" }),
    run: fakeRun([{ start: "2026-11-26T18:00:00Z", end: "2026-11-26T20:00:00Z" }]),
  });
  assert.equal(r.ok, true, r.text);
  const doc = await readPersonal();
  assert.equal(doc.events.length, 1);
  assert.equal(doc.events[0].focus, true);
  assert.equal(doc.events[0].title, "Foco");
  assert.equal(doc.events[0].start, "2026-11-26T18:00:00.000Z");
  assert.equal(doc.events[0].createdBy, "asistente");
  assert.equal(r.actions.length, 1);
  assert.equal(r.actions[0].ok, true);
  assert.deepEqual(r.actions[0].undo, { type: "personal.remove", id: doc.events[0].id });
  assert.doesNotMatch(r.text, /Abrir en Outlook/);
});

test("focusTurn: con la franja pasada no llama; sin hueco lo dice", async () => {
  const calls = [];
  const late = await S.focusTurn({ args: { personal: false, period: "tarde", dayOffset: 0, minutes: 60 }, now: new Date("2026-11-26T23:00:00Z"), settings: {}, events: [], personal: null, run: fakeRun([], calls) });
  assert.equal(calls.length, 0);
  assert.match(late.text, /ya pasó/);
  const none = await S.focusTurn({ args: { personal: false, period: "tarde", dayOffset: 0, minutes: 60 }, now: NOW, settings: {}, events: [], personal: null, run: fakeRun([]) });
  assert.equal(none.ok, true);
  assert.match(none.text, /No encontré un hueco libre/);
});

const PROPOSE_SLOTS = [
  { start: "2026-11-26T12:00:00Z", end: "2026-11-26T12:30:00Z" }, // jueves 09:00: ya pasó
  { start: "2026-11-26T14:00:00Z", end: "2026-11-26T15:00:00Z" }, // jueves 11:00
  { start: "2026-11-26T15:00:00Z", end: "2026-11-26T15:30:00Z" }, // jueves 12:00
  { start: "2026-11-26T22:00:00Z", end: "2026-11-26T22:30:00Z" }, // jueves 19:00: fuera de horario
  { start: "2026-11-28T13:00:00Z", end: "2026-11-28T13:30:00Z" }, // sábado
  { start: "2026-11-27T13:00:00Z", end: "2026-11-27T13:30:00Z" }, // viernes 10:00
  { start: "2026-11-30T12:00:00Z", end: "2026-11-30T12:30:00Z" }, // lunes 09:00
];

test("pickProposals: tres horarios en horario laboral, de días distintos primero y del largo pedido", () => {
  assert.deepEqual(S.pickProposals(PROPOSE_SLOTS, { now: NOW, minutes: 30 }), [
    { start: "2026-11-26T14:00:00.000Z", end: "2026-11-26T14:30:00.000Z" },
    { start: "2026-11-27T13:00:00.000Z", end: "2026-11-27T13:30:00.000Z" },
    { start: "2026-11-30T12:00:00.000Z", end: "2026-11-30T12:30:00.000Z" },
  ]);
  const sameDay = S.pickProposals(PROPOSE_SLOTS.slice(0, 3), { now: NOW, minutes: 30 });
  assert.deepEqual(sameDay.map((s) => s.start), ["2026-11-26T14:00:00.000Z", "2026-11-26T15:00:00.000Z"], "si no hay otros días, completa con el mismo");
});

test("proposeMessage: saludo con el nombre de pila y los tres horarios en la hora del perfil", () => {
  const slots = S.pickProposals(PROPOSE_SLOTS, { now: NOW, minutes: 30 });
  assert.equal(S.proposeMessage("Ana Gomez", slots, 30), [
    "Hola Ana, te paso tres horarios para una reunión de 30 min (hora Argentina). ¿Te queda bien alguno?",
    "- jueves 26/11, 11:00 a 11:30",
    "- viernes 27/11, 10:00 a 10:30",
    "- lunes 30/11, 09:00 a 09:30",
  ].join("\n"));
  assert.doesNotMatch(S.proposeMessage("Ana", slots, 30), /[\u2013\u2014]/);
});

test("proposeTurn: persona que no está en people.json, lo dice y no llama ni inventa un mail", async () => {
  const calls = [];
  const r = await S.proposeTurn({ args: { name: "Zoe Ruiz", minutes: 30 }, now: NOW, settings: {}, people: { version: 1, people: { "ana gomez": "ana@acme.test" } }, run: fakeRun([], calls) });
  assert.equal(calls.length, 0);
  assert.equal(r.ok, true);
  assert.match(r.text, /No encontré a Zoe Ruiz en people\.json/);
  assert.doesNotMatch(r.text, /@/);
});

test("proposeTurn: find_meeting_availability con su mail, tres horarios y el mensaje listo para Teams", async () => {
  const calls = [];
  const people = { version: 1, people: { "ana gomez": "ana@acme.test", "bruno diaz": "bruno@acme.test" } };
  const r = await S.proposeTurn({ args: { name: "Ana", minutes: 30 }, now: NOW, settings: {}, people, run: fakeRun(PROPOSE_SLOTS, calls) });
  assert.equal(r.ok, true, r.text);
  assert.equal(calls.length, 1);
  assert.deepEqual(calls[0].tools, ["mcp__claude_ai_Microsoft_365__find_meeting_availability"]);
  assert.match(calls[0].prompt, /participants \["ana@acme\.test"\]/);
  assert.match(calls[0].prompt, /duration 30/);
  assert.match(r.text, /^> - jueves 26\/11, 11:00 a 11:30$/m);
  const m = /\[Abrir en Teams\]\(([^)\s]+)\)/.exec(r.text);
  assert.ok(m, r.text);
  const u = new URL(m[1]);
  assert.equal(u.searchParams.get("users"), "ana@acme.test");
  assert.equal(u.searchParams.get("message"), S.proposeMessage("Ana", S.pickProposals(PROPOSE_SLOTS, { now: NOW, minutes: 30 }), 30));
});

test("proposeTurn: un nombre que coincide con varias personas pide cuál, sin llamar", async () => {
  const calls = [];
  const people = { version: 1, people: { "ana gomez": "ana@acme.test", "ana lopez": "al@acme.test" } };
  const r = await S.proposeTurn({ args: { name: "Ana", minutes: 30 }, now: NOW, settings: {}, people, run: fakeRun([], calls) });
  assert.equal(calls.length, 0);
  assert.match(r.text, /ana gomez/);
  assert.match(r.text, /ana lopez/);
});

// ----- huecos de foco para el Calendario (sin llamar a claude): salen de los eventos que ya hay -----
test("freeFocusSlots: huecos de 90 min o mas en horario laboral, uno por dia primero, hasta 3, sin fines de semana", () => {
  // NOW = jueves 10:00 local. Ocupado: 11:00 a 12:30 y 15:00 a 16:00 (hora local, UTC-3).
  const busy = [
    { start: "2026-11-26T14:00:00Z", end: "2026-11-26T15:30:00Z" },
    { start: "2026-11-26T18:00:00Z", end: "2026-11-26T19:00:00Z" },
    { start: "2026-11-26T20:00:00Z", end: "2026-11-26T21:00:00Z", isCancelled: true },
    { start: "2026-11-27T12:00:00Z", end: "2026-11-27T22:00:00Z", isAllDay: true },
  ];
  assert.deepEqual(S.freeFocusSlots(busy, { now: NOW }), [
    { start: "2026-11-26T15:30:00.000Z", end: "2026-11-26T18:00:00.000Z" }, // jueves 12:30 a 15:00
    { start: "2026-11-27T12:00:00.000Z", end: "2026-11-27T15:00:00.000Z" }, // viernes 09:00 a 12:00 (tope de 3 h)
    { start: "2026-11-30T12:00:00.000Z", end: "2026-11-30T15:00:00.000Z" }, // lunes 09:00 a 12:00
  ]);
  const thursdayOnly = S.freeFocusSlots(busy, { now: NOW, count: 3, days: 1 });
  assert.deepEqual(thursdayOnly.map((s) => s.start), ["2026-11-26T15:30:00.000Z", "2026-11-26T19:00:00.000Z"], "si no hay otros dias, completa con el mismo");
  assert.deepEqual(S.freeFocusSlots(busy, { now: NOW, minutes: 150, days: 1 }).map((s) => s.start), ["2026-11-26T15:30:00.000Z"], "el hueco de 60 min de las 10 no entra");
  assert.deepEqual(S.freeFocusSlots([], { now: new Date("2026-11-26T22:00:00Z"), days: 1 }), [], "ya paso el horario laboral");
});
