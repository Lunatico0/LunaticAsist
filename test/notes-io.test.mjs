import "./helpers/profile.mjs";
// Notas de mejora: persistencia en data/notes.json por applyAction y lo que ve el modelo.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

const DATA = mkdtempSync(path.join(tmpdir(), "asis-notes-"));
process.env.ASISTENTE_DATA = DATA;
const { applyAction, readNotes } = await import("../lib/actions-io.mjs");
const chat = await import("../lib/chat.mjs");

const saved = () => JSON.parse(readFileSync(path.join(DATA, "notes.json"), "utf8"));

test("note.add, note.update y note.done se guardan en notes.json y se deshacen", async () => {
  assert.deepEqual(await readNotes(), { version: 1, notes: [] }, "sin archivo: documento vacío");
  const a = await applyAction({ type: "note.add", text: "En Kiosko, mostrar los taxes por producto", project: "Kiosko" });
  assert.equal(a.ok, true, a.error);
  let doc = saved();
  assert.equal(doc.version, 1);
  assert.equal(doc.notes.length, 1);
  const id = doc.notes[0].id;
  assert.match(id, /^n-[0-9a-f]{8}$/);
  assert.equal(doc.notes[0].project, "Kiosko");
  assert.equal(doc.notes[0].doneAt, null);
  assert.deepEqual(a.undo, { type: "note.remove", id });

  const u = await applyAction({ type: "note.update", id, text: "En Kiosko, taxes detallados por producto" });
  assert.equal(u.ok, true, u.error);
  assert.equal(saved().notes[0].text, "En Kiosko, taxes detallados por producto");
  const d = await applyAction({ type: "note.done", id, done: true });
  assert.equal(d.ok, true, d.error);
  assert.ok(saved().notes[0].doneAt);

  // Deshacer, como lo hace el chat: tipos internos permitidos.
  assert.equal((await applyAction(d.undo, { internal: true, by: "user" })).ok, true);
  assert.equal(saved().notes[0].doneAt, null);
  assert.equal((await applyAction(u.undo, { internal: true, by: "user" })).ok, true);
  assert.equal(saved().notes[0].text, "En Kiosko, mostrar los taxes por producto");
  assert.equal((await applyAction(a.undo, { internal: true, by: "user" })).ok, true);
  assert.deepEqual(saved().notes, []);

  const bad = await applyAction({ type: "note.done", id: "n-nada0000", done: true }, { log: () => {} });
  assert.equal(bad.ok, false);
  assert.match(bad.error, /No existe/);
});

test("el modelo ve las notas: rol de Claude con notes.json y contexto del alternativo con ids", async () => {
  assert.match(chat.ROLE, /notes\.json/);
  assert.match(chat.roleLive("acme-asistente"), /notes\.json/);
  for (const t of ["note.add", "note.update", "note.done"]) assert.ok(chat.ACTIONS_HELP.includes(t), t);
  writeFileSync(path.join(DATA, "notes.json"), JSON.stringify({ version: 1, notes: [
    { id: "n-abierta1", text: "Taxes por producto", project: "Kiosko", createdAt: "2026-11-02T12:00:00.000Z", updatedAt: "2026-11-02T12:00:00.000Z", doneAt: null },
    { id: "n-hecha001", text: "Ya está", project: null, createdAt: "2026-11-03T12:00:00.000Z", updatedAt: "2026-11-03T12:00:00.000Z", doneAt: "2026-11-20T12:00:00.000Z" },
  ] }));
  const ctx = await chat.contextPrompt();
  assert.match(ctx, /n-abierta1 \[Kiosko\]: Taxes por producto/);
  assert.ok(!ctx.includes("n-hecha001"), "las hechas no van");
});
