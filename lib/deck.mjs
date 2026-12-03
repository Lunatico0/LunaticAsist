// Estado liviano para LunaticDeck: GET /api/deck y el evento SSE "deck". Sin costos ni nada de
// lo que arma /api/chat por conversación: solo recorre los mensajes que ya están en la cache.
import { summaryOf } from "./summary.mjs";

const msgTime = (m) => {
  const t = Date.parse(m && m.ts);
  return Number.isFinite(t) ? t : 0;
};

// Mensajes que le llegan a Patricio: respuestas del asistente y avisos de sesiones de Claude Code.
// summaryOf ya cae a la primera oración del content cuando no hay línea RESUMEN, así que sirve igual para los dos.
const isIncoming = (m) => Boolean(m) && (m.role === "assistant" || m.role === "agent");

const lastOf = (conv, msg) => ({
  conversationId: conv.id,
  summary: summaryOf(msg) || "",
  content: msg.content || "",
  suggestions: Array.isArray(msg.suggestions) ? [...msg.suggestions] : [],
  ts: msg.ts || null,
});

/**
 * Qué ve el deck. unanswered: conversaciones cuyo último mensaje es del asistente (role "assistant") o un
 * aviso de una sesión de Claude Code (role "agent", ver appendAgentReply en lib/chat.mjs).
 * state: waiting (hay sin contestar) > thinking (algo está respondiendo) > idle.
 * last: el más reciente entre los sin contestar; si no hay, el último del asistente o aviso de cualquier
 * conversación; null si no hay ninguno.
 */
export function computeDeck(conversations, { thinking = false } = {}) {
  let unanswered = 0;
  let pending = null; // { conv, msg } el más reciente entre los sin contestar
  let any = null; // { conv, msg } el último del asistente en cualquier conversación
  for (const conv of conversations || []) {
    const messages = (conv && conv.messages) || [];
    const tail = messages[messages.length - 1];
    if (isIncoming(tail)) {
      unanswered++;
      if (!pending || msgTime(tail) > msgTime(pending.msg)) pending = { conv, msg: tail };
    }
    for (const msg of messages) {
      if (isIncoming(msg) && (!any || msgTime(msg) >= msgTime(any.msg))) any = { conv, msg };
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
