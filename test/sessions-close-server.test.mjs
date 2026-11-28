import "./helpers/profile.mjs";
// Cerrar y reabrir sesiones en el server: POST /api/sessions/:name/close y /reopen. Cerrar descarta
// los ítems abiertos de esa sesión (solo de esa) y la reapertura pasa sola cuando llega actividad nueva.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const JSON_HEADERS = { "Content-Type": "application/json" };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

test("server: cerrar una sesión descarta sus ítems abiertos, 404 si no existe, reopen, y un agent-reply nuevo la reabre", { timeout: 40000 }, async () => {
  const port = 4660;
  const data = mkdtempSync(path.join(tmpdir(), "asis-close-"));
  writeFileSync(path.join(data, "settings.json"), JSON.stringify({ active: true, workdays: [0, 1, 2, 3, 4, 5, 6], autoWakeDailyMax: 9 }));
  const server = spawn(process.execPath, [path.join(ROOT, "server.mjs")], {
    env: { ...process.env, ASISTENTE_PORT: String(port), ASISTENTE_DATA: data, ASISTENTE_NO_DESKTOP: "1" }, stdio: "ignore", windowsHide: true,
  });
  try {
    const base = `http://127.0.0.1:${port}`;
    for (let i = 0; i < 40; i++) { try { if ((await fetch(`${base}/api/health`)).ok) break; } catch { /* arranca */ } await sleep(150); }
    const post = (p, body) => fetch(`${base}${p}`, { method: "POST", headers: JSON_HEADERS, body: JSON.stringify(body || {}) });
    const sessions = async () => Object.fromEntries((await (await fetch(`${base}/api/sessions`)).json()).sessions.map((s) => [s.name, s]));
    const queue = async () => (await (await fetch(`${base}/api/queue`)).json()).items;
    const conv = await (await fetch(`${base}/api/chat/new`, { method: "POST" })).json();
    await post(`/api/chat/${conv.id}/activate`);

    await post("/api/agent-reply", { from: "acme-api", project: "Acme", inReplyTo: conv.id, text: "¿Publico la versión de Acme?", kind: "question" });
    await post("/api/agent-reply", { from: "kiosko-web", project: "Kiosko", inReplyTo: conv.id, text: "¿Publico la versión de Kiosko?", kind: "question" });
    let by = await sessions();
    assert.equal(by["acme-api"].state, "te necesita");
    assert.deepEqual((await queue()).map((i) => i.from).sort(), ["acme-api", "kiosko-web"]);

    // Inexistente o con nombre inválido.
    assert.equal((await post("/api/sessions/no-existe/close")).status, 404);
    assert.equal((await post("/api/sessions/no-existe/reopen")).status, 404);
    assert.equal((await post(`/api/sessions/${"x".repeat(101)}/close`)).status, 400);

    // Cerrar: descarta solo los ítems de esa sesión.
    await sleep(20);
    const r = await post("/api/sessions/Acme-API/close");
    assert.equal(r.status, 200);
    const body = await r.json();
    assert.equal(body.ok, true);
    assert.equal(body.discarded, 1);
    assert.equal(body.session.state, "cerrada");
    assert.ok(body.session.closedAt);
    assert.deepEqual((await queue()).map((i) => i.from), ["kiosko-web"], "el de kiosko-web sigue abierto");
    by = await sessions();
    assert.equal(by["acme-api"].state, "cerrada");
    assert.equal(by["kiosko-web"].state, "te necesita");

    // Reabrir a mano.
    const ro = await post("/api/sessions/acme-api/reopen");
    assert.equal(ro.status, 200);
    const rb = await ro.json();
    assert.equal(rb.ok, true);
    assert.notEqual(rb.session.state, "cerrada");
    assert.equal(rb.session.closedAt, null);

    // Cerrar de nuevo y que llegue actividad nueva: se reabre sola y su ítem nuevo aparece.
    await post("/api/sessions/acme-api/close");
    assert.equal((await sessions())["acme-api"].state, "cerrada");
    await sleep(20);
    await post("/api/agent-reply", { from: "acme-api", project: "Acme", inReplyTo: conv.id, text: "Otra duda: ¿migro la base de Acme?", kind: "question" });
    by = await sessions();
    assert.equal(by["acme-api"].state, "te necesita", "reabierta por el mensaje nuevo");
    assert.equal(by["acme-api"].closedAt, null);
    assert.deepEqual((await queue()).filter((i) => i.from === "acme-api").map((i) => i.text), ["Otra duda: ¿migro la base de Acme?"]);
  } finally {
    server.kill();
  }
});
