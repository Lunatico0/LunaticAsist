import "./helpers/profile.mjs";
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

process.env.ASISTENTE_DATA = mkdtempSync(path.join(tmpdir(), "asis-models-"));
const { modelFor, effectiveModel, MODEL_JOBS, RECOMMENDED_MODELS } = await import("../lib/models.mjs");
const { saveSettings, getSettings } = await import("../lib/store.mjs");
const { savingState, backgroundSettings } = await import("../lib/usage.mjs");

test("MODEL_JOBS y RECOMMENDED_MODELS: un recomendado por cada trabajo", () => {
  assert.deepEqual(MODEL_JOBS, ["chat", "wake", "sync", "brief", "debrief", "weekly"]);
  for (const job of MODEL_JOBS) assert.equal(typeof RECOMMENDED_MODELS[job], "string", job);
  assert.equal(RECOMMENDED_MODELS.chat, "sonnet");
  assert.equal(RECOMMENDED_MODELS.wake, "haiku");
  assert.equal(RECOMMENDED_MODELS.sync, "haiku");
  assert.equal(RECOMMENDED_MODELS.brief, "sonnet");
  assert.equal(RECOMMENDED_MODELS.debrief, "sonnet");
  assert.equal(RECOMMENDED_MODELS.weekly, "sonnet");
});

test("modelFor: sin nada guardado devuelve el recomendado de ese trabajo", () => {
  assert.equal(modelFor({}, "chat"), "sonnet");
  assert.equal(modelFor(null, "sync"), "haiku");
  assert.equal(modelFor({ models: {} }, "weekly"), "sonnet");
});

test("modelFor: el ajuste viejo guardado (claudeModel, syncModel, wakeModel) gana al recomendado", () => {
  assert.equal(modelFor({ claudeModel: "sonnet" }, "chat"), "sonnet");
  assert.equal(modelFor({ syncModel: "haiku" }, "sync"), "haiku");
  assert.equal(modelFor({ wakeModel: "opus" }, "wake"), "opus");
  // brief, debrief y weekly no tenían ajuste viejo: sin settings.models, el recomendado (no heredan syncModel).
  assert.equal(modelFor({ syncModel: "opus" }, "brief"), RECOMMENDED_MODELS.brief);
});

test("modelFor: settings.models[job] gana al ajuste viejo y al recomendado", () => {
  const settings = { claudeModel: "sonnet", models: { chat: "haiku" } };
  assert.equal(modelFor(settings, "chat"), "haiku");
  assert.equal(modelFor({ models: { brief: "opus" } }, "brief"), "opus");
});

test("store: saveSettings valida settings.models con las mismas reglas que un modelo suelto", async () => {
  const r = await saveSettings({ models: { chat: "opus", sync: "sonnet" } });
  assert.equal(r.ok, true, r.errors.join(" "));
  const s = await getSettings();
  assert.equal(s.models.chat, "opus");
  assert.equal(s.models.sync, "sonnet");
  const bad = await saveSettings({ models: { wake: "sonnet; rm -rf" } });
  assert.equal(bad.ok, false);
  assert.match(bad.errors.join(" "), /Modelo inválido/);
  assert.equal((await getSettings()).models.wake, undefined, "un valor inválido no se guarda");
});

test("store: una clave de trabajo desconocida en settings.models se descarta en silencio", async () => {
  const r = await saveSettings({ models: { chat: "sonnet", futbol: "opus" } });
  assert.equal(r.ok, true, r.errors.join(" "));
  const s = await getSettings();
  assert.equal(s.models.chat, "sonnet");
  assert.equal(s.models.futbol, undefined);
});

test("backgroundSettings: modo ahorro pone Haiku en sync, wake y brief; no toca chat, debrief ni weekly", () => {
  const settings = { models: { chat: "opus", debrief: "sonnet", weekly: "sonnet" } };
  const sv = savingState({ usage: null, now: new Date(), setting: "always" });
  const out = backgroundSettings(settings, sv);
  assert.equal(out.models.sync, "haiku");
  assert.equal(out.models.wake, "haiku");
  assert.equal(out.models.brief, "haiku");
  assert.equal(out.models.chat, "opus", "el chat no cambia en ahorro");
  assert.equal(out.models.debrief, "sonnet", "debrief no cambia en ahorro");
  assert.equal(out.models.weekly, "sonnet", "weekly no cambia en ahorro");
  assert.equal(modelFor(settings, "chat"), "opus", "no muta los ajustes originales");
});

test("modelFor: wake solo aplica al arrancar una sesión nueva, nunca sobre un --resume caliente", async () => {
  const chat = await import("../lib/chat.mjs");
  const { getConversation } = await import("../lib/store.mjs");
  const settings = { claudeModel: "opus", wakeModel: "haiku" };
  const calls = [];
  chat.setClaudeRunner(({ args, prompt }) => {
    calls.push(args);
    const text = "RESUMEN: listo.\nMi señor, listo.";
    return { promise: Promise.resolve({ live: false, code: 0, limited: false, stderr: "", timedOut: false, cancelled: false, result: { ok: true, text, cost: 0.01 } }), cancel: () => {} };
  });
  const conv = await chat.newConversation();
  await chat.appendAgentReply(conv.id, { from: "api", text: "deploy listo" });
  const r = await chat.runSessionTurn({ convId: conv.id, settings });
  assert.equal(r.status, "ok");
  const argAfter = (args, flag) => { const i = args.indexOf(flag); return i >= 0 ? args[i + 1] : null; };
  assert.equal(argAfter(calls[0], "--model"), "haiku", "sesión nueva: el wake aplica");
  const saved = await getConversation(conv.id);
  await chat.appendAgentReply(conv.id, { from: "api", text: "otra cosa" });
  calls.length = 0;
  await chat.runSessionTurn({ convId: conv.id, settings });
  assert.equal(argAfter(calls[0], "--model"), "opus", "resume caliente: el wake no aplica, sigue el chat");
  chat.setClaudeRunner(null);
});

test("effectiveModel: sin ahorro ni Pensar más es modelFor", () => {
  assert.equal(effectiveModel({}, "chat"), "sonnet");
  assert.equal(effectiveModel({ models: { chat: "opus" } }, "chat"), "opus");
  assert.equal(effectiveModel({ models: { sync: "haiku" } }, "sync", { saving: false, think: false }), "haiku");
});

test("effectiveModel: el modo ahorro baja opus a sonnet y no toca lo demás", () => {
  const settings = { models: { chat: "opus", brief: "opus", debrief: "haiku", weekly: "sonnet" } };
  assert.equal(effectiveModel(settings, "chat", { saving: true }), "sonnet");
  assert.equal(effectiveModel(settings, "brief", { saving: true }), "sonnet");
  assert.equal(effectiveModel(settings, "debrief", { saving: true }), "haiku");
  assert.equal(effectiveModel(settings, "weekly", { saving: true }), "sonnet");
  assert.equal(effectiveModel({ claudeModel: "opus" }, "chat", { saving: true }), "sonnet", "también el ajuste viejo");
});

test("effectiveModel: Pensar más fuerza opus, con o sin ahorro", () => {
  assert.equal(effectiveModel({}, "chat", { think: true }), "opus");
  assert.equal(effectiveModel({ models: { chat: "haiku" } }, "chat", { saving: true, think: true }), "opus");
});
