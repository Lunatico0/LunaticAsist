// Widget de escritorio (lib/widget.ps1, WPF siempre al frente). Acá: cuándo corre,
// qué texto muestra cada aviso, y el proceso que lo mantiene vivo.
import { spawn } from "node:child_process";
import path from "node:path";
import { assistantStatus } from "./schedule.mjs";
import { ROOT, DATA_DIR } from "./store.mjs";
import { nextBackoff } from "./uiawatch.mjs";
import { isTruncated } from "./importance.mjs";
import { summaryOf } from "./summary.mjs";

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
  if (n.kind === "prep") return { kind: "prep", title: cut(n.title, 60), text: cut(n.body), open: "#/hoy" };
  if (n.kind === "calendar") return { kind: "calendar", title: cut(n.sender || "Reunión", 60), text: cut(n.body || n.title), open: "#/calendario" };
  const who = cut(n.sender && n.chat ? `${n.sender} en ${n.chat}` : n.sender || n.title, 60);
  const text = (n.full && n.full.status === "ok" && n.full.text) || n.text || n.body || "";
  // chat viaja en el aviso para que sound.mjs sepa si es un chat 1:1 (null) o de grupo/canal (nombre).
  return { kind: n.source === "outlook" ? "outlook" : "teams", title: who, text: cut(text), open: "#/hoy", chat: n.chat ?? null };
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
    open: "#/chat", suggestions: m.suggestions,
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
  return {
    widget: item.important && !bubbleOff ? noticeFromNovedad(item) : null,
    fullRead: Boolean(fromTeams && item.important && item.kind !== "calendar" && isTruncated(item.text)),
    calendarSync: item.kind === "calendar",
  };
}
