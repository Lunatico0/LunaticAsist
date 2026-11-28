// Lógica pura del repaso del viernes en Hoy (public/hoy.js): cuándo se ve la tarjeta, el estado de la
// propuesta del lunes y la edición antes de aceptar (quitar y cambiar ítems).
import { test } from "node:test";
import assert from "node:assert/strict";
import * as H from "../public/hoy.js";

const REC = { date: "2026-11-27", monday: "2026-11-30", proposal: { status: "ok", summary: "", items: [{ id: "w0", time: "09:00", text: "Cerrar el sprint" }, { id: "w1", time: null, text: "Revisar el PR" }] }, decision: null };

test("weeklyCardVisible: del viernes al lunes de la propuesta", () => {
  assert.equal(H.weeklyCardVisible(REC, "2026-11-27"), true);
  assert.equal(H.weeklyCardVisible(REC, "2026-11-30"), true);
  assert.equal(H.weeklyCardVisible(REC, "2026-12-01"), false);
  assert.equal(H.weeklyCardVisible(REC, "2026-11-26"), false);
  assert.equal(H.weeklyCardVisible(null, "2026-11-27"), false);
});

test("weeklyStatus: propuesta, aceptada, deshecha, descartada, corte y error", () => {
  assert.equal(H.weeklyStatus(REC), "Propuesta para el lunes: 2 ítems.");
  assert.equal(H.weeklyStatus({ ...REC, proposal: { status: "ok", items: [] } }), "Propuesta para el lunes: nada nuevo.");
  assert.equal(H.weeklyStatus({ ...REC, proposal: { status: "corte", items: [] } }), "No propuse el plan del lunes: modo ahorro, corte del 95 % semanal.");
  assert.equal(H.weeklyStatus({ ...REC, proposal: { status: "error", items: [], error: "Se pasó del tiempo máximo." } }), "No pude proponer el plan del lunes: Se pasó del tiempo máximo.");
  assert.equal(H.weeklyStatus({ ...REC, proposal: { status: "pending", items: [] } }), "Estoy armando la propuesta del lunes.");
  const acc = { ...REC, decision: { status: "accepted", actions: [{ ok: true, undo: { type: "plan.remove" }, undone: false }, { ok: false }] } };
  assert.equal(H.weeklyStatus(acc), "Aceptaste 1 para el lunes.");
  assert.equal(H.weeklyCanUndo(acc), true);
  const undone = { ...REC, decision: { ...acc.decision, actions: [{ ok: true, undo: { type: "plan.remove" }, undone: true }, { ok: false }], undoneAt: "2026-11-27T22:00:00Z" } };
  assert.equal(H.weeklyStatus(undone), "Deshiciste el plan del lunes.");
  assert.equal(H.weeklyCanUndo(undone), false);
  assert.equal(H.weeklyStatus({ ...REC, decision: { status: "discarded" } }), "Descartaste la propuesta del lunes.");
  assert.equal(H.weeklyCanUndo(REC), false);
});

test("weeklyEdits y weeklyAcceptItems: editar, quitar y lo que va a POST accept", () => {
  const e = H.weeklyEdits(REC);
  assert.deepEqual(e, [{ id: "w0", time: "09:00", text: "Cerrar el sprint", removed: false }, { id: "w1", time: "", text: "Revisar el PR", removed: false }]);
  assert.deepEqual(H.weeklyEdits({ ...REC, decision: { status: "discarded" } }), [], "ya decidido: nada que editar");
  assert.deepEqual(H.weeklyEdits({ ...REC, proposal: { status: "corte", items: [] } }), []);
  e[0].text = "  Cerrar el sprint 12  ";
  e[0].time = " ";
  e[1].removed = true;
  assert.deepEqual(H.weeklyAcceptItems(e), [{ time: null, text: "Cerrar el sprint 12" }]);
  assert.deepEqual(H.weeklyAcceptItems([{ id: "x", time: "10:00", text: "   ", removed: false }]), [], "sin texto no va");
});

test("weeklyLines y hoursText: las líneas del resumen", () => {
  assert.equal(H.hoursText(60), "1 h");
  const lines = H.weeklyLines({ meetings: { count: 0, minutes: 0 }, prs: { status: "ok", prs: [] }, plan: { done: [{}, {}], pending: [] }, sessions: [], usage: { weeklyPct: null } });
  assert.deepEqual(lines, ["Reuniones: ninguna.", "PRs mergeados: 0.", "Plan: 2 hechos, 0 pendientes.", "Sesiones: ninguna te escribió esta semana.", "Uso semanal: sin dato."]);
});

test("weeklyLines: uso total, por dia y gasto aproximado por conversacion", () => {
  const base = { meetings: { count: 0, minutes: 0 }, prs: { status: "ok", prs: [] }, plan: { done: [], pending: [] }, sessions: [] };
  const lines = H.weeklyLines({ ...base, usage: {
    weeklyPct: 62,
    byDay: [{ date: "2026-11-23", usedPct: 12 }, { date: "2026-11-24", usedPct: 8 }],
    byConversation: [{ title: "Grande", usd: 1.2 }, { title: "Otra", usd: 0.85 }],
  } });
  assert.ok(lines.includes("Uso semanal: 62 % (total de la cuenta)."), JSON.stringify(lines));
  assert.ok(lines.includes("Por día: lun 12 %, mar 8 %."), JSON.stringify(lines));
  assert.ok(lines.includes("Gasto aproximado por conversación: Grande 1,20 US$, Otra 0,85 US$ (estimado)."), JSON.stringify(lines));
  const plain = H.weeklyLines({ ...base, usage: { weeklyPct: 10, byDay: [], byConversation: [] } });
  assert.equal(plain.length, 5);
});
