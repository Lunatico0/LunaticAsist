// Lógica pura del Cierre del día y de Ajustes (public/hoy.js): pendientes con su decisión,
// decisions para POST /api/closing, textos del cierre, presupuesto diario automático y rangos.
import { test } from "node:test";
import assert from "node:assert/strict";
import * as H from "../public/hoy.js";

const SUMMARY = {
  pending: {
    queue: [{ id: "q1", kind: "reply", from: "kiosko-api", title: "Revisar el PR de Acme", text: "largo" }, { id: "q2", kind: "info", from: "kiosko-web", title: null, text: "Dejó el build en verde" }],
    plan: [{ id: "p1", time: "10:00", text: "Llamar a Ana Torres", done: false }, { id: "p2", time: null, text: "Ordenar notas", done: false }],
    inbox: [{ id: "i1", from: "Juan Perez", where: "Acme", text: "Pregunta por la factura", status: "pendiente" }],
  },
};

test("closingPending: junta cola, plan de hoy y Teams, con texto y origen", () => {
  const p = H.closingPending(SUMMARY);
  assert.deepEqual(p.map((x) => x.id), ["q1", "q2", "i1", "p1", "p2"]);
  assert.deepEqual(p[0], { id: "q1", src: "queue", text: "Revisar el PR de Acme", from: "Para responder · kiosko-api" });
  assert.equal(p[1].text, "Dejó el build en verde");
  assert.deepEqual(p[2], { id: "i1", src: "inbox", text: "Pregunta por la factura", from: "Para responder · Teams, Juan Perez" });
  assert.deepEqual(p[3], { id: "p1", src: "plan", text: "Llamar a Ana Torres", from: "Plan de hoy · 10:00" });
  assert.equal(p[4].from, "Plan de hoy");
  assert.deepEqual(H.closingPending(null), []);
  assert.deepEqual(H.closingPending({ pending: {} }), []);
});

test("closingDecisions: una decisión por pendiente, pasa a mañana por defecto, y lo elegido gana", () => {
  const p = H.closingPending(SUMMARY);
  assert.deepEqual(H.closingDecisions(p, {}), { q1: "move", q2: "move", i1: "move", p1: "move", p2: "move" });
  assert.deepEqual(H.closingDecisions(p, { q2: "discard", p1: "discard", ajeno: "discard", i1: "raro" }), { q1: "move", q2: "discard", i1: "move", p1: "discard", p2: "move" });
  assert.deepEqual(H.closingDecisions([], {}), {});
});

test("toggleDecision: alterna entre pasa a mañana y se descarta sin tocar las demás", () => {
  assert.deepEqual(H.toggleDecision({ a: "move", b: "move" }, "a"), { a: "discard", b: "move" });
  assert.deepEqual(H.toggleDecision({ a: "discard" }, "a"), { a: "move" });
  assert.deepEqual(H.toggleDecision({}, "c"), { c: "discard" });
});

test("canClose: hace falta una decisión válida para cada pendiente", () => {
  const p = H.closingPending(SUMMARY);
  assert.equal(H.canClose(p, H.closingDecisions(p, {})), true);
  assert.equal(H.canClose(p, { q1: "move" }), false);
  assert.equal(H.canClose(p, { ...H.closingDecisions(p, {}), q1: "otro" }), false);
  assert.equal(H.canClose([], {}), true);
});

test("pendingTag y closeLabel: etiqueta de cada pendiente y texto del botón de cerrar", () => {
  assert.deepEqual(H.pendingTag("move"), { label: "Pasa a mañana", move: true });
  assert.deepEqual(H.pendingTag("discard"), { label: "Se descarta", move: false });
  assert.equal(H.closeLabel({ a: "move", b: "move", c: "discard" }), "Pasar 2 a mañana y cerrar");
  assert.equal(H.closeLabel({ a: "move" }), "Pasar 1 a mañana y cerrar");
  assert.equal(H.closeLabel({ a: "discard" }), "Cerrar todo");
  assert.equal(H.closeLabel({}), "Cerrar todo");
});

test("closingCost: US$ como dato principal, despertares, uso de 5 h y los tokens como detalle", () => {
  assert.deepEqual(H.closingCost({ usd: 2.31, wakes: 6, fivePct: 41, inputTokens: 12300, outputTokens: 850 }),
    { usd: "US$ 2,31", wakes: "en 6 despertares", usage: "Uso de 5 h al 41 %.", tokens: "12,3 k tokens de entrada y 850 de salida" });
  const one = H.closingCost({ usd: 0, wakes: 1, fivePct: null });
  assert.equal(one.wakes, "en 1 despertar");
  assert.equal(one.usage, "");
  assert.equal(one.tokens, null);
  assert.equal(H.closingCost({ usd: null, wakes: 0 }).usd, "US$ 0,00");
  assert.equal(H.closingCost({ usd: 1, wakes: 0 }).wakes, "sin despertares automáticos");
});

test("notesLine: ideas abiertas que quedan guardadas; sin notas, null", () => {
  assert.deepEqual(H.notesLine([{ text: "Probar el kiosko" }]), { lead: "1 idea abierta queda guardada, sin fecha:", list: "probar el kiosko." });
  assert.deepEqual(H.notesLine([{ text: "Ordenar el menú." }, { text: "Mover el botón" }, { text: "Otra" }]), { lead: "3 ideas abiertas quedan guardadas, sin fecha:", list: "ordenar el menú, mover el botón y otra." });
  // Un nombre propio al principio (la segunda palabra también va en mayúscula, o es una sigla) queda como está.
  assert.equal(H.notesLine([{ text: "Ana Torres pidió el menú" }, { text: "API nueva de Acme" }]).list, "Ana Torres pidió el menú y API nueva de Acme.");
  assert.equal(H.notesLine([]), null);
  assert.equal(H.notesLine(undefined), null);
});

test("closingBack: título y texto después de Hoy trabajo tarde o Seguir 30 min", () => {
  assert.deepEqual(H.closingBack("late"), { title: "Listo, hoy no te pregunto más", text: "Lo automático sigue andando. Cuando quieras cerrar, está en el anillo de uso de arriba." });
  assert.deepEqual(H.closingBack("snooze", "18:30"), { title: "Te pregunto de nuevo a las 18:30", text: "Mientras tanto, todo sigue igual." });
  assert.equal(H.closingBack("snooze").title, "Te pregunto de nuevo en 30 min");
  assert.equal(H.closingBack("close"), null);
});

test("dailyPctView: automático (null) muestra 100 / días hábiles; un valor propio se muestra tal cual", () => {
  assert.deepEqual(H.dailyPctView({ dailyUsagePct: null, workdays: [1, 2, 3, 4, 5] }), { auto: true, value: 20, autoValue: 20 });
  assert.deepEqual(H.dailyPctView({ dailyUsagePct: null, workdays: [1, 2, 3] }), { auto: true, value: 33, autoValue: 33 });
  assert.deepEqual(H.dailyPctView({ dailyUsagePct: 30, workdays: [1, 2, 3, 4, 5] }), { auto: false, value: 30, autoValue: 20 });
  assert.deepEqual(H.dailyPctView({ workdays: [] }), { auto: true, value: 100, autoValue: 100 });
  assert.deepEqual(H.dailyPctView({}), { auto: true, value: 20, autoValue: 20 });
});

test("parseIntIn: entero dentro del rango; vacío es null solo si se permite", () => {
  assert.deepEqual(H.parseIntIn("80", 50, 100), { ok: true, value: 80 });
  assert.deepEqual(H.parseIntIn(" 50 ", 50, 100), { ok: true, value: 50 });
  assert.equal(H.parseIntIn("49", 50, 100).ok, false);
  assert.equal(H.parseIntIn("101", 50, 100).error, "Poné un número entero de 50 a 100.");
  assert.equal(H.parseIntIn("7.5", 1, 100).ok, false);
  assert.equal(H.parseIntIn("-1", 0, 200).ok, false);
  assert.equal(H.parseIntIn("", 50, 100).ok, false);
  assert.deepEqual(H.parseIntIn("", 1, 100, { empty: true }), { ok: true, value: null });
  assert.deepEqual(H.parseIntIn("0", 0, 200), { ok: true, value: 0 });
});
