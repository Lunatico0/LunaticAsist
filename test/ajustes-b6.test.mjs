import "./helpers/profile.mjs";
// B6, Ajustes: secciones GitHub y Atajos, interruptor "Tareas de Planner" y orden de las secciones.
// Lo puro de gh (usuario de "gh auth status" sin tokens) y de los repos vigilados vive en lib/gitwatch.mjs;
// GET /api/github/status y plannerTasks se prueban contra un server de test con gh falso; public/app.js no se
// puede importar en Node: se mira su texto.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, readFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { spawn, execFile } from "node:child_process";
import { fileURLToPath } from "node:url";
import * as GW from "../lib/gitwatch.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const JSON_HEADERS = { "Content-Type": "application/json" };
const appSrc = readFileSync(path.join(ROOT, "public", "app.js"), "utf8");
const TOKEN = "gho_SECRETTOKEN0123456789abcdefghij";

const OK_OUT = `github.com
  ✓ Logged in to github.com account usuario-demo (keyring)
  - Active account: true
  - Git operations protocol: https
  - Token: ${TOKEN}
  - Token scopes: 'repo', 'read:org'
`;
const OLD_OUT = "github.com\n  ✓ Logged in to github.com as old-user-1 (C:\\Users\\x\\.config\\gh\\hosts.yml)\n  ✓ Git operations for github.com configured to use https protocol.\n  ✓ Token: *******************\n";
const TWO_OUT = `github.com
  ✓ Logged in to github.com account trabajo (keyring)
  - Active account: false
  - Token: ${TOKEN}

  ✓ Logged in to github.com account usuario-demo (keyring)
  - Active account: true
  - Token: ${TOKEN}
`;
const NO_OUT = "You are not logged into any GitHub hosts. To log in, run: gh auth login\n";

test("parseGhUser: saca solo el usuario (formato nuevo, viejo y con dos cuentas) y nunca el token", () => {
  assert.equal(GW.parseGhUser(OK_OUT), "usuario-demo");
  assert.equal(GW.parseGhUser(OLD_OUT), "old-user-1");
  assert.equal(GW.parseGhUser(TWO_OUT), "usuario-demo", "con dos cuentas, la activa");
  assert.equal(GW.parseGhUser(NO_OUT), null);
  assert.equal(GW.parseGhUser(""), null);
  assert.equal(GW.parseGhUser(null), null);
});

test("ghAuthState: ok, sin sesión, sin gh y error; la salida cruda y el token nunca salen", () => {
  assert.deepEqual(GW.ghAuthState({ ok: true, code: 0, stdout: OK_OUT, stderr: "" }), { state: "ok", user: "usuario-demo" });
  assert.deepEqual(GW.ghAuthState({ ok: true, code: 0, stdout: "", stderr: OK_OUT }), { state: "ok", user: "usuario-demo" }, "gh viejo escribe en stderr");
  assert.deepEqual(GW.ghAuthState({ ok: false, code: 1, stdout: "", stderr: NO_OUT }), { state: "no-auth", user: null });
  assert.deepEqual(GW.ghAuthState({ ok: false, code: 1, stdout: "", stderr: `github.com\n  X Failed to log in to github.com account x (keyring)\n  - The token in keyring is invalid.\n  - To re-authenticate, run: gh auth login\n  - Token: ${TOKEN}\n` }), { state: "no-auth", user: null });
  assert.deepEqual(GW.ghAuthState({ ok: false, code: null, missing: true, stdout: "", stderr: "spawn gh ENOENT" }), { state: "missing", user: null });
  assert.deepEqual(GW.ghAuthState({ ok: false, code: null, timedOut: true, stdout: "", stderr: "timeout" }), { state: "error", user: null });
  assert.deepEqual(GW.ghAuthState({ ok: false, code: 2, stdout: "", stderr: `algo raro ${TOKEN}` }), { state: "error", user: null });
  for (const r of [{ ok: true, code: 0, stdout: OK_OUT, stderr: "" }, { ok: false, code: 2, stdout: "", stderr: `raro ${TOKEN}` }]) {
    assert.ok(!JSON.stringify(GW.ghAuthState(r)).includes(TOKEN));
  }
});

test("WATCH_EVERY_MIN es 5 y watchedRepos junta los repos de GitHub de las sesiones activas, sin repetir", () => {
  assert.equal(GW.WATCH_EVERY_MIN, 5);
  const snaps = {
    "c:/a": { repo: true, repoSlug: "acme/demo", branch: "main" },
    "c:/b": { repo: true, repoSlug: "acme/demo", branch: "feat" },
    "c:/c": { repo: true, repoSlug: null, branch: "main" },
    "c:/d": { repo: false },
  };
  const get = (cwd) => snaps[cwd] || null;
  const sessions = [{ cwd: "c:/a", project: "Demo" }, { cwd: "c:/b", project: "Demo" }, { cwd: "c:/c", project: "Otro" }, { cwd: "c:/d" }, { cwd: "c:/zzz" }];
  assert.deepEqual(GW.watchedRepos(sessions, get), [{ slug: "acme/demo", project: "Demo", branches: ["main", "feat"] }]);
  assert.deepEqual(GW.watchedRepos([], get), []);
});

test("plannerTasks: default true, solo acepta booleanos", async () => {
  process.env.ASISTENTE_DATA = mkdtempSync(path.join(tmpdir(), "asis-b6-"));
  const { saveSettings, getSettings } = await import("../lib/store.mjs");
  assert.equal((await getSettings()).plannerTasks, true);
  assert.equal((await saveSettings({ plannerTasks: false })).ok, true);
  assert.equal((await getSettings()).plannerTasks, false);
  assert.equal((await saveSettings({ plannerTasks: true })).ok, true);
  assert.equal((await getSettings()).plannerTasks, true);
  for (const bad of ["no", 0, null, "false"]) assert.equal((await saveSettings({ plannerTasks: bad })).ok, false, String(bad));
  assert.equal((await getSettings()).plannerTasks, true, "lo inválido no pisa");
});

// ---------- server ----------
function git(cwd, args) {
  return new Promise((resolve, reject) => execFile("git", args, { cwd, windowsHide: true }, (e, out, err) => (e ? reject(new Error(err || e.message)) : resolve(out))));
}
async function repoWithOrigin(url) {
  const dir = mkdtempSync(path.join(tmpdir(), "asis-b6-repo-"));
  await git(dir, ["init", "-q"]);
  await git(dir, ["remote", "add", "origin", url]);
  return dir;
}
function fakeGh(dir) {
  const file = path.join(dir, "fake-gh.mjs");
  writeFileSync(file, `const a = process.argv.slice(2);
if (a[0] === "auth") {
  if (process.env.FAKE_GH_MODE === "no-auth") { process.stderr.write(${JSON.stringify(NO_OUT)}); process.exit(1); }
  process.stdout.write(${JSON.stringify(OK_OUT)}); process.exit(0);
}
process.stdout.write("[]");
`);
  return file;
}
async function withServer({ port, mode, sessions = {}, settings = {}, files = {}, scheduler = false }, fn) {
  const data = mkdtempSync(path.join(tmpdir(), "asis-b6-data-"));
  writeFileSync(path.join(data, "settings.json"), JSON.stringify({ active: true, workdays: [0, 1, 2, 3, 4, 5, 6], liveChat: false, ...settings }));
  writeFileSync(path.join(data, "sessions.json"), JSON.stringify({ version: 1, sessions }));
  for (const [name, doc] of Object.entries(files)) writeFileSync(path.join(data, name), JSON.stringify(doc));
  const server = spawn(process.execPath, [path.join(ROOT, "server.mjs")], {
    env: { ...process.env, ASISTENTE_PORT: String(port), ASISTENTE_DATA: data, ASISTENTE_NO_DESKTOP: "1", ASISTENTE_FAKE_GH: fakeGh(data), FAKE_GH_MODE: mode || "ok", ...(scheduler ? { ASISTENTE_SCHEDULER: "1", ASISTENTE_FAKE_CLAUDE: process.execPath } : {}) },
    stdio: "ignore", windowsHide: true,
  });
  try {
    const base = `http://127.0.0.1:${port}`;
    for (let i = 0; i < 40; i++) { try { if ((await fetch(`${base}/api/health`)).ok) break; } catch { /* arranca */ } await sleep(150); }
    const read = (name) => (existsSync(path.join(data, name)) ? JSON.parse(readFileSync(path.join(data, name), "utf8")) : null);
    await fn({ base, read, data });
  } finally {
    server.kill();
  }
}
const entry = (name, cwd) => ({ name, project: "demo", cwd, openedBy: "usuario", lastInAt: null, lastOutAt: new Date(Date.now() - 60000).toISOString(), lastSummary: null });

test("server: GET /api/github/status con repos de sesiones activas, cada cuánto mira y gh conectado (sin token)", { timeout: 60000 }, async () => {
  const repo = await repoWithOrigin("https://github.com/acme/demo.git");
  const plain = mkdtempSync(path.join(tmpdir(), "asis-b6-plain-"));
  await withServer({ port: 4731, sessions: { "demo-1": entry("demo-1", repo), "demo-plain": entry("demo-plain", plain) } }, async ({ base }) => {
    const res = await fetch(`${base}/api/github/status`);
    assert.equal(res.status, 200);
    const text = await res.text();
    assert.ok(!text.includes(TOKEN), "el token no sale");
    assert.ok(!text.includes("Token"), "la salida cruda no sale");
    const j = JSON.parse(text);
    assert.deepEqual(j.repos.map((r) => r.slug), ["acme/demo"]);
    assert.equal(j.everyMin, 5);
    assert.deepEqual(j.gh, { state: "ok", user: "usuario-demo" });
  });
});

test("server: GET /api/github/status sin sesiones con repo y con gh sin sesión", { timeout: 60000 }, async () => {
  await withServer({ port: 4732, mode: "no-auth" }, async ({ base }) => {
    const j = await (await fetch(`${base}/api/github/status`)).json();
    assert.deepEqual(j.repos, []);
    assert.equal(j.everyMin, 5);
    assert.deepEqual(j.gh, { state: "no-auth", user: null });
  });
});

const task = { key: "task:TaskAAA111", title: "Armar la demo", plan: "Lanzamiento", due: null, link: "https://planner.cloud.microsoft/webui/plan/abc/view/board/task/TaskAAA111", mailId: "m4", date: new Date(Date.now() - 3600000).toISOString(), seenAt: new Date(Date.now() - 600000).toISOString(), queueId: null };

test("server: con plannerTasks apagado no se crean tarjetas de Planner (la tarea sigue sin marcar); al prenderlo aparecen", { timeout: 40000 }, async () => {
  await withServer({ port: 4733, scheduler: true, settings: { plannerTasks: false }, files: { "planner.json": { version: 1, items: [task] } } }, async ({ base, read }) => {
    await sleep(4000); // el primer tick corre a los 1,5 s
    const q = read("queue.json");
    assert.equal(q ? q.items.length : 0, 0, "sin tarjeta");
    assert.equal(read("planner.json").items[0].queueId, null, "la tarea queda sin marcar");
    const put = await fetch(`${base}/api/settings`, { method: "PUT", headers: JSON_HEADERS, body: JSON.stringify({ plannerTasks: true }) });
    assert.equal(put.status, 200);
    let q2 = null;
    for (let i = 0; i < 60; i++) { q2 = read("queue.json"); if (q2 && q2.items.length) break; await sleep(100); }
    assert.ok(q2 && q2.items.length === 1, "al prenderlo aparece la tarjeta");
    assert.equal(q2.items[0].kind, "planner");
  });
});

// ---------- UI (public/app.js) ----------
test("Ajustes: GitHub y Atajos van antes de Apariencia, y la sección Sincronización trae el interruptor de Planner", () => {
  const secs = /const AJ_SECS = \[([\s\S]*?)\r?\n\];/.exec(appSrc);
  assert.ok(secs, "AJ_SECS");
  const ids = [...secs[1].matchAll(/id: "([a-z]+)"/g)].map((m) => m[1]);
  assert.ok(ids.includes("github") && ids.includes("atajos"), ids.join(","));
  assert.ok(ids.indexOf("github") < ids.indexOf("atajos") && ids.indexOf("atajos") < ids.indexOf("apariencia"), ids.join(","));
  assert.ok(ids.indexOf("proveedores") < ids.indexOf("uso"), "Proveedores entre Chat y Uso");
  assert.match(appSrc, /ajSwitch\("plannerTasks", s\.plannerTasks !== false, "Tareas de Planner"/);
});

test("Ajustes > Atajos: Ctrl+K, Ctrl+Alt+L, captura rápida y la frase de que no se cambian", () => {
  const m = /\n {2}atajos\(\) \{([\s\S]*?)\r?\n {2}\},/.exec(appSrc);
  assert.ok(m, "AJ_BODY.atajos");
  for (const s of ["Ctrl + K", "Ctrl + Alt + L", "nota:", "plan:", "Por ahora no se pueden cambiar."]) assert.ok(m[1].includes(s), s);
});

test("Ajustes > GitHub: repos, cada cuánto mira y estado de gh, desde /api/github/status", () => {
  const m = /\n {2}github\(\) \{([\s\S]*?)\r?\n {2}\},/.exec(appSrc);
  assert.ok(m, "AJ_BODY.github");
  assert.match(appSrc, /api\("GET", "\/api\/github\/status"\)/);
  for (const s of ["Ninguna sesión activa tiene repo de GitHub.", "Cada ${", "Conectado como", "No conectado: corré gh auth login", "gh no está instalado"]) assert.ok(appSrc.includes(s), s);
});

test("Ajustes > Chat: sin el bloque del proveedor alternativo, con el botón a Proveedores de IA", () => {
  const m = /\n {2}chat\(s\) \{([\s\S]*?)\r?\n {2}\},/.exec(appSrc);
  assert.ok(m, "AJ_BODY.chat");
  assert.doesNotMatch(m[1], /baseUrl|apiKeyEnv|id="oai|autoFallback/i);
  assert.match(m[1], /data-aj-sec="proveedores"/);
});

test("Ajustes > Uso: el modo ahorro automático se explica con los números reales de lib/usage.mjs", async () => {
  const { SAVING_AHEAD_PTS, SAVING_WINDOW_PCT, SAVING_CUT_PCT } = await import("../lib/usage.mjs");
  const m = /Automático: se prende si vas más de (\d+) puntos adelantado en la semanal o la ventana de 5 h pasa el (\d+) %[^<]*?Con la semanal en (\d+) %/.exec(appSrc);
  assert.ok(m, "explicación del automático");
  assert.deepEqual(m.slice(1).map(Number), [SAVING_AHEAD_PTS, SAVING_WINDOW_PCT, SAVING_CUT_PCT]);
});
