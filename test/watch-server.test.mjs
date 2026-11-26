import "./helpers/profile.mjs";
// 3.1 y 3.2 en el server: el tick corre git en la carpeta de cada sesión activa y gh (falso: un
// script de node vía ASISTENTE_FAKE_GH) cada tanto; los cambios relevantes son una tarjeta en Te
// necesitan, sin repetirse entre corridas. Sin sesiones activas no corre nada. Data, repo y gh
// temporales: no toca nada real ni GitHub.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, readFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { spawn, execFile } from "node:child_process";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const iso = (ms) => new Date(ms).toISOString();
const git = (cwd, args) => new Promise((res, rej) => execFile("git", ["-c", "user.name=Test", "-c", "user.email=test@example.com", ...args], { cwd, windowsHide: true }, (e, out) => (e ? rej(e) : res(out))));

async function tempRepo() {
  const dir = mkdtempSync(path.join(tmpdir(), "asis-watch-repo-"));
  await git(dir, ["init", "-q"]);
  await git(dir, ["checkout", "-q", "-b", "feat/sesion"]);
  writeFileSync(path.join(dir, "a.txt"), "uno\n");
  await git(dir, ["add", "a.txt"]);
  await git(dir, ["commit", "-q", "-m", "feat: primero"]);
  await git(dir, ["remote", "add", "origin", "https://github.com/demo-org/demo-api.git"]);
  writeFileSync(path.join(dir, "b.txt"), "sin commitear\n");
  return dir;
}

const green = [{ __typename: "CheckRun", name: "test", status: "COMPLETED", conclusion: "SUCCESS" }];
const GH_OUT = {
  "api user": "yo\n",
  "search prs": JSON.stringify([{ number: 214, title: "feat: login nuevo", url: "https://github.com/demo-org/demo-api/pull/214", repository: { name: "demo-api", nameWithOwner: "demo-org/demo-api" }, author: { login: "otra-persona" }, updatedAt: "2026-11-26T12:00:00Z" }]),
  "pr list": JSON.stringify([{ number: 12, title: "feat: sesión", url: "https://github.com/demo-org/demo-api/pull/12", headRefName: "feat/sesion", headRefOid: "aaa111", isDraft: false, author: { login: "yo" }, statusCheckRollup: green }]),
  "run list": JSON.stringify([{ databaseId: 903, workflowName: "CI", headBranch: "feat/sesion", status: "completed", conclusion: "failure", url: "https://github.com/demo-org/demo-api/actions/runs/903", createdAt: "2026-11-26T14:00:00Z" }]),
};

function fakeGhScript(dir) {
  const file = path.join(dir, "fake-gh.mjs");
  writeFileSync(file, `import { appendFileSync } from "node:fs";
const args = process.argv.slice(2);
appendFileSync(process.env.FAKE_GH_LOG, args.join(" ") + "\\n");
if (process.env.FAKE_GH_MODE === "sin-auth") { process.stderr.write("To get started with GitHub CLI, please run:  gh auth login\\n"); process.exit(4); }
const out = ${JSON.stringify(GH_OUT)}[args[0] + " " + args[1]];
process.stdout.write(out === undefined ? "[]" : out);
`);
  return file;
}

async function withServer({ port, sessions, ghMode = "ok", watchMs = null }, fn) {
  const data = mkdtempSync(path.join(tmpdir(), "asis-watch-srv-"));
  const now = Date.now();
  // Semanal en 96 %: modo ahorro con lo de fondo frenado (ningún sync arranca solo).
  writeFileSync(path.join(data, "settings.json"), JSON.stringify({ active: true, workdays: [0, 1, 2, 3, 4, 5, 6], liveChat: false, savingMode: "auto" }));
  writeFileSync(path.join(data, "state.json"), JSON.stringify({
    usage: { status: "allowed", at: iso(now - 60000), windows: {
      five_hour: { pct: 20, resetsAt: iso(now + 2 * 3600000), at: iso(now - 60000) },
      seven_day: { pct: 96, resetsAt: iso(now + 86400000), at: iso(now - 60000) },
    } },
  }));
  writeFileSync(path.join(data, "sessions.json"), JSON.stringify({ version: 1, sessions }));
  const ghLog = path.join(data, "gh-calls.log");
  const env = {
    ...process.env, ASISTENTE_PORT: String(port), ASISTENTE_DATA: data, ASISTENTE_NO_DESKTOP: "1",
    ASISTENTE_SCHEDULER: "1", ASISTENTE_FAKE_CLAUDE: process.execPath,
    ASISTENTE_FAKE_GH: fakeGhScript(data), FAKE_GH_LOG: ghLog, FAKE_GH_MODE: ghMode,
  };
  if (watchMs) env.ASISTENTE_WATCH_MS = String(watchMs);
  const server = spawn(process.execPath, [path.join(ROOT, "server.mjs")], { env, stdio: "ignore", windowsHide: true });
  try {
    const base = `http://127.0.0.1:${port}`;
    for (let i = 0; i < 40; i++) { try { if ((await fetch(`${base}/api/health`)).ok) break; } catch { /* arranca */ } await sleep(150); }
    const read = (name) => (existsSync(path.join(data, name)) ? JSON.parse(readFileSync(path.join(data, name), "utf8")) : null);
    const ghCalls = () => (existsSync(ghLog) ? readFileSync(ghLog, "utf8").split("\n").filter(Boolean) : []);
    const sessionsApi = async () => (await fetch(`${base}/api/sessions`)).json();
    await fn({ base, read, ghCalls, sessionsApi });
  } finally {
    server.kill();
  }
}

const entry = (name, cwd, o = {}) => ({ name, project: "demo-api", cwd, openedBy: "usuario", lastInAt: null, lastOutAt: iso(Date.now() - 10 * 60000), lastSummary: null, ...o });
async function until(fn, ms = 15000) {
  const t = Date.now();
  for (;;) {
    const v = await fn();
    if (v) return v;
    if (Date.now() - t > ms) return v;
    await sleep(200);
  }
}

test("server: con una sesión activa, git y gh corren en el tick; tres tarjetas de GitHub y ninguna repetida en la corrida siguiente", { timeout: 60000 }, async () => {
  const repo = await tempRepo();
  await withServer({ port: 4619, sessions: { "demo-api-1": entry("demo-api-1", repo) }, watchMs: 2000 }, async ({ read, ghCalls, sessionsApi }) => {
    const out = await until(async () => { const r = await sessionsApi(); return r.sessions && r.sessions[0] && r.sessions[0].git && r.gh && r.gh.status === "ok" ? r : null; });
    assert.ok(out, "la sesión tiene su barra de git y el estado de gh");
    const s = out.sessions[0];
    assert.equal(s.git.branch, "feat/sesion");
    assert.equal(s.git.commitsToday, 1);
    assert.equal(s.git.uncommitted, 1);
    assert.equal(s.git.repoSlug, "demo-org/demo-api");
    assert.deepEqual(s.gh.pr, { number: 12, url: "https://github.com/demo-org/demo-api/pull/12", checks: "green", draft: false });
    assert.equal(s.gh.ci.conclusion, "failure");

    const cards = await until(() => { const q = read("queue.json"); const g = q ? q.items.filter((i) => i.kind === "github") : []; return g.length >= 3 ? g : null; });
    assert.ok(cards, "tres tarjetas de GitHub");
    assert.deepEqual(cards.map((c) => c.title).sort(), [
      "El PR 214 te pide revisión",
      "El PR de demo-api tiene los checks en verde y espera tu OK",
      "Falló el CI en la rama de demo-api",
    ]);
    // Corre otra vez (ASISTENTE_WATCH_MS): lo ya avisado no vuelve.
    const runs = await until(() => (ghCalls().filter((l) => l === "api user --jq .login").length >= 2 ? true : null));
    assert.ok(runs, "hubo una segunda corrida de gh");
    await sleep(800);
    assert.equal(read("queue.json").items.filter((i) => i.kind === "github").length, 3);
    assert.equal(read("gh.json").seen.length, 3);
    assert.ok(ghCalls().every((l) => !/auth login/.test(l)), "nunca corre gh auth login");
  });
});

test("server: sin sesiones activas no corre git ni gh; cuando la sesión contesta, corre git en su carpeta", { timeout: 60000 }, async () => {
  const repo = await tempRepo();
  const old = iso(Date.now() - 3 * 86400000);
  await withServer({ port: 4620, sessions: { "demo-api-1": entry("demo-api-1", repo, { lastOutAt: old }) } }, async ({ base, ghCalls, sessionsApi }) => {
    await sleep(3500); // el primer tick corre a los 1.5 s
    const before = await sessionsApi();
    assert.equal(before.sessions[0].state, "inactiva");
    assert.equal(before.sessions[0].git, null);
    assert.deepEqual(ghCalls(), [], "gh no corrió");

    const r = await fetch(`${base}/api/agent-reply`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ from: "demo-api-1", project: "demo-api", text: "Terminé el fix" }) });
    assert.equal(r.status, 200);
    const after = await until(async () => { const x = await sessionsApi(); return x.sessions[0].git ? x : null; });
    assert.ok(after, "la respuesta dispara git en la carpeta de la sesión");
    assert.equal(after.sessions[0].git.branch, "feat/sesion");
    assert.deepEqual(ghCalls(), [], "la respuesta solo corre git");
  });
});

test("server: gh sin sesión no rompe; queda el estado para Sesiones y no hay tarjetas", { timeout: 60000 }, async () => {
  const repo = await tempRepo();
  await withServer({ port: 4621, sessions: { "demo-api-1": entry("demo-api-1", repo) }, ghMode: "sin-auth" }, async ({ read, ghCalls, sessionsApi }) => {
    const out = await until(async () => { const r = await sessionsApi(); return r.gh && r.gh.status === "sin-auth" ? r : null; });
    assert.ok(out, "estado sin-auth en /api/sessions");
    assert.ok(out.sessions[0].git, "git sigue andando");
    assert.deepEqual(ghCalls(), ["api user --jq .login"], "no sigue llamando a gh");
    const q = read("queue.json");
    assert.equal(q ? q.items.filter((i) => i.kind === "github").length : 0, 0);
  });
});
