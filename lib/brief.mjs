// Brief antes de la reunión (4.1): a la hora de la preparación que ya existe (lib/prep.mjs), quiénes
// van, lo último que se habló con ellos en Teams, cómo vienen las sesiones y el CI del proyecto de
// la reunión y los items del plan ligados a ella. Todo local (cero tokens) salvo Teams: UNA llamada
// corta de solo lectura con chat_message_search, con el modelo de brief (lib/models.mjs, Haiku en modo ahorro), un tope por
// día (Ajustes, briefDailyMax) y ninguna con el corte del 95 %. Se guarda por reunión en data/briefs.json.
import { buildSyncArgs, runClaude } from "./claude.mjs";
import { readJson, writeJsonAtomic } from "./store.mjs";
import { runSerialized } from "./actions-io.mjs";
import { backgroundSettings } from "./usage.mjs";
import { meetingItems } from "./prep.mjs";
import { localDateKey, isValidIsoUtc } from "./time.mjs";
import { getProfile } from "./profile.mjs";
import { SYNC_ROLE, withoutDashes } from "./sync.mjs";
import { effectiveModel } from "./models.mjs";

const P = getProfile();
export const BRIEF_FILE = "briefs.json";
export const BRIEF_TOOL = "mcp__claude_ai_Microsoft_365__chat_message_search";
export const DEFAULT_BRIEF_MAX = 6;
const MAX_PEOPLE = 8, MAX_MESSAGES = 3, KEEP_DAYS = 7, CALL_TIMEOUT_MS = 90 * 1000;

const norm = (s) => String(s ?? "").normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase().replace(/\s+/g, " ").trim();
const words = (s) => norm(s).replace(/[^a-z0-9]+/g, " ").trim();
const clip = (s, n) => {
  const t = String(s ?? "").replace(/\s+/g, " ").trim();
  return t.length > n ? t.slice(0, n).trimEnd() + "…" : t;
};
const str = (v) => typeof v === "string" && v.trim().length > 0;
/** "a", "a y b", "a, b y c" */
const joinNames = (list) => (list.length < 2 ? list.join("") : `${list.slice(0, -1).join(", ")} y ${list[list.length - 1]}`);

/** Quiénes van, sin vos: el organizador primero, sin repetir, hasta MAX_PEOPLE. */
export function briefAttendees(event, userNames = []) {
  const me = new Set(userNames.map(norm).filter(Boolean));
  const seen = new Set();
  const out = [];
  const people = [event && event.organizer, ...((event && Array.isArray(event.attendees)) ? event.attendees : [])];
  for (const p of people) {
    const name = p && str(p.name) ? p.name.trim() : null;
    if (!name || me.has(norm(name)) || seen.has(norm(name))) continue;
    seen.add(norm(name));
    out.push(name);
  }
  return out.slice(0, MAX_PEOPLE);
}

/** Proyectos conocidos: los del perfil (carpeta y nombre) y los de las sesiones que no estén ahí. */
export function projectCandidates(projectNames = {}, sessions = []) {
  const out = Object.entries(projectNames || {}).map(([key, name]) => ({ key, name: String(name) }));
  const known = new Set(out.map((c) => norm(c.key)));
  for (const s of sessions || []) {
    if (!s || !str(s.project) || known.has(norm(s.project))) continue;
    known.add(norm(s.project));
    out.push({ key: s.project, name: s.project });
  }
  return out;
}

/**
 * El proyecto de la reunión: el código no liga reuniones con proyectos, así que se busca el nombre
 * (o la carpeta) del proyecto en el título, como palabras enteras. Gana el más largo. null si ninguno.
 */
export function meetingProject(subject, candidates = []) {
  const hay = ` ${words(subject)} `;
  let best = null, score = 0;
  for (const c of candidates) {
    for (const phrase of [words(c.key), words(c.name)]) {
      if (phrase.length < 3 || !hay.includes(` ${phrase} `) || phrase.length <= score) continue;
      best = { key: c.key, name: c.name };
      score = phrase.length;
    }
  }
  return best;
}

const folderOf = (cwd) => (str(cwd) ? cwd.replace(/[\\/]+$/, "").split(/[\\/]/).pop() : "");

/** Las sesiones del proyecto: estado, rama, CI y PR (lo que ya miran gitwatch y ghwatch, cero tokens). */
export function projectStatus(project, sessions = []) {
  if (!project) return [];
  const keys = new Set([norm(project.key), norm(project.name)]);
  return (sessions || [])
    .filter((s) => s && (keys.has(norm(s.project)) || keys.has(norm(folderOf(s.cwd)))))
    .map((s) => ({
      name: s.name, state: s.state || null,
      branch: (s.git && s.git.branch) || null,
      ci: s.gh && s.gh.ci ? s.gh.ci.conclusion || s.gh.ci.status || null : null,
      pr: s.gh && s.gh.pr && Number.isInteger(s.gh.pr.number) ? s.gh.pr.number : null,
    }));
}

/** Todo lo local del brief. Teams queda pendiente (lo completa ensureBrief). Puro. */
export function buildLocalBrief({ event, plan, events, sessions = [], projectNames = {}, userNames = [], now = new Date() }) {
  const project = meetingProject(event.subject, projectCandidates(projectNames, sessions));
  return {
    eventId: event.id, subject: event.subject || "", start: event.start || null, builtAt: now.toISOString(),
    attendees: briefAttendees(event, userNames),
    project: project ? { ...project, sessions: projectStatus(project, sessions) } : null,
    items: meetingItems(plan, event, events),
    teams: { status: "pending", messages: [] },
  };
}

/**
 * ¿Se llama al conector? Con el corte del 95 % nunca ("corte"); con el tope del día tampoco ("tope").
 * El modelo es el de brief efectivo (Haiku en modo ahorro). count: llamadas de hoy.
 */
export function briefCallPlan({ settings, sv, count = 0 }) {
  if (sv && sv.backgroundAllowed === false) return { call: false, model: null, reason: "corte" };
  const max = Number.isInteger(settings && settings.briefDailyMax) ? settings.briefDailyMax : DEFAULT_BRIEF_MAX;
  if (count >= max) return { call: false, model: null, reason: "tope" };
  return { call: true, model: effectiveModel(backgroundSettings(settings, sv), "brief", { saving: Boolean(sv && sv.on) }), reason: null };
}

export const TEAMS_BRIEF_SCHEMA = {
  type: "object",
  required: ["messages"],
  properties: {
    messages: {
      type: "array",
      items: {
        type: "object",
        required: ["from", "text"],
        properties: { from: { type: "string" }, text: { type: "string" }, date: { type: ["string", "null"], description: "UTC ISO 8601 con Z" } },
      },
    },
  },
};

/** El pedido de la llamada: una búsqueda, solo lectura, hasta 3 mensajes. */
export function teamsBriefPrompt(attendees, now = new Date()) {
  const since = new Date(now.getTime() - 14 * 86400000).toISOString();
  return [
    `Tarea: antes de una reunión, decirle a ${P.user.name} qué fue lo último que habló en Teams con estas personas: ${attendees.join(", ")}.`,
    `1. Cargá con ToolSearch: select:${BRIEF_TOOL}`,
    `2. Hacé UNA sola búsqueda con chat_message_search de los mensajes desde ${since} en chats con esas personas. No leas nada más ni abras otros recursos.`,
    `3. Devolvé con StructuredOutput { messages: [...] }: hasta ${MAX_MESSAGES}, el más nuevo primero. Por mensaje: from (quién lo escribió), text (en ${P.locale.language}, una oración corta: de qué se habló), date (UTC ISO 8601 con Z, o null).`,
    "Si no hay nada, devolvé messages vacío.",
  ].join("\n");
}

/** Valida lo que devolvió el conector: { ok, messages } (máximo 3, el más nuevo primero) o { ok: false, error }. */
export function parseTeamsBrief(structured) {
  if (!structured || typeof structured !== "object" || !Array.isArray(structured.messages)) return { ok: false, error: "La respuesta no trae messages." };
  const list = [];
  for (const m of structured.messages) {
    if (!m || !str(m.from) || !str(m.text)) continue;
    list.push(withoutDashes({ from: clip(m.from, 60), text: clip(m.text, 200), date: isValidIsoUtc(m.date) ? m.date : null }));
  }
  const t = (m) => (m.date ? Date.parse(m.date) : -Infinity);
  list.sort((a, b) => t(b) - t(a));
  return { ok: true, messages: list.slice(0, MAX_MESSAGES) };
}

const CI_WORD = { success: "verde", failure: "rojo", cancelled: "cancelado", in_progress: "corriendo", queued: "en cola" };
const TEAMS_STATUS = {
  pending: "Teams: lo estoy buscando.",
  corte: "Teams: no lo busqué (modo ahorro, corte del 95 % semanal).",
  tope: "Teams: no lo busqué (llegué al tope diario de briefs).",
  error: "Teams: no pude leerlo.",
};

/** Las líneas del brief, para el widget y el calendario. */
export function briefLines(brief) {
  if (!brief) return [];
  const out = [];
  if (brief.attendees && brief.attendees.length) out.push(`Van: ${joinNames(brief.attendees)}.`);
  const tm = brief.teams || {};
  if (tm.status === "ok") {
    if (tm.messages && tm.messages.length) for (const m of tm.messages) out.push(`Teams, ${m.from}: ${m.text}`);
    else out.push("Teams: nada reciente con ellos.");
  } else if (TEAMS_STATUS[tm.status]) out.push(TEAMS_STATUS[tm.status]);
  if (brief.project) {
    const ss = brief.project.sessions || [];
    const desc = ss.map((s) => {
      const bits = [s.state, s.branch, s.ci ? `CI ${CI_WORD[s.ci] || s.ci}` : null, s.pr ? `PR #${s.pr}` : null].filter(Boolean);
      return bits.length ? `${s.name} (${bits.join(", ")})` : s.name;
    });
    out.push(`Proyecto ${brief.project.name}: ${desc.length ? desc.join("; ") : "sin sesiones abiertas"}.`);
  }
  if (brief.items && brief.items.length) {
    out.push(`Del plan: ${brief.items.map((i) => `${String(i.text).replace(/[.\s]+$/, "")}${i.done ? " (hecho)" : ""}`).join("; ")}.`);
  }
  return out.map((l) => withoutDashes(l));
}

// ----- data/briefs.json: { version, calls: { date, count }, items: { [eventId]: brief } } -----

const emptyDoc = () => ({ version: 1, calls: { date: null, count: 0 }, items: {} });
async function readDoc() {
  const d = await readJson(BRIEF_FILE);
  if (!d || typeof d !== "object" || !d.items || typeof d.items !== "object" || Array.isArray(d.items)) return emptyDoc();
  const calls = d.calls && typeof d.calls === "object" && Number.isInteger(d.calls.count) ? d.calls : { date: null, count: 0 };
  return { version: 1, calls, items: d.items };
}

/** Los briefs de reuniones que empezaron hace más de KEEP_DAYS días se borran. Puro. */
export function pruneBriefs(items, now = new Date()) {
  const limit = now.getTime() - KEEP_DAYS * 86400000;
  return Object.fromEntries(Object.entries(items || {}).filter(([, b]) => b && Date.parse(b.start) >= limit));
}

export async function readBriefs() {
  return (await readDoc()).items;
}

export async function getBrief(eventId) {
  return (await readDoc()).items[eventId] || null;
}

function saveBrief(brief, now) {
  return runSerialized(async () => {
    const doc = await readDoc();
    doc.items = pruneBriefs({ ...doc.items, [brief.eventId]: brief }, now);
    await writeJsonAtomic(BRIEF_FILE, doc);
  });
}

/** Decide y, si toca llamar, cuenta la llamada en el mismo paso (dos briefs juntos no pasan el tope). */
function reserveCall(settings, sv, now) {
  return runSerialized(async () => {
    const doc = await readDoc();
    const today = localDateKey(now);
    const count = doc.calls.date === today ? doc.calls.count : 0;
    const plan = briefCallPlan({ settings, sv, count });
    if (plan.call) {
      doc.calls = { date: today, count: count + 1 };
      await writeJsonAtomic(BRIEF_FILE, doc);
    }
    return plan;
  });
}

/** La salida estructurada de un claude -p: { ok, value } o { ok: false, error }. Lo usa también lib/debrief.mjs. */
export function structuredOf(res) {
  if (!res) return { ok: false, error: "Sin respuesta." };
  if (res.cancelled) return { ok: false, error: "Cancelado." };
  if (res.timedOut) return { ok: false, error: "Se pasó del tiempo máximo." };
  if (res.limited) return { ok: false, error: "Claude Code se quedó sin uso disponible." };
  if (!res.result || !res.result.ok) return { ok: false, error: "claude terminó con error." };
  let s = res.result.structured;
  if (s === undefined) { try { s = JSON.parse(res.result.text); } catch { s = null; } }
  return s ? { ok: true, value: s } : { ok: false, error: "La respuesta no trajo datos estructurados." };
}

const defaultRun = ({ prompt, model }) => runClaude({
  args: buildSyncArgs({ schema: TEAMS_BRIEF_SCHEMA, tools: [BRIEF_TOOL], model, systemPrompt: SYNC_ROLE }),
  prompt, cwd: P.workspace.cwd, timeoutMs: CALL_TIMEOUT_MS,
}).promise;

const inflight = new Map();

/**
 * El brief de la reunión: lo local siempre y Teams una sola vez por reunión. Si ya hay uno guardado
 * con Teams resuelto, rehace lo local y conserva lo de Teams (no llama de nuevo). ctx: { event, plan,
 * events, sessions, projectNames, userNames, settings, sv, now, run } (run: el runner de claude, para tests).
 */
export function ensureBrief(ctx) {
  const { event } = ctx;
  if (!event || !event.id) return Promise.reject(new Error("ensureBrief: falta la reunión."));
  if (inflight.has(event.id)) return inflight.get(event.id);
  const job = buildBrief(ctx).finally(() => inflight.delete(event.id));
  inflight.set(event.id, job);
  return job;
}

async function buildBrief({ event, plan, events, sessions, projectNames, userNames, settings, sv, now = new Date(), run = defaultRun }) {
  const base = buildLocalBrief({ event, plan, events, sessions, projectNames, userNames, now });
  const prev = await getBrief(event.id);
  const done = async (teams) => { const b = { ...base, teams }; await saveBrief(b, now); return b; };
  if (prev && prev.teams && prev.teams.status !== "pending") return done(prev.teams);
  if (!base.attendees.length) return done({ status: "sin-gente", messages: [] });
  const callPlan = await reserveCall(settings, sv, now);
  if (!callPlan.call) return done({ status: callPlan.reason, messages: [] });
  // Lo local ya se ve en el calendario mientras llega Teams.
  await saveBrief(base, now);
  try {
    const s = structuredOf(await run({ prompt: teamsBriefPrompt(base.attendees, now), model: callPlan.model }));
    if (!s.ok) return done({ status: "error", messages: [], error: s.error });
    const parsed = parseTeamsBrief(s.value);
    if (!parsed.ok) return done({ status: "error", messages: [], error: parsed.error });
    return done({ status: "ok", messages: parsed.messages, model: callPlan.model, at: new Date().toISOString() });
  } catch (e) {
    return done({ status: "error", messages: [], error: String((e && e.message) || e).slice(0, 200) });
  }
}
