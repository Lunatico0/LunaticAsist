import "./helpers/profile.mjs";
import { test } from "node:test";
import assert from "node:assert/strict";
import { replyInstruction } from "../lib/agentinbox.mjs";
import { buildLiveArgs, wakeAllowed, countWake, lastPeerMessage, assistantName, userLine } from "../lib/livechat.mjs";
import { buildChatArgs } from "../lib/claude.mjs";

const CONV = "272ba47d-1111-4111-8111-111111111111";

test("replyInstruction con proceso vivo: primero SendMessage a su nombre, el inbox como respaldo", () => {
  const t = replyInstruction("abc", assistantName("abc12345"));
  assert.match(t, /primero SendMessage a asistente-abc1, si falla el HTTP/i);
  assert.match(t, /skill asistente-reply/);
  assert.match(t, /http:\/\/127\.0\.0\.1:4521\/api\/agent-reply/);
  assert.match(t, /^inReplyTo: abc$/m);
  assert.match(t, /"inReplyTo": ?"abc"/);
  assert.doesNotMatch(t, /NO me contestes por SendMessage/);
  assert.doesNotMatch(t, /[\u2013\u2014]/);
  assert.match(replyInstruction("abc"), /NO me contestes por SendMessage/, "sin proceso vivo sigue igual");
});

test("buildLiveArgs: stream-json de entrada y salida, nombre de la conversación, retoma la sesión si ya existe", () => {
  const a = buildLiveArgs({ convId: CONV, sessionId: "s1", resume: true, systemPrompt: "ROL", model: "opus" });
  const at = (f) => a[a.indexOf(f) + 1];
  assert.equal(at("--input-format"), "stream-json");
  assert.equal(at("--output-format"), "stream-json");
  assert.equal(at("--name"), "asistente-272b");
  assert.equal(at("--resume"), "s1");
  assert.equal(at("--model"), "opus");
  assert.ok(a.includes("--include-partial-messages"));
  assert.equal(at("--permission-mode"), "bypassPermissions");
  assert.equal(at("--permission-prompts"), "none");
  assert.equal(a.includes("--tools"), false, "todos los builtins");
  assert.equal(a.includes("--allowedTools"), false, "todos los servidores MCP");
  const b = buildLiveArgs({ sessionId: "s2", resume: false, systemPrompt: "ROL" });
  assert.equal(b[b.indexOf("--session-id") + 1], "s2");
  assert.ok(!b.includes("--resume"));
});

test("assistantName: asistente más los 4 primeros del id de la conversación", () => {
  assert.equal(assistantName(CONV), "asistente-272b");
  assert.equal(assistantName("abcdefgh"), "asistente-abcd");
  assert.equal(assistantName(null), "asistente", "sin conversación, el nombre base");
});

test("buildChatArgs y buildLiveArgs llevan el mismo --name para la misma conversación (vivo y --resume se llaman igual)", () => {
  const chat = buildChatArgs({ convId: CONV, sessionId: "s1", resume: true, systemPrompt: "ROL" });
  const live = buildLiveArgs({ convId: CONV, sessionId: "s1", resume: true, systemPrompt: "ROL" });
  assert.equal(chat[chat.indexOf("--name") + 1], "asistente-272b");
  assert.equal(live[live.indexOf("--name") + 1], "asistente-272b");
});

test("LiveChat.stats: el nombre es el de su conversación", async () => {
  const { LiveChat } = await import("../lib/livechat.mjs");
  const lc = new LiveChat({ cwd: process.cwd() });
  lc.convId = CONV;
  assert.equal(lc.stats.name, "asistente-272b");
});

test("userLine: un turno de Ana por stdin, una línea JSON", () => {
  const l = userLine("Hola, ¿qué tengo hoy?");
  assert.ok(l.endsWith("\n"));
  assert.deepEqual(JSON.parse(l), { type: "user", message: { role: "user", content: "Hola, ¿qué tengo hoy?" } });
});

test("wakeAllowed / countWake: tope de despertares automáticos por día (default 15), se reinicia al otro día", () => {
  const today = "2026-11-18";
  assert.equal(wakeAllowed(null, today, 15), true);
  let c = null;
  for (let i = 0; i < 15; i++) c = countWake(c, today);
  assert.deepEqual(c, { date: today, count: 15 });
  assert.equal(wakeAllowed(c, today, 15), false, "pasado el tope cae al buzón");
  assert.equal(wakeAllowed(c, "2026-11-19", 15), true, "día nuevo");
  assert.deepEqual(countWake(c, "2026-11-19"), { date: "2026-11-19", count: 1 });
  assert.equal(wakeAllowed({ date: today, count: 3 }, today, 0), false, "0 los apaga");
});

test("lastPeerMessage: el último mensaje entre sesiones que llegó al transcript (quién y qué)", () => {
  const lines = [
    { type: "user", message: { role: "user", content: "hola" } },
    { type: "user", isMeta: true, origin: { kind: "peer", msg_id: "m1", name: "kiosko-minipos-d8", body: "Arranqué con propinas" }, message: { role: "user", content: "x" } },
    { type: "assistant", message: { content: [{ type: "text", text: "ok" }] } },
    { type: "attachment", attachment: { type: "queued_command", origin: { kind: "peer", msg_id: "m2", name: "estudio-app-peluqueria-0e", body: "Listo el build" } } },
  ].map((o) => JSON.stringify(o)).join("\n");
  assert.deepEqual(lastPeerMessage(lines), { from: "estudio-app-peluqueria-0e", text: "Listo el build", msgId: "m2" });
  assert.equal(lastPeerMessage(""), null);
});

test("LiveChat.onEvent: eventos de sistema sin turno no lo dejan ocupado; un despertar real sí, hasta su result", async () => {
  const { LiveChat } = await import("../lib/livechat.mjs");
  const wakes = [];
  const lc = new LiveChat({ cwd: process.cwd(), onWake: (w) => wakes.push(w) });
  lc.sessionId = "no-existe";
  lc.onEvent({ type: "system", subtype: "init", session_id: "x" });
  lc.onEvent({ type: "command_lifecycle", state: "started" });
  assert.equal(lc.busy, false, "el init del proceso inactivo no es un despertar");
  lc.onEvent({ type: "assistant", message: { content: [{ type: "text", text: "Kioskoone dice que arrancó." }] } });
  assert.equal(lc.busy, true);
  lc.onEvent({ type: "result", is_error: false, result: "Kioskoone dice que arrancó.", total_cost_usd: 0.05 });
  assert.equal(lc.busy, false);
  await new Promise((r) => setTimeout(r, 50));
  assert.equal(wakes.length, 1);
  assert.equal(wakes[0].text, "Kioskoone dice que arrancó.");
  assert.equal(wakes[0].cost, 0.05);
});

test("liveDecision: un vivo que ya corre no se mueve de conversación; sin vivo arranca en la pedida", async () => {
  const { liveDecision } = await import("../lib/livechat.mjs");
  const X = { id: "x" };
  assert.equal(liveDecision({ ok: true, conv: X, alive: true, liveConvId: "y", busy: false }), "keep", "vivo en Y, pedido para X: queda en Y");
  assert.equal(liveDecision({ ok: true, conv: X, alive: true, liveConvId: "y", busy: true }), "keep");
  assert.equal(liveDecision({ ok: true, conv: X, alive: true, liveConvId: "x", busy: false }), "keep", "ya está en X");
  assert.equal(liveDecision({ ok: true, conv: X, alive: false, liveConvId: null, busy: false }), "start", "sin vivo arranca en X");
  assert.equal(liveDecision({ ok: true, conv: X, alive: false, liveConvId: "y", busy: true }), "keep", "no se corta un turno en curso");
  assert.equal(liveDecision({ ok: false, conv: null, alive: true, liveConvId: "y", busy: false }), "stop", "no corresponde ahora: se cierra");
  assert.equal(liveDecision({ ok: true, conv: null, alive: true, liveConvId: "y", busy: false }), "stop", "sin conversación: se cierra");
  assert.equal(liveDecision({ ok: false, conv: null, alive: false, liveConvId: null, busy: false }), "keep", "nada que cerrar");
});

// Hijo falso: nunca se lanza un claude real desde un test.
async function fakeSpawn() {
  const { EventEmitter } = await import("node:events");
  const { PassThrough } = await import("node:stream");
  const spawned = [];
  const fn = () => {
    const c = new EventEmitter();
    Object.assign(c, { pid: undefined, exitCode: null, killed: false, stdout: new PassThrough(), stderr: new PassThrough(), stdin: new PassThrough() });
    spawned.push(c);
    return c;
  };
  return { fn, spawned };
}

test("LiveChat.start con resume arranca el acumulado en costBase: el primer turno cobra solo su delta", async () => {
  const { LiveChat } = await import("../lib/livechat.mjs");
  const env = { ...process.env };
  process.env.ASISTENTE_NO_DESKTOP = "1";
  process.env.ASISTENTE_FAKE_CLAUDE = process.execPath;
  try {
    const sp = await fakeSpawn();
    const lc = new LiveChat({ cwd: process.cwd(), spawnFn: sp.fn });
    assert.equal(lc.start({ convId: CONV, sessionId: "s1", resume: true, systemPrompt: "ROL", costBase: 11.61 }), true);
    assert.equal(sp.spawned.length, 1);
    const run = lc.run({ prompt: "hola" });
    lc.onEvent({ type: "result", is_error: false, result: "ok", total_cost_usd: 16.28 });
    const res = await run.promise;
    assert.ok(Math.abs(res.result.cost - 4.67) < 1e-9, `delta ${res.result.cost}, esperado 4.67`);
    lc.child = null;
    // Sesión nueva: la base no aplica, arranca de cero.
    const lc2 = new LiveChat({ cwd: process.cwd(), spawnFn: sp.fn });
    lc2.start({ convId: CONV, sessionId: "s2", resume: false, systemPrompt: "ROL", costBase: 11.61 });
    assert.equal(lc2.costTotal, 0);
    lc2.child = null;
  } finally {
    for (const k of ["ASISTENTE_NO_DESKTOP", "ASISTENTE_FAKE_CLAUDE"]) { if (k in env) process.env[k] = env[k]; else delete process.env[k]; }
  }
});

test("LiveChat.start: misma conversación con otra sesión (reanudación liviana) reinicia en la nueva; la misma no", async () => {
  const { LiveChat } = await import("../lib/livechat.mjs");
  const env = { ...process.env };
  process.env.ASISTENTE_NO_DESKTOP = "1";
  process.env.ASISTENTE_FAKE_CLAUDE = process.execPath;
  try {
    const sp = await fakeSpawn();
    const argsSeen = [];
    const lc = new LiveChat({ cwd: process.cwd(), spawnFn: (bin, args, opts) => { argsSeen.push(args); return sp.fn(bin, args, opts); } });
    lc.start({ convId: CONV, sessionId: "s1", resume: true, systemPrompt: "ROL" });
    lc.start({ convId: CONV, sessionId: "s1", resume: true, systemPrompt: "ROL" });
    assert.equal(sp.spawned.length, 1, "misma sesión: se queda");
    assert.equal(lc.primed, false, "sin contexto en el arranque");
    lc.start({ convId: CONV, sessionId: "s2", resume: false, systemPrompt: "ROL\n\n[Retomo...]", primed: true });
    sp.spawned[0].exitCode = 0; // el viejo ya cerró
    assert.equal(sp.spawned.length, 2, "otra sesión: arranca de nuevo");
    assert.equal(lc.sessionId, "s2");
    assert.equal(lc.primed, true, "arrancó con el contexto liviano: el turno del usuario no lo repite");
    assert.equal(lc.spec.primed, true, "y un reinicio solo lo conserva");
    const a = argsSeen[1];
    assert.equal(a[a.indexOf("--session-id") + 1], "s2");
    assert.ok(!a.includes("--resume"));
    lc.child = null;
  } finally {
    for (const k of ["ASISTENTE_NO_DESKTOP", "ASISTENTE_FAKE_CLAUDE"]) { if (k in env) process.env[k] = env[k]; else delete process.env[k]; }
  }
});

test("LiveChat.restartLater: sin ningún turno completo en esa sesión reinicia con --session-id; con uno, con --resume", async () => {
  const { LiveChat } = await import("../lib/livechat.mjs");
  const { mock } = await import("node:test");
  const env = { ...process.env };
  process.env.ASISTENTE_NO_DESKTOP = "1";
  process.env.ASISTENTE_FAKE_CLAUDE = process.execPath;
  const sp = await fakeSpawn();
  const argsSeen = [];
  const lc = new LiveChat({ cwd: process.cwd(), spawnFn: (bin, args, opts) => { argsSeen.push(args); return sp.fn(bin, args, opts); } });
  const at = (a, f) => (a.includes(f) ? a[a.indexOf(f) + 1] : null);
  mock.timers.enable({ apis: ["setTimeout"] });
  try {
    // Sesión liviana recién rotada: arrancó con --session-id y muere antes de su primer turno.
    lc.start({ convId: CONV, sessionId: "s2", resume: false, systemPrompt: "ROL\n\n[Retomo...]", primed: true, model: "opus" });
    sp.spawned[0].exitCode = 1;
    lc.restartLater();
    mock.timers.tick(10 * 60000);
    assert.equal(argsSeen.length, 2, "reinició");
    let a = argsSeen[1];
    assert.equal(at(a, "--session-id"), "s2", "la sesión todavía no existe: --resume fallaría");
    assert.equal(at(a, "--resume"), null);
    assert.equal(at(a, "--append-system-prompt"), "ROL\n\n[Retomo...]", "mismo systemPrompt");
    assert.equal(at(a, "--model"), "opus");
    assert.equal(lc.primed, true, "y sigue cebada con el contexto liviano");

    // Completa un turno (un despertar): la sesión ya existe y el próximo reinicio la retoma.
    lc.onEvent({ type: "assistant", message: { content: [{ type: "text", text: "ok" }] } });
    lc.onEvent({ type: "result", is_error: false, result: "ok", total_cost_usd: 0.1 });
    sp.spawned[1].exitCode = 1;
    lc.restartLater();
    mock.timers.tick(10 * 60000);
    a = argsSeen[2];
    assert.equal(at(a, "--resume"), "s2");
    assert.equal(at(a, "--session-id"), null);

    // Arrancó retomando una sesión que ya existía: sigue con --resume aunque no haya turno nuevo.
    const lc2 = new LiveChat({ cwd: process.cwd(), spawnFn: (bin, args, opts) => { argsSeen.push(args); return sp.fn(bin, args, opts); } });
    lc2.start({ convId: CONV, sessionId: "s1", resume: true, systemPrompt: "ROL" });
    sp.spawned.at(-1).exitCode = 1;
    lc2.restartLater();
    mock.timers.tick(10 * 60000);
    assert.equal(at(argsSeen.at(-1), "--resume"), "s1");
    lc2.child = null;
  } finally {
    mock.timers.reset();
    lc.child = null;
    for (const k of ["ASISTENTE_NO_DESKTOP", "ASISTENTE_FAKE_CLAUDE"]) { if (k in env) process.env[k] = env[k]; else delete process.env[k]; }
  }
});

test("applyWakeCost: el costo de un despertar suma al total de la conversación", async () => {
  const { applyWakeCost } = await import("../lib/livechat.mjs");
  const c = { claudeCostTotal: 11.61 };
  applyWakeCost(c, 0.4);
  assert.ok(Math.abs(c.claudeCostTotal - 12.01) < 1e-9);
  const d = {};
  applyWakeCost(d, 0.05);
  assert.equal(d.claudeCostTotal, 0.05, "sin total previo arranca en el delta");
  const e = { claudeCostTotal: 3 };
  applyWakeCost(e, undefined);
  assert.equal(e.claudeCostTotal, 3, "sin costo no toca nada");
});

test("buildLiveArgs: --disallowedTools con commit, push y build", () => {
  const a = buildLiveArgs({ sessionId: "s1", resume: true, systemPrompt: "ROL" });
  const i = a.indexOf("--disallowedTools");
  assert.ok(i > 0, "lleva --disallowedTools");
  assert.deepEqual(a[i + 1].split(","), ["Bash(git commit:*)", "Bash(git push:*)", "Bash(flutter build:*)"]);
});

test("buildLiveArgs: contexto liviano, sin CLAUDE.md, rules ni hooks", () => {
  const a = buildLiveArgs({ sessionId: "s1", resume: true, systemPrompt: "ROL" });
  const s = JSON.parse(a[a.indexOf("--settings") + 1]);
  assert.equal(s.disableAllHooks, true);
  assert.ok(s.claudeMdExcludes.includes("**/CLAUDE.md"));
});
