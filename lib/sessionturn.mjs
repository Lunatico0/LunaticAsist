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
 * ¿Se corre el turno de sesión? { action: "run" } | { action: "cap", notify } | { action: "inbox", reason }
 * | { action: "ask", reason }. Cuenta en el mismo tope diario que los despertares del vivo. "inbox" es
 * el comportamiento de antes: queda en el buzón para el próximo mensaje del usuario. "ask" es la fría
 * con coldPolicy "preguntar": el server arma un ítem de cola con coldTurnEstimate y el usuario decide.
 * La fría se decide antes del tope: si después aprueba, el tope se mira al correrlo.
 */
export function sessionTurnDecision({ now, today, settings, state, warm = true }) {
  const s = { ...DEFAULT_SETTINGS, ...(settings || {}) };
  const st = state || {};
  if (s.provider === "openai") return { action: "inbox", reason: "proveedor openai" };
  const status = assistantStatus(now, s, st);
  if (!status.on) return { action: "inbox", reason: status.reason };
  // Fría: un --resume recarga todo el contexto (1,4 a 3,5 USD medidos). Espera al próximo mensaje.
  if (!warm) return s.coldPolicy === "preguntar" ? { action: "ask", reason: "conversación fría: preguntar" } : { action: "inbox", reason: "conversación fría" };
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
  return warmMsLeft(now, messages) > 0;
}

const isTurn = (m) => m && (m.role === "user" || m.role === "assistant");

/** Milisegundos que le quedan caliente por lo último que escribieron el usuario o el asistente (0 si nada). */
function warmMsLeft(now, messages) {
  const last = (messages || []).filter(isTurn).map((m) => Date.parse(m.ts)).filter(Number.isFinite);
  return last.length ? Math.max(0, WARM_MS - (now.getTime() - Math.max(...last))) : 0;
}

/**
 * Minutos enteros (redondeo para arriba) que le quedan caliente a la conversación: mayor que 0
 * exactamente cuando conversationWarm da true. 0 si está fría. null si el vivo está en ella: no
 * vence mientras siga ahí (null y no Infinity porque viaja en JSON).
 */
export function warmMinutesLeft({ now, liveHere, messages }) {
  if (liveHere) return null;
  return Math.ceil(warmMsLeft(now, messages) / 60000);
}

/**
 * Cómo arranca el próximo turno de Claude de una conversación (1.2, reanudación liviana):
 *  "nueva"     nunca habló con Claude: --session-id.
 *  "caliente"  escribieron hace menos de WARM_MS: --resume, la cache sigue.
 *  "liviana"   fría: sesión nueva con el digest y los últimos mensajes, sin recargar todo. También
 *              cuando ya se rotó y ese arranque liviano todavía no se completó.
 *  "completa"  fría y el usuario pidió "Retomar completo": --resume de la sesión de siempre.
 * Fría se mide solo por los mensajes: el vivo quieto pasado WARM_MS también tiene la cache fría.
 */
export function resumeMode({ now, conv, full = false }) {
  const c = conv || {};
  if (!c.claudeStarted) return c.lightResume ? (full ? "completa" : "liviana") : "nueva";
  if (conversationWarm({ now, liveHere: false, messages: c.messages })) return "caliente";
  return full ? "completa" : "liviana";
}

/**
 * Aplica el modo sobre conv (muta) y dice si cambió algo. "liviana" con la sesión arrancada la
 * rota: sesión nueva (newSessionId), costo de sesión en 0 y lightResume { from, costTotal, at }
 * para poder volver. Si ya había una rotación sin completar, conserva su from: la sesión con
 * todo el contexto es la original. "completa" con una rotación sin completar vuelve a la original.
 */
export function applyResumeMode(conv, mode, { now = new Date(), newSessionId }) {
  if (mode === "liviana" && conv.claudeStarted) {
    const prev = conv.lightResume;
    conv.lightResume = prev && prev.from
      ? { ...prev, at: now.toISOString() }
      : { from: conv.claudeSessionId, costTotal: typeof conv.claudeCostTotal === "number" ? conv.claudeCostTotal : null, at: now.toISOString() };
    conv.claudeSessionId = newSessionId;
    conv.claudeStarted = false;
    conv.claudeCostTotal = 0;
    return true;
  }
  if (mode === "completa" && conv.lightResume && conv.lightResume.from) {
    conv.claudeSessionId = conv.lightResume.from;
    conv.claudeStarted = true;
    if (typeof conv.lightResume.costTotal === "number") conv.claudeCostTotal = conv.lightResume.costTotal;
    else delete conv.claudeCostTotal;
    delete conv.lightResume;
    return true;
  }
  return false;
}

/** Rango medido de un turno en frío (--resume que recarga todo el contexto), en US$. */
export const COLD_TURN_USD = Object.freeze({ minUsd: 1.4, maxUsd: 3.5 });

/**
 * Costos de los turnos en frío guardados en las conversaciones. Frío: un turno del asistente con
 * costo cuyo arranque (el mensaje del usuario que lo pidió, o él mismo si fue un despertar) llegó
 * a WARM_MS o más del último mensaje del usuario o del asistente anterior. El primer turno de una
 * conversación no cuenta (sesión nueva, no --resume). Si trae usage y leyó más de cache de lo que
 * escribió, la cache estaba caliente (el vivo): tampoco cuenta.
 */
function coldTurnCosts(conversations) {
  const out = [];
  for (const c of conversations || []) {
    const msgs = ((c && c.messages) || []).filter(isTurn);
    for (let i = 1; i < msgs.length; i++) {
      const m = msgs[i];
      if (m.role !== "assistant" || typeof m.cost !== "number" || !Number.isFinite(m.cost)) continue;
      // La reanudación liviana se mide aparte (lightTurnCosts): acá solo la completa.
      if (m.resumeMode === "liviana") continue;
      const startIdx = msgs[i - 1].role === "user" ? i - 1 : i;
      if (startIdx === 0) continue;
      const gap = Date.parse(msgs[startIdx].ts) - Date.parse(msgs[startIdx - 1].ts);
      if (!(gap >= WARM_MS)) continue;
      const u = m.usage;
      if (u && (u.cacheRead || 0) > (u.cacheCreate || 0)) continue;
      out.push({ ts: Date.parse(m.ts) || 0, cost: m.cost });
    }
  }
  return out.sort((a, b) => a.ts - b.ts).map((x) => x.cost);
}

/** Costos de los turnos que arrancaron con la reanudación liviana (resumeMode "liviana"), del más viejo al más nuevo. */
function lightTurnCosts(conversations) {
  const out = [];
  for (const c of conversations || []) {
    for (const m of (c && c.messages) || []) {
      if (m && m.role === "assistant" && m.resumeMode === "liviana" && typeof m.cost === "number" && Number.isFinite(m.cost)) out.push({ ts: Date.parse(m.ts) || 0, cost: m.cost });
    }
  }
  return out.sort((a, b) => a.ts - b.ts).map((x) => x.cost);
}

function percentile(sorted, p) {
  const i = p * (sorted.length - 1);
  const lo = Math.floor(i), hi = Math.ceil(i);
  return sorted[lo] + (sorted[hi] - sorted[lo]) * (i - lo);
}

const round2 = (n) => Math.round(n * 100) / 100;

/**
 * Estimado en US$ de un turno en frío, para el ítem de cola de coldPolicy "preguntar".
 * Con minSamples o más turnos fríos guardados: percentil 20 a 80 de los últimos `limit` (source "datos").
 * Si no: COLD_TURN_USD (source "medido"). Devuelve { minUsd, maxUsd, samples, source }.
 */
export function coldTurnEstimate(conversations, { limit = 20, minSamples = 3 } = {}) {
  // Con la reanudación liviana, lo que cuesta retomar en frío es eso: si ya hay muestras, mandan.
  const light = lightTurnCosts(conversations);
  const costs = light.length >= minSamples ? light : coldTurnCosts(conversations);
  if (costs.length < minSamples) return { ...COLD_TURN_USD, samples: costs.length, source: "medido" };
  const last = costs.slice(-limit).sort((a, b) => a - b);
  return { minUsd: round2(percentile(last, 0.2)), maxUsd: round2(percentile(last, 0.8)), samples: last.length, source: "datos" };
}

/**
 * Estimados en US$ de retomar una conversación fría, para la ayuda del compositor del chat:
 * { lightUsd, fullMinUsd, fullMaxUsd }. Liviana (con el resumen): mediana de las últimas `limit`
 * reanudaciones livianas si hay minSamples o más, si no el mínimo de coldTurnEstimate. Completa:
 * percentil 20 a 80 de los turnos fríos guardados, o COLD_TURN_USD si hay menos de minSamples.
 */
export function resumeEstimates(conversations, { limit = 20, minSamples = 3 } = {}) {
  const light = lightTurnCosts(conversations);
  let lightUsd;
  if (light.length >= minSamples) {
    const last = light.slice(-limit).sort((a, b) => a - b);
    lightUsd = round2(percentile(last, 0.5));
  } else lightUsd = coldTurnEstimate(conversations, { limit, minSamples }).minUsd;
  const cold = coldTurnCosts(conversations);
  if (cold.length < minSamples) return { lightUsd, fullMinUsd: COLD_TURN_USD.minUsd, fullMaxUsd: COLD_TURN_USD.maxUsd };
  const last = cold.slice(-limit).sort((a, b) => a - b);
  return { lightUsd, fullMinUsd: round2(percentile(last, 0.2)), fullMaxUsd: round2(percentile(last, 0.8)) };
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
 * settle no mira hold (lo llama el mismo que retiene): un turno que entra por otro camino
 * ("Procesar ahora") tiene que mirar blocked() antes de arrancar.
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

  /** Retenida (un mensaje del usuario en curso) u ocupada (chat o vivo): no arranca un turno nuevo. */
  blocked() {
    return this.holds > 0 || Boolean(this.isBusy());
  }

  pump() {
    if (this.running || !this.pending.size) return;
    if (this.blocked()) { this.arm(this.retryMs); return; }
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

  /**
   * runPending false ("Retomar completo"): el pendiente de su conversación sale de la cola sin
   * correr. Un turno de sesión rotaría a la sesión liviana y se comería el pedido; las respuestas
   * quedan sin entregar y las lee el mismo turno del usuario, en la sesión completa.
   */
  async settle(convId, { runPending = true } = {}) {
    while (this.running) await this.running;
    if (this.pending.has(convId)) {
      this.pending.delete(convId);
      if (runPending) await this.runOne(convId);
    }
  }
}
