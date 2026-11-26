import "./helpers/profile.mjs";
import { test } from "node:test";
import assert from "node:assert/strict";
import { SessionTurnQueue, sessionTurnDecision, conversationWarm, fallbackContent, sessionFrom, warmMinutesLeft, coldTurnEstimate, COLD_TURN_USD, resumeMode, applyResumeMode } from "../lib/sessionturn.mjs";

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

test("SessionTurnQueue.settle con Retomar completo: no corre el turno de sesión (no rota); lo lee el turno del usuario", async () => {
  const runs = [];
  const q = new SessionTurnQueue({ windowMs: 5, retryMs: 5, run: async (id) => { runs.push(id); await wait(10); } });
  const release = q.hold();
  q.notify("c1");
  q.notify("c2");
  try {
    await q.settle("c1", { runPending: false });
    assert.deepEqual(runs, [], "el pendiente de su conversación no corre: lo consume el turno que pidió el contexto completo");
  } finally { release(); } // en rojo, la cola retenida no deja terminar el proceso
  await wait(60);
  assert.deepEqual(runs, ["c2"], "c1 salió de la cola; la otra conversación sigue igual");
});

test("SessionTurnQueue.blocked: retenida por un mensaje del usuario u ocupada, igual que la ventana", () => {
  let busy = false;
  const q = new SessionTurnQueue({ windowMs: 5, retryMs: 5, isBusy: () => busy, run: async () => {} });
  assert.equal(q.blocked(), false);
  const release = q.hold();
  assert.equal(q.blocked(), true, "un mensaje del usuario la retiene: \"Procesar ahora\" no se mete en el medio");
  release();
  assert.equal(q.blocked(), false);
  busy = true;
  assert.equal(q.blocked(), true, "chat o vivo ocupado");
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

test("sessionTurnDecision: con coldPolicy \"preguntar\", la fría pide permiso en vez de esperar", () => {
  const settings = { autoWakeDailyMax: 40, coldPolicy: "preguntar" };
  assert.deepEqual(sessionTurnDecision({ now: NOW, today: TODAY, settings, state: {}, warm: false }), { action: "ask", reason: "conversación fría: preguntar" });
  assert.deepEqual(sessionTurnDecision({ now: NOW, today: TODAY, settings, state: {}, warm: true }), { action: "run" }, "caliente corre igual");
  assert.deepEqual(sessionTurnDecision({ now: NOW, today: TODAY, settings: { autoWakeDailyMax: 40, coldPolicy: "esperar" }, state: {}, warm: false }), { action: "inbox", reason: "conversación fría" });
  assert.equal(sessionTurnDecision({ now: NOW, today: TODAY, settings: { ...settings, active: false }, state: {}, warm: false }).action, "inbox", "apagado no pregunta");
});

test("warmMinutesLeft: minutos que le quedan caliente; 0 si está fría; null si el vivo está ahí", () => {
  const ago = (min, role = "user") => ({ role, ts: new Date(NOW.getTime() - min * 60000).toISOString() });
  assert.equal(warmMinutesLeft({ now: NOW, liveHere: true, messages: [] }), null);
  assert.equal(warmMinutesLeft({ now: NOW, liveHere: false, messages: [ago(10)] }), 20);
  assert.equal(warmMinutesLeft({ now: NOW, liveHere: false, messages: [ago(29.5, "assistant")] }), 1, "medio minuto redondea para arriba");
  assert.equal(warmMinutesLeft({ now: NOW, liveHere: false, messages: [ago(30)] }), 0);
  assert.equal(warmMinutesLeft({ now: NOW, liveHere: false, messages: [ago(45), ago(1, "agent")] }), 0, "lo de una sesión no calienta");
  assert.equal(warmMinutesLeft({ now: NOW, liveHere: false, messages: [] }), 0);
  for (const min of [0, 5, 29.99, 30, 31]) {
    const args = { now: NOW, liveHere: false, messages: [ago(min)] };
    assert.equal(warmMinutesLeft(args) > 0, conversationWarm(args), `coherente con conversationWarm a ${min} min`);
  }
});

test("coldTurnEstimate: sin turnos fríos guardados usa el rango medido", () => {
  assert.deepEqual(COLD_TURN_USD, { minUsd: 1.4, maxUsd: 3.5 });
  assert.deepEqual(coldTurnEstimate([]), { minUsd: 1.4, maxUsd: 3.5, samples: 0, source: "medido" });
  assert.deepEqual(coldTurnEstimate(null), { minUsd: 1.4, maxUsd: 3.5, samples: 0, source: "medido" });
});

test("coldTurnEstimate: con turnos fríos reales usa su rango (percentil 20 a 80 de los últimos 20)", () => {
  const t0 = Date.parse("2026-11-20T12:00:00Z");
  const at = (min) => new Date(t0 + min * 60000).toISOString();
  const cold = (base, cost) => [
    { role: "user", ts: at(base) },
    { role: "assistant", ts: at(base + 1), cost, usage: { input: 10, cacheCreate: 90000, cacheRead: 5000, output: 400 } },
  ];
  const conv = { messages: [
    { role: "user", ts: at(0) }, { role: "assistant", ts: at(1), cost: 0.9 }, // primer turno: sesión nueva, no es --resume
    { role: "user", ts: at(5) }, { role: "assistant", ts: at(6), cost: 0.1, usage: { input: 5, cacheCreate: 1000, cacheRead: 80000, output: 100 } }, // caliente
    ...cold(100, 1.0), ...cold(200, 2.0), ...cold(300, 3.0), ...cold(400, 4.0), ...cold(500, 5.0),
    { role: "agent", ts: at(700) }, { role: "assistant", ts: at(701), wake: true, cost: 9.0, usage: { input: 1, cacheCreate: 1000, cacheRead: 90000, output: 50 } }, // vivo: lee cache, no es frío
  ] };
  const e = coldTurnEstimate([conv]);
  assert.equal(e.samples, 5);
  assert.equal(e.source, "datos");
  assert.deepEqual([e.minUsd, e.maxUsd], [1.8, 4.2]);
  const few = { messages: [{ role: "user", ts: at(0) }, { role: "assistant", ts: at(1), cost: 0.5 }, ...cold(100, 2.5), ...cold(200, 2.7)] };
  assert.equal(coldTurnEstimate([few]).source, "medido", "con menos de 3 turnos fríos no alcanza");
  assert.equal(coldTurnEstimate([few]).samples, 2);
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

// ---------- 1.2: reanudación liviana ----------
const RNOW = new Date("2026-11-20T15:00:00Z");
const rago = (min) => new Date(RNOW.getTime() - min * 60000).toISOString();

test("resumeMode: nueva, caliente, liviana (fría) y completa (fría con Retomar completo)", () => {
  assert.equal(resumeMode({ now: RNOW, conv: { claudeStarted: false, messages: [] } }), "nueva");
  const warm = { claudeStarted: true, messages: [{ role: "user", ts: rago(10) }] };
  assert.equal(resumeMode({ now: RNOW, conv: warm }), "caliente");
  assert.equal(resumeMode({ now: RNOW, conv: warm, full: true }), "caliente", "caliente no cambia con full");
  const cold = { claudeStarted: true, messages: [{ role: "user", ts: rago(31) }, { role: "agent", ts: rago(1) }] };
  assert.equal(resumeMode({ now: RNOW, conv: cold }), "liviana", "lo que mandan las sesiones no la calienta");
  assert.equal(resumeMode({ now: RNOW, conv: cold, full: true }), "completa");
  const rotated = { claudeStarted: false, lightResume: { from: "s-old" }, messages: cold.messages };
  assert.equal(resumeMode({ now: RNOW, conv: rotated }), "liviana", "rotada y sin completar sigue liviana");
  assert.equal(resumeMode({ now: RNOW, conv: rotated, full: true }), "completa");
});

test("applyResumeMode: liviana rota la sesión y completa vuelve a la original", () => {
  const conv = { claudeStarted: true, claudeSessionId: "s-old", claudeCostTotal: 4.2 };
  assert.equal(applyResumeMode(conv, "liviana", { now: RNOW, newSessionId: "s-new" }), true);
  assert.deepEqual(conv, { claudeStarted: false, claudeSessionId: "s-new", claudeCostTotal: 0, lightResume: { from: "s-old", costTotal: 4.2, at: RNOW.toISOString() } });
  conv.claudeStarted = true; // un despertar del vivo ya usó la sesión nueva
  applyResumeMode(conv, "liviana", { now: RNOW, newSessionId: "s-3" });
  assert.equal(conv.lightResume.from, "s-old", "la que tiene todo el contexto es la original");
  assert.equal(conv.claudeSessionId, "s-3");
  assert.equal(applyResumeMode(conv, "completa", { now: RNOW }), true);
  assert.deepEqual(conv, { claudeStarted: true, claudeSessionId: "s-old", claudeCostTotal: 4.2 });
  assert.equal(applyResumeMode(conv, "caliente", { now: RNOW, newSessionId: "x" }), false);
  assert.equal(applyResumeMode({ claudeStarted: false, claudeSessionId: "a" }, "nueva", { now: RNOW, newSessionId: "x" }), false);
});

test("coldTurnEstimate: con 3 o más turnos de reanudación liviana, el estimado sale de esos", () => {
  const ts = (h) => new Date(Date.UTC(2026, 10, 20, h)).toISOString();
  const msgs = [];
  for (let i = 0; i < 4; i++) msgs.push({ role: "user", ts: ts(i * 2) }, { role: "assistant", ts: ts(i * 2), cost: 2 + i, usage: { cacheCreate: 100, cacheRead: 0 } });
  const light = [0.1, 0.2, 0.3].map((cost, i) => ({ role: "assistant", resumeMode: "liviana", cost, ts: ts(10 + i) }));
  const e = coldTurnEstimate([{ messages: [...msgs, ...light] }]);
  assert.equal(e.source, "datos");
  assert.equal(e.samples, 3);
  assert.ok(e.maxUsd < 1, "no mezcla los fríos completos de antes");
  assert.ok(coldTurnEstimate([{ messages: [...msgs, ...light.slice(0, 2)] }]).maxUsd > 1, "con menos de 3 livianas sigue con los fríos de siempre");
});
