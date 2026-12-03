// Widget de escritorio (lib/widget.ps1, WPF siempre al frente). Acá: cuándo corre,
// qué texto muestra cada aviso, y el proceso que lo mantiene vivo.
import { spawn } from "node:child_process";
import path from "node:path";
import { assistantStatus } from "./schedule.mjs";
import { ROOT, DATA_DIR } from "./store.mjs";
import { nextBackoff } from "./uiawatch.mjs";
import { isTruncated, matchPerson } from "./importance.mjs";
import { summaryOf } from "./summary.mjs";
import { weeklyLines, proposalLine } from "./weekly.mjs";

const SCRIPT = path.join(ROOT, "lib", "widget.ps1");

/** Corre si el switch está prendido y el asistente no está apagado, de vacaciones ni cerrado por hoy. */
export function widgetShouldRun(settings, state, now = new Date()) {
  if (!settings || settings.widget === false) return false;
  const st = assistantStatus(now, settings, state || {});
  return st.on || st.reason === "no-habil";
}

const cut = (s, n = 240) => {
  const t = String(s || "").replace(/\s+/g, " ").trim();
  return t.length > n ? t.slice(0, n).trimEnd() + "…" : t;
};

/** Aviso para una novedad importante (null si no lo es). */
export function noticeFromNovedad(n) {
  if (!n || !n.important) return null;
  if (n.kind === "calendar-change") return { kind: "calendar", title: "Calendario", text: cut(n.title), open: "#/calendario" };
  if (n.kind === "prep") return withView({ kind: "prep", title: cut(n.title, 60), text: cut(n.body), open: "#/hoy" }, n.id);
  if (n.kind === "calendar") return { kind: "calendar", title: cut(n.sender || "Reunión", 60), text: cut(n.body || n.title), open: "#/calendario" };
  const who = cut(n.sender && n.chat ? `${n.sender} en ${n.chat}` : n.sender || n.title, 60);
  const text = (n.full && n.full.status === "ok" && n.full.text) || n.text || n.body || "";
  // chat viaja en el aviso para que sound.mjs sepa si es un chat 1:1 (null) o de grupo/canal (nombre).
  return withView({ kind: n.source === "outlook" ? "outlook" : "teams", title: who, text: cut(text), open: "#/hoy", chat: n.chat ?? null });
}

// ---------- Burbuja por tipo: color, botones y posponer (lib/widget.ps1 solo la dibuja) ----------
/** Colores por tipo: los tokens del tema oscuro (brand-ink, info, warning de public/tokens.css). */
export const TONE_COLORS = Object.freeze({ brand: "#2DD4BF", info: "#7DD3FC", warning: "#FBBF24" });
const SNOOZE_MIN = 10, MUTE_MIN = 60;
const VER_HOY = Object.freeze({ label: "Ver en Te necesitan", act: "open", hash: "#/hoy" });
const view = (tone, label, layout, buttons, { quote = false, note = null } = {}) => ({
  tone, color: TONE_COLORS[tone], label, layout, quote, note,
  // El primero es el principal (botón lleno); el resto, secundarios.
  buttons: buttons.map((b, i) => ({ ...b, primary: i === 0 })),
});

/**
 * Cómo se ve un aviso en la burbuja. layout "reply": texto, input para responder y Abrir (lo de
 * siempre). layout "notice": título fuerte, texto (cita si quote) y botones. Cada botón: label, act
 * (open, mute, dismiss, snooze, resolve o process), primary y lo que su acción necesite. done: lo
 * que muestra la burbuja al terminar ({hora} se reemplaza por la hora que devuelve el server).
 * Un aviso que ya trae su vista (queueNotice) la conserva.
 */
export function bubbleView(notice) {
  if (!notice) return null;
  if (notice.view) return notice.view;
  if (notice.kind === "teams" || notice.kind === "outlook") {
    return view("info", notice.kind === "outlook" ? "Novedad de Outlook" : "Novedad de Teams", "notice",
      [VER_HOY, { label: "Silenciar 1 h", act: "mute", minutes: MUTE_MIN, done: "Silenciado por 1 h" }], { quote: true });
  }
  if (notice.kind === "prep") {
    // Posponer es POST /api/widget/snooze, que solo acepta los avisos de preparación del server (id prep-...).
    const canSnooze = typeof notice.id === "string" && notice.id.startsWith("prep-");
    return view("warning", "Preparación", "notice", [
      { label: "Entendido", act: "dismiss" },
      ...(canSnooze ? [{ label: `Avisame en ${SNOOZE_MIN} min`, act: "snooze", id: notice.id, minutes: SNOOZE_MIN, done: "Te aviso a las {hora}" }] : []),
    ]);
  }
  return view("brand", notice.title, "reply", []);
}

function withView(notice, id) {
  return { ...notice, view: bubbleView(id === undefined ? notice : { ...notice, id }) };
}

/** Lo que hace en el widget una opción de la sesión, además de resolver el ítem. Nunca escribe en Teams. */
function optionEffect(action) {
  const a = action || {};
  if (a.type === "teams-reply") return { copy: a.text, url: a.url, done: "Copiado: pegalo en Teams" };
  if (a.type === "copy") return { copy: a.text, done: "Copiado" };
  if (a.type === "open") return { url: a.url, done: "Abierto" };
  return { done: "Listo" }; // acción local del asistente (plan, nota): la aplica el server al resolver
}

const QUEUE_LOOK = Object.freeze({
  teams: { tone: "warning", label: "Para responder" },
  cold: { tone: "brand", label: "Respuesta de una sesión" },
  followup: { tone: "warning", label: "Sin respuesta" },
  planner: { tone: "info", label: "Tarea de Planner" },
  github: { tone: "info", label: "GitHub" },
  stuck: { tone: "warning", label: "Sesión trabada" },
});

/**
 * Aviso para un ítem de "Te necesitan". kind "agent" (suena como una respuesta de sesión).
 * Botones: las opciones de la sesión (resuelven con su índice), los fijos de cada tipo y Ver en
 * Te necesitan. Pregunta, decisión e info no tienen diseño propio: van neutras.
 */
export function queueNotice(item) {
  if (!item) return null;
  const look = QUEUE_LOOK[item.kind] || { tone: "brand", label: "Te necesitan" };
  const options = (item.options || []).map((o, i) => ({ label: o.label, act: "resolve", id: item.id, option: i, ...optionEffect(o.action) }));
  let fixed = [];
  if (item.kind === "teams") fixed = [{ label: "Marcar respondido", act: "resolve", id: item.id, option: null, done: "Respondido" }];
  // La fría se cierra sola cuando le escribís (su turno la lee): Leerla con mi próximo mensaje solo cierra la burbuja.
  if (item.kind === "cold") fixed = [{ label: "Leerla con mi próximo mensaje", act: "dismiss" }, { label: "Procesar ahora", act: "process", id: item.id, done: "Procesando" }];
  return {
    kind: "agent", title: cut(item.title || `Respuesta de ${item.from}`, 60), text: cut(item.detail || item.text),
    open: "#/hoy", queueId: item.id,
    view: view(look.tone, look.label, "notice", [...options, ...fixed, VER_HOY], { quote: item.kind === "teams", note: item.kind === "cold" ? cut(item.text) : null }),
  };
}

const FOCUS_LINES = 8;

/**
 * Resumen al salir del modo foco (lib/focus.mjs): "Mientras estabas en <reunión>: N avisos" y la
 * lista (título: texto), una por línea; si son más de FOCUS_LINES, "Y N más.". kind "focus": sin sonido.
 */
export function focusSummaryNotice(held) {
  if (!held || !held.count) return null;
  const items = (held.items || []).slice(0, FOCUS_LINES);
  const lines = items.map((i) => `• ${i.text ? `${i.title}: ${i.text}` : i.title}`);
  const rest = held.count - items.length;
  if (rest > 0) lines.push(`Y ${rest} más.`);
  const n = held.count === 1 ? "1 aviso" : `${held.count} avisos`;
  return {
    kind: "focus", title: `Mientras estabas en ${cut(held.subject || "la reunión", 60)}: ${n}`,
    text: lines.join("\n"), open: "#/hoy",
    view: view("brand", "Modo foco", "notice", [VER_HOY, { label: "Entendido", act: "dismiss" }]),
  };
}

/**
 * "¿Cómo salió?" al terminar una reunión (lib/debrief.mjs). Layout "reply": lo que escribas en el
 * input va a view.send (POST /api/debriefs con { text, eventId: view.sendId }), no al chat. Si el modo
 * foco tenía avisos retenidos, su resumen va arriba en la misma burbuja (nunca dos que compitan).
 */
export function debriefNotice(event, focusSummary = null) {
  const subject = cut((event && event.subject) || "la reunión", 60);
  const ask = "Contame en una o dos líneas qué se decidió y qué quedó para hacer: lo reparto en el plan, seguimientos y notas. Win+H dicta.";
  const pre = focusSummary ? `${focusSummary.title}\n${focusSummary.text}\n\n` : "";
  const eventId = (event && event.id) || null;
  return {
    kind: "debrief", title: `¿Cómo salió ${subject}?`, text: pre + ask, open: "#/hoy", eventId,
    view: { ...view("brand", `¿Cómo salió ${subject}?`, "reply", []), send: "/api/debriefs", sendId: eventId },
  };
}

/** La burbuja de preparación con el brief de la reunión abajo (lib/brief.mjs briefLines), una línea por dato. */
export function prepWithBrief(notice, lines) {
  if (!notice || !Array.isArray(lines) || !lines.length) return notice;
  return { ...notice, text: `${notice.text}\n${lines.slice(0, 8).map((l) => cut(l, 160)).join("\n")}` };
}

/**
 * Lo que quedó del reparto: una línea por acción, los borradores (Abrir en Teams si hay mail de la
 * persona, si no Copiar) y Deshacer todo, que revierte todas las acciones del reparto de un clic.
 */
export function debriefResultNotice(rec) {
  const lines = [];
  if (rec.summary) lines.push(rec.summary);
  for (const a of rec.actions || []) lines.push(a.ok ? `• ${a.summary}` : `• No pude: ${a.error || a.type}`);
  for (const d of rec.drafts || []) lines.push(`• Borrador para ${d.to}`);
  const drafts = (rec.drafts || []).map((d) => (d.url
    ? { label: `Abrir borrador a ${cut(d.to, 30)}`, act: "copy", copy: d.text, url: d.url, done: "Copiado y abierto en Teams" }
    : { label: `Copiar borrador a ${cut(d.to, 30)}`, act: "copy", copy: d.text, done: "Copiado: pegalo en Teams" }));
  const undoable = (rec.actions || []).some((a) => a.ok && a.undo && !a.undone);
  return {
    kind: "debrief", title: `Listo: ${cut(rec.subject || "la reunión", 60)}`, text: lines.join("\n") || "No había nada para repartir.", open: "#/hoy",
    view: view("brand", "¿Cómo salió?", "notice", [
      { label: "Listo", act: "dismiss" },
      ...drafts,
      ...(undoable ? [{ label: "Deshacer todo", act: "undoall", id: rec.id, done: "Deshecho" }] : []),
    ]),
  };
}

/**
 * Repaso del viernes (lib/weekly.mjs): el resumen de la semana, una línea por dato, y cómo quedó la
 * propuesta del lunes. Aceptar, editar o descartar se hace en Hoy (Ver en Hoy).
 */
export function weeklyNotice(rec) {
  const lines = [...weeklyLines(rec && rec.review), proposalLine(rec && rec.proposal)];
  return {
    kind: "weekly", title: "Repaso de la semana", text: lines.join("\n"), open: "#/hoy",
    view: view("brand", "Repaso de la semana", "notice", [{ label: "Ver en Hoy", act: "open", hash: "#/hoy" }, { label: "Después", act: "dismiss" }]),
  };
}

/** Aviso para una respuesta del chat: el RESUMEN (o la primera oración si el modelo no lo escribió). */
export function noticeFromChat(msg) {
  const text = msg.status === "ok" || msg.content ? summaryOf(msg) : "";
  return {
    kind: "chat", title: "El asistente respondió",
    text: text || `No pude responder: ${msg.error || "error"}`,
    open: "#/chat", suggestions: (msg.suggestions || []).slice(0, 1),
  };
}

/**
 * Aviso para lo que el asistente resumió de una sesión (despertar del vivo o turno de sesión).
 * Si el turno falló, el contenido es lo que dijo la sesión (fallbackContent): va recortado como antes.
 */
export function noticeFromWake(msg, peerText = "") {
  const m = msg || {};
  const own = m.status === "error" ? cut(m.content) : m.content || m.summary ? summaryOf(m) : "";
  return {
    kind: "agent", title: m.from ? `Respuesta de ${m.from}` : "Respuesta de una sesión",
    text: own || cut(peerText),
    // El server guarda hasta 3 (deck); el widget de escritorio usa solo la primera.
    open: "#/chat", suggestions: Array.isArray(m.suggestions) ? m.suggestions.slice(0, 1) : m.suggestions,
  };
}

/**
 * Posición del ícono (su esquina de abajo a la derecha): pegado a la derecha pero 400 px
 * arriba del borde de abajo, fuera de la zona donde Teams pone sus banners.
 */
export const WIDGET_BOTTOM_OFFSET = 400;
export function defaultPosition(workArea) {
  return { x: workArea.right - 24, y: workArea.bottom - WIDGET_BOTTOM_OFFSET };
}

/** Mantiene vivo el proceso del widget (se reinicia si muere) mientras corresponda. */
export class WidgetProcess {
  constructor({ baseUrl, title = "Lunatic" }) {
    this.baseUrl = baseUrl;
    this.title = title;
    this.child = null;
    this.wanted = false;
    this.backoff = 0;
    this.stats = { running: false, pid: null, restarts: 0, startedAt: null, error: null };
  }

  ensure(should) {
    this.wanted = should;
    if (should && !this.child) this.start();
    if (!should && this.child) this.kill();
  }

  start() {
    if (process.platform !== "win32" || !this.wanted || this.child) return;
    const t0 = Date.now();
    const child = spawn("powershell.exe", ["-NoProfile", "-NonInteractive", "-STA", "-ExecutionPolicy", "Bypass", "-File", SCRIPT, "-Base", this.baseUrl, "-Log", path.join(DATA_DIR, "widget.log"), "-Title", this.title],
      { windowsHide: true, stdio: ["ignore", "ignore", "pipe"] });
    this.child = child;
    Object.assign(this.stats, { running: true, pid: child.pid, startedAt: new Date().toISOString() });
    child.stderr.setEncoding("utf8");
    child.stderr.on("data", (d) => { this.stats.error = String(d).slice(0, 400); });
    child.on("exit", () => {
      this.child = null;
      this.stats.running = false;
      if (!this.wanted) return;
      this.backoff = nextBackoff(this.backoff, Date.now() - t0);
      this.stats.restarts++;
      setTimeout(() => this.start(), this.backoff);
    });
  }

  kill() {
    const c = this.child;
    this.child = null;
    if (c) { try { c.kill(); } catch { /* ya terminó */ } }
    this.stats.running = false;
  }
}

// ---------- Posición del ícono y de la burbuja (todo en DIPs de WPF) ----------
// El widget (lib/widget.ps1) usa el port en C# de lib/widget-place.cs; un test compara los dos.
export const ICON_SIZE = 60;
const GAP = 10;
const clamp = (v, lo, hi) => Math.min(Math.max(v, lo), Math.max(lo, hi));

/** Rectángulo en píxeles del dispositivo a DIPs, con el escalado de Windows (1.25, 1.5...). */
export function toDips(r, scale) {
  return { left: r.left / scale, top: r.top / scale, right: r.right / scale, bottom: r.bottom / scale };
}

/**
 * Dónde va la burbuja: a la izquierda del ícono y alineada abajo (crece hacia arriba); a la derecha
 * si a la izquierda no entra, hacia abajo si arriba no entra. Siempre pegada al ícono y dentro del
 * área de trabajo del monitor. El ícono no se mueve nunca por esto. (La zona de banners de Teams se
 * evita con la posición por defecto del ícono, no despegando la burbuja: va pegada.)
 */
export function placeBubble(icon, bubble, wa) {
  const leftX = icon.x - GAP - bubble.w, rightX = icon.x + icon.w + GAP;
  let x, h;
  if (leftX >= wa.left) { x = leftX; h = "izquierda"; }
  else if (rightX + bubble.w <= wa.right) { x = rightX; h = "derecha"; }
  else { x = clamp(leftX, wa.left, wa.right - bubble.w); h = "izquierda"; }
  let y = icon.y + icon.h - bubble.h, v = "arriba";
  if (y < wa.top) { y = icon.y; v = "abajo"; }
  return { x: clamp(x, wa.left, wa.right - bubble.w), y: clamp(y, wa.top, wa.bottom - bubble.h), dir: `${h}-${v}` };
}

/**
 * Posición del ícono al arrancar (su esquina de abajo a la derecha). La guardada se respeta si
 * el ícono cae en algún monitor; si quedó medio afuera se mete adentro; si quedó fuera de todos
 * (cambio de resolución, monitor desconectado) vuelve al default del primero.
 */
export function restoreIcon(saved, workAreas) {
  const def = defaultPosition(workAreas[0]);
  if (!saved || !Number.isFinite(saved.x) || !Number.isFinite(saved.y)) return def;
  const r = { left: saved.x - ICON_SIZE, top: saved.y - ICON_SIZE, right: saved.x, bottom: saved.y };
  for (const wa of workAreas) if (r.left >= wa.left && r.top >= wa.top && r.right <= wa.right && r.bottom <= wa.bottom) return { x: saved.x, y: saved.y };
  for (const wa of workAreas) {
    if (r.left < wa.right && r.right > wa.left && r.top < wa.bottom && r.bottom > wa.top) {
      return { x: clamp(saved.x, wa.left + ICON_SIZE, wa.right), y: clamp(saved.y, wa.top + ICON_SIZE, wa.bottom) };
    }
  }
  return def;
}

/**
 * Qué dispara una novedad ya clasificada. Lo no importante no da burbuja ni llama a Claude
 * (ni leer completo ni nada): queda plegado en Novedades. El tope diario de leer completo se
 * controla aparte (fullReadFor en server.mjs).
 */
export function effectsForNovedad(item, settings = {}) {
  const fromTeams = item.source === "teams" || item.source === "outlook";
  const bubbleOff = fromTeams && settings.teamsBubble === "ninguno";
  const notice = item.important && !bubbleOff ? noticeFromNovedad(item) : null;
  // urgent: un directo (chat 1:1 o mail) de una persona importante. Pasa el modo foco (lib/focus.mjs).
  if (notice && fromTeams) notice.urgent = Boolean(!item.chat && matchPerson(item.sender, settings.importantPeople));
  return {
    widget: notice,
    fullRead: Boolean(fromTeams && item.important && item.kind !== "calendar" && isTruncated(item.text)),
    calendarSync: item.kind === "calendar",
  };
}

/**
 * Aviso de uso semanal al llegar al umbral de Ajustes (usageAlertPct): la novedad y la burbuja.
 * key: la semana (resetsAt de la semanal, ver weeklyAlertKey). pct: el uso actual.
 */
export function usageAlert({ key, pct, alertPct, now = new Date() }) {
  const body = `Pasaste el ${alertPct} % del uso semanal. Para lo que no sea urgente conviene el proveedor alternativo (Ajustes, Proveedor).`;
  const item = { id: `uso-semanal-${key}`, source: "asistente", kind: "usage", title: `Uso semanal de Claude al ${pct} %`, body, at: now.toISOString(), important: true, reason: "uso", seen: false };
  return { item, notice: { kind: "usage", title: `Uso semanal al ${pct} %`, text: body, open: "#/ajustes" } };
}
