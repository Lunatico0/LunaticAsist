import "./helpers/profile.mjs";
// 3.3 sesiones trabadas: detección pura (cada condición y el permiso pendiente), la tarjeta sin
// duplicados, el recordatorio por el canal inyectado, la actividad de la carpeta y traer la terminal.
import { test } from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import {
  STUCK_MINUTES, stuckCheck, stuckCandidate, stuckCard, needsStuckCard, REMIND_TEXT, remindStuck,
  folderActivityMs, focusScript, focusTerminal,
} from "../lib/stuck.mjs";
import { normalizeQueueItem, addQueueItem, EMPTY_QUEUE, discardQueueItem } from "../lib/queue.mjs";

const NOW = new Date("2026-11-26T15:00:00Z");
const ago = (min) => NOW.getTime() - min * 60000;
const isoAgo = (min) => new Date(ago(min)).toISOString();
const entry = (o = {}) => ({ name: "demo-api-1", project: "demo-api", cwd: "C:/tmp/demo", openedBy: "usuario", lastInAt: null, lastOutAt: isoAgo(60), lastSummary: null, ...o });
const quiet = { now: NOW, transcriptMs: ago(50), folderMs: ago(45) };

test("stuckCheck: trabada solo si se cumplen todas las condiciones", () => {
  assert.equal(STUCK_MINUTES, 40);
  const r = stuckCheck(entry(), quiet);
  assert.equal(r.stuck, true);
  assert.equal(r.askedAt, isoAgo(60));
  assert.equal(r.pendingPermission, false);
  assert.equal(r.tool, null);
});

test("stuckCheck: el pedido tiene que tener más de 40 minutos", () => {
  assert.equal(stuckCheck(entry({ lastOutAt: isoAgo(30) }), quiet).stuck, false);
  assert.equal(stuckCheck(entry({ lastOutAt: isoAgo(40) }), quiet).stuck, false, "40 justos no alcanza");
  assert.equal(stuckCheck(entry({ lastOutAt: null }), quiet).stuck, false, "sin pedido no hay trabada");
  assert.equal(stuckCheck(entry({ lastOutAt: isoAgo(25 * 60) }), quiet).stuck, false, "un pedido de hace más de 24 h ya es inactiva");
});

test("stuckCheck: si contestó después del pedido, no está trabada", () => {
  assert.equal(stuckCheck(entry({ lastInAt: isoAgo(10) }), quiet).stuck, false);
  assert.equal(stuckCheck(entry({ lastInAt: isoAgo(60) }), quiet).stuck, false, "misma hora cuenta como respuesta");
  assert.equal(stuckCheck(entry({ lastInAt: isoAgo(90) }), quiet).stuck, true, "una respuesta anterior al pedido no cuenta");
});

test("stuckCheck: el transcript tiene que estar quieto hace más de 40 minutos", () => {
  assert.equal(stuckCheck(entry(), { ...quiet, transcriptMs: ago(5) }).stuck, false);
  assert.equal(stuckCheck(entry(), { ...quiet, transcriptMs: null }).stuck, false, "sin transcript no se sabe: no la marca");
});

test("stuckCheck: la carpeta tiene que estar quieta hace más de 40 minutos", () => {
  assert.equal(stuckCheck(entry(), { ...quiet, folderMs: ago(3) }).stuck, false);
  assert.equal(stuckCheck(entry(), { ...quiet, folderMs: null }).stuck, false, "sin carpeta no se sabe: no la marca");
});

test("stuckCheck: un tool_use sin tool_result es un permiso pendiente (salvo un subagente)", () => {
  const r = stuckCheck(entry(), { ...quiet, pendingTool: { id: "t1", name: "Bash", ts: isoAgo(55) } });
  assert.equal(r.stuck, true);
  assert.equal(r.pendingPermission, true);
  assert.equal(r.tool, "Bash");
  const sub = stuckCheck(entry(), { ...quiet, pendingTool: { id: "t2", name: "Agent", ts: isoAgo(55) } });
  assert.equal(sub.pendingPermission, false, "un subagente corriendo no es un permiso");
});

test("stuckCandidate: solo las que esperan respuesta hace más de 40 minutos (sin leer nada)", () => {
  assert.equal(stuckCandidate(entry(), NOW), true);
  assert.equal(stuckCandidate(entry({ lastOutAt: isoAgo(10) }), NOW), false);
  assert.equal(stuckCandidate(entry({ lastInAt: isoAgo(5) }), NOW), false);
  assert.equal(stuckCandidate(entry({ lastOutAt: null }), NOW), false);
});

test("stuckCard: tarjeta kind stuck que dice si espera un permiso", () => {
  const plain = stuckCard(stuckCheck(entry(), quiet), entry(), NOW);
  assert.equal(plain.kind, "stuck");
  assert.equal(plain.from, "demo-api-1");
  assert.equal(plain.project, "demo-api");
  assert.match(plain.title, /demo-api-1 no da señales hace 60 min/);
  assert.match(plain.text, /no contestó/);
  const perm = stuckCard(stuckCheck(entry(), { ...quiet, pendingTool: { id: "t1", name: "Bash", ts: isoAgo(55) } }), entry(), NOW);
  assert.match(perm.title, /espera que apruebes un permiso/);
  assert.match(perm.text, /Bash/);
  assert.match(perm.text, /terminal/);
  assert.doesNotMatch(JSON.stringify([plain, perm]), /[\u2013\u2014]/);
  // Pasa la validación de la cola.
  const item = normalizeQueueItem(perm, { id: "q1", now: NOW });
  assert.equal(item.kind, "stuck");
});

test("needsStuckCard: una sola tarjeta por pedido, aunque la descartes; un pedido nuevo vuelve a avisar", () => {
  const card = stuckCard(stuckCheck(entry(), quiet), entry(), NOW);
  assert.equal(needsStuckCard(EMPTY_QUEUE, "demo-api-1", isoAgo(60)), true);
  const { queue } = addQueueItem(EMPTY_QUEUE, normalizeQueueItem(card, { id: "q1", now: NOW }), NOW);
  assert.equal(needsStuckCard(queue, "demo-api-1", isoAgo(60)), false, "ya hay una abierta");
  assert.equal(needsStuckCard(queue, "Demo-API-1 ", isoAgo(60)), false, "mismo nombre con otra forma");
  const ignored = discardQueueItem(queue, "q1", NOW);
  assert.equal(needsStuckCard(ignored, "demo-api-1", isoAgo(60)), false, "Ignorar no la hace volver");
  assert.equal(needsStuckCard(ignored, "demo-api-1", new Date(NOW.getTime() + 60000).toISOString()), true, "un pedido nuevo sí");
  assert.equal(needsStuckCard(queue, "otra-sesion", isoAgo(60)), true, "otra sesión no cuenta");
});

test("remindStuck: manda el recordatorio por el canal inyectado, a la sesión de la tarjeta", async () => {
  const calls = [];
  const out = await remindStuck({ from: "demo-api-1", kind: "stuck" }, { ask: async (name, text) => { calls.push([name, text]); return "ok"; } });
  assert.equal(out, "ok");
  assert.deepEqual(calls, [["demo-api-1", REMIND_TEXT]]);
  assert.match(REMIND_TEXT, /\S/);
  await assert.rejects(() => remindStuck({ from: "x", kind: "github" }, { ask: async () => {} }), /trabada/);
});

test("folderActivityMs: la más nueva entre la carpeta, el log de git y lo sin commitear", async () => {
  const dir = path.join("C:", "tmp", "demo");
  const times = {
    [dir]: ago(120),
    [path.join(dir, ".git", "logs", "HEAD")]: ago(90),
    [path.join(dir, "src", "a.js")]: ago(42),
    [path.join(dir, "borrado.js")]: null,
  };
  const stat = async (p) => { const t = times[p]; if (t == null) throw Object.assign(new Error("no"), { code: "ENOENT" }); return { mtimeMs: t }; };
  assert.equal(await folderActivityMs(dir, { repo: true, files: ["src/a.js", "borrado.js"] }, { stat }), ago(42));
  assert.equal(await folderActivityMs(dir, null, { stat }), ago(120), "sin snapshot: solo la carpeta");
  assert.equal(await folderActivityMs(path.join("C:", "no-existe"), null, { stat }), null);
});

test("focusScript: busca la ventana por el nombre (escapado) y cae en Windows Terminal", () => {
  const s = focusScript("demo'api*1");
  assert.match(s, /'demo''api\*1'/, "comillas simples duplicadas");
  assert.match(s, /WildcardPattern\]::Escape/);
  assert.match(s, /AppActivate/);
  assert.match(s, /WindowsTerminal/);
});

test("focusTerminal: en el server de test no abre nada; en Windows corre PowerShell codificado y lee el código de salida", async () => {
  assert.deepEqual(await focusTerminal("demo-api-1", { testServer: true }), { ok: true, skipped: true, found: null });
  assert.equal((await focusTerminal("demo-api-1", { testServer: false, platform: "linux" })).ok, false);
  const calls = [];
  const fake = (code) => (file, args, opts, cb) => { calls.push({ file, args, opts }); setImmediate(() => cb(code ? Object.assign(new Error("x"), { code }) : null, "", "")); };
  const ok = await focusTerminal("demo-api-1", { testServer: false, platform: "win32", execFile: fake(0) });
  assert.deepEqual(ok, { ok: true, found: "session" });
  const call = calls[0];
  assert.equal(call.file, "powershell.exe");
  const i = call.args.indexOf("-EncodedCommand");
  assert.ok(i > 0);
  assert.match(Buffer.from(call.args[i + 1], "base64").toString("utf16le"), /demo-api-1/);
  assert.equal(call.opts.windowsHide, true);
  assert.deepEqual(await focusTerminal("demo-api-1", { testServer: false, platform: "win32", execFile: fake(3) }), { ok: true, found: "terminal" });
  const none = await focusTerminal("demo-api-1", { testServer: false, platform: "win32", execFile: fake(4) });
  assert.equal(none.ok, false);
  assert.match(none.error, /No encontré/);
});

test("stuckCandidate: una sesión cerrada no se considera trabada", () => {
  assert.equal(stuckCandidate(entry({ closedAt: isoAgo(5) }), NOW), false);
  assert.equal(stuckCandidate(entry({ closedAt: null }), NOW), true);
});
