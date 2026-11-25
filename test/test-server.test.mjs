import "./helpers/profile.mjs";
// Un server de test (ASISTENTE_NO_DESKTOP=1 o datos temporales) no corre jobs automáticos ni lanza
// claude: cada corrida de la suite gastaba uso real con los syncs de calendario e inbox.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { resolveClaudeBin, isTestServer } from "../lib/claude.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

test("isTestServer: sin escritorio o con datos temporales", () => {
  assert.equal(isTestServer({ ASISTENTE_NO_DESKTOP: "1" }), true);
  assert.equal(isTestServer({ ASISTENTE_DATA: path.join(tmpdir(), "asis-x") }), true);
  assert.equal(isTestServer({}), false);
  assert.equal(isTestServer({ ASISTENTE_DATA: path.join(ROOT, "data") }), false);
});

test("resolveClaudeBin: un server de test solo usa el claude falso que se le pasa", () => {
  const fake = process.execPath; // cualquier archivo que exista
  assert.equal(resolveClaudeBin({ ASISTENTE_NO_DESKTOP: "1", CLAUDE_BIN: fake }), null, "CLAUDE_BIN heredado no vale");
  assert.equal(resolveClaudeBin({ ASISTENTE_NO_DESKTOP: "1", ASISTENTE_FAKE_CLAUDE: fake }), fake);
  assert.equal(resolveClaudeBin({ CLAUDE_BIN: fake }), fake, "el server real sigue igual");
});

test("server de test: no corre syncs ni intenta lanzar claude", { timeout: 30000 }, async () => {
  const port = 4596;
  const data = mkdtempSync(path.join(tmpdir(), "asis-noauto-"));
  // Todos los días hábiles: sin el corte, el primer tick corre calendar e inbox al arrancar.
  writeFileSync(path.join(data, "settings.json"), JSON.stringify({ active: true, workdays: [0, 1, 2, 3, 4, 5, 6] }));
  const server = spawn(process.execPath, [path.join(ROOT, "server.mjs")], {
    env: { ...process.env, ASISTENTE_PORT: String(port), ASISTENTE_DATA: data, ASISTENTE_NO_DESKTOP: "1" }, stdio: ["ignore", "pipe", "pipe"], windowsHide: true,
  });
  let out = "";
  server.stdout.on("data", (c) => { out += c; });
  server.stderr.on("data", (c) => { out += c; });
  try {
    const base = `http://127.0.0.1:${port}`;
    for (let i = 0; i < 40; i++) { try { if ((await fetch(`${base}/api/health`)).ok) break; } catch { /* arranca */ } await new Promise((r) => setTimeout(r, 150)); }
    await new Promise((r) => setTimeout(r, 4000)); // el primer tick sale a los 1,5 s
    const st = await (await fetch(`${base}/api/status`)).json();
    for (const [k, j] of Object.entries(st.jobs)) assert.equal(j.lastRun, null, `job ${k} corrió`);
    assert.equal(st.claudeBin, false, "el server de test encontró un claude real");
    assert.doesNotMatch(out, /claude: bloqueado/, out);
  } finally {
    server.kill();
  }
});
