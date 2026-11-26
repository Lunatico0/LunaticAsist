import "./helpers/profile.mjs";
// Seguimientos (data/followups.json): "avisame si Beto no contesta en 2 horas". Se cierran solos
// con un mensaje de esa persona y, al vencer, son una tarjeta de Te necesitan. Todo por reloj,
// sin tokens. Data temporal propia.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

const DATA = mkdtempSync(path.join(tmpdir(), "asis-followups-"));
process.env.ASISTENTE_DATA = DATA; // antes de importar store.mjs: fija DATA_DIR
const F = await import("../lib/followups.mjs");
const { applyAction } = await import("../lib/actions-io.mjs");
const { normalizeQueueItem, validateQueue } = await import("../lib/queue.mjs");
const { saveSyncDoc } = await import("../lib/sync.mjs");

const file = path.join(DATA, "followups.json");
const saved = () => JSON.parse(readFileSync(file, "utf8"));
const now = new Date("2026-11-26T15:00:00.000Z");
const at = (min) => new Date(now.getTime() + min * 60000);

test("addFollowup: con quién, sobre qué, desde y hasta cuándo; por defecto 2 horas", () => {
  const r = F.addFollowup(F.EMPTY_FOLLOWUPS, { who: " Beto  Núñez ", about: "El presupuesto de diciembre" }, { id: "f-1", now });
  assert.deepEqual(r.item, { id: "f-1", who: "Beto Núñez", about: "El presupuesto de diciembre", since: now.toISOString(), until: at(120).toISOString(), status: "open", source: "chat" });
  assert.deepEqual(r.doc, { version: 1, items: [r.item] });
  assert.equal(F.validateFollowups(r.doc).ok, true, F.validateFollowups(r.doc).errors.join("; "));
  const m = F.addFollowup(r.doc, { who: "Ana", about: "La demo", minutes: 30, source: "inbox:teams-9" }, { id: "f-2", now });
  assert.equal(m.item.until, at(30).toISOString());
  assert.equal(m.item.source, "inbox:teams-9");
  assert.equal(m.doc.items.length, 2);
});

test("addFollowup valida who, about y minutes", () => {
  assert.throws(() => F.addFollowup(null, { who: "", about: "x" }, { id: "f-1", now }), /quién/);
  assert.throws(() => F.addFollowup(null, { who: "Beto", about: " " }, { id: "f-1", now }), /sobre qué/);
  for (const minutes of [0, -5, 1.5, 10081, "120"]) assert.throws(() => F.addFollowup(null, { who: "Beto", about: "x", minutes }, { id: "f-1", now }), /minutos/, String(minutes));
  const doc = F.addFollowup(null, { who: "Beto", about: "x" }, { id: "f-1", now }).doc;
  assert.throws(() => F.addFollowup(doc, { who: "Ana", about: "y" }, { id: "f-1", now }), /repetido/);
});

test("samePerson: mismo nombre normalizado o uno contenido en el otro por palabras enteras", () => {
  assert.equal(F.samePerson("Beto Núñez", "beto nunez"), true);
  assert.equal(F.samePerson("Beto", "Beto Núñez"), true);
  assert.equal(F.samePerson("Beto Núñez", "Beto"), true);
  assert.equal(F.samePerson("Beto", "Roberto Díaz"), false, "palabra entera, no un pedazo");
  assert.equal(F.samePerson("Ana", "Beto"), false);
  assert.equal(F.samePerson("", "Beto"), false);
  assert.equal(F.samePerson("Beto", null), false);
});

test("closeOnMessage: un mensaje de esa persona, posterior al seguimiento, lo cierra", () => {
  let doc = F.addFollowup(null, { who: "Beto", about: "x" }, { id: "f-1", now }).doc;
  doc = F.addFollowup(doc, { who: "Ana", about: "y" }, { id: "f-2", now }).doc;
  const before = F.closeOnMessage(doc, { from: "Beto Núñez", at: at(-5).toISOString() });
  assert.deepEqual(before.closed, [], "un mensaje de antes no cuenta");
  assert.equal(before.doc, doc, "sin cambios: el mismo documento");
  const r = F.closeOnMessage(doc, { from: "Beto Núñez", at: at(10).toISOString() });
  assert.deepEqual(r.closed.map((f) => f.id), ["f-1"]);
  assert.deepEqual(r.doc.items.map((f) => [f.id, f.status]), [["f-1", "answered"], ["f-2", "open"]]);
  assert.deepEqual(F.closeOnMessage(r.doc, { from: "Beto", at: at(20).toISOString() }).closed, [], "uno cerrado no se vuelve a cerrar");
});

test("closeOnMessage: un seguimiento ya vencido queda como está (su tarjeta ya está en Te necesitan)", () => {
  const doc = F.markOverdue(F.addFollowup(null, { who: "Beto", about: "x" }, { id: "f-1", now }).doc, ["f-1"]);
  assert.equal(doc.items[0].status, "overdue");
  assert.deepEqual(F.closeOnMessage(doc, { from: "Beto", at: at(200).toISOString() }).closed, []);
});

test("dueFollowups: vencen los abiertos cuyo until ya pasó, por reloj local", () => {
  let doc = F.addFollowup(null, { who: "Beto", about: "x", minutes: 60 }, { id: "f-1", now }).doc;
  doc = F.addFollowup(doc, { who: "Ana", about: "y", minutes: 180 }, { id: "f-2", now }).doc;
  assert.deepEqual(F.dueFollowups(doc, at(59)), []);
  assert.deepEqual(F.dueFollowups(doc, at(60)).map((f) => f.id), ["f-1"], "justo al vencer");
  assert.deepEqual(F.dueFollowups(doc, at(181)).map((f) => f.id), ["f-1", "f-2"]);
  const closed = F.closeOnMessage(doc, { from: "Beto", at: at(5).toISOString() }).doc;
  assert.deepEqual(F.dueFollowups(closed, at(181)).map((f) => f.id), ["f-2"], "el que contestó no vence");
  assert.deepEqual(F.dueFollowups(F.markOverdue(doc, ["f-1"]), at(181)).map((f) => f.id), ["f-2"], "el vencido no vence dos veces");
});

test("followupCard: la tarjeta vencida es un ítem válido de la cola (kind followup)", () => {
  const f = F.addFollowup(null, { who: "Beto", about: "El presupuesto de diciembre" }, { id: "f-1", now }).item;
  const input = F.followupCard(f);
  assert.equal(input.kind, "followup");
  assert.equal(input.from, "Beto");
  assert.equal(input.title, "Sin respuesta de Beto");
  assert.equal(input.text, "El presupuesto de diciembre");
  assert.match(input.detail, /^Esperabas respuesta desde las \d{2}:\d{2}\.$/);
  const item = normalizeQueueItem(input, { id: "q-1", now: at(120) });
  assert.equal(item.kind, "followup");
  assert.equal(validateQueue({ version: 1, items: [item] }).ok, true);
});

test("removeFollowup saca uno por id (el deshacer de followup.add)", () => {
  const doc = F.addFollowup(null, { who: "Beto", about: "x" }, { id: "f-1", now }).doc;
  const r = F.removeFollowup(doc, "f-1");
  assert.deepEqual(r.doc.items, []);
  assert.equal(r.removed.id, "f-1");
  assert.throws(() => F.removeFollowup(doc, "nada"), /No existe/);
});

test("validateFollowups rechaza estados y fechas inválidos", () => {
  const ok = F.addFollowup(null, { who: "Beto", about: "x" }, { id: "f-1", now }).doc;
  assert.equal(F.validateFollowups({ ...ok, items: [{ ...ok.items[0], status: "raro" }] }).ok, false);
  assert.equal(F.validateFollowups({ ...ok, items: [{ ...ok.items[0], until: "mañana" }] }).ok, false);
  assert.equal(F.validateFollowups({ ...ok, items: [ok.items[0], ok.items[0]] }).ok, false, "id repetido");
  assert.equal(F.validateFollowups({ version: 1 }).ok, false);
});

test("followup.add por applyAction se guarda en followups.json y se deshace", async () => {
  const a = await applyAction({ type: "followup.add", who: "Beto", about: "El presupuesto", minutes: 90 });
  assert.equal(a.ok, true, a.error);
  const doc = saved();
  assert.equal(doc.items.length, 1);
  const f = doc.items[0];
  assert.match(f.id, /^f-[0-9a-f]{8}$/);
  assert.equal(f.status, "open");
  assert.equal(f.source, "chat");
  assert.equal(Date.parse(f.until) - Date.parse(f.since), 90 * 60000);
  assert.deepEqual(a.undo, { type: "followup.remove", id: f.id });
  assert.match(a.summary, /Beto/);
  const u = await applyAction(a.undo, { internal: true });
  assert.equal(u.ok, true, u.error);
  assert.deepEqual(saved().items, []);
  const bad = await applyAction({ type: "followup.add", who: "Beto" }, { log: () => {} });
  assert.equal(bad.ok, false);
});

test("closeFollowupsFor cierra en el archivo los abiertos de quien escribió", async () => {
  writeFileSync(file, JSON.stringify(F.addFollowup(null, { who: "Beto", about: "x" }, { id: "f-1", now }).doc));
  assert.deepEqual(await F.closeFollowupsFor([{ from: "Ana", at: at(5).toISOString() }]), []);
  const closed = await F.closeFollowupsFor([{ from: "Beto Núñez", at: at(5).toISOString() }]);
  assert.deepEqual(closed.map((f) => f.id), ["f-1"]);
  assert.equal(saved().items[0].status, "answered");
});

test("el sync de menciones cierra el seguimiento si trae un mensaje de esa persona", async () => {
  writeFileSync(file, JSON.stringify(F.addFollowup(null, { who: "Beto", about: "x" }, { id: "f-1", now }).doc));
  writeFileSync(path.join(DATA, "inbox.json"), JSON.stringify({ version: 1, items: [] }));
  const msg = (id, date) => ({ id, from: "Beto Núñez", where: "Acme", date, text: "Listo el presupuesto", status: "pendiente", link: null, draft: "" });
  await saveSyncDoc("inbox", { items: [msg("1", at(-30).toISOString())] }, at(60));
  assert.equal(saved().items[0].status, "open", "uno de antes del seguimiento no lo cierra");
  await saveSyncDoc("inbox", { items: [msg("1", at(-30).toISOString()), msg("2", at(30).toISOString())] }, at(60));
  assert.equal(saved().items[0].status, "answered");
});
