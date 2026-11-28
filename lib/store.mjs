// Archivos de data/: lectura tolerante y escritura atómica (tmp + rename, con
// reintentos porque en Windows el rename falla si alguien tiene el archivo abierto).
// Las escrituras a un mismo archivo se encolan para no pisarse.
import { readFile, writeFile, rename, mkdir, readdir, unlink, stat } from "node:fs/promises";
import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";
import { DEFAULT_SETTINGS } from "./schedule.mjs";
import { normalizeGroups, normalizePeople, migrateImportance } from "./importance.mjs";
import { MODEL_JOBS } from "./models.mjs";
import { migrateProviders, validateProviders, exhaustion } from "./providers.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
export const ROOT = path.resolve(__dirname, "..");
export const DATA_DIR = process.env.ASISTENTE_DATA ? path.resolve(process.env.ASISTENTE_DATA) : path.join(ROOT, "data");
export const CHAT_DIR = path.join(DATA_DIR, "chat");

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const queues = new Map();

export const dataPath = (name) => path.join(DATA_DIR, name);

export async function readJson(name, fallback = null) {
  const p = path.isAbsolute(name) ? name : dataPath(name);
  if (!existsSync(p)) return fallback;
  try {
    const raw = (await readFile(p, "utf8")).replace(/^﻿/, "");
    return raw.trim() ? JSON.parse(raw) : fallback;
  } catch {
    return fallback;
  }
}

export function writeJsonAtomic(name, data) {
  const p = path.isAbsolute(name) ? name : dataPath(name);
  const prev = queues.get(p) || Promise.resolve();
  const next = prev.catch(() => {}).then(async () => {
    await mkdir(path.dirname(p), { recursive: true });
    const tmp = `${p}.${process.pid}.tmp`;
    await writeFile(tmp, JSON.stringify(data, null, 2) + "\n", "utf8");
    for (let i = 0; ; i++) {
      try { await rename(tmp, p); return; } catch (err) {
        if (i >= 20 || !["EPERM", "EBUSY", "EACCES"].includes(err.code)) throw err;
        await sleep(25);
      }
    }
  });
  queues.set(p, next);
  return next;
}

// ---------- ajustes ----------

const HHMM = /^([01]\d|2[0-3]):[0-5]\d$/;
const DATE_KEY = /^\d{4}-\d{2}-\d{2}$/;

export async function getSettings() {
  const raw = (await readJson("settings.json", {})) || {};
  // Ajustes de antes de la v4 (grupos como texto, KC como grupo): se migran al leer.
  const s = raw.importantGroups && !(raw.importanceVersion >= 4) ? migrateImportance(raw) : raw;
  return { ...DEFAULT_SETTINGS, ...s, openai: { ...DEFAULT_SETTINGS.openai, ...(s && s.openai) }, models: { ...DEFAULT_SETTINGS.models, ...(s && s.models) }, providers: migrateProviders(s) };
}

/** Valida y guarda solo las claves conocidas. Devuelve { ok, settings, errors }. */
export async function saveSettings(patch) {
  const cur = await getSettings();
  const errors = [];
  const next = { ...cur };
  const p = patch || {};
  if ("active" in p) next.active = Boolean(p.active);
  if ("widget" in p) next.widget = Boolean(p.widget);
  if ("widgetSound" in p) next.widgetSound = Boolean(p.widgetSound);
  if ("focusMode" in p) next.focusMode = Boolean(p.focusMode);
  if ("debriefPrompt" in p) next.debriefPrompt = Boolean(p.debriefPrompt);
  if ("briefDailyMax" in p) {
    const n = p.briefDailyMax === null || p.briefDailyMax === "" ? NaN : Number(p.briefDailyMax);
    if (!Number.isInteger(n) || n < 0 || n > 50) errors.push("El tope diario de briefs tiene que ser un número entero de 0 a 50.");
    else next.briefDailyMax = n;
  }
  if ("liveChat" in p) next.liveChat = Boolean(p.liveChat);
  if ("plannerTasks" in p) {
    if (typeof p.plannerTasks === "boolean") next.plannerTasks = p.plannerTasks;
    else errors.push("Las tareas de Planner son sí o no.");
  }
  if ("autoWakeDailyMax" in p) {
    const n = Number(p.autoWakeDailyMax);
    if (!Number.isInteger(n) || n < 0 || n > 200) errors.push("El tope de despertares tiene que ser un entero de 0 a 200.");
    else next.autoWakeDailyMax = n;
  }
  if ("coldPolicy" in p) {
    if (p.coldPolicy === "esperar" || p.coldPolicy === "preguntar") next.coldPolicy = p.coldPolicy;
    else errors.push("Con la conversación fría la opción es \"esperar\" o \"preguntar\".");
  }
  if ("savingMode" in p) {
    if (p.savingMode === "auto" || p.savingMode === "always" || p.savingMode === "never") next.savingMode = p.savingMode;
    else errors.push("El modo ahorro es \"auto\", \"always\" o \"never\".");
  }
  if ("usageAlertPct" in p) {
    const n = Number(p.usageAlertPct);
    if (p.usageAlertPct === "" || p.usageAlertPct === null || !Number.isInteger(n) || n < 50 || n > 100) errors.push("El aviso de uso tiene que ser un porcentaje entero de 50 a 100.");
    else next.usageAlertPct = n;
  }
  if ("dailyUsagePct" in p) {
    const n = Number(p.dailyUsagePct);
    if (p.dailyUsagePct === null || p.dailyUsagePct === "") next.dailyUsagePct = null;
    else if (!Number.isInteger(n) || n < 1 || n > 100) errors.push("El uso diario tiene que ser un porcentaje entero de 1 a 100, o vacío para automático.");
    else next.dailyUsagePct = n;
  }
  if ("teamsBubble" in p) {
    if (p.teamsBubble === "importantes" || p.teamsBubble === "ninguno") next.teamsBubble = p.teamsBubble;
    else errors.push("La burbuja para avisos de Teams es \"importantes\" o \"ninguno\".");
  }
  if ("prepLeadMinutes" in p) {
    const n = Number(p.prepLeadMinutes);
    if (!Number.isInteger(n) || n < 0 || n > 1440) errors.push("La anticipación tiene que ser minutos enteros de 0 a 1440.");
    else next.prepLeadMinutes = n;
  }
  if ("autoFallback" in p) next.autoFallback = Boolean(p.autoFallback);
  if ("vacationUntil" in p) {
    if (p.vacationUntil === null || p.vacationUntil === "") next.vacationUntil = null;
    else if (DATE_KEY.test(p.vacationUntil)) next.vacationUntil = p.vacationUntil;
    else errors.push("La fecha de vacaciones tiene que ser AAAA-MM-DD.");
  }
  if ("workdays" in p) {
    const w = Array.isArray(p.workdays) ? [...new Set(p.workdays.map(Number))].filter((n) => n >= 0 && n <= 6).sort() : null;
    if (!w) errors.push("Los días hábiles tienen que ser una lista de 0 a 6.");
    else next.workdays = w;
  }
  if ("closeTime" in p) {
    if (HHMM.test(p.closeTime)) next.closeTime = p.closeTime;
    else errors.push("La hora de cierre tiene que ser HH:MM.");
  }
  if ("provider" in p) {
    if (["claude", "openai"].includes(p.provider)) next.provider = p.provider;
    else errors.push("Proveedor desconocido.");
  }
  if ("theme" in p) {
    if (["dark", "light"].includes(p.theme)) next.theme = p.theme;
    else errors.push("Tema desconocido.");
  }
  // Ajustes viejos (antes de settings.models): se siguen aceptando y validando igual (lib/models.mjs los lee como alias).
  for (const k of ["claudeModel", "syncModel", "wakeModel"]) {
    if (k in p) {
      const v = String(p[k] || "").trim();
      if (v && !/^[\w.\-[\]]+$/.test(v)) errors.push(`Modelo inválido: ${v}`);
      else next[k] = v;
    }
  }
  if (p.models && typeof p.models === "object" && !Array.isArray(p.models)) {
    const nm = { ...(cur.models || {}) };
    for (const job of MODEL_JOBS) {
      if (!(job in p.models)) continue;
      const v = String(p.models[job] || "").trim();
      if (v && !/^[\w.\-[\]]+$/.test(v)) errors.push(`Modelo inválido: ${v}`);
      else nm[job] = v;
    }
    next.models = nm;
  }
  if ("importantGroups" in p) {
    const g = normalizeGroups(p.importantGroups);
    if (!g) errors.push("Los grupos importantes tienen que ser una lista (máximo 50).");
    else next.importantGroups = g;
  }
  if ("importantPeople" in p) {
    const g = normalizePeople(p.importantPeople);
    if (!g) errors.push("Las personas importantes tienen que ser una lista (máximo 50).");
    else next.importantPeople = g;
  }
  if ("fullReadDailyMax" in p) {
    const n = Number(p.fullReadDailyMax);
    if (!Number.isInteger(n) || n < 0 || n > 200) errors.push("El tope diario tiene que ser un número entero de 0 a 200.");
    else next.fullReadDailyMax = n;
  }
  if (p.openai && typeof p.openai === "object") {
    const o = { ...cur.openai };
    if ("baseUrl" in p.openai) {
      const v = String(p.openai.baseUrl || "").trim();
      if (v && !/^https?:\/\//.test(v)) errors.push("La base URL tiene que empezar con http:// o https://.");
      else o.baseUrl = v;
    }
    if ("model" in p.openai) o.model = String(p.openai.model || "").trim();
    if ("apiKeyEnv" in p.openai) {
      const v = String(p.openai.apiKeyEnv || "").trim();
      if (v && !/^[A-Za-z_][A-Za-z0-9_]*$/.test(v)) errors.push("El nombre de la variable de entorno no es válido.");
      else o.apiKeyEnv = v;
    }
    next.openai = o;
  }
  if ("providers" in p) {
    const v = validateProviders(p.providers);
    if (!v.ok) errors.push(...v.errors);
    else next.providers = v.providers;
  }
  if (errors.length) return { ok: false, settings: cur, errors };
  next.importanceVersion = 4;
  await writeJsonAtomic("settings.json", next);
  // Un proveedor que se editó (o se quitó) vuelve a probarse: se limpia su "agotado".
  if ("providers" in p) {
    const before = new Map((cur.providers || []).map((x) => [x.id, JSON.stringify(x)]));
    const after = new Map(next.providers.map((x) => [x.id, JSON.stringify(x)]));
    for (const [id, j] of before) if (after.get(id) !== j) exhaustion.clear(id);
    for (const [id, j] of after) if (before.get(id) !== j) exhaustion.clear(id);
  }
  return { ok: true, settings: next, errors: [] };
}

// ---------- estado interno ----------

export async function getState() {
  return (await readJson("state.json", {})) || {};
}

let stateChain = Promise.resolve();
/** Lee, modifica y guarda state.json en serie. */
export function updateState(fn) {
  const run = stateChain.catch(() => {}).then(async () => {
    const cur = await getState();
    const next = (await fn(cur)) || cur;
    await writeJsonAtomic("state.json", next);
    return next;
  });
  stateChain = run;
  return run;
}

// ---------- chat ----------

const ID_RE = /^[a-z0-9-]{6,64}$/i;

// Cache de lectura de las conversaciones: el costo del día (cada /api/status), la lista del chat,
// la cola y el cierre leen todas. Un archivo se vuelve a parsear solo si cambió su firma (mtime,
// tamaño e inode: writeJsonAtomic renombra un archivo nuevo); saveConversation además la invalida.
// Lo que sale de acá es de solo lectura (congelado): para modificar, getConversation o updateConversation.
const convCache = new Map(); // ruta -> { sig, data }
function deepFreeze(v) {
  if (v && typeof v === "object" && !Object.isFrozen(v)) { Object.freeze(v); for (const k of Object.keys(v)) deepFreeze(v[k]); }
  return v;
}
async function readConversationCached(p) {
  let st;
  try { st = await stat(p); } catch { convCache.delete(p); return null; }
  // La firma se toma antes de leer: si el archivo cambia en el medio, la próxima vez no coincide y se relee.
  const sig = `${st.mtimeMs}:${st.size}:${st.ino}`;
  const hit = convCache.get(p);
  if (hit && hit.sig === sig) return hit.data;
  const data = deepFreeze(await readJson(p, null));
  convCache.set(p, { sig, data });
  return data;
}

/** Todas las conversaciones completas (de solo lectura, desde la cache si el archivo no cambió). */
export async function allConversations() {
  await mkdir(CHAT_DIR, { recursive: true });
  const files = (await readdir(CHAT_DIR)).filter((f) => f.endsWith(".json")).map((f) => path.join(CHAT_DIR, f));
  const live = new Set(files);
  for (const p of convCache.keys()) if (!live.has(p)) convCache.delete(p);
  return (await Promise.all(files.map(readConversationCached))).filter((c) => c && c.id);
}

export async function listConversations() {
  const out = (await allConversations()).map((c) => {
    const last = c.messages && c.messages[c.messages.length - 1];
    return { id: c.id, title: c.title || "Conversación", createdAt: c.createdAt, updatedAt: last ? last.ts : c.createdAt, count: (c.messages || []).length };
  });
  return out.sort((a, b) => String(b.updatedAt).localeCompare(String(a.updatedAt)));
}

export async function getConversation(id) {
  if (!ID_RE.test(String(id))) return null;
  return readJson(path.join(CHAT_DIR, `${id}.json`), null);
}

export function saveConversation(c) {
  if (!ID_RE.test(String(c.id))) throw new Error("id de conversación inválido");
  const p = path.join(CHAT_DIR, `${c.id}.json`);
  return writeJsonAtomic(p, c).finally(() => convCache.delete(p));
}

// Leer-mutar-guardar de una conversación, en serie por id. Un turno del chat dura minutos:
// guardar la copia leída al arrancar pisaba las respuestas de sesiones que entraban mientras tanto.
const convChains = new Map();
/** Relee la conversación fresca, aplica fn(conv) (muta o devuelve una nueva) y la guarda. null si no existe. */
export function updateConversation(id, fn) {
  if (!ID_RE.test(String(id))) return Promise.resolve(null);
  const prev = convChains.get(id) || Promise.resolve();
  const run = prev.catch(() => {}).then(async () => {
    const cur = await getConversation(id);
    if (!cur) return null;
    const next = (await fn(cur)) || cur;
    await saveConversation(next);
    return next;
  });
  convChains.set(id, run);
  run.catch(() => {}).finally(() => { if (convChains.get(id) === run) convChains.delete(id); });
  return run;
}

export async function deleteConversation(id) {
  if (!ID_RE.test(String(id))) return;
  try { await unlink(path.join(CHAT_DIR, `${id}.json`)); } catch { /* no estaba */ }
}

// ---------- papelera de chats (para "Deshacer") ----------
// Eliminar mueve el archivo a data/chat/papelera/; pasada la ventana de deshacer se borra.
// La sesión de Claude asociada deja de usarse (nunca se vuelve a hacer --resume); los
// transcripts de ~/.claude no se tocan.
const TRASH_DIR = path.join(CHAT_DIR, "papelera");

export async function trashConversation(id, now = new Date()) {
  if (!ID_RE.test(String(id))) return { ok: false, error: "id inválido" };
  const c = await getConversation(id);
  if (!c) return { ok: false, error: "No existe esa conversación." };
  await mkdir(TRASH_DIR, { recursive: true });
  await writeJsonAtomic(path.join(TRASH_DIR, `${id}.json`), { ...c, deletedAt: now.toISOString() });
  await unlink(path.join(CHAT_DIR, `${id}.json`));
  return { ok: true, id, title: c.title };
}

export async function restoreConversation(id) {
  if (!ID_RE.test(String(id))) return { ok: false, error: "id inválido" };
  const file = path.join(TRASH_DIR, `${id}.json`);
  const c = await readJson(file, null);
  if (!c) return { ok: false, error: "Ya no se puede deshacer." };
  delete c.deletedAt;
  await saveConversation(c);
  await unlink(file);
  return { ok: true, id };
}

/** Borra del todo lo que está en la papelera hace más de maxAgeMs. Devuelve cuántos. */
export async function purgeTrash(now = new Date(), maxAgeMs = 2 * 60 * 1000) {
  if (!existsSync(TRASH_DIR)) return 0;
  let n = 0;
  for (const f of await readdir(TRASH_DIR)) {
    if (!f.endsWith(".json")) continue;
    const c = await readJson(path.join(TRASH_DIR, f), null);
    const t = c && c.deletedAt ? Date.parse(c.deletedAt) : 0;
    if (now.getTime() - t > maxAgeMs) { await unlink(path.join(TRASH_DIR, f)); n++; }
  }
  return n;
}
