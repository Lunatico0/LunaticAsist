import "./helpers/profile.mjs";
// "Trabajo hoy": endpoint POST /api/work-today en un server de test con todos los días no hábiles.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

test("POST /api/work-today: prende y apaga la marca de hoy y valida el cuerpo", { timeout: 30000 }, async () => {
  const port = 4595;
  const data = mkdtempSync(path.join(tmpdir(), "asis-worktoday-"));
  // Ningún día hábil: hoy siempre es "no-habil" sin la marca.
  writeFileSync(path.join(data, "settings.json"), JSON.stringify({ active: true, workdays: [] }));
  const server = spawn(process.execPath, [path.join(ROOT, "server.mjs")], {
    env: { ...process.env, ASISTENTE_PORT: String(port), ASISTENTE_DATA: data, ASISTENTE_NO_DESKTOP: "1" }, stdio: "ignore", windowsHide: true,
  });
  const base = `http://127.0.0.1:${port}`;
  const post = (body) => fetch(`${base}/api/work-today`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  try {
    for (let i = 0; i < 40; i++) { try { if ((await fetch(`${base}/api/health`)).ok) break; } catch { /* arranca */ } await new Promise((r) => setTimeout(r, 150)); }
    let st = await (await fetch(`${base}/api/status`)).json();
    assert.equal(st.assistant.reason, "no-habil");
    assert.equal(st.workToday, false);

    for (const bad of [{}, { on: "si" }, { on: 1 }, { on: null }]) {
      const r = await post(bad);
      assert.equal(r.status, 400, `debería rechazar ${JSON.stringify(bad)}`);
    }

    let r = await post({ on: true });
    assert.equal(r.status, 200);
    let body = await r.json();
    assert.equal(body.ok, true);
    assert.equal(body.workToday, true);
    assert.deepEqual(body.assistant, { on: true, reason: null });
    st = await (await fetch(`${base}/api/status`)).json();
    assert.equal(st.workToday, true);
    assert.equal(st.assistant.on, true);
    const saved = JSON.parse(readFileSync(path.join(data, "state.json"), "utf8"));
    assert.equal(saved.workToday, st.today, "la marca es la fecha local de hoy");
    const settings = JSON.parse(readFileSync(path.join(data, "settings.json"), "utf8"));
    assert.deepEqual(settings.workdays, [], "no toca los días hábiles");

    r = await post({ on: false });
    body = await r.json();
    assert.equal(body.workToday, false);
    assert.equal(body.assistant.reason, "no-habil");
    const after = JSON.parse(readFileSync(path.join(data, "state.json"), "utf8"));
    assert.equal("workToday" in after, false);
  } finally {
    server.kill();
  }
});
