import "./helpers/profile.mjs";
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

process.env.ASISTENTE_DATA = mkdtempSync(path.join(tmpdir(), "asis-chat-"));
const store = await import("../lib/store.mjs");
const { saveConversation, listConversations, getConversation, trashConversation, restoreConversation, purgeTrash, CHAT_DIR } = store;

const conv = (id) => ({ id, title: `Conv ${id}`, createdAt: "2026-11-18T10:00:00.000Z", claudeSessionId: "11111111-1111-4111-8111-111111111111", claudeStarted: true, messages: [] });

test("trashConversation saca la conversación de la lista y del disco de chats", async () => {
  await saveConversation(conv("aaaaaaaa"));
  await saveConversation(conv("bbbbbbbb"));
  const r = await trashConversation("aaaaaaaa", new Date("2026-11-18T12:00:00Z"));
  assert.equal(r.ok, true);
  assert.deepEqual((await listConversations()).map((c) => c.id), ["bbbbbbbb"]);
  assert.equal(await getConversation("aaaaaaaa"), null, "ya no se puede abrir ni usar su sesión de Claude");
  assert.equal(existsSync(path.join(CHAT_DIR, "aaaaaaaa.json")), false);
});

test("restoreConversation la devuelve igual (Deshacer)", async () => {
  const r = await restoreConversation("aaaaaaaa");
  assert.equal(r.ok, true);
  const c = await getConversation("aaaaaaaa");
  assert.equal(c.title, "Conv aaaaaaaa");
  assert.equal(c.claudeSessionId, "11111111-1111-4111-8111-111111111111");
  assert.equal((await restoreConversation("aaaaaaaa")).ok, false, "dos veces no");
});

test("purgeTrash borra del todo lo que pasó la ventana de deshacer", async () => {
  await trashConversation("aaaaaaaa", new Date("2026-11-18T12:00:00Z"));
  assert.equal(await purgeTrash(new Date("2026-11-18T12:01:00Z"), 120000), 0, "todavía se puede deshacer");
  assert.equal(await purgeTrash(new Date("2026-11-18T12:03:00Z"), 120000), 1);
  assert.equal((await restoreConversation("aaaaaaaa")).ok, false);
});

test("ids inválidos no tocan nada", async () => {
  assert.equal((await trashConversation("../settings")).ok, false);
  assert.equal((await trashConversation("noexiste")).ok, false);
});
