// Modelo de Claude por tipo de trabajo (settings.models). Lógica pura, sin IO: la usan server.mjs,
// lib/chat.mjs, lib/brief.mjs, lib/weekly.mjs, lib/quick.mjs, lib/slots.mjs y la pantalla de Ajustes
// (se sirve al navegador como /lib/models.mjs, ver server.mjs).
export const MODEL_JOBS = ["chat", "wake", "sync", "brief", "debrief", "weekly"];

/** Recomendado por tipo de trabajo si nadie eligió otro. */
export const RECOMMENDED_MODELS = Object.freeze({
  chat: "sonnet",
  wake: "haiku",
  sync: "haiku",
  brief: "sonnet",
  debrief: "sonnet",
  weekly: "sonnet",
});

// Ajustes viejos (antes de settings.models): valen como alias solo si de verdad los guardaste.
const ALIAS_KEY = { chat: "claudeModel", sync: "syncModel", wake: "wakeModel" };

/**
 * El modelo efectivo para ese trabajo: settings.models[job] si lo guardaste, si no el ajuste viejo
 * (claudeModel, syncModel o wakeModel) si lo guardaste, si no el recomendado. Nunca null ni undefined.
 */
export function modelFor(settings, job) {
  const s = settings || {};
  const m = s.models && typeof s.models === "object" ? s.models[job] : undefined;
  if (typeof m === "string" && m.trim()) return m.trim();
  const aliasKey = ALIAS_KEY[job];
  const alias = aliasKey ? s[aliasKey] : undefined;
  if (typeof alias === "string" && alias.trim()) return alias.trim();
  return RECOMMENDED_MODELS[job];
}

/**
 * El modelo con el que corre de verdad un trabajo. think ("Pensar más" en el chat) fuerza opus.
 * Con el modo ahorro (saving) lo que quedaría en opus baja a sonnet. Puro: no lee ni muta settings.
 */
export function effectiveModel(settings, job, { saving = false, think = false } = {}) {
  if (think) return "opus";
  const m = modelFor(settings, job);
  return saving && m === "opus" ? "sonnet" : m;
}
