import "./helpers/profile.mjs";
// La consulta rápida (/teams, /hoy) entra como contexto compacto SOLO en el turno siguiente del
// vivo, y solo si arranca dentro de los 10 minutos. Después del turno o al vencer, se descarta.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

process.env.ASISTENTE_DATA = mkdtempSync(path.join(tmpdir(), "asis-quick-"));
const { getConversation, updateConversation } = await import("../lib/store.mjs");
const chat = await import("../lib/chat.mjs");

const settings = { provider: "claude", autoFallback: false };
const noop = () => {};

function fakeLive() {
  const prompts = [];
  chat.setLiveRunner(async () => ({
    run: ({ prompt }) => {
      prompts.push(prompt);
      return { promise: Promise.resolve({ live: true, code: 0, limited: false, stderr: "", timedOut: false, cancelled: false, result: { ok: true, text: "Mi señor, listo.", cost: 0.01 } }), cancel: noop };
    },
  }));
  return prompts;
}

const NOW = new Date("2026-11-23T13:00:00Z");
const QUICK = "[Consulta rápida (/teams) de hace 2 min, por si Ana sigue el tema: Juan pidió el build.]";

test("buildTurnPrompt: la consulta rápida va DESPUÉS de la línea del arranque y antes de las respuestas y el mensaje", () => {
  const lines = chat.buildTurnPrompt({ now: NOW, convId: "c1", text: "hola", dayStart: true, quick: QUICK, pending: [{ from: "s", content: "r" }] }).split("\n");
  assert.equal(lines[1], chat.DAY_START_LINE);
  assert.equal(lines[2], QUICK);
  assert.match(lines[3], /^\[Respuestas de sesiones/);
  assert.equal(lines.at(-1), "hola");
  const noDay = chat.buildTurnPrompt({ now: NOW, convId: "c1", text: "hola", quick: QUICK }).split("\n");
  assert.equal(noDay[1], QUICK);
  assert.doesNotMatch(chat.buildTurnPrompt({ now: NOW, convId: "c1", text: "hola" }), /Consulta rápida/);
});

test("sendChat: una consulta rápida reciente entra en el turno siguiente y después se descarta", async () => {
  const conv = await chat.newConversation();
  await updateConversation(conv.id, (c) => { c.quickPending = { command: "teams", text: "Juan pidió el build de Kiosko.", at: new Date(Date.now() - 2 * 60000).toISOString() }; });
  let prompts = fakeLive();
  await chat.sendChat({ convId: conv.id, text: "¿y qué le contesto?", settings, send: noop });
  assert.match(prompts[0], /\[Consulta rápida \(\/teams\) de hace 2 min.*Juan pidió el build de Kiosko\.\]/);
  assert.equal((await getConversation(conv.id)).quickPending, undefined, "consumida");
  prompts = fakeLive();
  await chat.sendChat({ convId: conv.id, text: "otra", settings, send: noop });
  assert.doesNotMatch(prompts[0], /Consulta rápida/, "solo el turno siguiente");
});

test("sendChat: una consulta rápida vencida no entra y se descarta igual", async () => {
  const conv = await chat.newConversation();
  await updateConversation(conv.id, (c) => { c.quickPending = { command: "hoy", text: "Plan de hoy.", at: new Date(Date.now() - 11 * 60000).toISOString() }; });
  const prompts = fakeLive();
  await chat.sendChat({ convId: conv.id, text: "hola", settings, send: noop });
  assert.doesNotMatch(prompts[0], /Consulta rápida/);
  assert.equal((await getConversation(conv.id)).quickPending, undefined);
});
