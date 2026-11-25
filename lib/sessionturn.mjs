// Turno de sesión: una sesión de proyecto contestó al buzón y el usuario no escribió nada.
// El asistente la resume al instante como mensaje propio, en vez de esperar al próximo
// mensaje del usuario y mezclarla con su pregunta. Acá va la lógica pura: si corresponde
// correrlo, la cola (ventana para juntar varias, uno por vez, espera si hay un turno en
// curso) y el texto de respaldo cuando el turno falla. lib/chat.mjs corre el turno.
import { wakeAllowed } from "./livechat.mjs";
import { assistantStatus, DEFAULT_SETTINGS } from "./schedule.mjs";
import { getProfile } from "./profile.mjs";

const HONORIFIC = getProfile().user.honorific;

export const SESSION_WINDOW_MS = 4000;

/**
 * ¿Se corre el turno de sesión? { action: "run" } | { action: "cap", notify } | { action: "inbox", reason }.
 * Cuenta en el mismo tope diario que los despertares del vivo. "inbox" es el comportamiento
 * de antes: queda en el buzón para el próximo mensaje del usuario.
 */
export function sessionTurnDecision({ now, today, settings, state, warm = true }) {
  const s = { ...DEFAULT_SETTINGS, ...(settings || {}) };
  const st = state || {};
  if (s.provider === "openai") return { action: "inbox", reason: "proveedor openai" };
  const status = assistantStatus(now, s, st);
  if (!status.on) return { action: "inbox", reason: status.reason };
  // Fría: un --resume recarga todo el contexto (1,4 a 3,5 USD medidos). Espera al próximo mensaje.
  if (!warm) return { action: "inbox", reason: "conversación fría" };
  if (!wakeAllowed(st.liveWakes, today, s.autoWakeDailyMax)) return { action: "cap", notify: st.wakeCapNotice !== today };
  return { action: "run" };
}

export const WARM_MS = 30 * 60000;

/**
 * ¿La cache de la conversación sigue caliente? El vivo está en ella, o el usuario o el asistente
 * escribieron hace menos de 30 min (medido: de 0 a 30 min casi no hay turnos en frío; de 30 a 60, 1 de cada 5).
 * Lo que mandan las sesiones no cuenta: no pasa por claude.
 */
export function conversationWarm({ now, liveHere, messages }) {
  if (liveHere) return true;
  const last = (messages || []).filter((m) => m.role === "user" || m.role === "assistant").map((m) => Date.parse(m.ts)).filter(Number.isFinite);
  return last.length > 0 && now.getTime() - Math.max(...last) < WARM_MS;
}

/** Remitentes sin repetir, en orden de llegada. */
export const sessionFrom = (pending) => [...new Set((pending || []).map((m) => m.from).filter(Boolean))].join(", ");

export function clip(text, n = 280) {
  const t = String(text || "").replace(/\s+/g, " ").trim();
  return t.length > n ? t.slice(0, n).trimEnd() + "..." : t;
}

/** Lo que queda en el chat si el turno no pudo resumir: lo que dijo cada sesión, recortado. */
export function fallbackContent(pending) {
  const lines = (pending || []).slice(0, 3).map((m) => `- ${m.from}${m.project ? " (" + m.project + ")" : ""}: ${clip(m.content)}`);
  if ((pending || []).length > 3) lines.push(`- y ${pending.length - 3} más.`);
  const head = `no pude resumir lo que contestó ${sessionFrom(pending) || "una sesión"}. Lo que dijo:`;
  return [HONORIFIC ? `${HONORIFIC}, ${head}` : head.charAt(0).toUpperCase() + head.slice(1), ...lines].join("\n");
}

/**
 * Cola de turnos de sesión. notify(convId) abre (o estira) la ventana; al cerrarse corre un
 * turno por conversación, de a uno. Si isBusy() (chat o vivo ocupado) o alguien la retiene
 * con hold(), reintenta cada retryMs. settle(convId) es para el mensaje del usuario: espera
 * el turno en curso y corre ya el pendiente de su conversación, así el resumen va antes.
 */
export class SessionTurnQueue {
  constructor({ run, isBusy = () => false, windowMs = SESSION_WINDOW_MS, retryMs = 1000, log = () => {} }) {
    this.runFn = run; this.isBusy = isBusy; this.windowMs = windowMs; this.retryMs = retryMs; this.log = log;
    this.pending = new Set(); this.timer = null; this.running = null; this.holds = 0;
  }

  notify(convId) {
    if (!convId) return;
    this.pending.add(convId);
    this.arm(this.windowMs);
  }

  arm(ms) {
    if (this.timer) clearTimeout(this.timer);
    this.timer = setTimeout(() => { this.timer = null; this.pump(); }, ms);
  }

  pump() {
    if (this.running || !this.pending.size) return;
    if (this.holds || this.isBusy()) { this.arm(this.retryMs); return; }
    const [convId] = this.pending;
    this.pending.delete(convId);
    this.runOne(convId);
  }

  runOne(convId) {
    const p = Promise.resolve()
      .then(() => this.runFn(convId))
      .catch((e) => this.log(`turno de sesión: ${e && e.message ? e.message : e}`))
      .finally(() => {
        if (this.running === p) this.running = null;
        if (this.pending.size && !this.timer) this.arm(0);
      });
    this.running = p;
    return p;
  }

  /** Retiene la cola (mientras corre un mensaje del usuario). Devuelve la función que la suelta. */
  hold() {
    this.holds++;
    let done = false;
    return () => {
      if (done) return;
      done = true;
      this.holds--;
      if (!this.holds && this.pending.size && !this.timer) this.arm(0);
    };
  }

  async settle(convId) {
    while (this.running) await this.running;
    if (this.pending.has(convId)) {
      this.pending.delete(convId);
      await this.runOne(convId);
    }
  }
}
