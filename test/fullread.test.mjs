import "./helpers/profile.mjs";
import { test } from "node:test";
import assert from "node:assert/strict";
import { FULLREAD_SCHEMA, fullReadPrompt, fullReadTools } from "../lib/fullread.mjs";

test("el pedido de 'leer completo' busca por remitente y hora y no manda nada", () => {
  const p = fullReadPrompt({ id: "wpn-910", title: "Kiosko", body: "Sofia Ruiz: Te paso lo que hablamos...", at: "2026-11-18T13:05:00.000Z", sender: "Sofia Ruiz", chat: "Kiosko" });
  assert.match(p, /chat_message_search/);
  assert.match(p, /read_resource/);
  assert.match(p, /Sofia Ruiz/);
  assert.match(p, /2026-11-18T13:05:00.000Z/);
  assert.match(p, /10:05/, "también en hora Argentina");
  assert.match(p, /No mandes/);
  assert.doesNotMatch(p, /[\u2013\u2014]/);
});

test("esquema: found, text, sender, chat, link", () => {
  assert.deepEqual(FULLREAD_SCHEMA.required, ["found", "text"]);
  assert.deepEqual(Object.keys(FULLREAD_SCHEMA.properties).sort(), ["chat", "found", "link", "sender", "text"]);
});

test("solo herramientas de lectura del MCP de Microsoft 365", () => {
  assert.deepEqual(fullReadTools(), ["mcp__claude_ai_Microsoft_365__chat_message_search", "mcp__claude_ai_Microsoft_365__read_resource"]);
});
