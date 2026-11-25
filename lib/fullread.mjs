// "Leer completo": UNA llamada a Claude con contexto liviano (como los syncs) para
// traer el texto entero de un mensaje de Teams cuyo toast vino recortado.
import { buildSyncArgs, runClaude } from "./claude.mjs";
import { localTime, localDateKey } from "./time.mjs";
import { getProfile } from "./profile.mjs";

const M365 = "mcp__claude_ai_Microsoft_365__";
const P = getProfile();
const WORKSPACE = P.workspace.cwd;

export const FULLREAD_SCHEMA = {
  type: "object",
  required: ["found", "text"],
  properties: {
    found: { type: "boolean" },
    text: { type: "string", description: "Texto completo del mensaje, tal cual" },
    sender: { type: "string" },
    chat: { type: "string" },
    link: { type: ["string", "null"] },
  },
};

export const fullReadTools = () => [`${M365}chat_message_search`, `${M365}read_resource`];

export function fullReadPrompt(nov) {
  const at = new Date(nov.at || Date.now());
  return [
    `Tarea: leer completo UN mensaje de Teams que le llegó a ${P.user.name} y cuya notificación vino recortada.`,
    `Notificación: título "${nov.title}", texto "${nov.body}".`,
    `Remitente: ${nov.sender || "(ver título)"}${nov.chat ? `, chat: ${nov.chat}` : ", chat directo"}. Llegó ${at.toISOString()} (${localDateKey(at)} ${localTime(at)} ${P.locale.tzLabel}).`,
    `1. Cargá con ToolSearch: select:${M365}chat_message_search,${M365}read_resource`,
    "2. Buscá con chat_message_search ese mensaje por remitente y por la hora (unos minutos antes y después). Si hay varios, quedate con el que coincide con el texto de la notificación.",
    "3. Leelo con read_resource y devolvé con StructuredOutput: found, text (el texto completo, sin resumir), sender, chat y link (URL web del mensaje o null). Si no lo encontrás, found false y text vacío.",
    "No mandes mensajes ni respondas nada. Sin guiones largos.",
  ].join("\n");
}

/** Corre el pedido. Devuelve { ok, found, text, sender, chat, link, cost, usage, ms, error }. */
export async function runFullRead(nov, { model = "sonnet", timeoutMs = 4 * 60 * 1000 } = {}) {
  const t0 = Date.now();
  const run = runClaude({
    args: buildSyncArgs({ schema: FULLREAD_SCHEMA, tools: fullReadTools(), model, systemPrompt: `Sos un proceso automático del ${P.app.name}. Solo leés Teams y devolvés datos. Nunca mandás nada.` }),
    prompt: fullReadPrompt(nov), cwd: WORKSPACE, timeoutMs,
  });
  try {
    const res = await run.promise;
    const base = { ms: Date.now() - t0, cost: res.result ? res.result.cost : undefined, usage: res.result ? res.result.usage : undefined };
    if (res.limited) return { ...base, ok: false, error: "Claude Code se quedó sin uso disponible." };
    if (!res.result || !res.result.ok || !res.result.structured) return { ...base, ok: false, error: `No pude leerlo (código ${res.code}).` };
    const s = res.result.structured;
    return { ...base, ok: true, found: Boolean(s.found), text: String(s.text || ""), sender: s.sender || null, chat: s.chat || null, link: s.link || null };
  } catch (e) {
    return { ok: false, error: String(e.message || e), ms: Date.now() - t0 };
  }
}
