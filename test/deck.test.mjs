import "./helpers/profile.mjs";
// Estado liviano para el deck (LunaticDeck): GET /api/deck y el evento SSE "deck".
// Lógica pura: sin server, sin disco.
import { test } from "node:test";
import assert from "node:assert/strict";
import { computeDeck, deckSafe, deckKey, createDeckNotifier } from "../lib/deck.mjs";

const a = (ts, extra = {}) => ({ id: `m-${ts}`, role: "assistant", content: `Contenido ${ts}`, summary: `Resumen ${ts}`, ts, status: "ok", ...extra });
const u = (ts) => ({ id: `u-${ts}`, role: "user", content: "hola", ts });
const conv = (id, messages) => ({ id, title: id, messages });

test("computeDeck idle: sin conversaciones el estado es idle y last null", () => {
  assert.deepEqual(computeDeck([]), { version: 1, state: "idle", unanswered: 0, last: null });
});

test("computeDeck idle: todo contestado, last es el último mensaje del asistente de cualquier conversación", () => {
  const d = computeDeck([
    conv("conv-aaa", [a("2026-12-01T10:00:00.000Z"), u("2026-12-01T10:05:00.000Z")]),
    conv("conv-bbb", [a("2026-12-02T09:00:00.000Z", { suggestions: ["Seguí"] }), u("2026-12-02T09:01:00.000Z")]),
  ]);
  assert.equal(d.state, "idle");
  assert.equal(d.unanswered, 0);
  assert.deepEqual(d.last, { conversationId: "conv-bbb", summary: "Resumen 2026-12-02T09:00:00.000Z", content: "Contenido 2026-12-02T09:00:00.000Z", suggestions: ["Seguí"], ts: "2026-12-02T09:00:00.000Z" });
});

test("computeDeck waiting: cuenta las conversaciones cuyo último mensaje es del asistente; last es el más reciente entre ellas", () => {
  const d = computeDeck([
    conv("conv-aaa", [u("2026-12-01T10:00:00.000Z"), a("2026-12-01T10:01:00.000Z", { from: "kiosko-0a", wake: true })]),
    conv("conv-bbb", [a("2026-12-02T08:00:00.000Z", { suggestions: ["Uno", "Dos"] })]),
    // Más nueva, pero ya contestada: no pisa a las sin contestar.
    conv("conv-ccc", [a("2026-12-03T08:00:00.000Z"), u("2026-12-03T08:01:00.000Z")]),
  ]);
  assert.equal(d.state, "waiting");
  assert.equal(d.unanswered, 2);
  assert.equal(d.last.conversationId, "conv-bbb");
  assert.deepEqual(d.last.suggestions, ["Uno", "Dos"]);
});

test("computeDeck thinking: respondiendo y sin pendientes es thinking; con pendientes gana waiting", () => {
  const answered = [conv("conv-aaa", [a("2026-12-01T10:00:00.000Z"), u("2026-12-01T10:01:00.000Z")])];
  assert.equal(computeDeck(answered, { thinking: true }).state, "thinking");
  const pending = [conv("conv-aaa", [a("2026-12-01T10:00:00.000Z")])];
  assert.equal(computeDeck(pending, { thinking: true }).state, "waiting");
});

test("computeDeck: sin summary guardado usa el derivado del contenido y suggestions es siempre una lista", () => {
  const d = computeDeck([conv("conv-aaa", [{ id: "x", role: "assistant", content: "Terminé la etapa 3. Detalle largo.", ts: "2026-12-01T10:00:00.000Z" }])]);
  assert.equal(d.last.summary, "Terminé la etapa 3.");
  assert.deepEqual(d.last.suggestions, []);
});

test("deckSafe error: si el cálculo falla, state error", async () => {
  const d = await deckSafe(async () => { throw new Error("disco"); });
  assert.deepEqual(d, { version: 1, state: "error", unanswered: 0, last: null });
});

test("deckKey: cambia con state, unanswered y last.conversationId o ts, y con nada más", () => {
  const base = computeDeck([conv("conv-aaa", [a("2026-12-01T10:00:00.000Z")])]);
  const same = computeDeck([conv("conv-aaa", [a("2026-12-01T10:00:00.000Z", { content: "otro", suggestions: ["x"] })])]);
  assert.equal(deckKey(base), deckKey(same));
  assert.equal(deckKey(base), deckKey(computeDeck([conv("conv-aaa", [a("2026-12-01T10:00:00.000Z")])], { thinking: true })), "con pendientes gana waiting: misma clave");
  assert.notEqual(deckKey(base), deckKey(computeDeck([conv("conv-aaa", [a("2026-12-01T10:00:00.000Z"), u("2026-12-01T10:01:00.000Z")])])), "al contestar cambia");
  assert.notEqual(deckKey(base), deckKey(computeDeck([conv("conv-aaa", [a("2026-12-01T10:00:01.000Z")])])), "otro ts");
  assert.notEqual(deckKey(base), deckKey(computeDeck([conv("conv-bbb", [a("2026-12-01T10:00:00.000Z")])])), "otra conversación");
});

test("createDeckNotifier: emite solo cuando cambia y nunca repite lo mismo", async () => {
  let convs = [conv("conv-aaa", [a("2026-12-01T10:00:00.000Z")])];
  let thinking = false;
  const out = [];
  const n = createDeckNotifier({ load: async () => convs, thinking: () => thinking, emit: (d) => out.push(d) });
  await n.baseline();
  await n.refresh();
  await n.refresh();
  assert.equal(out.length, 0, "nada cambió desde la base");
  convs = [conv("conv-aaa", [a("2026-12-01T10:00:00.000Z"), u("2026-12-01T10:02:00.000Z")])];
  await Promise.all([n.refresh(), n.refresh(), n.refresh()]);
  assert.equal(out.length, 1);
  assert.equal(out[0].state, "idle");
  thinking = true;
  await n.refresh();
  await n.refresh();
  assert.equal(out.length, 2);
  assert.equal(out[1].state, "thinking");
  convs = [conv("conv-aaa", [a("2026-12-01T10:00:00.000Z"), u("2026-12-01T10:02:00.000Z"), a("2026-12-01T10:03:00.000Z")])];
  await n.refresh();
  assert.equal(out.length, 3);
  assert.equal(out[2].state, "waiting");
  assert.equal(out[2].last.ts, "2026-12-01T10:03:00.000Z");
});

const g = (ts, extra = {}) => ({ id: `g-${ts}`, role: "agent", from: "kiosko-0a", content: `Aviso ${ts}. Detalle.`, ts, delivered: false, ...extra });

test("computeDeck: un aviso de sesión (role agent) como último mensaje cuenta como sin contestar", () => {
  const d = computeDeck([conv("conv-aaa", [u("2026-12-01T10:00:00.000Z"), g("2026-12-01T10:01:00.000Z")])]);
  assert.equal(d.unanswered, 1);
  assert.equal(d.state, "waiting");
  assert.equal(d.last.conversationId, "conv-aaa");
  assert.equal(d.last.summary, "Aviso 2026-12-01T10:01:00.000Z.");
  assert.deepEqual(d.last.suggestions, []);
});

test("computeDeck: un aviso de sesión seguido de una respuesta del usuario ya no cuenta", () => {
  const d = computeDeck([conv("conv-aaa", [g("2026-12-01T10:01:00.000Z"), u("2026-12-01T10:02:00.000Z")])]);
  assert.equal(d.unanswered, 0);
  assert.equal(d.state, "idle");
  assert.equal(d.last.conversationId, "conv-aaa", "el fallback any incluye los avisos");
});

test("computeDeck: last es el más reciente entre avisos y respuestas del asistente sin contestar", () => {
  const d = computeDeck([
    conv("conv-aaa", [a("2026-12-01T10:00:00.000Z")]),
    conv("conv-bbb", [g("2026-12-01T11:00:00.000Z")]),
  ]);
  assert.equal(d.unanswered, 2);
  assert.equal(d.last.conversationId, "conv-bbb");
});
