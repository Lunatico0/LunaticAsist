// "¿Cómo salió?" (4.2): al terminar una reunión de Outlook (ni cancelada ni de día completo) el widget
// pregunta cómo salió. Lo que escribís va al asistente en UN turno que lo reparte en acciones que ya
// existen (plan.add, followup.add, note.add) y en borradores de seguimiento para Teams (link 1:1 si
// people.json tiene el mail de la persona; si no, copiar). "Deshacer todo" revierte el reparto entero
// con el deshacer de cada acción. Registro en data/debriefs.json (los últimos 50).
import { randomUUID } from "node:crypto";
import { buildSyncArgs, runClaude } from "./claude.mjs";
import { readJson, writeJsonAtomic } from "./store.mjs";
import { runSerialized } from "./actions-io.mjs";
import { validateAction } from "./actions.mjs";
import { currentFocus } from "./focus.mjs";
import { readPeople, emailFor } from "./people.mjs";
import { teamsChatLink, isFocusEvent } from "../public/hoy.js";
import { localDateKey, localTime } from "./time.mjs";
import { getProfile } from "./profile.mjs";
import { withoutDashes } from "./sync.mjs";
import { structuredOf, briefAttendees } from "./brief.mjs";

const P = getProfile();
const USER = P.user.displayName;
export const DEBRIEF_FILE = "debriefs.json";
const WINDOW_MIN = 60, KEEP = 50, MAX_ACTIONS = 12, MAX_DRAFTS = 3, TEXT_MAX = 2000;
const TURN_TIMEOUT_MS = 3 * 60 * 1000;

const str = (v) => typeof v === "string" && v.trim().length > 0;
const clip = (s, n) => {
  const t = String(s ?? "").trim();
  return t.length > n ? t.slice(0, n).trimEnd() + "…" : t;
};
const keyOf = (e) => e.id || `${e.subject}|${e.start}`;

/**
 * ¿Hay que preguntar "¿Cómo salió?"? Las reuniones que terminaron en la última hora y no se
 * preguntaron. Con una reunión en curso espera (pregunta al terminar esa). Pregunta por la que
 * terminó última; ended son todas las que quedan preguntadas (para no encadenar burbujas).
 */
export function debriefDue(events, asked = [], now = new Date(), { windowMin = WINDOW_MIN } = {}) {
  const none = { event: null, ended: [] };
  if (currentFocus(events, now)) return none;
  const t = now.getTime();
  const seen = new Set(asked || []);
  const ended = (Array.isArray(events) ? events : []).filter((e) => {
    if (!e || e.isCancelled || e.isAllDay || isFocusEvent(e)) return false;
    const f = Date.parse(e.end);
    return Number.isFinite(f) && f <= t && f > t - windowMin * 60000 && !seen.has(keyOf(e));
  });
  if (!ended.length) return none;
  const event = ended.reduce((a, b) => (Date.parse(b.end) > Date.parse(a.end) ? b : a));
  return { event, ended: ended.map(keyOf) };
}

const ACTION_PICK = { "plan.add": ["date", "time", "text"], "followup.add": ["who", "about", "minutes"], "note.add": ["text", "project"] };
export const DEBRIEF_TYPES = Object.keys(ACTION_PICK);

export const DEBRIEF_SCHEMA = {
  type: "object",
  required: ["summary", "actions", "drafts"],
  properties: {
    summary: { type: "string" },
    actions: {
      type: "array",
      items: {
        type: "object",
        required: ["type"],
        properties: {
          type: { type: "string", enum: DEBRIEF_TYPES },
          date: { type: "string" }, time: { type: ["string", "null"] }, text: { type: "string" },
          who: { type: "string" }, about: { type: "string" }, minutes: { type: ["integer", "null"] }, project: { type: "string" },
        },
      },
    },
    drafts: { type: "array", items: { type: "object", required: ["to", "text"], properties: { to: { type: "string" }, text: { type: "string" } } } },
  },
};

/** El pedido del turno: la reunión, lo que contaste y cómo repartirlo. Sin herramientas. */
export function debriefPrompt({ event, text, now = new Date() }) {
  const today = localDateKey(now);
  const people = briefAttendees(event, [P.user.name, P.user.displayName, P.user.fullName]);
  const when = event.start && event.end ? ` (de ${localTime(new Date(event.start))} a ${localTime(new Date(event.end))})` : "";
  return [
    `Sos el asistente de ${P.user.name}. Terminó la reunión "${event.subject}"${when}. Hoy es ${today}, son las ${localTime(now)} (${P.locale.tzLabel}).`,
    ...(people.length ? [`Estaban: ${people.join(", ")}.`] : []),
    `${USER} te cuenta cómo salió:`,
    '"""', String(text).trim(), '"""',
    "Repartilo en acciones, solo con lo que dice el texto (no inventes nada):",
    `- plan.add {date: AAAA-MM-DD, time: HH:MM o null, text}: cada cosa que ${USER} tiene que hacer. Si no dice cuándo, la fecha de hoy (${today}).`,
    "- followup.add {who, about, minutes}: cuando quedó esperando una respuesta de alguien. who: el nombre de la persona como aparece en Teams; about: de qué se trata (máximo 300); minutes: cuánto esperar (1 a 10080) o null para el de siempre.",
    "- note.add {text, project?}: ideas de mejora o fixes chicos para proponer sobre una app (no tareas con fecha).",
    `- drafts [{to, text}]: mensajes de seguimiento que ${USER} le tendría que mandar a alguien. to: el nombre de la persona; text: el borrador corto y directo, en el idioma de esa persona, listo para pegar en Teams.`,
    `Ningún otro tipo. summary: una línea en ${P.locale.language} con lo que repartiste. Sin guiones largos en ningún texto.`,
    "Devolvé con StructuredOutput { summary, actions, drafts }. Si no hay nada para repartir, listas vacías.",
  ].join("\n");
}

/** Valida lo que devolvió el turno: solo los tres tipos, cada acción por validateAction, y hasta 3 borradores. */
export function parseDebrief(structured) {
  if (!structured || typeof structured !== "object" || !Array.isArray(structured.actions)) return { ok: false, error: "La respuesta no trae actions." };
  if (structured.drafts !== undefined && !Array.isArray(structured.drafts)) return { ok: false, error: "drafts no es una lista." };
  const actions = [], rejected = [];
  for (const raw of structured.actions.slice(0, MAX_ACTIONS)) {
    const pick = raw && ACTION_PICK[raw.type];
    if (!pick) { rejected.push({ type: raw && raw.type, errors: ["Tipo no permitido en el reparto."] }); continue; }
    const a = { type: raw.type };
    for (const f of pick) {
      const v = raw[f];
      if (v === undefined || v === null || (typeof v === "string" && !v.trim())) continue;
      a[f] = typeof v === "string" ? withoutDashes(v.trim()) : v;
    }
    if (a.type === "plan.add" && !("time" in a)) a.time = null;
    const v = validateAction(a);
    if (v.ok) actions.push(v.action);
    else rejected.push({ type: a.type, errors: v.errors });
  }
  const drafts = (structured.drafts || [])
    .filter((d) => d && str(d.to) && str(d.text))
    .slice(0, MAX_DRAFTS)
    .map((d) => withoutDashes({ to: clip(d.to, 80), text: clip(d.text, 1000) }));
  return { ok: true, summary: clip(withoutDashes(String(structured.summary ?? "")), 300), actions, rejected, drafts };
}

// ----- data/debriefs.json: { version, items: [registro, ...] } (el más nuevo primero) -----

async function readDoc() {
  const d = await readJson(DEBRIEF_FILE);
  return d && Array.isArray(d.items) ? { version: 1, items: d.items } : { version: 1, items: [] };
}

export async function readDebriefs() {
  return (await readDoc()).items;
}

/** Aplica el reparto en la cadena de acciones y guarda el registro. Devuelve el registro. */
function applyDebrief(parsed, { event, text, now, people }) {
  return runSerialized(async ({ apply }) => {
    const actions = [];
    for (const [i, a] of parsed.actions.entries()) {
      const r = await apply(a, { by: "asistente" });
      actions.push({ id: `a${i}`, type: a.type, ok: Boolean(r.ok), summary: r.summary || null, error: r.error || null, undo: r.undo || null, undone: false });
    }
    const drafts = parsed.drafts.map((d) => {
      const email = emailFor(people, d.to);
      return { ...d, email: email || null, url: teamsChatLink(email, d.text) };
    });
    const rec = {
      id: `d-${randomUUID().slice(0, 8)}`, eventId: event.id, subject: event.subject || "", at: now.toISOString(),
      text: clip(text, TEXT_MAX), summary: parsed.summary, actions, drafts, rejected: parsed.rejected.length,
    };
    const doc = await readDoc();
    doc.items = [rec, ...doc.items].slice(0, KEEP);
    await writeJsonAtomic(DEBRIEF_FILE, doc);
    return rec;
  });
}

const defaultRun = ({ prompt, model }) => runClaude({
  args: buildSyncArgs({ schema: DEBRIEF_SCHEMA, tools: [], model, systemPrompt: `Sos el asistente del ${P.app.name}. Solo repartís lo que te cuentan en acciones y borradores; no mandás nada a nadie. Sin guiones largos.` }),
  prompt, cwd: P.workspace.cwd, timeoutMs: TURN_TIMEOUT_MS,
}).promise;

/**
 * Un turno: reparte lo que contaste y lo aplica. { ok, debrief } o { ok: false, status, error } (si el
 * turno falla no se aplica nada). run: el runner de claude (para tests).
 */
export async function runDebrief({ event, text, now = new Date(), model, run = defaultRun }) {
  let res;
  try { res = await run({ prompt: debriefPrompt({ event, text, now }), model }); } catch (e) { return { ok: false, status: 502, error: String((e && e.message) || e).slice(0, 300) }; }
  const s = structuredOf(res);
  if (!s.ok) return { ok: false, status: 502, error: s.error };
  const parsed = parseDebrief(s.value);
  if (!parsed.ok) return { ok: false, status: 502, error: parsed.error };
  const people = await readPeople();
  return { ok: true, debrief: await applyDebrief(parsed, { event, text, now, people }) };
}

/** Deshacer todo: el deshacer de cada acción del reparto, de la última a la primera. Una sola vez. */
export function undoDebrief(id) {
  return runSerialized(async ({ apply }) => {
    const doc = await readDoc();
    const rec = doc.items.find((r) => r && r.id === id);
    if (!rec) return { ok: false, status: 404, error: "No encontré ese reparto." };
    const pending = (rec.actions || []).filter((a) => a.ok && a.undo && !a.undone);
    if (!pending.length) return { ok: false, status: 409, error: "Ya estaba deshecho." };
    const failed = [];
    for (const a of [...pending].reverse()) {
      const r = await apply(a.undo, { by: "usuario", internal: true });
      if (r.ok) a.undone = true;
      else failed.push(r.error || a.type);
    }
    rec.undoneAt = new Date().toISOString();
    await writeJsonAtomic(DEBRIEF_FILE, doc);
    const undone = pending.length - failed.length;
    const summary = undone === 1 ? "Deshice 1 cambio" : `Deshice ${undone} cambios`;
    return failed.length
      ? { ok: false, status: 500, undone, error: `${summary}; no pude con ${failed.length}: ${failed.join("; ")}`, debrief: rec }
      : { ok: true, undone, summary, debrief: rec };
  });
}
