// Router del mensaje del usuario, antes de gastar un turno del vivo. Puro (testeable).
// - terminal: comandos interactivos de Claude Code (login, permisos...) que en claude -p no
//   sirven; se abren en una consola aparte.
// - local: /estado y la despedida, se contestan en Node sin Claude. /receta también (3.4): lista o
//   pide lo que falta acá; si la receta está completa, el server la manda como un "Pedile a".
//   También la captura rápida (5.3: "nota: ...", "plan: ...") y "acordate de que en <proyecto> ..."
//   (5.1, memoria del proyecto): el server los guarda como acciones, con Deshacer.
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

// 5.3 captura rápida sin Claude: "nota: ..." es una nota de mejora (note.add) y "plan: ..." un item
// del plan de hoy (plan.add). Solo al principio del mensaje y con los dos puntos.
const CAPTURE_RE = /^(nota|plan)\s*:\s*([\s\S]*)$/i;
function parseCapture(raw) {
  const m = CAPTURE_RE.exec(raw);
  const text = m ? m[2].replace(/\s+/g, " ").trim() : "";
  return text ? { command: m[1].toLowerCase(), text } : null;
}

// 5.1 "acordate de que en <proyecto> ..." (y "recordá que en ..."). El proyecto es la primera palabra,
// o lo que va hasta ":" o "," si el nombre tiene espacios. Sin "en <proyecto>" sigue al chat.
const MEMORY_RE = /^(?:acord[aá]te|acu[eé]rdate|record[aá]|recu[eé]rda)\s+(?:de\s+)?que\s+en\s+([\s\S]+)$/i;
// "en la reunión", "en este caso": no es un proyecto.
const NOT_PROJECT = new Set(["el", "la", "los", "las", "un", "una", "unos", "unas", "este", "esta", "ese", "esa", "aquel", "aquella", "mi", "tu", "su", "lo", "cuanto", "cuánto", "general", "serio"]);
// Un nombre de proyecto con espacios llega hasta ":" o ",", con 3 palabras como mucho (si no, la coma es del texto).
const MEMORY_PROJECT_WORDS = 3;
function parseMemoryRequest(raw) {
  const m = MEMORY_RE.exec(raw);
  if (!m) return null;
  const rest = m[1].trim();
  const cut = rest.search(/[:,]/);
  const before = cut > 0 ? rest.slice(0, cut).trim().split(/\s+/) : [];
  let project, text;
  if (before.length && before.length <= MEMORY_PROJECT_WORDS) { project = rest.slice(0, cut); text = rest.slice(cut + 1); }
  else { const sp = rest.search(/\s/); if (sp < 0) return null; project = rest.slice(0, sp); text = rest.slice(sp + 1); }
  project = project.replace(/\s+/g, " ").trim();
  text = text.replace(/\s+/g, " ").trim();
  if (!project || !text || NOT_PROJECT.has(project.split(" ")[0].toLowerCase())) return null;
  return { project, text };
}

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
  const capture = parseCapture(raw);
  if (capture) return { kind: "local", command: capture.command, args: { text: capture.text } };
  const memory = parseMemoryRequest(raw);
  if (memory) return { kind: "local", command: "memoria", args: memory };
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
