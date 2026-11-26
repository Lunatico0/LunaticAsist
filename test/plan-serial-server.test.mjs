import "./helpers/profile.mjs";
// plan.json se escribe en una sola cadena (lib/actions-io.mjs): preparaciones de reunión
// simultáneas no se pisan. Y un id con % mal formado en la ruta es un 400, no un 500.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const JSON_HEADERS = { "Content-Type": "application/json" };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

test("server: preparaciones simultáneas quedan todas en plan.json; % mal formado da 400", { timeout: 30000 }, async () => {
  const port = 4605;
  const data = mkdtempSync(path.join(tmpdir(), "asis-planserial-"));
  const now = Date.now();
  const iso = (ms) => new Date(ms).toISOString();
  const N = 8;
  const events = Array.from({ length: N }, (_, i) => ({ id: `ev-acme-${i}`, subject: `Reunión Acme ${i}`, start: iso(now + 2 * 86400000 + i * 3600000), end: iso(now + 2 * 86400000 + i * 3600000 + 1800000) }));
  writeFileSync(path.join(data, "settings.json"), JSON.stringify({ active: true, workdays: [0, 1, 2, 3, 4, 5, 6], prepLeadMinutes: 60 }));
  writeFileSync(path.join(data, "calendar.json"), JSON.stringify({ version: 1, events }));
  writeFileSync(path.join(data, "plan.json"), JSON.stringify({ version: 1, days: {} }));
  writeFileSync(path.join(data, "inbox.json"), JSON.stringify({ version: 1, items: [] }));
  const server = spawn(process.execPath, [path.join(ROOT, "server.mjs")], {
    env: { ...process.env, ASISTENTE_PORT: String(port), ASISTENTE_DATA: data, ASISTENTE_NO_DESKTOP: "1" }, stdio: "ignore", windowsHide: true,
  });
  try {
    const base = `http://127.0.0.1:${port}`;
    for (let i = 0; i < 40; i++) { try { if ((await fetch(`${base}/api/health`)).ok) break; } catch { /* arranca */ } await sleep(150); }
    const post = (p, body) => fetch(`${base}${p}`, { method: "POST", headers: JSON_HEADERS, body: JSON.stringify(body || {}) });

    // 1. N preparaciones a la vez: cada una lee y escribe plan.json; ninguna se pierde.
    const rs = await Promise.all(events.map((e) => post(`/api/calendar/${e.id}/prep`, { enabled: true })));
    assert.deepEqual(rs.map((r) => r.status), events.map(() => 200));
    const plan = JSON.parse(readFileSync(path.join(data, "plan.json"), "utf8"));
    const refs = Object.values(plan.days).flat().map((i) => i.meetingRef && i.meetingRef.id).filter(Boolean).sort();
    assert.deepEqual(refs, events.map((e) => e.id).sort(), "están todas");

    // 2. Un % mal formado en el id de la ruta: 400 con un mensaje, no 500.
    for (const [method, p] of [["POST", "/api/calendar/%E0%A4%A/prep"], ["POST", "/api/novedades/%E0%A4%A/seen"], ["POST", "/api/sessions/%E0%A4%A/ask"], ["PATCH", "/api/inbox/%E0%A4%A"]]) {
      const r = await fetch(`${base}${p}`, { method, headers: JSON_HEADERS, body: JSON.stringify({ enabled: true, text: "hola" }) });
      assert.equal(r.status, 400, `${method} ${p}`);
      assert.match((await r.json()).error, /ruta/i);
    }
  } finally {
    server.kill();
  }
});
