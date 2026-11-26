import "./helpers/profile.mjs";
// Cola "Te necesitan": un ítem que ya se cerró contesta 409 con un texto amable (closed: la UI lo
// da por hecho) y una segunda respuesta fría actualiza la tarjeta abierta. Server propio, con su
// puerto y su data temporal.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { normalizeQueueItem } from "../lib/queue.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const JSON_HEADERS = { "Content-Type": "application/json" };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const readData = (data, name) => JSON.parse(readFileSync(path.join(data, name), "utf8"));

async function startServer(port, data) {
  const server = spawn(process.execPath, [path.join(ROOT, "server.mjs")], {
    env: { ...process.env, ASISTENTE_PORT: String(port), ASISTENTE_DATA: data, ASISTENTE_NO_DESKTOP: "1" }, stdio: "ignore", windowsHide: true,
  });
  const base = `http://127.0.0.1:${port}`;
  for (let i = 0; i < 40; i++) { try { if ((await fetch(`${base}/api/health`)).ok) break; } catch { /* arranca */ } await sleep(150); }
  const post = (p, body) => fetch(`${base}${p}`, { method: "POST", headers: JSON_HEADERS, body: JSON.stringify(body || {}) });
  return { server, base, post };
}

test("server: resolver, descartar o procesar un ítem ya cerrado da 409 con closed y un texto según cómo se cerró", { timeout: 40000 }, async () => {
  const data = mkdtempSync(path.join(tmpdir(), "asis-qclosed-"));
  writeFileSync(path.join(data, "settings.json"), JSON.stringify({ active: true, workdays: [0, 1, 2, 3, 4, 5, 6], coldPolicy: "preguntar" }));
  const now = new Date();
  const ts = now.toISOString();
  const closed = (input, id, extra) => ({ ...normalizeQueueItem(input, { id, now }), ...extra });
  const byMessage = closed({ from: "acme-api", kind: "cold", text: "Llegó fría.", detail: "Terminé la migración de Acme.", estimateUsd: 0.2 }, "q-msg", {
    convId: "c-acme", status: "resolved", resolvedAt: ts, resolution: { option: null, label: "Procesada con tu mensaje" },
  });
  const seen = closed({ from: "acme-api", kind: "question", text: "¿Anoto lo de Acme?" }, "q-seen", { status: "resolved", resolvedAt: ts, resolution: { option: null, label: null } });
  const gone = closed({ from: "acme-api", kind: "decision", text: "¿Borro la rama vieja?" }, "q-gone", { status: "discarded" });
  writeFileSync(path.join(data, "queue.json"), JSON.stringify({ version: 1, items: [byMessage, seen, gone] }));
  const { server, post } = await startServer(4612, data);
  try {
    const proc = await post("/api/queue/q-msg/process");
    assert.equal(proc.status, 409);
    assert.deepEqual(await proc.json(),{ error: "Ya se procesó con tu mensaje.", closed: true });
    const resolve = await post("/api/queue/q-seen/resolve", { option: null });
    assert.equal(resolve.status, 409);
    assert.deepEqual(await resolve.json(), { error: "Esto ya estaba resuelto.", closed: true });
    const discard = await post("/api/queue/q-gone/discard");
    assert.equal(discard.status, 409);
    assert.deepEqual(await discard.json(), { error: "Esto ya estaba resuelto.", closed: true });
    // El que no existe sigue siendo 404, sin closed.
    const missing = await post("/api/queue/q-nada/resolve", { option: null });
    assert.equal(missing.status, 404);
    assert.equal((await missing.json()).closed, undefined);
    // Nada cambió en la cola.
    assert.deepEqual(readData(data, "queue.json").items.map((i) => [i.id, i.status, i.resolution && i.resolution.label]), [
      ["q-msg", "resolved", "Procesada con tu mensaje"], ["q-seen", "resolved", null], ["q-gone", "discarded", null],
    ]);
  } finally {
    server.kill();
  }
});

test("server: una segunda respuesta fría actualiza la tarjeta abierta con la más nueva", { timeout: 40000 }, async () => {
  const data = mkdtempSync(path.join(tmpdir(), "asis-qcold2-"));
  writeFileSync(path.join(data, "settings.json"), JSON.stringify({ active: true, workdays: [0, 1, 2, 3, 4, 5, 6], coldPolicy: "preguntar" }));
  const { server, base, post } = await startServer(4613, data);
  try {
    const colds = async (convId) => (await (await fetch(`${base}/api/queue`)).json()).items.filter((i) => i.kind === "cold" && i.convId === convId);
    const conv = await (await fetch(`${base}/api/chat/new`, { method: "POST" })).json();
    assert.equal((await post("/api/agent-reply", { from: "acme-api", project: "Acme", inReplyTo: conv.id, text: "Terminé la migración de Acme." })).status, 200);
    const [first] = await colds(conv.id);
    assert.ok(first, "la conversación nueva está fría: ítem cold");
    await sleep(20);
    assert.equal((await post("/api/agent-reply", { from: "kiosko-web", project: "Kiosko", inReplyTo: conv.id, text: "Deploy de Kiosko listo." })).status, 200);
    const now = await colds(conv.id);
    assert.equal(now.length, 1, "sigue una sola fría abierta por conversación");
    const it = now[0];
    assert.equal(it.id, first.id, "es la misma tarjeta");
    assert.equal(it.detail, "Deploy de Kiosko listo.");
    assert.equal(it.from, "kiosko-web");
    assert.equal(it.project, "Kiosko");
    assert.equal(it.title, "Respuesta de kiosko-web");
    assert.equal(it.createdAt, first.createdAt, "conserva su lugar en la lista");
    assert.ok(Date.parse(it.updatedAt) > Date.parse(first.updatedAt), "updatedAt nuevo");
    assert.equal(typeof it.estimateUsd, "number");
    assert.match(it.text, /Procesarla ahora cuesta/);
    // La clave de dedupe es la de la respuesta nueva: la misma que armaría un ítem nuevo con esos datos.
    const fresh = normalizeQueueItem({ from: it.from, kind: "cold", title: it.title, detail: it.detail, text: it.text, estimateUsd: it.estimateUsd }, { id: "x" });
    assert.equal(it.key, fresh.key);
    assert.notEqual(it.key, first.key);
  } finally {
    server.kill();
  }
});
