import "./helpers/profile.mjs";
// 3.2: git por proyecto. Lógica pura con un runner falso (nunca corre git contra repos reales);
// el único git de verdad corre en un repo temporal creado por el test.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { execFile } from "node:child_process";
import {
  parseStatus, parseLog, parseDiffStat, parseRemote, gitSnapshot, activeDirs, createGitWatch, makeRunner, viewableChanges,
} from "../lib/gitwatch.mjs";

const ok = (stdout) => ({ ok: true, code: 0, stdout, stderr: "" });
const fail = (stderr, code = 128) => ({ ok: false, code, stdout: "", stderr });

test("parseStatus: rama, upstream, adelante y atrás, y archivos sin commitear", () => {
  const s = parseStatus("## main...origin/main [ahead 2, behind 1]\n M lib/a.mjs\n?? nuevo.txt\nR  viejo.js -> nuevo.js\n");
  assert.equal(s.branch, "main");
  assert.equal(s.upstream, "origin/main");
  assert.equal(s.ahead, 2);
  assert.equal(s.behind, 1);
  assert.equal(s.detached, false);
  assert.deepEqual(s.files, ["lib/a.mjs", "nuevo.txt", "nuevo.js"]);
});

test("parseStatus: rama sin upstream, repo sin commits y HEAD suelto", () => {
  assert.deepEqual([parseStatus("## feat/x\n").branch, parseStatus("## feat/x\n").upstream], ["feat/x", null]);
  assert.equal(parseStatus("## No commits yet on main\n").branch, "main");
  assert.equal(parseStatus("## Initial commit on master\n").branch, "master");
  const d = parseStatus("## HEAD (no branch)\n");
  assert.equal(d.branch, null);
  assert.equal(d.detached, true);
  const g = parseStatus("## main...origin/main [gone]\n");
  assert.deepEqual([g.ahead, g.behind], [0, 0]);
  assert.deepEqual(parseStatus("").files, []);
});

test("parseLog: hash y asunto de cada commit de hoy", () => {
  assert.deepEqual(parseLog("a1b2c3d feat: algo nuevo\n9f8e7d6 fix: otra cosa\n\n"), [
    { hash: "a1b2c3d", subject: "feat: algo nuevo" },
    { hash: "9f8e7d6", subject: "fix: otra cosa" },
  ]);
  assert.deepEqual(parseLog(""), []);
});

test("parseDiffStat: archivos y totales, con y sin borrados", () => {
  const d = parseDiffStat(" lib/a.mjs | 4 ++--\n img.png   | Bin 0 -> 12 bytes\n 2 files changed, 2 insertions(+), 2 deletions(-)\n");
  assert.deepEqual(d.files, ["lib/a.mjs", "img.png"]);
  assert.deepEqual([d.insertions, d.deletions], [2, 2]);
  const only = parseDiffStat(" a.txt | 1 +\n 1 file changed, 1 insertion(+)\n");
  assert.deepEqual([only.insertions, only.deletions], [1, 0]);
  assert.deepEqual(parseDiffStat(""), { files: [], insertions: 0, deletions: 0 });
});

test("parseRemote: https, ssh y scp de GitHub; otro host no", () => {
  assert.equal(parseRemote("https://github.com/demo-org/demo-api.git\n"), "demo-org/demo-api");
  assert.equal(parseRemote("https://github.com/demo-org/demo-api"), "demo-org/demo-api");
  assert.equal(parseRemote("git@github.com:demo-org/demo-api.git"), "demo-org/demo-api");
  assert.equal(parseRemote("ssh://git@github.com/demo-org/demo-api.git"), "demo-org/demo-api");
  assert.equal(parseRemote("https://gitlab.example.com/demo-org/demo-api.git"), null);
  assert.equal(parseRemote(""), null);
});

/** Runner falso: responde por el primer argumento de git y anota cada llamada. */
function fakeGit(answers) {
  const calls = [];
  const run = async (cmd, args, opts) => {
    calls.push({ cmd, args, opts });
    const a = answers[args[0]];
    return typeof a === "function" ? a(args) : a || fail("sin respuesta");
  };
  return { run, calls };
}

test("gitSnapshot: corre los cuatro comandos en la carpeta, con args en lista y timeout, y arma el resumen", async () => {
  const { run, calls } = fakeGit({
    status: ok("## feat/x...origin/feat/x [ahead 1]\n M a.mjs\n?? b.txt\n"),
    log: ok("a1b2c3d feat: uno\n9f8e7d6 fix: dos\n"),
    diff: ok(" a.mjs | 3 ++-\n 1 file changed, 2 insertions(+), 1 deletion(-)\n"),
    remote: ok("git@github.com:demo-org/demo-api.git\n"),
  });
  const now = new Date("2026-11-26T15:00:00Z");
  const s = await gitSnapshot("E:/repos/demo-api", { run, timeout: 1234, now });
  assert.deepEqual(calls.map((c) => [c.cmd, ...c.args]), [
    ["git", "status", "--porcelain", "--branch"],
    ["git", "log", "--since=midnight", "--oneline"],
    ["git", "diff", "--stat"],
    ["git", "remote", "get-url", "origin"],
  ]);
  for (const c of calls) assert.deepEqual([c.opts.cwd, c.opts.timeout], ["E:/repos/demo-api", 1234]);
  assert.equal(s.repo, true);
  assert.equal(s.branch, "feat/x");
  assert.equal(s.ahead, 1);
  assert.equal(s.commitsToday, 2);
  assert.deepEqual(s.commits.map((c) => c.subject), ["feat: uno", "fix: dos"]);
  assert.equal(s.uncommitted, 2);
  assert.deepEqual(s.files, ["a.mjs", "b.txt"]);
  assert.deepEqual([s.insertions, s.deletions], [2, 1]);
  assert.equal(s.repoSlug, "demo-org/demo-api");
  assert.equal(s.at, now.toISOString());
});

test("gitSnapshot: carpeta sin repo no rompe y corta en el primer comando", async () => {
  const { run, calls } = fakeGit({ status: fail("fatal: not a git repository (or any of the parent directories): .git") });
  const s = await gitSnapshot("C:/sin-repo", { run });
  assert.equal(s.repo, false);
  assert.equal(s.error, null);
  assert.equal(calls.length, 1);
});

test("gitSnapshot: git que no está o falla queda como error, sin tirar", async () => {
  const missing = await gitSnapshot("C:/x", { run: async () => ({ ok: false, code: null, missing: true, stdout: "", stderr: "" }) });
  assert.equal(missing.repo, false);
  assert.match(missing.error, /git/);
  const boom = await gitSnapshot("C:/x", { run: async () => { throw new Error("explotó"); } });
  assert.equal(boom.repo, false);
  assert.match(boom.error, /explotó/);
});

test("gitSnapshot: repo sin commits (log falla) y sin origin siguen andando", async () => {
  const { run } = fakeGit({
    status: ok("## No commits yet on main\n?? a.txt\n"),
    log: fail("fatal: your current branch 'main' does not have any commits yet"),
    diff: ok(""),
    remote: fail("error: No such remote 'origin'", 2),
  });
  const s = await gitSnapshot("C:/nuevo", { run });
  assert.equal(s.repo, true);
  assert.equal(s.branch, "main");
  assert.equal(s.commitsToday, 0);
  assert.equal(s.uncommitted, 1);
  assert.equal(s.repoSlug, null);
});

test("activeDirs: solo sesiones no inactivas con carpeta, una vez por carpeta", () => {
  const dirs = activeDirs([
    { name: "demo-api", state: "trabajando", cwd: "E:/repos/demo-api" },
    { name: "demo-api-2", state: "respondió", cwd: "E:/repos/demo-api" },
    { name: "vieja", state: "inactiva", cwd: "E:/repos/vieja" },
    { name: "sin-carpeta", state: "trabajando", cwd: null },
    { name: "web", state: "te necesita", cwd: "E:/repos/web" },
  ]);
  assert.deepEqual(dirs, ["E:/repos/demo-api", "E:/repos/web"]);
  assert.deepEqual(activeDirs([]), []);
  assert.deepEqual(activeDirs(null), []);
});

test("createGitWatch: sin sesiones activas no corre ningún comando", async () => {
  const { run, calls } = fakeGit({});
  const w = createGitWatch({ run });
  const out = await w.refresh([{ name: "vieja", state: "inactiva", cwd: "E:/repos/vieja" }]);
  assert.deepEqual(out, []);
  assert.equal(calls.length, 0);
});

test("createGitWatch: corridas en serie (nunca dos git a la vez) y guarda el último resumen por carpeta", async () => {
  let running = 0, maxRunning = 0;
  const run = async (cmd, args) => {
    running++; maxRunning = Math.max(maxRunning, running);
    await new Promise((r) => setTimeout(r, 5));
    running--;
    if (args[0] === "status") return ok("## main\n");
    return ok("");
  };
  const w = createGitWatch({ run });
  const ses = [{ name: "a", state: "trabajando", cwd: "E:/a" }, { name: "b", state: "trabajando", cwd: "E:/b" }];
  await Promise.all([w.refresh(ses), w.refresh(ses), w.refreshDir("E:/a")]);
  assert.equal(maxRunning, 1);
  assert.equal(w.get("E:/a").branch, "main");
  assert.equal(w.get("E:/b").repo, true);
  assert.equal(w.get("E:/c"), null);
  assert.equal(w.get(null), null);
});

test("makeRunner: execFile con el comando y los args en lista, timeout y sin shell", async () => {
  const seen = [];
  const fakeExec = (file, args, opts, cb) => { seen.push({ file, args, opts }); cb(null, "salida", ""); };
  const run = makeRunner({ execFile: fakeExec });
  const r = await run("git", ["status", "--porcelain"], { cwd: "E:/x", timeout: 999 });
  assert.deepEqual(r, { ok: true, code: 0, stdout: "salida", stderr: "" });
  assert.equal(seen[0].file, "git");
  assert.deepEqual(seen[0].args, ["status", "--porcelain"]);
  assert.equal(seen[0].opts.cwd, "E:/x");
  assert.equal(seen[0].opts.timeout, 999);
  assert.notEqual(seen[0].opts.shell, true);
});

test("makeRunner: programa que no está (ENOENT) es missing; un fake de gh corre con node", async () => {
  const enoent = makeRunner({ execFile: (f, a, o, cb) => { const e = new Error("spawn gh ENOENT"); e.code = "ENOENT"; cb(e, "", ""); } });
  const r = await enoent("gh", ["api", "user"]);
  assert.equal(r.ok, false);
  assert.equal(r.missing, true);
  const seen = [];
  const fake = makeRunner({ execFile: (f, a, o, cb) => { seen.push([f, a]); cb(null, "{}", ""); }, fakeGh: "C:/fake-gh.mjs" });
  await fake("gh", ["api", "user"]);
  assert.deepEqual(seen[0], [process.execPath, ["C:/fake-gh.mjs", "api", "user"]]);
});

// git de verdad, en un repo temporal (nunca en los repos del usuario).
const git = (cwd, args) => new Promise((res, rej) => execFile("git", ["-c", "user.name=Test", "-c", "user.email=test@example.com", ...args], { cwd, windowsHide: true }, (e, out) => (e ? rej(e) : res(out))));

test("gitSnapshot con git real en un repo temporal: rama, commit de hoy y cambios sin commitear", { timeout: 30000 }, async () => {
  const dir = mkdtempSync(path.join(tmpdir(), "asis-gitwatch-"));
  await git(dir, ["init", "-q"]);
  await git(dir, ["checkout", "-q", "-b", "demo"]);
  writeFileSync(path.join(dir, "a.txt"), "uno\n");
  await git(dir, ["add", "a.txt"]);
  await git(dir, ["commit", "-q", "-m", "feat: primero"]);
  await git(dir, ["remote", "add", "origin", "https://github.com/demo-org/demo-api.git"]);
  writeFileSync(path.join(dir, "a.txt"), "uno\ndos\n");
  writeFileSync(path.join(dir, "b.txt"), "nuevo\n");
  const s = await gitSnapshot(dir, { run: makeRunner({ execFile }) });
  assert.equal(s.repo, true);
  assert.equal(s.branch, "demo");
  assert.equal(s.commitsToday, 1);
  assert.equal(s.commits[0].subject, "feat: primero");
  assert.equal(s.uncommitted, 2);
  assert.deepEqual([s.insertions, s.deletions], [1, 0]);
  assert.equal(s.repoSlug, "demo-org/demo-api");

  const bare = mkdtempSync(path.join(tmpdir(), "asis-gitwatch-norepo-"));
  const n = await gitSnapshot(bare, { run: makeRunner({ execFile }) });
  assert.equal(n.repo, false);
});

test("viewableChanges: los visibles para Vista como rutas absolutas, y las carpetas nuevas aparte", () => {
  const v = viewableChanges(["web/landing.html", "lib/a.mjs", "\"mi web/logo.SVG\"", "docs/", "web/style.css", "informe.md"], "C:\\ws\\demo-web");
  assert.deepEqual(v.files, ["C:\\ws\\demo-web\\web\\landing.html", "C:\\ws\\demo-web\\mi web\\logo.SVG", "C:\\ws\\demo-web\\informe.md"]);
  assert.deepEqual(v.dirs, ["C:\\ws\\demo-web\\docs"]);
  assert.deepEqual(viewableChanges([], "C:\\ws\\x"), { files: [], dirs: [] });
});

test("gitSnapshot: suma viewFiles y viewDirs sin correr comandos de más", async () => {
  const calls = [];
  const run = async (cmd, args) => {
    calls.push(args[0]);
    if (args[0] === "status") return ok("## main\n M web/landing.html\n?? capturas/\n M lib/a.mjs\n");
    return ok("");
  };
  const s = await gitSnapshot("C:\\ws\\demo-web", { run });
  assert.deepEqual(s.viewFiles, ["C:\\ws\\demo-web\\web\\landing.html"]);
  assert.deepEqual(s.viewDirs, ["C:\\ws\\demo-web\\capturas"]);
  assert.equal(calls.length, 4);
});
