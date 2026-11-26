import "./helpers/profile.mjs";
// 3.3 y 3.4 en el server. Sesión trabada: el tick de los vigías (cero tokens) arma una sola tarjeta
// con el permiso pendiente, desde transcripts, repo y gh temporales; Traer su terminal no abre nada
// en el server de test y el recordatorio va por "Pedile a". Recetas: /receta se contesta local y
// crea data/recipes.json con las iniciales. No toca nada real ni manda nada a sesiones reales.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync, utimesSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { spawn, execFile } from "node:child_process";
import { fileURLToPath } from "node:url";
import { REMIND_TEXT } from "../lib/stuck.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const iso = (ms) => new Date(ms).toISOString();
const git = (cwd, args) => new Promise((res, rej) => execFile("git", ["-c", "user.name=Test", "-c", "user.email=test@example.com", ...args], { cwd, windowsHide: true }, (e, out) => (e ? rej(e) : res(out))));
const old = (p, min) => { const t = new Date(Date.now() - min * 60000); utimesSync(p, t, t); };

async function quietRepo() {
  const dir = mkdtempSync(path.join(tmpdir(), "asis-stuck-repo-"));
  await git(dir, ["init", "-q"]);
  writeFileSync(path.join(dir, "a.txt"), "uno\n");
  await git(dir, ["add", "a.txt"]);
  await git(dir, ["commit", "-q", "-m", "feat: primero"]);
  writeFileSync(path.join(dir, "b.txt"), "sin commitear\n");
  for (const p of [path.join(dir, "a.txt"), path.join(dir, "b.txt"), path.join(dir, ".git", "logs", "HEAD"), dir]) old(p, 90);
  return dir;
}

function quietTranscripts(name) {
  const root = mkdtempSync(path.join(tmpdir(), "asis-stuck-tr-"));
  const dir = path.join(root, "C--tmp-demo-api");
  mkdirSync(dir);
  const f = path.join(dir, "S-A.jsonl");
  const ts = iso(Date.now() - 55 * 60000);
  writeFileSync(f, [
    JSON.stringify({ type: "agent-name", agentName: name, sessionId: "S-A" }),
    JSON.stringify({ type: "assistant", timestamp: ts, sessionId: "S-A", message: { role: "assistant", content: [{ type: "tool_use", id: "tb1", name: "Bash", input: { command: "npm test" } }] } }),
  ].join("\n") + "\n");
  old(f, 50);
  return root;
}

function fakeGhScript(dir) {
  const file = path.join(dir, "fake-gh.mjs");
  writeFileSync(file, `const a = process.argv.slice(2); process.stdout.write(a[0] === "api" ? "yo\\n" : "[]");\n`);
  return file;
}

async function withServer({ port, sessions, transcripts = null, auto = false }, fn) {
  const data = mkdtempSync(path.join(tmpdir(), "asis-stuck-srv-"));
  writeFileSync(path.join(data, "settings.json"), JSON.stringify({ active: true, workdays: [0, 1, 2, 3, 4, 5, 6], liveChat: false }));
  writeFileSync(path.join(data, "sessions.json"), JSON.stringify({ version: 1, sessions }));
  const env = { ...process.env, ASISTENTE_PORT: String(port), ASISTENTE_DATA: data, ASISTENTE_NO_DESKTOP: "1", ASISTENTE_FAKE_CLAUDE: process.execPath };
  if (auto) Object.assign(env, { ASISTENTE_SCHEDULER: "1", ASISTENTE_FAKE_GH: fakeGhScript(data), ASISTENTE_WATCH_MS: "1500" });
  if (transcripts) env.ASISTENTE_TRANSCRIPTS = transcripts;
  const server = spawn(process.execPath, [path.join(ROOT, "server.mjs")], { env, stdio: "ignore", windowsHide: true });
  try {
    const base = `http://127.0.0.1:${port}`;
    for (let i = 0; i < 40; i++) { try { if ((await fetch(`${base}/api/health`)).ok) break; } catch { /* arranca */ } await sleep(150); }
    const read = (name) => (existsSync(path.join(data, name)) ? JSON.parse(readFileSync(path.join(data, name), "utf8")) : null);
    await fn({ base, read });
  } finally {
    server.kill();
  }
}

async function until(fn, ms = 15000) {
  const t = Date.now();
  for (;;) {
    const v = await fn();
    if (v) return v;
    if (Date.now() - t > ms) return v;
    await sleep(200);
  }
}
const sse = async (res) => (await res.text()).split("\n\n").filter((b) => b.startsWith("data: ")).map((b) => JSON.parse(b.slice(6)));
const entry = (name, cwd, o = {}) => ({ name, project: "demo-api", cwd, openedBy: "usuario", lastInAt: null, lastOutAt: iso(Date.now() - 60 * 60000), lastSummary: null, ...o });

test("server: sesión trabada con un permiso pendiente, una sola tarjeta; Traer su terminal no abre nada en test; el recordatorio va por Pedile a", { timeout: 60000 }, async () => {
  const repo = await quietRepo();
  const tr = quietTranscripts("demo-api-1");
  await withServer({ port: 4622, sessions: { "demo-api-1": entry("demo-api-1", repo) }, transcripts: tr, auto: true }, async ({ base, read }) => {
    const card = await until(() => { const q = read("queue.json"); return q && q.items.find((i) => i.kind === "stuck"); });
    assert.ok(card, "aparece la tarjeta de sesión trabada");
    assert.equal(card.from, "demo-api-1");
    assert.match(card.title, /espera que apruebes un permiso/);
    assert.match(card.text, /Bash/);
    await sleep(3500); // dos ticks más
    assert.equal(read("queue.json").items.filter((i) => i.kind === "stuck").length, 1, "no se repite");

    const f = await fetch(`${base}/api/queue/${card.id}/focus`, { method: "POST" });
    assert.equal(f.status, 200);
    assert.deepEqual(await f.json(), { ok: true, skipped: true, found: null });
    assert.equal(read("queue.json").items.find((i) => i.id === card.id).status, "open", "traer la terminal no cierra la tarjeta");

    const r = await fetch(`${base}/api/queue/${card.id}/remind`, { method: "POST" });
    assert.equal(r.status, 200);
    const evs = await sse(r);
    const start = evs.find((e) => e.type === "start");
    assert.ok(start, JSON.stringify(evs));
    assert.equal(start.userMessage.content, `Pedile a demo-api-1: ${REMIND_TEXT}`);
    const after = read("queue.json").items.find((i) => i.id === card.id);
    assert.equal(after.status, "resolved");
    assert.equal(after.resolution.label, "Recordatorio");
    const again = await fetch(`${base}/api/queue/${card.id}/remind`, { method: "POST" });
    assert.equal(again.status, 409, "ya cerrada");
  });
});

test("server: /receta contesta local y crea recipes.json con las iniciales; sin huecos no se manda", { timeout: 40000 }, async () => {
  await withServer({ port: 4623, sessions: { "demo-web-2": entry("demo-web-2", null, { project: "demo-web", lastInAt: iso(Date.now() - 5 * 60000) }) } }, async ({ base, read }) => {
    const conv = await (await fetch(`${base}/api/chat/new`, { method: "POST" })).json();
    const send = async (text) => sse(await fetch(`${base}/api/chat/${conv.id}/send`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ text, from: "app" }) }));
    const list = await send("/receta");
    assert.equal(list.find((e) => e.type === "start").provider, "local");
    const done = list.find((e) => e.type === "done");
    assert.equal(done.message.local, true);
    assert.match(done.message.content, /Revisá el PR/);
    assert.equal(read("recipes.json").recipes.length, 4, "creó el archivo con las iniciales");

    const ask = (await send("/receta revisar-pr demo-web-2")).find((e) => e.type === "done");
    assert.equal(ask.message.local, true);
    assert.match(ask.message.content, /pr=/);

    const api = await (await fetch(`${base}/api/recipes?session=demo-web-2`)).json();
    assert.deepEqual(api.recipes.map((x) => x.id), ["revisar-pr", "staging", "tests", "resumen"]);
    assert.deepEqual(api.recipes[0].holes, ["pr"]);
    assert.equal(api.defaults.pr, undefined);

    const miss = await fetch(`${base}/api/sessions/demo-web-2/recipe`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ id: "revisar-pr", values: {} }) });
    assert.equal(miss.status, 400);
    assert.deepEqual((await miss.json()).missing, ["pr"]);
    const unknown = await fetch(`${base}/api/sessions/demo-web-2/recipe`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ id: "nada" }) });
    assert.equal(unknown.status, 404);
  });
});
