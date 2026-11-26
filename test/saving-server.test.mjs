import "./helpers/profile.mjs";
// Modo ahorro (1.4) en el server: /api/usage y /api/status traen el estado, y con la semanal en
// 95 % o más el sync automático de arranque no corre (lo manual sí). Con "nunca" no hay corte.
// Scheduler prendido con un claude falso (node, que sale con error): no gasta uso real.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function withServer({ port, savingMode, weekly }, fn) {
  const data = mkdtempSync(path.join(tmpdir(), "asis-saving-"));
  const now = Date.now();
  const iso = (ms) => new Date(ms).toISOString();
  writeFileSync(path.join(data, "settings.json"), JSON.stringify({ active: true, workdays: [0, 1, 2, 3, 4, 5, 6], liveChat: false, savingMode }));
  writeFileSync(path.join(data, "state.json"), JSON.stringify({
    usage: { status: "allowed", at: iso(now - 60000), windows: {
      five_hour: { pct: 20, resetsAt: iso(now + 2 * 3600000), at: iso(now - 60000) },
      seven_day: { pct: weekly, resetsAt: iso(now + 86400000), at: iso(now - 60000) },
    } },
  }));
  const server = spawn(process.execPath, [path.join(ROOT, "server.mjs")], {
    env: { ...process.env, ASISTENTE_PORT: String(port), ASISTENTE_DATA: data, ASISTENTE_NO_DESKTOP: "1", ASISTENTE_SCHEDULER: "1", ASISTENTE_FAKE_CLAUDE: process.execPath },
    stdio: "ignore", windowsHide: true,
  });
  try {
    const base = `http://127.0.0.1:${port}`;
    for (let i = 0; i < 40; i++) { try { if ((await fetch(`${base}/api/health`)).ok) break; } catch { /* arranca */ } await sleep(150); }
    await fn({ base, data, state: () => JSON.parse(readFileSync(path.join(data, "state.json"), "utf8")) });
  } finally {
    server.kill();
  }
}

test("server: con la semanal en 95 % el sync de arranque no corre; /api/usage y /api/status traen el modo ahorro", { timeout: 40000 }, async () => {
  await withServer({ port: 4606, savingMode: "auto", weekly: 96 }, async ({ base, state }) => {
    const u = await (await fetch(`${base}/api/usage`)).json();
    assert.equal(u.saving.on, true);
    assert.equal(u.saving.backgroundAllowed, false);
    assert.equal(u.saving.weeklyPct, 96);
    const st = await (await fetch(`${base}/api/status`)).json();
    assert.equal(st.saving.backgroundAllowed, false);
    await sleep(1500);
    const s = state();
    assert.equal((s.lastRuns || {}).calendar, undefined, "el sync automático no arrancó");
    assert.equal((s.lastRuns || {}).inbox, undefined);
    // Lo guardado es la decisión automática (adelanto y ventana); el corte del 95 % se calcula aparte.
    assert.ok(s.saving && Array.isArray(s.saving.reasons) && s.saving.at, "la decisión con datos frescos queda guardada");
    // El botón manual sigue andando.
    const r = await fetch(`${base}/api/sync/calendar`, { method: "POST" });
    assert.ok(r.status < 300, `manual: ${r.status}`);
    for (let i = 0; i < 40 && !(state().lastRuns || {}).calendar; i++) await sleep(100);
    assert.ok(state().lastRuns.calendar, "lo manual corre");
  });
});

test("server: con ahorro en nunca no hay corte del 95 %: el sync de arranque corre", { timeout: 40000 }, async () => {
  await withServer({ port: 4607, savingMode: "never", weekly: 96 }, async ({ base, state }) => {
    const u = await (await fetch(`${base}/api/usage`)).json();
    assert.equal(u.saving.on, false);
    assert.equal(u.saving.backgroundAllowed, true);
    for (let i = 0; i < 40 && !(state().lastRuns || {}).calendar; i++) await sleep(100);
    assert.ok(state().lastRuns.calendar, "corrió el automático");
  });
});
