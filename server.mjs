// Server http nativo del asistente (cero dependencias), solo en 127.0.0.1.
// Sirve la UI, expone la data de data/, el chat con streaming (SSE), los syncs
// y el scheduler interno. Lo personal (nombre, zona, carpetas) sale de profile.json.
import http from "node:http";
import { readFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import path from "node:path";
import {
  ROOT, readJson, writeJsonAtomic, getSettings, saveSettings, getState, updateState,
  listConversations, getConversation, updateConversation, trashConversation, restoreConversation, purgeTrash, CHAT_DIR,
} from "./lib/store.mjs";
import { MAX_ATTACH_BYTES, saveAttachment, resolveAttachment, collectAttachments, contentTypeFor, purgeOrphanAttachments } from "./lib/attachments.mjs";
import { LiveChat, wakeAllowed, countWake, assistantName, liveDecision, applyWakeCost } from "./lib/livechat.mjs";
import { extractSuggestions } from "./public/suggest.js";
import { stripActionBlocks } from "./public/md.js";
import { assistantStatus, isJobDue, closingDecision, applyClosingAnswer, liveBlockReason, JOBS, applyWorkToday } from "./lib/schedule.mjs";
import { localDateKey, localTime, zonedParts } from "./lib/time.mjs";
import { validatePlan, validateInbox, INBOX_STATUSES } from "./lib/validate.mjs";
import { TranscriptScanner } from "./lib/transcripts.mjs";
import { runSync, isSyncRunning, cancelAllSyncs } from "./lib/sync.mjs";
import { sendChat, stopChat, chatBusy, chatBusyWith, newConversation, undoChatAction, appendAgentReply, setLiveRunner, roleLive, runSessionTurn, contextPrompt } from "./lib/chat.mjs";
import { SessionTurnQueue, sessionTurnDecision, conversationWarm, clip } from "./lib/sessionturn.mjs";
import { validateReply, isDuplicateReply, importRepliesFromTimeline, replyKey } from "./lib/agentinbox.mjs";
import { projectFromSessionName } from "./lib/transcripts.mjs";
import { applyAction, readPersonal, readNotes, syncPlanTimes } from "./lib/actions-io.mjs";
import { dueReminders } from "./lib/prep.mjs";
import { findOverlaps, toCalendarEvents } from "./lib/personal.mjs";
import { NotificationWatcher } from "./lib/notifications.mjs";
import { classifyImportance, isTruncated, quotaAllows, teamsRunningFrom } from "./lib/importance.mjs";
import { diffCalendars } from "./lib/caldiff.mjs";
import { runFullRead } from "./lib/fullread.mjs";
import { UiaWatcher, logRaw } from "./lib/uiawatch.mjs";
import { WidgetProcess, widgetShouldRun, noticeFromNovedad, noticeFromChat, noticeFromWake, effectsForNovedad } from "./lib/widget.mjs";
import { summaryFields, summaryOf } from "./lib/summary.mjs";
import { routeMessage } from "./lib/router.mjs";
import { launchTerminal } from "./lib/terminal.mjs";
import { teamsQuickPrompt, runQuick, estadoText, farewellText, costToday, quickPendingItem, recordLocalTurn } from "./lib/quick.mjs";
import { randomUUID } from "node:crypto";
import { soundLevel, soundRepeat, applyMute } from "./lib/sound.mjs";
import { execFile } from "node:child_process";
import { resolveClaudeBin, onRateLimitEvent, isTestServer } from "./lib/claude.mjs";
import { parseRateLimitEvent, mergeUsage, weeklyAlertKey, usageSummary } from "./lib/usage.mjs";
import { showToast } from "./lib/notify.mjs";
import { getProfile, publicProfile } from "./lib/profile.mjs";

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
  "/icons.js": ["icons.js", "text/javascript; charset=utf-8"],
  "/icon.svg": ["icon.svg", "image/svg+xml"],
};

/** Alguna acción aplicada tocó las notas de mejora: la vista Hoy las recarga. */
const touchesNotes = (actions) => (actions || []).some((a) => a && a.ok && String(a.type || "").startsWith("note."));

// ---------- SSE de eventos del server ----------
const clients = new Set();
function broadcast(event) {
  const data = `data: ${JSON.stringify({ ...event, at: new Date().toISOString() })}\n\n`;
  for (const res of clients) { try { res.write(data); } catch { clients.delete(res); } }
}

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
let shuttingDown = false;
/**
 * Arranca el proceso vivo para la conversación pedida (o la activa) si corresponde; si no, lo cierra.
 * Uno que ya corre en otra conversación se deja ahí: reiniciarlo cuesta todo el contexto otra vez.
 */
async function ensureLive(convId) {
  if (!AUTO) return;
  const [settings, st] = await Promise.all([getSettings(), getState()]);
  const today = localDateKey();
  const id = convId || st.activeConv;
  // La hora de cierre no corta el vivo: solo "Cerrar" (cerrado por hoy). Cada corte loguea su razón.
  const block = liveBlockReason(new Date(), settings, st, { wakeOk: wakeAllowed(st.liveWakes, today, settings.autoWakeDailyMax), convId: id });
  const ok = !block;
  const conv = ok ? await getConversation(id) : null;
  const d = liveDecision({ ok, conv, alive: live.alive, liveConvId: live.convId, busy: live.busy });
  if (d === "stop") live.stop(block || "la conversación activa no existe");
  if (d !== "start") return;
  live.start({ convId: conv.id, sessionId: conv.claudeSessionId, resume: Boolean(conv.claudeStarted), systemPrompt: roleLive(assistantName(conv.id)), model: settings.claudeModel || undefined, costBase: conv.claudeCostTotal });
}
// El chat usa el proceso vivo si está en esa conversación; si está ocupado con un despertar, espera.
setLiveRunner(async (conv) => {
  if (!live.alive || live.convId !== conv.id) return null;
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
    if (content) c.messages.push({ id: `wake-${Date.now()}`, role: "assistant", content, summary, ts: at, status: w.ok === false ? "error" : "ok", wake: true, from: w.from || null, cost: w.cost, usage: w.usage, suggestions });
    applyWakeCost(c, w.cost);
    c.updatedAt = at;
  }) : null;
  if (conv) {
    broadcast({ type: "chat-updated", convId: conv.id, from: "agent" });
    notifyWidget(noticeFromWake({ from: w.from, content, summary, suggestions, status: w.ok === false ? "error" : "ok" }, w.peerText));
  }
  if (!wakeAllowed(counter, today, settings.autoWakeDailyMax)) {
    live.stop("tope de despertares del día");
    console.log(`vivo: tope de ${settings.autoWakeDailyMax} despertares; las respuestas caen al buzón`);
  }
}

// Widget de escritorio: proceso WPF aparte que escucha los avisos por SSE.
const widget = new WidgetProcess({ baseUrl: URL_BASE, title: APP_NAME });
/** Manda el aviso al widget con el nivel de sonido que decide el server (lib/sound.mjs); el widget solo lo reproduce. */
function notifyWidget(notice) {
  if (!notice) return;
  Promise.all([getSettings(), getState()])
    .then(([settings, state]) => { const sound = soundLevel(notice, settings, state, new Date()); broadcast({ type: "widget", ...notice, sound, repeat: soundRepeat(sound) }); })
    .catch(() => broadcast({ type: "widget", ...notice, sound: null, repeat: null }));
}

// ---------- turno de sesión: lo que llega al buzón se resume al instante ----------
// Uno por vez, después de un turno en curso (chat o vivo), y lo que llega junto va en uno solo.
const sessionTurns = new SessionTurnQueue({
  isBusy: () => chatBusy() || live.busy,
  run: (id) => runSessionFor(id),
  log: (m) => console.log(`${liveStamp()} ${m}`),
});
async function sessionDecision(convId) {
  const [settings, state, conv] = await Promise.all([getSettings(), getState(), getConversation(convId)]);
  const now = new Date();
  const warm = conversationWarm({ now, liveHere: live.alive && live.convId === convId, messages: conv ? conv.messages : [] });
  return { settings, d: AUTO ? sessionTurnDecision({ now, today: localDateKey(), settings, state, warm }) : { action: "inbox", reason: "server de test" } };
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
/** Una respuesta nueva en el buzón: turno de sesión si corresponde; si no, aviso crudo como antes. */
async function routeReply(item) {
  const { settings, d } = await sessionDecision(item.convId);
  if (d.action === "run") { sessionTurns.notify(item.convId); return; }
  notifyWidget(replyNotice(item.from, item.text));
  if (d.action === "cap") await capNotice(settings);
}
/** Corre el turno de sesión de una conversación: resumen en el chat, costo, tope y aviso al widget. */
async function runSessionFor(convId) {
  const { settings, d } = await sessionDecision(convId);
  if (d.action !== "run") {
    // Cambió entre que llegó y la ventana: queda para el próximo mensaje, con el aviso crudo.
    const conv = await getConversation(convId);
    const pending = conv ? conv.messages.filter((m) => m.role === "agent" && !m.delivered) : [];
    if (pending.length) notifyWidget(replyNotice(pending.map((m) => m.from).join(", "), clip(pending.at(-1).content, 240)));
    if (d.action === "cap") await capNotice(settings);
    return;
  }
  const r = await runSessionTurn({ convId, settings });
  if (r.status === "busy") { sessionTurns.notify(convId); return; }
  if (r.status === "empty") return;
  const today = localDateKey();
  await updateState((s) => ({ ...s, liveWakes: countWake(s.liveWakes, today) }));
  broadcast({ type: "chat-updated", convId, from: "agent" });
  notifyWidget(noticeFromWake(r.msg));
  console.log(`${liveStamp()} turno de sesión: ${r.count} respuesta(s) de ${r.msg.from} por ${r.live ? "el vivo" : "--resume"}, ${r.status}${typeof r.cost === "number" ? `, US$ ${r.cost.toFixed(3)}` : ""}${r.msg.error ? ` (${r.msg.error})` : ""}`);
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
  const fx = effectsForNovedad(item, settings);
  notifyWidget(fx.widget);
  if (fx.calendarSync) {
    // UN sync por tanda de avisos de reunión: ventana de 10 min.
    if (!isSyncRunning("calendar") && Date.now() - lastCalNotifSync > CAL_NOTIF_WINDOW_MS) {
      lastCalNotifSync = Date.now();
      startSync("calendar", "notificación").catch(() => {});
    }
    return;
  }
  if (fx.fullRead) fullReadFor(item, settings).catch((e) => console.error("leer completo:", e));
}

/** Pide el mensaje completo UNA vez por notificación y con tope diario. */
async function fullReadFor(item, settings) {
  const st = await getState();
  const fr = st.fullReads || {};
  if ((fr.ids || []).includes(item.id)) return;
  if (!quotaAllows(fr, new Date(), settings.fullReadDailyMax)) {
    await updateNovedades((doc) => { const x = doc.items.find((i) => i.id === item.id); if (x) x.full = { status: "cupo" }; return doc; });
    broadcast({ type: "novedad-update", id: item.id });
    return;
  }
  const today = localDateKey(new Date());
  await updateState((s) => {
    const q = s.fullReads && s.fullReads.date === today ? s.fullReads : { date: today, count: 0, ids: (s.fullReads && s.fullReads.ids) || [] };
    return { ...s, fullReads: { date: today, count: (q.count || 0) + 1, ids: [...(q.ids || []), item.id].slice(-300) } };
  });
  await updateNovedades((doc) => { const x = doc.items.find((i) => i.id === item.id); if (x) x.full = { status: "leyendo" }; return doc; });
  broadcast({ type: "novedad-update", id: item.id });
  const r = await runFullRead(item, { model: settings.syncModel || undefined });
  const full = r.ok
    ? { status: r.found && r.text ? "ok" : "no-encontrado", text: r.text || "", link: r.link || null, cost: r.cost ?? null, usage: r.usage || null, ms: r.ms }
    : { status: "error", error: r.error, cost: r.cost ?? null, ms: r.ms };
  await updateNovedades((doc) => { const x = doc.items.find((i) => i.id === item.id); if (x) x.full = full; return doc; });
  broadcast({ type: "novedad-update", id: item.id });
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
const scanner = new TranscriptScanner({ days: 7 });
const jobLog = []; // últimos eventos de jobs, para la UI

async function statusPayload() {
  const now = new Date();
  const [settings, state] = await Promise.all([getSettings(), getState()]);
  const closing = state.closing || {};
  return {
    version: VERSION, now: now.toISOString(), today: localDateKey(now), startedAt: startedAt.toISOString(),
    settings, assistant: assistantStatus(now, settings, state),
    jobs: Object.fromEntries(Object.keys(JOBS).map((k) => [k, {
      running: isSyncRunning(k), lastRun: state.lastRuns?.[k] || null, lastResult: state.lastResults?.[k] || null, from: JOBS[k].from,
    }])),
    closing: { pending: closingDecision(now, settings, closing, state) === "pending", ...closing },
    workToday: state.workToday === localDateKey(now),
    chatBusy: chatBusy(), claudeBin: Boolean(resolveClaudeBin()), log: jobLog.slice(-20),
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

async function quickAnswer(command, settings, now) {
  if (command === "teams") {
    const data = teamsQuickPrompt(await readJson("novedades.json"), now);
    if (!data) return { ok: true, text: "No hay novedades importantes de Teams hoy." };
    return runQuick({ command, prompt: data, settings });
  }
  return runQuick({ command, prompt: await contextPrompt(), settings });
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
  const prevCalendar = kind === "calendar" ? await readJson("calendar.json") : null;
  await updateState((s) => ({ ...s, lastRuns: { ...(s.lastRuns || {}), [kind]: new Date().toISOString() } }));
  broadcast({ type: "sync", kind, phase: "start", reason });
  jobLog.push({ at: new Date().toISOString(), kind, phase: "start", reason });
  const result = await runSync(kind, {
    model: settings.syncModel || undefined,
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
  return summary;
}

let firstTick = true;
async function tick() {
  try {
    const now = new Date();
    const [settings, state] = await Promise.all([getSettings(), getState()]);
    for (const job of Object.keys(JOBS)) {
      if (isJobDue(job, { now, settings, state, startup: firstTick, running: isSyncRunning(job) })) {
        startSync(job, firstTick ? "arranque" : "horario").catch(() => {});
      }
    }
    firstTick = false;
    await prepTick(now, settings).catch((e) => console.error("preparación:", e));
    purgeTrash(now)
      .then(() => purgeOrphanAttachments(ATTACH_DIR, { chatDir: CHAT_DIR, trashDir: path.join(CHAT_DIR, "papelera") }))
      .catch(() => {});
    if (importTicks++ % 4 === 0) importRepliesFromTranscripts().catch((e) => console.error("inbox:", e));
    ensureWidget().catch(() => {});
    ensureLive().catch(() => {});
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
    let usage = null, alertKey = null;
    await updateState((s) => {
      usage = mergeUsage(s.usage, parsed, new Date());
      alertKey = weeklyAlertKey(usage, s.usageWeeklyAlerted || null);
      return { ...s, usage, ...(alertKey ? { usageWeeklyAlerted: alertKey } : {}) };
    });
    broadcast({ type: "usage", usage, summary: usageSummary(usage) });
    if (alertKey) {
      const pct = usage.windows.seven_day.pct;
      const item = { id: `uso-semanal-${alertKey}`, source: "asistente", kind: "usage", title: "Uso semanal de Claude al ${pct} %", body: "Pasaste el 95 % del uso semanal. Para lo que no sea urgente conviene el proveedor alternativo (Ajustes, Proveedor).", at: new Date().toISOString(), important: true, reason: "uso", seen: false };
      await updateNovedades((doc) => { doc.items.unshift(item); return doc; });
      broadcast({ type: "novedad", item });
      notifyWidget({ kind: "usage", title: "Uso semanal al " + pct + " %", text: item.body, open: "#/ajustes" });
    }
  })().catch((e) => console.error("uso:", e));
});

/** Avisa la preparación antes de una reunión, una vez por item y horario. */
async function prepTick(now, settings) {
  if (!assistantStatus(now, settings, await getState()).on) return;
  const [plan, cal, st] = await Promise.all([readJson("plan.json"), readJson("calendar.json"), getState()]);
  const due = dueReminders(plan, (cal && cal.events) || [], now, new Set(st.prepSent || []), settings.prepLeadMinutes);
  if (!due.length) return;
  await updateState((s) => ({ ...s, prepSent: [...(s.prepSent || []), ...due.map((d) => d.key)].slice(-200) }));
  for (const d of due) {
    const item = { id: `prep-${d.key}`, source: "asistente", kind: "prep", title: `Preparación: ${d.meeting}`, body: d.text, at: now.toISOString(), important: true, reason: "preparación", seen: false };
    await updateNovedades((doc) => { doc.items.unshift(item); return doc; });
    broadcast({ type: "novedad", item });
    notifyWidget(noticeFromNovedad(item));
  }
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
  if (dup) return { duplicate: true };
  await appendAgentReply(item.convId, item);
  broadcast({ type: "chat-updated", convId: item.convId, from: "agent" });
  broadcast({ type: "agent-reply", item });
  await routeReply(item).catch((e) => { console.error("turno de sesión:", e); notifyWidget(replyNotice(item.from, item.text)); });
  return { duplicate: false, item };
}
/** Respaldo: respuestas a pedidos del asistente que cayeron en otra sesión (o en la suya, ya muerta). */
async function importRepliesFromTranscripts() {
  const tl = await scanner.scan();
  const convs = [];
  for (const c of await listConversations()) { const full = await getConversation(c.id); if (full) convs.push(full); }
  const bySession = new Map(convs.map((c) => [c.claudeSessionId, c.id]));
  const assistantNames = new Set(Object.entries(tl.sessionNames || {}).filter(([sid]) => bySession.has(sid)).map(([, n]) => n));
  if (!assistantNames.size) return 0;
  const nameToConv = new Map(Object.entries(tl.sessionNames || {}).filter(([sid]) => bySession.has(sid)).map(([sid, n]) => [n, bySession.get(sid)]));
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
    if (m === "GET" && pathname === "/api/usage") return json(res, 200, { usage: (await getState()).usage || null });
    if (m === "GET" && pathname === "/lib/notes.mjs") {
      res.writeHead(200, { "Content-Type": "text/javascript; charset=utf-8", "Cache-Control": "no-cache" });
      return res.end(await readFile(path.join(ROOT, "lib", "notes.mjs")));
    }
    if (m === "GET" && pathname === "/lib/time.mjs") {
      res.writeHead(200, { "Content-Type": "text/javascript; charset=utf-8", "Cache-Control": "no-cache" });
      // El navegador no lee el perfil: la zona va pegada al final del módulo.
      const src = await readFile(path.join(ROOT, "lib", "time.mjs"), "utf8");
      return res.end(`${src}\nsetTimeZone(${JSON.stringify(PROFILE.locale.timezone)});\n`);
    }
    if (m === "GET" && pathname === "/favicon.ico") {
      const ico = path.join(ROOT, "asistente.ico");
      if (existsSync(ico)) { res.writeHead(200, { "Content-Type": "image/x-icon" }); return res.end(await readFile(ico)); }
      res.writeHead(204); return res.end();
    }
    if (!pathname.startsWith("/api/")) { res.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" }); return res.end("No existe."); }
    if (m !== "GET" && !sameOrigin(req)) return json(res, 403, { error: "Origen no permitido." });

    if (m === "GET" && pathname === "/api/health") return json(res, 200, { ok: true, version: VERSION, pid: process.pid });
    if (m === "GET" && pathname === "/api/status") return json(res, 200, await statusPayload());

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
      const plan = (await readJson("plan.json")) || { version: 1, days: {} };
      const it = (plan.days[date] || []).find((x) => x.id === id);
      if (!it) return json(res, 404, { error: "No existe ese item del plan." });
      if (done !== undefined) it.done = Boolean(done);
      if (leadMin !== undefined) it.leadMin = leadMin === null ? null : Number(leadMin);
      const v = validatePlan(plan);
      if (!v.ok) return json(res, 400, { error: v.errors.join("; ") });
      await writeJsonAtomic("plan.json", plan);
      if (leadMin !== undefined) await syncPlanTimes();
      return json(res, 200, { ok: true, item: it });
    }

    // ----- notas de mejora (las cambia el asistente con note.*; la UI solo las lee) -----
    if (m === "GET" && pathname === "/api/notes") return json(res, 200, await readNotes());

    // ----- calendario e inbox -----
    if (m === "GET" && pathname === "/api/calendar") return json(res, 200, (await readJson("calendar.json")) || { version: 1, events: [] });
    if (m === "GET" && pathname === "/api/inbox") return json(res, 200, (await readJson("inbox.json")) || { version: 1, items: [] });
    if (m === "PATCH" && pathname.startsWith("/api/inbox/")) {
      const id = decodeURIComponent(pathname.slice("/api/inbox/".length));
      const body = await readBody(req);
      const inbox = (await readJson("inbox.json")) || { version: 1, items: [] };
      const it = inbox.items.find((x) => x.id === id);
      if (!it) return json(res, 404, { error: "No existe ese item." });
      if ("status" in body) {
        if (!INBOX_STATUSES.includes(body.status)) return json(res, 400, { error: "Estado inválido." });
        it.status = body.status;
      }
      if ("draft" in body) it.draft = String(body.draft || "");
      const v = validateInbox(inbox);
      if (!v.ok) return json(res, 400, { error: v.errors.join("; ") });
      await writeJsonAtomic("inbox.json", inbox);
      return json(res, 200, { ok: true, item: it });
    }

    // ----- syncs -----
    const sm = /^\/api\/sync\/(calendar|inbox)$/.exec(pathname);
    if (m === "POST" && sm) {
      if (isSyncRunning(sm[1])) return json(res, 409, { error: "Ya se está sincronizando." });
      const p = startSync(sm[1], "manual");
      if (url.searchParams.get("wait") === "1") return json(res, 200, await p);
      return json(res, 202, { started: true });
    }

    // ----- calendario personal (solo local, nunca va a Microsoft) -----
    if (m === "GET" && pathname === "/api/personal") return json(res, 200, await readPersonal());
    const pm = /^\/api\/personal(?:\/([a-z0-9-]+))?$/i.exec(pathname);
    if (pm && ["POST", "PUT", "DELETE"].includes(m)) {
      const body = m === "DELETE" ? {} : await readBody(req);
      const action = m === "POST" ? { type: "personal.add", title: body.title, start: body.start, end: body.end, notes: body.notes || "" }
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

    // ----- widget de escritorio -----
    if (m === "GET" && pathname === "/api/widget/state") {
      const st = await getState();
      let convId = st.activeConv && (await getConversation(st.activeConv)) ? st.activeConv : null;
      if (!convId) { const list = await listConversations(); convId = list.length ? list[0].id : (await newConversation()).id; }
      return json(res, 200, { convId, position: (await readJson("widget.json")) || null, process: widget.stats, usageSummary: usageSummary((await getState()).usage) });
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
    if (m === "POST" && pathname === "/api/widget/test") {
      const body = await readBody(req);
      notifyWidget({ kind: "test", title: body.title || APP_NAME, text: body.text || "Así te aviso desde el escritorio.", open: "#/hoy", suggestions: body.suggestions || [] });
      return json(res, 200, { ok: true, process: widget.stats });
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
      const r = await saveSettings(await readBody(req));
      if (r.ok) { broadcast({ type: "settings", settings: r.settings }); ensureWidget().catch(() => {}); ensureLive().catch(() => {}); }
      return json(res, r.ok ? 200 : 400, r.ok ? r.settings : { error: r.errors.join(" ") });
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

    // ----- cierre -----
    if (m === "POST" && pathname === "/api/closing") {
      const { answer } = await readBody(req);
      if (!["snooze", "late", "close", "reopen"].includes(answer)) return json(res, 400, { error: "Respuesta inválida." });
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
    if (m === "GET" && pathname === "/api/chat") return json(res, 200, { conversations: await listConversations(), busy: chatBusy() });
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
    if (cm && m === "POST" && cm[2]) {
      const { text, provider, from, attachments } = await readBody(req);
      await updateState((s2) => ({ ...s2, activeConv: cm[1] }));
      const att = await collectAttachments(ATTACH_DIR, cm[1], attachments);
      if (!att.ok) return json(res, 400, { error: att.error });
      if ((!text || !String(text).trim()) && !att.items.length) return json(res, 400, { error: "Mensaje vacío." });
      // Las respuestas de sesiones se resumen antes que el mensaje del usuario: se espera el turno
      // de sesión en curso y se corre ya el pendiente de esta conversación. Mientras, no arranca otro.
      const release = sessionTurns.hold();
      try {
        await sessionTurns.settle(cm[1]);
        if (chatBusy()) return json(res, 409, { error: "Ya hay una respuesta en curso." });
        // Sin adjuntos, el router decide si va al vivo o se contesta acá (lib/router.mjs).
        const route = att.items.length ? { kind: "chat" } : routeMessage(text);
        if (route.kind === "chat") await ensureLive(cm[1]).catch(() => {});
        res.writeHead(200, { "Content-Type": "text/event-stream; charset=utf-8", "Cache-Control": "no-store", Connection: "keep-alive" });
        const send = (ev) => { try { res.write(`data: ${JSON.stringify(ev)}\n\n`); } catch { /* el navegador se fue */ } };
        try {
          const msg = route.kind === "chat"
            ? await sendChat({ convId: cm[1], text: String(text || ""), attachments: att.items, provider, settings: await getSettings(), send, startSync: (k, r) => startSync(k, r).catch(() => {}) })
            : await localTurn(route, { convId: cm[1], text: String(text || "").trim(), send });
          if (from !== "widget") notifyWidget(noticeFromChat(msg));
          broadcast({ type: "chat-updated", convId: cm[1], from: from || "app" });
          if (touchesNotes(msg.actions)) broadcast({ type: "notes" });
        } catch (e) {
          send({ type: "error", error: String(e.message || e) });
        }
        return res.end();
      } finally {
        release();
      }
    }

    return json(res, 404, { error: "No existe esa ruta." });
  } catch (err) {
    if (!res.headersSent) json(res, err.status || 500, { error: String((err && err.message) || err) });
    else try { res.end(); } catch { /* nada */ }
  }
});

server.on("error", (e) => {
  if (e.code === "EADDRINUSE") {
    console.error(`El puerto ${PORT} ya está en uso: el asistente probablemente ya está corriendo en ${URL_BASE}`);
    process.exit(2);
  }
  throw e;
});

server.listen(PORT, HOST, () => {
  console.log(`\n  ${APP_NAME}  ->  ${URL_BASE}\n  (Ctrl+C para cerrar)\n`);
  if (!AUTO) console.log(`  Server de test (pid ${process.pid}, puerto ${PORT}): sin jobs automáticos ni claude`);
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
});

process.on("SIGINT", () => shutdown("sigint"));
