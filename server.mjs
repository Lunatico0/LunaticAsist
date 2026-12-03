// Server http nativo del asistente (cero dependencias), solo en 127.0.0.1.
// Sirve la UI, expone la data de data/, el chat con streaming (SSE), los syncs
// y el scheduler interno. Lo personal (nombre, zona, carpetas) sale de profile.json.
import http from "node:http";
import { readFile, stat } from "node:fs/promises";
import { existsSync, createReadStream } from "node:fs";
import path from "node:path";
import {
  ROOT, readJson, writeJsonAtomic, getSettings, saveSettings, getState, updateState,
  listConversations, allConversations, getConversation, updateConversation, trashConversation, restoreConversation, purgeTrash, CHAT_DIR, DATA_DIR,
} from "./lib/store.mjs";
import { MAX_ATTACH_BYTES, saveAttachment, resolveAttachment, collectAttachments, contentTypeFor, purgeOrphanAttachments } from "./lib/attachments.mjs";
import { LiveChat, wakeAllowed, countWake, assistantName, liveDecision, applyWakeCost } from "./lib/livechat.mjs";
import { extractSuggestions } from "./public/suggest.js";
import { stripActionBlocks } from "./public/md.js";
import { assistantStatus, dueJobs, closingDecision, applyClosingAnswer, liveBlockReason, JOBS, applyWorkToday, applyPersonalMode, weeklyDue, WEEKLY_WEEKDAY, workFlowOn } from "./lib/schedule.mjs";
import { modelFor, effectiveModel } from "./lib/models.mjs";
import { localDateKey, localTime, zonedParts, addDays } from "./lib/time.mjs";
import { validatePlan, validateInbox, INBOX_STATUSES } from "./lib/validate.mjs";
import { TranscriptScanner } from "./lib/transcripts.mjs";
import { runSync, isSyncRunning, cancelAllSyncs } from "./lib/sync.mjs";
import { sendChat, stopChat, chatBusy, chatBusyWith, newConversation, undoChatAction, appendAgentReply, setLiveRunner, roleLive, runSessionTurn, contextPrompt, prepareResume, liveSystemPrompt, applyAnyAction } from "./lib/chat.mjs";
import { readMemory, writeMemory, resolveMemoryProject, wordCount, memoryFullError, MEMORY_MAX_WORDS, MEMORY_TEXT_MAX, appendMemory, memoryItems, removeMemoryLine } from "./lib/memory.mjs";
import { SessionTurnQueue, sessionTurnDecision, conversationWarm, warmMinutesLeft, coldTurnEstimate, resumeEstimates, clip, resumeMode } from "./lib/sessionturn.mjs";
import { validateReply, isDuplicateReply, importRepliesFromTimeline, replyKey } from "./lib/agentinbox.mjs";
import { projectFromSessionName } from "./lib/transcripts.mjs";
import { applyAction, readPersonal, readNotes, syncPlanTimes, runSerialized, onSessionOpened } from "./lib/actions-io.mjs";
import { EMPTY_QUEUE, normalizeQueueItem, addQueueItem, resolveQueueItem, discardQueueItem, reopenQueueItem, repliesWithoutItem, openItems, isOpenOn, closeDay } from "./lib/queue.mjs";
import os from "node:os";
import { EMPTY_SESSIONS, applySessionEvent, listSessions } from "./lib/sessions.mjs";
import { readLiveFiles, readProcStarts, liveSessions, livenessActions } from "./lib/liveness.mjs";
import { prepRemindersDue, snoozePrep, setMeetingPrep, meetingPrepState } from "./lib/prep.mjs";
import { applyPlan, applyInbox, validateAction } from "./lib/actions.mjs";
import { findOverlaps, toCalendarEvents } from "./lib/personal.mjs";
import { NotificationWatcher } from "./lib/notifications.mjs";
import { classifyImportance, isTruncated, quotaAllows, teamsRunningFrom } from "./lib/importance.mjs";
import { diffCalendars } from "./lib/caldiff.mjs";
import { runFullRead } from "./lib/fullread.mjs";
import { UiaWatcher, logRaw } from "./lib/uiawatch.mjs";
import { WidgetProcess, widgetShouldRun, noticeFromNovedad, noticeFromChat, noticeFromWake, effectsForNovedad, usageAlert, queueNotice, debriefNotice, debriefResultNotice, prepWithBrief, weeklyNotice } from "./lib/widget.mjs";
import { gateNotice, flushFocus, focusEvents } from "./lib/focus.mjs";
import { focusTurn, proposeTurn, freeFocusSlots, FOCUS_SLOT_MINUTES } from "./lib/slots.mjs";
import { readPeople } from "./lib/people.mjs";
import { ensureBrief, getBrief, readBriefs, briefLines } from "./lib/brief.mjs";
import { debriefDue, runDebrief, undoDebrief } from "./lib/debrief.mjs";
import { buildWeeklyReview, fetchMergedPrs, runWeekly, readWeekly, latestWeekly, acceptWeekly, discardWeekly, undoWeekly, weekRange } from "./lib/weekly.mjs";
import { summaryFields, summaryOf, updateDigest, digestFor } from "./lib/summary.mjs";
import { routeMessage } from "./lib/router.mjs";
import { launchTerminal } from "./lib/terminal.mjs";
import { teamsQuickPrompt, runQuick, estadoText, farewellText, costToday, conversationCost, quickPendingItem, recordLocalTurn } from "./lib/quick.mjs";
import { randomUUID } from "node:crypto";
import { deckSafe, createDeckNotifier } from "./lib/deck.mjs";
import { providerStatus, exhaustion } from "./lib/providers.mjs";
import { testProvider, saveProviderModel } from "./lib/aiproviders.mjs";
import { keystore, setKeystore, createKeystore } from "./lib/keystore.mjs";
import { soundLevel, soundRepeat, applyMute } from "./lib/sound.mjs";
import { execFile } from "node:child_process";
import { resolveClaudeBin, onRateLimitEvent, isTestServer } from "./lib/claude.mjs";
import { parseRateLimitEvent, mergeUsage, weeklyAlertKey, usageSummary, usageView, dailyUsageSnapshot, usageDayLog, dailyUsageView, dailyBudgetPct, savingState, backgroundSettings } from "./lib/usage.mjs";
import { showToast } from "./lib/notify.mjs";
import { fiveHourSince, costSince } from "./public/hoy.js";
import { readFollowups, writeFollowups, dueFollowups, markOverdue, followupCard, closeFollowupsFor, FOLLOWUP_ABOUT_MAX } from "./lib/followups.mjs";
import { readPlanner, writePlanner, pendingPlanner, markQueued, plannerCard } from "./lib/planner.mjs";
import { makeRunner, createGitWatch, sessionChanges, createTtlCache, watchedRepos, ghAuthState, WATCH_EVERY_MIN } from "./lib/gitwatch.mjs";
import { ghFetch, ghChanges, nextGhDoc, ghForSession, readGh, writeGh } from "./lib/ghwatch.mjs";
import { getProfile, publicProfile } from "./lib/profile.mjs";
import { stuckCandidate, stuckCheck, stuckCard, needsStuckCard, folderActivityMs, focusTerminal, remindStuck } from "./lib/stuck.mjs";
import { resolveView, resolveLocalArtifact, resolveAbsolute, contentTypeOf, cspFor, parseRange, isRawable, vistaToday, scanViewable, markdownPage, changeRequestText, createWatchHub, viewKind, withHiddenFix, VIEW_PREFIX, VIEW_WATCH_PREFIX } from "./lib/view.mjs";
import { createArtifactSync, artifactHash, artifactRequestText, ARTIFACTS_FILE, ARTIFACT_TICK_MS } from "./lib/artifacts.mjs";
import { LocalArtifactIndex, claudeProjectsRoot, lastUrlSegment, localArtifactLink, localArtifactCandidates, LOCAL_VIEW_PREFIX, LOCAL_WATCH_PREFIX } from "./lib/localartifacts.mjs";
import { createRecipeStore, recipeCommand, buildRecipeMessage, recipeChatText, findRecipe, fillRecipe, recipeForPalette, recipesFor, holeDefaults, RECIPES_FILE } from "./lib/recipes.mjs";
import { syncReplySkill } from "./lib/replyskill.mjs";

const PROFILE = getProfile();
const APP_NAME = PROFILE.app.name;

const PORT = Number(process.env.ASISTENTE_PORT || 4521);
const HOST = "127.0.0.1";
const URL_BASE = `http://${HOST}:${PORT}`;
const PUBLIC = path.join(ROOT, "public");
const VERSION = "1.0.0";
const startedAt = new Date();
// Para tests: sin procesos de escritorio (widget, vigías de Teams y de Windows).
const NO_DESKTOP = process.env.ASISTENTE_NO_DESKTOP === "1";
// Un server de test (sin escritorio o con datos temporales) no corre nada automático: ni syncs, ni
// preparaciones, ni importar respuestas, ni el proceso vivo. Gastaban uso real en cada corrida.
// Un test que necesite el scheduler lo prende con ASISTENTE_SCHEDULER=1 y un claude falso (ASISTENTE_FAKE_CLAUDE).
const AUTO = !isTestServer() || process.env.ASISTENTE_SCHEDULER === "1";

const STATIC = {
  "/": ["index.html", "text/html; charset=utf-8"],
  "/app.js": ["app.js", "text/javascript; charset=utf-8"],
  "/app.css": ["app.css", "text/css; charset=utf-8"],
  "/tokens.css": ["tokens.css", "text/css; charset=utf-8"],
  "/lg.css": ["lg.css", "text/css; charset=utf-8"],
  "/md.js": ["md.js", "text/javascript; charset=utf-8"],
  "/suggest.js": ["suggest.js", "text/javascript; charset=utf-8"],
  "/hoy.js": ["hoy.js", "text/javascript; charset=utf-8"],
  "/icons.js": ["icons.js", "text/javascript; charset=utf-8"],
  "/palette.js": ["palette.js", "text/javascript; charset=utf-8"],
  "/vista.js": ["vista.js", "text/javascript; charset=utf-8"],
  "/providers-ui.js": ["providers-ui.js", "text/javascript; charset=utf-8"],
  "/guia-ia.js": ["guia-ia.js", "text/javascript; charset=utf-8"],
  "/icon.svg": ["icon.svg", "image/svg+xml"],
};

// 5.2 paleta (Ctrl+K): lo que puede aplicar por POST /api/actions, y sus Deshacer (los guarda el
// server, por id; se pierden al reiniciar). Lo demás de la paleta usa las rutas de siempre.
const PALETTE_ACTIONS = new Set(["note.add", "note.done", "inbox.setStatus"]);
const PALETTE_UNDO_MAX = 50;
const paletteUndos = new Map();

/** Alguna acción aplicada tocó las notas de mejora: la vista Hoy las recarga. */
const touchesNotes = (actions) => (actions || []).some((a) => a && a.ok && String(a.type || "").startsWith("note."));

// ---------- SSE de eventos del server ----------
const clients = new Set();
function broadcast(event) {
  const data = `data: ${JSON.stringify({ ...event, at: new Date().toISOString() })}\n\n`;
  for (const res of clients) { try { res.write(data); } catch { clients.delete(res); } }
  // El deck (LunaticDeck) se entera por su propio evento, solo si cambió algo de lo suyo.
  if (DECK_TRIGGERS.has(event.type) && deckNotifier) deckNotifier.refresh().catch(() => {});
}
// Estado liviano para el deck (lib/deck.mjs). Sin timers en reposo: se recalcula donde ya se
// emiten estos eventos y mientras corre un turno del chat (ahí cambia "respondiendo").
const DECK_TRIGGERS = new Set(["chat-updated", "agent-reply", "data-changed"]);
let deckNotifier = null; // se arma después de `live`
/** Cuerpo de GET /api/deck y del evento SSE "deck". */
const deckNow = () => deckSafe(allConversations, { thinking: () => chatBusy() || live.busy });

// ---------- helpers http ----------
function json(res, code, data) {
  res.writeHead(code, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" });
  res.end(JSON.stringify(data));
}
async function readBody(req, limit = 1_000_000) {
  const chunks = [];
  let size = 0;
  for await (const c of req) {
    size += c.length;
    if (size > limit) throw Object.assign(new Error("Pedido demasiado grande."), { status: 413 });
    chunks.push(c);
  }
  const raw = Buffer.concat(chunks).toString("utf8");
  if (!raw) return {};
  try { return JSON.parse(raw); } catch { throw Object.assign(new Error("JSON inválido."), { status: 400 }); }
}
// Cuerpo binario (imágenes del chat): sin parsear, con tope de tamaño.
async function readRaw(req, limit) {
  const chunks = [];
  let size = 0;
  for await (const c of req) {
    size += c.length;
    if (size > limit) throw Object.assign(new Error("La imagen pasa los 10 MB."), { status: 413 });
    chunks.push(c);
  }
  return Buffer.concat(chunks);
}
// Imágenes del chat (v6): data/chat/adjuntos/<conversación>/. Se borran cuando la conversación se purga del todo.
const ATTACH_DIR = path.join(CHAT_DIR, "adjuntos");
// Solo pedidos desde la propia UI: frena que otra página del navegador le pegue al server.
function sameOrigin(req) {
  const o = req.headers.origin;
  if (!o) return true;
  return o === URL_BASE || o === `http://localhost:${PORT}`;
}

const httpError = (status, message) => Object.assign(new Error(message), { status });
/** Un tramo de la ruta decodificado; un % mal formado es un 400, no un 500. */
function decodeParam(s) {
  try { return decodeURIComponent(s); } catch { throw httpError(400, "La ruta tiene un % mal formado."); }
}

// Id corto para items nuevos del plan (mismo formato que lib/actions-io.mjs).
const shortId = () => randomUUID().slice(0, 8);

const pick = (o, keys) => Object.fromEntries(keys.filter((k) => o && k in o).map((k) => [k, o[k]]));

// ---------- novedades: vigía local de notificaciones de Windows ----------
const watcher = new NotificationWatcher({
  onNew: (n) => { onNovedad(n).catch((e) => console.error("novedad:", e)); },
});
// Banners del Teams nuevo (ventanas propias, no toasts de Windows): UI Automation por eventos.
const uia = new UiaWatcher({
  onBanner: (n) => { onNovedad(n).catch((e) => console.error("banner:", e)); },
  onRaw: (evt) => { logRaw(evt).catch(() => {}); },
});
// ---------- proceso vivo del chat (inbox nativo mientras vive) ----------
// Hora local en el log del vivo, para atribuir reinicios en server.log.
const liveStamp = (d = new Date()) => `${localDateKey(d)}T${localTime(d)}:${String(zonedParts(d).second).padStart(2, "0")}`;
const live = new LiveChat({
  cwd: PROFILE.workspace.cwd,
  log: (m) => console.log(`${liveStamp()} ${m}`),
  // Se reinicia si muere, con espera creciente (5 s, 10 s, 20 s... hasta 5 min).
  onExit: () => { if (!shuttingDown) setTimeout(() => ensureLive().catch(() => {}), Math.min(300000, 5000 * 2 ** Math.min(6, live.restarts++))); },
  onWake: (w) => onLiveWake(w).catch((e) => console.error("vivo:", e)),
});
deckNotifier = createDeckNotifier({
  load: allConversations,
  thinking: () => chatBusy() || live.busy,
  emit: (deck) => {
    const frame = `event: deck\ndata: ${JSON.stringify(deck)}\n\n`;
    for (const res of clients) { try { res.write(frame); } catch { clients.delete(res); } }
  },
});
let shuttingDown = false;
/**
 * Arranca el proceso vivo para la conversación pedida (o la activa) si corresponde; si no, lo cierra.
 * Uno que ya corre en otra conversación se deja ahí: reiniciarlo cuesta todo el contexto otra vez.
 */
async function ensureLive(convId, { full = false } = {}) {
  if (!AUTO) return;
  const [settings, st] = await Promise.all([getSettings(), getState()]);
  const today = localDateKey();
  const id = convId || st.activeConv;
  // La hora de cierre no corta el vivo: solo "Cerrar" (cerrado por hoy). Cada corte loguea su razón.
  // Modo ahorro: tope de despertares a la mitad, y desde el 95 % semanal el vivo no queda despierto.
  // El modelo del vivo sigue siendo el del chat (cambiarlo pierde la cache de la conversación).
  const sv = savingNow(settings, st);
  const wakeMax = backgroundSettings(settings, sv).autoWakeDailyMax;
  const block = liveBlockReason(new Date(), settings, st, { wakeOk: wakeAllowed(st.liveWakes, today, wakeMax), convId: id, backgroundOk: sv.backgroundAllowed });
  const ok = !block;
  let conv = ok ? await getConversation(id) : null;
  const d = liveDecision({ ok, conv, alive: live.alive, liveConvId: live.convId, busy: live.busy });
  if (d === "stop") live.stop(block || "la conversación activa no existe");
  // El vivo quieto en esta conversación también se revisa: si se enfrió, sigue en la sesión liviana.
  const here = live.alive && conv && live.convId === conv.id && !live.busy;
  if (d !== "start" && !here) return;
  // Fría: sesión nueva liviana en vez de --resume (o la original con "Retomar completo").
  conv = (await prepareResume(conv.id, { full })) || conv;
  if (here && live.sessionId === conv.claudeSessionId) return;
  live.start({ convId: conv.id, sessionId: conv.claudeSessionId, resume: Boolean(conv.claudeStarted), systemPrompt: liveSystemPrompt(conv, roleLive(assistantName(conv.id))), primed: Boolean(conv.lightResume), model: effectiveModel(settings, "chat", { saving: sv.on }), costBase: conv.claudeCostTotal });
}
/** Antes de un turno con "Pensar más": si el vivo está en esta conversación, se espera a que termine y se cierra (dos procesos sobre la misma sesión se pisan). */
async function releaseLiveForThink(convId) {
  if (!live.alive || live.convId !== convId) return;
  for (let i = 0; i < 360 && live.busy; i++) await new Promise((r) => setTimeout(r, 500));
  live.stop("Pensar más");
}
// El chat usa el proceso vivo si está en esa conversación; si está ocupado con un despertar, espera.
setLiveRunner(async (conv) => {
  if (!live.alive || live.convId !== conv.id) return null;
  // El turno rotó a una sesión liviana y el vivo sigue en la vieja: va por claude -p y el vivo se cierra.
  if (live.sessionId !== conv.claudeSessionId) { if (!live.busy) live.stop("sesión nueva liviana"); return null; }
  for (let i = 0; i < 360 && live.wake; i++) await new Promise((r) => setTimeout(r, 500));
  if (live.alive && !live.busy) return live;
  // Sigue ocupado: se cierra para no tener dos procesos escribiendo la misma sesión; el turno va por --resume.
  if (live.alive) live.stop("ocupado demasiado tiempo");
  return null;
});
/** Otra sesión le contestó al proceso vivo y la procesó: va al chat y al widget, y cuenta para el tope. */
async function onLiveWake(w) {
  const settings = await getSettings();
  const today = localDateKey();
  let counter = null;
  await updateState((s) => { counter = countWake(s.liveWakes, today); return { ...s, liveWakes: counter }; });
  const { clean, suggestions } = extractSuggestions(w.text || "");
  const { content, summary } = summaryFields(stripActionBlocks(clean).trim());
  const conv = (w.text || w.peerText) ? await updateConversation(w.convId, (c) => {
    const at = new Date().toISOString();
    if (w.peerText) c.messages.push({ id: `wake-in-${Date.now()}`, role: "agent", from: w.from || "otra sesión", project: null, content: w.peerText, ts: at, source: "vivo", delivered: true });
    if (content) {
      const msg = { id: `wake-${Date.now()}`, role: "assistant", content, summary, ts: at, status: w.ok === false ? "error" : "ok", wake: true, from: w.from || null, cost: w.cost, usage: w.usage, suggestions };
      const digest = digestFor(c);
      c.messages.push(msg);
      c.digest = updateDigest(digest, { msg });
    }
    // El vivo ya escribió en su sesión: el próximo turno es --resume (aunque haya arrancado con --session-id).
    // El total de sesión es el de la sesión del vivo: si la conversación ya rotó, no se mezcla.
    if (live.sessionId && live.sessionId === c.claudeSessionId) c.claudeStarted = true;
    if (!live.sessionId || live.sessionId === c.claudeSessionId) applyWakeCost(c, w.cost);
    c.updatedAt = at;
  }) : null;
  if (conv) {
    broadcast({ type: "chat-updated", convId: conv.id, from: "agent" });
    notifyWidget(noticeFromWake({ from: w.from, content, summary, suggestions, status: w.ok === false ? "error" : "ok" }, w.peerText));
  }
  const wakeMax = backgroundSettings(settings, savingNow(settings, await getState())).autoWakeDailyMax;
  if (!wakeAllowed(counter, today, wakeMax)) {
    live.stop("tope de despertares del día");
    console.log(`vivo: tope de ${wakeMax} despertares; las respuestas caen al buzón`);
  }
}

// Widget de escritorio: proceso WPF aparte que escucha los avisos por SSE.
const widget = new WidgetProcess({ baseUrl: URL_BASE, title: APP_NAME });
/** Manda el aviso al widget con el nivel de sonido que decide el server (lib/sound.mjs); el widget solo lo reproduce. */
function sendWidget(notice) {
  if (!notice) return;
  Promise.all([getSettings(), getState()])
    .then(([settings, state]) => { const sound = soundLevel(notice, settings, state, new Date()); broadcast({ type: "widget", ...notice, sound, repeat: soundRepeat(sound) }); })
    .catch(() => broadcast({ type: "widget", ...notice, sound: null, repeat: null }));
}

/**
 * Modo foco (2.4, lib/focus.mjs): durante una reunión del calendario lo que no es urgente espera en
 * data/state.json y sale junto al terminar. En cadena para que los avisos salgan en el orden en que llegaron.
 * Un bloque personal con focus: true (4.3) cuenta como reunión.
 */
let widgetChain = Promise.resolve();
function notifyWidget(notice) {
  if (!notice) return;
  widgetChain = widgetChain.then(async () => {
    const [settings, cal, personal] = await Promise.all([getSettings(), readJson("calendar.json"), readPersonal()]);
    for (const n of await gateNotice(notice, { settings, events: focusEvents(cal && cal.events, personal), now: new Date() })) sendWidget(n);
  }).catch((e) => { console.error("modo foco:", e); sendWidget(notice); });
}

/**
 * Al terminar la reunión, el resumen de lo que esperó (también sin avisos nuevos: lo llama tick) y el
 * "¿Cómo salió?" (4.2, lib/debrief.mjs). Si tocan los dos juntos van en una sola burbuja, nunca dos.
 */
function focusTick(now, settings) {
  widgetChain = widgetChain.then(async () => {
    const [cal, personal] = await Promise.all([readJson("calendar.json"), readPersonal()]);
    const events = (cal && cal.events) || [];
    const sum = await flushFocus({ settings, events: focusEvents(events, personal), now });
    // El "¿Cómo salió?" es solo de las reuniones de Outlook, no de los bloques de foco personales.
    const ask = await debriefCheck(now, settings, events);
    sendWidget(ask ? debriefNotice(ask, sum) : sum);
  }).catch((e) => console.error("modo foco:", e));
  return widgetChain;
}

/** La reunión de Outlook que terminó recién y no se preguntó (la marca como preguntada), o null. */
async function debriefCheck(now, settings, events) {
  if (!settings || settings.debriefPrompt === false) return null;
  const st = await getState();
  if (!assistantStatus(now, settings, st).on) return null;
  const r = debriefDue(events, st.debriefAsked || [], now);
  if (!r.ended.length) return null;
  await updateState((s) => ({ ...s, debriefAsked: [...(s.debriefAsked || []), ...r.ended].slice(-200) }));
  return r.event;
}
// Un reparto por vez: el segundo "¿Cómo salió?" mientras corre el primero recibe 409.
let debriefBusy = false;

// ---------- turno de sesión: lo que llega al buzón se resume al instante ----------
// Uno por vez, después de un turno en curso (chat o vivo), y lo que llega junto va en uno solo.
const sessionTurns = new SessionTurnQueue({
  isBusy: () => chatBusy() || live.busy,
  run: (id) => runSessionFor(id),
  log: (m) => console.log(`${liveStamp()} ${m}`),
});
// "Procesar ahora" de la cola: convId -> resolver que espera la ruta. Es una acción explícita del
// usuario: corre como caliente, no la frena el tope de despertares ni cuenta en él. El resolver
// recibe { ok: true } justo antes de arrancar el turno, o { ok: false, error } si no corre.
// Cada entrada es { resolve, itemId }: si el turno falla, el ítem se reabre.
const explicitTurns = new Map();
async function sessionDecision(convId, { force = false } = {}) {
  const [settings, state, conv] = await Promise.all([getSettings(), getState(), getConversation(convId)]);
  const now = new Date();
  const warm = force || conversationWarm({ now, liveHere: live.alive && live.convId === convId, messages: conv ? conv.messages : [] });
  // Modo ahorro: el turno de sesión es de fondo. Sesión nueva con Haiku y tope a la mitad (backgroundSettings);
  // desde el 95 % semanal no corre solo. "Procesar ahora" (force) es manual: no lo frena.
  const sv = savingNow(settings, state, now);
  const bg = backgroundSettings(settings, sv);
  const d = !force && !sv.backgroundAllowed ? { action: "inbox", reason: "modo ahorro" } : sessionTurnDecision({ now, today: localDateKey(), settings: bg, state, warm });
  // El server de test nunca corre claude; "ask" sí queda: solo arma un ítem de la cola.
  return { settings: bg, d: AUTO || d.action === "ask" ? d : { action: "inbox", reason: "server de test" } };
}
const replyNotice = (from, text) => ({ kind: "agent", title: `Respuesta de ${from}`, text: text.length > 240 ? text.slice(0, 240) + "…" : text, open: "#/chat" });
/** Pasado el tope de despertares: UN aviso por día al widget. */
async function capNotice(settings) {
  const today = localDateKey();
  let first = false;
  await updateState((s) => { if (s.wakeCapNotice === today) return s; first = true; return { ...s, wakeCapNotice: today }; });
  if (!first) return;
  console.log(`${liveStamp()} turno de sesión: tope de ${settings.autoWakeDailyMax} despertares; las respuestas quedan en el buzón`);
  notifyWidget({ kind: "agent", title: "Tope de despertares del día", text: `Llegué a los ${settings.autoWakeDailyMax} despertares de hoy: las respuestas de las sesiones quedan en el buzón y te las paso en tu próximo mensaje.`, open: "#/chat" });
}
/**
 * Una respuesta nueva en el buzón: turno de sesión si corresponde; si no, aviso crudo como antes.
 * Si la respuesta armó un ítem de la cola (queued), o arma uno frío, el aviso es el del ítem, con sus botones.
 * Una respuesta con su propio ítem (una pregunta) que llega fría no arma la fría: alcanza con su ítem.
 */
async function routeReply(item, queued = null) {
  const { settings, d } = await sessionDecision(item.convId);
  if (d.action === "run") { if (queued) notifyWidget(queueNotice(queued)); sessionTurns.notify(item.convId); return; }
  const reply = { from: item.from, project: item.project || null, content: item.text };
  const cold = d.action === "ask" ? await addColdItem(item.convId, [reply]).catch((e) => { console.error("cola:", e); return null; }) : null;
  notifyWidget(cold || queued ? queueNotice(queued || cold) : replyNotice(item.from, item.text));
  if (d.action === "cap") await capNotice(settings);
}
/** Corre el turno de sesión de una conversación: resumen en el chat, costo, tope y aviso al widget. */
async function runSessionFor(convId) {
  const explicit = explicitTurns.get(convId) || null;
  if (explicit) explicitTurns.delete(convId);
  const tell = (out) => explicit.resolve(out);
  let settings, d;
  try {
    ({ settings, d } = await sessionDecision(convId, { force: Boolean(explicit) }));
    if (explicit) {
      // "cap" es la última condición de sessionTurnDecision: con cap todo lo demás ya dio bien.
      if (d.action !== "run" && d.action !== "cap") return tell({ ok: false, error: `No pude procesarla ahora (${d.reason || d.action}).` });
      const conv = await getConversation(convId);
      if (!conv || !conv.messages.some((m) => m.role === "agent" && !m.delivered)) return tell({ ok: false, empty: true, error: "No hay respuestas pendientes en esa conversación." });
      // Chat o vivo ocupados, o un mensaje del usuario retiene la cola (puede estar entre su
      // settle y sendChat): este turno le sacaría el chat y su mensaje fallaría ya con el 200 mandado.
      if (sessionTurns.blocked()) return tell({ ok: false, error: "Hay una respuesta en curso: probá de nuevo en un rato." });
      // Sin await entre el aviso y el arranque: nadie se mete en el medio.
      tell({ ok: true });
    }
  } catch (e) {
    // La entrada de explicitTurns ya se borró: si no se contesta acá, el pedido de "Procesar ahora" queda colgado.
    if (explicit) { tell({ ok: false, error: String((e && e.message) || e) }); await reopenResolved(explicit.itemId); }
    throw e;
  }
  if (!explicit && d.action !== "run") {
    // Cambió entre que llegó y la ventana: queda para el próximo mensaje, con el aviso crudo.
    const conv = await getConversation(convId);
    const pending = conv ? conv.messages.filter((m) => m.role === "agent" && !m.delivered) : [];
    const cold = pending.length && d.action === "ask" ? await addColdItem(convId, pending).catch((e) => { console.error("cola:", e); return null; }) : null;
    if (cold) notifyWidget(queueNotice(cold));
    else if (pending.length) notifyWidget(replyNotice(pending.map((m) => m.from).join(", "), clip(pending.at(-1).content, 240)));
    if (d.action === "cap") await capNotice(settings);
    return;
  }
  let r;
  try { r = await runSessionTurn({ convId, settings, saving: await savingOn() }); } catch (e) { if (explicit) await reopenResolved(explicit.itemId); throw e; }
  // "Procesar ahora" que no llegó a procesar (turno con error u ocupado): el ítem vuelve a abrirse.
  if (explicit && (r.status === "error" || r.status === "busy")) await reopenResolved(explicit.itemId);
  if (r.status === "busy") { if (!explicit) sessionTurns.notify(convId); return; }
  // "Procesar ahora" que encontró todo ya leído (otro turno se las llevó entre el chequeo y este):
  // el ítem se cierra como "Ya no había respuestas pendientes", no como procesado.
  if (r.status === "empty") { if (explicit) await closeColdAs(explicit.itemId, COLD_EMPTY); return; }
  const today = localDateKey();
  if (!explicit) await updateState((s) => ({ ...s, liveWakes: countWake(s.liveWakes, today) }));
  broadcast({ type: "chat-updated", convId, from: "agent" });
  notifyWidget(noticeFromWake(r.msg));
  console.log(`${liveStamp()} turno de sesión: ${r.count} respuesta(s) de ${r.msg.from} por ${r.live ? "el vivo" : "--resume"}, ${r.status}${typeof r.cost === "number" ? `, US$ ${r.cost.toFixed(3)}` : ""}${r.msg.error ? ` (${r.msg.error})` : ""}`);
}
/** Reabre un ítem resuelto cuando lo que lo resolvió falló ("Procesar ahora", acción local); si ya no está resuelto, no hace nada. */
async function reopenResolved(itemId) {
  await updateQueue((q) => {
    const it = q.items.find((x) => x.id === itemId);
    return it && it.status === "resolved" ? reopenQueueItem(q, itemId, new Date()) : null;
  }).catch((e) => console.error("cola:", e));
}
async function ensureWidget() {
  if (NO_DESKTOP) return;
  const [settings, st] = await Promise.all([getSettings(), getState()]);
  widget.ensure(widgetShouldRun(settings, st, new Date()));
}
// Las escrituras de novedades.json van en serie (llegan varias juntas y el "leer completo" escribe después).
let novChain = Promise.resolve();
function updateNovedades(fn) {
  const run = novChain.catch(() => {}).then(async () => {
    const doc = (await readJson("novedades.json")) || { version: 1, items: [] };
    const out = (await fn(doc)) || doc;
    out.items = out.items.slice(0, 150);
    await writeJsonAtomic("novedades.json", out);
    return out;
  });
  novChain = run;
  return run;
}

const CAL_NOTIF_WINDOW_MS = 10 * 60 * 1000;
let lastCalNotifSync = 0;

async function onNovedad(n) {
  if (n.via !== "banner") await updateState((s) => ({ ...s, wpnCursor: { order: watcher.cursor.order, arrival: String(watcher.cursor.arrival) } }));
  if (n.source !== "teams" && n.source !== "outlook") return; // WhatsApp y el resto no se guardan
  const settings = await getSettings();
  // Sin trabajo hoy, inactivo, vacaciones o cerrado: no se mira Teams ni Outlook (el cursor ya quedó guardado).
  if (!workFlowOn(new Date(), settings, await getState())) return;
  const imp = classifyImportance(n, { groups: settings.importantGroups, people: settings.importantPeople });
  const item = { ...n, important: imp.important, reason: imp.reason, sender: imp.sender, chat: imp.chat, text: imp.text, seen: !imp.important };
  let dup = false;
  await updateNovedades((doc) => {
    if (doc.items.some((x) => x.id === n.id)) { dup = true; return doc; }
    doc.items.unshift(item);
    return doc;
  });
  if (dup) return;
  broadcast({ type: "novedad", item });
  // Un mensaje de esa persona cierra sus seguimientos abiertos: por reloj, sin tokens.
  if (n.source === "teams" && item.sender) {
    runSerialized(() => closeFollowupsFor([{ from: item.sender, at: n.at || new Date().toISOString() }])).catch((e) => console.error("seguimientos:", e));
  }
  const fx = effectsForNovedad(item, settings);
  notifyWidget(fx.widget);
  // Modo ahorro: la ventana del sync se duplica y la lectura completa usa Haiku con tope a la mitad.
  // Desde el 95 % semanal ninguno de los dos corre solo (el botón de la novedad sí).
  const sv = savingNow(settings, await getState());
  if (fx.calendarSync) {
    // UN sync por tanda de avisos de reunión: ventana de 10 min.
    if (sv.backgroundAllowed && !isSyncRunning("calendar") && Date.now() - lastCalNotifSync > CAL_NOTIF_WINDOW_MS * sv.intervalFactor) {
      lastCalNotifSync = Date.now();
      startSync("calendar", "notificación").catch(() => {});
    }
    return;
  }
  if (fx.fullRead && sv.backgroundAllowed) fullReadFor(item, backgroundSettings(settings, sv)).then((r) => r.done).catch((e) => console.error("leer completo:", e));
}

/**
 * Pide el mensaje completo UNA vez por notificación y con tope diario. manual (el botón de la
 * novedad) vuelve a pedirlo aunque ya se haya intentado, con el mismo tope. Devuelve
 * { status: "repetido" | "cupo" | "leyendo", done } con done la promesa de la lectura.
 */
async function fullReadFor(item, settings, { manual = false } = {}) {
  const st = await getState();
  const fr = st.fullReads || {};
  if (!manual && (fr.ids || []).includes(item.id)) return { status: "repetido", done: Promise.resolve() };
  if (!quotaAllows(fr, new Date(), settings.fullReadDailyMax)) {
    await updateNovedades((doc) => { const x = doc.items.find((i) => i.id === item.id); if (x) x.full = { status: "cupo" }; return doc; });
    broadcast({ type: "novedad-update", id: item.id });
    return { status: "cupo", done: Promise.resolve() };
  }
  const today = localDateKey(new Date());
  await updateState((s) => {
    const q = s.fullReads && s.fullReads.date === today ? s.fullReads : { date: today, count: 0, ids: (s.fullReads && s.fullReads.ids) || [] };
    return { ...s, fullReads: { date: today, count: (q.count || 0) + 1, ids: [...(q.ids || []), item.id].slice(-300) } };
  });
  await updateNovedades((doc) => { const x = doc.items.find((i) => i.id === item.id); if (x) x.full = { status: "leyendo" }; return doc; });
  broadcast({ type: "novedad-update", id: item.id });
  const done = (async () => {
    const r = await runFullRead(item, { model: modelFor(settings, "sync") });
    const full = r.ok
      ? { status: r.found && r.text ? "ok" : "no-encontrado", text: r.text || "", link: r.link || null, cost: r.cost ?? null, usage: r.usage || null, ms: r.ms }
      : { status: "error", error: r.error, cost: r.cost ?? null, ms: r.ms };
    await updateNovedades((doc) => { const x = doc.items.find((i) => i.id === item.id); if (x) x.full = full; return doc; });
    broadcast({ type: "novedad-update", id: item.id });
  })();
  return { status: "leyendo", done };
}

/** Después de un sync de calendario: lo que cambió, como novedades legibles. */
async function calendarChanges(prev, reason) {
  const next = await readJson("calendar.json");
  const changes = diffCalendars(prev, next, { now: new Date() });
  if (!changes.length) return;
  const at = new Date().toISOString();
  const items = changes.map((c, i) => ({
    id: `cal-${Date.now()}-${i}`, source: "calendario", kind: "calendar-change", change: c.change, title: c.text, body: "",
    at, important: true, reason: "calendario", seen: false, eventId: c.id, trigger: reason,
  }));
  await updateNovedades((doc) => { doc.items.unshift(...items.reverse()); return doc; });
  for (const it of items) broadcast({ type: "novedad", item: it });
  if (items.length) notifyWidget({ kind: "calendar", title: "Cambios en tu calendario", text: items.map((i) => i.title).join(". "), open: "#/calendario" });
}

// ¿Teams está abierto? Sin Teams corriendo no llegan toasts.
let teamsRunning = null;
function checkTeams() {
  if (process.platform !== "win32") return;
  execFile("tasklist", ["/FI", "IMAGENAME eq ms-teams.exe", "/FO", "CSV", "/NH"], { windowsHide: true, timeout: 10000 }, (err, out) => {
    const now = err ? null : teamsRunningFrom(out);
    if (now !== teamsRunning) { teamsRunning = now; broadcast({ type: "teams", running: now }); }
  });
}

// ---------- estado y scheduler ----------
// ASISTENTE_TRANSCRIPTS: otra carpeta de transcripts, solo en un server de test (3.3).
const scanner = new TranscriptScanner({ days: 7, root: (isTestServer() && process.env.ASISTENTE_TRANSCRIPTS) || undefined });
const jobLog = []; // últimos eventos de jobs, para la UI

/** Opciones del uso del día para usageView y usageSummary: la base de hoy y el presupuesto de Ajustes. */
const usageOpts = (state, settings) => ({ dailySnap: (state && state.usageDaily) || null, dailyBudgetPct: dailyBudgetPct(settings) });

/** Modo ahorro de ahora (lib/usage.mjs savingState): con el dato de uso viejo sigue la última decisión guardada. */
function savingNow(settings, state, now = new Date()) {
  return savingState({ usage: (state && state.usage) || null, now, setting: settings && settings.savingMode, prev: (state && state.saving) || null });
}
/** ¿Está prendido el modo ahorro ahora? Lo usan los trabajos que bajan de opus a sonnet (lib/models.mjs effectiveModel). */
async function savingOn(settings) {
  const s = settings || (await getSettings());
  return savingNow(s, await getState()).on;
}
/** ¿Cambió la decisión automática? Solo se guarda con datos frescos (savingState no decide con viejos). */
const savingChanged = (prev, decision) => !prev || Boolean(prev.on) !== Boolean(decision.on) || (prev.reasons || []).join() !== (decision.reasons || []).join();

/** Costo de hoy de todas las conversaciones: { usd, inputTokens, outputTokens } (usd null si no hubo costo). */
async function costTodayDetail(now, usage = null) {
  const today = localDateKey(now);
  // Corre en cada /api/status: allConversations no relee ni parsea lo que no cambió.
  const convs = await allConversations();
  const messages = convs.flatMap((c) => (c.messages || []).filter((m) => m && m.ts && localDateKey(new Date(m.ts)) === today));
  const { inputTokens, outputTokens } = conversationCost({ messages });
  // usdFiveHour: lo gastado desde que arrancó la ventana de 5 h (con el % usado de la ventana arma el costo de la fría en % del límite).
  const since = fiveHourSince(usage, now);
  return { usd: costToday(convs, now), inputTokens, outputTokens, usdFiveHour: since === null ? null : costSince(convs, since) };
}

async function statusPayload() {
  const now = new Date();
  const [settings, state] = await Promise.all([getSettings(), getState()]);
  const closing = state.closing || {};
  const today = localDateKey(now);
  return {
    version: VERSION, now: now.toISOString(), today: localDateKey(now), startedAt: startedAt.toISOString(),
    settings, assistant: assistantStatus(now, settings, state),
    jobs: Object.fromEntries(Object.keys(JOBS).map((k) => [k, {
      running: isSyncRunning(k), lastRun: state.lastRuns?.[k] || null, lastResult: state.lastResults?.[k] || null, from: JOBS[k].from,
    }])),
    closing: { pending: closingDecision(now, settings, closing, state) === "pending", ...closing },
    workToday: state.workToday === localDateKey(now),
    personalToday: state.personalToday === localDateKey(now),
    chatBusy: chatBusy(), claudeBin: Boolean(resolveClaudeBin()), log: jobLog.slice(-20),
    // Lo que muestra la UI nueva: el vivo (lo mismo que /api/agents), despertares, costo y uso de hoy.
    live: { alive: live.alive, name: live.stats.name },
    wakes: { today: state.liveWakes && state.liveWakes.date === today ? state.liveWakes.count : 0, max: settings.autoWakeDailyMax },
    costToday: await costTodayDetail(now, state.usage),
    // Costo en US$ de retomar una conversación fría (resumen y completa): la ayuda del compositor lo pasa a % con el ratio de 5 h.
    resumeEstimate: resumeEstimates(await allConversations()),
    usage: dailyUsageView(state.usageDaily, state.usage, dailyBudgetPct(settings), now),
    saving: savingNow(settings, state, now),
    dataDir: DATA_DIR,
  };
}

// Camino barato del chat (lib/router.mjs): comandos de terminal, /estado, despedida y consultas
// rápidas. Nunca usan el proceso vivo ni lo cierran.
const terminalMessage = (cmd) => `Abrí una terminal con \`${cmd}\`. Lo que cambies ahí (login, permisos) lo toma el chat cuando se reinicia el vivo.`;

async function estadoData(now) {
  const [settings, state, convs] = await Promise.all([getSettings(), getState(), listConversations()]);
  const today = localDateKey(now);
  const todays = await Promise.all(convs.filter((c) => c.updatedAt && localDateKey(new Date(c.updatedAt)) === today).map((c) => getConversation(c.id)));
  return {
    assistant: assistantStatus(now, settings, state), liveAlive: live.alive,
    wakes: state.liveWakes && state.liveWakes.date === today ? state.liveWakes.count : 0, wakesMax: settings.autoWakeDailyMax,
    costToday: costToday(todays.filter(Boolean), now),
  };
}

/** Reservar foco y proponer horarios (4.3, lib/slots.mjs): pedidos del usuario, en primer plano. */
async function slotsAnswer(route, settings, now) {
  const saving = await savingOn(settings);
  if (route.command === "horarios") return proposeTurn({ args: route.args, now, settings, saving, people: await readPeople() });
  const [cal, personal] = await Promise.all([readJson("calendar.json"), readPersonal()]);
  return focusTurn({
    args: route.args, now, settings, saving, events: (cal && cal.events) || [], personal,
    apply: (a) => applyAction(a, { by: "asistente" }),
  });
}

async function quickAnswer(command, settings, now) {
  if (command === "teams") {
    const data = teamsQuickPrompt(await readJson("novedades.json"), now);
    if (!data) return { ok: true, text: "No hay novedades importantes de Teams hoy." };
    return runQuick({ command, prompt: data, settings, saving: await savingOn(settings) });
  }
  return runQuick({ command, prompt: await contextPrompt(), settings, saving: await savingOn(settings) });
}

// Lo que el router manda a guardar sin claude: "acordate de que en <proyecto> ...", "nota: ..." y "plan: ...".
const CAPTURE_COMMANDS = new Set(["memoria", "nota", "plan"]);
/** La acción de cada captura. "plan: ..." va al plan de hoy, sin hora. */
function captureAction(route, now) {
  const { text, project } = route.args || {};
  if (route.command === "memoria") return { type: "memory.add", project, text };
  if (route.command === "nota") return { type: "note.add", text };
  return { type: "plan.add", date: localDateKey(now), time: null, text };
}

async function localTurn(route, { convId, text, send }) {
  const now = new Date();
  if (!(await getConversation(convId))) throw Object.assign(new Error("No existe esa conversación."), { status: 404 });
  const userMsg = { id: randomUUID(), role: "user", content: text, ts: now.toISOString() };
  const quick = route.kind === "quick";
  send({ type: "start", provider: quick ? "claude" : "local", userMessage: userMsg });
  const msg = { id: randomUUID(), role: "assistant", content: "", provider: quick ? "claude" : "local", command: route.command, status: "ok" };
  let pending = null;
  if (route.kind === "terminal") {
    const r = launchTerminal(route.command, { cwd: ROOT, log: (l) => console.log(`${liveStamp()} ${l}`) });
    msg.local = true; msg.terminal = true;
    if (r.ok) msg.content = terminalMessage(route.command);
    else { msg.status = "error"; msg.error = `No pude abrir la terminal: ${r.error}`; }
  } else if (route.command === "estado") {
    msg.local = true; msg.content = estadoText(await estadoData(now));
  } else if (route.command === "farewell") {
    msg.local = true; msg.content = farewellText(now);
  } else if (route.command === "receta") {
    msg.local = true; msg.content = route.reply;
  } else if (CAPTURE_COMMANDS.has(route.command)) {
    // 5.1 y 5.3: se guarda sin claude, con Deshacer como las acciones del chat.
    msg.local = true;
    const r = await applyAnyAction(captureAction(route, now), { by: "user" });
    if (r.ok) {
      msg.content = r.summary;
      msg.actions = [{ id: randomUUID().slice(0, 8), type: r.type, ok: true, summary: r.summary, error: null, undo: r.undo || null, undone: false }];
      broadcast({ type: "data-changed" });
    } else { msg.status = "error"; msg.error = r.error; }
  } else if (route.command === "foco" || route.command === "horarios") {
    const r = await slotsAnswer(route, await getSettings(), now);
    msg.quick = true; msg.cost = r.cost; msg.usage = r.usage;
    if (r.ok) { msg.content = r.text; pending = quickPendingItem(route.command, r.text); }
    else { msg.status = "error"; msg.error = r.text; }
    // El bloque personal guardado va con Deshacer, como las acciones del chat.
    if (r.actions && r.actions.length) {
      msg.actions = r.actions.map((a) => ({ id: randomUUID().slice(0, 8), ...a }));
      broadcast({ type: "personal" });
    }
  } else {
    const r = await quickAnswer(route.command, await getSettings(), now);
    msg.quick = true; msg.cost = r.cost; msg.usage = r.usage;
    if (r.ok) { msg.content = r.text; pending = quickPendingItem(route.command, r.text); }
    else { msg.status = "error"; msg.error = r.text; }
  }
  msg.ts = new Date().toISOString();
  const saved = await updateConversation(convId, (c) => { recordLocalTurn(c, { userMsg, msg, quickPending: pending }); });
  send({ type: "done", message: msg, title: saved ? saved.title : undefined, summary: summaryOf(msg) || null });
  return msg;
}

async function startSync(kind, reason) {
  if (isSyncRunning(kind)) return { ok: false, error: "Ya se está sincronizando." };
  const settings = await getSettings();
  // Modo ahorro: el sync va con Haiku, también el manual. Lo automático además lo frenan tick y onNovedad desde el 95 %.
  const svSync = savingNow(settings, await getState());
  const syncModel = effectiveModel(backgroundSettings(settings, svSync), "sync", { saving: svSync.on });
  const prevCalendar = kind === "calendar" ? await readJson("calendar.json") : null;
  await updateState((s) => ({ ...s, lastRuns: { ...(s.lastRuns || {}), [kind]: new Date().toISOString() } }));
  broadcast({ type: "sync", kind, phase: "start", reason });
  jobLog.push({ at: new Date().toISOString(), kind, phase: "start", reason });
  const result = await runSync(kind, {
    model: syncModel,
    onProgress: (p) => { if (p.phase === "tool") broadcast({ type: "sync", kind, phase: "tool", tool: p.tool }); },
  });
  const summary = { ok: result.ok, at: new Date().toISOString(), error: result.error || null, count: result.count ?? null, limited: Boolean(result.limited), ms: result.ms, cost: result.cost ?? null, usage: result.usage || null };
  await updateState((s) => ({ ...s, lastResults: { ...(s.lastResults || {}), [kind]: summary } }));
  jobLog.push({ at: summary.at, kind, phase: result.ok ? "ok" : "error", error: summary.error, count: summary.count });
  if (jobLog.length > 100) jobLog.splice(0, jobLog.length - 100);
  broadcast({ type: "sync", kind, phase: result.ok ? "done" : "error", result: summary });
  if (kind === "calendar" && result.ok) {
    await calendarChanges(prevCalendar, reason).catch((e) => console.error("diff:", e));
    // Si una reunión se movió, la hora de su preparación se recalcula.
    const r = await syncPlanTimes().catch(() => ({ changes: [] }));
    if (r.changes && r.changes.length) broadcast({ type: "data-changed" });
  }
  if (kind === "mail" && result.ok) await plannerTick(new Date()).catch((e) => console.error("planner:", e));
  return summary;
}

let firstTick = true;
async function tick() {
  try {
    const now = new Date();
    const [settings, state] = await Promise.all([getSettings(), getState()]);
    // Modo ahorro: la decisión con datos frescos se guarda (con datos viejos manda la última). Desde el
    // 95 % semanal los syncs no corren solos; en ahorro el de mail repite cada 4 h en vez de 2 (dueJobs).
    const sv = savingNow(settings, state, now);
    if (!sv.stale && sv.decision.at && savingChanged(state.saving, sv.decision)) {
      await updateState((s) => ({ ...s, saving: sv.decision }));
      broadcast({ type: "saving", saving: sv });
    }
    for (const job of dueJobs({ now, settings, state, startup: firstTick, saving: sv, isRunning: isSyncRunning })) {
      startSync(job, firstTick ? "arranque" : "horario").catch(() => {});
    }
    firstTick = false;
    // Tareas de Planner sin tarjeta (2.5): solo archivos, cero tokens, solo con el flujo de trabajo prendido.
    await plannerTick(now).catch((e) => console.error("planner:", e));
    await prepTick(now, settings).catch((e) => console.error("preparación:", e));
    // Seguimientos vencidos: solo reloj y archivos (cero tokens), corre también con modo ahorro.
    await followupTick(now).catch((e) => console.error("seguimientos:", e));
    // Modo foco: el resumen al terminar la reunión. Solo reloj y archivos (cero tokens).
    await focusTick(now, settings);
    purgeTrash(now)
      .then(() => purgeOrphanAttachments(ATTACH_DIR, { chatDir: CHAT_DIR, trashDir: path.join(CHAT_DIR, "papelera") }))
      .catch(() => {});
    if (importTicks++ % 4 === 0) importRepliesFromTranscripts().catch((e) => console.error("inbox:", e));
    ensureWidget().catch(() => {});
    ensureLive().catch(() => {});
    // Repaso del viernes (5.4): a la hora del cierre, una vez por semana. Corre aparte (gh y la
    // llamada del lunes): no frena el tick ni el aviso del cierre.
    if (!weeklyRunning && weeklyDue(now, settings, state, { weekday: WEEKLY_DAY })) startWeekly(now, settings, sv);
    const d = closingDecision(now, settings, state.closing || {}, state);
    if (d === "prompt") {
      await updateState((s) => ({ ...s, closing: applyClosingAnswer(s.closing || {}, "prompted", now) }));
      broadcast({ type: "closing" });
      notifyWidget({ kind: "closing", title: `Son las ${settings.closeTime}`, text: "¿Cerramos todo? Abrí el asistente para cerrar, seguir 30 min o trabajar hasta tarde.", open: "#/hoy" });
      showToast(`Son las ${settings.closeTime}. ¿Cerramos todo?`, `Abrí el ${APP_NAME} para cerrar, seguir 30 min o trabajar hasta tarde.`, URL_BASE)
        .then((r) => console.log(`cierre: aviso de las ${settings.closeTime} (pid ${process.pid}, puerto ${PORT}, toast ${r.ok ? "mostrado" : r.error})`))
        .catch(() => {});
    }
  } catch (e) {
    console.error("tick:", e);
  }
}

// ---------- medidor de uso de Claude (rate_limit_event de cualquier claude -p) ----------
onRateLimitEvent((ev) => {
  const parsed = parseRateLimitEvent(ev);
  if (!parsed) return;
  (async () => {
    const settings = await getSettings();
    const now = new Date();
    let usage = null, alertKey = null, st = null, sv = null;
    await updateState((s) => {
      usage = mergeUsage(s.usage, parsed, now);
      alertKey = weeklyAlertKey(usage, s.usageWeeklyAlerted || null, settings.usageAlertPct);
      // Dato nuevo: el modo ahorro decide otra vez y la decisión queda guardada para cuando el dato envejezca.
      sv = savingNow(settings, { ...s, usage }, now);
      // La base del uso de hoy: el primer dato semanal del día local (lib/usage.mjs).
      const usageDaily = dailyUsageSnapshot(s.usageDaily, usage, now);
      st = { ...s, usage, usageDaily, usageDayLog: usageDayLog(s.usageDayLog, usageDaily, usage, now), saving: sv.decision, ...(alertKey ? { usageWeeklyAlerted: alertKey } : {}) };
      return st;
    });
    const opts = usageOpts(st, settings);
    broadcast({ type: "usage", usage, view: usageView(usage, now, opts), summary: usageSummary(usage, now, opts), saving: sv });
    if (alertKey) {
      const { item, notice } = usageAlert({ key: alertKey, pct: usage.windows.seven_day.pct, alertPct: settings.usageAlertPct, now });
      await updateNovedades((doc) => { doc.items.unshift(item); return doc; });
      broadcast({ type: "novedad", item });
      notifyWidget(notice);
    }
  })().catch((e) => console.error("uso:", e));
});

/**
 * Avisa la preparación antes de una reunión, una vez por item y horario. Un aviso pospuesto desde
 * el widget ("Avisame en 10 min", state.prepSnoozed) vuelve cuando vence, si sigue vigente: solo
 * la burbuja, la novedad ya existe.
 */
/**
 * Los seguimientos abiertos cuyo plazo pasó: una tarjeta "Sin respuesta" en Te necesitan cada uno
 * (y su aviso en el widget), y quedan vencidos con el id de su tarjeta. Cola por fuera, acciones
 * por dentro (el mismo orden que el cierre del día).
 */
async function followupTick(now) {
  const cards = [];
  await updateQueue((q) => runSerialized(async () => {
    const doc = await readFollowups();
    const due = dueFollowups(doc, now);
    if (!due.length) return q;
    let queue = q, next = doc;
    for (const f of due) {
      const r = addQueueItem(queue, normalizeQueueItem(followupCard(f), { id: newQueueId(), now }), now);
      queue = r.queue;
      if (r.item) cards.push(r.item);
      next = markOverdue(next, [f.id], r.item ? { queueId: r.item.id } : {});
    }
    await writeFollowups(next);
    return queue;
  }));
  for (const c of cards) notifyWidget(queueNotice(c));
}

/**
 * Las tareas de Planner que llegaron por mail y todavía no tienen tarjeta: una en Te necesitan cada
 * una, con "Sumar al plan". Queda anotado el id de la tarjeta para no repetirla ("duplicado" si la
 * cola ya tenía una igual). Mismo orden que followupTick: cola por fuera, acciones por dentro.
 */
async function plannerTick(now) {
  // Ajustes > Sincronización > Tareas de Planner: apagado, no se crean tarjetas y las tareas siguen sin marcar.
  const [cfg, st] = await Promise.all([getSettings(), getState()]);
  if (cfg.plannerTasks === false) return;
  // Fuera del flujo de trabajo (sin trabajo hoy, inactivo, vacaciones, no hábil, cerrado) no se crean tarjetas.
  if (!workFlowOn(now, cfg, st)) return;
  const cards = [];
  await updateQueue((q) => runSerialized(async () => {
    const doc = await readPlanner();
    const todo = pendingPlanner(doc);
    if (!todo.length) return q;
    let queue = q, next = doc;
    for (const t of todo) {
      const r = addQueueItem(queue, normalizeQueueItem(plannerCard(t, localDateKey(now)), { id: newQueueId(), now }), now);
      queue = r.queue;
      if (r.item) cards.push(r.item);
      next = markQueued(next, t.key, r.item ? r.item.id : "duplicado");
    }
    await writePlanner(next);
    return queue;
  }));
  for (const c of cards) notifyWidget(queueNotice(c));
}

// ---------- vigías locales: git por proyecto (3.2) y GitHub y CI (3.1), cero tokens ----------
// Cada 5 minutos, solo si hay sesiones activas con carpeta: git en cada carpeta (en serie, con
// timeout) y después gh. Comandos con execFile y args en lista. ASISTENTE_WATCH_MS acorta el
// intervalo solo en un server de test; ASISTENTE_FAKE_GH (también solo en test) es un gh falso.
const WATCH_MS = isTestServer() && Number(process.env.ASISTENTE_WATCH_MS) > 0 ? Number(process.env.ASISTENTE_WATCH_MS) : WATCH_EVERY_MIN * 60 * 1000;
const cmdRunner = makeRunner({ execFile, fakeGh: isTestServer() ? process.env.ASISTENTE_FAKE_GH || null : null });
const gitWatch = createGitWatch({ run: cmdRunner });
const changesCache = createTtlCache(20000);
// Ajustes > GitHub: el estado de gh se mira con `gh auth status` y se recuerda unos minutos.
const ghAuthCache = createTtlCache(3 * 60 * 1000);
let watchRunning = null;
const sessionKey = (name) => String(name || "").replace(/\s+/g, " ").trim().toLowerCase();
function watchTick() {
  if (watchRunning) return watchRunning;
  watchRunning = (async () => {
    const now = new Date();
    // Fuera del flujo de trabajo los vigías de git, GitHub y trabadas están en pausa.
    if (!workFlowOn(now, await getSettings(), await getState())) return;
    const [index, queue] = await Promise.all([readJson("sessions.json"), readJson("queue.json")]);
    const active = listSessions(index, queue, now).filter((s) => s.state !== "inactiva" && s.state !== "cerrada" && s.cwd);
    if (!active.length) return;
    await gitWatch.refresh(active);
    await ghTick(active, new Date());
    await stuckTick(active, new Date()).catch((e) => console.error("trabadas:", e.message || e));
    broadcast({ type: "sessions" });
  })().catch((e) => console.error("vigías:", e)).finally(() => { watchRunning = null; });
  return watchRunning;
}
/**
 * gh sobre los repos de las sesiones activas (sacados de su git) y una tarjeta por cada cambio
 * nuevo (lib/ghwatch.mjs); lo avisado queda en data/gh.json para no repetirlo. Sin gh o sin
 * sesión: queda el estado y se loguea una sola vez, cuando cambia.
 */
async function ghTick(sessions, now) {
  const fresh = await ghFetch({ run: cmdRunner, repos: watchedRepos(sessions, (cwd) => gitWatch.get(cwd)) });
  const prev = await readGh();
  if (fresh.status !== prev.status && (fresh.status !== "ok" || prev.status)) console.log(`gh: ${fresh.status}${fresh.error ? ` (${fresh.error})` : ""}`);
  const changes = ghChanges(fresh, prev.seen);
  if (!changes.length) return writeGh(nextGhDoc(prev, fresh, [], now));
  const cards = [];
  await updateQueue(async (q) => {
    let queue = q;
    const added = [];
    for (const c of changes) {
      const r = addQueueItem(queue, normalizeQueueItem(c.card, { id: newQueueId(), now }), now);
      queue = r.queue;
      if (r.item) cards.push(r.item);
      added.push({ key: c.key, queueId: r.item ? r.item.id : "duplicado" });
    }
    await writeGh(nextGhDoc(prev, fresh, added, now));
    return queue;
  });
  for (const c of cards) notifyWidget(queueNotice(c));
}

/**
 * 3.3: sesiones trabadas, con el reloj local y cero tokens (lib/stuck.mjs). Solo lee transcripts
 * si alguna espera respuesta hace más de 40 minutos. Una tarjeta por pedido: Ignorar la deja
 * callada hasta el próximo pedido a esa sesión.
 */
async function stuckTick(sessions, now) {
  const candidates = sessions.filter((s) => stuckCandidate(s, now));
  if (!candidates.length) return;
  const tl = await scanner.scan();
  const activity = (tl && tl.sessionActivity) || {};
  const cards = [];
  for (const s of candidates) {
    const act = activity[sessionKey(s.name)] || null;
    const folderMs = await folderActivityMs(s.cwd, gitWatch.get(s.cwd));
    const r = stuckCheck(s, { now, transcriptMs: act ? act.mtimeMs : null, folderMs, pendingTool: act ? act.pendingTool : null });
    if (!r.stuck) continue;
    await updateQueue(async (q) => {
      if (!needsStuckCard(q, s.name, r.askedAt)) return null;
      const added = addQueueItem(q, normalizeQueueItem(stuckCard(r, s, now), { id: newQueueId(), now }), now);
      if (added.item) cards.push(added.item);
      return added.queue;
    });
  }
  for (const c of cards) notifyWidget(queueNotice(c));
}

// ---------- recetas (3.4, data/recipes.json) ----------
// Se lee cada vez: para sumar, cambiar o borrar una receta se edita el archivo. Uno roto no se pisa.
const recipeStore = createRecipeStore({
  read: async () => {
    const p = path.join(DATA_DIR, RECIPES_FILE);
    if (!existsSync(p)) return null;
    const raw = (await readFile(p, "utf8")).replace(/^\uFEFF/, "");
    if (!raw.trim()) return null;
    try { return JSON.parse(raw); } catch { throw new Error(`data/${RECIPES_FILE} no es JSON válido: arreglalo o borralo para volver a las iniciales.`); }
  },
  write: (doc) => writeJsonAtomic(RECIPES_FILE, doc),
});
/** Las sesiones del registro con su git y el PR de su rama, como en GET /api/sessions. */
async function sessionsWithGit() {
  const [index, queue, gh] = await Promise.all([readJson("sessions.json"), readJson("queue.json"), readGh()]);
  return listSessions(index, queue, new Date()).map((s) => { const git = gitWatch.get(s.cwd); return { ...s, git, gh: ghForSession(gh, git) }; });
}
/** La memoria del proyecto para la receta (5.1): { project, memory }; sin proyecto o sin memoria, nada. */
async function recipeMemory(project) {
  if (!project) return {};
  const name = resolveMemoryProject(project);
  return name ? { project: name, memory: await readMemory(name).catch(() => "") } : {};
}
/** /receta en el chat: con todo listo devuelve { text } para el vivo; si no, { reply } que se contesta local. */
async function recipeTurn(args, convId) {
  let doc;
  try { doc = await recipeStore.load(); } catch (e) { return { reply: e.message }; }
  const r = recipeCommand(args, { recipes: doc.recipes, sessions: await sessionsWithGit() });
  if (r.kind !== "send") return { reply: r.text };
  const built = buildRecipeMessage(r.recipe, r.values, { convId, liveName: assistantName(convId), ...(await recipeMemory(r.project)) });
  return { text: recipeChatText(r.session, built.text) };
}

// ---------- Vista (6.1): ver lo que hacen las sesiones ----------
// Markdown más grande que esto se muestra como texto plano: renderizarlo traba el server.
const VIEW_MD_RENDER_MAX = 2_000_000;
// Un vigía por carpeta mirada, compartido por las pestañas que miran; se cierra sin nadie.
const viewHub = createWatchHub();
/** Lo de hoy para Vista: los "files" de las respuestas de hoy y lo nuevo de git de cada sesión. */
async function vistaListing(session) {
  const [agentInbox, sessions] = await Promise.all([readJson("agent-inbox.json"), sessionsWithGit()]);
  const withFiles = sessions.map((s) => {
    const g = s.git || {};
    return { name: s.name, project: s.project, viewFiles: [...(g.viewFiles || []), ...(g.viewDirs || []).flatMap((d) => scanViewable(d))] };
  });
  return vistaToday({
    inbox: (agentInbox && agentInbox.items) || [], sessions: withFiles, session: session || null,
    today: localDateKey(), dayKey: (v) => localDateKey(new Date(v)),
  });
}
/**
 * GET /api/view/<raíz>/<ruta>: el archivo tal cual, con su tipo por extensión. La ruta es la CRUDA
 * del pedido: new URL() ya resolvió los '..' y no se verían. HTML, SVG y Markdown van con CSP
 * sandbox (origen opaco aunque se abran solos). Sin CORS. El video acepta Range.
 */
async function serveResolved(req, res, r, query) {
  const wantRaw = query.get("raw") === "1" && isRawable(r.file);
  let type = contentTypeOf(r.file, { raw: wantRaw });
  const md = !wantRaw && /\.md$/i.test(r.file);
  const head = { "Cache-Control": "no-cache", "X-Content-Type-Options": "nosniff" };
  const csp = wantRaw ? "sandbox" : cspFor(r.file);
  if (csp) head["Content-Security-Policy"] = csp;
  if (md && r.size <= VIEW_MD_RENDER_MAX) {
    const body = Buffer.from(markdownPage(await readFile(r.file, "utf8"), path.basename(r.file)), "utf8");
    res.writeHead(200, { ...head, "Content-Type": type, "Content-Length": body.length });
    return res.end(req.method === "HEAD" ? undefined : body);
  }
  if (!wantRaw && viewKind(r.file) === "html" && r.size <= VIEW_MD_RENDER_MAX) {
    const body = Buffer.from(withHiddenFix(await readFile(r.file, "utf8")), "utf8");
    res.writeHead(200, { ...head, "Content-Type": type, "Content-Length": body.length });
    return res.end(req.method === "HEAD" ? undefined : body);
  }
  if (md) { type = "text/plain; charset=utf-8"; head["Content-Security-Policy"] = "sandbox"; }
  head["Accept-Ranges"] = "bytes";
  const range = parseRange(req.headers.range, r.size);
  if (range === "invalid") {
    res.writeHead(416, { ...head, "Content-Range": `bytes */${r.size}` });
    return res.end();
  }
  const { start, end } = range || { start: 0, end: r.size - 1 };
  const len = r.size ? end - start + 1 : 0;
  res.writeHead(range ? 206 : 200, { ...head, "Content-Type": type, "Content-Length": len, ...(range ? { "Content-Range": `bytes ${start}-${end}/${r.size}` } : {}) });
  if (req.method === "HEAD" || !len) return res.end();
  const stream = createReadStream(r.file, { start, end });
  stream.on("error", () => res.destroy());
  req.on("close", () => stream.destroy());
  stream.pipe(res);
}
async function serveView(req, res, rawPath, query) {
  const r = resolveView(rawPath);
  if (r.status !== 200) return json(res, r.status, { error: r.error });
  return serveResolved(req, res, r, query);
}
/** GET /api/vista/local/<id>/<ruta>: el HTML de un artifact local (y lo que esté al lado), igual que serveView. */
async function serveLocalArtifact(req, res, rawPath, query) {
  const r = resolveLocalArtifact(rawPath, findLocalArtifact, { prefix: LOCAL_VIEW_PREFIX });
  if (r.status !== 200) return json(res, r.status, { error: r.error });
  return serveResolved(req, res, r, query);
}
/** Avisa por SSE cuando cambia el archivo resuelto o su carpeta (recarga en vivo). */
function serveWatch(req, res, r) {
  if (r.status !== 200) return json(res, r.status, { error: r.error });
  res.writeHead(200, { "Content-Type": "text/event-stream; charset=utf-8", "Cache-Control": "no-store", Connection: "keep-alive" });
  res.write(`retry: 3000\n\ndata: ${JSON.stringify({ type: "hello" })}\n\n`);
  const off = viewHub.subscribe(r.file, () => { try { res.write(`data: ${JSON.stringify({ type: "change", at: new Date().toISOString() })}\n\n`); } catch { /* cerrado */ } });
  const ping = setInterval(() => { try { res.write(": ping\n\n"); } catch { /* cerrado */ } }, 25000);
  req.on("close", () => { clearInterval(ping); off(); });
}
/** GET /api/vista/watch/<raíz>/<ruta>: avisa por SSE cuando cambia el archivo o su carpeta (recarga en vivo). */
function serveViewWatch(req, res, rawPath) {
  serveWatch(req, res, resolveView(rawPath, { prefix: VIEW_WATCH_PREFIX }));
}
/** GET /api/vista/local-watch/<id>/<ruta>: igual que serveViewWatch, para un artifact local. */
function serveLocalArtifactWatch(req, res, rawPath) {
  serveWatch(req, res, resolveLocalArtifact(rawPath, findLocalArtifact, { prefix: LOCAL_WATCH_PREFIX }));
}

// ---------- Vista a artifact (6.2, data/artifacts.json) ----------
// claude -p no tiene la herramienta Artifact: publica la sesión que hizo el archivo. El asistente le
// manda el pedido como una receta (chatSend + recipeChatText) y ella contesta por el inbox con el
// campo "artifact". Un archivo roto no se pisa: Vista lo dice y el tick no hace nada.
async function readArtifactsDoc() {
  const p = path.join(DATA_DIR, ARTIFACTS_FILE);
  if (!existsSync(p)) return null;
  const raw = (await readFile(p, "utf8")).replace(/^\uFEFF/, "");
  if (!raw.trim()) return null;
  try { return JSON.parse(raw); } catch { throw new Error(`data/${ARTIFACTS_FILE} no es JSON válido: arreglalo o borralo.`); }
}
/** chatSend sin navegador: { ok } si el turno salió, { ok: false, busy } con el chat ocupado, { ok: false, error } si falló. */
async function headlessChatSend(convId, text) {
  let status = 200, body = "";
  const res = { writeHead(code) { status = code; return res; }, write(c) { body += String(c); return true; }, end(c) { if (c) body += String(c); } };
  await chatSend(res, convId, { text, from: "app" });
  if (status >= 400) {
    let error = null;
    try { error = JSON.parse(body).error; } catch { error = null; }
    return { ok: false, busy: status === 409, error: error || `Error ${status}` };
  }
  let error = null;
  for (const m of body.matchAll(/^data: (.*)$/gm)) {
    let ev;
    try { ev = JSON.parse(m[1]); } catch { continue; }
    if (ev.type === "error") error = ev.error || "Falló el turno del asistente.";
    if (ev.type === "done" && ev.message && ev.message.status === "error") error = ev.message.error || "Falló el turno del asistente.";
  }
  return error ? { ok: false, error } : { ok: true };
}
/** Activa: está en el registro de sesiones y no pasó a inactiva. No hay una señal de proceso vivo. */
async function artifactOwnerAlive(session) {
  const [index, queue] = await Promise.all([readJson("sessions.json"), readJson("queue.json")]);
  const s = listSessions(index, queue, new Date()).find((x) => sessionKey(x.name) === sessionKey(session));
  return Boolean(s && s.state !== "inactiva");
}
const artifactSync = createArtifactSync({
  load: readArtifactsDoc,
  save: (doc) => writeJsonAtomic(ARTIFACTS_FILE, doc),
  computeHash: (p) => artifactHash(p),
  ownerAlive: artifactOwnerAlive,
  requestText: async (link, resources) => artifactRequestText({ file: link.path, resources, url: link.url, convId: await resolveConv(null) }),
  send: async ({ link, text }) => headlessChatSend(await resolveConv(null), recipeChatText(link.session, text)),
  watch: (file, cb) => viewHub.subscribe(file, cb),
  onChange: () => broadcast({ type: "artifacts" }),
});
// null si cargó; el error si data/artifacts.json está roto.
const artifactReady = artifactSync.init().then(() => null, (e) => { console.error("artifacts:", e.message || e); return e; });
/** Por qué el automático no publica ahora: "saving" si el modo ahorro cortó lo de fondo, si no null. */
async function artifactAutoHeld(now = new Date()) {
  const [settings, state] = await Promise.all([getSettings(), getState()]);
  return savingNow(settings, state, now).backgroundAllowed === false ? "saving" : null;
}
async function artifactTick() {
  if (await artifactReady) return;
  // Fuera del flujo de trabajo no publica solo (el Sincronizar ahora manual no pasa por acá).
  if (!workFlowOn(new Date(), await getSettings(), await getState())) return;
  try { await artifactSync.tick({ backgroundAllowed: !(await artifactAutoHeld()) }); } catch (e) { console.error("artifacts:", e.message || e); }
}
/** Una respuesta del inbox: cierra el pedido de publicar o marca cambios. Repetida, solo si cierra un pedido en curso. */
async function artifactReplied(reply, onlyPending) {
  if (!reply || (!reply.artifact && !(Array.isArray(reply.files) && reply.files.length))) return;
  if (await artifactReady) return;
  await artifactSync.onReply(reply, { onlyPending }).catch((e) => console.error("artifacts:", e.message || e));
}
/** Lo que ve la UI de cada enlace. */
const artifactView = (l) => ({
  path: l.path, session: l.session, url: l.url, mode: l.mode, dirty: l.dirty, status: l.status, detail: l.detail,
  pending: Boolean(l.pending), lastChange: l.lastChange, lastPublishedAt: l.lastPublishedAt,
});
const ARTIFACT_ERRORS = {
  "no-session": [409, "La sesión dueña no está activa: no se publicó nada."],
  pending: [409, "Ya hay un pedido de publicación en curso."],
  "not-linked": [404, "Ese archivo no está publicado como artifact."],
  missing: [404, "El archivo ya no existe o no se puede leer."],
  invalid: [400, "Ruta o sesión inválida."],
};
/** Publicar o sincronizar: contesta apenas queda el pedido en curso; el envío sigue en segundo plano. */
function artifactResult(res, r) {
  if (r.ok) {
    r.sending.catch((e) => console.error("artifacts:", e.message || e));
    return json(res, 200, { ok: true, link: artifactView(r.link) });
  }
  const [code, error] = ARTIFACT_ERRORS[r.reason] || [500, (r.link && r.link.detail) || "No se pudo publicar."];
  return json(res, code, { error, reason: r.reason, link: r.link ? artifactView(r.link) : null });
}

// ---------- Vista > Artifacts: los publicados desde esta PC por cualquier sesión de Claude Code ----------
// Se encuentran solos leyendo los transcripts (lib/localartifacts.mjs), sin que nadie los registre.
const LOCAL_ARTIFACTS_REFRESH_MS = 60 * 1000;
const localArtifacts = new LocalArtifactIndex({ root: claudeProjectsRoot(), cacheFile: path.join(DATA_DIR, "local-artifacts.json"), copiesDir: path.join(DATA_DIR, "artifacts") });
localArtifacts.scan().catch((e) => console.error("local-artifacts:", e.message || e));
/**
 * El artifact de la lista cuyo último tramo de url es ese id, con su path apuntando al archivo que
 * hay que servir (la copia de esta PC si existe, si no el original), o null si ninguno existe o si
 * se borró la copia local. Para resolveLocalArtifact.
 */
function findLocalArtifact(id) {
  const it = localArtifacts.list().find((x) => lastUrlSegment(x.url) === id);
  if (!it) return null;
  const resolved = localArtifactCandidates(it).find((p) => existsSync(p));
  return resolved ? { ...it, path: resolved } : null;
}

async function prepTick(now, settings) {
  if (!assistantStatus(now, settings, await getState()).on) return;
  const [plan, cal, st] = await Promise.all([readJson("plan.json"), readJson("calendar.json"), getState()]);
  const r = prepRemindersDue(plan, (cal && cal.events) || [], now, new Set(st.prepSent || []), st.prepSnoozed || [], settings.prepLeadMinutes);
  const snoozeChanged = (st.prepSnoozed || []).length !== r.snoozes.length;
  if (!r.due.length && !snoozeChanged) return;
  const fresh = r.due.filter((d) => !d.snoozed);
  // Salen los pospuestos que vencieron en este tick (key y hora); uno pospuesto de nuevo mientras tanto queda.
  const ripe = (st.prepSnoozed || []).filter((x) => !r.snoozes.some((k) => k.key === x.key));
  await updateState((s) => ({
    ...s,
    prepSent: [...(s.prepSent || []), ...fresh.map((d) => d.key)].slice(-200),
    prepSnoozed: (s.prepSnoozed || []).filter((x) => !ripe.some((o) => o.key === x.key && o.until === x.until)),
  }));
  const ctx = { plan, events: (cal && cal.events) || [], settings, sv: savingNow(settings, st, now), now };
  for (const d of r.due) {
    const item = { id: `prep-${d.key}`, source: "asistente", kind: "prep", title: `Preparación: ${d.meeting}`, body: d.text, at: now.toISOString(), important: true, reason: "preparación", seen: false };
    if (!d.snoozed) {
      await updateNovedades((doc) => { doc.items.unshift(item); return doc; });
      broadcast({ type: "novedad", item });
    }
    // El id va en la burbuja para que el widget pueda posponerla (POST /api/widget/snooze). El brief
    // (4.1) se arma en segundo plano: la burbuja sale cuando está (o sin él si falla).
    const notice = { ...noticeFromNovedad(item), id: item.id };
    meetingBrief(d, ctx)
      .then((b) => notifyWidget(prepWithBrief(notice, briefLines(b))))
      .catch((e) => { console.error("brief:", e); notifyWidget(notice); });
  }
}

/**
 * Brief de la reunión de un recordatorio de preparación (lib/brief.mjs): lo local más, como mucho, una
 * llamada corta a Teams. Uno pospuesto que vuelve usa el guardado, sin llamar de nuevo.
 */
async function meetingBrief(d, ctx) {
  if (!d.event || !d.event.id) return null;
  if (d.snoozed) return getBrief(d.event.id);
  const b = await ensureBrief({
    ...ctx, event: d.event, sessions: await sessionsWithGit(), projectNames: PROFILE.projects.names,
    userNames: [PROFILE.user.name, PROFILE.user.displayName, PROFILE.user.fullName],
  });
  broadcast({ type: "data-changed" });
  return b;
}

// ---------- inbox durable de respuestas de las sesiones ----------
let inboxChain = Promise.resolve();
function updateInbox(fn) {
  const run = inboxChain.catch(() => {}).then(async () => {
    const doc = (await readJson("agent-inbox.json")) || { version: 1, items: [] };
    const out = (await fn(doc)) || doc;
    out.items = out.items.slice(-500);
    await writeJsonAtomic("agent-inbox.json", out);
    return out;
  });
  inboxChain = run;
  return run;
}
// ---------- cola "Te necesitan" (data/queue.json) ----------
// Las escrituras van en serie. fn devuelve la cola nueva, o null (o la misma) si no cambia.
// Cada cambio guardado avisa por SSE { type: "queue" }. Lo que tire fn llega a quien llamó, sin guardar.
let queueChain = Promise.resolve();
const QUEUE_CLOSED_MAX = 300;
function trimQueue(q) {
  const closed = q.items.filter((i) => i.status === "resolved" || i.status === "discarded");
  if (closed.length <= QUEUE_CLOSED_MAX) return q;
  const drop = new Set(closed.slice(0, closed.length - QUEUE_CLOSED_MAX).map((i) => i.id));
  return { ...q, items: q.items.filter((i) => !drop.has(i.id)) };
}
function updateQueue(fn) {
  const run = queueChain.catch(() => {}).then(async () => {
    const doc = (await readJson("queue.json")) || EMPTY_QUEUE;
    const out = await fn(doc);
    if (!out || out === doc) return doc;
    await writeJsonAtomic("queue.json", trimQueue(out));
    broadcast({ type: "queue" });
    return out;
  });
  queueChain = run;
  return run;
}
let queueSeq = 0;
const newQueueId = () => `q-${Date.now()}-${queueSeq++}`;
// Crea ítem: question, decision o teams, o cualquier respuesta con opciones. "info" sin opciones no.
const QUEUE_REPLY_KINDS = ["question", "decision", "teams"];
const needsQueueItem = (r) => QUEUE_REPLY_KINDS.includes(r.kind) || (Array.isArray(r.options) && r.options.length > 0);
/** Ítem de la cola para una respuesta del buzón (ya guardada): lleva su conversación y su id. Devuelve el ítem, o null si era repetido. */
async function addReplyItem(item) {
  const now = new Date();
  let added = null;
  await updateQueue((q) => { const r = addQueueItem(q, { ...normalizeQueueItem(item, { id: newQueueId(), now }), convId: item.convId, replyId: item.id }, now); added = r.item; return r.queue; });
  return added;
}
const usd2 = (n) => `US$ ${n.toFixed(2)}`;
/**
 * Respuesta con la conversación fría y coldPolicy "preguntar": ítem kind "cold" con el estimado
 * (estimateUsd es el máximo del rango). Uno abierto por conversación: otra respuesta lo actualiza
 * (devuelve el ítem actualizado; null si no cambió nada). Sin opciones: el botón
 * "Procesar ahora" es POST /api/queue/:id/process (la cola no admite acciones que corran un turno).
 * pending: las respuestas a cubrir ({ from, project, content }). Solo cuentan las que no tienen su
 * propio ítem abierto (una pregunta ya lo tiene): si no queda ninguna suelta, no hay fría.
 */
async function addColdItem(convId, pending) {
  let added = null;
  const est = coldTurnEstimate(await allConversations());
  const basis = est.source === "datos" ? `según tus últimos ${est.samples} turnos en frío` : "rango medido";
  const text = `Llegó con la conversación fría. Procesarla ahora cuesta entre ${usd2(est.minUsd)} y ${usd2(est.maxUsd)} (${basis}); si no, la leo con tu próximo mensaje.`;
  const now = new Date();
  await updateQueue((q) => {
    const today = localDateKey(now);
    const loose = repliesWithoutItem(q, convId, pending, today);
    if (!loose.length) return null;
    const reply = loose.at(-1);
    const input = { from: reply.from || "otra sesión", project: reply.project || null, kind: "cold", title: `Respuesta de ${reply.from || "otra sesión"}`, detail: clip(reply.content, 600), text, estimateUsd: est.maxUsd };
    const open = openItems(q, today).find((i) => i.kind === "cold" && i.convId === convId);
    if (open) {
      // Ya hay una fría abierta: la misma tarjeta pasa a mostrar la respuesta más nueva (y su
      // estimado). Conserva id, createdAt y su lugar; la clave de dedupe es la de lo que muestra.
      const fresh = normalizeQueueItem(input, { id: open.id, now });
      if (fresh.key === open.key && fresh.text === open.text && fresh.project === open.project) return null;
      added = { ...open, from: fresh.from, project: fresh.project, title: fresh.title, detail: fresh.detail, text: fresh.text, estimateUsd: fresh.estimateUsd, key: fresh.key, updatedAt: fresh.updatedAt };
      return { ...q, items: q.items.map((x) => (x.id === open.id ? added : x)) };
    }
    const r = addQueueItem(q, { ...normalizeQueueItem(input, { id: newQueueId(), now }), convId }, now);
    added = r.item;
    return r.queue;
  });
  return added;
}

// ---------- registro de sesiones (data/sessions.json) ----------
// Eventos en serie; guarda (y avisa por SSE { type: "sessions" }) solo si algo cambió. Un evento
// inválido se loguea y se salta: el registro nunca frena lo que lo dispara.
let sessionsChain = Promise.resolve();
function recordSessions(events) {
  if (!events.length) return Promise.resolve();
  const run = sessionsChain.catch(() => {}).then(async () => {
    const doc = (await readJson("sessions.json")) || EMPTY_SESSIONS;
    let next = doc;
    for (const e of events) { try { next = applySessionEvent(next, e); } catch (err) { console.error(`sesiones: ${err.message}`); } }
    if (JSON.stringify(next) === JSON.stringify(doc)) return doc;
    await writeJsonAtomic("sessions.json", next);
    broadcast({ type: "sessions" });
    return next;
  });
  sessionsChain = run;
  return run;
}
// session.open (del chat o de POST /api/sessions/open) que salió bien: evento "open".
onSessionOpened(({ name, dir, project, by }) => {
  recordSessions([{ type: "open", name, cwd: dir, project, openedBy: by === "user" ? "usuario" : "asistente", at: new Date().toISOString() }]).catch((e) => console.error("sesiones:", e));
});
/**
 * Cierra una sesión del registro: evento "close" (by "usuario" con el botón, "auto" desde livenessTick) y
 * descarta los ítems abiertos de la cola de esa sesión. Devuelve cuántos descartó.
 */
async function closeSession(name, { by = "usuario", now = new Date() } = {}) {
  const key = sessionKey(name);
  await recordSessions([{ type: "close", name, by, at: now.toISOString() }]);
  let discarded = 0;
  await updateQueue((q) => {
    const ids = openItems(q, localDateKey(now)).filter((i) => sessionKey(i.from) === key).map((i) => i.id);
    if (!ids.length) return null;
    discarded = ids.length;
    return ids.reduce((acc, id) => discardQueueItem(acc, id, now), q);
  });
  return discarded;
}

// Cierre automático (lib/liveness.mjs): cada 60 s mira qué sesiones de Claude Code siguen vivas. Ante la
// duda (carpeta ausente, PowerShell caído) no cierra nada. Serializado como watchTick. En el server de
// test no corre solo: POST /api/sessions/liveness-check lo dispara una vez, y los procStarts salen de
// process.kill(pid, 0) (nunca PowerShell).
const LIVENESS_MS = 60 * 1000;
const claudeSessionsDir = () => process.env.CLAUDE_SESSIONS_DIR || path.join(os.homedir(), ".claude", "sessions");
let livenessRunning = null;
function livenessTick({ graceMs } = {}) {
  if (livenessRunning) return livenessRunning;
  livenessRunning = (async () => {
    const result = { closed: [], reopened: [] };
    const files = readLiveFiles(claudeSessionsDir());
    if (!files) return result;
    const procStarts = await readProcStarts(files.map((f) => f.pid), isTestServer() ? { platform: "linux" } : {});
    if (!procStarts) return result;
    const now = new Date();
    const reg = (await readJson("sessions.json")) || EMPTY_SESSIONS;
    const live = liveSessions(files, procStarts);
    // Vistas vivas alguna vez (data/liveness-seen.json): solo esas se cierran solas. Las que solo llegan
    // por agent-reply nunca entran acá y siguen con su estado de siempre.
    const seenDoc = await readJson("liveness-seen.json");
    const seen = new Set(Array.isArray(seenDoc && seenDoc.keys) ? seenDoc.keys : []);
    const size = seen.size;
    for (const k of live) seen.add(k);
    if (seen.size !== size) await writeJsonAtomic("liveness-seen.json", { keys: [...seen] });
    const acts = livenessActions(Object.values(reg.sessions || {}), live, now.getTime(), { seen, ...(graceMs == null ? {} : { graceMs }) });
    for (const name of acts.close) { await closeSession(name, { by: "auto", now }); result.closed.push(name); }
    if (acts.reopen.length) { await recordSessions(acts.reopen.map((name) => ({ type: "reopen", name, at: now.toISOString() }))); result.reopened.push(...acts.reopen); }
    return result;
  })().catch((e) => { console.error("liveness:", e.message || e); return { closed: [], reopened: [] }; }).finally(() => { livenessRunning = null; });
  return livenessRunning;
}

/** Nombres de las sesiones del asistente en el timeline (las de sus conversaciones) y a qué conversación va cada una. */
function assistantSessions(tl, convs) {
  const bySession = new Map(convs.map((c) => [c.claudeSessionId, c.id]));
  const pairs = Object.entries((tl && tl.sessionNames) || {}).filter(([sid]) => bySession.has(sid));
  return { names: new Set(pairs.map(([, n]) => n)), nameToConv: new Map(pairs.map(([sid, n]) => [n, bySession.get(sid)])) };
}

/** Conversación destino: la que hizo el pedido, si no la activa, si no la última. */
async function resolveConv(preferred) {
  if (preferred && (await getConversation(preferred))) return preferred;
  const st = await getState();
  if (st.activeConv && (await getConversation(st.activeConv))) return st.activeConv;
  const list = await listConversations();
  return list.length ? list[0].id : (await newConversation()).id;
}
/** Guarda una respuesta (de la API o importada de los transcripts) y avisa. Devuelve { duplicate, item }. */
async function receiveReply(reply, source, preferredConv) {
  const now = new Date();
  let dup = false, item = null;
  await updateInbox(async (doc) => {
    if (isDuplicateReply(doc.items, reply, reply.at ? new Date(reply.at) : now)) { dup = true; return doc; }
    const convId = await resolveConv(reply.inReplyTo || preferredConv);
    item = { id: `rep-${Date.now()}-${doc.items.length}`, ...reply, at: reply.at || now.toISOString(), source, key: replyKey(reply.from, reply.text), convId };
    doc.items.push(item);
    return doc;
  });
  if (dup) { await artifactReplied(reply, true); return { duplicate: true }; }
  await artifactReplied(item, false);
  const sdoc = await recordSessions([{ type: "in", name: item.from, project: item.project, at: item.at, summary: item.title || null, text: item.text }]).catch((e) => console.error("sesiones:", e));
  // La sesión contestó: git en su carpeta (3.2), sin esperar. gh queda para la vuelta de 5 minutos.
  const sent = sdoc && sdoc.sessions && sdoc.sessions[sessionKey(item.from)];
  if (sent && sent.cwd) gitWatch.refreshDir(sent.cwd).then(() => broadcast({ type: "sessions" })).catch((e) => console.error("git:", e));
  const queued = needsQueueItem(item) ? await addReplyItem(item).catch((e) => { console.error("cola:", e); return null; }) : null;
  await appendAgentReply(item.convId, item);
  broadcast({ type: "chat-updated", convId: item.convId, from: "agent" });
  broadcast({ type: "agent-reply", item });
  await routeReply(item, queued).catch((e) => { console.error("turno de sesión:", e); notifyWidget(replyNotice(item.from, item.text)); });
  return { duplicate: false, item };
}
/** Respaldo: respuestas a pedidos del asistente que cayeron en otra sesión (o en la suya, ya muerta). */
async function importRepliesFromTranscripts() {
  const tl = await scanner.scan();
  const convs = await allConversations();
  const { names: assistantNames, nameToConv } = assistantSessions(tl, convs);
  if (!assistantNames.size) return 0;
  // Registro: lo que entra al asistente es "in"; lo que el asistente le pide a una sesión, "out".
  // La carpeta de la sesión sale de su transcript (para git por proyecto).
  const events = [];
  const cwdOf = (name) => (tl.sessionCwds && tl.sessionCwds[name]) || undefined;
  for (const msg of tl.messages) {
    if (assistantNames.has(msg.to) && !assistantNames.has(msg.from)) events.push({ type: "in", name: msg.from, project: msg.fromProject, cwd: cwdOf(msg.from), at: msg.ts, summary: msg.summary, text: msg.body });
    else if (assistantNames.has(msg.from) && msg.to && !assistantNames.has(msg.to)) events.push({ type: "out", name: msg.to, project: msg.toProject, cwd: cwdOf(msg.to), at: msg.ts });
  }
  await recordSessions(events).catch((e) => console.error("sesiones:", e));
  const doc = (await readJson("agent-inbox.json")) || { version: 1, items: [] };
  let n = 0;
  for (const r of importRepliesFromTimeline(tl.messages, assistantNames, doc.items)) {
    const asker = [...tl.messages].reverse().find((q) => assistantNames.has(q.from) && q.to === r.from && Date.parse(q.ts) < Date.parse(r.at));
    const res = await receiveReply({ from: r.from, project: r.project || projectFromSessionName(r.from), inReplyTo: null, text: r.text, at: r.at }, "transcript", asker ? nameToConv.get(asker.from) : null);
    if (!res.duplicate) n++;
  }
  return n;
}
let importTicks = 0;

// ---------- repaso del viernes (5.4, lib/weekly.mjs) ----------
// ASISTENTE_WEEKLY_DAY cambia el día solo en un server de test (para probarlo cualquier día).
const WEEKLY_DAY = isTestServer() && /^[0-6]$/.test(process.env.ASISTENTE_WEEKLY_DAY || "") ? Number(process.env.ASISTENTE_WEEKLY_DAY) : WEEKLY_WEEKDAY;
let weeklyRunning = null;

/** Lo que te mandaron las sesiones (buzón y transcripts de los últimos 7 días), como lo junta el cierre del día. */
async function weeklyMessages() {
  const [agentInbox, convs, index] = await Promise.all([readJson("agent-inbox.json"), allConversations(), readJson("sessions.json")]);
  const reg = (index && index.sessions) || {};
  const out = [];
  const seen = new Set();
  const push = (from, project, at, summary, text) => {
    const key = replyKey(from, text);
    if (!from || seen.has(key)) return;
    seen.add(key);
    const k = String(from).trim().toLowerCase();
    out.push({ from, project: (reg[k] && reg[k].project) || project || null, at, summary: summary || null, text: clip(text, 400) });
  };
  for (const it of (agentInbox && agentInbox.items) || []) push(it.from, it.project, it.at, it.title, it.text);
  try {
    const tl = await scanner.scan();
    const { names } = assistantSessions(tl, convs);
    for (const msg of tl.messages) {
      if (names.has(msg.to) && !names.has(msg.from)) push(msg.from, msg.fromProject, msg.ts, msg.summary, msg.body);
    }
  } catch (e) {
    console.error("repaso semanal: no pude leer los transcripts:", e.message || e);
  }
  return out;
}

/**
 * Arma el repaso: primero marca la semana (state.weekly) para no repetirlo, junta lo local, hace la
 * llamada del lunes si el modo ahorro la deja (runWeekly) y avisa en el widget y en Hoy.
 */
function startWeekly(now, settings, sv) {
  if (weeklyRunning) return weeklyRunning;
  const date = localDateKey(now);
  weeklyRunning = (async () => {
    await updateState((s) => ({ ...s, weekly: { date, at: now.toISOString() } }));
    const r = weekRange(date);
    const [plan, cal, state, messages, gh, conversations] = await Promise.all([
      readJson("plan.json"), readJson("calendar.json"), getState(), weeklyMessages(), fetchMergedPrs({ run: cmdRunner, since: r.start }), allConversations(),
    ]);
    const review = buildWeeklyReview({ date, events: cal && cal.events, plan, messages, gh, usage: state.usage, dayLog: state.usageDayLog, conversations, now });
    const rec = await runWeekly({ review, settings, sv, now });
    broadcast({ type: "data-changed" });
    notifyWidget(weeklyNotice(rec));
    console.log(`repaso semanal: ${date} (propuesta ${rec.proposal.status})`);
  })().catch((e) => console.error("repaso semanal:", e)).finally(() => { weeklyRunning = null; });
  return weeklyRunning;
}

// ---------- cierre del día ----------
const TEAMS_OPEN = ["pendiente", "decidido"]; // inbox de Teams sin responder
const todayPlanOpen = (plan, today) => ((plan && plan.days && plan.days[today]) || []).filter((i) => !i.done);
const inboxOpen = (inbox) => ((inbox && inbox.items) || []).filter((i) => TEAMS_OPEN.includes(i.status));
const isToday = (iso, today) => Boolean(iso) && Number.isFinite(Date.parse(iso)) && localDateKey(new Date(iso)) === today;

/**
 * Resumen para el cierre: lo que hicieron las sesiones hoy (mensajes entrantes del buzón y de los
 * transcripts, por sesión), los pendientes (cola abierta, plan de hoy sin hacer, inbox de Teams sin
 * responder), el costo y los despertares de hoy y las notas abiertas.
 */
async function closingSummary(now = new Date()) {
  const today = localDateKey(now);
  const [queue, plan, inbox, agentInbox, index, notes, settings, state, convs] = await Promise.all([
    readJson("queue.json"), readJson("plan.json"), readJson("inbox.json"), readJson("agent-inbox.json"), readJson("sessions.json"),
    readNotes(), getSettings(), getState(), allConversations(),
  ]);
  const groups = new Map();
  const seen = new Set();
  const push = (from, project, m) => {
    const key = replyKey(from, m.text);
    if (!from || seen.has(key)) return;
    seen.add(key);
    const k = String(from).trim().toLowerCase();
    if (!groups.has(k)) groups.set(k, { name: from, project: project || null, messages: [] });
    groups.get(k).messages.push(m);
  };
  for (const it of (agentInbox && agentInbox.items) || []) {
    if (isToday(it.at, today)) push(it.from, it.project, { at: it.at, text: clip(it.text, 2000), summary: it.title || null, source: "inbox" });
  }
  try {
    const tl = await scanner.scan();
    const { names } = assistantSessions(tl, convs);
    for (const msg of tl.messages) {
      if (names.has(msg.to) && !names.has(msg.from) && isToday(msg.ts, today)) push(msg.from, msg.fromProject, { at: msg.ts, text: clip(msg.body, 2000), summary: msg.summary || null, source: "transcript" });
    }
  } catch (e) {
    console.error("cierre: no pude leer los transcripts:", e.message || e);
  }
  const reg = (index && index.sessions) || {};
  const sessions = [...groups.entries()].map(([k, g]) => {
    g.messages.sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
    const last = g.messages.at(-1);
    return { ...g, project: (reg[k] && reg[k].project) || g.project, summary: (reg[k] && reg[k].lastSummary) || last.summary || clip(last.text, 200) };
  }).sort((a, b) => Date.parse(b.messages.at(-1).at) - Date.parse(a.messages.at(-1).at));
  return {
    date: today,
    sessions,
    pending: { queue: openItems(queue, today), plan: todayPlanOpen(plan, today), inbox: inboxOpen(inbox) },
    costToday: costToday(convs, now),
    wakes: { count: state.liveWakes && state.liveWakes.date === today ? state.liveWakes.count : 0, max: settings.autoWakeDailyMax },
    notes: ((notes && notes.notes) || []).filter((n) => !n.doneAt),
  };
}

/**
 * Decisiones del cierre { id: "move" | "discard" } para la cola, el plan de hoy y el inbox de Teams.
 * Valida todo antes de tocar nada (la cola exige una decisión por cada abierto). Cola: closeDay
 * (teams que pasa a mañana: plan.add). Plan: plan.move a mañana o plan.remove. Inbox: el que pasa
 * a mañana es un plan.add de mañana y queda respondido; el descartado, descartado.
 * Antes de escribir, ensaya todo en memoria: si el plan o el inbox no quedarían válidos, 409 y no
 * toca nada (si no, un reintento duplicaría los plan.add que ya se habían guardado).
 * Leer, ensayar y escribir van en UNA sección: dentro de la cadena de la cola y, adentro, la de las
 * acciones (plan e inbox). Nadie escribe esos archivos en el medio, y un ítem que se resolvió antes
 * ya no está abierto en la foto. Un segundo cierre mientras corre uno: 409.
 */
let closingNow = false;
async function applyClosingDecisions(decisions, now = new Date()) {
  if (!decisions || typeof decisions !== "object" || Array.isArray(decisions)) throw httpError(400, "decisions tiene que ser un objeto { id: move | discard }.");
  if (closingNow) throw httpError(409, "Ya estoy cerrando el día.");
  closingNow = true;
  try {
    await updateQueue((queue) => runSerialized(({ apply }) => closeInChain(decisions, now, queue, apply)));
  } finally {
    closingNow = false;
  }
  broadcast({ type: "data-changed" });
}

/** El cierre ya dentro de las dos cadenas: devuelve la cola nueva (o la misma si no había abiertos). */
async function closeInChain(decisions, now, queue, apply) {
  const today = localDateKey(now), tomorrow = addDays(today, 1);
  const [plan, inbox] = await Promise.all([readJson("plan.json"), readJson("inbox.json")]);
  const queueIds = new Set(openItems(queue, today).map((i) => i.id));
  const planIds = new Set(todayPlanOpen(plan, today).map((i) => i.id));
  const inboxById = new Map(inboxOpen(inbox).map((i) => [i.id, i]));
  const errors = [], queueDec = {}, actions = [];
  for (const [id, d] of Object.entries(decisions)) {
    if (d !== "move" && d !== "discard") { errors.push(`Decisión inválida para ${id}: ${d} (va move o discard).`); continue; }
    const hits = [queueIds.has(id), planIds.has(id), inboxById.has(id)].filter(Boolean).length;
    if (!hits) { errors.push(`No hay un pendiente ${id}.`); continue; }
    if (hits > 1) { errors.push(`El id ${id} está en más de una lista.`); continue; }
    if (queueIds.has(id)) queueDec[id] = d;
    else if (planIds.has(id)) actions.push(d === "move" ? { type: "plan.move", date: today, id, toDate: tomorrow } : { type: "plan.remove", date: today, id });
    else {
      const it = inboxById.get(id);
      if (d === "move") actions.push({ type: "plan.add", date: tomorrow, text: clip(`Responder a ${it.from}: ${it.text}`, 200) });
      actions.push({ type: "inbox.setStatus", id, status: d === "move" ? "respondido" : "descartado" });
    }
  }
  if (errors.length) throw httpError(400, errors.join(" "));
  let closed;
  try { closed = closeDay(queue, queueDec, tomorrow, now); } catch (e) { throw httpError(400, e.message); }
  const all = [...actions, ...closed.planActions];
  rehearseClosing(all, plan, inbox);
  for (const a of all) {
    const r = await apply(a, { by: "user" });
    if (!r.ok) throw httpError(500, `No pude aplicar ${a.type}: ${r.error}`);
  }
  // La cola es la misma que se leyó: nadie la escribió en el medio.
  return closed.queue;
}

/** Aplica las acciones del cierre sobre copias del plan y el inbox y valida el resultado. Tira 409 si algo no cierra. */
function rehearseClosing(actions, plan, inbox) {
  let planDoc = plan || { version: 1, days: {} }, inboxDoc = inbox || { version: 1, items: [] };
  try {
    actions.forEach((raw, n) => {
      const v = validateAction(raw);
      if (!v.ok) throw new Error(v.errors.join(" "));
      if (v.action.type === "inbox.setStatus") inboxDoc = applyInbox(inboxDoc, v.action).doc;
      else planDoc = applyPlan(planDoc, v.action, { newId: `p-ensayo-${n}` }).doc;
    });
  } catch (e) { throw httpError(409, `No pude cerrar, no cambié nada: ${e.message}`); }
  const vp = validatePlan(planDoc), vi = validateInbox(inboxDoc);
  if (!vp.ok) throw httpError(409, `No pude cerrar, no cambié nada: el plan no quedaría válido (${vp.errors.join("; ")}).`);
  if (!vi.ok) throw httpError(409, `No pude cerrar, no cambié nada: el inbox no quedaría válido (${vi.errors.join("; ")}).`);
}

async function shutdown(reason) {
  shuttingDown = true;
  live.stop("cerrar todo");
  broadcast({ type: "shutdown", reason });
  cancelAllSyncs();
  stopChat();
  watcher.stop();
  uia.stop();
  widget.ensure(false);
  setTimeout(() => {
    for (const res of clients) { try { res.end(); } catch { /* nada */ } }
    server.close();
    process.exit(0);
  }, 600);
}

// ---------- rutas ----------
const server = http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url, URL_BASE);
    const { pathname } = url;
    const m = req.method;

    // Vista (6.1): la ruta cruda, antes de que new URL() resuelva los '..'.
    const rawPath = String(req.url || "").split("?")[0];
    if ((m === "GET" || m === "HEAD") && rawPath.startsWith(VIEW_PREFIX)) return await serveView(req, res, rawPath, url.searchParams);
    if (m === "GET" && rawPath.startsWith(VIEW_WATCH_PREFIX)) return serveViewWatch(req, res, rawPath);
    if ((m === "GET" || m === "HEAD") && rawPath.startsWith(LOCAL_VIEW_PREFIX)) return await serveLocalArtifact(req, res, rawPath, url.searchParams);
    if (m === "GET" && rawPath.startsWith(LOCAL_WATCH_PREFIX)) return serveLocalArtifactWatch(req, res, rawPath);
    // Una ruta que solo llega a /api/view después de normalizar (barras invertidas, '..') no se sirve.
    const slashed = rawPath.replace(/\\/g, "/");
    if ([pathname, slashed].some((p) => p.startsWith(VIEW_PREFIX) || p.startsWith(VIEW_WATCH_PREFIX) || p.startsWith(LOCAL_VIEW_PREFIX) || p.startsWith(LOCAL_WATCH_PREFIX))) return json(res, 403, { error: "Ruta no permitida." });

    if (m === "GET" && STATIC[pathname]) {
      const [file, type] = STATIC[pathname];
      res.writeHead(200, { "Content-Type": type, "Cache-Control": "no-cache" });
      return res.end(await readFile(path.join(PUBLIC, file)));
    }
    if (m === "GET" && pathname === "/lib/prep.mjs") {
      res.writeHead(200, { "Content-Type": "text/javascript; charset=utf-8", "Cache-Control": "no-cache" });
      return res.end(await readFile(path.join(ROOT, "lib", "prep.mjs")));
    }
    if (m === "GET" && pathname === "/lib/usage.mjs") {
      res.writeHead(200, { "Content-Type": "text/javascript; charset=utf-8", "Cache-Control": "no-cache" });
      return res.end(await readFile(path.join(ROOT, "lib", "usage.mjs")));
    }
    if (m === "GET" && pathname === "/api/usage") {
      const [st, settings] = await Promise.all([getState(), getSettings()]);
      const now = new Date(), opts = usageOpts(st, settings);
      return json(res, 200, { usage: st.usage || null, view: usageView(st.usage, now, opts), summary: usageSummary(st.usage, now, opts), saving: savingNow(settings, st, now) });
    }
    if (m === "GET" && pathname === "/lib/notes.mjs") {
      res.writeHead(200, { "Content-Type": "text/javascript; charset=utf-8", "Cache-Control": "no-cache" });
      return res.end(await readFile(path.join(ROOT, "lib", "notes.mjs")));
    }
    if (m === "GET" && pathname === "/lib/models.mjs") {
      res.writeHead(200, { "Content-Type": "text/javascript; charset=utf-8", "Cache-Control": "no-cache" });
      return res.end(await readFile(path.join(ROOT, "lib", "models.mjs")));
    }
    if (m === "GET" && pathname === "/lib/time.mjs") {
      res.writeHead(200, { "Content-Type": "text/javascript; charset=utf-8", "Cache-Control": "no-cache" });
      // El navegador no lee el perfil: la zona va pegada al final del módulo.
      const src = await readFile(path.join(ROOT, "lib", "time.mjs"), "utf8");
      return res.end(`${src}\nsetTimeZone(${JSON.stringify(PROFILE.locale.timezone)});\n`);
    }
    if (m === "GET" && pathname === "/favicon.ico") {
      const ico = path.join(ROOT, "lunatic.ico");
      if (existsSync(ico)) { res.writeHead(200, { "Content-Type": "image/x-icon" }); return res.end(await readFile(ico)); }
      res.writeHead(204); return res.end();
    }
    if (!pathname.startsWith("/api/")) { res.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" }); return res.end("No existe."); }
    if (m !== "GET" && !sameOrigin(req)) return json(res, 403, { error: "Origen no permitido." });

    if (m === "GET" && pathname === "/api/health") return json(res, 200, { ok: true, version: VERSION, pid: process.pid });
    if (m === "GET" && pathname === "/api/status") return json(res, 200, await statusPayload());
    if (m === "GET" && pathname === "/api/deck") return json(res, 200, await deckNow());

    if (m === "GET" && pathname === "/api/events") {
      res.writeHead(200, { "Content-Type": "text/event-stream; charset=utf-8", "Cache-Control": "no-store", Connection: "keep-alive" });
      res.write(`retry: 3000\n\ndata: ${JSON.stringify({ type: "hello" })}\n\n`);
      clients.add(res);
      const ping = setInterval(() => { try { res.write(": ping\n\n"); } catch { /* cerrado */ } }, 25000);
      req.on("close", () => { clearInterval(ping); clients.delete(res); });
      return;
    }

    // ----- plan -----
    if (m === "GET" && pathname === "/api/plan") return json(res, 200, (await readJson("plan.json")) || { version: 1, days: {} });
    if (m === "PATCH" && pathname === "/api/plan/item") {
      const { date, id, done, leadMin } = await readBody(req);
      // Leer y guardar plan.json en la cadena de las acciones (lib/actions-io.mjs): no se pisa con el chat.
      const [status, out] = await runSerialized(async () => {
        const plan = (await readJson("plan.json")) || { version: 1, days: {} };
        const it = (plan.days[date] || []).find((x) => x.id === id);
        if (!it) return [404, { error: "No existe ese item del plan." }];
        if (done !== undefined) it.done = Boolean(done);
        if (leadMin !== undefined) it.leadMin = leadMin === null ? null : Number(leadMin);
        const v = validatePlan(plan);
        if (!v.ok) return [400, { error: v.errors.join("; ") }];
        await writeJsonAtomic("plan.json", plan);
        return [200, { ok: true, item: it }];
      });
      if (status === 200 && leadMin !== undefined) await syncPlanTimes();
      return json(res, status, out);
    }

    // ----- notas de mejora (las cambia el asistente con note.*; la UI solo las lee) -----
    if (m === "GET" && pathname === "/api/notes") return json(res, 200, await readNotes());

    // ----- acciones de la paleta (5.2): sin claude, con Deshacer -----
    if (m === "POST" && pathname === "/api/actions") {
      const { action } = await readBody(req);
      if (!action || !PALETTE_ACTIONS.has(action.type)) return json(res, 400, { error: "Esa acción no se hace desde la paleta." });
      const r = await applyAction(action, { by: "user" });
      if (!r.ok) return json(res, 400, { error: r.error });
      let undoId = null;
      if (r.undo) {
        undoId = randomUUID().slice(0, 8);
        paletteUndos.set(undoId, r.undo);
        if (paletteUndos.size > PALETTE_UNDO_MAX) paletteUndos.delete(paletteUndos.keys().next().value);
      }
      broadcast({ type: "data-changed" });
      if (touchesNotes([r])) broadcast({ type: "notes" });
      return json(res, 200, { ok: true, type: r.type, summary: r.summary, undoId });
    }
    const pau = /^\/api\/actions\/([a-z0-9-]+)\/undo$/i.exec(pathname);
    if (pau && m === "POST") {
      const undo = paletteUndos.get(pau[1]);
      if (!undo) return json(res, 404, { error: "Ya no se puede deshacer." });
      paletteUndos.delete(pau[1]);
      const r = await applyAction(undo, { by: "user", internal: true });
      if (!r.ok) return json(res, 400, { error: r.error });
      broadcast({ type: "data-changed" });
      if (touchesNotes([r])) broadcast({ type: "notes" });
      return json(res, 200, { ok: true, summary: r.summary });
    }

    // ----- memoria por proyecto (5.1): data/memory/<proyecto>.md; la UI la ve y la edita en Sesiones -----
    const mpm = /^\/api\/memory\/([^/]+)$/.exec(pathname);
    if (mpm && (m === "GET" || m === "PUT")) {
      const project = resolveMemoryProject(decodeParam(mpm[1]));
      if (!project) return json(res, 400, { error: "Nombre de proyecto inválido." });
      if (m === "PUT") {
        const { text } = await readBody(req);
        if (typeof text !== "string") return json(res, 400, { error: "Falta text." });
        // Mismo tope que memory.add: no se recorta, se avisa.
        if (wordCount(text) > MEMORY_MAX_WORDS) return json(res, 400, { error: memoryFullError(project, wordCount(text)).message.replace(/: editala.*$/, ": recortala antes de guardar.") });
        // En la cadena de las acciones: no se pisa con un memory.add del chat.
        await runSerialized(() => writeMemory(project, text));
        broadcast({ type: "data-changed" });
      }
      const text = await readMemory(project);
      return json(res, 200, { project, text, items: memoryItems(text), words: wordCount(text), max: MEMORY_MAX_WORDS });
    }
    // A4: la pestaña Memoria del proyecto agrega y borra de a un ítem, en la cadena serializada: no pisa lo que sume el chat.
    const mim = /^\/api\/memory\/([^/]+)\/items(\/delete)?$/.exec(pathname);
    if (mim && m === "POST") {
      const project = resolveMemoryProject(decodeParam(mim[1]));
      if (!project) return json(res, 400, { error: "Nombre de proyecto inválido." });
      const body = await readBody(req);
      let text;
      try {
        if (mim[2]) {
          if (typeof body.line !== "string" || !body.line.trim()) return json(res, 400, { error: "Falta line." });
          const r = await runSerialized(async () => {
            const out = removeMemoryLine(await readMemory(project), body.line);
            if (out.removed) await writeMemory(project, out.text);
            return out;
          });
          if (!r.removed) return json(res, 404, { error: "Ese recuerdo ya no está." });
          text = r.text;
        } else {
          const item = typeof body.text === "string" ? body.text.replace(/\s+/g, " ").trim() : "";
          if (!item) return json(res, 400, { error: "Escribí qué guardar." });
          if (item.length > MEMORY_TEXT_MAX) return json(res, 400, { error: `Es muy largo: máximo ${MEMORY_TEXT_MAX} caracteres.` });
          text = await runSerialized(async () => {
            const next = appendMemory(await readMemory(project), item, project);
            await writeMemory(project, next);
            return next;
          });
        }
      } catch (e) {
        return json(res, e && e.status === 400 ? 400 : 500, { error: String((e && e.message) || e).replace(/: editala.*$/, ": borrá alguno antes de sumar.") });
      }
      broadcast({ type: "data-changed" });
      return json(res, 200, { project, text, items: memoryItems(text), words: wordCount(text), max: MEMORY_MAX_WORDS });
    }

    // ----- calendario e inbox -----
    if (m === "GET" && pathname === "/api/calendar") {
      const [cal, plan, settings, briefs] = await Promise.all([readJson("calendar.json"), readJson("plan.json"), getSettings(), readBriefs()]);
      const doc = cal || { version: 1, events: [] };
      const events = doc.events || [];
      // Cada reunión trae su preparación (si hay un item del plan ligado, con su anticipación) y su brief
      // (4.1) si ya se armó: { ...brief, lines } con las líneas listas para mostrar.
      const briefOf = (e) => { const b = e.id && briefs[e.id]; return b ? { ...b, lines: briefLines(b) } : null; };
      return json(res, 200, { ...doc, events: events.map((e) => ({ ...e, prep: meetingPrepState(plan, e, settings.prepLeadMinutes, events), brief: briefOf(e) })) });
    }
    // Preparación por reunión desde el Calendario: prende, ajusta o apaga el item del plan ligado.
    const cpm = /^\/api\/calendar\/([^/]+)\/prep$/.exec(pathname);
    if (cpm && m === "POST") {
      const evId = decodeParam(cpm[1]);
      const body = await readBody(req);
      // Leer y guardar plan.json en la cadena de las acciones (lib/actions-io.mjs): no se pisa con el chat.
      const [status, out] = await runSerialized(async () => {
        const [cal, plan, settings] = await Promise.all([readJson("calendar.json"), readJson("plan.json"), getSettings()]);
        const events = (cal && cal.events) || [];
        const ev = events.find((e) => e.id === evId);
        if (!ev) return [404, { error: "No existe esa reunión." }];
        let r;
        try {
          r = setMeetingPrep(plan, ev, pick(body, ["enabled", "leadMin", "text"]), { defaultLead: settings.prepLeadMinutes, now: new Date(), events, newId: `p-${shortId()}`, applyPlan });
        } catch (e) {
          return [400, { error: e.message }];
        }
        if (r.changed) {
          const v = validatePlan(r.plan);
          if (!v.ok) return [400, { error: v.errors.join("; ") }];
          await writeJsonAtomic("plan.json", r.plan);
          broadcast({ type: "data-changed" });
        }
        return [200, { ok: true, prep: meetingPrepState(r.plan, ev, settings.prepLeadMinutes, events), reason: r.reason || null }];
      });
      return json(res, status, out);
    }
    if (m === "GET" && pathname === "/api/inbox") return json(res, 200, (await readJson("inbox.json")) || { version: 1, items: [] });
    if (m === "PATCH" && pathname.startsWith("/api/inbox/")) {
      const id = decodeParam(pathname.slice("/api/inbox/".length));
      const body = await readBody(req);
      // En la cadena de las acciones: inbox.setStatus del chat y del cierre escribe el mismo archivo.
      // followup: true ("Avisame si no contesta") va con respondido: deja un seguimiento de 2 horas.
      const [status, out] = await runSerialized(async ({ apply }) => {
        const inbox = (await readJson("inbox.json")) || { version: 1, items: [] };
        const it = inbox.items.find((x) => x.id === id);
        if (!it) return [404, { error: "No existe ese item." }];
        if ("status" in body) {
          if (!INBOX_STATUSES.includes(body.status)) return [400, { error: "Estado inválido." }];
          it.status = body.status;
        }
        if ("draft" in body) it.draft = String(body.draft || "");
        if ("followup" in body && typeof body.followup !== "boolean") return [400, { error: "followup es true o false." }];
        if (body.followup && it.status !== "respondido") return [400, { error: "El seguimiento va con el mensaje respondido." }];
        const v = validateInbox(inbox);
        if (!v.ok) return [400, { error: v.errors.join("; ") }];
        let followup = null;
        if (body.followup) {
          const about = clip(it.text, FOLLOWUP_ABOUT_MAX - 3) || clip(`Mensaje en ${it.where || "Teams"}`, FOLLOWUP_ABOUT_MAX - 3);
          const r = await apply({ type: "followup.add", who: it.from, about, minutes: 120, source: `inbox:${id}` }, { by: "user" });
          if (!r.ok) return [400, { error: r.error }];
          followup = r.followup;
        }
        await writeJsonAtomic("inbox.json", inbox);
        return [200, { ok: true, item: it, followup }];
      });
      return json(res, status, out);
    }

    // ----- syncs -----
    const sm = /^\/api\/sync\/(calendar|inbox|mail)$/.exec(pathname);
    if (m === "POST" && sm) {
      if (isSyncRunning(sm[1])) return json(res, 409, { error: "Ya se está sincronizando." });
      const p = startSync(sm[1], "manual");
      if (url.searchParams.get("wait") === "1") return json(res, 200, await p);
      return json(res, 202, { started: true });
    }

    // Huecos libres para reservar foco (Calendario): salen de los eventos que ya hay, sin claude ni Microsoft 365.
    if (m === "GET" && pathname === "/api/slots/focus") {
      const asked = Number(url.searchParams.get("minutes"));
      const minutes = Number.isFinite(asked) && asked >= 30 && asked <= 480 ? Math.round(asked) : FOCUS_SLOT_MINUTES;
      const [cal, personal] = await Promise.all([readJson("calendar.json"), readPersonal()]);
      return json(res, 200, { minutes, slots: freeFocusSlots([...((cal && cal.events) || []), ...toCalendarEvents(personal)], { now: new Date(), minutes }) });
    }

    // ----- calendario personal (solo local, nunca va a Microsoft) -----
    if (m === "GET" && pathname === "/api/personal") return json(res, 200, await readPersonal());
    const pm = /^\/api\/personal(?:\/([a-z0-9-]+))?$/i.exec(pathname);
    if (pm && ["POST", "PUT", "DELETE"].includes(m)) {
      const body = m === "DELETE" ? {} : await readBody(req);
      const action = m === "POST" ? { type: "personal.add", title: body.title, start: body.start, end: body.end, notes: body.notes || "", ...(body.focus === true ? { focus: true } : {}) }
        : m === "PUT" ? { type: "personal.update", id: pm[1], ...pick(body, ["title", "start", "end", "notes"]) }
        : { type: "personal.remove", id: pm[1] };
      if (m !== "POST" && !pm[1]) return json(res, 400, { error: "Falta el id." });
      const r = await applyAction(action, { by: "user" });
      if (!r.ok) return json(res, 400, { error: r.error });
      let overlaps = [];
      if (r.event) {
        const cal = (await readJson("calendar.json")) || { events: [] };
        overlaps = findOverlaps(r.event, [...(cal.events || []), ...toCalendarEvents(await readPersonal())])
          .map((o) => ({ id: o.id, subject: o.subject, start: o.start, end: o.end, kind: o.kind || "outlook" }));
      }
      broadcast({ type: "personal" });
      return json(res, 200, { ok: true, summary: r.summary, event: r.event || null, overlaps });
    }

    // ----- novedades (notificaciones de Teams y Outlook que llegaron a Windows) -----
    if (m === "GET" && pathname === "/api/novedades") {
      const st = await getState();
      return json(res, 200, { ...((await readJson("novedades.json")) || { version: 1, items: [] }), watcher: watcher.stats, uia: uia.stats, teamsRunning, fullReads: st.fullReads ? { date: st.fullReads.date, count: st.fullReads.count } : null });
    }
    if (m === "POST" && pathname === "/api/novedades/seen") {
      await updateNovedades((doc) => { for (const it of doc.items) it.seen = true; return doc; });
      broadcast({ type: "novedades-seen" });
      return json(res, 200, { ok: true });
    }
    // Una novedad sola: marcarla vista, o pedir su mensaje completo a mano (con el tope diario).
    const nvm = /^\/api\/novedades\/([^/]+)\/(seen|full)$/.exec(pathname);
    if (nvm && m === "POST") {
      const id = decodeParam(nvm[1]);
      if (nvm[2] === "seen") {
        let found = false;
        await updateNovedades((doc) => { const x = doc.items.find((i) => i.id === id); if (x) { found = true; x.seen = true; } return doc; });
        if (!found) return json(res, 404, { error: "No existe esa novedad." });
        broadcast({ type: "novedad-update", id });
        return json(res, 200, { ok: true });
      }
      const doc = (await readJson("novedades.json")) || { items: [] };
      const item = doc.items.find((i) => i.id === id);
      if (!item) return json(res, 404, { error: "No existe esa novedad." });
      if (item.source !== "teams" && item.source !== "outlook") return json(res, 400, { error: "Solo se lee completo un mensaje de Teams u Outlook." });
      if (item.full && item.full.status === "leyendo") return json(res, 409, { error: "Ya lo estoy leyendo." });
      if (item.full && item.full.status === "ok") return json(res, 200, { ok: true, status: "ok" });
      // Manual: con el tope normal y nunca frenado, pero con Haiku si el modo ahorro está prendido.
      const frSettings = await getSettings();
      const frSv = savingNow(frSettings, await getState());
      const frSyncModel = effectiveModel(backgroundSettings(frSettings, frSv), "sync", { saving: frSv.on });
      const r = await fullReadFor(item, { ...frSettings, models: { ...frSettings.models, sync: frSyncModel } }, { manual: true });
      r.done.catch((e) => console.error("leer completo:", e));
      if (r.status === "cupo") return json(res, 429, { error: "Llegué al tope de lecturas completas de hoy.", status: "cupo" });
      return json(res, 202, { ok: true, status: r.status });
    }

    // ----- widget de escritorio -----
    if (m === "GET" && pathname === "/api/widget/state") {
      const st = await getState();
      let convId = st.activeConv && (await getConversation(st.activeConv)) ? st.activeConv : null;
      if (!convId) { const list = await listConversations(); convId = list.length ? list[0].id : (await newConversation()).id; }
      const [st2, settings] = await Promise.all([getState(), getSettings()]);
      return json(res, 200, { convId, position: (await readJson("widget.json")) || null, process: widget.stats, usageSummary: usageSummary(st2.usage, new Date(), usageOpts(st2, settings)) });
    }
    if (m === "POST" && pathname === "/api/widget/position") {
      const { x, y } = await readBody(req);
      if (!Number.isFinite(x) || !Number.isFinite(y)) return json(res, 400, { error: "Posición inválida." });
      await writeJsonAtomic("widget.json", { x: Math.round(x), y: Math.round(y) });
      return json(res, 200, { ok: true });
    }
    // Repetición de un aviso no abierto: el widget pregunta el nivel de nuevo (respeta silencio y switch de ahora).
    if (m === "GET" && pathname === "/api/widget/sound") {
      const [settings, st] = await Promise.all([getSettings(), getState()]);
      const sound = soundLevel({ kind: url.searchParams.get("kind") || "" }, settings, st, new Date());
      return json(res, 200, { sound, repeat: soundRepeat(sound) });
    }
    // "Silenciar 1 h" del widget: minutos enteros de 0 a 1440 (0 levanta el silencio).
    if (m === "POST" && pathname === "/api/widget/mute") {
      const { minutes } = await readBody(req);
      if (!Number.isInteger(minutes) || minutes < 0 || minutes > 1440) return json(res, 400, { error: "minutes tiene que ser un entero de 0 a 1440." });
      const st = await updateState((s) => applyMute(s, minutes, new Date()));
      return json(res, 200, { ok: true, mutedUntil: st.soundMutedUntil || null });
    }
    // "Avisame en 10 min" de la burbuja de preparación: el aviso vuelve cuando vence (lo manda prepTick).
    if (m === "POST" && pathname === "/api/widget/snooze") {
      const { id, minutes = 10 } = await readBody(req);
      const key = typeof id === "string" && id.startsWith("prep-") ? id.slice("prep-".length) : "";
      if (!Number.isInteger(minutes) || minutes < 1 || minutes > 1440) return json(res, 400, { error: "minutes tiene que ser un entero de 1 a 1440." });
      const st = await getState();
      if (!key || !(st.prepSent || []).includes(key)) return json(res, 404, { error: "No existe ese aviso de preparación." });
      const next = await updateState((s) => ({ ...s, prepSnoozed: snoozePrep(s.prepSnoozed, key, minutes, new Date()) }));
      const sn = next.prepSnoozed.find((x) => x.key === key);
      return json(res, 200, { ok: true, until: sn.until });
    }
    if (m === "POST" && pathname === "/api/widget/test") {
      const body = await readBody(req);
      notifyWidget({ kind: "test", title: body.title || APP_NAME, text: body.text || "Así te aviso desde el escritorio.", open: "#/hoy", suggestions: body.suggestions || [] });
      return json(res, 200, { ok: true, process: widget.stats });
    }
    // "¿Cómo salió?" (4.2): lo que contaste de la reunión va en UN turno que lo reparte en el plan,
    // seguimientos, notas y borradores. Devuelve la burbuja del resultado (con Deshacer todo).
    if (m === "POST" && pathname === "/api/debriefs") {
      const { eventId, text } = await readBody(req, 64 * 1024);
      if (typeof text !== "string" || !text.trim()) return json(res, 400, { error: "Contame algo de la reunión para repartirlo." });
      if (text.length > 4000) return json(res, 400, { error: "Es demasiado largo: resumilo en unas líneas." });
      const cal = await readJson("calendar.json");
      const event = typeof eventId === "string" && ((cal && cal.events) || []).find((e) => e.id === eventId);
      if (!event) return json(res, 404, { error: "No encontré esa reunión en el calendario." });
      if (debriefBusy) return json(res, 409, { error: "Ya estoy repartiendo otra reunión: probá en un rato." });
      debriefBusy = true;
      try {
        const settings = await getSettings();
        // Es un pedido tuyo: corre también en el corte del 95 %. El modelo de debrief no cambia en modo ahorro.
        const model = effectiveModel(settings, "debrief", { saving: await savingOn(settings) });
        const r = await runDebrief({ event, text, model });
        if (!r.ok) return json(res, r.status || 502, { error: `No pude repartirlo: ${r.error}` });
        broadcast({ type: "data-changed" });
        return json(res, 200, { ok: true, debrief: r.debrief, notice: debriefResultNotice(r.debrief) });
      } finally {
        debriefBusy = false;
      }
    }
    const dbu = /^\/api\/debriefs\/([^/]+)\/undo$/.exec(pathname);
    if (dbu && m === "POST") {
      const r = await undoDebrief(decodeParam(dbu[1]));
      if (r.undone) broadcast({ type: "data-changed" });
      if (!r.ok) return json(res, r.status || 500, { error: r.error, undone: r.undone || 0 });
      return json(res, 200, { ok: true, undone: r.undone, summary: r.summary });
    }
    // Repaso del viernes (5.4): el último (o el de ?date=), aceptar lo editado, deshacer y descartar.
    if (m === "GET" && pathname === "/api/weekly") {
      const date = url.searchParams.get("date");
      const rec = date ? await readWeekly(date) : await latestWeekly();
      if (date && !rec) return json(res, 404, { error: "No encontré ese repaso." });
      return json(res, 200, { weekly: rec });
    }
    const wk = /^\/api\/weekly\/(\d{4}-\d{2}-\d{2})\/(accept|discard|undo)$/.exec(pathname);
    if (wk && m === "POST") {
      const [, date, op] = wk;
      let r;
      if (op === "accept") r = await acceptWeekly(date, (await readBody(req, 64 * 1024)).items);
      else if (op === "discard") r = await discardWeekly(date);
      else r = await undoWeekly(date);
      if (r.ok || r.undone) broadcast({ type: "data-changed" });
      if (!r.ok) return json(res, r.status || 500, { error: r.error, undone: r.undone || 0 });
      return json(res, 200, { ok: true, weekly: r.weekly, undone: r.undone, summary: r.summary });
    }

    // ----- inbox de respuestas de las sesiones -----
    if (m === "POST" && pathname === "/api/agent-reply") {
      const ra = req.socket.remoteAddress || "";
      if (!["127.0.0.1", "::1", "::ffff:127.0.0.1"].includes(ra)) return json(res, 403, { error: "Solo desde esta máquina." });
      const v = validateReply(await readBody(req, 64 * 1024));
      if (!v.ok) return json(res, 400, { error: v.errors.join(" ") });
      const r = await receiveReply(v.reply, "api");
      return json(res, 200, r.duplicate ? { ok: true, duplicate: true } : { ok: true, id: r.item.id, convId: r.item.convId });
    }
    if (m === "GET" && pathname === "/api/agent-inbox") return json(res, 200, (await readJson("agent-inbox.json")) || { version: 1, items: [] });

    // ----- agentes -----
    if (m === "GET" && pathname === "/api/agents") {
      const tl = await scanner.scan();
      // Las respuestas del inbox también se ven en Agentes.
      const inbox = (await readJson("agent-inbox.json")) || { items: [] };
      const extra = inbox.items.filter((i) => i.source === "api").map((i) => ({
        msgId: i.id, ts: i.at, from: i.from, to: "asistente (inbox)", body: i.text, summary: "Respuesta al inbox del asistente",
        fromProject: i.project || projectFromSessionName(i.from), toProject: PROFILE.projects.root, delivered: true,
        conversation: `${i.from}|asistente (inbox)`, conversationLabel: `${i.from} \u2194 asistente (inbox)`,
      }));
      const messages = [...tl.messages, ...extra].sort((a, b) => Date.parse(a.ts) - Date.parse(b.ts));
      const projects = [...new Set([...tl.projects, ...extra.map((x) => x.fromProject)])].sort();
      const [st3, set3] = await Promise.all([getState(), getSettings()]);
      const wakes = st3.liveWakes && st3.liveWakes.date === localDateKey() ? st3.liveWakes.count : 0;
      return json(res, 200, { ...tl, messages, projects, stats: scanner.stats, live: { ...live.stats, wakesToday: wakes, wakeMax: set3.autoWakeDailyMax, enabled: set3.liveChat !== false } });
    }

    // ----- ajustes -----
    if (m === "GET" && pathname === "/api/settings") return json(res, 200, await getSettings());
    // Lo que la UI necesita del perfil (nombre de la app, del usuario, zona, proyecto raíz).
    if (m === "GET" && pathname === "/api/profile") return json(res, 200, publicProfile(PROFILE));
    if (m === "PUT" && pathname === "/api/settings") {
      const prevSettings = await getSettings();
      const prevIds = prevSettings.providers.map((x) => x.id);
      const r = await saveSettings(await readBody(req));
      // Un proveedor que sale de la lista se lleva su clave guardada.
      if (r.ok) {
        const keep = new Set((r.settings.providers || []).map((x) => x.id));
        for (const id of prevIds) if (!keep.has(id)) { try { await keystore.remove(id); } catch { console.error("claves: no se pudo borrar la clave de un proveedor quitado."); } }
      }
      if (r.ok) { broadcast({ type: "settings", settings: r.settings }); ensureWidget().catch(() => {}); ensureLive().catch(() => {}); }
      // Tareas de Planner vuelve a prenderse: las que quedaron sin marcar aparecen ya, sin esperar al reloj.
      if (r.ok && prevSettings.plannerTasks === false && r.settings.plannerTasks !== false) plannerTick(new Date()).then(() => broadcast({ type: "queue" })).catch((e) => console.error("planner:", e));
      return json(res, r.ok ? 200 : 400, r.ok ? r.settings : { error: r.errors.join(" ") });
    }

    // ----- proveedores de IA: la lista con su estado (nunca el valor de una clave) y la prueba de cada uno -----
    if (m === "GET" && pathname === "/api/providers") {
      const set = await getSettings();
      // keyInvalid: hay una clave guardada que no se pudo descifrar (la UI pide pegarla de nuevo).
      return json(res, 200, { providers: set.providers.map((p) => ({ ...p, status: { ...providerStatus(p, { exhaustion }), keyInvalid: keystore.info(p.id).invalid === true } })), autoFallback: set.autoFallback, provider: set.provider });
    }
    // Clave de un proveedor: se guarda cifrada en data/secrets (lib/keystore.mjs). El cuerpo trae la clave
    // en claro: nunca se loguea ni se devuelve, y los errores del almacén no la incluyen.
    const pkm = /^\/api\/providers\/([^/]+)\/key$/.exec(pathname);
    if (pkm && (m === "PUT" || m === "DELETE")) {
      const id = decodeParam(pkm[1]);
      if (!(await getSettings()).providers.some((x) => x.id === id)) return json(res, 404, { error: "No existe ese proveedor." });
      if (m === "DELETE") {
        try { await keystore.remove(id); } catch (e) { return json(res, 500, { error: e.message }); }
        exhaustion.clear(id);
        return json(res, 200, { ok: true, keySaved: false });
      }
      const { key } = await readBody(req);
      let saved;
      try { saved = await keystore.set(id, key); } catch (e) { return json(res, 400, { error: e.message }); }
      exhaustion.clear(id);
      return json(res, 200, { ok: true, keySaved: true, keyLast4: saved.last4 });
    }
    const ptm = /^\/api\/providers\/([^/]+)\/test$/.exec(pathname);
    if (ptm && m === "POST") {
      const p = (await getSettings()).providers.find((x) => x.id === decodeParam(ptm[1]));
      if (!p) return json(res, 404, { error: "No existe ese proveedor." });
      const r = await testProvider(p);
      if (r.ok) exhaustion.clear(p.id);
      // Si la prueba eligió el modelo sola (estaba vacío o el proveedor no lo conocía), queda guardado.
      if (r.ok && r.model) { try { await saveProviderModel(p.id, r.model); } catch { console.error("proveedores: no se pudo guardar el modelo elegido."); } }
      const out = { ok: r.ok, code: r.code, ms: r.ms, message: r.message };
      if (r.model) out.model = r.model;
      if (r.resetsAt) { out.resetsAt = r.resetsAt; exhaustion.mark(p.id, Date.parse(r.resetsAt), "limite"); }
      return json(res, 200, out);
    }
    // Imágenes que generó un proveedor: solo nombres seguros dentro de data/generated-images.
    const gim = /^\/api\/generated-images\/([^/]+)$/.exec(pathname);
    if (gim && m === "GET") {
      const name = decodeParam(gim[1]);
      const file = /^[A-Za-z0-9._-]+\.(png|jpe?g|webp)$/.test(name) && !name.includes("..") ? path.join(DATA_DIR, "generated-images", name) : null;
      if (!file || !existsSync(file)) return json(res, 404, { error: "No existe esa imagen." });
      res.writeHead(200, { "Content-Type": contentTypeFor(file), "X-Content-Type-Options": "nosniff", "Cache-Control": "private, max-age=31536000, immutable" });
      return res.end(await readFile(file));
    }

    // ----- "Trabajo hoy": la marca de hoy gana sobre vacaciones y día no hábil hasta las 00:00 -----
    if (m === "POST" && pathname === "/api/work-today") {
      const { on } = await readBody(req);
      if (typeof on !== "boolean") return json(res, 400, { error: "on tiene que ser true o false." });
      const now = new Date();
      const st = await updateState((s) => applyWorkToday(s, on, now));
      const assistant = assistantStatus(now, await getSettings(), st);
      const workToday = st.workToday === localDateKey(now);
      broadcast({ type: "work-today", workToday, assistant });
      // El widget, el proceso vivo y los syncs arrancan sin esperar al próximo tick (los syncs los dispara el tick).
      ensureWidget().catch(() => {});
      ensureLive().catch(() => {});
      return json(res, 200, { ok: true, workToday, assistant });
    }

    // ----- "Modo personal": apaga mail, Teams y Planner hasta las 00:00, cualquier día. Opuesto de "Trabajo hoy" -----
    if (m === "POST" && pathname === "/api/personal-mode") {
      const { on } = await readBody(req);
      if (typeof on !== "boolean") return json(res, 400, { error: "on tiene que ser true o false." });
      const now = new Date();
      const st = await updateState((s) => applyPersonalMode(s, on, now));
      const assistant = assistantStatus(now, await getSettings(), st);
      const personalToday = st.personalToday === localDateKey(now);
      broadcast({ type: "personal-mode", personalToday, assistant });
      return json(res, 200, { ok: true, personalToday, assistant });
    }

    // ----- cola "Te necesitan": los botones corren acciones locales o devuelven una de UI; nada vuelve a la sesión -----
    if (m === "GET" && pathname === "/api/queue") return json(res, 200, { items: openItems(await readJson("queue.json"), localDateKey()) });
    // 3.3, sesión trabada: Mandarle un recordatorio (por "Pedile a"; cierra la tarjeta) y Traer su terminal (no la cierra).
    const sqm = /^\/api\/queue\/([A-Za-z0-9_-]+)\/(remind|focus)$/.exec(pathname);
    if (sqm && m === "POST") {
      const [, id, op] = sqm;
      const now = new Date();
      if (op === "focus") {
        const item = ((await readJson("queue.json")) || EMPTY_QUEUE).items.find((i) => i.id === id);
        if (!item) return json(res, 404, { error: "No existe ese ítem." });
        return json(res, 200, await focusTerminal(item.from));
      }
      if (chatBusy()) return json(res, 409, { error: "Ya hay una respuesta en curso." });
      let item = null;
      try {
        await updateQueue((q) => {
          const closed = closedError(q, id, now);
          if (closed) throw closed;
          item = ((q && q.items) || []).find((i) => i.id === id) || null;
          if (item && item.kind !== "stuck") throw Object.assign(new Error("Solo se le recuerda a una sesión trabada."), { status: 400 });
          const next = resolveQueueItem(q, id, null, now).queue;
          return { ...next, items: next.items.map((x) => (x.id === id ? { ...x, resolution: { option: null, label: "Recordatorio" } } : x)) };
        });
      } catch (e) {
        return json(res, e.status || (/No existe/.test(e.message) ? 404 : 400), e.closed ? { error: e.message, closed: true } : { error: e.message });
      }
      const convId = await resolveConv(null);
      return remindStuck(item, { ask: (name, text) => chatSend(res, convId, { text: `Pedile a ${name}: ${text}`, from: "app" }) });
    }
    const qm = /^\/api\/queue\/([A-Za-z0-9_-]+)\/(resolve|discard|process)$/.exec(pathname);
    if (qm && m === "POST") {
      const [, id, op] = qm;
      const body = await readBody(req);
      const now = new Date();
      if (op === "process") return processColdItem(res, id, now);
      let effect = null, applied = null;
      try {
        await updateQueue((q) => {
          // Ya cerrado (otra pestaña, el widget, tu mensaje): 409 con closed, la UI lo da por hecho.
          const closed = closedError(q, id, now);
          if (closed) throw closed;
          if (op === "discard") return discardQueueItem(q, id, now);
          const r = resolveQueueItem(q, id, body.option === undefined ? null : body.option, now);
          effect = r.effect;
          return r.queue;
        });
      } catch (e) {
        return json(res, e.status || (/No existe/.test(e.message) ? 404 : 400), e.closed ? { error: e.message, closed: true } : { error: e.message });
      }
      // Acción local: recién con el ítem resuelto guardado (si no se pudo guardar, no se aplica y un
      // segundo click no la repite). Si la acción falla, el ítem vuelve a abrirse.
      if (effect && effect.kind === "local") {
        applied = await applyAction(effect.action, { by: "user", startSync: (k, why) => startSync(k, why).catch(() => {}) });
        if (!applied.ok) {
          await reopenResolved(id);
          return json(res, 400, { error: applied.error });
        }
      }
      if (applied) { broadcast({ type: "data-changed" }); if (touchesNotes([applied])) broadcast({ type: "notes" }); }
      if (op !== "resolve") return json(res, 200, { ok: true });
      return json(res, 200, { ok: true, effect: effect && applied ? { ...effect, summary: applied.summary } : effect });
    }

    // ----- registro de sesiones -----
    if (m === "GET" && pathname === "/api/sessions") {
      const [index, queue, gh] = await Promise.all([readJson("sessions.json"), readJson("queue.json"), readGh()]);
      // Cada sesión con su barra de git (3.2) y el PR y CI de su rama (3.1); arriba, el estado de gh.
      const sessions = listSessions(index, queue, new Date()).map((s) => { const git = gitWatch.get(s.cwd); return { ...s, git, gh: ghForSession(gh, git) }; });
      return json(res, 200, { sessions, gh: { status: gh.status, checkedAt: gh.checkedAt } });
    }
    if (m === "POST" && pathname === "/api/sessions/open") {
      const { project, text } = await readBody(req);
      if (!String(project || "").trim() || !String(text || "").trim()) return json(res, 400, { error: "Faltan project y text." });
      const st = await getState();
      const convId = st.activeConv && (await getConversation(st.activeConv)) ? st.activeConv : null;
      const r = await applyAction({ type: "session.open", project: String(project).trim(), prompt: String(text) }, { by: "user", convId });
      if (!r.ok) return json(res, 400, { error: r.error });
      return json(res, 200, { ok: true, summary: r.summary, session: r.session || null });
    }
    // Solo server de test: corre el tick de liveness una vez. Body opcional { graceMs }.
    if (m === "POST" && pathname === "/api/sessions/liveness-check" && isTestServer()) {
      const b = await readBody(req);
      return json(res, 200, await livenessTick({ graceMs: Number.isFinite(Number(b.graceMs)) && b.graceMs != null ? Number(b.graceMs) : undefined }));
    }
    // Cerrar o reabrir a mano. Cerrar descarta los ítems abiertos de esa sesión (por el camino serializado de
    // la cola); reabrir no devuelve nada: lo que llegue después vuelve a aparecer solo.
    const scm = /^\/api\/sessions\/([^/]+)\/(close|reopen)$/.exec(pathname);
    if (scm && m === "POST") {
      const name = decodeParam(scm[1]).trim();
      const closing = scm[2] === "close";
      if (!name || name.length > 100) return json(res, 400, { error: "Nombre de sesión inválido." });
      const key = sessionKey(name);
      const reg = (await readJson("sessions.json")) || EMPTY_SESSIONS;
      const entry = reg.sessions && reg.sessions[key];
      if (!entry) return json(res, 404, { error: `No encontré la sesión ${name}.` });
      const now = new Date();
      let discarded = 0;
      if (closing) discarded = await closeSession(entry.name, { by: "usuario", now });
      else await recordSessions([{ type: "reopen", name: entry.name, at: now.toISOString() }]);
      const [index, queue] = await Promise.all([readJson("sessions.json"), readJson("queue.json")]);
      const session = listSessions(index, queue, new Date()).find((s) => sessionKey(s.name) === key) || null;
      return json(res, 200, closing ? { ok: true, session, discarded } : { ok: true, session });
    }
    // Ajustes > GitHub (solo lectura): los repos que se vigilan, cada cuánto y si gh tiene sesión. Nunca trae la salida cruda de gh.
    if (m === "GET" && pathname === "/api/github/status") {
      const [index, queue] = await Promise.all([readJson("sessions.json"), readJson("queue.json")]);
      const active = listSessions(index, queue, new Date()).filter((s) => s.state !== "inactiva" && s.state !== "cerrada" && s.cwd);
      if (active.some((s) => !gitWatch.get(s.cwd))) await gitWatch.refresh(active);
      const gh = await ghAuthCache.get("auth", async () => ghAuthState(await cmdRunner("gh", ["auth", "status"], { timeout: 15000 })));
      return json(res, 200, { repos: watchedRepos(active, (cwd) => gitWatch.get(cwd)), everyMin: WATCH_EVERY_MIN, gh });
    }
    // A4, pestaña Cambios: commits de hoy, archivos del día y CI de la rama de la sesión. git y gh locales, cache corta, sin Claude.
    const scg = /^\/api\/sessions\/([^/]+)\/changes$/.exec(pathname);
    if (scg && m === "GET") {
      const name = decodeParam(scg[1]).trim();
      if (!name || name.length > 100) return json(res, 400, { error: "Nombre de sesión inválido." });
      const entry = ((await readJson("sessions.json")) || EMPTY_SESSIONS).sessions[sessionKey(name)];
      if (!entry) return json(res, 404, { error: `No encontré la sesión ${name}.` });
      if (!entry.cwd) return json(res, 200, { repo: false, error: null, noFolder: true });
      return json(res, 200, await changesCache.get(entry.cwd.toLowerCase(), () => sessionChanges(entry.cwd, { run: cmdRunner })));
    }
    // "Pedile a <sesión>": no le escribe a la sesión; deja el pedido en la conversación activa, como un mensaje del chat.
    const sam = /^\/api\/sessions\/([^/]+)\/ask$/.exec(pathname);
    if (sam && m === "POST") {
      const name = decodeParam(sam[1]).trim();
      const { text } = await readBody(req);
      if (!name || name.length > 100) return json(res, 400, { error: "Nombre de sesión inválido." });
      if (!String(text || "").trim()) return json(res, 400, { error: "Mensaje vacío." });
      // Sin conversación activa: la más reciente, y si no hay ninguna, una nueva.
      const convId = await resolveConv(null);
      return chatSend(res, convId, { text: `Pedile a ${name}: ${String(text).trim()}`, from: "app" });
    }
    // ----- recetas (3.4): pedidos guardados con huecos; se mandan por "Pedile a", como el pedido de arriba -----
    if (m === "GET" && pathname === "/api/recipes") {
      let doc;
      try { doc = await recipeStore.load(); } catch (e) { return json(res, 500, { error: e.message }); }
      const name = String(url.searchParams.get("session") || "").trim();
      const session = name ? (await sessionsWithGit()).find((s) => sessionKey(s.name) === sessionKey(name)) || null : null;
      return json(res, 200, { recipes: recipeForPalette(doc.recipes, { project: session ? session.project : null }), defaults: holeDefaults(session) });
    }
    const srm = /^\/api\/sessions\/([^/]+)\/recipe$/.exec(pathname);
    if (srm && m === "POST") {
      const name = decodeParam(srm[1]).trim();
      const { id, values } = await readBody(req);
      if (!name || name.length > 100) return json(res, 400, { error: "Nombre de sesión inválido." });
      let doc;
      try { doc = await recipeStore.load(); } catch (e) { return json(res, 500, { error: e.message }); }
      const recipe = findRecipe(doc.recipes, id);
      if (!recipe) return json(res, 404, { error: "No encontré esa receta." });
      const session = (await sessionsWithGit()).find((s) => sessionKey(s.name) === sessionKey(name));
      if (!session) return json(res, 404, { error: `No encontré la sesión ${name}.` });
      if (!recipesFor([recipe], session.project).length) return json(res, 400, { error: `La receta "${recipe.name}" no es para ${session.project || session.name}.` });
      const filled = { ...holeDefaults(session), ...(values && typeof values === "object" ? values : {}) };
      const { missing } = fillRecipe(recipe, filled);
      if (missing.length) return json(res, 400, { error: `Falta completar: ${missing.join(", ")}.`, missing });
      const convId = await resolveConv(null);
      const built = buildRecipeMessage(recipe, filled, { convId, liveName: assistantName(convId), ...(await recipeMemory(session.project)) });
      return chatSend(res, convId, { text: recipeChatText(session.name, built.text), from: "app" });
    }

    // ----- Vista (6.1) -----
    if (m === "GET" && pathname === "/api/vista") return json(res, 200, await vistaListing(String(url.searchParams.get("session") || "").trim()));
    // "Pedir cambio": a la sesión que hizo el archivo, por "Pedile a" como las recetas, con la ruta y cómo contestar.
    if (m === "POST" && pathname === "/api/vista/ask") {
      const { session, path: file, text } = await readBody(req);
      const name = String(session || "").trim();
      if (!name || name.length > 100) return json(res, 400, { error: "Nombre de sesión inválido." });
      if (!String(text || "").trim()) return json(res, 400, { error: "Mensaje vacío." });
      if (String(text).length > 4000) return json(res, 400, { error: "El pedido es demasiado largo (máximo 4000)." });
      const r = resolveAbsolute(file);
      if (r.status !== 200) return json(res, r.status, { error: r.error });
      const convId = await resolveConv(null);
      const msg = changeRequestText({ file: r.file, text, convId, liveName: assistantName(convId) });
      return chatSend(res, convId, { text: recipeChatText(name, msg), from: "app" });
    }
    // ----- Vista a artifact (6.2) -----
    if (m === "GET" && pathname === "/api/vista/artifacts") {
      const err = await artifactReady;
      return json(res, 200, { links: err ? [] : artifactSync.list().map(artifactView), autoHeld: await artifactAutoHeld(), error: err ? String(err.message || err) : null });
    }
    if (m === "POST" && ["/api/vista/artifact", "/api/vista/artifact/sync", "/api/vista/artifact/mode"].includes(pathname)) {
      const err = await artifactReady;
      if (err) return json(res, 500, { error: String(err.message || err) });
      const body = (await readBody(req)) || {};
      if (pathname === "/api/vista/artifact/mode") {
        const r = await artifactSync.setMode(String(body.path || ""), body.mode);
        if (r.ok) return json(res, 200, { ok: true, link: artifactView(r.link) });
        return r.reason === "not-linked" ? json(res, 404, { error: ARTIFACT_ERRORS["not-linked"][1] }) : json(res, 400, { error: "Modo inválido (auto o manual)." });
      }
      if (pathname === "/api/vista/artifact/sync") return artifactResult(res, await artifactSync.syncNow(String(body.path || "")));
      // "Publicar como artifact": solo un HTML de las raíces, a la sesión que lo hizo.
      const name = String(body.session || "").trim();
      if (!name || name.length > 100) return json(res, 400, { error: "Nombre de sesión inválido." });
      const r = resolveAbsolute(body.path);
      if (r.status !== 200) return json(res, r.status, { error: r.error });
      if (viewKind(r.file) !== "html") return json(res, 400, { error: "Solo un HTML se publica como artifact." });
      return artifactResult(res, await artifactSync.publish(r.file, name));
    }
    // ----- Vista > Artifacts (los de cualquier sesión de Claude Code en esta PC) -----
    if (m === "GET" && pathname === "/api/vista/local-artifacts") {
      try {
        const st = localArtifacts.state();
        if (!st.scanning && (!st.scannedAt || Date.now() - st.scannedAt > LOCAL_ARTIFACTS_REFRESH_MS)) {
          localArtifacts.scan().catch((e) => console.error("local-artifacts:", e.message || e));
        }
        const after = localArtifacts.state();
        const items = await Promise.all(localArtifacts.list().map(async (it) => {
          let resolvedPath = null;
          for (const candidate of localArtifactCandidates(it)) {
            try { if ((await stat(candidate)).isFile()) { resolvedPath = candidate; break; } } catch { /* probar el siguiente */ }
          }
          return localArtifactLink({ ...it, path: resolvedPath }, Boolean(resolvedPath));
        }));
        return json(res, 200, { items, scanning: after.scanning, scannedAt: after.scannedAt });
      } catch (e) {
        return json(res, 200, { items: [], scanning: false, scannedAt: null, error: String((e && e.message) || e) });
      }
    }
    // Borrar de esta PC: borra solo la copia local, nunca el original ni nada en claude.ai.
    if (m === "DELETE" && pathname.startsWith("/api/vista/local-artifacts/")) {
      let id;
      try { id = decodeURIComponent(pathname.slice("/api/vista/local-artifacts/".length)); } catch { return json(res, 400, { error: "La ruta tiene un % mal formado." }); }
      const r = await localArtifacts.deleteCopy(id);
      if (!r.ok && r.reason === "bad-id") return json(res, 400, { error: "Id inválido." });
      if (!r.ok && r.reason === "not-found") return json(res, 404, { error: "No existe ese artifact." });
      return json(res, 200, { ok: true });
    }

    // ----- cierre -----
    if (m === "GET" && pathname === "/api/closing/summary") return json(res, 200, await closingSummary(new Date()));
    if (m === "POST" && pathname === "/api/closing") {
      const { answer, decisions } = await readBody(req);
      if (!["snooze", "late", "close", "reopen"].includes(answer)) return json(res, 400, { error: "Respuesta inválida." });
      // "Cerrar" con decisiones: se aplican antes del shutdown. Si algo falla, no se cierra.
      if (answer === "close" && decisions !== undefined) {
        try { await applyClosingDecisions(decisions, new Date()); } catch (e) { return json(res, e.status || 400, { error: e.message }); }
      }
      const st = await updateState((s) => ({ ...s, closing: applyClosingAnswer(s.closing || {}, answer, new Date()) }));
      broadcast({ type: "closing-answer", answer });
      json(res, 200, { ok: true, closing: st.closing });
      if (answer === "close") shutdown("cerrar-todo");
      // Reabrir: el widget y el proceso vivo vuelven sin esperar al próximo tick.
      if (answer === "reopen") { ensureWidget().catch(() => {}); ensureLive().catch(() => {}); }
      return;
    }
    if (m === "POST" && pathname === "/api/closing/test") {
      // Para probar el aviso: muestra el modal y el toast sin tocar el estado.
      broadcast({ type: "closing", test: true });
      const t = await showToast(`${APP_NAME}: prueba de aviso`, "Así te aviso a la hora de cierre.", URL_BASE);
      return json(res, 200, { ok: true, toast: t });
    }

    // ----- chat -----
    if (m === "GET" && pathname === "/api/chat") {
      // Cada conversación trae su costo y los minutos que le quedan caliente (null: el vivo está en ella).
      const now = new Date();
      // listConversations y allConversations salen de la misma cache: no se relee ninguna que no cambió.
      const byId = new Map((await allConversations()).map((c) => [c.id, c]));
      const conversations = (await listConversations()).map((c) => {
        const conv = byId.get(c.id) || null;
        const messages = conv ? conv.messages : [];
        // resumeMode: cómo arranca el próximo turno ("liviana" muestra "Retomar completo").
        return { ...c, cost: conversationCost(conv), warmMin: warmMinutesLeft({ now, liveHere: live.alive && live.convId === c.id, messages }), resumeMode: conv ? resumeMode({ now, conv }) : "nueva" };
      });
      return json(res, 200, { conversations, busy: chatBusy() });
    }
    if (m === "POST" && pathname === "/api/chat/new") return json(res, 200, await newConversation());
    if (m === "POST" && pathname === "/api/chat/stop") return json(res, 200, { stopped: stopChat() });
    const cm = /^\/api\/chat\/([a-z0-9-]+)(\/send)?$/i.exec(pathname);
    if (cm && m === "GET" && !cm[2]) {
      const c = await getConversation(cm[1]);
      return c ? json(res, 200, c) : json(res, 404, { error: "No existe esa conversación." });
    }
    const um = /^\/api\/chat\/([a-z0-9-]+)\/actions\/([a-z0-9-]+)\/undo$/i.exec(pathname);
    if (um && m === "POST") {
      const r = await undoChatAction({ convId: um[1], actionId: um[2], startSync: (k, why) => startSync(k, why).catch(() => {}) });
      broadcast({ type: "data-changed" });
      if (touchesNotes([r.action])) broadcast({ type: "notes" });
      return json(res, 200, r);
    }
    if (cm && m === "DELETE" && !cm[2]) {
      if (chatBusyWith(cm[1])) return json(res, 409, { error: "Esa conversación está respondiendo: detenela primero." });
      const r = await trashConversation(cm[1]);
      return json(res, r.ok ? 200 : 404, r);
    }
    const rm = /^\/api\/chat\/([a-z0-9-]+)\/restore$/i.exec(pathname);
    if (rm && m === "POST") { const r = await restoreConversation(rm[1]); return json(res, r.ok ? 200 : 410, r); }
    const am = /^\/api\/chat\/([a-z0-9-]+)\/activate$/i.exec(pathname);
    if (am && m === "POST") {
      if (!(await getConversation(am[1]))) return json(res, 404, { error: "No existe esa conversación." });
      const prev = (await getState()).activeConv;
      if (prev !== am[1]) await updateState((s2) => ({ ...s2, activeConv: am[1] }));
      await ensureLive(am[1]).catch(() => {});
      return json(res, 200, { ok: true, live: live.stats });
    }
    // Imágenes: POST sube una (cuerpo binario crudo, el tipo sale de los magic bytes), GET la sirve.
    const atm = /^\/api\/chat\/([a-z0-9-]+)\/attachments(?:\/([^/]+))?$/i.exec(pathname);
    if (atm && m === "POST" && !atm[2]) {
      if (!(await getConversation(atm[1]))) return json(res, 404, { error: "No existe esa conversación." });
      const a = await saveAttachment({ root: ATTACH_DIR, convId: atm[1], buf: await readRaw(req, MAX_ATTACH_BYTES) });
      return json(res, 200, { ...a, url: `/api/chat/${atm[1]}/attachments/${a.name}` });
    }
    if (atm && m === "GET" && atm[2]) {
      const p = resolveAttachment(ATTACH_DIR, atm[1], atm[2]);
      if (!p || !existsSync(p)) return json(res, 404, { error: "No existe esa imagen." });
      res.writeHead(200, { "Content-Type": contentTypeFor(p), "X-Content-Type-Options": "nosniff", "Cache-Control": "private, max-age=31536000, immutable" });
      return res.end(await readFile(p));
    }
    if (cm && m === "POST" && cm[2]) return chatSend(res, cm[1], await readBody(req));

    return json(res, 404, { error: "No existe esa ruta." });
  } catch (err) {
    if (!res.headersSent) json(res, err.status || 500, { error: String((err && err.message) || err) });
    else try { res.end(); } catch { /* nada */ }
  }
});

/**
 * "Procesar ahora" de una fría: corre el turno de sesión ya, sin mirar ni sumar el tope de
 * despertares. El ítem se resuelve recién cuando el turno arrancó; si no puede correr, queda
 * abierto y la respuesta (409) dice por qué.
 */
async function processColdItem(res, id, now) {
  const q0 = (await readJson("queue.json")) || EMPTY_QUEUE;
  const closed = closedError(q0, id, now);
  if (closed) return json(res, 409, { error: closed.message, closed: true });
  try { resolveQueueItem(q0, id, null, now); } catch (e) { return json(res, /No existe/.test(e.message) ? 404 : 400, { error: e.message }); }
  const it = q0.items.find((x) => x.id === id);
  if (it.kind !== "cold") return json(res, 400, { error: "Procesar ahora es solo para una respuesta fría." });
  if (!it.convId) return json(res, 400, { error: "Ese ítem no tiene conversación." });
  if (explicitTurns.has(it.convId)) return json(res, 409, { error: "Ya la estoy procesando." });
  const started = new Promise((resolve) => explicitTurns.set(it.convId, { resolve, itemId: id }));
  sessionTurns.notify(it.convId);
  // settle la corre ya (después del turno en curso, si hay). Si por algo no la tomó, el pedido no queda colgado.
  sessionTurns.settle(it.convId)
    .catch((e) => console.error("turno de sesión:", e))
    .finally(() => { const r = explicitTurns.get(it.convId); if (r) { explicitTurns.delete(it.convId); r.resolve({ ok: false, error: "El turno no arrancó." }); } });
  const out = await started;
  // Sin respuestas pendientes no hay nada que procesar: el ítem quedó viejo y se cierra.
  if (!out.ok && !out.empty) return json(res, 409, { error: out.error });
  await closeColdAs(id, out.empty ? COLD_EMPTY : COLD_PROCESSED).catch((e) => console.error("cola:", e.message || e));
  return json(res, 200, out.empty ? { ok: true, empty: true } : { ok: true });
}

// Cómo se cerró una fría (resolution.label). El turno de "Procesar ahora" corre aparte de la ruta:
// si encuentra todo ya leído, corrige COLD_PROCESSED por COLD_EMPTY, llegue antes o después.
const COLD_PROCESSED = "Procesar ahora";
const COLD_EMPTY = "Ya no había respuestas pendientes";
const COLD_BY_MESSAGE = "Procesada con tu mensaje";
/** Cierra una fría con su etiqueta: si sigue abierta la resuelve; si ya se cerró como procesada y era vacía, corrige la etiqueta; si no, nada. */
function closeColdAs(id, label) {
  return updateQueue((q) => {
    const it = q.items.find((x) => x.id === id);
    if (!it) return null;
    const now = new Date();
    if (isOpenOn(it, localDateKey(now))) {
      const r = resolveQueueItem(q, id, null, now);
      return { ...r.queue, items: r.queue.items.map((x) => (x.id === id ? { ...x, resolution: { option: null, label } } : x)) };
    }
    const wasProcessed = it.status === "resolved" && it.resolution && it.resolution.label === COLD_PROCESSED;
    if (label !== COLD_EMPTY || !wasProcessed) return null;
    return { ...q, items: q.items.map((x) => (x.id === id ? { ...x, resolution: { ...x.resolution, label } } : x)) };
  });
}

/**
 * Ítem que ya no está abierto: error 409 con closed (la UI lo da por hecho) y un texto según cómo
 * se cerró. null si está abierto o no existe (eso lo contesta la validación de siempre: 404).
 */
function closedError(q, id, now) {
  const it = ((q && q.items) || []).find((x) => x.id === id);
  if (!it || isOpenOn(it, localDateKey(now))) return null;
  const byMessage = it.status === "resolved" && it.resolution && it.resolution.label === COLD_BY_MESSAGE;
  return Object.assign(new Error(byMessage ? "Ya se procesó con tu mensaje." : "Esto ya estaba resuelto."), { status: 409, closed: true });
}

/** Las frías abiertas de una conversación se cierran cuando el usuario le escribe: su turno lee esas respuestas. */
function resolveColdFor(convId, now = new Date()) {
  return updateQueue((q) => {
    const ids = new Set(openItems(q, localDateKey(now)).filter((i) => i.kind === "cold" && i.convId === convId).map((i) => i.id));
    if (!ids.size) return null;
    let next = q;
    for (const id of ids) next = resolveQueueItem(next, id, null, now).queue;
    return { ...next, items: next.items.map((x) => (ids.has(x.id) ? { ...x, resolution: { option: null, label: COLD_BY_MESSAGE } } : x)) };
  });
}

/** Mensaje del usuario al chat con streaming SSE. Lo usan el chat y "Pedile a <sesión>" (POST /api/sessions/:name/ask). */
async function chatSend(res, convId, { text, provider, from, attachments, full, think } = {}) {
  // "Pensar más": este turno va con opus por claude -p (no por el vivo, que arrancó con otro modelo).
  const thinkMore = think === true;
  // full: "Retomar completo" (--resume con todo el contexto en vez de la reanudación liviana).
  const fullResume = full === true;
  const cm = [null, convId];
  await updateState((s2) => ({ ...s2, activeConv: cm[1] }));
  const att = await collectAttachments(ATTACH_DIR, cm[1], attachments);
  if (!att.ok) return json(res, 400, { error: att.error });
  if ((!text || !String(text).trim()) && !att.items.length) return json(res, 400, { error: "Mensaje vacío." });
  // Las respuestas de sesiones se resumen antes que el mensaje del usuario: se espera el turno
  // de sesión en curso y se corre ya el pendiente de esta conversación. Mientras, no arranca otro.
  const release = sessionTurns.hold();
  try {
    // Con "Retomar completo" el turno de sesión no corre: lo lee este mismo turno, sin rotar.
    await sessionTurns.settle(cm[1], { runPending: !fullResume });
    if (chatBusy()) return json(res, 409, { error: "Ya hay una respuesta en curso." });
    // Sin adjuntos, el router decide si va al vivo o se contesta acá (lib/router.mjs).
    let route = att.items.length ? { kind: "chat" } : routeMessage(text);
    let chatText = String(text || "");
    // /receta (3.4): lista, pregunta lo que falta o, con todo listo, le pasa el pedido al vivo.
    if (route.command === "receta") {
      const r = await recipeTurn(route.args, cm[1]);
      if (r.text) { chatText = r.text; route = { kind: "chat" }; } else route = { ...route, reply: r.reply };
    }
    if (route.kind === "chat" && thinkMore) await releaseLiveForThink(cm[1]);
    else if (route.kind === "chat") await ensureLive(cm[1], { full: fullResume }).catch(() => {});
    res.writeHead(200, { "Content-Type": "text/event-stream; charset=utf-8", "Cache-Control": "no-store", Connection: "keep-alive" });
    const send = (ev) => { try { res.write(`data: ${JSON.stringify(ev)}\n\n`); } catch { /* el navegador se fue */ } };
    // Mientras corre el turno el deck ve "pensando": se recalcula seguido (solo durante el turno, nunca en reposo).
    const deckTick = setInterval(() => deckNotifier.refresh().catch(() => {}), 500);
    try {
      const msg = route.kind === "chat"
        ? await sendChat({ convId: cm[1], text: chatText, attachments: att.items, provider, settings: await getSettings(), send, startSync: (k, r) => startSync(k, r).catch(() => {}), full: fullResume, think: thinkMore, saving: await savingOn() })
        : await localTurn(route, { convId: cm[1], text: String(text || "").trim(), send });
      // La fría se cierra solo si el turno leyó las respuestas: si falló o se cortó, sigue abierta.
      if (route.kind === "chat" && msg.status === "ok") await resolveColdFor(cm[1]).catch((e) => console.error("cola:", e.message || e));
      if (from !== "widget") notifyWidget(noticeFromChat(msg));
      broadcast({ type: "chat-updated", convId: cm[1], from: from || "app" });
      if (touchesNotes(msg.actions)) broadcast({ type: "notes" });
    } catch (e) {
      send({ type: "error", error: String(e.message || e) });
    } finally {
      clearInterval(deckTick);
      deckNotifier.refresh().catch(() => {});
    }
    return res.end();
  } finally {
    release();
  }
}

server.on("error", (e) => {
  if (e.code === "EADDRINUSE") {
    console.error(`El puerto ${PORT} ya está en uso: el asistente probablemente ya está corriendo en ${URL_BASE}`);
    process.exit(2);
  }
  throw e;
});

// Una lectura completa cortada por un reinicio quedó "leyendo" para siempre (y el botón da 409):
// al arrancar pasa a error, así se puede volver a pedir. Por updateNovedades, como toda escritura.
async function recoverFullReads() {
  const doc = await readJson("novedades.json");
  const stuck = (x) => x && x.full && x.full.status === "leyendo";
  if (!doc || !Array.isArray(doc.items) || !doc.items.some(stuck)) return;
  await updateNovedades((d) => { for (const x of d.items) if (stuck(x)) x.full = { status: "error", error: "Se cortó la lectura" }; return d; });
}
await recoverFullReads().catch((e) => console.error("leer completo:", e));

// Almacén de claves de los proveedores de IA. El server de test usa un cifrado falso (reversible, solo
// para tests) para no llamar a PowerShell; el real usa DPAPI. Si no carga, avisa sin datos y sigue.
if (isTestServer()) {
  const b64 = (s) => Buffer.from(String(s), "utf8").toString("base64");
  setKeystore(createKeystore({
    file: path.join(DATA_DIR, "secrets", "keys.json"),
    crypto: { protect: async (plain) => `fake:${b64(plain)}`, unprotect: async (blob) => Buffer.from(String(blob).replace(/^fake:/, ""), "base64").toString("utf8") },
  }));
}
try { await keystore.load(); } catch { console.error("claves: no se pudo cargar el almacén de claves, sigo sin ellas."); }
// Una sola vez por arranque: la clave guardada con un id viejo de Gemini pasa a "gemini", y la de una
// variable de entorno se guarda cifrada. Nunca se loguea el valor.
try {
  const provs = (await getSettings()).providers || [];
  if (provs.some((p) => p.id === "gemini")) {
    for (const old of ["gemini-texto", "gemini-busqueda", "gemini-imagenes"]) {
      const k = keystore.keys()[old];
      if (!k) continue;
      if (!keystore.info("gemini").hasKey) await keystore.set("gemini", k);
      await keystore.remove(old);
    }
  }
  for (const p of provs) {
    if (!p.apiKeyEnv || keystore.info(p.id).hasKey) continue;
    const v = String(process.env[p.apiKeyEnv] || "").trim();
    if (!v) continue;
    try { await keystore.set(p.id, v); } catch { console.error("claves: no se pudo guardar una clave que venía de una variable de entorno."); }
  }
} catch { console.error("claves: no se pudieron migrar las claves de las variables de entorno."); }

server.listen(PORT, HOST, () => {
  console.log(`\n  ${APP_NAME}  ->  ${URL_BASE}\n  (Ctrl+C para cerrar)\n`);
  if (!AUTO) console.log(`  Server de test (pid ${process.pid}, puerto ${PORT}): sin jobs automáticos ni claude`);
  deckNotifier.baseline().catch(() => {});
  if (AUTO) setTimeout(tick, 1500);
  if (!NO_DESKTOP) { checkTeams(); setInterval(checkTeams, 60 * 1000); }
  syncPlanTimes().catch((e) => console.error("preparación:", e));
  if (!NO_DESKTOP) uia.start();
  ensureWidget().catch(() => {});
  ensureLive().catch(() => {});
  getState().then((st) => {
    if (NO_DESKTOP) return;
    const ok = watcher.start({ fromOrder: st.wpnCursor || null });
    console.log(ok ? `  Novedades: vigilando las notificaciones de Windows desde #${watcher.last}` : `  Novedades: ${watcher.stats.error}`);
  });
  if (AUTO) setInterval(tick, 30 * 1000);
  // Vigías de git y GitHub (3.1 y 3.2): su propio reloj, cada 5 minutos.
  if (AUTO) { setTimeout(watchTick, 1500); setInterval(watchTick, WATCH_MS); }
  // Vista a artifact (6.2): publica solo lo sucio, quieto 2 minutos, en modo auto.
  if (AUTO) setInterval(artifactTick, ARTIFACT_TICK_MS);
  // Cierre automático de sesiones muertas: abre procesos (PowerShell), así que con el mismo criterio que los otros.
  if (AUTO && !NO_DESKTOP) { setTimeout(livenessTick, 3000); setInterval(livenessTick, LIVENESS_MS); }
});

process.on("SIGINT", () => shutdown("sigint"));

// Skill asistente-reply (el "Cómo contestarme" largo): se escribe en ~/.claude/skills al arrancar,
// solo si cambió. Un server de test no la toca: pisaría la del usuario con el perfil de prueba.
if (!isTestServer()) syncReplySkill({ log: (m) => console.log(`  ${m}`) });
