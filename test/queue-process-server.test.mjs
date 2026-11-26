import "./helpers/profile.mjs";
// "Procesar ahora" de la fría es una acción explícita del usuario: no cuenta en el tope de
// despertares ni la frena el tope. Si el turno no puede correr por otra razón, el ítem queda
// abierto y la respuesta trae el error. Scheduler prendido con un claude falso (node, que sale
// con error): el turno corre y deja el texto de respaldo, sin gastar uso real.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { localDateKey } from "../lib/time.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const JSON_HEADERS = { "Content-Type": "application/json" };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

test("server: procesar la fría no cuenta en el tope y deja el ítem abierto si no corre", { timeout: 40000 }, async () => {
  const port = 4603;
  const data = mkdtempSync(path.join(tmpdir(), "asis-process-"));
  const today = localDateKey(new Date());
  writeFileSync(path.join(data, "settings.json"), JSON.stringify({ active: true, workdays: [0, 1, 2, 3, 4, 5, 6], coldPolicy: "preguntar", autoWakeDailyMax: 1, liveChat: false }));
  // El tope del día ya está lleno: un despertar normal no correría.
  writeFileSync(path.join(data, "state.json"), JSON.stringify({ liveWakes: { date: today, count: 1 } }));
  const server = spawn(process.execPath, [path.join(ROOT, "server.mjs")], {
    env: { ...process.env, ASISTENTE_PORT: String(port), ASISTENTE_DATA: data, ASISTENTE_NO_DESKTOP: "1", ASISTENTE_SCHEDULER: "1", ASISTENTE_FAKE_CLAUDE: process.execPath },
    stdio: "ignore", windowsHide: true,
  });
  try {
    const base = `http://127.0.0.1:${port}`;
    for (let i = 0; i < 40; i++) { try { if ((await fetch(`${base}/api/health`)).ok) break; } catch { /* arranca */ } await sleep(150); }
    const post = (p, body) => fetch(`${base}${p}`, { method: "POST", headers: JSON_HEADERS, body: JSON.stringify(body || {}) });
    const put = (p, body) => fetch(`${base}${p}`, { method: "PUT", headers: JSON_HEADERS, body: JSON.stringify(body || {}) });
    const queue = async () => (await (await fetch(`${base}/api/queue`)).json()).items;
    const conv = await (await fetch(`${base}/api/chat/new`, { method: "POST" })).json();

    assert.equal((await post("/api/agent-reply", { from: "acme-api", project: "Acme", inReplyTo: conv.id, text: "Terminé la migración de Acme." })).status, 200);
    const cold = (await queue()).find((i) => i.kind === "cold");
    assert.ok(cold, "la conversación nueva está fría: ítem cold");

    // Asistente inactivo: el turno no corre, el ítem sigue abierto y la respuesta dice por qué.
    assert.equal((await put("/api/settings", { active: false })).status, 200);
    const fail = await post(`/api/queue/${cold.id}/process`);
    assert.equal(fail.status, 409);
    assert.ok((await fail.json()).error);
    assert.ok((await queue()).some((i) => i.id === cold.id), "sigue abierto");

    // Activo y con el tope lleno: corre igual (200) y no suma despertares. El claude falso hace
    // fallar el turno: la respuesta sigue pendiente y el ítem se reabre, mismo id.
    assert.equal((await put("/api/settings", { active: true })).status, 200);
    const ok = await post(`/api/queue/${cold.id}/process`);
    assert.equal(ok.status, 200, await ok.clone().text());
    let saved = null;
    for (let i = 0; i < 60; i++) {
      saved = await (await fetch(`${base}/api/chat/${conv.id}`)).json();
      if (saved.messages.some((m) => m.wake)) break;
      await sleep(100);
    }
    const wake = saved.messages.find((m) => m.role === "assistant" && m.wake);
    assert.ok(wake, "corrió el turno de sesión");
    assert.equal(wake.status, "error", "el claude falso falla");
    let q = null;
    for (let i = 0; i < 40; i++) {
      q = JSON.parse(readFileSync(path.join(data, "queue.json"), "utf8"));
      if (q.items.find((x) => x.id === cold.id).status === "open") break;
      await sleep(100);
    }
    const reopened = q.items.find((i) => i.id === cold.id);
    assert.equal(reopened.status, "open", "el turno falló: el ítem se reabre");
    assert.equal(reopened.resolution, null);
    assert.ok((await queue()).some((i) => i.id === cold.id), "vuelve a Te necesitan");
    const st = JSON.parse(readFileSync(path.join(data, "state.json"), "utf8"));
    assert.equal(st.liveWakes.count, 1, "no cuenta en el tope");

    // Una fría que quedó vieja (su conversación ya no tiene respuestas sin entregar): procesar la cierra con 200.
    const quiet = await (await fetch(`${base}/api/chat/new`, { method: "POST" })).json();
    const { resolution, resolvedAt, ...openCold } = q.items.find((i) => i.id === cold.id);
    const stale = { ...openCold, id: `${cold.id}-vieja`, convId: quiet.id, status: "open" };
    writeFileSync(path.join(data, "queue.json"), JSON.stringify({ ...q, items: [...q.items, stale] }));
    assert.ok((await queue()).some((i) => i.id === stale.id), "la vieja está abierta");
    const empty = await post(`/api/queue/${stale.id}/process`);
    assert.equal(empty.status, 200, await empty.clone().text());
    assert.deepEqual(await empty.json(), { ok: true, empty: true });
    assert.ok(!(await queue()).some((i) => i.id === stale.id), "se cerró");
    const q2 = JSON.parse(readFileSync(path.join(data, "queue.json"), "utf8"));
    assert.equal(q2.items.find((i) => i.id === stale.id).resolution.label, "Ya no había respuestas pendientes");
  } finally {
    server.kill();
  }
});
