import "./helpers/profile.mjs";
// A4, pestaña Cambios de Sesiones: commits de hoy, archivos tocados con +/- y corridas de CI de la rama
// de una sesión. Lo puro con un runner falso; git de verdad solo en un repo temporal; el server con un
// gh falso (ASISTENTE_FAKE_GH). Nada llama a GitHub ni a claude.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, readFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { execFile, spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { parseNumstat, parseLogToday, parseRuns, sessionChanges, createTtlCache, makeRunner } from "../lib/gitwatch.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const ok = (stdout) => ({ ok: true, code: 0, stdout, stderr: "" });
const fail = (stderr, code = 1, extra = {}) => ({ ok: false, code, stdout: "", stderr, ...extra });

function git(cwd, args, env = {}) {
  return new Promise((resolve, reject) => execFile("git", args, { cwd, env: { ...process.env, ...env }, windowsHide: true }, (e, out, err) => (e ? reject(new Error(err || e.message)) : resolve(out))));
}
async function repoWithHistory() {
  const dir = mkdtempSync(path.join(tmpdir(), "asis-chg-repo-"));
  await git(dir, ["init", "-q"]);
  await git(dir, ["config", "user.email", "t@example.com"]);
  await git(dir, ["config", "user.name", "Test"]);
  await git(dir, ["config", "core.autocrlf", "false"]);
  writeFileSync(path.join(dir, "a.txt"), "uno\ndos\ntres\n");
  await git(dir, ["add", "a.txt"]);
  const old = new Date(Date.now() - 3 * 86400000).toISOString();
  await git(dir, ["commit", "-q", "-m", "feat: ayer", "--date", old], { GIT_COMMITTER_DATE: old, GIT_AUTHOR_DATE: old });
  writeFileSync(path.join(dir, "a.txt"), "uno\ndos\ntres\ncuatro\ncinco\n");
  writeFileSync(path.join(dir, "b.txt"), "b1\nb2\n");
  await git(dir, ["add", "a.txt", "b.txt"]);
  await git(dir, ["commit", "-q", "-m", "fix: hoy uno"]);
  writeFileSync(path.join(dir, "a.txt"), "uno\ncinco\n");
  await git(dir, ["remote", "add", "origin", "https://github.com/acme/demo.git"]);
  return dir;
}

test("parseNumstat: archivos con +/-; los binarios cuentan 0 y siguen apareciendo; renombres a su nombre nuevo", () => {
  const out = "12\t3\tsrc/a.mjs\n-\t-\tlogo.png\n0\t5\tlib/old.mjs\n4\t1\tsrc/{viejo.mjs => nuevo.mjs}\n";
  assert.deepEqual(parseNumstat(out), [
    { path: "src/a.mjs", add: 12, del: 3 },
    { path: "logo.png", add: 0, del: 0 },
    { path: "lib/old.mjs", add: 0, del: 5 },
    { path: "src/nuevo.mjs", add: 4, del: 1 },
  ]);
  assert.deepEqual(parseNumstat(""), []);
});

test("parseLogToday: hash corto, hora ISO y asunto (el asunto puede traer tabs)", () => {
  assert.deepEqual(parseLogToday("a1b2c3d\t2026-11-27T11:52:10-03:00\tfix: cuotas\n9f8e7d6\t2026-11-27T10:00:00-03:00\tfeat:\talgo\n"), [
    { hash: "a1b2c3d", at: "2026-11-27T11:52:10-03:00", subject: "fix: cuotas" },
    { hash: "9f8e7d6", at: "2026-11-27T10:00:00-03:00", subject: "feat:\talgo" },
  ]);
  assert.deepEqual(parseLogToday("\n"), []);
});

test("parseRuns: de gh run list --json, con resultado normalizado", () => {
  const json = JSON.stringify([
    { databaseId: 9, displayTitle: "fix cuotas", workflowName: "CI", status: "completed", conclusion: "failure", createdAt: "2026-11-27T12:11:00Z", headBranch: "feat/x", url: "https://github.com/acme/demo/actions/runs/9" },
    { databaseId: 8, displayTitle: "otra", workflowName: "CI", status: "in_progress", conclusion: "", createdAt: "2026-11-27T11:00:00Z", headBranch: "feat/x", url: "" },
    { databaseId: 7, displayTitle: "ok", workflowName: "CI", status: "completed", conclusion: "success", createdAt: "2026-11-27T10:00:00Z", headBranch: "feat/x", url: "" },
  ]);
  const runs = parseRuns(json);
  assert.deepEqual(runs.map((r) => [r.id, r.result, r.title, r.workflow]), [[9, "failure", "fix cuotas", "CI"], [8, "running", "otra", "CI"], [7, "success", "ok", "CI"]]);
  assert.equal(runs[0].url, "https://github.com/acme/demo/actions/runs/9");
  assert.deepEqual(parseRuns("no es json"), []);
});

test("sessionChanges: sin repo y con git que falla devuelven un estado simple, sin tirar", async () => {
  const notRepo = async () => fail("fatal: not a git repository (or any of the parent directories): .git", 128);
  assert.deepEqual(await sessionChanges("C:/x", { run: notRepo }), { repo: false, error: null });
  const broken = async () => fail("", null, { missing: true });
  const r = await sessionChanges("C:/x", { run: broken });
  assert.equal(r.repo, false);
  assert.match(r.error, /git/);
});

test("sessionChanges: CI según gh: sin remote, sin gh, sin sesión, error y ok; solo execFile con args en lista", async () => {
  const calls = [];
  const mk = (remote, gh) => async (cmd, args) => {
    calls.push([cmd, ...args]);
    if (cmd === "git" && args[0] === "rev-parse") return ok("abc123\n");
    if (cmd === "git" && args[0] === "status") return ok("## feat/x\n");
    if (cmd === "git" && args[0] === "remote") return remote ? ok(`${remote}\n`) : fail("error: No such remote 'origin'", 2);
    if (cmd === "git") return ok("");
    return gh(args);
  };
  const noRemote = await sessionChanges("C:/x", { run: mk(null, () => ok("[]")) });
  assert.equal(noRemote.ci.status, "sin-remote");
  assert.deepEqual(noRemote.ci.runs, []);
  const sinGh = await sessionChanges("C:/x", { run: mk("https://github.com/a/b.git", () => fail("spawn gh ENOENT", null, { missing: true })) });
  assert.equal(sinGh.ci.status, "sin-gh");
  const sinAuth = await sessionChanges("C:/x", { run: mk("https://github.com/a/b.git", () => fail("To get started with GitHub CLI, please run:  gh auth login")) });
  assert.equal(sinAuth.ci.status, "sin-auth");
  const err = await sessionChanges("C:/x", { run: mk("https://github.com/a/b.git", () => fail("HTTP 500")) });
  assert.equal(err.ci.status, "error");
  calls.length = 0;
  const good = await sessionChanges("C:/x", { run: mk("git@github.com:a/b.git", () => ok(JSON.stringify([{ databaseId: 1, displayTitle: "t", workflowName: "CI", status: "completed", conclusion: "success", createdAt: "2026-11-27T10:00:00Z", headBranch: "feat/x", url: "" }]))) });
  assert.equal(good.branch, "feat/x");
  assert.equal(good.ci.status, "ok");
  assert.equal(good.ci.slug, "a/b");
  assert.equal(good.ci.runs.length, 1);
  const ghCall = calls.find((c) => c[0] === "gh");
  assert.deepEqual(ghCall.slice(0, 3), ["gh", "run", "list"]);
  assert.ok(ghCall.includes("--repo") && ghCall.includes("a/b") && ghCall.includes("--branch") && ghCall.includes("feat/x") && ghCall.includes("--json"));
});

test("sessionChanges: en un repo de verdad, commits de hoy y archivos del día contra el working tree", async () => {
  const dir = await repoWithHistory();
  const gh = async () => ok("[]");
  const real = makeRunner({ execFile });
  const run = (cmd, args, o) => (cmd === "gh" ? gh() : real(cmd, args, o));
  const r = await sessionChanges(dir, { run });
  assert.equal(r.repo, true);
  assert.equal(r.commits.length, 1);
  assert.equal(r.commits[0].subject, "fix: hoy uno");
  assert.match(r.commits[0].hash, /^[0-9a-f]{7,}$/);
  assert.ok(!Number.isNaN(Date.parse(r.commits[0].at)));
  const by = Object.fromEntries(r.files.map((f) => [f.path, f]));
  // a.txt: de "uno dos tres" (ayer) a "uno cinco" en el working tree: +1 -2. b.txt es nuevo: +2.
  assert.deepEqual([by["a.txt"].add, by["a.txt"].del], [1, 2]);
  assert.deepEqual([by["b.txt"].add, by["b.txt"].del], [2, 0]);
  assert.equal(r.ci.status, "ok");
});

test("createTtlCache: una sola carga por clave dentro del tiempo, y también entre llamadas a la vez", async () => {
  let t = 1000, loads = 0;
  const cache = createTtlCache(5000, () => t);
  const load = async () => { loads++; await sleep(10); return { n: loads }; };
  const [a, b] = await Promise.all([cache.get("k", load), cache.get("k", load)]);
  assert.equal(loads, 1);
  assert.equal(a, b);
  t += 4000;
  assert.equal((await cache.get("k", load)).n, 1);
  t += 2000;
  assert.equal((await cache.get("k", load)).n, 2);
  assert.equal((await cache.get("otra", load)).n, 3);
});

function fakeGh(dir) {
  const file = path.join(dir, "fake-gh.mjs");
  writeFileSync(file, `import { appendFileSync } from "node:fs";
const a = process.argv.slice(2);
if (process.env.FAKE_GH_LOG) appendFileSync(process.env.FAKE_GH_LOG, a.join(" ") + "\\n");
if (a[0] === "run") process.stdout.write(JSON.stringify([{ databaseId: 5, displayTitle: "fix: hoy uno", workflowName: "CI", status: "completed", conclusion: "failure", createdAt: new Date().toISOString(), headBranch: "main", url: "https://github.com/acme/demo/actions/runs/5" }]));
else process.stdout.write(a[0] === "api" ? "yo\\n" : "[]");
`);
  return file;
}

test("server: GET /api/sessions/:name/changes (commits, archivos y CI de la rama), con cache corta y estados vacíos", { timeout: 60000 }, async () => {
  const port = 4684;
  const repo = await repoWithHistory();
  const plain = mkdtempSync(path.join(tmpdir(), "asis-chg-plain-"));
  const data = mkdtempSync(path.join(tmpdir(), "asis-chg-data-"));
  const log = path.join(data, "gh.log");
  const entry = (name, cwd) => ({ name, project: "demo", cwd, openedBy: "usuario", lastInAt: null, lastOutAt: null, lastSummary: null });
  writeFileSync(path.join(data, "settings.json"), JSON.stringify({ active: true, workdays: [0, 1, 2, 3, 4, 5, 6], liveChat: false }));
  writeFileSync(path.join(data, "sessions.json"), JSON.stringify({ version: 1, sessions: {
    "demo-1": entry("demo-1", repo), "demo-plain": entry("demo-plain", plain), "demo-nocwd": entry("demo-nocwd", null),
  } }));
  const server = spawn(process.execPath, [path.join(ROOT, "server.mjs")], {
    env: { ...process.env, ASISTENTE_PORT: String(port), ASISTENTE_DATA: data, ASISTENTE_NO_DESKTOP: "1", ASISTENTE_FAKE_GH: fakeGh(data), FAKE_GH_LOG: log }, stdio: "ignore", windowsHide: true,
  });
  try {
    const base = `http://127.0.0.1:${port}`;
    for (let i = 0; i < 40; i++) { try { if ((await fetch(`${base}/api/health`)).ok) break; } catch { /* arranca */ } await sleep(150); }
    const res = await fetch(`${base}/api/sessions/demo-1/changes`);
    assert.equal(res.status, 200);
    const j = await res.json();
    assert.equal(j.repo, true);
    assert.equal(j.commits.length, 1);
    assert.equal(j.commits[0].subject, "fix: hoy uno");
    assert.deepEqual(j.files.map((f) => f.path).sort(), ["a.txt", "b.txt"]);
    assert.equal(j.ci.status, "ok");
    assert.equal(j.ci.runs[0].result, "failure");
    // Segunda lectura dentro de la cache: gh no se vuelve a llamar.
    await (await fetch(`${base}/api/sessions/demo-1/changes`)).json();
    const runCalls = (existsSync(log) ? readFileSync(log, "utf8") : "").split("\n").filter((l) => l.startsWith("run list"));
    assert.equal(runCalls.length, 1, runCalls.join(" | "));

    assert.deepEqual(await (await fetch(`${base}/api/sessions/demo-plain/changes`)).json(), { repo: false, error: null });
    assert.deepEqual(await (await fetch(`${base}/api/sessions/demo-nocwd/changes`)).json(), { repo: false, error: null, noFolder: true });
    assert.equal((await fetch(`${base}/api/sessions/no-existe/changes`)).status, 404);
  } finally {
    server.kill();
  }
});
