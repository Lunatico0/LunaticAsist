// Camino barato del chat (ver lib/router.mjs): /estado y la despedida se contestan en Node;
// /teams y /hoy son un one-shot de sonnet (claude -p sin sesión), sin despertar al vivo.
// Lo que arma el texto es puro; el one-shot recibe runClaude inyectable.
import { buildSyncArgs, runClaude } from "./claude.mjs";
import { localDateKey, localTime } from "./time.mjs";
import { getProfile } from "./profile.mjs";
import { effectiveModel } from "./models.mjs";

const P = getProfile();
const WORKSPACE = P.workspace.cwd;
const USER = P.user.displayName;
const WHO = P.user.company ? `${P.user.name} en ${P.user.company}` : P.user.name;
const STYLE = P.locale.style.charAt(0).toUpperCase() + P.locale.style.slice(1);

export const QUICK_SCHEMA = {
  type: "object",
  required: ["text"],
  properties: { text: { type: "string", description: `La respuesta para ${USER}, en markdown corto.` } },
};

const QUICK_ROLE = [
  `Sos el asistente personal de ${WHO}. Esto es una consulta rápida: respondé solo con los datos de abajo, sin herramientas.`,
  `${STYLE}, corto (máximo 8 líneas), directo. Nunca uses guiones largos ni medianos: usá coma, dos puntos o paréntesis.`,
  "Si los datos no alcanzan, decilo en una línea. No inventes nada.",
].join("\n");

const ASK = {
  teams: "Resumí las novedades importantes de Teams de hoy: quién, qué pide y qué conviene hacer. Lo más urgente primero.",
  hoy: "Contame el día de hoy: reuniones con hora, items del plan pendientes y notas abiertas que importen. Lo próximo primero.",
};

const noDashes = (s) => String(s || "").replace(/\s*[–—]\s*/g, ", ");
const oneLine = (s) => String(s || "").replace(/\s+/g, " ").trim();

/** Datos para /teams: las novedades importantes de Teams de hoy (fecha local). null si no hay ninguna. */
export function teamsQuickPrompt(novedades, now = new Date()) {
  const today = localDateKey(now);
  const items = ((novedades && novedades.items) || [])
    .filter((i) => i && i.source === "teams" && i.important && i.at && localDateKey(new Date(i.at)) === today)
    .sort((a, b) => String(a.at).localeCompare(String(b.at)));
  if (!items.length) return null;
  const lines = items.map((i) => {
    const text = i.full && i.full.status === "ok" && i.full.text ? i.full.text : i.text || i.body || i.title || "";
    return `- ${localTime(new Date(i.at))} ${i.sender || "?"}${i.chat ? " (" + i.chat + ")" : ""}: ${oneLine(text).slice(0, 500)}`;
  });
  return `Novedades importantes de Teams de hoy:\n${lines.join("\n")}`;
}

/** Prompt completo del one-shot: el pedido de la consulta y los datos. */
export function quickPrompt(command, data) {
  return `${ASK[command] || ""}\n\n${data}`;
}

/** Corre el one-shot. Devuelve { ok, text, cost, usage }; si falla, ok false y un texto para el usuario. */
export async function runQuick({ command, prompt, settings = {}, saving = false, run = runClaude, cwd = WORKSPACE, timeoutMs = 2 * 60 * 1000 }) {
  const args = buildSyncArgs({ schema: QUICK_SCHEMA, tools: [], model: effectiveModel(settings, "sync", { saving }), systemPrompt: QUICK_ROLE });
  let res;
  try {
    res = await run({ args, prompt: quickPrompt(command, prompt), cwd, timeoutMs }).promise;
  } catch (e) {
    return { ok: false, text: `No pude hacer la consulta rápida: ${e.message || e}` };
  }
  if (res.limited) return { ok: false, text: "Claude Code se quedó sin uso disponible: la consulta rápida no salió." };
  if (res.timedOut) return { ok: false, text: "La consulta rápida tardó demasiado y la corté." };
  const r = res.result || {};
  let s = r.structured;
  if (!s && r.text) { try { s = JSON.parse(r.text); } catch { s = null; } }
  const text = noDashes(s && s.text).trim();
  if (!r.ok || !text) return { ok: false, text: "La consulta rápida no devolvió nada.", cost: r.cost, usage: r.usage };
  return { ok: true, text, cost: r.cost, usage: r.usage };
}

const REASONS = { inactivo: "inactivo", vacaciones: "de vacaciones", "no-habil": "apagado (hoy no es día hábil)", "cerrado-hoy": "cerrado por hoy" };
const usd = (n) => `US$ ${n.toFixed(2)}`;

/** Texto de /estado, armado en Node. costToday null: no se muestra. */
export function estadoText({ assistant, liveAlive, wakes = 0, wakesMax = 0, costToday: cost = null }) {
  const on = assistant && assistant.on;
  const lines = [
    `- Asistente: ${on ? "activo" : REASONS[assistant && assistant.reason] || "apagado"}.`,
    `- Proceso vivo: ${liveAlive ? "corriendo" : "cerrado (arranca con tu próximo mensaje)"}.`,
    `- Despertares de hoy: ${wakes} de ${wakesMax}.`,
  ];
  if (typeof cost === "number" && Number.isFinite(cost)) lines.push(`- Costo de hoy: ${usd(cost)}.`);
  return `Estado:\n${lines.join("\n")}`;
}

/** Despedida local: no llama a Claude ni cierra el vivo. */
export function farewellText(now = new Date()) {
  const h = +localTime(now).slice(0, 2);
  return h >= 19 || h < 5 ? `Buenas noches, ${USER}. Mañana seguimos.` : `Hasta mañana, ${USER}. Cualquier cosa, acá estoy.`;
}

// m.cost es el costo del turno en US$ (delta, ya descontado el total de la sesión en lib/chat.mjs).
const hasCost = (m) => m && typeof m.cost === "number" && Number.isFinite(m.cost);
const round4 = (n) => Math.round(n * 10000) / 10000;

/** Suma del costo de los mensajes de hoy (fecha local) de las conversaciones dadas. null si no hay ninguno. */
export function costToday(conversations, now = new Date()) {
  const today = localDateKey(now);
  let total = 0, any = false;
  for (const c of conversations || []) {
    for (const m of (c && c.messages) || []) {
      if (!hasCost(m) || !m.ts) continue;
      if (localDateKey(new Date(m.ts)) !== today) continue;
      total += m.cost; any = true;
    }
  }
  return any ? round4(total) : null;
}

const tok = (n) => (Number.isFinite(n) ? n : 0);

/**
 * Costo de toda la conversación: { usd, inputTokens, outputTokens }. usd null si ningún mensaje
 * trae costo. inputTokens suma la entrada nueva y la de cache (escrita y leída): es lo que el
 * modelo leyó, que es lo que pesa en un turno en frío.
 */
export function conversationCost(conv) {
  let usd = 0, any = false, inputTokens = 0, outputTokens = 0;
  for (const m of (conv && conv.messages) || []) {
    if (hasCost(m)) { usd += m.cost; any = true; }
    const u = m && m.usage;
    if (u && typeof u === "object") {
      inputTokens += tok(u.input) + tok(u.cacheCreate) + tok(u.cacheRead);
      outputTokens += tok(u.output);
    }
  }
  return { usd: any ? round4(usd) : null, inputTokens, outputTokens };
}

/** La consulta rápida que queda para el turno siguiente del vivo. */
export const quickPendingItem = (command, text, now = new Date()) => ({ command, text: String(text || ""), at: new Date(now).toISOString() });

/** Guarda un turno local en la conversación (muta c): el mensaje del usuario, la respuesta y, si es consulta rápida, la pendiente. */
export function recordLocalTurn(c, { userMsg, msg, quickPending = null }) {
  c.messages = c.messages || [];
  c.messages.push(userMsg, msg);
  if (c.messages.filter((m) => m.role === "user").length === 1) c.title = oneLine(userMsg.content).slice(0, 48) || c.title;
  if (quickPending) c.quickPending = quickPending;
  return c;
}
