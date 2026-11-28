import "./helpers/profile.mjs";
// Mejoras para proponer (panel Mi día): una nota larga se corta prolija a 2 líneas con
// "Ver más / Menos", y la tarjeta queda entera, con margen abajo.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import * as H from "../public/hoy.js";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const app = readFileSync(path.join(ROOT, "public", "app.js"), "utf8").replace(/\r\n/g, "\n");
const css = readFileSync(path.join(ROOT, "public", "app.css"), "utf8").replace(/\r\n/g, "\n");

function pick(name) {
  const m = new RegExp(`\\n(function ${name}\\(.*?\\n})\\n`, "s").exec(app);
  assert.ok(m, `public/app.js tiene ${name}`);
  return m[1];
}

const LONG = "Peluqueria: el detalle de una cita con garantía de tarjeta dice 'Pay at the salon' y no muestra la tarjeta retenida. El service tiene que mandar la garantía y la app mostrar 'Card on file'.";

test("isLongNote: corta lo que no entra en 2 líneas del panel", () => {
  assert.equal(H.isLongNote("Sumar el chip de estado"), false);
  assert.equal(H.isLongNote(""), false);
  assert.equal(H.isLongNote(null), false);
  assert.equal(H.isLongNote("x".repeat(80)), false);
  assert.equal(H.isLongNote("x".repeat(81)), true);
  assert.equal(H.isLongNote("a\nb"), false);
  assert.equal(H.isLongNote("a\nb\nc"), true);
  assert.equal(H.isLongNote(LONG), true);
});

function render(notes, open = new Set()) {
  const esc = (s) => String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/"/g, "&quot;");
  const chip = (_t, label) => `<span class="lg-chip">${label}</span>`;
  const btn = (label, o = {}) => `<button type="button" class="lg-btn lg-btn-${o.variant || "glass"}" data-size="${o.size || ""}" ${o.attrs || ""}>${label}</button>`;
  const NOTES = { visibleNotes: (d) => d.notes, noteAgeLabel: () => "desde ayer" };
  const S = { notes: { notes }, hoy: { noteFull: open } };
  return new Function("NOTES", "S", "esc", "chip", "H", "btn", `${pick("notesHtml")}\nreturn notesHtml();`)(NOTES, S, esc, chip, H, btn);
}

test("notesHtml: la nota larga sale cortada con Ver más; la corta, entera y también con Ver más", () => {
  const html = render([{ id: "n1", text: LONG }, { id: "n2", text: "Corta" }]);
  assert.match(html, /<span class="sm note-text" id="note-t-n1" data-clamp="true">/);
  assert.match(html, /<button type="button" class="more" data-note-full="n1" aria-expanded="false" aria-controls="note-t-n1">Ver más<\/button>/);
  assert.match(html, /class="note-meta"/);
  assert.match(html, /<button type="button" class="more" data-note-full="n2" aria-expanded="false" aria-controls="note-t-n2">Ver más<\/button>/);
  assert.match(html, /<span class="sm note-text" id="note-t-n2">Corta/);
});

test("notesHtml: la nota abierta (corta o larga) trae Proponer y Hecha; cerrada y hecha hoy, no", () => {
  const html = render([{ id: "n1", text: LONG }, { id: "n2", text: "Corta" }, { id: "n3", text: "Hecha", doneAt: "2026-11-28T10:00:00Z" }], new Set(["n1", "n2", "n3"]));
  assert.match(html, /<div class="row note-acts">[^]*data-note-propose="n1"[^]*data-note-done="n1"/);
  assert.match(html, /data-note-propose="n2"[^]*data-note-done="n2"/);
  assert.match(html, />Proponer<\/button>/);
  assert.match(html, />Hecha<\/button>/);
  assert.match(html, /data-note-full="n2" aria-expanded="true" aria-controls="note-t-n2">Menos/);
  assert.doesNotMatch(html, /data-note-(propose|done|full)="n3"/);
  assert.match(html, /Hecha hoy/);
  const cerrada = render([{ id: "n1", text: LONG }, { id: "n2", text: "Corta" }]);
  assert.doesNotMatch(cerrada, /note-acts|data-note-propose|data-note-done/);
});

test("notesHtml: abierta se ve entera con Ver menos; varias abiertas a la vez", () => {
  const html = render([{ id: "n1", text: LONG }, { id: "n3", text: LONG }], new Set(["n1", "n3"]));
  assert.doesNotMatch(html, /data-clamp/);
  assert.match(html, /data-note-full="n1" aria-expanded="true" aria-controls="note-t-n1">Menos/);
  assert.match(html, /data-note-full="n3" aria-expanded="true" aria-controls="note-t-n3">Menos/);
});

test("app.js: el botón abre y cierra la nota y repinta Mi día", () => {
  assert.match(app, /noteFull: new Set\(\)/);
  assert.match(app, /closest\("\[data-note-full\]"\)/);
  assert.match(app, /S\.hoy\.noteFull\.(has|delete|add)\(/);
  assert.ok(/"data-note-full"/.test(pick("paintDay")), "paintDay devuelve el foco al Ver más");
  assert.match(pick("paintDay"), /trimNoteMore\(slot\)/);
});

test("trimNoteMore: si la nota entra en 2 líneas, saca solo el corte; el botón se queda para abrir las acciones", () => {
  const trimNoteMore = new Function(`${pick("trimNoteMore")}\nreturn trimNoteMore;`)();
  const mk = (sh, ch) => {
    const btn = { removed: false, remove() { this.removed = true; } };
    const t = { scrollHeight: sh, clientHeight: ch, clamp: true, removeAttribute(a) { if (a === "data-clamp") this.clamp = false; }, parentElement: { querySelector: () => btn } };
    return { t, btn };
  };
  const fits = mk(60, 60), cut = mk(120, 60);
  trimNoteMore({ querySelectorAll: () => [fits.t, cut.t] });
  assert.equal(fits.t.clamp, false);
  assert.equal(fits.btn.removed, false);
  assert.equal(cut.t.clamp, true);
  assert.equal(cut.btn.removed, false);
});

test("css: corte a 2 líneas y la última tarjeta no queda pegada al borde del panel", () => {
  assert.match(css, /\.note-text\[data-clamp="true"\] \{[^}]*-webkit-line-clamp: 2;[^}]*overflow: hidden;/);
  assert.match(css, /\.day-scroll \{[^}]*padding: 14px 12px 28px/);
  assert.doesNotMatch(css, /\.note \.more \{/);
});

test("app.js: Proponer escribe en el cuadro sin mandar y Hecha manda note.done con Deshacer", () => {
  assert.match(app, /closest\("\[data-note-propose\]"\)/);
  assert.match(app, /closest\("\[data-note-done\]"\)/);
  assert.match(app, /Proponé esta mejora: /);
  const run = pick("noteDone");
  assert.match(run, /type: "note\.done"/);
  assert.match(run, /done: true/);
  assert.match(run, /noteFull\.delete\(/);
  assert.match(run, /Marcada como hecha/);
  assert.match(run, /palUndo\(/);
  assert.match(run, /"danger"/);
  assert.match(pick("noteProposeDraft"), /\n/);
});

test("noteProposeDraft: reemplaza si el cuadro está vacío; si no, agrega en una línea nueva", () => {
  const f = new Function(`${pick("noteProposeDraft")}\nreturn noteProposeDraft;`)();
  assert.equal(f("", "filtro"), "Proponé esta mejora: filtro");
  assert.equal(f("  \n ", "filtro"), "Proponé esta mejora: filtro");
  assert.equal(f("Hola", "filtro"), "Hola\nProponé esta mejora: filtro");
  // Los espacios y saltos se juntan en uno; las letras "s" del texto quedan intactas.
  assert.equal(f("", "Sumar estados\n  nuevos"), "Proponé esta mejora: Sumar estados nuevos");
  assert.equal(f("Hola es  \n", "x"), "Hola es\nProponé esta mejora: x");
});

test("css: las acciones de la nota llevan separación", () => {
  assert.match(css, /\.notes-col \.note-acts \{[^}]*gap: 6px;/);
});
