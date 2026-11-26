import "./helpers/profile.mjs";
// Camino barato: /estado y la despedida sin Claude; /teams y /hoy con un one-shot de sonnet.
import { test } from "node:test";
import assert from "node:assert/strict";
import { teamsQuickPrompt, estadoText, farewellText, costToday, conversationCost, runQuick, recordLocalTurn, quickPendingItem, QUICK_SCHEMA } from "../lib/quick.mjs";
import { buildSyncArgs } from "../lib/claude.mjs";

const NOW = new Date("2026-11-23T13:00:00Z"); // 10:00 en Argentina
const DASH = /[–—]/;

test("teamsQuickPrompt: solo Teams importantes de hoy (fecha local); sin ninguna, null", () => {
  const items = [
    { id: "1", source: "teams", important: true, sender: "Juan", chat: "Kiosko", text: "¿Sale el build?", at: "2026-11-23T12:30:00Z" },
    { id: "2", source: "teams", important: false, sender: "Ana", text: "jaja", at: "2026-11-23T12:31:00Z" },
    { id: "3", source: "outlook", important: true, sender: "JD", text: "mail", at: "2026-11-23T12:32:00Z" },
    { id: "4", source: "teams", important: true, sender: "Viejo", text: "ayer", at: "2026-11-22T12:00:00Z" },
    { id: "5", source: "teams", important: true, sender: "Lucas", text: "corto", at: "2026-11-23T12:40:00Z", full: { status: "ok", text: "texto completo de Lucas" } },
  ];
  const p = teamsQuickPrompt({ items }, NOW);
  assert.match(p, /Juan/);
  assert.match(p, /Kiosko/);
  assert.match(p, /texto completo de Lucas/, "usa el texto completo si está");
  assert.doesNotMatch(p, /Ana|JD|Viejo/);
  assert.equal(teamsQuickPrompt({ items: items.filter((i) => i.id !== "1" && i.id !== "5") }, NOW), null);
  assert.equal(teamsQuickPrompt(null, NOW), null);
});

test("estadoText: estado, vivo, despertares contra el tope y costo de hoy, sin guiones largos", () => {
  const t = estadoText({ assistant: { on: true, reason: null }, liveAlive: true, wakes: 3, wakesMax: 10, costToday: 1.234 });
  assert.match(t, /activo/i);
  assert.match(t, /vivo/i);
  assert.match(t, /3 de 10/);
  assert.match(t, /US\$ ?1[.,]23/);
  assert.doesNotMatch(t, DASH);
  const off = estadoText({ assistant: { on: false, reason: "no-habil" }, liveAlive: false, wakes: 0, wakesMax: 10, costToday: null });
  assert.match(off, /no.*h[aá]bil/i);
  assert.match(off, /cerrado|no est[aá] corriendo|apagado/i);
  assert.doesNotMatch(off, /US\$/, "sin dato de costo no inventa uno");
});

test("farewellText: corto y sin guiones largos", () => {
  const t = farewellText(NOW);
  assert.ok(t.length > 0 && t.length < 120);
  assert.doesNotMatch(t, DASH);
});

test("costToday: suma el costo de los mensajes de hoy (fecha local); sin ninguno, null", () => {
  const convs = [
    { messages: [{ ts: "2026-11-23T12:00:00Z", cost: 0.5 }, { ts: "2026-11-22T12:00:00Z", cost: 9 }, { ts: "2026-11-23T12:10:00Z" }] },
    { messages: [{ ts: "2026-11-23T12:20:00Z", cost: 0.25 }] },
  ];
  assert.equal(costToday(convs, NOW), 0.75);
  assert.equal(costToday([{ messages: [{ ts: "2026-11-23T12:10:00Z" }] }], NOW), null);
  assert.equal(costToday([], NOW), null);
});

test("conversationCost: US$ de toda la conversación y los tokens como detalle (entrada incluye cache)", () => {
  const c = { messages: [
    { role: "user", ts: "2026-11-22T12:00:00Z" },
    { role: "assistant", ts: "2026-11-22T12:01:00Z", cost: 1.25, usage: { input: 10, cacheCreate: 2000, cacheRead: 30000, output: 500 } },
    { role: "assistant", ts: "2026-11-23T12:01:00Z", cost: 0.5, usage: { input: 5, cacheCreate: 0, cacheRead: 40000, output: 250 } },
    { role: "assistant", ts: "2026-11-23T12:05:00Z", status: "error" },
    { role: "agent", ts: "2026-11-23T12:06:00Z", content: "x" },
  ] };
  assert.deepEqual(conversationCost(c), { usd: 1.75, inputTokens: 72015, outputTokens: 750 });
  assert.deepEqual(conversationCost({ messages: [{ role: "user", ts: "2026-11-23T12:00:00Z" }] }), { usd: null, inputTokens: 0, outputTokens: 0 }, "sin costo: null, no inventa 0");
  assert.deepEqual(conversationCost(null), { usd: null, inputTokens: 0, outputTokens: 0 });
  assert.equal(costToday([c], NOW), 0.5, "costToday sigue igual");
});

test("runQuick: one-shot con buildSyncArgs, sonnet, sin herramientas, y limpia guiones largos", async () => {
  const calls = [];
  const run = (opts) => { calls.push(opts); return { promise: Promise.resolve({ code: 0, limited: false, result: { ok: true, structured: { text: "Juan pregunta por el build — contestale hoy." }, cost: 0.02, usage: { input: 1 } } }), cancel: () => {} }; };
  const r = await runQuick({ command: "teams", prompt: "DATOS", settings: { syncModel: "sonnet" }, run, cwd: "X" });
  assert.equal(r.ok, true);
  assert.equal(r.text, "Juan pregunta por el build, contestale hoy.");
  assert.equal(r.cost, 0.02);
  assert.equal(calls.length, 1);
  const a = calls[0].args;
  assert.deepEqual(a, buildSyncArgs({ schema: QUICK_SCHEMA, tools: [], model: "sonnet", systemPrompt: a[a.indexOf("--append-system-prompt") + 1] }));
  assert.match(calls[0].prompt, /DATOS/);
  assert.equal(calls[0].cwd, "X");
});

test("runQuick: si claude falla o se queda sin uso devuelve ok false con un texto para Ana", async () => {
  const limited = () => ({ promise: Promise.resolve({ code: 1, limited: true, result: null }), cancel: () => {} });
  const r1 = await runQuick({ command: "hoy", prompt: "x", settings: {}, run: limited });
  assert.equal(r1.ok, false);
  assert.match(r1.text, /uso/i);
  const boom = () => ({ promise: Promise.reject(new Error("No encontré claude.exe.")), cancel: () => {} });
  const r2 = await runQuick({ command: "hoy", prompt: "x", settings: {}, run: boom });
  assert.equal(r2.ok, false);
  assert.match(r2.text, /claude\.exe/);
});

test("recordLocalTurn: guarda el mensaje de Ana y la respuesta; titula la primera vez", () => {
  const c = { title: "Conversación", messages: [] };
  const user = { id: "u", role: "user", content: "/estado", ts: "t" };
  const msg = { id: "a", role: "assistant", content: "ok", local: true, ts: "t" };
  recordLocalTurn(c, { userMsg: user, msg });
  assert.deepEqual(c.messages, [user, msg]);
  assert.equal(c.title, "/estado");
  recordLocalTurn(c, { userMsg: { ...user, id: "u2", content: "chau" }, msg: { ...msg, id: "a2" } });
  assert.equal(c.title, "/estado", "no retitula");
  assert.equal(c.quickPending, undefined);
});

test("recordLocalTurn: una consulta rápida reemplaza la pendiente anterior", () => {
  const c = { title: "x", messages: [], quickPending: { command: "hoy", text: "vieja", at: "2026-11-23T12:00:00Z" } };
  recordLocalTurn(c, { userMsg: { role: "user", content: "/teams" }, msg: { role: "assistant", content: "nueva" }, quickPending: quickPendingItem("teams", "nueva", NOW) });
  assert.deepEqual(c.quickPending, { command: "teams", text: "nueva", at: NOW.toISOString() });
});
