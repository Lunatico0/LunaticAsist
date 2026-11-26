import "./helpers/profile.mjs";
// Cache de lectura de las conversaciones (lib/store.mjs): el costo del día, la lista del chat y la
// cola leen todas las conversaciones; un archivo que no cambió no se vuelve a leer ni a parsear.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

process.env.ASISTENTE_DATA = mkdtempSync(path.join(tmpdir(), "asis-convcache-"));
const store = await import("../lib/store.mjs");
const { saveConversation, allConversations, listConversations, trashConversation, CHAT_DIR } = store;

const conv = (id, text) => ({ id, title: `Conv ${id}`, createdAt: "2026-11-18T10:00:00.000Z", messages: [{ id: "m-1", role: "user", content: text, ts: "2026-11-18T10:01:00.000Z" }] });
const byId = (list) => Object.fromEntries(list.map((c) => [c.id, c]));

test("allConversations: una conversación que no cambió no se vuelve a parsear (mismo objeto)", async () => {
  await saveConversation(conv("acme0001", "Hola Ana Torres"));
  await saveConversation(conv("kiosko01", "Hola Juan Perez"));
  const a = byId(await allConversations());
  const b = byId(await allConversations());
  assert.equal(a.acme0001.messages[0].content, "Hola Ana Torres");
  assert.equal(b.acme0001, a.acme0001, "sin cambios: sale de la cache");
  assert.equal(b.kiosko01, a.kiosko01);
  assert.ok(Object.isFrozen(a.acme0001) && Object.isFrozen(a.acme0001.messages[0]), "de solo lectura");
});

test("allConversations: lo que se guarda o cambia en el disco se vuelve a leer", async () => {
  const a = byId(await allConversations());
  await saveConversation(conv("acme0001", "Cambió con saveConversation"));
  const b = byId(await allConversations());
  assert.notEqual(b.acme0001, a.acme0001);
  assert.equal(b.acme0001.messages[0].content, "Cambió con saveConversation");
  assert.equal(b.kiosko01, a.kiosko01, "la otra sigue en cache");
  // Otro proceso que escribe el archivo directo (sin pasar por el store).
  writeFileSync(path.join(CHAT_DIR, "kiosko01.json"), JSON.stringify(conv("kiosko01", "Escrito por afuera, más largo")));
  const c = byId(await allConversations());
  assert.equal(c.kiosko01.messages[0].content, "Escrito por afuera, más largo");
});

test("allConversations y listConversations: una conversación borrada sale de la lista", async () => {
  await trashConversation("kiosko01", new Date("2026-11-18T12:00:00Z"));
  assert.deepEqual((await allConversations()).map((c) => c.id), ["acme0001"]);
  const list = await listConversations();
  assert.deepEqual(list, [{ id: "acme0001", title: "Conv acme0001", createdAt: "2026-11-18T10:00:00.000Z", updatedAt: "2026-11-18T10:01:00.000Z", count: 1 }]);
});
