import "./helpers/profile.mjs";
// 5.2 paleta en el server: /palette.js se sirve y POST /api/actions aplica las acciones de la paleta
// (anotar mejora, marcar respondido) sin claude, con un Deshacer que guarda el server.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

async function withServer(port, files, fn) {
  const data = mkdtempSync(path.join(tmpdir(), "asis-palette-"));
  for (const [name, doc] of Object.entries(files)) writeFileSync(path.join(data, name), JSON.stringify(doc));
  const server = spawn(process.execPath, [path.join(ROOT, "server.mjs")], {
    env: { ...process.env, ASISTENTE_PORT: String(port), ASISTENTE_DATA: data, ASISTENTE_NO_DESKTOP: "1" }, stdio: ["ignore", "pipe", "pipe"], windowsHide: true,
  });
  let out = "";
  server.stdout.on("data", (c) => { out += c; });
  server.stderr.on("data", (c) => { out += c; });
  const base = `http://127.0.0.1:${port}`;
  try {
    for (let i = 0; i < 40; i++) { try { if ((await fetch(`${base}/api/health`)).ok) break; } catch { /* arranca */ } await new Promise((r) => setTimeout(r, 150)); }
    await fn({ base, data, log: () => out });
  } finally {
    server.kill();
  }
}

const post = (base, p, body) => fetch(`${base}${p}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body || {}) });

test("server: /palette.js se sirve como módulo", { timeout: 30000 }, async () => {
  await withServer(4631, {}, async ({ base }) => {
    const r = await fetch(`${base}/palette.js`);
    assert.equal(r.status, 200);
    assert.match(r.headers.get("content-type"), /javascript/);
    assert.match(await r.text(), /export function paletteItems/);
  });
});

test("server: POST /api/actions anota una mejora y marca respondido, y cada una se deshace una vez", { timeout: 40000 }, async () => {
  const inbox = { version: 1, items: [{ id: "t-1", from: "Gina Paz", text: "¿Me pasás el tablero?", status: "pendiente", source: "teams" }] };
  await withServer(4632, { "inbox.json": inbox }, async ({ base, data, log }) => {
    let r = await post(base, "/api/actions", { action: { type: "note.add", text: "filtro por fecha" } });
    assert.equal(r.status, 200, await r.clone().text());
    const note = await r.json();
    assert.equal(note.ok, true);
    assert.match(note.summary, /filtro por fecha/);
    assert.ok(note.undoId);
    assert.deepEqual((await (await fetch(`${base}/api/notes`)).json()).notes.map((n) => n.text), ["filtro por fecha"]);

    r = await post(base, `/api/actions/${note.undoId}/undo`);
    assert.equal(r.status, 200, await r.clone().text());
    assert.equal((await (await fetch(`${base}/api/notes`)).json()).notes.length, 0);
    assert.equal((await post(base, `/api/actions/${note.undoId}/undo`)).status, 404, "dos veces no");

    r = await post(base, "/api/actions", { action: { type: "inbox.setStatus", id: "t-1", status: "respondido" } });
    const ans = await r.json();
    assert.equal(r.status, 200, JSON.stringify(ans));
    const statusOf = () => JSON.parse(readFileSync(path.join(data, "inbox.json"), "utf8")).items[0].status;
    assert.equal(statusOf(), "respondido");
    assert.equal((await post(base, `/api/actions/${ans.undoId}/undo`)).status, 200);
    assert.equal(statusOf(), "pendiente");

    await new Promise((res) => setTimeout(res, 200));
    assert.doesNotMatch(log(), /claude: bloqueado/, "ninguna llamó a claude");
  });
});

test("server: POST /api/actions rechaza lo que la paleta no hace y lo inválido", { timeout: 30000 }, async () => {
  await withServer(4633, {}, async ({ base }) => {
    let r = await post(base, "/api/actions", { action: { type: "personal.remove", id: "pe-1" } });
    assert.equal(r.status, 400);
    assert.match((await r.json()).error, /paleta/);
    r = await post(base, "/api/actions", { action: { type: "note.add", text: "" } });
    assert.equal(r.status, 400);
    r = await post(base, "/api/actions", {});
    assert.equal(r.status, 400);
    assert.equal((await post(base, "/api/actions/zzz/undo")).status, 404);
  });
});

test("server: POST /api/actions marca una nota como hecha y la deshace; plan.add sigue rechazado", { timeout: 30000 }, async () => {
  await withServer(4634, {}, async ({ base }) => {
    let r = await post(base, "/api/actions", { action: { type: "note.add", text: "filtro por fecha" } });
    assert.equal(r.status, 200, await r.clone().text());
    const id = (await (await fetch(`${base}/api/notes`)).json()).notes[0].id;
    r = await post(base, "/api/actions", { action: { type: "note.done", id, done: true } });
    const done = await r.json();
    assert.equal(r.status, 200, JSON.stringify(done));
    assert.ok(done.undoId);
    assert.ok((await (await fetch(`${base}/api/notes`)).json()).notes[0].doneAt, "la nota quedó hecha");
    assert.equal((await post(base, `/api/actions/${done.undoId}/undo`)).status, 200);
    assert.ok(!(await (await fetch(`${base}/api/notes`)).json()).notes[0].doneAt, "el Deshacer la reabre");
    r = await post(base, "/api/actions", { action: { type: "plan.add", text: "x" } });
    assert.equal(r.status, 400);
  });
});
