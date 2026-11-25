import "./helpers/profile.mjs";
// Notas de mejora (data/notes.json): lógica pura de lib/notes.mjs.
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  EMPTY_NOTES, makeNote, updateNote, setNoteDone, removeNote, restoreNote, validateNotes, visibleNotes, noteAgeLabel, openNotesPrompt,
} from "../lib/notes.mjs";

// 23/11/2026 12:00 hora Argentina (UTC-3).
const now = new Date("2026-11-23T15:00:00Z");

test("makeNote arma una nota abierta, con proyecto opcional", () => {
  const n = makeNote({ text: "  En Kiosko, mostrar los taxes   más detallados ", project: " Kiosko " }, { id: "n-1", now });
  assert.deepEqual(n, {
    id: "n-1", text: "En Kiosko, mostrar los taxes más detallados", project: "Kiosko",
    createdAt: now.toISOString(), updatedAt: now.toISOString(), doneAt: null,
  });
  assert.equal(makeNote({ text: "Algo" }, { id: "n-2", now }).project, null);
  assert.equal(makeNote({ text: "Algo", project: "" }, { id: "n-3", now }).project, null);
  assert.throws(() => makeNote({ text: "   " }, { id: "x", now }), /texto/);
  assert.throws(() => makeNote({ text: "x".repeat(1001) }, { id: "x", now }), /largo/);
  assert.throws(() => makeNote({ text: "a", project: "p".repeat(61) }, { id: "x", now }), /proyecto/);
  assert.deepEqual(EMPTY_NOTES, { version: 1, notes: [] });
});

test("validateNotes valida el documento entero", () => {
  const n = makeNote({ text: "Idea" }, { id: "n-1", now });
  assert.equal(validateNotes({ version: 1, notes: [n] }).ok, true);
  assert.equal(validateNotes({ version: 1, notes: [n, n] }).ok, false, "ids repetidos");
  assert.equal(validateNotes({ version: 1, notes: [{ ...n, text: "" }] }).ok, false);
  assert.equal(validateNotes({ version: 1, notes: [{ ...n, doneAt: "ayer" }] }).ok, false);
  assert.equal(validateNotes({ version: 2, notes: [] }).ok, false);
  assert.equal(validateNotes(null).ok, false);
});

test("updateNote cambia solo lo pedido y devuelve el antes", () => {
  const doc = { version: 1, notes: [makeNote({ text: "Idea", project: "Kiosko" }, { id: "n-1", now: new Date("2026-11-20T12:00:00Z") })] };
  const r = updateNote(doc, "n-1", { text: "Idea mejor" }, now);
  assert.equal(r.after.text, "Idea mejor");
  assert.equal(r.after.project, "Kiosko");
  assert.equal(r.after.updatedAt, now.toISOString());
  assert.equal(r.before.text, "Idea");
  assert.equal(updateNote(doc, "n-1", { project: null }, now).after.project, null, "project null lo saca");
  assert.throws(() => updateNote(doc, "nada", { text: "x" }, now), /No existe/);
  assert.throws(() => updateNote(doc, "n-1", { text: "" }, now), /texto/);
});

test("setNoteDone marca y desmarca; marcar dos veces no cambia la fecha", () => {
  const doc = { version: 1, notes: [makeNote({ text: "Idea" }, { id: "n-1", now: new Date("2026-11-20T12:00:00Z") })] };
  const d = setNoteDone(doc, "n-1", true, now);
  assert.equal(d.after.doneAt, now.toISOString());
  assert.equal(d.before.doneAt, null);
  const again = setNoteDone(d.doc, "n-1", true, new Date("2026-11-23T18:00:00Z"));
  assert.equal(again.after.doneAt, now.toISOString(), "ya estaba hecha: queda la fecha original");
  const u = setNoteDone(d.doc, "n-1", false, now);
  assert.equal(u.after.doneAt, null);
  assert.throws(() => setNoteDone(doc, "nada", true, now), /No existe/);
});

test("removeNote y restoreNote son inversos", () => {
  const n = makeNote({ text: "Idea" }, { id: "n-1", now });
  const r = removeNote({ version: 1, notes: [n] }, "n-1");
  assert.deepEqual(r.doc.notes, []);
  assert.deepEqual(r.removed, n);
  assert.deepEqual(restoreNote(r.doc, n).notes, [n]);
  assert.throws(() => restoreNote({ version: 1, notes: [n] }, n), /ya existe/);
  assert.throws(() => removeNote({ version: 1, notes: [] }, "n-1"), /No existe/);
});

test("visibleNotes: abiertas de días anteriores siguen; hecha hoy se ve, hecha ayer no", () => {
  const notes = [
    { id: "nueva", text: "Nueva", project: null, createdAt: "2026-11-22T12:00:00Z", updatedAt: "2026-11-22T12:00:00Z", doneAt: null },
    { id: "vieja", text: "Vieja", project: "Kiosko", createdAt: "2026-11-02T12:00:00Z", updatedAt: "2026-11-02T12:00:00Z", doneAt: null },
    { id: "hecha-hoy", text: "Hecha hoy", project: null, createdAt: "2026-11-10T12:00:00Z", updatedAt: "2026-11-23T13:00:00Z", doneAt: "2026-11-23T13:00:00Z" },
    // 23:30 del 22 en Argentina (02:30 UTC del 23): para Argentina fue ayer.
    { id: "hecha-ayer", text: "Hecha ayer", project: null, createdAt: "2026-11-05T12:00:00Z", updatedAt: "2026-11-23T02:30:00Z", doneAt: "2026-11-23T02:30:00Z" },
  ];
  const v = visibleNotes({ version: 1, notes }, now);
  assert.deepEqual(v.map((n) => n.id), ["vieja", "hecha-hoy", "nueva"], "la más vieja primero, la hecha hoy en su lugar");
  // Al día siguiente la hecha hoy desaparece y la abierta sigue.
  const tomorrow = new Date("2026-11-24T12:00:00Z");
  assert.deepEqual(visibleNotes({ version: 1, notes }, tomorrow).map((n) => n.id), ["vieja", "nueva"]);
  assert.deepEqual(visibleNotes(null, now), []);
});

test("noteAgeLabel cuenta días en hora Argentina y pasa a fecha si es vieja", () => {
  const at = (iso) => ({ createdAt: iso });
  assert.equal(noteAgeLabel(at("2026-11-23T11:00:00Z"), now), "desde hoy");
  // 22:00 del 22 en Argentina: ayer, aunque en UTC ya es 23.
  assert.equal(noteAgeLabel(at("2026-11-23T01:00:00Z"), now), "desde ayer");
  assert.equal(noteAgeLabel(at("2026-11-18T12:00:00Z"), now), "desde hace 5 días");
  assert.equal(noteAgeLabel(at("2026-11-10T12:00:00Z"), now), "desde hace 13 días");
  assert.equal(noteAgeLabel(at("2026-11-02T12:00:00Z"), now), "desde el 2/11");
});

test("openNotesPrompt lista solo las abiertas con id y proyecto, compactas", () => {
  const notes = [
    { id: "n-a", text: "Taxes por producto", project: "Kiosko", createdAt: "2026-11-02T12:00:00Z", updatedAt: "2026-11-02T12:00:00Z", doneAt: null },
    { id: "n-b", text: "x".repeat(400), project: null, createdAt: "2026-11-03T12:00:00Z", updatedAt: "2026-11-03T12:00:00Z", doneAt: null },
    { id: "n-c", text: "Ya hecha", project: null, createdAt: "2026-11-04T12:00:00Z", updatedAt: "2026-11-04T12:00:00Z", doneAt: "2026-11-20T12:00:00Z" },
  ];
  const p = openNotesPrompt({ version: 1, notes });
  assert.match(p, /n-a \[Kiosko\]: Taxes por producto/);
  assert.match(p, /n-b: x+/);
  assert.ok(!p.includes("n-c"), "las hechas no van");
  assert.ok(p.split("\n").every((l) => l.length <= 240), "cada línea es corta");
  assert.equal(openNotesPrompt({ version: 1, notes: [notes[2]] }), "");
  assert.equal(openNotesPrompt(null), "");
});
