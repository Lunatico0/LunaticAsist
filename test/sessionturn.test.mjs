import "./helpers/profile.mjs";
import { test } from "node:test";
import assert from "node:assert/strict";
import { SessionTurnQueue, sessionTurnDecision, conversationWarm, fallbackContent, sessionFrom } from "../lib/sessionturn.mjs";

const wait = (ms) => new Promise((r) => setTimeout(r, ms));

test("SessionTurnQueue: varias respuestas juntas de la misma conversación van en UN solo turno", async () => {
  const runs = [];
  const q = new SessionTurnQueue({ windowMs: 30, retryMs: 10, run: async (id) => { runs.push(id); } });
  q.notify("c1");
  await wait(10);
  q.notify("c1");
  q.notify("c1");
  assert.deepEqual(runs, [], "dentro de la ventana no corre nada");
  await wait(80);
  assert.deepEqual(runs, ["c1"]);
});

test("SessionTurnQueue: con un turno en curso se encola y corre apenas se libera", async () => {
  const runs = [];
  let busy = true;
  const q = new SessionTurnQueue({ windowMs: 10, retryMs: 10, isBusy: () => busy, run: async (id) => { runs.push(id); } });
  q.notify("c1");
  await wait(60);
  assert.deepEqual(runs, [], "ocupado: espera");
  busy = false;
  await wait(40);
  assert.deepEqual(runs, ["c1"]);
});

test("SessionTurnQueue: un turno por vez, aunque haya varias conversaciones", async () => {
  let inFlight = 0, maxInFlight = 0;
  const runs = [];
  const q = new SessionTurnQueue({ windowMs: 5, retryMs: 5, run: async (id) => { inFlight++; maxInFlight = Math.max(maxInFlight, inFlight); runs.push(id); await wait(20); inFlight--; } });
  q.notify("c1");
  q.notify("c2");
  await wait(120);
  assert.deepEqual(runs.sort(), ["c1", "c2"]);
  assert.equal(maxInFlight, 1);
});

test("SessionTurnQueue.hold: mientras Ana manda no arranca otro turno; settle corre ya el de su conversación", async () => {
  const runs = [];
  const q = new SessionTurnQueue({ windowMs: 5, retryMs: 5, run: async (id) => { runs.push(id); await wait(10); } });
  const release = q.hold();
  q.notify("c1");
  q.notify("c2");
  await wait(40);
  assert.deepEqual(runs, [], "retenido");
  await q.settle("c1");
  assert.deepEqual(runs, ["c1"], "el de su conversación se resume antes de su mensaje");
  await wait(30);
  assert.deepEqual(runs, ["c1"], "el otro sigue retenido");
  release();
  await wait(60);
  assert.deepEqual(runs, ["c1", "c2"]);
});

test("SessionTurnQueue.settle: espera el turno que está corriendo", async () => {
  let done = false;
  const q = new SessionTurnQueue({ windowMs: 1, retryMs: 5, run: async () => { await wait(40); done = true; } });
  q.notify("c1");
  await wait(15);
  await q.settle("c9");
  assert.equal(done, true);
});

test("SessionTurnQueue: un turno que falla no traba la cola", async () => {
  const runs = [];
  const q = new SessionTurnQueue({ windowMs: 5, retryMs: 5, run: async (id) => { runs.push(id); if (id === "c1") throw new Error("boom"); } });
  q.notify("c1");
  await wait(30);
  q.notify("c2");
  await wait(40);
  assert.deepEqual(runs, ["c1", "c2"]);
});

const NOW = new Date("2026-11-23T15:00:00Z"); // lunes
const TODAY = "2026-11-23";

test("sessionTurnDecision: corre si hay cupo; pasado el tope vuelve al buzón y avisa UNA vez", () => {
  const settings = { autoWakeDailyMax: 40 };
  assert.deepEqual(sessionTurnDecision({ now: NOW, today: TODAY, settings, state: { liveWakes: { date: TODAY, count: 39 } } }), { action: "run" });
  assert.deepEqual(sessionTurnDecision({ now: NOW, today: TODAY, settings, state: { liveWakes: { date: TODAY, count: 40 } } }), { action: "cap", notify: true });
  assert.deepEqual(sessionTurnDecision({ now: NOW, today: TODAY, settings, state: { liveWakes: { date: TODAY, count: 40 }, wakeCapNotice: TODAY } }), { action: "cap", notify: false }, "ya avisó hoy");
  assert.deepEqual(sessionTurnDecision({ now: NOW, today: TODAY, settings, state: { liveWakes: { date: TODAY, count: 40 }, wakeCapNotice: "2026-11-20" } }), { action: "cap", notify: true }, "el aviso de otro día no cuenta");
  assert.deepEqual(sessionTurnDecision({ now: NOW, today: TODAY, settings, state: { liveWakes: { date: "2026-11-20", count: 40 } } }), { action: "run" }, "día nuevo");
  assert.equal(sessionTurnDecision({ now: NOW, today: TODAY, settings: { autoWakeDailyMax: 0 }, state: {} }).action, "cap", "0 los apaga");
});

test("sessionTurnDecision: asistente apagado o proveedor alternativo: queda en el buzón como hoy", () => {
  assert.equal(sessionTurnDecision({ now: NOW, today: TODAY, settings: { autoWakeDailyMax: 40, provider: "openai" }, state: {} }).action, "inbox");
  assert.equal(sessionTurnDecision({ now: NOW, today: TODAY, settings: { autoWakeDailyMax: 40, active: false }, state: {} }).action, "inbox");
  assert.equal(sessionTurnDecision({ now: NOW, today: TODAY, settings: { autoWakeDailyMax: 40 }, state: { closing: { date: TODAY, closedForToday: true } } }).action, "inbox");
});

test("sessionTurnDecision: conversación fría (sin vivo y sin uso en 30 min): queda en el buzón sin gastar ni contar en el tope", () => {
  const settings = { autoWakeDailyMax: 40 };
  assert.deepEqual(sessionTurnDecision({ now: NOW, today: TODAY, settings, state: {}, warm: false }), { action: "inbox", reason: "conversación fría" });
  assert.equal(sessionTurnDecision({ now: NOW, today: TODAY, settings, state: { liveWakes: { date: TODAY, count: 40 } }, warm: false }).action, "inbox", "fría no avisa tope");
  assert.deepEqual(sessionTurnDecision({ now: NOW, today: TODAY, settings, state: {}, warm: true }), { action: "run" });
});

test("conversationWarm: el vivo está ahí, o Ana o el asistente escribieron hace menos de 30 min", () => {
  const ago = (min) => ({ role: "user", ts: new Date(NOW.getTime() - min * 60000).toISOString() });
  assert.equal(conversationWarm({ now: NOW, liveHere: true, messages: [] }), true, "vivo en la conversación");
  assert.equal(conversationWarm({ now: NOW, liveHere: false, messages: [ago(29)] }), true);
  assert.equal(conversationWarm({ now: NOW, liveHere: false, messages: [ago(31)] }), false);
  assert.equal(conversationWarm({ now: NOW, liveHere: false, messages: [{ ...ago(5), role: "assistant" }] }), true, "respuesta del asistente también calienta");
  assert.equal(conversationWarm({ now: NOW, liveHere: false, messages: [ago(45), { ...ago(1), role: "agent" }] }), false, "lo que manda una sesión no calienta la cache");
  assert.equal(conversationWarm({ now: NOW, liveHere: false, messages: [] }), false, "sin mensajes");
});

test("fallbackContent: deja lo que dijo cada sesión, recortado, sin guiones largos", () => {
  const long = "a".repeat(2000);
  const t = fallbackContent([{ from: "kiosko-minipos-d8", project: "Kiosko", content: "Arranqué con propinas" }, { from: "peluqueria-0e", content: long }]);
  assert.match(t, /kiosko-minipos-d8 \(Kiosko\): Arranqué con propinas/);
  assert.match(t, /peluqueria-0e: a+\.\.\./);
  assert.ok(t.length < 900, `recortado (${t.length})`);
  assert.ok(![0x2013, 0x2014].some((c) => t.includes(String.fromCharCode(c))), "sin guiones largos");
  assert.equal(sessionFrom([{ from: "a" }, { from: "b" }, { from: "a" }]), "a, b");
});
