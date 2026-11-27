import "./helpers/profile.mjs";
// "Modo personal": endpoint POST /api/personal-mode en un server de test, un día hábil cualquiera.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

test("POST /api/personal-mode: prende y apaga la marca de hoy, valida el cuerpo y es opuesto de Trabajo hoy", { timeout: 30000 }, async () => {
  const port = 4596;
  const data = mkdtempSync(path.join(tmpdir(), "asis-personalmode-"));
  // Todos los días hábiles: sin modo personal, hoy el asistente está encendido.
  writeFileSync(path.join(data, "settings.json"), JSON.stringify({ active: true, workdays: [0, 1, 2, 3, 4, 5, 6] }));
  const server = spawn(process.execPath, [path.join(ROOT, "server.mjs")], {
    env: { ...process.env, ASISTENTE_PORT: String(port), ASISTENTE_DATA: data, ASISTENTE_NO_DESKTOP: "1" }, stdio: "ignore", windowsHide: true,
  });
  const base = `http://127.0.0.1:${port}`;
  const post = (p, body) => fetch(`${base}${p}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  try {
    for (let i = 0; i < 40; i++) { try { if ((await fetch(`${base}/api/health`)).ok) break; } catch { /* arranca */ } await new Promise((r) => setTimeout(r, 150)); }
    let st = await (await fetch(`${base}/api/status`)).json();
    assert.equal(st.assistant.on, true);
    assert.equal(st.personalToday, false);

    for (const bad of [{}, { on: "si" }, { on: 1 }, { on: null }]) {
      const r = await post("/api/personal-mode", bad);
      assert.equal(r.status, 400, `debería rechazar ${JSON.stringify(bad)}`);
    }

    let r = await post("/api/personal-mode", { on: true });
    assert.equal(r.status, 200);
    let body = await r.json();
    assert.equal(body.ok, true);
    assert.equal(body.personalToday, true);
    assert.deepEqual(body.assistant, { on: false, reason: "personal" });
    st = await (await fetch(`${base}/api/status`)).json();
    assert.equal(st.personalToday, true);
    assert.equal(st.assistant.reason, "personal");
    const saved = JSON.parse(readFileSync(path.join(data, "state.json"), "utf8"));
    assert.equal(saved.personalToday, st.today, "la marca es la fecha local de hoy");

    // "Trabajo hoy" es el opuesto: prenderlo apaga el modo personal.
    r = await post("/api/work-today", { on: true });
    assert.equal((await r.json()).assistant.on, true);
    st = await (await fetch(`${base}/api/status`)).json();
    assert.equal(st.personalToday, false, "Trabajo hoy apaga el modo personal");
    assert.equal(st.workToday, true);

    // Y prender el modo personal apaga "Trabajo hoy" a su vez.
    r = await post("/api/personal-mode", { on: true });
    assert.equal((await r.json()).assistant.reason, "personal");
    st = await (await fetch(`${base}/api/status`)).json();
    assert.equal(st.workToday, false, "el modo personal apaga Trabajo hoy");

    r = await post("/api/personal-mode", { on: false });
    body = await r.json();
    assert.equal(body.personalToday, false);
    assert.equal(body.assistant.on, true);
    const after = JSON.parse(readFileSync(path.join(data, "state.json"), "utf8"));
    assert.equal("personalToday" in after, false);
  } finally {
    server.kill();
  }
});
