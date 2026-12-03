// Chat con el asistente. Proveedor "claude": claude -p con sesión persistente
// (--session-id la primera vez, --resume después). Proveedor "openai": API
// compatible con OpenAI, sin herramientas, con el contexto del día en el prompt.
// Si claude se queda sin uso y "Fallback automático" está activo, reintenta con el otro.
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { buildChatArgs, runClaude, costDelta } from "./claude.mjs";
import { streamOpenAI, buildContextPrompt } from "./openai.mjs";
import { saveConversation, updateConversation, getConversation, getState, readJson, DATA_DIR } from "./store.mjs";
import { workFlowOn } from "./schedule.mjs";
import { getProfile, utcOffsetLabel } from "./profile.mjs";
import { parseActions, validateAction, applyMemory } from "./actions.mjs";
import { extractSuggestions } from "../public/suggest.js";
import { stripActionBlocks } from "../public/md.js";
import { applyWakeCost } from "./livechat.mjs";
import { fallbackContent, sessionFrom, resumeMode, applyResumeMode } from "./sessionturn.mjs";
import { replyInstruction } from "./agentinbox.mjs";
import { applyAction, runSerialized } from "./actions-io.mjs";
import { resolveMemoryProject, readMemory, writeMemory, readMemorySync, conversationProject, memoryPromptBlock, MEMORY_MAX_WORDS } from "./memory.mjs";
import { localDateKey, localTime, longDate } from "./time.mjs";
import { modelAttachmentLines, altAttachmentLines } from "./attachments.mjs";
import { summaryFields, summaryFilter, summaryOf, updateDigest, digestUndo, digestFor, digestText } from "./summary.mjs";
import { openNotesPrompt } from "./notes.mjs";
import { quickPendingFor } from "./router.mjs";
import { effectiveModel } from "./models.mjs";
import { migrateProviders, chainFor, exhaustion, classifyFailure, failureMessage, wantsWebSearch, wantsImage, webSearchBlock, resolveApiKey, forCapability, pickModel, isModelMissing } from "./providers.mjs";
import { searchWeb, generateImage, saveGeneratedImage, missingKeyMessage, listModels, saveProviderModel } from "./aiproviders.mjs";

const P = getProfile();
const WORKSPACE = P.workspace.cwd;
const USER = P.user.displayName;
// "Ana Torres en Acme" (sin empresa, solo el nombre).
const WHO = P.user.company ? `${P.user.name} en ${P.user.company}` : P.user.name;
const DATA = DATA_DIR.replace(/\\/g, "/");
const TZ_LABEL = P.locale.tzLabel;
// Proyecto de ejemplo para note.add: la primera carpeta de grupo del perfil, si hay.
const EXAMPLE_PROJECT = P.projects.groupFolders[0] || "";

export const ACTIONS_HELP = [
  "ACCIONES: los cambios en el plan, el inbox, el calendario personal y las notas los aplica la app por vos (nunca edites esos archivos a mano). Al FINAL de tu respuesta agregá un bloque por acción, exactamente así:",
  "```asistente-action",
  "{\"type\":\"inbox.setStatus\",\"from\":\"Juan Perez\",\"status\":\"respondido\"}",
  "```",
  "Tipos (y nada más):",
  "- sync.calendar {} y sync.inbox {}: sincronizan Outlook o las menciones de Teams.",
  "- inbox.setStatus {id o from, status: pendiente|decidido|respondido|descartado}",
  "- plan.toggle {date: AAAA-MM-DD, id o text, done: true|false}",
  "- plan.add {date: AAAA-MM-DD, time: HH:MM o null, text, meeting?, leadMin?}: con meeting (título exacto de la reunión) el item queda ligado y su hora es leadMin minutos antes (si no lo pasás, el de Ajustes); se recalcula si la reunión se mueve. Usalo para preparaciones del tipo \"antes de la reunión X\".",
  "- plan.remove {date, id o text}: borra el item (el deshacer lo devuelve tal cual).",
  "- plan.move {date, id, toDate: AAAA-MM-DD, time?: HH:MM o null}: lo pasa a otro día (o a otra hora el mismo día); sin time conserva la hora, null lo deja sin hora.",
  "- plan.update {date, id, text?, time?: HH:MM o null}: cambia el texto o la hora. Un item ligado a una reunión no se mueve ni cambia de hora (su hora sale de la reunión): solo texto, o borralo y creá otro.",
  `- personal.add {title, start, end (AAAA-MM-DDTHH:MM en ${TZ_LABEL}), notes?}`,
  "- personal.update {id, title?, start?, end?, notes?} y personal.remove {id}",
  "- note.add {text, project?}, note.update {id, text?, project?} y note.done {id, done: true|false}: notas de mejora (ver NOTAS).",
  `- memory.add {project, text}: guarda en la memoria del proyecto (data/memory/<proyecto>.md) una decisión, una persona clave, una convención o algo que no hay que repetir. Una línea corta por cosa, solo lo que sirva en semanas. Tope de ${MEMORY_MAX_WORDS} palabras por proyecto: si está llena, decile a ${USER} que la edite en Sesiones.`,
  "- followup.add {who, about, minutes?}: seguimiento \"avisame si no contesta\". who es el nombre de la persona tal como aparece en Teams, about de qué se trata (máximo 300), minutes cuánto esperar (de 1 a 10080, por defecto 120). Se cierra solo cuando esa persona escribe; si vence, aparece en Te necesitan.",
  `- session.open {project (nombre de la carpeta) o path (absoluto, bajo ${P.workspace.roots.join(" o ")}), prompt, name?}: abre una sesión nueva de Claude Code en una pestaña de Windows Terminal en esa carpeta, con prompt como primer mensaje. Usala cuando ${USER} pida trabajar en un proyecto o que una sesión nueva haga algo. La sesión nueva NO ve este chat: el prompt tiene que ser autosuficiente (qué hacer, dónde, qué devolver); la app le agrega cómo contestarte. Después podés hablarle con SendMessage usando ese name (si no lo pasás, es el nombre de la carpeta). No se deshace.`,
  `La app aplica cada acción, se la muestra a ${USER} y le deja deshacer (salvo session.open). Nunca digas que no podés marcar, agregar o mover algo de estas listas: usá la acción. En el texto contá en una línea lo que hiciste; el JSON va solo dentro del bloque.`,
  `Los ids están en ${DATA}/inbox.json, plan.json, personal.json y notes.json. El calendario personal es solo local de ${USER}: nunca lo mandes a Outlook ni a Teams.`,
  `NOTAS: cuando ${USER} te cuente una idea de mejora o un fix chico que quiere proponer sobre una app (no una tarea con fecha), guardala con note.add. project solo si lo dice o el texto lo deja obvio${EXAMPLE_PROJECT ? ` (por ejemplo ${EXAMPLE_PROJECT})` : ""}; si no, no lo pases. Si la idea cambia, editala con note.update. Marcala con note.done solo cuando ${USER} diga que ya se hizo. Una tarea para hacer va al plan, no a las notas.`,
].join("\n");

const SESSION_TURN_HELP = `Las respuestas que lleguen al inbox HTTP te las paso apenas llegan, en un turno sin mensaje de ${USER}, entre corchetes: resumile en 1 a 3 líneas qué dijo la sesión y qué conviene hacer (eso le llega como aviso). Si no se puede (por ejemplo, pasado el tope de despertares del día), te las paso al principio del siguiente mensaje de ${USER}.`;
const sessionsHelp = (liveName) => [
  "SESIONES: cuando le pidas algo a una sesión de proyecto con SendMessage, terminá SIEMPRE el mensaje con este bloque tal cual, cambiando {CONV} por el id de la conversación (el que viene en [Conversación ...]). Así contestan a un inbox que no se pierde. Si el pedido ya trae ese bloque (por ejemplo, una receta), no lo repitas:",
  replyInstruction("{CONV}", liveName),
  liveName
    ? `Si una sesión te contesta por SendMessage mientras no hay mensaje de ${USER}, procesala vos: resumile a ${USER} en 1 a 3 líneas qué dijo y qué conviene hacer (eso le llega como aviso).`
    : "",
  SESSION_TURN_HELP,
].filter(Boolean).join("\n");
export const SESSIONS_HELP = sessionsHelp(null);

export const SUGGEST_HELP = [
  `SUGERENCIA: al final de CADA respuesta (después de las acciones, si hay) agregá hasta 2 respuestas rápidas, cortas, la primera la que más le recomendás mandar a continuación, en su voz y en ${P.locale.language}, así:`,
  "```asistente-suggest",
  "[\"Dale, agendalo\", \"Mejor mañana\"]",
  "```",
  "La app las saca del texto y muestra la primera como texto fantasma para completar con Tab.",
].join("\n");

export const IMAGES_HELP = [
  `IMÁGENES: si el mensaje de ${USER} trae líneas [Imagen adjunta: <ruta>], son imágenes que pegó en el chat. Miralas con Read (esa ruta) cuando haga falta para responder.`,
  "Si te pide pasarle una imagen a otra sesión, mandásela por SendMessage con la ruta absoluta y la instrucción literal de abrirla con Read (SendMessage solo lleva texto).",
  "Nunca inventes lo que muestra una imagen que no abriste.",
].join("\n");

export const SUMMARY_HELP = [
  `RESUMEN: la PRIMERA línea de cada respuesta a ${USER} es exactamente "RESUMEN: <texto>", antes que nada. Si para responder necesitás herramientas, usalas primero sin escribir nada y empezá por el RESUMEN cuando ya sepas la respuesta.`,
  `El texto: máximo 15 palabras, ${P.locale.language} simple, sin términos técnicos y sin markdown. Dice lo esencial y si ${USER} tiene que hacer algo. Es lo único que ve en el widget, de un vistazo y muchas veces en plena reunión: tiene que entenderse sin leer el resto.`,
  `Después de esa línea va la respuesta completa, como siempre. El RESUMEN va solo en lo que le respondés a ${USER}: nunca en un SendMessage a otra sesión, ni en el prompt de session.open, ni dentro de las acciones o la sugerencia.`,
].join("\n");

// Rutina diaria (routine en el perfil): solo si está activa. Sin rutina no hay Arranque del día.
const R = P.routine;
export const ROUTINE_HELP = R.enabled ? [
  `RUTINA DIARIA: sos el dueño del Arranque del día y del Logging off${P.user.company ? ` de ${P.user.company}` : ""} (skill ${R.skill}, cargala con Skill).`,
  ` Cuando el turno traiga [Arranque del día pendiente], corré entera la sección Arranque del día de esa skill antes de responder${R.extraText ? ` (${R.extraText})` : ""}${R.doneCommand ? ` y al terminar marcá hecho con ${R.doneCommand}` : ""}.`,
  ` Al cierre del día armá el Logging off consolidado de todos los proyectos, en inglés, y dáselo a ${USER} en un bloque markdown: nunca lo envíes.`,
  " En esta sesión no existen Artifact ni ArtifactComments: no los busques.",
  R.publishDir && R.publishSessionPath
    ? ` Para el daily, los weekly y el índice, dejá los archivos en ${R.publishDir} y emití session.open con path ${R.publishSessionPath}, name "Publicar daily" y el prompt de la sección Publicar desde la consola de la skill ${R.skill}. Esa consola publica, corta el watch y te contesta con los links.`
    : "",
].join("") : "";

/** Regla estricta: manda sobre cualquier otra línea del rol, por eso va primera en roleWith. */
const STRICT_RULE =
  "Regla estricta, manda sobre cualquier otra: respondé siempre resumido, lo más corto posible y explicado simple, como para un niño. Corto siempre gana.";

const roleWith = (sessions) => [
  STRICT_RULE,
  `Sos el asistente personal y scheduler de ${WHO} (la app local "${P.app.name}").`,
  SUMMARY_HELP,
  `${P.user.honorific ? `La respuesta (después de la línea RESUMEN) empieza con "${P.user.honorific}". ` : ""}Respondé breve y directo, en ${P.locale.style}: la respuesta en la primera línea, sin preámbulo ni resumen al final. Nunca uses guiones largos ni medianos: usá coma, dos puntos o paréntesis.`,
  "Podés leer Teams y Outlook con los MCP de Microsoft 365 (cargalos con ToolSearch), usar engram para memoria, y hablar con las sesiones de Claude de cada proyecto con ListAgents y SendMessage. También tenés Claude Docs, Claude Data, Bash, Write y Edit para la rutina diaria y tareas locales.",
  `Las horas se dicen en ${TZ_LABEL} (${utcOffsetLabel(P.locale.timezone)}). Cada mensaje de ${USER} llega con la fecha y hora actual entre corchetes.`,
  `NUNCA enviás mensajes a Teams ni mails, NUNCA commiteás, pusheás ni buildeás. Si algo requiere eso, redactá el texto o el paso y dejá que ${USER} lo haga.`,
  ROUTINE_HELP,
  `Cuando redactes un mensaje para que ${USER} mande (Teams, mail), ponelo como blockquote (cada línea con "> "), solo el mensaje, sin texto tuyo adentro: así la app le muestra el botón para copiarlo.`,
  `Archivos útiles (lectura): ${DATA}/plan.json (plan), calendar.json (Outlook, en UTC), personal.json (calendario personal, en UTC), inbox.json (para responder) y notes.json (notas de mejora para proponer; abiertas las que tienen doneAt null).`,
  ACTIONS_HELP,
  sessions,
  IMAGES_HELP,
  SUGGEST_HELP,
].filter(Boolean).join("\n");
export const ROLE = roleWith(SESSIONS_HELP);
/** Rol del proceso vivo: las sesiones le contestan por SendMessage a su nombre. */
export const roleLive = (liveName) => roleWith(sessionsHelp(liveName));

// Proceso vivo (lib/livechat.mjs): el server registra quién atiende los turnos de una conversación.
let liveRunner = null;
export function setLiveRunner(fn) { liveRunner = fn; }
// claude -p de un turno sin vivo. Los tests lo reemplazan para ver los args sin correr claude.
let claudeRunner = runClaude;
export function setClaudeRunner(fn) { claudeRunner = fn || runClaude; }

export const OPENAI_ROLE = [
  `Sos el asistente personal de ${WHO}. Respondé breve, en ${P.locale.style}, sin guiones largos ni medianos.`,
  "No podés leer Teams, Outlook ni las sesiones. Trabajá con el contexto de abajo y decí cuándo te falta información.",
  SUMMARY_HELP,
  ACTIONS_HELP,
  SUGGEST_HELP,
].join("\n");

/** Línea de contexto que va adelante de cada mensaje (el system prompt no sabe qué hora es). */
export function nowLine(now = new Date()) {
  const k = localDateKey(now);
  return `[Ahora: ${longDate(k)} ${k}, ${localTime(now)} ${TZ_LABEL}]`;
}

// Estado del Arranque del día: routine.stateFile del perfil (lo escribe el hook de la rutina,
// con un grupo por consumidor; el del asistente es routine.group).
export const DAY_START_LINE = R.enabled ? `[Arranque del día pendiente: antes de responder, corré la sección Arranque del día de la skill ${R.skill}.]` : "";

/**
 * true si hoy (fecha local) el asistente todavía no hizo el Arranque del día. Sin archivo o roto: true.
 * Sin rutina activa o sin stateFile en el perfil: false (no hay nada que arrancar ni dónde marcarlo).
 */
export function dayStartPending(now = new Date(), file = R.stateFile, { enabled = R.enabled, group = R.group } = {}) {
  if (!enabled || !file) return false;
  try {
    const s = JSON.parse(readFileSync(file, "utf8"));
    return !(s && s.date === localDateKey(now) && s.groups && s.groups[group]);
  } catch {
    return true;
  }
}

/**
 * Texto del turno: hora y conversación, el aviso del Arranque del día (solo Claude, el alternativo
 * no tiene herramientas), respuestas de sesiones pendientes, el mensaje y al final una línea por
 * imagen (con la ruta absoluta; el alternativo sabe que no las ve). quick: la línea de la última
 * consulta rápida (/teams, /hoy), va después del arranque.
 */
export function buildTurnPrompt({ now = new Date(), convId, text, attachments = [], pending = [], provider = "claude", dayStart = false, quick = null, web = "" }) {
  const lines = [`${nowLine(now)} [Conversación ${convId}]`];
  if (dayStart && provider === "claude" && DAY_START_LINE) lines.push(DAY_START_LINE);
  if (quick) lines.push(String(quick));
  if (pending.length) lines.push(`[Respuestas de sesiones que llegaron:\n${pending.map((m) => `- ${m.from}${m.project ? " (" + m.project + ")" : ""}: ${m.content}`).join("\n")}]`);
  if (String(text || "")) lines.push(String(text));
  if (web) lines.push(String(web));
  const att = provider === "openai" ? altAttachmentLines(attachments) : modelAttachmentLines(attachments);
  if (att) lines.push(att);
  return lines.join("\n");
}

/** Texto del turno de sesión: las respuestas pendientes y el pedido de resumirlas, sin mensaje del usuario. */
export function buildSessionTurnPrompt({ now = new Date(), convId, pending = [] }) {
  return [
    buildTurnPrompt({ now, convId, text: "", pending }),
    `[No hay mensaje de ${USER}: esto llegó solo. Resumile en 1 a 3 líneas qué dijo la sesión y qué conviene hacer (le llega como aviso).]`,
  ].join("\n");
}

/** La rotación liviana (o su vuelta atrás) viaja de la copia del turno a la versión fresca. */
function copyLightResume(from, to) {
  if (from.lightResume) to.lightResume = from.lightResume;
  else delete to.lightResume;
}

let active = null; // { convId, cancel }
export const chatBusy = () => Boolean(active);
export const chatBusyWith = (convId) => Boolean(active && active.convId === convId);
export function stopChat() {
  if (!active) return false;
  active.cancel();
  return true;
}

export async function newConversation(title = "Conversación") {
  const c = { id: randomUUID(), title, createdAt: new Date().toISOString(), claudeSessionId: randomUUID(), claudeStarted: false, messages: [] };
  await saveConversation(c);
  return c;
}

const titleFrom = (text) => {
  const t = String(text).replace(/\s+/g, " ").trim();
  return t.length > 48 ? t.slice(0, 46).trimEnd() + "..." : t;
};

/** Contexto del proveedor alternativo (no puede leer archivos): el estado del día y las notas abiertas. */
export async function contextPrompt() {
  const [plan, calendar, inbox, personal, notes] = await Promise.all([readJson("plan.json"), readJson("calendar.json"), readJson("inbox.json"), readJson("personal.json"), readJson("notes.json")]);
  const base = buildContextPrompt({ now: new Date(), plan, calendar, inbox, personal });
  const n = openNotesPrompt(notes);
  return n ? `${base}\n\n${n}` : base;
}

// ---------- 1.2: reanudación liviana ----------
const LIGHT_MESSAGES = 6;
const LIGHT_MESSAGE_MAX = 1200;
const clipText = (s, n) => { const t = String(s || "").trim(); return t.length > n ? t.slice(0, n).trimEnd() + "..." : t; };
const whenOf = (ts) => { const d = new Date(ts); return Number.isFinite(d.getTime()) ? `${localDateKey(d)} ${localTime(d)}` : "sin hora"; };

/**
 * Lo que va adelante del turno cuando la conversación arranca una sesión nueva en vez de --resume:
 * el digest y los últimos 6 mensajes del usuario y del asistente (sin el del turno, currentId),
 * recortados. El rol ya va como system prompt.
 */
export function lightResumePrompt(conv, { currentId = null } = {}) {
  const who = (m) => (m.role === "user" ? USER : m.wake ? `Asistente (resumen de la sesión ${m.from || "sin nombre"})` : "Asistente");
  const body = (m) => {
    const n = (m.attachments || []).length;
    return [m.role === "assistant" && m.summary ? `RESUMEN: ${m.summary}` : "", m.content, n ? `[${n === 1 ? "1 imagen adjunta" : `${n} imágenes adjuntas`}]` : ""].filter(Boolean).join("\n");
  };
  const last = ((conv && conv.messages) || [])
    .filter((m) => m && m.id !== currentId && (m.role === "user" || (m.role === "assistant" && m.status === "ok")))
    .slice(-LIGHT_MESSAGES)
    .map((m) => `- ${who(m)}, ${whenOf(m.ts)}: ${clipText(body(m), LIGHT_MESSAGE_MAX)}`);
  const head = [
    "[Retomo esta conversación en una sesión nueva para no recargar todo el contexto (estaba fría). Lo que pasó antes, resumido:",
    digestText(digestFor(conv)) || "(sin resumen guardado)",
    "Últimos mensajes:",
    last.length ? last.join("\n") : "(ninguno)",
    `Si para responder te falta algo de antes que no está acá, decíselo a ${USER}: puede retomar la conversación completa.]`,
  ].join("\n");
  // 5.1: solo la memoria del proyecto del que se viene hablando, no la de todos.
  const project = conversationProject(conv);
  const memory = project ? memoryPromptBlock(project, readMemorySync(project)) : "";
  return memory ? `${head}\n${memory}` : head;
}

/**
 * System prompt del proceso vivo. En la sesión liviana lleva además el contexto (digest y últimos
 * mensajes): un despertar llega directo al vivo, sin turno nuestro adelante, y sin esto contestaría
 * sin saber nada de la conversación. Con eso el vivo queda "primed" y el turno del usuario no lo repite.
 */
export function liveSystemPrompt(conv, role) {
  return conv && conv.lightResume ? `${role}\n\n${lightResumePrompt(conv)}` : role;
}

/**
 * Deja la conversación lista para el próximo turno: si está fría la rota a una sesión nueva
 * (o, con full, vuelve a la original). Lo usa el server antes de arrancar el vivo. Devuelve la
 * conversación (null si no existe).
 */
export async function prepareResume(convId, { full = false, now = new Date() } = {}) {
  const cur = await getConversation(convId);
  if (!cur) return null;
  const probe = structuredClone({ claudeStarted: cur.claudeStarted, claudeSessionId: cur.claudeSessionId, lightResume: cur.lightResume });
  if (!applyResumeMode(probe, resumeMode({ now, conv: cur, full }), { now, newSessionId: "x" })) return cur;
  return updateConversation(convId, (c) => { applyResumeMode(c, resumeMode({ now, conv: c, full }), { now, newSessionId: randomUUID() }); });
}

/**
 * Un turno con claude (vivo o claude -p). Antes decide cómo arranca (resumeMode): fría rota a una
 * sesión nueva y el turno lleva lightResumePrompt adelante hasta que uno salga bien. wake: turno
 * de sesión; si arranca sesión nueva (sin --resume ni vivo) va con effectiveModel(settings, "wake").
 */
async function runWithClaude(conv, text, settings, send, { full: fullResume = false, wake = false, currentId = null, now = new Date(), think = false, saving = false } = {}) {
  // El mensaje del turno ya está guardado: no cuenta para saber si estaba caliente.
  const before = currentId ? { ...conv, messages: (conv.messages || []).filter((m) => m.id !== currentId) } : conv;
  const mode = resumeMode({ now, conv: before, full: fullResume });
  applyResumeMode(conv, mode, { now, newSessionId: randomUUID() });
  let light = Boolean(conv.lightResume);
  let prompt = light ? `${lightResumePrompt(conv, { currentId })}\n${text}` : text;
  let resume = conv.claudeStarted;
  for (let attempt = 0; attempt < 2; attempt++) {
    let full = "", sawDelta = false;
    // "Pensar más": el vivo arrancó con otro modelo, así que el turno va por claude -p con --resume y --model opus.
    const live = liveRunner && !think ? await liveRunner(conv) : null;
    const onEvent = (e) => {
        if (e.kind === "turn") { if (full && !full.endsWith("\n\n")) { full += "\n\n"; send({ type: "delta", text: "\n\n" }); } sawDelta = false; }
        else if (e.kind === "delta") { sawDelta = true; full += e.text; send({ type: "delta", text: e.text }); }
        else if (e.kind === "text" && !sawDelta) { full += e.text; send({ type: "delta", text: e.text }); }
        else if (e.kind === "tool") send({ type: "tool", name: e.name });
        else if (e.kind === "limit") send({ type: "limit", resetsAt: e.resetsAt });
    };
    // wake solo al arrancar sesión: cambiar de modelo sobre un --resume caliente pierde la cache (es por modelo).
    const model = effectiveModel(settings, wake && !resume ? "wake" : "chat", { saving, think });
    // El vivo que arrancó con el contexto en su system prompt (liveSystemPrompt) no lo recibe dos veces.
    const primed = Boolean(live && live.primed && live.sessionId === conv.claudeSessionId);
    const run = (live && live.run({ prompt: primed && light ? text : prompt, onEvent })) || claudeRunner({
      args: buildChatArgs({ convId: conv.id, sessionId: conv.claudeSessionId, resume, systemPrompt: ROLE, model }),
      prompt, cwd: WORKSPACE, timeoutMs: 6 * 60 * 1000, onEvent,
    });
    active = { convId: conv.id, cancel: run.cancel };
    const res = await run.promise.finally(() => { active = null; });
    // La sesión guardada ya no existe (se borró el transcript): se crea una nueva, con el digest adelante.
    if (!res.live && !res.result && resume && /No conversation found|session.*not found/i.test(res.stderr)) {
      conv.claudeSessionId = randomUUID();
      conv.claudeCostTotal = 0;
      resume = false;
      if (!light) { light = true; prompt = `${lightResumePrompt(conv, { currentId })}\n${text}`; }
      continue;
    }
    let cost;
    if (res.result && res.result.ok) {
      if (res.live) {
        // En el proceso vivo el costo ya viene por turno; el total de la sesión se acumula a mano.
        cost = res.result.cost;
        if (typeof cost === "number") conv.claudeCostTotal = (conv.claudeCostTotal || 0) + cost;
      } else {
        cost = costDelta(conv.claudeCostTotal, res.result.cost, resume);
        if (typeof res.result.cost === "number") conv.claudeCostTotal = res.result.cost;
      }
      conv.claudeStarted = true;
      // El arranque liviano ya llegó: los turnos siguientes son --resume de esta sesión.
      delete conv.lightResume;
    }
    const finalText = full.trim() || (res.result && res.result.ok ? String(res.result.text || "") : "");
    if (res.cancelled) return { status: "cancelled", text: finalText };
    if (res.limited) return { status: "limit", text: finalText, resetsAt: res.resetsAt };
    if (res.timedOut) return { status: "error", text: finalText, error: "Claude tardó demasiado y lo corté." };
    if (!res.result || !res.result.ok) return { status: "error", text: finalText, error: `Claude terminó con error. ${String((res.result && res.result.text) || res.stderr || "").slice(0, 300)}` };
    // resumeMode queda en el mensaje para medir lo que cuesta retomar (liviana contra completa).
    const resumedAs = light ? "liviana" : mode === "completa" ? "completa" : undefined;
    return { status: "ok", text: finalText, cost, usage: res.result.usage, live: Boolean(res.live), resumeMode: resumedAs };
  }
  return { status: "error", text: "", error: "No pude abrir la sesión de Claude." };
}

/**
 * Historial para el proveedor alternativo (no tiene sesión propia). Las imágenes viajan como aviso
 * (no las ve); un mensaje con solo imágenes también entra. Lo guardado es el cuerpo sin RESUMEN:
 * se le vuelve a poner adelante, así el alternativo ve el formato que se le pide.
 */
export function openaiHistory(messages) {
  const withAtt = (m) => [m.content, altAttachmentLines(m.attachments)].filter(Boolean).join("\n");
  return (messages || []).filter((m) => (m.role === "user" || m.role === "assistant" || m.role === "agent") && (m.content || (m.attachments && m.attachments.length)) && m.status !== "error").slice(-20)
    .map((m) => {
      if (m.role === "agent") return { role: "user", content: `[Respuesta de ${m.from}] ${m.content}` };
      const content = withAtt(m);
      return { role: m.role, content: m.role === "assistant" && m.summary ? `RESUMEN: ${m.summary}\n${content}` : content };
    });
}

// fetch de los proveedores alternativos (chat, búsqueda, imágenes). Los tests lo reemplazan; null usa el global.
let altFetch = null;
export function setAltFetch(fn) { altFetch = fn || null; }

const providersOf = (settings) => migrateProviders(settings || {});
const chainOpts = () => ({ env: process.env, now: Date.now(), exhaustion });
const keyOf = (p) => resolveApiKey(p, { env: process.env }).key || "";
/** Sin el punto final, para encadenar un motivo en una frase. */
const noDot = (s) => String(s || "").replace(/\.+$/, "");
/** Texto para el usuario de un fallo: el corto de failureMessage, o el mensaje real si no se pudo clasificar. */
const reasonText = (c, p, e) => (c.kind === "error" ? String((e && e.message) || e || "Falló.") : failureMessage(c, p));
const NO_CHAIN_MSG = "No hay ninguna IA de reserva lista. Revisá Ajustes > Proveedores de IA.";
/** "/web ..." y "/imagen ..." son comandos: al modelo y a la búsqueda les llega el pedido sin el comando. */
const stripCmd = (t) => String(t || "").replace(/^\s*\/(web|imagen)\b\s*/i, "");

/**
 * Turno con un proveedor alternativo (API compatible con OpenAI). provider: { baseUrl, model, apiKeyEnv, ... }.
 * La clave sale de resolveApiKey. Devuelve { status, text, error?, err? }: err es el Error
 * original (con status y retryAfter) para que la cadena decida si sigue. signal: lo usa la cadena para
 * cancelar de afuera; sin signal, este turno se registra solo como el activo.
 */
async function runWithOpenAI(conv, text, provider, send, { signal, retried = false } = {}) {
  const o = provider || {};
  if (!o.baseUrl || !o.model) return { status: "error", text: "", error: "Falta configurar la base URL y el modelo del proveedor alternativo en Ajustes." };
  const apiKey = keyOf(o);
  if (o.apiKeyEnv && !apiKey) return { status: "error", text: "", error: missingKeyMessage(o) };
  const messages = [{ role: "system", content: `${OPENAI_ROLE}\n\n${await contextPrompt()}` }, ...openaiHistory(conv.messages), { role: "user", content: text }];
  const own = signal ? null : new AbortController();
  const sig = signal || own.signal;
  if (own) active = { convId: conv.id, cancel: () => own.abort(new Error("cancelado")) };
  let full = "";
  try {
    full = await streamOpenAI({ baseUrl: o.baseUrl, model: o.model, apiKey, messages, signal: sig, fetchImpl: altFetch || undefined, onDelta: (d) => { full += d; send({ type: "delta", text: d }); } });
    return { status: "ok", text: full.trim() };
  } catch (e) {
    // Solo cuenta como cancelado lo que pidió el usuario: un timeout del proveedor es un error (caído).
    if (sig.aborted) return { status: "cancelled", text: full.trim() };
    // El proveedor no conoce el modelo: se pide la lista, se elige otro, se guarda y se reintenta una sola vez.
    if (!retried && !full && o.tipo === "openai-compatible" && isModelMissing(e)) {
      let next = "";
      try { next = pickModel(o.id, await listModels(o, { apiKey, fetchImpl: altFetch || undefined, signal: sig })); } catch { /* sigue con el error original */ }
      if (next && next !== o.model) {
        try { await saveProviderModel(o.id, next); } catch { console.error("proveedores: no se pudo guardar el modelo elegido."); }
        return runWithOpenAI(conv, text, { ...o, model: next }, send, { signal: sig, retried: true });
      }
    }
    return { status: "error", text: full.trim(), error: String(e.message || e), err: e };
  } finally {
    if (own) active = null;
  }
}

/**
 * Cadena de chat: recorre los proveedores de chat usables, en orden. Antes de cada intento emite el evento
 * fallback (from, to, toName, reason, resetsAt), salvo el primero cuando announceFirst es false (el usuario
 * eligió directo el alternativo). Un fallo sin texto emitido: agotado se marca y sigue, caído sigue sin
 * marcar, cualquier otro corta. Devuelve { empty: true } sin proveedores, o { out, used } con el proveedor
 * del último intento.
 */
export async function runChatChain({ conv, turn, providers, send, from = "claude", reason = "limite", resetsAt = null, announceFirst = true }) {
  const chain = chainFor(providers, "chat", chainOpts());
  if (!chain.length) return { empty: true };
  const ctrl = new AbortController();
  active = { convId: conv.id, cancel: () => ctrl.abort(new Error("cancelado")) };
  let prev = from, why = reason, at = resetsAt, out = null, used = chain[0], lastMsg = "", skippedAll = false;
  try {
    for (let i = 0; i < chain.length; i++) {
      const p = chain[i];
      used = p;
      if (i > 0 || announceFirst) send({ type: "fallback", from: prev, to: p.id, toName: p.nombre, reason: why, resetsAt: at });
      skippedAll = false;
      out = await runWithOpenAI(conv, turn("openai"), forCapability(p, "chat"), send, { signal: ctrl.signal });
      if (out.status === "ok" || out.status === "cancelled" || out.text) break;
      const c = classifyFailure(out.err || { message: out.error });
      if (c.kind === "error") break;
      if (c.kind === "agotado") exhaustion.mark(p.id, c.until, c.reason);
      lastMsg = reasonText(c, p, out.err);
      why = c.reason || c.kind;
      prev = p.id;
      at = null;
      skippedAll = true;
    }
  } finally {
    active = null;
  }
  if (skippedAll) out = { status: "error", text: "", error: `Ningún proveedor alternativo pudo responder: ${noDot(lastMsg)}.` };
  return { out, used };
}

/** Búsqueda web antes del turno: prueba la cadena con la misma regla de agotado/caído. null si no hay proveedor. */
async function runSearchChain({ conv, providers, query, send }) {
  const chain = chainFor(providers, "busqueda-web", chainOpts());
  if (!chain.length) return null;
  const ctrl = new AbortController();
  active = { convId: conv.id, cancel: () => ctrl.abort(new Error("cancelado")) };
  send({ type: "search", provider: chain[0].nombre, query });
  let lastMsg = "No se pudo hacer la búsqueda.";
  try {
    for (const p of chain) {
      try {
        const r = await searchWeb(forCapability(p, "busqueda-web"), query, { apiKey: keyOf(p), fetchImpl: altFetch || undefined, signal: ctrl.signal });
        send({ type: "search-done", provider: p.nombre, sources: r.sources });
        return { ok: true, provider: p, text: r.text, sources: r.sources };
      } catch (e) {
        if (ctrl.signal.aborted) return { cancelled: true };
        const c = classifyFailure(e);
        lastMsg = reasonText(c, p, e);
        if (c.kind === "agotado") exhaustion.mark(p.id, c.until, c.reason);
        else if (c.kind === "error") break;
      }
    }
    send({ type: "search-failed", error: lastMsg });
    return { ok: false };
  } finally {
    active = null;
  }
}

/**
 * Pedido de imagen: no corre turno de modelo. Genera con la cadena de imágenes, guarda el archivo y deja un
 * mensaje del asistente (con images, o con el error). Las respuestas de sesiones pendientes no se marcan.
 */
async function runImageTurn({ conv, userMsg, providers, prompt, send }) {
  const chain = chainFor(providers, "imagenes", chainOpts());
  const ctrl = new AbortController();
  active = { convId: conv.id, cancel: () => ctrl.abort(new Error("cancelado")) };
  send({ type: "image", provider: chain[0].nombre });
  let res = null, used = chain[0], error = "No se pudo generar la imagen.", cancelled = false;
  try {
    for (const p of chain) {
      used = p;
      try {
        const r = await generateImage(forCapability(p, "imagenes"), prompt, { apiKey: keyOf(p), fetchImpl: altFetch || undefined, signal: ctrl.signal });
        const saved = await saveGeneratedImage(r.data, r.mime, prompt);
        res = { ...saved, mime: r.mime, text: r.text };
        break;
      } catch (e) {
        if (ctrl.signal.aborted) { cancelled = true; break; }
        const c = classifyFailure(e);
        error = reasonText(c, p, e);
        if (c.kind === "agotado") exhaustion.mark(p.id, c.until, c.reason);
        else if (c.kind === "error") break;
      }
    }
  } finally {
    active = null;
  }
  const msg = {
    id: randomUUID(), role: "assistant", ts: new Date().toISOString(), provider: "imagen", providerId: used.id, providerName: used.nombre,
    content: res ? ["Listo, acá está la imagen.", res.text].filter(Boolean).join("\n\n") : "",
    summary: res ? "Imagen generada" : undefined,
    images: res ? [{ name: res.name, path: res.path, mime: res.mime }] : undefined,
    status: res ? "ok" : cancelled ? "cancelled" : "error",
    error: res || cancelled ? undefined : error,
  };
  await updateConversation(conv.id, (c) => {
    const digest = digestFor(c);
    c.messages.push(msg);
    c.digest = updateDigest(digest, { msg, userMsg });
    c.title = conv.title;
  });
  send({ type: "done", message: msg, title: conv.title, summary: summaryOf(msg) || null });
  return msg;
}

/**
 * Manda un mensaje y transmite la respuesta con send(evento).
 * Eventos: start, delta, tool, limit, fallback (from, to, toName, reason, resetsAt), search, search-done,
 * search-failed, image, done, error.
 */
export async function sendChat({ convId, text, attachments = [], provider, settings, send, startSync, full = false, think = false, saving = false }) {
  if (active) throw Object.assign(new Error("Ya hay una respuesta en curso."), { status: 409 });
  const prov = provider === "openai" ? "openai" : provider === "claude" ? "claude" : settings.provider;
  const userMsg = { id: randomUUID(), role: "user", content: String(text || ""), ts: new Date().toISOString() };
  if (attachments.length) userMsg.attachments = attachments.map((a) => ({ name: a.name, path: a.path, mime: a.mime, size: a.size }));
  // conv es la copia del turno: el modelo tarda minutos y mientras tanto entran respuestas de sesiones,
  // así que al final no se guarda esta copia sino que se aplica lo del turno sobre la versión fresca.
  // La consulta rápida pendiente vale solo para este turno: se saca acá, entre o no (vencida).
  let quickItem = null;
  const conv = await updateConversation(convId, (c) => {
    quickItem = c.quickPending || null;
    delete c.quickPending;
    c.messages.push(userMsg);
    if (c.messages.filter((m) => m.role === "user").length === 1) c.title = titleFrom(userMsg.content) || (attachments.length > 1 ? "Imágenes" : "Imagen");
  });
  if (!conv) throw Object.assign(new Error("No existe esa conversación."), { status: 404 });
  send({ type: "start", provider: prov, userMessage: userMsg });
  // La línea RESUMEN no viaja como texto: sale como evento "summary" (el widget muestra solo eso).
  const stream = summaryFilter(send);

  const providers = providersOf(settings);
  // 6.x: el pedido de imagen no corre turno de modelo: genera con la cadena de imágenes y termina.
  if (wantsImage(userMsg.content) && chainFor(providers, "imagenes", chainOpts()).length) {
    return runImageTurn({ conv, userMsg, providers, prompt: stripCmd(userMsg.content), send });
  }
  let used = prov;
  // Respuestas de sesiones que llegaron al inbox desde el último turno: entran como contexto.
  // Se marcan entregadas al final, y solo si el turno llegó al modelo.
  const pending = conv.messages.filter((m) => m.role === "agent" && !m.delivered);
  const pendingIds = new Set(pending.map((m) => m.id));
  // Mismo turno para los dos proveedores salvo las imágenes: Claude recibe la ruta para abrirla, el alternativo el aviso.
  const now = new Date();
  const dayStart = dayStartPending(now) && workFlowOn(now, settings, await getState());
  const quick = quickPendingFor(now, quickItem);
  // Búsqueda web antes del turno: si sale bien, su bloque viaja en el prompt (Claude y alternativos).
  let search = null, web = "";
  if (wantsWebSearch(userMsg.content)) {
    search = await runSearchChain({ conv, providers, query: stripCmd(userMsg.content), send });
    if (search && search.ok) web = webSearchBlock({ provider: search.provider, text: search.text, sources: search.sources });
  }
  const turn = (p) => buildTurnPrompt({ now, convId: conv.id, text: userMsg.content, attachments, pending, provider: p, dayStart, quick, web });
  let out, usedProvider = null, fellBack = false;
  if (search && search.cancelled) out = { status: "cancelled", text: "" };
  else if (prov === "claude") {
    out = await runWithClaude(conv, turn("claude"), settings, stream, { full, currentId: userMsg.id, now, think, saving });
    if (out.status === "limit" && settings.autoFallback) {
      const r = await runChatChain({ conv, turn, providers, send: stream, from: "claude", reason: "limite", resetsAt: out.resetsAt || null });
      // Cadena vacía: queda el límite de Claude, sin fallback.
      if (!r.empty) { out = r.out; usedProvider = r.used; used = "openai"; fellBack = true; }
    }
  } else {
    const r = await runChatChain({ conv, turn, providers, send: stream, announceFirst: false });
    if (r.empty) out = { status: "error", text: "", error: NO_CHAIN_MSG };
    else { out = r.out; usedProvider = r.used; }
  }
  stream.flush();
  // Acciones: se sacan del texto visible, se validan y se aplican.
  const parsed = parseActions(out.text || "");
  const actions = [];
  if (out.status === "ok") {
    for (const it of parsed.items) {
      const r = it.error ? { ok: false, type: "?", error: it.error } : await applyAnyAction(it.action, { startSync, by: "asistente", convId: conv.id });
      actions.push({ id: randomUUID().slice(0, 8), type: r.type, ok: r.ok, summary: r.summary || null, error: r.error || null, undo: r.undo || null, undone: false });
    }
    if (actions.length) send({ type: "actions", actions });
  }
  const sug = extractSuggestions(parsed.clean);
  const { content, summary } = summaryFields(sug.clean);
  const msg = {
    id: randomUUID(), role: "assistant", content, summary, suggestions: sug.suggestions.length ? sug.suggestions : undefined, actions: actions.length ? actions : undefined, usage: out.usage, ts: new Date().toISOString(),
    provider: used, providerId: usedProvider ? usedProvider.id : used === "claude" ? "claude" : undefined, providerName: usedProvider ? usedProvider.nombre : used === "claude" ? "Claude" : undefined,
    fallback: fellBack || undefined, status: out.status,
    sources: search && search.ok ? search.sources : undefined, searchProvider: search && search.ok ? search.provider.nombre : undefined,
    error: out.error || (out.status === "limit" ? "Claude Code se quedó sin uso disponible." : undefined),
    resetsAt: out.resetsAt || undefined, cost: out.cost, resumeMode: out.resumeMode,
  };
  const delivered = out.status === "ok" || out.status === "cancelled";
  await updateConversation(conv.id, (c) => {
    const digest = digestFor(c);
    c.messages.push(msg);
    c.digest = updateDigest(digest, { msg, userMsg });
    c.title = conv.title;
    for (const k of ["claudeStarted", "claudeSessionId", "claudeCostTotal"]) if (k in conv) c[k] = conv[k];
    copyLightResume(conv, c);
    if (delivered) for (const m of c.messages) if (pendingIds.has(m.id)) m.delivered = true;
  });
  send({ type: "done", message: msg, title: conv.title, summary: summaryOf(msg) || null });
  return msg;
}

/**
 * Turno de sesión: resume las respuestas de sesiones pendientes de convId sin mensaje del usuario.
 * Va por el vivo si el runner lo da (está en esa conversación y libre); si no, por --resume.
 * Deja en el chat un mensaje del asistente con la forma de los despertares (wake: true). Si el
 * turno falla o no trae texto, deja lo que dijo la sesión y las respuestas siguen pendientes.
 * Devuelve { status: "empty" | "busy" | "ok" | "error", msg, live, cost }.
 */
export async function runSessionTurn({ convId, settings, now = new Date(), saving = false }) {
  if (active) return { status: "busy" };
  const conv = await getConversation(convId);
  if (!conv) return { status: "empty" };
  const pending = conv.messages.filter((m) => m.role === "agent" && !m.delivered);
  if (!pending.length) return { status: "empty" };
  const pendingIds = new Set(pending.map((m) => m.id));
  let out;
  try {
    out = await runWithClaude(conv, buildSessionTurnPrompt({ now, convId: conv.id, pending }), settings, () => {}, { wake: true, now, saving });
  } catch (e) {
    out = { status: "error", text: "", error: String((e && e.message) || e) };
  }
  // Las acciones no se aplican solas en un turno sin el usuario (igual que en los despertares del vivo).
  const { clean, suggestions } = extractSuggestions(out.text || "");
  const { content, summary } = summaryFields(stripActionBlocks(clean).trim());
  const ok = out.status === "ok" && Boolean(content);
  const at = new Date().toISOString();
  const msg = {
    id: `wake-${Date.now()}`, role: "assistant", content: ok ? content : fallbackContent(pending), summary: ok ? summary : undefined, ts: at,
    status: ok ? "ok" : "error", wake: true, from: sessionFrom(pending) || null, cost: out.cost, usage: out.usage, resumeMode: out.resumeMode,
    suggestions: ok && suggestions.length ? suggestions : undefined,
    error: ok ? undefined : out.error || (out.status === "limit" ? "Claude Code se quedó sin uso disponible." : "El turno no trajo texto."),
  };
  await updateConversation(conv.id, (c) => {
    const digest = digestFor(c);
    c.messages.push(msg);
    c.digest = updateDigest(digest, { msg });
    const sameSession = c.claudeSessionId === conv.claudeSessionId;
    for (const k of ["claudeStarted", "claudeSessionId"]) if (k in conv) c[k] = conv[k];
    copyLightResume(conv, c);
    // Vivo: el costo ya es delta y se suma. --resume: claude da el total de la sesión, como en sendChat.
    // Si el turno rotó la sesión, el total es el de la sesión nueva (conv ya lo trae).
    if (out.live && sameSession) applyWakeCost(c, out.cost);
    else if ("claudeCostTotal" in conv) c.claudeCostTotal = conv.claudeCostTotal;
    if (ok) for (const m of c.messages) if (pendingIds.has(m.id)) { m.delivered = true; m.summarizedBy = msg.id; }
    c.updatedAt = at;
  });
  return { status: msg.status, msg, live: Boolean(out.live), cost: out.cost, count: pending.length };
}

/**
 * applyAction más la memoria por proyecto (memory.*, 5.1), en la misma cadena que las demás
 * acciones. Misma firma y misma respuesta { ok, type, summary, undo, error }.
 */
export function applyAnyAction(action, opts = {}) {
  if (!String((action && action.type) || "").startsWith("memory.")) return applyAction(action, opts);
  const { internal = false, by = "asistente", log = (m) => console.error(m) } = opts;
  const failed = (type, error) => { log(`acción ${type} falló (${by}): ${error}`); return { ok: false, type, error }; };
  const v = validateAction(action, { internal });
  if (!v.ok) return Promise.resolve(failed(action.type, v.errors.join(" ")));
  return runSerialized(async () => {
    const a = v.action;
    try {
      const project = resolveMemoryProject(a.project);
      const r = applyMemory(await readMemory(project), { ...a, project });
      await writeMemory(project, r.content);
      return { ok: true, type: a.type, summary: r.summary, undo: r.undo };
    } catch (e) {
      return failed(a.type, String(e.message || e));
    }
  });
}

/** Deshace una acción que hizo el asistente en un mensaje. */
export async function undoChatAction({ convId, actionId, startSync }) {
  let out = null;
  // Todo dentro del update: dos "Deshacer" seguidos no aplican la inversa dos veces.
  const saved = await updateConversation(convId, async (conv) => {
    const msg = conv.messages.find((m) => (m.actions || []).some((a) => a.id === actionId));
    const act = msg && msg.actions.find((a) => a.id === actionId);
    if (!act) throw Object.assign(new Error("No existe esa acción."), { status: 404 });
    if (!act.ok || !act.undo) throw Object.assign(new Error("Esa acción no se puede deshacer."), { status: 400 });
    if (act.undone) throw Object.assign(new Error("Ya está deshecha."), { status: 409 });
    const r = await applyAnyAction(act.undo, { startSync, by: "user", internal: true });
    if (!r.ok) throw Object.assign(new Error(r.error), { status: 400 });
    const digest = digestFor(conv);
    act.undone = true;
    act.undoneSummary = r.summary;
    conv.digest = digestUndo(digest, act.summary || r.summary);
    out = { action: act, messageId: msg.id };
  });
  if (!saved) throw Object.assign(new Error("No existe esa conversación."), { status: 404 });
  return out;
}

/** Suma una respuesta de una sesión (inbox) a la conversación. No llama a ningún modelo. */
export async function appendAgentReply(convId, reply) {
  const msg = { id: randomUUID(), role: "agent", from: reply.from, project: reply.project || null, content: reply.text, ts: reply.at || new Date().toISOString(), source: reply.source || "api", delivered: false };
  const saved = await updateConversation(convId, (c) => { c.messages.push(msg); });
  return saved ? msg : null;
}
