// Router del mensaje del usuario, antes de gastar un turno del vivo. Puro (testeable).
// - terminal: comandos interactivos de Claude Code (login, permisos...) que en claude -p no
//   sirven; se abren en una consola aparte.
// - local: /estado y la despedida, se contestan en Node sin Claude. /receta también (3.4): lista o
//   pide lo que falta acá; si la receta está completa, el server la manda como un "Pedile a".
// - quick: /teams y /hoy, un one-shot barato de sonnet sin el vivo. También "reservame foco ..." y
//   "proponele a X tres horarios" (4.3, lib/slots.mjs): una llamada corta al conector, sin el vivo.
// - chat: todo lo demás, como siempre (skills, /model X, "/mcp reconnect x"...).
import { getProfile } from "./profile.mjs";
import { parseFocusRequest, parseProposeRequest } from "./slots.mjs";

const USER = getProfile().user.displayName;

const TERMINAL_COMMANDS = new Set(["login", "logout", "design-login", "permissions", "doctor", "terminal-setup", "ide", "status", "resume", "hooks", "agents", "memory", "plugin"]);
// Estos van a la terminal solo pelados: con argumentos ("/mcp reconnect x") sirven en el chat.
const TERMINAL_BARE_ONLY = new Set(["mcp", "config"]);
const LOCAL_COMMANDS = new Set(["estado"]);
const QUICK_COMMANDS = new Set(["teams", "hoy"]);

/** Minúsculas, sin acentos, espacios colapsados y sin signos de puntuación al principio ni al final. */
export function normalizeFarewell(text) {
  return String(text || "")
    .toLowerCase()
    .normalize("NFD").replace(/\p{M}/gu, "")
    .replace(/\s+/g, " ").trim()
    .replace(/^[¡¿\s]+/, "")
    .replace(/[\s.!?,;:…]+$/, "");
}

const FAREWELLS = new Set(["hasta mañana", "chau", "nos vemos mañana", "buenas noches"].map(normalizeFarewell));

/** { kind: "terminal"|"local"|"quick"|"chat", command?, args? }. El de terminal lleva el texto tal cual (sin espacios de los bordes); /receta, sus argumentos; foco y horarios, lo que se entendió del pedido. */
export function routeMessage(text) {
  const raw = String(text || "").trim();
  const m = /^\/([A-Za-z][\w:-]*)(?:\s+([\s\S]*))?$/.exec(raw);
  if (m) {
    const name = m[1].toLowerCase();
    const bare = !String(m[2] || "").trim();
    if (TERMINAL_COMMANDS.has(name) || (bare && TERMINAL_BARE_ONLY.has(name))) return { kind: "terminal", command: raw };
    if (bare && LOCAL_COMMANDS.has(name)) return { kind: "local", command: name };
    if (name === "receta") return { kind: "local", command: "receta", args: String(m[2] || "").trim() };
    if (bare && QUICK_COMMANDS.has(name)) return { kind: "quick", command: name };
    return { kind: "chat" };
  }
  if (raw && FAREWELLS.has(normalizeFarewell(raw))) return { kind: "local", command: "farewell" };
  const focus = parseFocusRequest(raw);
  if (focus) return { kind: "quick", command: "foco", args: focus };
  const propose = parseProposeRequest(raw);
  if (propose) return { kind: "quick", command: "horarios", args: propose };
  return { kind: "chat" };
}

export const QUICK_TTL_MS = 10 * 60 * 1000;
export const QUICK_MAX_CHARS = 600;

/**
 * Línea de contexto para el turno siguiente del vivo con la última consulta rápida, o null si
 * no hay, ya se usó, venció (más de 10 minutos) o tiene fecha futura. Nunca pasa de 600 caracteres.
 */
export function quickPendingFor(now, pending) {
  if (!pending || pending.consumed) return null;
  const text = String(pending.text || "").replace(/\s+/g, " ").trim();
  if (!text) return null;
  const age = new Date(now).getTime() - new Date(pending.at).getTime();
  if (!Number.isFinite(age) || age < 0 || age > QUICK_TTL_MS) return null;
  const head = `[Consulta rápida (/${pending.command}) de hace ${Math.round(age / 60000)} min, por si ${USER} sigue el tema: `;
  const room = QUICK_MAX_CHARS - head.length - 1;
  const body = text.length > room ? text.slice(0, room - 3).trimEnd() + "..." : text;
  return `${head}${body}]`;
}
