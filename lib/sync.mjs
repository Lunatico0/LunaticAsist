// Sync de calendario y menciones de Teams, sin Graph ni Azure: lanza claude -p
// con los MCP de Microsoft 365 y salida estructurada (--json-schema). El server
// arma el archivo, lo valida y recién ahí reemplaza el anterior.
import { buildSyncArgs, runClaude } from "./claude.mjs";
import { validateCalendar, validateInbox, mergeInbox } from "./validate.mjs";
import { readJson, writeJsonAtomic } from "./store.mjs";
import { runSerialized } from "./actions-io.mjs";
import { localDateKey, weekStart, addDays, zonedToUtc } from "./time.mjs";
import { getProfile, utcOffsetLabel } from "./profile.mjs";
import { readPeople, savePeople, emailFor, knownPeople, isMail } from "./people.mjs";
import { closeFollowupsFor } from "./followups.mjs";

const M365 = "mcp__claude_ai_Microsoft_365__";
const P = getProfile();
const WORKSPACE = P.workspace.cwd;
const USER = P.user.displayName;
const FULL = P.user.name;

const PERSON = { type: "object", properties: { name: { type: "string" }, email: { type: "string" } }, required: ["name"] };

export const CALENDAR_SCHEMA = {
  type: "object",
  required: ["events"],
  properties: {
    events: {
      type: "array",
      items: {
        type: "object",
        required: ["id", "subject", "start", "end", "isAllDay"],
        properties: {
          id: { type: "string" },
          subject: { type: "string" },
          start: { type: "string", description: "UTC ISO 8601 con Z" },
          end: { type: "string", description: "UTC ISO 8601 con Z" },
          isAllDay: { type: "boolean" },
          isCancelled: { type: "boolean" },
          organizer: PERSON,
          attendees: { type: "array", items: { ...PERSON, properties: { ...PERSON.properties, response: { type: "string" } } } },
          location: { type: "string" },
          teamsUrl: { type: ["string", "null"] },
          webLink: { type: ["string", "null"] },
        },
      },
    },
  },
};

export const INBOX_SCHEMA = {
  type: "object",
  required: ["items"],
  properties: {
    items: {
      type: "array",
      items: {
        type: "object",
        required: ["id", "from", "where", "date", "text", "status"],
        properties: {
          id: { type: "string" },
          from: { type: "string" },
          where: { type: "string" },
          date: { type: "string", description: "UTC ISO 8601 con Z" },
          text: { type: "string" },
          status: { type: "string", enum: ["pendiente", "respondido"] },
          link: { type: ["string", "null"] },
          draft: { type: "string" },
          email: { type: ["string", "null"] },
          chatType: { type: "string", enum: ["oneOnOne", "group", "channel"] },
        },
      },
    },
  },
};

const SYNC_ROLE = `Sos un proceso automático del ${P.app.name}, sin nadie mirando. Solo leés datos de Microsoft 365 y los devolvés con StructuredOutput. Nunca enviás mensajes, mails ni invitaciones. No inventes datos. Sin guiones largos en ningún texto.`;

/** Cómo buscar las menciones: el nombre de pila y, si hace falta, el resto del nombre completo y los alias. */
function searchHint() {
  const seen = new Set([USER.toLowerCase()]);
  const others = [...P.user.fullName.split(/\s+/), ...P.user.mentionAliases].filter((w) => w && !seen.has(w.toLowerCase()) && seen.add(w.toLowerCase()));
  return `Probá con "${USER}"${others.length ? ` y también con ${others.map((w) => `"${w}"`).join(" o ")} si hace falta` : ""}.`;
}

/** Rango: lunes de esta semana 00:00 hasta el lunes de dentro de dos semanas 00:00 (en la zona del perfil). */
export function calendarRange(now = new Date()) {
  const mon = weekStart(localDateKey(now));
  return { start: zonedToUtc(mon, "00:00").toISOString(), end: zonedToUtc(addDays(mon, 14), "00:00").toISOString(), monday: mon };
}

export function calendarPrompt(now = new Date()) {
  const r = calendarRange(now);
  return [
    `Tarea: leer el calendario de Outlook de ${FULL} y devolverlo como datos.`,
    `1. Cargá la herramienta con ToolSearch: select:${M365}outlook_calendar_search`,
    `2. Buscá todos los eventos entre ${r.start} y ${r.end} (la semana actual y la siguiente; ${USER} está en ${P.locale.tzLabel}, ${utcOffsetLabel(P.locale.timezone, now)}). Usá la query "*" y el orden oldest (el más viejo primero). Si la respuesta dice que hay más resultados, seguí pidiendo páginas hasta tenerlos todos.`,
    "3. Devolvé con StructuredOutput { events: [...] } con TODOS los eventos encontrados. Por evento: id (el de Outlook), subject, start y end en UTC ISO 8601 terminado en Z (convertí si vienen en otra zona), isAllDay, isCancelled, organizer { name, email }, attendees [{ name, email, response }], location (texto o \"\"), teamsUrl (el link para unirse a la reunión de Teams si lo tiene, si no null), webLink (o null).",
    "Si no hay eventos, devolvé events vacío.",
  ].join("\n");
}

const CHAT_TYPES = ["oneOnOne", "group", "channel"];

/** known: las personas (nombre normalizado) cuyo mail ya está en people.json: no se buscan de nuevo. */
export function inboxPrompt(now = new Date(), known = []) {
  const r = calendarRange(now);
  return [
    `Tarea: encontrar los mensajes de Teams de esta semana donde etiquetan (mencionan con @) a ${FULL}, para que decida si responde.`,
    `1. Cargá con ToolSearch: select:${M365}chat_message_search,${M365}read_resource,${M365}get_me,${M365}search_people`,
    `2. Llamá a get_me para saber el id de ${USER}.`,
    `3. Con chat_message_search buscá los mensajes que mencionan a ${FULL} desde ${r.start} hasta ahora. ${searchHint()} Paginá hasta tener todos.`,
    "4. Para cada candidato, leelo con read_resource y confirmá en el campo mentions que lo mencionan a él (su id o su nombre). Descartá los que no lo mencionan.",
    `5. Para cada mención confirmada, fijate si ${USER} ya respondió después en ese chat o hilo (leé el contexto con read_resource si podés).`,
    `6. Devolvé con StructuredOutput { items: [...] }. Por item: id (el id del mensaje), from (quién lo escribió), where (nombre del chat, canal o grupo), date (UTC ISO 8601 con Z), text (en ${P.locale.language}, una o dos oraciones: qué le piden o preguntan a ${USER}), status ("pendiente" si todavía no respondió, "respondido" si ya respondió), link (la URL web del mensaje si existe, si no null), draft (si está pendiente, un borrador corto de respuesta en el idioma del mensaje original, directo y sin guiones largos; si no, ""), chatType ("oneOnOne" si es un chat de a dos, "group" si es un chat grupal, "channel" si es un canal de un equipo), email (el mail de quien lo escribió: si no viene en el mensaje, buscalo UNA vez con search_people por su nombre; si no aparece o hay más de uno posible, null).`,
    ...(known.length ? [`Ya conocés el mail de estas personas (no las busques con search_people; devolvé email null para ellas): ${known.join(", ")}.`] : []),
    "Si no hay menciones, devolvé items vacío.",
  ].join("\n");
}

function withoutDashes(v) {
  if (typeof v === "string") return v.replace(/\s*[\u2013\u2014]\s*/g, ", ");
  if (Array.isArray(v)) return v.map(withoutDashes);
  if (v && typeof v === "object") return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, withoutDashes(x)]));
  return v;
}

/** Arma el documento final a partir de la salida estructurada. Puro (testeable). */
export function buildCalendarDoc(structured, now = new Date()) {
  const r = calendarRange(now);
  const events = ((structured && structured.events) || []).map((e) => ({
    id: String(e.id), subject: String(e.subject || "").trim(), start: e.start, end: e.end,
    isAllDay: Boolean(e.isAllDay), isCancelled: Boolean(e.isCancelled),
    organizer: e.organizer || null, attendees: Array.isArray(e.attendees) ? e.attendees : [],
    location: e.location || "", teamsUrl: e.teamsUrl || null, webLink: e.webLink || null,
  }));
  return { version: 1, syncedAt: now.toISOString(), source: "outlook", rangeStart: r.start, rangeEnd: r.end, timezone: "UTC", events };
}

/** people: people.json (o null): el mail de quien escribió, si el sync no lo trajo. */
export function buildInboxDoc(structured, prev, now = new Date(), people = null) {
  const fresh = {
    version: 1, syncedAt: now.toISOString(), source: "teams",
    items: ((structured && structured.items) || []).map((i) => withoutDashes({
      id: `teams-${i.id}`, from: i.from, where: i.where || "", date: i.date, text: i.text,
      status: i.status === "respondido" ? "respondido" : "pendiente", link: i.link || null, draft: i.draft || "", source: "teams",
      email: isMail(i.email) ? i.email.trim() : emailFor(people, i.from), chatType: CHAT_TYPES.includes(i.chatType) ? i.chatType : null,
    })),
  };
  return mergeInbox(prev || { version: 1, items: [] }, fresh);
}

const JOB_DEF = {
  calendar: {
    file: "calendar.json", schema: CALENDAR_SCHEMA, prompt: calendarPrompt,
    tools: [`${M365}outlook_calendar_search`],
    build: async (structured, now) => buildCalendarDoc(structured, now),
    validate: validateCalendar, count: (d) => d.events.length,
  },
  inbox: {
    file: "inbox.json", schema: INBOX_SCHEMA, prompt: inboxPrompt,
    tools: [`${M365}chat_message_search`, `${M365}read_resource`, `${M365}get_me`, `${M365}search_people`],
    context: async () => knownPeople(await readPeople()),
    build: async (structured, now) => buildInboxDoc(structured, await readJson("inbox.json", null), now, await readPeople()),
    validate: validateInbox, count: (d) => d.items.filter((i) => i.source === "teams").length,
    // Ya guardado inbox.json, en la misma cadena: los mails nuevos a people.json y los mensajes
    // de esta corrida cierran los seguimientos de quien escribió.
    after: async (structured, doc) => {
      await savePeople(((structured && structured.items) || []).map((i) => ({ name: i.from, email: i.email })));
      await closeFollowupsFor(doc.items.filter((i) => i.source === "teams" && i.date).map((i) => ({ from: i.from, at: i.date })));
    },
  },
};

/**
 * Arma, valida y guarda el documento del sync en la misma cadena que las acciones y las rutas
 * (runSerialized): leer inbox.json para el merge y escribirlo no se cruza con otra escritura.
 * Devuelve { ok, count } o { ok: false, errors } (inválido: conserva el archivo anterior).
 */
export function saveSyncDoc(kind, structured, started) {
  const def = JOB_DEF[kind];
  return runSerialized(async () => {
    const doc = await def.build(structured, started);
    const v = def.validate(doc);
    if (!v.ok) return { ok: false, errors: v.errors };
    await writeJsonAtomic(def.file, doc);
    // Lo de después nunca invalida el sync ya guardado.
    if (def.after) { try { await def.after(structured, doc); } catch (e) { console.error(`sync ${kind}: ${e.message || e}`); } }
    return { ok: true, count: def.count(doc) };
  });
}

const running = new Map();
export const isSyncRunning = (kind) => running.has(kind);
export function cancelAllSyncs() { for (const r of running.values()) r.cancel(); }

/**
 * Corre un sync. onProgress recibe { kind, phase, tool? }.
 * Devuelve { ok, kind, count?, error?, limited?, cost?, ms }.
 */
export async function runSync(kind, { model = "sonnet", onProgress = () => {}, timeoutMs = 12 * 60 * 1000, now = () => new Date() } = {}) {
  const def = JOB_DEF[kind];
  if (!def) throw new Error(`Sync desconocido: ${kind}`);
  if (running.has(kind)) return { ok: false, kind, error: "Ya se está sincronizando." };
  const t0 = Date.now();
  const started = now();
  // El lugar se reserva antes de leer el contexto (await): dos syncs del mismo tipo no pasan juntos.
  let cancelledEarly = false;
  running.set(kind, { cancel: () => { cancelledEarly = true; } });
  let context = [];
  try { if (def.context) context = await def.context(); } catch { context = []; }
  if (cancelledEarly) { running.delete(kind); return { kind, ok: false, error: "Cancelado.", ms: Date.now() - t0 }; }
  const run = runClaude({
    args: buildSyncArgs({ schema: def.schema, tools: def.tools, model, systemPrompt: SYNC_ROLE }),
    prompt: def.prompt(started, context), cwd: WORKSPACE, timeoutMs,
    onEvent: (e) => { if (e.kind === "tool") onProgress({ kind, phase: "tool", tool: e.name }); },
  });
  running.set(kind, run);
  onProgress({ kind, phase: "start" });
  try {
    const res = await run.promise;
    const base = { kind, ms: Date.now() - t0, cost: res.result ? res.result.cost : undefined, usage: res.result ? res.result.usage : undefined };
    if (res.cancelled) return { ...base, ok: false, error: "Cancelado." };
    if (res.timedOut) return { ...base, ok: false, error: "Se pasó del tiempo máximo." };
    if (res.limited) return { ...base, ok: false, limited: true, error: "Claude Code se quedó sin uso disponible." };
    if (!res.result || !res.result.ok) return { ...base, ok: false, error: `claude terminó con error (código ${res.code}). ${String(res.result?.text || res.stderr || "").slice(0, 300)}` };
    let structured = res.result.structured;
    if (structured === undefined) {
      try { structured = JSON.parse(res.result.text); } catch { structured = null; }
    }
    if (!structured) return { ...base, ok: false, error: "La respuesta no trajo datos estructurados." };
    const saved = await saveSyncDoc(kind, structured, started);
    if (!saved.ok) return { ...base, ok: false, error: `Datos inválidos, conservé el archivo anterior: ${saved.errors.slice(0, 5).join("; ")}` };
    return { ...base, ok: true, count: saved.count };
  } catch (e) {
    return { kind, ok: false, error: String(e.message || e), ms: Date.now() - t0 };
  } finally {
    running.delete(kind);
  }
}
