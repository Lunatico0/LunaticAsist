import "./helpers/profile.mjs";
// Notas de mejora: GET /api/notes y el módulo que usa la UI, en un server de test.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

test("GET /api/notes devuelve notes.json (vacío si no existe) y /lib/notes.mjs se sirve", { timeout: 30000 }, async () => {
  const port = 4593;
  const data = mkdtempSync(path.join(tmpdir(), "asis-notes-srv-"));
  const server = spawn(process.execPath, [path.join(ROOT, "server.mjs")], {
    env: { ...process.env, ASISTENTE_PORT: String(port), ASISTENTE_DATA: data, ASISTENTE_NO_DESKTOP: "1" }, stdio: "ignore", windowsHide: true,
  });
  const base = `http://127.0.0.1:${port}`;
  try {
    for (let i = 0; i < 40; i++) { try { if ((await fetch(`${base}/api/health`)).ok) break; } catch { /* arranca */ } await new Promise((r) => setTimeout(r, 150)); }
    let r = await fetch(`${base}/api/notes`);
    assert.equal(r.status, 200);
    assert.deepEqual(await r.json(), { version: 1, notes: [] });

    const doc = { version: 1, notes: [{ id: "n-1", text: "Taxes por producto", project: "Kiosko", createdAt: "2026-11-02T12:00:00.000Z", updatedAt: "2026-11-02T12:00:00.000Z", doneAt: null }] };
    writeFileSync(path.join(data, "notes.json"), JSON.stringify(doc));
    r = await fetch(`${base}/api/notes`);
    assert.deepEqual(await r.json(), doc);

    r = await fetch(`${base}/lib/notes.mjs`);
    assert.equal(r.status, 200);
    assert.match(r.headers.get("content-type"), /javascript/);
    assert.match(await r.text(), /export function visibleNotes/);
  } finally {
    server.kill();
  }
});
