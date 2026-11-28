import "./helpers/profile.mjs";
// Cierre automático por liveness en el server: POST /api/sessions/liveness-check (solo server de test)
// corre el tick una vez con una carpeta temporal de sesiones vivas. Nunca PowerShell: en el server de test
// los procStarts salen de process.kill(pid, 0).
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const JSON_HEADERS = { "Content-Type": "application/json" };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function boot(port, extraEnv) {
  const data = mkdtempSync(path.join(tmpdir(), "asis-live-srv-"));
  writeFileSync(path.join(data, "settings.json"), JSON.stringify({ active: true, workdays: [0, 1, 2, 3, 4, 5, 6], autoWakeDailyMax: 9 }));
  const server = spawn(process.execPath, [path.join(ROOT, "server.mjs")], {
    env: { ...process.env, ASISTENTE_PORT: String(port), ASISTENTE_DATA: data, ASISTENTE_NO_DESKTOP: "1", ...extraEnv }, stdio: "ignore", windowsHide: true,
  });
  const base = `http://127.0.0.1:${port}`;
  for (let i = 0; i < 40; i++) { try { if ((await fetch(`${base}/api/health`)).ok) break; } catch { /* arranca */ } await sleep(150); }
  const post = (p, body) => fetch(`${base}${p}`, { method: "POST", headers: JSON_HEADERS, body: JSON.stringify(body || {}) });
  const sessions = async () => Object.fromEntries((await (await fetch(`${base}/api/sessions`)).json()).sessions.map((s) => [s.name, s]));
  const queue = async () => (await (await fetch(`${base}/api/queue`)).json()).items;
  return { server, post, sessions, queue };
}

test("server: liveness cierra (auto) la sesión sin archivo vivo, descarta sus ítems y deja la viva", { timeout: 40000 }, async () => {
  const dir = mkdtempSync(path.join(tmpdir(), "asis-claude-sessions-"));
  // La viva apunta al pid de este proceso de test, que responde a kill(pid, 0).
  writeFileSync(path.join(dir, `${process.pid}.json`), JSON.stringify({ pid: process.pid, sessionId: "s-viva", cwd: "C:\\w", name: "kiosko-web", status: "idle" }));
  const acmeFile = path.join(dir, "88888.json");
  writeFileSync(acmeFile, JSON.stringify({ pid: process.pid, sessionId: "s-acme", cwd: "C:\\w", name: "acme-api", status: "idle" }));
  const { server, post, sessions, queue } = await boot(4661, { CLAUDE_SESSIONS_DIR: dir });
  try {
    const conv = await (await post("/api/chat/new")).json();
    await post(`/api/chat/${conv.id}/activate`);
    await post("/api/agent-reply", { from: "acme-api", project: "Acme", inReplyTo: conv.id, text: "¿Publico Acme?", kind: "question" });
    await post("/api/agent-reply", { from: "kiosko-web", project: "Kiosko", inReplyTo: conv.id, text: "¿Publico Kiosko?", kind: "question" });
    // "solo-reply" nunca tuvo archivo en la carpeta (solo habla por agent-reply): nunca se cierra sola.
    await post("/api/agent-reply", { from: "solo-reply", project: "Solo", inReplyTo: conv.id, text: "Aviso", kind: "info" });
    await sleep(30);
    assert.equal((await sessions())["acme-api"].state, "te necesita");

    // Primera pasada: las dos están vivas, quedan vistas. Nada se cierra.
    let r = await (await post("/api/sessions/liveness-check", { graceMs: 0 })).json();
    assert.deepEqual(r, { closed: [], reopened: [] });

    // acme-api se va. Dentro de la gracia de 3 min no cierra nada.
    rmSync(acmeFile);
    r = await (await post("/api/sessions/liveness-check")).json();
    assert.deepEqual(r, { closed: [], reopened: [] });

    r = await (await post("/api/sessions/liveness-check", { graceMs: 0 })).json();
    assert.deepEqual(r.closed, ["acme-api"]);
    const by = await sessions();
    assert.equal(by["acme-api"].state, "cerrada");
    assert.equal(by["acme-api"].closedBy, "auto");
    assert.equal(by["kiosko-web"].state, "te necesita", "la viva sigue abierta");
    assert.equal(by["kiosko-web"].closedBy, null);
    assert.notEqual(by["solo-reply"].state, "cerrada", "la que nunca apareció en la carpeta no se cierra");
    assert.deepEqual((await queue()).map((i) => i.from), ["kiosko-web"], "se descartaron los ítems de la cerrada");

    // Cerrada por el sistema: si vuelve a estar viva, se reabre.
    writeFileSync(path.join(dir, "99999.json"), JSON.stringify({ pid: process.pid, sessionId: "s-acme", cwd: "C:\\w", name: "acme-api", status: "idle" }));
    r = await (await post("/api/sessions/liveness-check", { graceMs: 0 })).json();
    assert.deepEqual(r.reopened, ["acme-api"]);
    assert.notEqual((await sessions())["acme-api"].state, "cerrada");

    // Cerrada a mano: no se reabre por liveness aunque esté viva.
    await post("/api/sessions/acme-api/close");
    assert.equal((await sessions())["acme-api"].closedBy, "usuario");
    r = await (await post("/api/sessions/liveness-check", { graceMs: 0 })).json();
    assert.deepEqual(r.reopened, []);
    assert.equal((await sessions())["acme-api"].state, "cerrada");
  } finally {
    server.kill();
  }
});

test("server: carpeta de sesiones inexistente, no cierra nada", { timeout: 40000 }, async () => {
  const { server, post, sessions } = await boot(4662, { CLAUDE_SESSIONS_DIR: path.join(tmpdir(), "asis-no-existe-xyz") });
  try {
    const conv = await (await post("/api/chat/new")).json();
    await post(`/api/chat/${conv.id}/activate`);
    await post("/api/agent-reply", { from: "acme-api", project: "Acme", inReplyTo: conv.id, text: "¿Publico?", kind: "question" });
    await sleep(30);
    const r = await (await post("/api/sessions/liveness-check", { graceMs: 0 })).json();
    assert.deepEqual(r, { closed: [], reopened: [] });
    assert.equal((await sessions())["acme-api"].state, "te necesita");
  } finally {
    server.kill();
  }
});
