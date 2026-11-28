// 5.1 memoria por proyecto: un archivo data/memory/<proyecto>.md con decisiones, gente clave,
// convenciones y qué no repetir. La escribe el asistente (memory.add, con Deshacer) o el usuario
// ("acordate de que en <proyecto> ...") y se edita entera en Sesiones. Va en la reanudación
// liviana (solo la del proyecto de esa conversación) y en las recetas.
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { mkdir, readFile, rename, unlink, writeFile } from "node:fs/promises";
import path from "node:path";
import { dataPath } from "./store.mjs";

export const MEMORY_DIR = "memory";
// Tope por proyecto: pasado esto memory.add rechaza (no recorta) y se edita a mano en Sesiones.
export const MEMORY_MAX_WORDS = 1500;
export const MEMORY_PROJECT_MAX = 60;
export const MEMORY_TEXT_MAX = 500;

const RESERVED = /^(con|prn|aux|nul|com\d|lpt\d)$/i;

/** Nombre de proyecto apto para archivo: sin rutas, sin "..", sin caracteres de Windows. null si queda vacío. */
export function sanitizeProject(name) {
  let s = String(name ?? "")
    .replace(/[\\/:*?"<>|\u0000-\u001f]/g, " ")
    .replace(/\.{2,}/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .replace(/^[.\s]+|[.\s]+$/g, "");
  if (!s) return null;
  if (s.length > MEMORY_PROJECT_MAX) s = s.slice(0, MEMORY_PROJECT_MAX).trimEnd();
  return RESERVED.test(s) ? `${s}_` : s;
}

const dir = () => dataPath(MEMORY_DIR);

/** Ruta del archivo de memoria del proyecto (siempre adentro de data/memory), o null si el nombre no sirve. */
export function memoryFile(project) {
  const p = sanitizeProject(project);
  return p ? path.join(dir(), `${p}.md`) : null;
}

/** Palabras de verdad: los guiones de las viñetas no cuentan. */
export const wordCount = (text) => String(text || "").split(/\s+/).filter((w) => /[\p{L}\p{N}]/u.test(w)).length;

/** Error de memoria llena: no se recorta en silencio. */
export function memoryFullError(project, words) {
  return Object.assign(new Error(`La memoria de ${project} está llena (${words} de ${MEMORY_MAX_WORDS} palabras): editala en Sesiones, botón Memoria.`), { code: "MEMORY_FULL", status: 400 });
}

/** Suma "- text" al final. Tira MEMORY_FULL si pasaría el tope. */
export function appendMemory(current, text, project = "este proyecto") {
  const cur = String(current || "");
  const line = `- ${String(text).replace(/\s+/g, " ").trim()}\n`;
  const next = (cur && !cur.endsWith("\n") ? `${cur}\n` : cur) + line;
  const words = wordCount(next);
  if (words > MEMORY_MAX_WORDS) throw memoryFullError(project, wordCount(cur));
  return next;
}

/** Proyectos con memoria (los nombres de los archivos, sin .md). */
export function listMemoryProjects() {
  try {
    return readdirSync(dir()).filter((f) => f.toLowerCase().endsWith(".md")).map((f) => f.slice(0, -3));
  } catch {
    return [];
  }
}

/** El nombre con el que ya existe el archivo (sin mirar mayúsculas), o el saneado. null si no sirve. */
export function resolveMemoryProject(project) {
  const p = sanitizeProject(project);
  if (!p) return null;
  return listMemoryProjects().find((x) => x.toLowerCase() === p.toLowerCase()) || p;
}

/** La memoria del proyecto, o "" si no hay. Sincrónica: la usa la reanudación liviana. */
export function readMemorySync(project) {
  const name = resolveMemoryProject(project);
  const f = name && memoryFile(name);
  if (!f || !existsSync(f)) return "";
  try { return readFileSync(f, "utf8"); } catch { return ""; }
}

export async function readMemory(project) {
  const name = resolveMemoryProject(project);
  const f = name && memoryFile(name);
  if (!f || !existsSync(f)) return "";
  return readFile(f, "utf8");
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** Guarda la memoria entera (tmp y rename). Vacía borra el archivo. */
export async function writeMemory(project, content) {
  const name = resolveMemoryProject(project);
  const f = name && memoryFile(name);
  if (!f) throw Object.assign(new Error("Nombre de proyecto inválido."), { status: 400 });
  const text = String(content ?? "");
  if (!text.trim()) {
    try { await unlink(f); } catch { /* no estaba */ }
    return name;
  }
  await mkdir(dir(), { recursive: true });
  const tmp = `${f}.${process.pid}.${Date.now()}.tmp`;
  await writeFile(tmp, text, "utf8");
  for (let i = 0; ; i++) {
    try { await rename(tmp, f); break; } catch (e) {
      if (i >= 5 || !["EPERM", "EBUSY", "EACCES"].includes(e.code)) throw e;
      await sleep(50 * (i + 1));
    }
  }
  return name;
}

const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const mentions = (text, project) => new RegExp(`(^|[^\\p{L}\\p{N}_-])${escapeRe(project)}($|[^\\p{L}\\p{N}_-])`, "iu").test(String(text || ""));

/**
 * El proyecto del que se habla en la conversación, entre los que tienen memoria: el del mensaje
 * más reciente que lo nombra (las respuestas de sesiones traen project; los demás, por el texto).
 */
export function conversationProject(conv, projects = listMemoryProjects()) {
  const list = (projects || []).filter(Boolean);
  if (!list.length) return null;
  const msgs = (conv && conv.messages) || [];
  for (let i = msgs.length - 1; i >= 0; i--) {
    const m = msgs[i] || {};
    if (m.project) {
      const hit = list.find((p) => p.toLowerCase() === String(m.project).toLowerCase());
      if (hit) return hit;
    }
    const hit = list.find((p) => mentions(m.content, p));
    if (hit) return hit;
  }
  return null;
}

/** El bloque para el prompt; "" sin memoria. */
export function memoryPromptBlock(project, text) {
  const t = String(text || "").trim();
  if (!t) return "";
  return `[Memoria del proyecto ${project} (decisiones, gente clave, convenciones y qué no repetir):\n${t}]`;
}

/** Los ítems de la memoria para la pestaña: una fila por línea con texto, sin la viñeta; line es la original. */
export function memoryItems(text) {
  return String(text || "").split(/\r?\n/).filter((l) => l.trim()).map((l) => ({ text: l.replace(/^\s*[-*]\s+/, "").trim(), line: l.replace(/\s+$/, "") }));
}

/** Saca la primera línea igual a `line`. { text, removed }; si no estaba, el texto queda como venía. */
export function removeMemoryLine(text, line) {
  const target = String(line || "").replace(/\s+$/, "");
  if (!target.trim()) return { text: String(text || ""), removed: false };
  const parts = String(text || "").split(/\r?\n/);
  const i = parts.findIndex((l) => l.replace(/\s+$/, "") === target);
  if (i < 0) return { text: String(text || ""), removed: false };
  parts.splice(i, 1);
  const rest = parts.filter((l) => l.trim());
  return { text: rest.length ? `${rest.join("\n")}\n` : "", removed: true };
}
