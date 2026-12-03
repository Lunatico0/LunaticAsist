// Estado liviano para LunaticDeck: GET /api/deck y el evento SSE "deck". Sin costos ni nada de
// lo que arma /api/chat por conversación: solo recorre los mensajes que ya están en la cache.
import { summaryOf } from "./summary.mjs";

const msgTime = (m) => {
  const t = Date.parse(m && m.ts);
  return Number.isFinite(t) ? t : 0;
};

const lastOf = (conv, msg) => ({
  conversationId: conv.id,
  summary: summaryOf(msg) || "",
  content: msg.content || "",
  suggestions: Array.isArray(msg.suggestions) ? [...msg.suggestions] : [],
  ts: msg.ts || null,
});

/**
 * Qué ve el deck. unanswered: conversaciones cuyo último mensaje es del asistente (incluye los
 * avisos de sesiones de Claude Code, que se guardan como mensajes del asistente).
 * state: waiting (hay sin contestar) > thinking (algo está respondiendo) > idle.
 * last: el más reciente entre los sin contestar; si no hay, el último del asistente de cualquier
 * conversación; null si no hay ninguno.
 */
export function computeDeck(conversations, { thinking = false } = {}) {
  let unanswered = 0;
  let pending = null; // { conv, msg } el más reciente entre los sin contestar
  let any = null; // { conv, msg } el último del asistente en cualquier conversación
  for (const conv of conversations || []) {
    const messages = (conv && conv.messages) || [];
    const tail = messages[messages.length - 1];
    if (tail && tail.role === "assistant") {
      unanswered++;
      if (!pending || msgTime(tail) > msgTime(pending.msg)) pending = { conv, msg: tail };
    }
    for (const msg of messages) {
      if (msg && msg.role === "assistant" && (!any || msgTime(msg) >= msgTime(any.msg))) any = { conv, msg };
    }
  }
  const pick = pending || any;
  return {
    version: 1,
    state: unanswered > 0 ? "waiting" : thinking ? "thinking" : "idle",
    unanswered,
    last: pick ? lastOf(pick.conv, pick.msg) : null,
  };
}

/** Igual que computeDeck pero con la carga de conversaciones: si algo falla, state "error". */
export async function deckSafe(load, opts = {}) {
  try {
    const thinking = typeof opts.thinking === "function" ? Boolean(opts.thinking()) : Boolean(opts.thinking);
    return computeDeck(await load(), { thinking });
  } catch {
    return { version: 1, state: "error", unanswered: 0, last: null };
  }
}

/** Lo que, si cambia, hay que avisarle al deck. */
export const deckKey = (d) => `${d.state}|${d.unanswered}|${d.last ? `${d.last.conversationId}|${d.last.ts}` : ""}`;

/**
 * Avisa por emit(deck) solo cuando cambia state, unanswered o last.conversationId/ts. Sin timers:
 * el server llama a refresh() en los puntos donde ya emite chat-updated, agent-reply, data-changed.
 * Las llamadas se encadenan, así dos refresh seguidos no emiten lo mismo dos veces.
 * baseline() toma el estado actual como ya conocido, sin emitir.
 */
export function createDeckNotifier({ load, thinking = () => false, emit }) {
  let key = null;
  let chain = Promise.resolve();
  const step = (silent) => {
    chain = chain.catch(() => {}).then(async () => {
      const d = await deckSafe(load, { thinking });
      const k = deckKey(d);
      if (k === key) return;
      key = k;
      if (!silent) emit(d);
    });
    return chain;
  };
  return { refresh: () => step(false), baseline: () => step(true) };
}
