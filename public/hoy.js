// Lógica pura de la pantalla Hoy: la cola "Te necesitan" (cola de sesiones, mensajes para
// responder y novedades importantes), estado de las sesiones, línea del proceso vivo, montos,
// anillo de uso y línea de tiempo del día. Sin DOM ni fetch: la testea test/hoy.test.mjs.

/** US$ con coma decimal ("US$ 1,62"). Sin dato (null, NaN, negativo): null. */
export function formatUsd(usd) {
  if (typeof usd !== "number" || !Number.isFinite(usd) || usd < 0) return null;
  return `US$ ${usd.toFixed(2).replace(".", ",")}`;
}

/** Tokens legibles: 850, "12,3 k", "1,5 M". Sin dato: null. */
export function formatTokens(n) {
  if (typeof n !== "number" || !Number.isFinite(n) || n < 0) return null;
  if (n >= 1e6) return `${(n / 1e6).toFixed(1).replace(".", ",")} M`;
  if (n >= 1e3) return `${(n / 1e3).toFixed(1).replace(".", ",")} k`;
  return String(Math.round(n));
}

const SRC = { teams: "Teams", outlook: "Outlook" };
const KINDS = {
  reply: { label: "Para responder", tone: "warning", icon: "chat" },
  cold: { label: "Respuesta de una sesión", tone: "brand", icon: "agents" },
  question: { label: "Pregunta de una sesión", tone: "warning", icon: "chat" },
  decision: { label: "Decisión pendiente", tone: "warning", icon: "alert" },
  teams: { label: "Para responder en Teams", tone: "warning", icon: "chat" },
  info: { label: "Aviso de una sesión", tone: "info", icon: "info" },
  followup: { label: "Sin respuesta", tone: "warning", icon: "clock" },
  mail: { label: "Mail para responder", tone: "warning", icon: "chat" },
  planner: { label: "Tarea de Planner", tone: "info", icon: "list" },
  github: { label: "GitHub", tone: "info", icon: "external" },
  stuck: { label: "Sesión trabada", tone: "warning", icon: "clock" },
};
/** Rótulo, tono (warning, info, brand) e ícono de una tarjeta. source: el de la novedad. */
export function queueKindMeta(kind, source) {
  if (kind === "nov") {
    const label = source === "calendario" ? "Cambio en el calendario" : SRC[source] ? `Novedad de ${SRC[source]}` : "Novedad";
    return { label, tone: "info", icon: source === "calendario" ? "calendar" : "info" };
  }
  return { ...(KINDS[kind] || KINDS.info) };
}

const GENERIC_RE = /^(.{0,60}\s)?(sent (a|an) (message|image|file|attachment|photo|gif|sticker|video|voice message)|envi[oó] (un|una) (mensaje|imagen|archivo|adjunto|foto|gif|sticker|video|audio)|te envi[oó] (un|una) [\p{L} ]+|\(image\)|\(imagen\)|imagen|image|archivo adjunto|attachment)\.?$/iu;
/** ¿El aviso de Windows vino recortado, vacío o genérico? Mismo criterio que el server. */
export function isCutText(text) {
  const s = String(text || "").trim();
  if (!s) return true;
  if (/(\.\.\.|…)$/.test(s)) return true;
  return GENERIC_RE.test(s);
}

const TITLE_CLIP = 90;
const oneLine = (s) => String(s || "").replace(/\s+/g, " ").trim();
const clip = (s, n) => (s.length > n ? s.slice(0, n - 1).trimEnd() + "…" : s);
const REASON_VERB = { "mención": "te mencionó" };

function queueCard(it) {
  const meta = queueKindMeta(it.kind);
  const base = { id: `q-${it.id}`, src: "queue", ref: it.id, kind: it.kind, ...meta, at: it.createdAt, options: it.options || [], item: it };
  if (it.kind === "cold") {
    const where = [it.from, it.project, "sesión de Claude Code"].filter(Boolean).join(" · ");
    return { ...base, title: it.title || `Respuesta de ${it.from}`, where, quote: it.detail || null, note: it.text, estimateUsd: it.estimateUsd };
  }
  const text = String(it.text || "");
  const title = it.title || clip(oneLine(text), TITLE_CLIP);
  const quote = it.detail || (it.title || oneLine(text).length > TITLE_CLIP ? text : null);
  return { ...base, title, where: [it.from, it.project].filter(Boolean).join(" · "), quote };
}

function inboxCard(it) {
  // Los mails de Outlook (2.2) llevan su rótulo; el resto del flujo es el mismo que Teams.
  const kind = it.source === "outlook" ? "mail" : "reply";
  return { id: `in-${it.id}`, src: "inbox", ref: it.id, kind, ...queueKindMeta(kind), at: it.date || null, title: `${it.from} te escribió`, where: it.where || "", quote: it.text || "", draft: it.draft || null, link: it.link || null, item: it };
}

function novCard(n) {
  const fullOk = Boolean(n.full && n.full.status === "ok");
  const text = fullOk ? n.full.text : n.text || n.body || "";
  const isCal = n.source === "calendario";
  const who = n.sender || n.title || "";
  const title = isCal || !n.sender ? n.title || who : `${who} ${REASON_VERB[n.reason] || "te escribió"}`;
  const canFull = n.source === "teams" || n.source === "outlook";
  return {
    id: `nov-${n.id}`, src: "nov", ref: n.id, kind: "nov", ...queueKindMeta("nov", n.source), at: n.at || null,
    title, where: isCal ? "Calendario" : n.chat || SRC[n.source] || "", quote: isCal ? null : text || null,
    cut: canFull && !fullOk && isCutText(text), canFull, fullState: n.full ? n.full.status : null, item: n,
  };
}

/**
 * Tarjetas de "Te necesitan": ítems abiertos de la cola de sesiones, mensajes pendientes de
 * responder y novedades importantes sin ver. La más vieja primero (la que más espera).
 */
export function buildQueue({ queue = [], inbox = [], novedades = [] } = {}) {
  const cards = [
    ...queue.map(queueCard),
    ...inbox.filter((i) => i.status === "pendiente").map(inboxCard),
    ...novedades.filter((n) => !n.seen && n.important !== false).map(novCard),
  ];
  const t = (c) => { const v = Date.parse(c.at); return Number.isNaN(v) ? Infinity : v; };
  return cards.sort((a, b) => t(a) - t(b));
}

const safeUrl = (u) => {
  try { return ["https:", "msteams:"].includes(new URL(String(u)).protocol); } catch { return false; }
};

// ----- 2.1: responder en Teams con el borrador ya escrito -----
// Sin & ni ? en el mail: no puede colar otro parámetro en el link.
const MAIL_RE = /^[^\s@<>"?&]+@[^\s@<>"?&]+\.[^\s@<>"?&]+$/;
export const isMail = (s) => typeof s === "string" && MAIL_RE.test(s.trim());

/** Link de Teams que abre el chat 1:1 con el mensaje cargado (no lo manda). Sin mail válido: null. */
export function teamsChatLink(email, text = "") {
  if (!isMail(email)) return null;
  return `https://teams.microsoft.com/l/chat/0/0?users=${encodeURIComponent(email.trim())}&message=${encodeURIComponent(String(text ?? ""))}`;
}

const httpsOnly = (u) => {
  try { return new URL(String(u)).protocol === "https:" ? String(u) : null; } catch { return null; }
};

/** Asunto de la respuesta: "RE: " adelante, salvo que ya lo tenga. */
export function replySubject(subject) {
  const s = oneLine(subject);
  if (!s) return "RE:";
  return /^re:/i.test(s) ? s : `RE: ${s}`;
}

/**
 * Link de Outlook web que abre un mail nuevo con para, asunto RE: y el borrador (no lo manda).
 * Sin mail válido: null.
 */
export function outlookComposeLink(email, subject, body = "") {
  if (!isMail(email)) return null;
  const q = (v) => encodeURIComponent(String(v ?? ""));
  return `https://outlook.office.com/mail/deeplink/compose?to=${q(email.trim())}&subject=${q(replySubject(subject))}&body=${q(body)}`;
}

// ----- 4.3: reservar foco -----
/** Asunto de los bloques de foco. Un evento de Outlook con este asunto también lleva el chip Foco. */
export const FOCUS_SUBJECT = "Foco";

/** ¿Es un bloque de foco? El personal con focus: true o el de Outlook que se reservó con el link (asunto Foco). */
export function isFocusEvent(e) {
  if (!e) return false;
  return e.focus === true || oneLine(e.subject).toLowerCase() === FOCUS_SUBJECT.toLowerCase();
}

const utcSeconds = (v) => {
  const t = Date.parse(String(v ?? ""));
  return Number.isFinite(t) ? new Date(t).toISOString().replace(/\.\d{3}Z$/, "Z") : null;
};

/** Para usar un link dentro de [texto](url): encodea lo que encodeURIComponent deja y corta el markdown. */
export function mdUrl(url) {
  if (url == null) return null;
  return String(url).replace(/[()*' ]/g, (c) => "%" + c.charCodeAt(0).toString(16).toUpperCase().padStart(2, "0"));
}

/**
 * Link de Outlook web que abre un evento nuevo con asunto, inicio, fin (UTC) y cuerpo cargados
 * (no lo guarda: lo guarda el usuario). Con fechas inválidas o fin antes del inicio: null.
 */
export function outlookEventLink({ subject = FOCUS_SUBJECT, start, end, body = "" } = {}) {
  const s = utcSeconds(start), e = utcSeconds(end);
  if (!s || !e || Date.parse(e) <= Date.parse(s)) return null;
  const q = (v) => encodeURIComponent(String(v ?? ""));
  return mdUrl(`https://outlook.office.com/calendar/0/deeplink/compose?subject=${q(subject)}&startdt=${q(s)}&enddt=${q(e)}&body=${q(body)}`);
}

/**
 * Cómo se responde un mensaje del inbox. mode "chat": 1:1 con mail, abre el chat con el borrador.
 * mode "copy": grupo, canal, sin mail o sin saber el tipo (el link no acepta mensaje): copia el
 * borrador y abre el mensaje original si hay link. mode "mail" (Outlook con mail): abre un mail nuevo
 * con el borrador y además lo copia. mode "none": sin borrador.
 * Devuelve { mode, label, url, copy, link } (link: el mensaje original, solo https).
 */
export function inboxReply(it) {
  const link = httpsOnly(it && it.link);
  const draft = String((it && it.draft) || "");
  if (!draft.trim()) return { mode: "none", label: null, url: null, copy: null, link };
  if (it.source === "outlook") {
    const url = outlookComposeLink(it.email, it.subject || it.where, draft);
    if (url) return { mode: "mail", label: "Abrir en Outlook con el borrador", url, copy: draft, link };
    return { mode: "copy", label: link ? "Copiar y abrir en Outlook" : "Copiar borrador", url: link, copy: draft, link };
  }
  const chat = it.chatType === "oneOnOne" ? teamsChatLink(it.email, draft) : null;
  if (chat) return { mode: "chat", label: "Abrir en Teams con el borrador", url: chat, copy: draft, link };
  return { mode: "copy", label: link ? "Copiar y abrir en Teams" : "Copiar borrador", url: link, copy: draft, link };
}
/** Pasos de UI para el efecto de una opción resuelta (copy, open, toast). Nada vuelve a la sesión. */
export function effectSteps(effect) {
  if (!effect || !effect.action) return [];
  const a = effect.action;
  if (effect.kind === "local") return [{ do: "toast", text: effect.summary || "Listo", tone: "success" }];
  if (a.type === "copy") return [{ do: "copy", text: a.text }, { do: "toast", text: "Copiado", tone: "success" }];
  if (a.type === "open") return safeUrl(a.url) ? [{ do: "open", url: a.url }] : [];
  if (a.type === "teams-reply") {
    // Con el mail de la persona abre el chat 1:1 con el borrador cargado; el copiado queda de respaldo.
    const chat = teamsChatLink(a.email, a.text);
    if (chat) return [{ do: "copy", text: a.text }, { do: "open", url: chat }, { do: "toast", text: "Abrí Teams con el borrador (también lo copié): revisalo y mandalo vos", tone: "info" }];
    const steps = [{ do: "copy", text: a.text }];
    if (safeUrl(a.url)) steps.push({ do: "open", url: a.url });
    steps.push({ do: "toast", text: "Respuesta copiada: pegala en Teams", tone: "info" });
    return steps;
  }
  return [];
}

/**
 * "Leerla con mi próximo mensaje" (fría) o "Visto" (el resto). La fría queda abierta hasta tu
 * próximo mensaje en esa conversación (el server la cierra entonces): no se resuelve, la tarjeta
 * solo se colapsa. Visto la resuelve. resolve: llamar a /resolve; collapse: colapsar sin sacarla.
 */
export function laterOutcome(item) {
  if (item && item.kind === "cold") return { resolve: false, collapse: true, tone: "info", text: "La leo con tu próximo mensaje" };
  // Una tarea de Planner con "Después" sigue abierta: solo se colapsa la tarjeta.
  if (item && item.kind === "planner") return { resolve: false, collapse: true, tone: "info", text: "Queda para después" };
  return { resolve: true, collapse: false, tone: "info", text: "Listo" };
}

/** Resultado de "Procesar ahora" (POST /api/queue/:id/process). done: la tarjeta sale de la lista. */
/**
 * Un ítem que ya estaba cerrado (409 con closed, al resolver, descartar, procesar o posponer):
 * cuenta como hecho, se saca la tarjeta y se avisa en tono info. null si no es ese caso.
 */
export function closedOutcome(status, body = {}) {
  if (status === 409 && body && body.closed) return { done: true, tone: "info", text: body.error || "Esto ya estaba resuelto." };
  return null;
}

export function processOutcome(status, body = {}) {
  const closed = closedOutcome(status, body);
  if (closed) return closed;
  if (status === 200 && body.empty) return { done: true, tone: "info", text: "Ya no había respuestas pendientes" };
  if (status === 200) return { done: true, tone: "success", text: "Procesando la respuesta: aparece en el chat" };
  if (status === 409) return { done: false, tone: "info", text: body.error || "Ya la estoy procesando." };
  if (status === 404) return { done: true, tone: "info", text: "Ya no estaba en la lista" };
  return { done: false, tone: "danger", text: body.error || `Error ${status}` };
}

const STATES = {
  cerrada: { label: "Cerrada", tone: "muted" },
  "te necesita": { label: "Te necesita", tone: "warning" },
  "respondió": { label: "Respondió", tone: "info" },
  trabajando: { label: "Trabajando", tone: "success" },
  "en espera": { label: "En espera", tone: "muted" },
  inactiva: { label: "Inactiva", tone: "muted" },
};
export function sessionStateMeta(state) {
  return { ...(STATES[state] || STATES["en espera"]) };
}

const PR_CHECKS = {
  green: { text: "checks en verde", tone: "success" },
  red: { text: "checks en rojo", tone: "danger" },
  pending: { text: "checks corriendo", tone: "info" },
};
const CI_RED = new Set(["failure", "timed_out", "startup_failure"]);
/**
 * Barra de git de una sesión (3.1 y 3.2): rama, commits de hoy, sin commitear, su PR con los checks
 * y el último CI de la rama. s: { git (lib/gitwatch), gh: { pr, ci } }. Partes: { text, tone, mono? }.
 */
export function gitBar(s) {
  const git = s && s.git;
  if (!git) return [];
  if (!git.repo) return [{ text: git.error ? "No pude leer git en esta carpeta" : "La carpeta no es un repo de git", tone: "muted" }];
  const n = Number(git.commitsToday) || 0, u = Number(git.uncommitted) || 0;
  const out = [
    git.branch ? { text: git.branch, tone: "muted", mono: true } : { text: "HEAD suelto", tone: "muted" },
    { text: n ? `${n} ${n === 1 ? "commit" : "commits"} hoy` : "Sin commits hoy", tone: "muted" },
    u ? { text: `${u} sin commitear`, tone: "warning" } : { text: "Sin cambios sin commitear", tone: "muted" },
  ];
  const gh = s.gh || {};
  if (gh.pr && gh.pr.number) {
    const c = PR_CHECKS[gh.pr.checks];
    out.push(c ? { text: `PR ${gh.pr.number}: ${c.text}`, tone: c.tone } : { text: `PR ${gh.pr.number}`, tone: "muted" });
  }
  if (gh.ci) {
    if (gh.ci.status !== "completed") out.push({ text: "CI corriendo", tone: "info" });
    else if (gh.ci.conclusion === "success") out.push({ text: "CI en verde", tone: "success" });
    else if (CI_RED.has(gh.ci.conclusion)) out.push({ text: "CI en rojo", tone: "danger" });
    else out.push({ text: "CI sin resultado", tone: "muted" });
  }
  return out;
}

const GH_TEXT = {
  "sin-auth": "Conectá gh con gh auth login",
  "sin-gh": "No encontré gh (GitHub CLI): instalalo y conectalo con gh auth login",
  error: "No pude consultar GitHub con gh; reintento en 5 minutos",
};
/** Aviso de gh para Sesiones ("" si anda o todavía no corrió). Nunca pide credenciales. */
export function ghStatusText(gh) {
  return (gh && GH_TEXT[gh.status]) || "";
}

/**
 * Línea del proceso vivo sobre el chat. warmMin: null si el proceso vivo está en esta
 * conversación, si no los minutos de caliente que le quedan (0: fría).
 */
export function liveLine({ streaming = false, hasConv = false, warmMin } = {}) {
  if (streaming) return { tone: "brand", text: "Proceso vivo respondiendo" };
  if (!hasConv) return { tone: "muted", text: "Conversación nueva" };
  if (warmMin === null) return { tone: "success", text: "Proceso vivo esperando: seguir esta conversación sale barato" };
  if (typeof warmMin === "number" && warmMin > 0) return { tone: "success", text: `Conversación caliente por ${warmMin} min más` };
  return { tone: "muted", text: "Conversación fría: el próximo mensaje arranca una sesión nueva con un resumen" };
}

/**
 * Botón "Retomar completo" sobre el chat: solo cuando el próximo turno iría con la reanudación
 * liviana (resumeMode de GET /api/chat) y no hay un turno en curso. armed: ya lo tocaste.
 */
export function fullResumeOffer({ meta = null, streaming = false, armed = false } = {}) {
  const show = Boolean(meta && meta.resumeMode === "liviana" && !streaming);
  return { show, pressed: show && Boolean(armed), label: "Retomar completo" };
}

/** Cuerpo del POST /api/chat/:id/send. full solo viaja cuando pediste retomar completo. */
export function chatSendBody({ text, attachments = [], full = false } = {}) {
  const body = { text };
  if (attachments && attachments.length) body.attachments = attachments;
  if (full === true) body.full = true;
  return body;
}

/** stroke-dasharray del anillo de uso (r=9, circunferencia 56.55 ~ 57). */
export function ringDash(pct) {
  const p = typeof pct === "number" && Number.isFinite(pct) ? Math.min(100, Math.max(0, pct)) : 0;
  return `${(p * 0.5655).toFixed(1)} 57`;
}

/** Lecturas completas que quedan hoy (tope diario de Ajustes menos las usadas hoy). */
export function fullReadsLeft({ max, fullReads, today }) {
  const used = fullReads && fullReads.date === today ? Number(fullReads.count) || 0 : 0;
  return Math.max(0, (Number(max) || 0) - used);
}

/** Qué tarjeta abrir después de sacar removedId de ids: la siguiente, o la anterior. */
export function nextOpenId(ids, removedId) {
  const i = ids.indexOf(removedId);
  if (i < 0) return ids[0] ?? null;
  return ids[i + 1] ?? ids[i - 1] ?? null;
}

/** Disposición de Hoy: "wide" suma la columna del día; "narrow" la lleva a un panel. */
export function layoutFor(width) {
  return width >= 1200 ? "wide" : "narrow";
}

/**
 * Filas de la línea de tiempo del día. events: [{ id, time "HH:MM" local, startMs, endMs, title,
 * meta?, kind "outlook" | "personal", allDay? }]. Suma la fila del cierre a closeTime.
 * past: ya terminó; current: en curso; next: la primera que todavía no empezó.
 */
export function timelineRows(events, { nowMs, nowHHMM, closeTime }) {
  const rows = [...(events || [])]
    .sort((a, b) => (a.allDay ? -1 : 0) - (b.allDay ? -1 : 0) || String(a.time).localeCompare(String(b.time)) || a.startMs - b.startMs)
    .map((e) => ({ ...e, past: e.endMs <= nowMs, current: e.startMs <= nowMs && nowMs < e.endMs, next: false }));
  const nx = rows.find((r) => !r.allDay && r.startMs > nowMs);
  if (nx) nx.next = true;
  if (closeTime) {
    const close = { id: "closing", kind: "closing", time: closeTime, title: "Cierre del día", past: nowHHMM >= closeTime, current: false, next: false };
    const at = rows.findIndex((r) => !r.allDay && String(r.time) > closeTime);
    rows.splice(at < 0 ? rows.length : at, 0, close);
  }
  return rows;
}

/** Costo (US$) de los mensajes del día dayKey. keyOf(ts): fecha local AAAA-MM-DD. Sin ninguno: null. */
export function costOn(messages, dayKey, keyOf) {
  let total = 0, any = false;
  for (const m of messages || []) {
    if (!m || typeof m.cost !== "number" || !Number.isFinite(m.cost) || !m.ts) continue;
    if (keyOf(m.ts) !== dayKey) continue;
    total += m.cost; any = true;
  }
  return any ? Math.round(total * 10000) / 10000 : null;
}

/** Despertares automáticos de hoy contra el tope de Ajustes. */
export function wakesView(w) {
  if (!w || typeof w.today !== "number") return { pct: 0, text: "sin dato", off: false };
  const max = Number(w.max) || 0;
  if (max <= 0) return { pct: 0, text: "apagados", off: true };
  return { pct: Math.min(100, Math.round((w.today / max) * 100)), text: `${w.today} de ${max}`, off: false };
}

/** Una sola acción primaria a la vista: con borrador en el chat es Enviar; si no, la de la tarjeta abierta. */
export function emphasis(hasDraft) {
  return hasDraft ? { card: "glass", send: "primary" } : { card: "primary", send: "glass" };
}

// ---------- Sesiones: hilos entre el asistente y las sesiones de Claude Code ----------
const INBOX = "asistente (inbox)";
const tsOf = (m) => { const v = Date.parse(m && m.ts); return Number.isNaN(v) ? 0 : v; };

/** Tono, etiqueta y espera de un hilo según el registro de sesiones y quién escribió último. */
function threadState(reg, lastFromMe, waiting) {
  if (waiting) return { tone: "success", stateLabel: "Trabajando en tu pedido" };
  if (reg && (reg.state === "te necesita" || reg.state === "respondió")) {
    const m = sessionStateMeta(reg.state);
    return { tone: m.tone, stateLabel: m.label };
  }
  return lastFromMe ? { tone: "muted", stateLabel: "Le escribió el asistente" } : { tone: "info", stateLabel: "Escribió la sesión" };
}

/** Clave de una sesión, la misma que lib/sessions.mjs (keyOf): espacios colapsados, sin bordes y en minúsculas. */
export const sessionKey = (name) => String(name || "").replace(/\s+/g, " ").trim().toLowerCase();

/**
 * Hilos de /api/agents: uno por conversación, el más reciente primero. me: el nombre del proceso
 * vivo del asistente (sus mensajes y los del buzón son "del asistente"). La etiqueta del server
 * ordena el par alfabéticamente, así que el nombre de la sesión sale de sacar al asistente del par.
 * rootProject: el proyecto donde corre el asistente, que no cuenta si hay otro.
 * sessions: el registro de /api/sessions (estado de cada sesión por nombre).
 */
export function sessionThreads(messages, { me, rootProject, sessions = [] } = {}) {
  const mine = (n) => n === me || n === INBOX;
  const byKey = new Map();
  for (const m of messages || []) {
    if (!m || !m.conversation) continue;
    if (!byKey.has(m.conversation)) byKey.set(m.conversation, []);
    byKey.get(m.conversation).push(m);
  }
  const reg = new Map((sessions || []).map((s) => [sessionKey(s.name), s]));
  const out = [];
  for (const [key, list] of byKey) {
    const msgs = list.slice().sort((a, b) => tsOf(a) - tsOf(b));
    const parts = key.split("|");
    const name = parts.find((p) => !mine(p)) || parts[0];
    const all = [...new Set(msgs.flatMap((m) => [m.fromProject, m.toProject]).filter(Boolean))];
    const non = all.filter((p) => p !== rootProject).sort();
    const projects = non.length ? non : all.sort();
    const last = msgs[msgs.length - 1];
    const lastFromMe = mine(last.from);
    const r = reg.get(sessionKey(name)) || null;
    const waiting = Boolean(r && r.state === "trabajando");
    out.push({
      key, name, label: msgs[0].conversationLabel || key, msgs, last, count: msgs.length, projects, project: projects[0] || "Otros",
      lastFromMe, waiting, session: r, preview: `${last.summary ? `${last.summary}: ` : ""}${last.body || ""}`, ...threadState(r, lastFromMe, waiting),
    });
  }
  return out.sort((a, b) => tsOf(b.last) - tsOf(a.last));
}

/** Filtro de la lista: proyecto ("all" o uno) y texto en el nombre, el resumen o el cuerpo. */
export function filterThreads(threads, { project = "all", q = "" } = {}) {
  const s = String(q || "").trim().toLowerCase();
  return (threads || []).filter((t) => (project === "all" || t.projects.includes(project))
    && (!s || t.name.toLowerCase().includes(s) || t.msgs.some((m) => `${m.summary || ""} ${m.body || ""}`.toLowerCase().includes(s))));
}

/** Grupos por proyecto principal, en el orden del hilo más reciente de cada uno. */
export function groupThreads(threads) {
  const groups = new Map();
  for (const t of threads || []) {
    if (!groups.has(t.project)) groups.set(t.project, []);
    groups.get(t.project).push(t);
  }
  return [...groups].map(([name, list]) => ({ name, threads: list }));
}

/** Iniciales del avatar: hasta dos palabras. El asistente (vivo o buzón) lleva su marca. */
export function initials(name, { me, mark } = {}) {
  if (name === me || name === INBOX) return mark || "A";
  const w = String(name || "").split(/[-_\s]+/).filter(Boolean);
  return w.length ? w.slice(0, 2).map((x) => x[0]).join("").toUpperCase() : "?";
}

/**
 * Pedido mandado desde "Pedir" ({ at, text }): se ve como mensaje sin confirmar hasta que aparece
 * el mensaje real del asistente a la sesión, y el hilo espera hasta que la sesión contesta.
 * answered: la sesión ya contestó, el pedido se puede olvidar. Sin pedido devuelve el mismo hilo.
 */
export function applyPending(thread, pending, me) {
  if (!thread || !pending) return thread;
  const at = Date.parse(pending.at) || 0;
  const after = thread.msgs.filter((m) => tsOf(m) >= at);
  const sent = after.some((m) => m.from === me && m.to === thread.name);
  const answered = after.some((m) => m.from === thread.name);
  const msgs = sent || answered ? thread.msgs : [...thread.msgs, { from: me, to: thread.name, body: pending.text, summary: "", pending: true, ts: pending.at }];
  const waiting = thread.waiting || !answered;
  return { ...thread, msgs, waiting, answered, ...threadState(thread.session, thread.lastFromMe, waiting) };
}

// ---------- Calendario: preparación por reunión ----------
/** Anticipación legible, igual que lib/prep.mjs: "45 min", "2 h", "1 h 30 min". */
export function fmtLead(m) {
  if (m < 60) return `${m} min`;
  const h = Math.floor(m / 60), r = m % 60;
  return r ? `${h} h ${r} min` : `${h} h`;
}

/** Preparación de una reunión (event.prep de /api/calendar). timeOf(iso): "HH:MM" local. text: el del item del plan. */
export function prepView(prep, { timeOf, text = "" } = {}) {
  if (!prep) return null;
  if (!prep.enabled) return { on: false, line: "", text: "", leadMin: prep.leadMin, done: false };
  const when = prep.at && timeOf ? `${timeOf(prep.at)} · ` : "";
  return { on: true, line: `Preparación ${when}${fmtLead(prep.leadMin)} antes`, text: text || "", leadMin: prep.leadMin, done: Boolean(prep.done) };
}

/** ¿Se le puede prender la preparación? Reuniones de Outlook, ni de día completo ni canceladas. */
export function canPrep(ev) {
  return Boolean(ev && ev.prep && ev.kind !== "personal" && !ev.isAllDay && !ev.isCancelled);
}

/** Anticipación escrita a mano: vacío = la de Ajustes (null); si no, minutos enteros de 0 a 1440. */
export function parseLead(v) {
  const s = String(v ?? "").trim();
  if (!s) return { ok: true, value: null };
  if (!/^\d+$/.test(s) || Number(s) > 1440) return { ok: false, error: "Poné minutos enteros, de 0 a 1440." };
  return { ok: true, value: Number(s) };
}

/** Aviso después de POST /api/calendar/:id/prep. req: lo pedido; res: la respuesta. */
export function prepToast(req, res) {
  if (res && res.reason) return { tone: "info", text: res.reason };
  const p = (res && res.prep) || {};
  if (!req.enabled) return { tone: "success", text: "Preparación apagada" };
  if (typeof req.leadMin === "number") return { tone: "success", text: `Anticipación guardada: ${fmtLead(p.leadMin)} antes` };
  return { tone: "success", text: `Preparación prendida: ${fmtLead(p.leadMin)} antes` };
}

/**
 * Posición del popover de un evento, relativa al contenedor box: a la derecha del evento si
 * entra, si no a la izquierda, si no pegado al borde; y sin salirse por abajo.
 */
export function popPlace(ev, box, { w, h, gap = 8, margin = 12 }) {
  const maxL = box.width - margin - w;
  let left = ev.right - box.left + gap;
  if (left > maxL) left = ev.left - box.left - gap - w;
  if (left < margin) left = Math.max(margin, Math.min(maxL, margin));
  let top = ev.top - box.top;
  const maxT = box.height - margin - h;
  if (top > maxT) top = maxT;
  return { left, top: Math.max(margin, top) };
}

// ---------- cierre del día ----------
const PLAN_FROM = "Plan de hoy";
/**
 * Pendientes del cierre a partir de GET /api/closing/summary: cola abierta, Teams y mails sin responder
 * y plan de hoy sin hacer. Cada uno { id, src, text, from }: from es el origen que se lee abajo.
 */
export function closingPending(summary) {
  const p = (summary && summary.pending) || {};
  const queue = (p.queue || []).map((it) => ({ id: it.id, src: "queue", text: it.title || it.text, from: `${queueKindMeta(it.kind).label} · ${it.from}` }));
  const inbox = (p.inbox || []).map((it) => ({ id: it.id, src: "inbox", text: it.text, from: `Para responder · ${it.source === "outlook" ? "Outlook" : "Teams"}, ${it.from}` }));
  const plan = (p.plan || []).map((it) => ({ id: it.id, src: "plan", text: it.text, from: it.time ? `${PLAN_FROM} · ${it.time}` : PLAN_FROM }));
  return [...queue, ...inbox, ...plan];
}

const DECISIONS = ["move", "discard"];
/** decisions de POST /api/closing: una por pendiente, "move" salvo que choices diga otra cosa válida. */
export function closingDecisions(pending, choices = {}) {
  const c = choices || {};
  return Object.fromEntries((pending || []).map((p) => [p.id, DECISIONS.includes(c[p.id]) ? c[p.id] : "move"]));
}

/** Alterna un pendiente entre pasa a mañana y se descarta (sin decisión cuenta como pasa a mañana). */
export function toggleDecision(choices, id) {
  return { ...(choices || {}), [id]: (choices || {})[id] === "discard" ? "move" : "discard" };
}

/** ¿Se puede cerrar? El server exige una decisión válida para cada pendiente de la cola. */
export function canClose(pending, decisions) {
  const d = decisions || {};
  return (pending || []).every((p) => DECISIONS.includes(d[p.id]));
}

/** Etiqueta del pendiente según su decisión. */
export function pendingTag(decision) {
  return decision === "discard" ? { label: "Se descarta", move: false } : { label: "Pasa a mañana", move: true };
}

/** Texto del botón primario: cuántos pasan a mañana, o Cerrar todo si no pasa ninguno. */
export function closeLabel(decisions) {
  const n = Object.values(decisions || {}).filter((d) => d === "move").length;
  return n ? `Pasar ${n} a mañana y cerrar` : "Cerrar todo";
}

// ----- Costo de la fría en % del límite de 5 h -----
const FIVE_H_MS = 5 * 3600000;

/** Cuándo arrancó la ventana de 5 h (ms): su resetsAt menos 5 h. null si no hay dato o ya venció. */
export function fiveHourSince(usage, now = new Date()) {
  const w = usage && usage.windows && usage.windows.five_hour;
  const reset = w && w.resetsAt ? Date.parse(w.resetsAt) : NaN;
  return Number.isFinite(reset) && now.getTime() < reset ? reset - FIVE_H_MS : null;
}

/** US$ gastados (suma de cost de los mensajes) desde sinceMs, de todas las conversaciones. null si no hubo ninguno. */
export function costSince(conversations, sinceMs) {
  let total = 0, any = false;
  for (const c of conversations || []) {
    for (const m of (c && c.messages) || []) {
      const t = m && m.ts ? Date.parse(m.ts) : NaN;
      if (typeof (m && m.cost) !== "number" || !Number.isFinite(m.cost) || !Number.isFinite(t) || t < sinceMs) continue;
      total += m.cost; any = true;
    }
  }
  return any ? Math.round(total * 10000) / 10000 : null;
}

/** % del límite de 5 h por cada US$: lo usado de la ventana sobre lo gastado en ella. null si falta alguno de los dos. */
export function fiveHourRatio({ pct, usd } = {}) {
  const p = Number(pct), u = Number(usd);
  return pct != null && usd != null && Number.isFinite(p) && Number.isFinite(u) && p > 0 && u > 0 ? p / u : null;
}

/**
 * Costo como % del límite de 5 h: "~2 %" (un valor, mínimo ~1 %) o "18 a 44 %" (rango). usdMin
 * puede faltar (solo el máximo). Sin ratio o sin monto: null (quien llama deja el US$).
 */
export function costPctLabel(usdMin, usdMax, ratio) {
  const hi = Number(usdMax), lo = usdMin == null ? hi : Number(usdMin);
  if (usdMax == null || !Number.isFinite(hi) || !Number.isFinite(lo) || !(ratio > 0)) return null;
  const a = Math.max(1, Math.round(lo * ratio)), b = Math.max(1, Math.round(hi * ratio));
  return a === b ? `~${a} %` : `${a} a ${b} %`;
}

/**
 * Ayuda debajo del cuadro del chat. tab: hay sugerencia de Tab activa. cold: el próximo mensaje
 * retoma en frío. full: Retomar completo apretado. est: { lightUsd, fullMinUsd, fullMaxUsd } en US$.
 * ratio: % del límite de 5 h por US$ (fiveHourRatio); sin él, el costo va en US$.
 */
export function composerHint({ draft = "", cold = false, full = false, tab = false, est = null, ratio = null } = {}) {
  if (tab) return "Tab completa la respuesta sugerida; Escape la descarta.";
  if (/^\s*(nota|plan):/i.test(draft)) return "Lo guardo sin usar Claude: no toca tus límites.";
  if (cold && draft.trim() && est) {
    if (full) {
      const pct = costPctLabel(est.fullMinUsd, est.fullMaxUsd, ratio);
      const amount = pct ? `${pct.replace(/^(\d+) a (\d+) %$/, "entre $1 y $2 %")} de las 5 horas` : `entre ${formatUsd(est.fullMinUsd)} y ${formatUsd(est.fullMaxUsd)}`;
      return `Retoma la conversación completa: ${amount}.`;
    }
    const pct = costPctLabel(est.lightUsd, est.lightUsd, ratio);
    return `Retoma con el resumen: ${pct ? `${pct} de las 5 horas` : `~${formatUsd(est.lightUsd)}`}.`;
  }
  return "Enter manda. Empezá con nota: o plan: para guardar sin gastar.";
}

/** Línea de costo del cierre: US$ como dato principal, despertares, uso de 5 h y tokens como detalle. */
export function closingCost({ usd, wakes, fivePct, inputTokens, outputTokens } = {}) {
  const n = Number(wakes) || 0;
  const tin = formatTokens(inputTokens), tout = formatTokens(outputTokens);
  return {
    usd: formatUsd(usd) || formatUsd(0),
    wakes: n ? `en ${n} ${n === 1 ? "despertar" : "despertares"}` : "sin despertares automáticos",
    usage: typeof fivePct === "number" && Number.isFinite(fivePct) ? `Uso de 5 h al ${fivePct} %.` : "",
    tokens: tin && tout ? `${tin} tokens de entrada y ${tout} de salida` : null,
  };
}

/** Primera letra en minúscula, salvo un nombre propio o una sigla al principio. */
function lowerLead(s) {
  const [w1, w2] = s.split(/\s+/);
  if (w1.length > 1 && w1 === w1.toUpperCase()) return s;
  if (w2 && /^\p{Lu}/u.test(w2)) return s;
  return s.charAt(0).toLowerCase() + s.slice(1);
}
/** Mejoras para proponer: cuántas ideas abiertas quedan guardadas y cuáles. Sin notas, null. */
export function notesLine(notes) {
  const list = (notes || []).map((n) => lowerLead(String(n.text || "").trim().replace(/[.\s]+$/, ""))).filter(Boolean);
  if (!list.length) return null;
  const n = list.length;
  const joined = n === 1 ? list[0] : `${list.slice(0, -1).join(", ")} y ${list.at(-1)}`;
  return { lead: n === 1 ? "1 idea abierta queda guardada, sin fecha:" : `${n} ideas abiertas quedan guardadas, sin fecha:`, list: `${joined}.` };
}

/** Estado después de Hoy trabajo tarde o Seguir 30 min. time: la hora local del próximo aviso. */
export function closingBack(answer, time = null) {
  if (answer === "late") return { title: "Listo, hoy no te pregunto más", text: "Lo automático sigue andando. Cuando quieras cerrar, está en el anillo de uso de arriba." };
  if (answer === "snooze") return { title: time ? `Te pregunto de nuevo a las ${time}` : "Te pregunto de nuevo en 30 min", text: "Mientras tanto, todo sigue igual." };
  return null;
}

// ---------- repaso del viernes ----------
const WEEKLY_DAYS = ["dom", "lun", "mar", "mié", "jue", "vie", "sáb"];
const weeklyPlural = (n, one, many) => `${n} ${n === 1 ? one : many}`;

/** "2 h", "1 h 35 min", "40 min". */
export function hoursText(minutes) {
  const h = Math.floor(minutes / 60), m = minutes % 60;
  if (!h) return `${m} min`;
  return m ? `${h} h ${m} min` : `${h} h`;
}

/** Las líneas del resumen de la semana: para el widget, la tarjeta y el .md. */
export function weeklyLines(review) {
  if (!review) return [];
  const out = [];
  const m = review.meetings || { count: 0, minutes: 0 };
  out.push(m.count ? `Reuniones: ${m.count}, ${hoursText(m.minutes)}.` : "Reuniones: ninguna.");
  const pr = review.prs || {};
  out.push(pr.status === "ok" ? `PRs mergeados: ${(pr.prs || []).length}.` : `PRs mergeados: no pude leer gh (${pr.status || "error"}).`);
  const p = review.plan || {};
  out.push(`Plan: ${weeklyPlural((p.done || []).length, "hecho", "hechos")}, ${weeklyPlural((p.pending || []).length, "pendiente", "pendientes")}.`);
  const ss = review.sessions || [];
  out.push(ss.length ? `Sesiones: ${ss.map((s) => `${s.name} (${s.count})`).join(", ")}.` : "Sesiones: ninguna te escribió esta semana.");
  const u = review.usage || {};
  out.push(Number.isFinite(u.weeklyPct) ? `Uso semanal: ${u.weeklyPct} % (total de la cuenta).` : "Uso semanal: sin dato.");
  const days = (u.byDay || []).filter((d) => d && /^\d{4}-\d{2}-\d{2}$/.test(d.date));
  if (days.length) out.push(`Por día: ${days.map((d) => `${WEEKLY_DAYS[new Date(+d.date.slice(0, 4), +d.date.slice(5, 7) - 1, +d.date.slice(8, 10)).getDay()]} ${d.usedPct} %`).join(", ")}.`);
  const convs = u.byConversation || [];
  if (convs.length) out.push(`Gasto aproximado por conversación: ${convs.map((c) => `${c.title} ${Number(c.usd).toFixed(2).replace(".", ",")} US$`).join(", ")} (estimado).`);
  return out;
}

/** Una línea con el estado de la propuesta del lunes. */
export function proposalLine(proposal) {
  const pr = proposal || {};
  if (pr.status === "ok") return (pr.items || []).length ? `Propuesta para el lunes: ${weeklyPlural(pr.items.length, "ítem", "ítems")}.` : "Propuesta para el lunes: nada nuevo.";
  if (pr.status === "corte") return "No propuse el plan del lunes: modo ahorro, corte del 95 % semanal.";
  if (pr.status === "error") return `No pude proponer el plan del lunes: ${pr.error || "error"}`;
  return "Estoy armando la propuesta del lunes.";
}

/** La tarjeta del repaso se ve desde el viernes del repaso hasta el lunes que propone. today: YYYY-MM-DD. */
export function weeklyCardVisible(rec, today) {
  if (!rec || !rec.date || !rec.monday || !today) return false;
  return today >= rec.date && today <= rec.monday;
}

/** ¿Hay algo aceptado que todavía se puede deshacer? */
export function weeklyCanUndo(rec) {
  const d = rec && rec.decision;
  return Boolean(d && d.status === "accepted" && (d.actions || []).some((a) => a && a.ok && a.undo && !a.undone));
}

/** El estado de la propuesta del lunes en una línea, con la decisión si ya la hay. */
export function weeklyStatus(rec) {
  const d = rec && rec.decision;
  if (d && d.status === "discarded") return "Descartaste la propuesta del lunes.";
  if (d && d.status === "accepted") {
    if (d.undoneAt) return "Deshiciste el plan del lunes.";
    return `Aceptaste ${(d.actions || []).filter((a) => a && a.ok).length} para el lunes.`;
  }
  return proposalLine(rec && rec.proposal);
}

/** Los ítems editables de la propuesta (hora "" es sin hora). Ya decidida o sin propuesta: []. */
export function weeklyEdits(rec) {
  if (!rec || rec.decision || !rec.proposal || rec.proposal.status !== "ok") return [];
  return (rec.proposal.items || []).map((i) => ({ id: i.id, time: i.time || "", text: i.text, removed: false }));
}

/** Lo que va a POST /api/weekly/:fecha/accept: sin los quitados ni los vacíos; hora vacía es null. */
export function weeklyAcceptItems(edits) {
  return (edits || []).filter((e) => e && !e.removed && String(e.text || "").trim())
    .map((e) => ({ time: String(e.time || "").trim() || null, text: String(e.text).trim() }));
}

// ---------- ajustes ----------
/** Presupuesto diario en % de la semanal. null es automático: 100 / días hábiles (mismo cálculo que lib/usage.mjs). */
export function dailyPctView(settings) {
  const s = settings || {};
  const days = Array.isArray(s.workdays) ? s.workdays.length : 5;
  const autoValue = days > 0 ? Math.round(100 / days) : 100;
  const own = s.dailyUsagePct;
  const auto = own === null || own === undefined || own === "";
  return { auto, value: auto ? autoValue : Number(own), autoValue };
}

/** Entero de min a max a partir de lo que escribió el usuario. empty: vacío vale null. */
export function parseIntIn(raw, min, max, { empty = false } = {}) {
  const s = String(raw ?? "").trim();
  if (!s && empty) return { ok: true, value: null };
  if (!/^\d+$/.test(s) || Number(s) < min || Number(s) > max) return { ok: false, error: `Poné un número entero de ${min} a ${max}.` };
  return { ok: true, value: Number(s) };
}

// ----- Hoy renovado: estado del dia, cola Ahora/Despues, resumen de sesiones -----
const WORK_KINDS = ["teams", "mail", "planner", "followup", "github"];
/** Tarjeta de trabajo (Teams, Outlook, Planner, seguimientos, GitHub): espera cuando el asistente no mira trabajo. */
export function isWorkCard(card) {
  if (!card) return false;
  if (card.src === "inbox" || card.src === "nov") return true;
  return card.src === "queue" && WORK_KINDS.includes(card.kind);
}

/** Parte la cola en lo que va ahora y lo que espera al proximo dia de trabajo. Mantiene el orden. */
export function splitQueue(cards, workOn) {
  const list = Array.isArray(cards) ? cards : [];
  if (workOn) return { now: list, later: [] };
  return { now: list.filter((c) => !isWorkCard(c)), later: list.filter((c) => isWorkCard(c)) };
}

const DIAS = ["domingo", "lunes", "martes", "miércoles", "jueves", "viernes", "sábado"];
const dayOfKey = (key) => new Date(key + "T12:00:00Z").getUTCDay();
const addDays = (key, n) => new Date(Date.parse(key + "T12:00:00Z") + n * 86400000).toISOString().slice(0, 10);

/** Proximo dia de trabajo despues de todayKey, segun dias habiles y vacaciones. */
export function nextWorkday(todayKey, { workdays = [1, 2, 3, 4, 5], vacationUntil = null } = {}) {
  for (let i = 1; i <= 60; i++) {
    const key = addDays(todayKey, i);
    if (!workdays.includes(dayOfKey(key))) continue;
    if (vacationUntil && !(key > vacationUntil)) continue;
    if (i === 1) return { key, label: "mañana", short: "Mañana", until: "a mañana" };
    const dia = DIAS[dayOfKey(key)];
    return { key, label: `el ${dia}`, short: `El ${dia}`, until: `al ${dia}` };
  }
  return { key: null, label: "más adelante", short: "Después", until: "para después" };
}

/** Titulo, bajada y accion de la tarjeta de estado del dia. */
export function dayStatus({ reason = null, workToday = false, todayKey, closeTime = "18:00", next = null } = {}) {
  const wd = DIAS[dayOfKey(todayKey || "2026-01-05")];
  const Day = wd.charAt(0).toUpperCase() + wd.slice(1);
  const nextLabel = (next && next.label) || "más adelante";
  const libre = (title, sub, action) => ({ mode: "libre", title, sub, action });
  switch (reason) {
    case null:
    case undefined:
      return { mode: "laboral", title: `${Day} \u00b7 trabajando hasta las ${closeTime}`, sub: (workToday ? "Solo por hoy. " : "") + "Miro Teams, Outlook y Planner. Te aviso de reuniones, PRs y menciones.", action: "cut" };
    case "personal":
      return libre(`${Day} \u00b7 sin trabajo hoy`, `No miro Teams, Outlook ni Planner hasta ${nextLabel}. Lo tuyo y las sesiones siguen andando.`, "work");
    case "no-habil":
      return libre(`${Day} \u00b7 fuera de horario`, `No miro Teams, Outlook ni Planner hasta ${nextLabel}. Lo tuyo y las sesiones siguen andando.`, "work");
    case "vacaciones":
      return libre(`${Day} \u00b7 de vacaciones`, `No miro Teams, Outlook ni Planner hasta ${nextLabel}. Lo tuyo y las sesiones siguen andando.`, "work");
    case "cerrado-hoy":
      return libre(`${Day} \u00b7 cerrado por hoy`, `Corté lo automático hasta ${nextLabel}. Lo tuyo y las sesiones siguen andando.`, null);
    default:
      return libre("Asistente apagado", "No corre nada automático. Lo prendés en Ajustes.", "ajustes");
  }
}

/** Resumen de la barra de sesiones: un punto por sesion abierta y el conteo por grupo. */
export function sessionsSummary(sessions) {
  const open = (Array.isArray(sessions) ? sessions : []).filter((s) => s && s.state !== "cerrada");
  if (!open.length) return { dots: [], text: "Ninguna abierta" };
  const groups = [
    { tone: "success", test: (s) => s.state === "trabajando", label: (n) => `${n} trabajando` },
    { tone: "warning", test: (s) => s.state === "te necesita", label: (n) => (n === 1 ? "1 te necesita" : `${n} te necesitan`) },
    { tone: "info", test: (s) => s.state === "respondió", label: (n) => (n === 1 ? "1 respondió" : `${n} respondieron`) },
  ];
  const used = new Set();
  const parts = [];
  const dots = [];
  for (const g of groups) {
    const hit = open.filter((s) => { if (g.test(s)) { used.add(s); return true; } return false; });
    if (hit.length) { parts.push(g.label(hit.length)); hit.forEach(() => dots.push(g.tone)); }
  }
  const rest = open.filter((s) => !used.has(s));
  if (rest.length) { parts.push(rest.length === 1 ? "1 quieta" : `${rest.length} quietas`); rest.forEach(() => dots.push("muted")); }
  return { dots: dots.slice(0, 8), text: parts.join(" \u00b7 ") };
}

/** Una nota de Mejoras para proponer que no entra en 2 lineas del panel se corta con "Ver más". */
export function isLongNote(text) {
  const t = String(text || "");
  return t.length > 80 || t.split("\n").length > 2;
}

const upFirst = (s) => (s ? s.charAt(0).toUpperCase() + s.slice(1) : s);

/**
 * Un ítem del plan listo para pintar: {title, project, detail}. Con item.title explícito se usa tal cual;
 * si no, se deriva de item.text: "Proyecto, título: detalle" o "Proyecto (x): título".
 */
export function planItemView(item) {
  const it = item || {};
  if (typeof it.title === "string" && it.title.trim()) return { title: it.title, project: it.project || null, detail: it.detail || null };
  let rest = String(it.text || "").trim();
  let project = null;
  const m = /^(\p{Lu}[\p{L}\p{N}/]*(?: \([^)]*\))?)[,:] (.*)$/su.exec(rest);
  if (m) { project = m[1]; rest = m[2].trim(); }
  let title, detail = null;
  const i = rest.indexOf(": ");
  if (i >= 0 && i <= 60) { title = rest.slice(0, i); detail = rest.slice(i + 2).trim() || null; }
  else if (rest.length <= 80) title = rest;
  else {
    const sp = rest.lastIndexOf(" ", 72);
    title = `${rest.slice(0, sp > 0 ? sp : 72).replace(/[.,;:\s]+$/, "")}…`;
    detail = rest;
  }
  title = upFirst(title.trim().replace(/\.+$/, ""));
  return { title, project, detail: detail ? upFirst(detail) : null };
}

/** Una línea del plan cuando está plegado. when: "hoy", "mañana" o "el <día>". */
export function planPeek(items, when) {
  const pend = (Array.isArray(items) ? items : []).filter((i) => i && !i.done);
  if (!pend.length) return "Todo el plan está hecho.";
  const first = planItemView(pend[0]).title;
  return `${pend.length === 1 ? "1 tarea" : `${pend.length} tareas`} para ${when}. La primera: ${first}.`;
}

/**
 * Encabezado del panel Mi día: chip y bajada. mode: "laboral" o "libre" (dayStatus). events ya normalizados:
 * [{startMs, endMs, title, allDay, kind, dayLabel, time, today?}], sin cancelados.
 */
export function dayHeader({ mode, nowMs, events } = {}) {
  const list = Array.isArray(events) ? events : [];
  const meet = (e) => !e.allDay && e.kind !== "personal";
  if (mode === "libre") {
    const nx = list.filter((e) => meet(e) && e.startMs > nowMs).sort((a, b) => a.startMs - b.startMs)[0];
    return { chip: "Día libre", tone: "neutral", sub: nx ? `Próxima reunión: ${nx.dayLabel} · ${nx.time} · ${nx.title}` : "Sin reuniones en los próximos días" };
  }
  const n = list.filter((e) => e.today && meet(e) && e.endMs > nowMs).length;
  return { chip: "Laboral", tone: "brand", sub: n === 0 ? "No quedan reuniones hoy" : n === 1 ? "Queda 1 reunión hoy" : `Quedan ${n} reuniones hoy` };
}

/** Una cita larga se corta a 4 lineas con "Ver completo". */
export function isLongQuote(text) {
  const t = String(text || "");
  return t.length > 150 || t.split("\n").length > 4;
}
