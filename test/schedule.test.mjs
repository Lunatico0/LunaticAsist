import "./helpers/profile.mjs";
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  DEFAULT_SETTINGS, assistantStatus, isJobDue, closingDecision, applyClosingAnswer, morningShouldStart, JOBS, liveBlockReason, applyWorkToday, applyPersonalMode, workFlowOn,
} from "../lib/schedule.mjs";

// Fechas en UTC; Argentina es UTC-3. 2026-11-17 es martes.
const at = (iso) => new Date(iso);
const S = (over = {}) => ({ ...DEFAULT_SETTINGS, ...over });

test("defaults de la UI nueva: fría espera, aviso de uso al 80, uso diario automático", () => {
  assert.equal(DEFAULT_SETTINGS.coldPolicy, "esperar");
  assert.equal(DEFAULT_SETTINGS.usageAlertPct, 80);
  assert.equal(DEFAULT_SETTINGS.dailyUsagePct, null);
});

test("defaults: activo, L a V, cierre 18:00, proveedor claude", () => {
  assert.equal(DEFAULT_SETTINGS.active, true);
  assert.deepEqual(DEFAULT_SETTINGS.workdays, [1, 2, 3, 4, 5]);
  assert.equal(DEFAULT_SETTINGS.closeTime, "18:00");
  assert.equal(DEFAULT_SETTINGS.provider, "claude");
  assert.deepEqual(DEFAULT_SETTINGS.openai, { baseUrl: "", model: "", apiKeyEnv: "" }, "nada de modelos locales por defecto");
});

test("assistantStatus: encendido un martes hábil", () => {
  assert.deepEqual(assistantStatus(at("2026-11-17T13:00:00Z"), S(), {}), { on: true, reason: null });
});

test("assistantStatus: apagado si el switch está apagado", () => {
  assert.equal(assistantStatus(at("2026-11-17T13:00:00Z"), S({ active: false }), {}).reason, "inactivo");
});

test("assistantStatus: de vacaciones hasta la fecha inclusive", () => {
  const s = S({ vacationUntil: "2026-11-20" });
  assert.equal(assistantStatus(at("2026-11-20T20:00:00Z"), s, {}).reason, "vacaciones");
  // 23/11 lunes: ya volvió
  assert.equal(assistantStatus(at("2026-11-23T12:00:00Z"), s, {}).on, true);
});

test("assistantStatus: sábado no es día hábil; el día se toma en hora Argentina", () => {
  assert.equal(assistantStatus(at("2026-11-21T15:00:00Z"), S(), {}).reason, "no-habil");
  // Sábado 01:00 UTC es viernes 22:00 en Argentina: hábil
  assert.equal(assistantStatus(at("2026-11-21T01:00:00Z"), S(), {}).on, true);
});

test("assistantStatus: 'Cerrar todo' apaga el resto del día", () => {
  const st = { closing: { date: "2026-11-17", closedForToday: true } };
  assert.equal(assistantStatus(at("2026-11-17T22:00:00Z"), S(), st).reason, "cerrado-hoy");
  assert.equal(assistantStatus(at("2026-11-18T11:00:00Z"), S(), st).on, true);
});

test("JOBS: calendario y menciones una vez por día, desde las 08:00", () => {
  assert.deepEqual(JOBS.calendar, { daily: true, from: "08:00" });
  assert.deepEqual(JOBS.inbox, { daily: true, from: "08:00" });
});

test("isJobDue: al arrancar corre si hoy todavía no corrió", () => {
  const now = at("2026-11-17T12:30:00Z"); // 09:30 AR
  assert.equal(isJobDue("calendar", { now, settings: S(), state: {}, startup: true }), true);
  const ayer = { lastRuns: { calendar: "2026-11-16T20:00:00Z" } };
  assert.equal(isJobDue("calendar", { now, settings: S(), state: ayer, startup: true }), true);
  const hoy = { lastRuns: { calendar: "2026-11-17T11:30:00Z" } }; // hoy 08:30 AR
  assert.equal(isJobDue("calendar", { now, settings: S(), state: hoy, startup: true }), false);
});

test("isJobDue: una sola vez por día aunque el server siga prendido", () => {
  const hoy = { lastRuns: { calendar: "2026-11-17T11:00:00Z" } }; // hoy 08:00 AR
  for (const iso of ["2026-11-17T13:01:00Z", "2026-11-17T17:00:00Z", "2026-11-17T21:30:00Z"]) {
    assert.equal(isJobDue("calendar", { now: at(iso), settings: S(), state: hoy }), false, iso);
  }
});

test("isJobDue: con el server prendido desde ayer, corre a partir de las 08:00", () => {
  const ayer = { lastRuns: { calendar: "2026-11-16T11:00:00Z", inbox: "2026-11-16T11:00:00Z" } };
  assert.equal(isJobDue("calendar", { now: at("2026-11-17T10:59:00Z"), settings: S(), state: ayer }), false); // 07:59
  assert.equal(isJobDue("calendar", { now: at("2026-11-17T11:00:00Z"), settings: S(), state: ayer }), true); // 08:00
  assert.equal(isJobDue("inbox", { now: at("2026-11-17T11:05:00Z"), settings: S(), state: ayer }), true);
});

test("isJobDue: el día se cuenta en hora Argentina", () => {
  // Corrió el 17 a las 22:00 AR (18/11 01:00 UTC): el 18 a las 08:30 AR vuelve a correr.
  const st = { lastRuns: { calendar: "2026-11-18T01:00:00Z" } };
  assert.equal(isJobDue("calendar", { now: at("2026-11-18T11:30:00Z"), settings: S(), state: st }), true);
});

test("isJobDue: no corre con el asistente apagado ni en día no hábil", () => {
  assert.equal(isJobDue("inbox", { now: at("2026-11-17T16:10:00Z"), settings: S({ active: false }), state: {}, startup: true }), false);
  assert.equal(isJobDue("calendar", { now: at("2026-11-21T13:10:00Z"), settings: S(), state: {}, startup: true }), false); // sábado
});

test("isJobDue: un job que está corriendo no se relanza", () => {
  assert.equal(isJobDue("calendar", { now: at("2026-11-17T13:01:00Z"), settings: S(), state: {}, running: true, startup: true }), false);
});

test("closingDecision: pregunta a las 18:00 de un día hábil", () => {
  assert.equal(closingDecision(at("2026-11-17T20:59:00Z"), S(), {}), "none"); // 17:59
  assert.equal(closingDecision(at("2026-11-17T21:00:00Z"), S(), {}), "prompt"); // 18:00
  assert.equal(closingDecision(at("2026-11-17T21:00:00Z"), S({ closeTime: "19:30" }), {}), "none");
  assert.equal(closingDecision(at("2026-11-21T21:00:00Z"), S(), {}), "none"); // sábado
  assert.equal(closingDecision(at("2026-11-17T21:00:00Z"), S({ active: false }), {}), "none");
});

test("closingDecision: no repregunta mientras hay una pregunta pendiente", () => {
  const closing = { date: "2026-11-17", promptedAt: "2026-11-17T21:00:00Z", pending: true };
  assert.equal(closingDecision(at("2026-11-17T21:05:00Z"), S(), closing), "pending");
});

test("Seguir 30 min pospone y vuelve a preguntar después", () => {
  const now = at("2026-11-17T21:02:00Z");
  const c = applyClosingAnswer({ date: "2026-11-17", promptedAt: "2026-11-17T21:00:00Z", pending: true }, "snooze", now);
  assert.equal(c.pending, false);
  assert.equal(c.snoozeUntil, "2026-11-17T21:32:00.000Z");
  assert.equal(closingDecision(at("2026-11-17T21:20:00Z"), S(), c), "none");
  assert.equal(closingDecision(at("2026-11-17T21:32:00Z"), S(), c), "prompt");
});

test("Hoy trabajo tarde: no pregunta más hoy, mañana sí", () => {
  const c = applyClosingAnswer({}, "late", at("2026-11-17T21:02:00Z"));
  assert.equal(c.workLate, true);
  assert.equal(closingDecision(at("2026-11-17T23:00:00Z"), S(), c), "none");
  assert.equal(closingDecision(at("2026-11-18T21:00:00Z"), S(), c), "prompt");
});

test("Cerrar todo marca el día como cerrado", () => {
  const c = applyClosingAnswer({}, "close", at("2026-11-17T21:02:00Z"));
  assert.equal(c.closedForToday, true);
  assert.equal(c.date, "2026-11-17");
  assert.equal(closingDecision(at("2026-11-17T22:00:00Z"), S(), c), "none");
});

test("Reabrir deshace el cierre de hoy y el asistente vuelve a estar activo", () => {
  const now = at("2026-11-19T13:30:00Z"); // 10:30
  const closed = { date: "2026-11-19", pending: false, closedForToday: true, snoozeUntil: null };
  assert.equal(assistantStatus(now, S(), { closing: closed }).reason, "cerrado-hoy");
  const c = applyClosingAnswer(closed, "reopen", now);
  assert.equal(c.closedForToday, false);
  assert.equal(c.date, "2026-11-19");
  assert.equal(assistantStatus(now, S(), { closing: c }).on, true);
  // A las 18:00 vuelve a preguntar.
  assert.equal(closingDecision(at("2026-11-19T21:00:00Z"), S(), c), "prompt");
});

test("una respuesta inválida tira error", () => {
  assert.throws(() => applyClosingAnswer({}, "otra", at("2026-11-17T21:02:00Z")));
});

test("morningShouldStart: solo hábil, activo, sin vacaciones", () => {
  assert.equal(morningShouldStart(at("2026-11-17T11:00:00Z"), S()), true);
  assert.equal(morningShouldStart(at("2026-11-22T11:00:00Z"), S()), false);
  assert.equal(morningShouldStart(at("2026-11-17T11:00:00Z"), S({ active: false })), false);
  assert.equal(morningShouldStart(at("2026-11-17T11:00:00Z"), S({ vacationUntil: "2026-11-30" })), false);
});

test("defaults v3: grupos importantes y tope diario de 'leer completo'", () => {
  assert.deepEqual(DEFAULT_SETTINGS.importantGroups, [{ name: "Kiosko Testing", match: "exacta" }, { name: "Kiosko", match: "exacta" }]);
  assert.deepEqual(DEFAULT_SETTINGS.importantPeople, ["JD Kim"]);
  assert.equal(DEFAULT_SETTINGS.fullReadDailyMax, 20);
});

test("defaults v5: anticipación de preparación 120 min y widget de escritorio prendido", () => {
  assert.equal(DEFAULT_SETTINGS.prepLeadMinutes, 120);
  assert.equal(DEFAULT_SETTINGS.widget, true);
});

test("RECOMMENDED_MODELS: el chat usa sonnet (B7: opus solo con Pensar más)", async () => {
  const { RECOMMENDED_MODELS } = await import("../lib/models.mjs");
  assert.equal(RECOMMENDED_MODELS.chat, "sonnet");
});

// ---------- proceso vivo: por qué se corta (cada razón con su nombre en server.log) ----------
// Martes 17/11, 19:30 en Argentina: pasada la hora de cierre de 19:00.
const AFTER = at("2026-11-17T22:30:00Z");
const S19 = (o = {}) => S({ closeTime: "19:00", ...o });

test("liveBlockReason: pasada la hora de cierre el vivo sigue con el aviso sin contestar, con Seguir 30 min y con Trabajo hasta tarde", () => {
  const conv = { wakeOk: true, convId: "c1" };
  assert.equal(liveBlockReason(AFTER, S19(), {}, conv), null, "sin aviso todavía");
  const prompted = applyClosingAnswer({}, "prompted", at("2026-11-17T22:00:00Z"));
  assert.equal(liveBlockReason(AFTER, S19(), { closing: prompted }, conv), null, "aviso pendiente");
  assert.equal(liveBlockReason(AFTER, S19(), { closing: applyClosingAnswer(prompted, "snooze", AFTER) }, conv), null, "seguir 30 min");
  const late = applyClosingAnswer(prompted, "late", AFTER);
  assert.equal(liveBlockReason(AFTER, S19(), { closing: late }, conv), null, "trabajo hasta tarde");
  assert.equal(liveBlockReason(at("2026-11-18T02:59:00Z"), S19(), { closing: late }, conv), null, "23:59 del mismo día");
});

test("liveBlockReason: después de hora solo Cerrar corta el vivo", () => {
  const closed = applyClosingAnswer({}, "close", AFTER);
  assert.equal(liveBlockReason(AFTER, S19(), { closing: closed }, { wakeOk: true, convId: "c1" }), "cerrado por hoy");
});

test("liveBlockReason: cada corte dice su razón en vez de 'no corresponde ahora'", () => {
  const ok = { wakeOk: true, convId: "c1" };
  const tue = at("2026-11-17T15:00:00Z");
  assert.equal(liveBlockReason(tue, S({ liveChat: false }), {}, ok), "chat vivo apagado");
  assert.equal(liveBlockReason(tue, S({ provider: "openai" }), {}, ok), "proveedor openai");
  assert.equal(liveBlockReason(tue, S({ active: false }), {}, ok), "asistente inactivo");
  assert.equal(liveBlockReason(tue, S({ vacationUntil: "2026-11-20" }), {}, ok), "vacaciones");
  assert.equal(liveBlockReason(at("2026-11-21T15:00:00Z"), S(), {}, ok), "día no hábil");
  assert.equal(liveBlockReason(tue, S(), {}, { wakeOk: false, convId: "c1" }), "tope de despertares del día");
  assert.equal(liveBlockReason(tue, S(), {}, { wakeOk: true, convId: null }), "sin conversación activa");
  assert.equal(liveBlockReason(tue, S(), {}, { ...ok, backgroundOk: false }), "modo ahorro: semanal al 95 %");
  assert.equal(liveBlockReason(tue, S(), {}, ok), null);
});

test("liveBlockReason: de viernes a sábado, a medianoche, se corta por día no hábil (comportamiento actual)", () => {
  const late = { closing: applyClosingAnswer({}, "late", at("2026-11-20T22:30:00Z")) };
  assert.equal(liveBlockReason(at("2026-11-21T02:59:00Z"), S19(), late, { wakeOk: true, convId: "c1" }), null, "viernes 23:59");
  assert.equal(liveBlockReason(at("2026-11-21T03:01:00Z"), S19(), late, { wakeOk: true, convId: "c1" }), "día no hábil", "sábado 00:01");
});

// ---------- "Trabajo hoy": marca workToday que solo vale el día que dice ----------
// Sábado 21/11 12:00 en Argentina; martes 17/11 10:00.
const SAT = at("2026-11-21T15:00:00Z");
const TUE = at("2026-11-17T13:00:00Z");

test("assistantStatus: workToday de hoy gana sobre día no hábil", () => {
  assert.deepEqual(assistantStatus(SAT, S(), { workToday: "2026-11-21" }), { on: true, reason: null });
});

test("assistantStatus: workToday de hoy gana sobre vacaciones", () => {
  assert.deepEqual(assistantStatus(TUE, S({ vacationUntil: "2026-11-30" }), { workToday: "2026-11-17" }), { on: true, reason: null });
});

test("assistantStatus: workToday de ayer no vale (se vence a las 00:00)", () => {
  assert.equal(assistantStatus(SAT, S(), { workToday: "2026-11-20" }).reason, "no-habil");
  assert.equal(assistantStatus(TUE, S({ vacationUntil: "2026-11-30" }), { workToday: "2026-11-16" }).reason, "vacaciones");
  // viernes 23:59 con la marca del viernes; sábado 00:01 ya no
  assert.equal(assistantStatus(at("2026-11-21T03:01:00Z"), S(), { workToday: "2026-11-20" }).reason, "no-habil");
});

test("assistantStatus: sin marca, igual que siempre", () => {
  assert.equal(assistantStatus(SAT, S(), {}).reason, "no-habil");
  assert.equal(assistantStatus(SAT, S(), { workToday: null }).reason, "no-habil");
});

test("assistantStatus: workToday no prende un asistente inactivo ni deshace 'Cerrar todo'", () => {
  assert.equal(assistantStatus(SAT, S({ active: false }), { workToday: "2026-11-21" }).reason, "inactivo");
  const st = { workToday: "2026-11-21", closing: { date: "2026-11-21", closedForToday: true } };
  assert.equal(assistantStatus(SAT, S(), st).reason, "cerrado-hoy");
});

test("morningShouldStart: con workToday de hoy arranca en sábado y en vacaciones", () => {
  assert.equal(morningShouldStart(SAT, S(), { workToday: "2026-11-21" }), true);
  assert.equal(morningShouldStart(TUE, S({ vacationUntil: "2026-11-30" }), { workToday: "2026-11-17" }), true);
});

test("morningShouldStart: workToday de ayer o sin marca no arranca", () => {
  assert.equal(morningShouldStart(SAT, S(), { workToday: "2026-11-20" }), false);
  assert.equal(morningShouldStart(SAT, S(), {}), false);
  assert.equal(morningShouldStart(TUE, S({ vacationUntil: "2026-11-30" }), { workToday: "2026-11-16" }), false);
});

test("closingDecision: con workToday el sábado pregunta a la hora de cierre como un día normal", () => {
  const sat18 = at("2026-11-21T21:00:00Z");
  assert.equal(closingDecision(sat18, S(), {}, { workToday: "2026-11-21" }), "prompt");
  assert.equal(closingDecision(sat18, S(), {}, { workToday: "2026-11-20" }), "none");
  assert.equal(closingDecision(sat18, S(), {}), "none");
});

test("applyWorkToday: prende con la fecha local de hoy y apaga borrando la marca", () => {
  const on = applyWorkToday({ x: 1 }, true, at("2026-11-21T02:30:00Z")); // viernes 23:30 en Argentina
  assert.deepEqual(on, { x: 1, workToday: "2026-11-20" });
  const off = applyWorkToday(on, false, SAT);
  assert.deepEqual(off, { x: 1 });
  assert.equal("workToday" in off, false);
});

// ---------- "Modo personal": apaga todo lo automático hasta las 00:00, cualquier día ----------
test("assistantStatus: personalToday de hoy gana sobre workToday, un día hábil o no", () => {
  assert.deepEqual(assistantStatus(TUE, S(), { personalToday: "2026-11-17" }), { on: false, reason: "personal" });
  assert.deepEqual(assistantStatus(SAT, S(), { personalToday: "2026-11-21" }), { on: false, reason: "personal" });
  // Si por error quedaran las dos marcas, personal gana.
  assert.equal(assistantStatus(TUE, S(), { personalToday: "2026-11-17", workToday: "2026-11-17" }).reason, "personal");
});

test("assistantStatus: personalToday de ayer no vale (se vence a las 00:00)", () => {
  assert.equal(assistantStatus(TUE, S(), { personalToday: "2026-11-16" }).on, true);
  assert.equal(assistantStatus(SAT, S(), { personalToday: "2026-11-20" }).reason, "no-habil");
});

test("assistantStatus: personalToday no prende un asistente inactivo", () => {
  assert.equal(assistantStatus(TUE, S({ active: false }), { personalToday: "2026-11-17" }).reason, "inactivo");
});

test("applyPersonalMode: prende con la fecha local de hoy y borra workToday; apaga borrando su marca", () => {
  const on = applyPersonalMode({ x: 1, workToday: "2026-11-20" }, true, at("2026-11-21T02:30:00Z")); // viernes 23:30 AR
  assert.deepEqual(on, { x: 1, personalToday: "2026-11-20" });
  assert.equal("workToday" in on, false);
  const off = applyPersonalMode(on, false, SAT);
  assert.deepEqual(off, { x: 1 });
  assert.equal("personalToday" in off, false);
});

test("applyWorkToday: prender 'Trabajo hoy' borra el modo personal (son opuestos)", () => {
  const on = applyWorkToday({ personalToday: "2026-11-21" }, true, SAT);
  assert.deepEqual(on, { workToday: "2026-11-21" });
  assert.equal("personalToday" in on, false);
});

// ---------- "Sin trabajo hoy": workFlowOn es la pregunta unica de si corre lo de trabajo ----------
test("workFlowOn: encendido un dia habil; apagado por sin trabajo, inactivo, vacaciones, no habil y cerrado", () => {
  assert.equal(workFlowOn(TUE, S(), {}), true);
  assert.equal(workFlowOn(TUE, S(), undefined), true);
  assert.equal(workFlowOn(TUE, S(), { personalToday: "2026-11-17" }), false);
  assert.equal(workFlowOn(TUE, S({ active: false }), {}), false);
  assert.equal(workFlowOn(TUE, S({ vacationUntil: "2026-11-20" }), {}), false);
  assert.equal(workFlowOn(SAT, S(), {}), false);
  assert.equal(workFlowOn(TUE, S(), { closing: { date: "2026-11-17", closedForToday: true } }), false);
  assert.equal(workFlowOn(SAT, S(), { workToday: "2026-11-21" }), true, "Trabajo hoy en un dia no habil");
});

test("liveBlockReason: el modo personal se llama 'sin trabajo hoy'", () => {
  assert.equal(liveBlockReason(TUE, S(), { personalToday: "2026-11-17" }, { wakeOk: true, convId: "c1" }), "sin trabajo hoy");
});
