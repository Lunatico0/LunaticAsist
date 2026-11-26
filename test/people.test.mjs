import "./helpers/profile.mjs";
// Mails de las personas (data/people.json): nombre normalizado -> mail. Los llena el sync de
// menciones (search_people, una vez por persona) y los usa el link 1:1 de Teams. Data temporal.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, writeFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

const DATA = mkdtempSync(path.join(tmpdir(), "asis-people-"));
process.env.ASISTENTE_DATA = DATA; // antes de importar store.mjs: fija DATA_DIR
const P = await import("../lib/people.mjs");

const file = path.join(DATA, "people.json");

test("personKey normaliza como importance: sin acentos, minúsculas y espacios colapsados", () => {
  assert.equal(P.personKey("  Ána   TÓRRES "), "ana torres");
  assert.equal(P.personKey("Beto Núñez"), "beto nunez");
  assert.equal(P.personKey(""), "");
});

test("mergePeople guarda nombre normalizado -> mail, ignora mails inválidos y avisa si cambió", () => {
  const a = P.mergePeople(P.EMPTY_PEOPLE, [{ name: "Ána Torres", email: "Ana@Acme.example" }, { name: "Beto", email: "no-es-mail" }, { name: "", email: "x@acme.example" }, { name: "Caro", email: null }]);
  assert.equal(a.changed, true);
  assert.deepEqual(a.doc, { version: 1, people: { "ana torres": "Ana@Acme.example" } });
  const same = P.mergePeople(a.doc, [{ name: "ANA TORRES", email: "Ana@Acme.example" }]);
  assert.equal(same.changed, false, "mismo mail: no hay que escribir");
  const upd = P.mergePeople(a.doc, [{ name: "Ana Torres", email: "ana.torres@acme.example" }]);
  assert.equal(upd.doc.people["ana torres"], "ana.torres@acme.example", "un mail nuevo reemplaza al viejo");
  assert.equal(P.validatePeople(upd.doc).ok, true);
});

test("emailFor busca por nombre normalizado; sin dato devuelve null", () => {
  const doc = { version: 1, people: { "ana torres": "ana@acme.example" } };
  assert.equal(P.emailFor(doc, "Ána  Torres"), "ana@acme.example");
  assert.equal(P.emailFor(doc, "Beto"), null);
  assert.equal(P.emailFor(null, "Ana Torres"), null);
  assert.deepEqual(P.knownPeople(doc), ["ana torres"]);
});

test("validatePeople rechaza claves sin normalizar y mails inválidos", () => {
  assert.equal(P.validatePeople({ version: 1, people: {} }).ok, true);
  assert.equal(P.validatePeople({ version: 1, people: { "Ana Torres": "ana@acme.example" } }).ok, false);
  assert.equal(P.validatePeople({ version: 1, people: { "ana torres": "ana" } }).ok, false);
  assert.equal(P.validatePeople({ version: 2, people: {} }).ok, false);
  assert.equal(P.validatePeople([]).ok, false);
});

test("readPeople y savePeople: sin archivo es vacío; guarda solo si cambió", async () => {
  assert.equal(existsSync(file), false);
  assert.deepEqual(await P.readPeople(), { version: 1, people: {} });
  const r = await P.savePeople([{ name: "Ana Torres", email: "ana@acme.example" }]);
  assert.equal(r.changed, true);
  assert.deepEqual(JSON.parse(readFileSync(file, "utf8")), { version: 1, people: { "ana torres": "ana@acme.example" } });
  writeFileSync(file, JSON.stringify({ version: 1, people: { "ana torres": "ana@acme.example", "beto": "beto@acme.example" } }));
  const again = await P.savePeople([{ name: "Ana Torres", email: "ana@acme.example" }]);
  assert.equal(again.changed, false);
  assert.deepEqual(Object.keys((await P.readPeople()).people), ["ana torres", "beto"], "no pisa lo que ya estaba");
});

test("el sync de menciones guarda en people.json los mails que trajo", async () => {
  const { saveSyncDoc } = await import("../lib/sync.mjs");
  writeFileSync(file, JSON.stringify({ version: 1, people: { "beto": "beto@acme.example" } }));
  const msg = (id, from, email) => ({ id, from, where: from, date: "2026-11-18T14:00:00Z", text: "x", status: "pendiente", link: null, draft: "", email, chatType: "oneOnOne" });
  const r = await saveSyncDoc("inbox", { items: [msg("1", "Caro Díaz", "caro@acme.example"), msg("2", "Beto", null)] }, new Date("2026-11-18T15:00:00Z"));
  assert.equal(r.ok, true, (r.errors || []).join("; "));
  assert.deepEqual(JSON.parse(readFileSync(file, "utf8")).people, { "beto": "beto@acme.example", "caro diaz": "caro@acme.example" });
  const inbox = JSON.parse(readFileSync(path.join(DATA, "inbox.json"), "utf8"));
  assert.equal(inbox.items.find((i) => i.id === "teams-2").email, "beto@acme.example", "el conocido sale de people.json");
});

test("findPerson: clave exacta o un solo nombre que coincide por prefijos; varios, ambiguo; nada, null (nunca inventa un mail)", () => {
  const doc = { version: 1, people: { "ana gomez": "ana@acme.example", "ana lopez": "al@acme.example", "bruno diaz": "bruno@acme.example" } };
  assert.deepEqual(P.findPerson(doc, "Ána Gómez"), { key: "ana gomez", email: "ana@acme.example" });
  assert.deepEqual(P.findPerson(doc, "Bruno"), { key: "bruno diaz", email: "bruno@acme.example" });
  assert.deepEqual(P.findPerson(doc, "bru di"), { key: "bruno diaz", email: "bruno@acme.example" });
  assert.deepEqual(P.findPerson(doc, "Ana"), { ambiguous: ["ana gomez", "ana lopez"] });
  assert.equal(P.findPerson(doc, "Zoe Ruiz"), null);
  assert.equal(P.findPerson(doc, ""), null);
  assert.equal(P.findPerson(null, "Ana"), null);
});
