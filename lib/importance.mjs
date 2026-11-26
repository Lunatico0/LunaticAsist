// Qué novedades son importantes para el usuario (lógica pura).
// Importantes siempre: chats directos (1:1), menciones, todo lo de calendario y los
// grupos de la lista (editable en Ajustes). El resto de los grupos se lista como "no
// importante" y no pide nada.
//
// Formato de los toasts de Teams (nuevo): no llegó ninguno real a la base mientras se
// armó esto, así que el parser acepta las formas conocidas y tolera variantes:
//   1:1          título = remitente, texto = mensaje
//   grupo        título = nombre del chat, texto = "Remitente: mensaje"
//   grupo        título = "Remitente in Chat" (o "en"), texto = mensaje
import { localDateKey } from "./time.mjs";
import { getProfile } from "./profile.mjs";

// Grupos: coincidencia exacta normalizada por defecto ("Ventas" no se come a "Ventas
// Marketing"); "contiene" se elige por grupo. Los de arranque salen del perfil (teams).
// teams.excludedGroups: grupos ruidosos que la migración saca de la lista (siguen avisando
// si te mencionan o escribe una persona importante).
const TEAMS = getProfile().teams;
export const DEFAULT_IMPORTANT_GROUPS = TEAMS.importantGroups;
export const DEFAULT_IMPORTANT_PEOPLE = TEAMS.importantPeople;
const EXCLUDED_GROUPS = TEAMS.excludedGroups;
const MATCH_KINDS = ["exacta", "contiene"];

const NAME = "[A-ZÁÉÍÓÚÑÜ][\\p{L}'.-]+(?: [A-ZÁÉÍÓÚÑÜ][\\p{L}'.-]+){1,3}";
const PREFIX_RE = new RegExp(`^(${NAME}):\\s+([\\s\\S]*)$`, "u");
const IN_RE = new RegExp(`^(${NAME}) (?:in|en) (.+)$`, "u");
// Menciones: frases genéricas, "@alias" y el nombre completo del perfil.
const MENTION_RE = getProfile().mentionRe;

export function parseTeamsToast(title, body) {
  const t = String(title || "").trim(), b = String(body || "").trim();
  const inMatch = IN_RE.exec(t);
  if (inMatch) return { sender: inMatch[1], chat: inMatch[2].trim(), text: b, group: true };
  const pre = PREFIX_RE.exec(b);
  if (pre && pre[1] !== t) return { sender: pre[1], chat: t, text: pre[2].trim(), group: true };
  return { sender: t, chat: null, text: b, group: false };
}

/** minúsculas, sin tildes y con espacios simples */
export const norm = (s) => String(s ?? "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/\s+/g, " ").trim();
const asGroup = (g) => (typeof g === "string" ? { name: g, match: "exacta" } : g);

export function matchGroup(chat, groups) {
  const c = norm(chat);
  if (!c) return false;
  return (groups || []).map(asGroup).some((g) => g && g.name && (g.match === "contiene" ? c.includes(norm(g.name)) : c === norm(g.name)));
}

/** La persona aparece en el nombre del remitente como palabras completas. */
export function matchPerson(sender, people) {
  const s = ` ${norm(sender).replace(/[^\p{L}\p{N}]+/gu, " ")} `;
  return (people || []).some((p) => {
    const q = norm(p).replace(/[^\p{L}\p{N}]+/gu, " ").trim();
    return q && s.includes(` ${q} `);
  });
}

/**
 * { important, reason: "directo"|"mención"|"calendario"|"persona"|"grupo"|null, sender, chat, text }
 * opts: { groups, people } (o, como antes, solo la lista de grupos).
 */
export function classifyImportance(nov, opts = {}) {
  const groups = Array.isArray(opts) ? opts : opts.groups || DEFAULT_IMPORTANT_GROUPS;
  const people = Array.isArray(opts) ? DEFAULT_IMPORTANT_PEOPLE : opts.people || DEFAULT_IMPORTANT_PEOPLE;
  // Los banners de Teams (UI Automation) ya vienen con remitente y chat separados.
  const p = nov.via === "banner"
    ? { sender: nov.sender || nov.title, chat: nov.chat || null, text: nov.body || "", group: Boolean(nov.chat) }
    : parseTeamsToast(nov.title, nov.body);
  const base = { sender: p.sender, chat: p.chat, text: p.text };
  if (nov.kind === "test") return { important: false, reason: "prueba", ...base };
  if (nov.source !== "teams" && nov.source !== "outlook") return { important: false, reason: null, ...base };
  if (nov.kind === "calendar") return { important: true, reason: "calendario", ...base };
  if (MENTION_RE.test(`${nov.title}\n${nov.body}`)) return { important: true, reason: "mención", ...base };
  if (nov.source === "outlook") return { important: true, reason: "directo", ...base };
  if (!p.group) return { important: true, reason: "directo", ...base };
  if (matchPerson(p.sender, people)) return { important: true, reason: "persona", ...base };
  if (matchGroup(p.chat, groups)) return { important: true, reason: "grupo", ...base };
  return { important: false, reason: null, ...base };
}

/**
 * Por qué un mail de Outlook entra a Te necesitan (2.2): "persona" (una persona importante, las
 * mismas de Teams), "directo" (lo escribió una persona a vos, no un envío automático) o
 * "respuesta" (te pide una respuesta). null: se descarta. direct y asksReply los marca el sync.
 */
export function classifyMail(mail, people = DEFAULT_IMPORTANT_PEOPLE) {
  if (!mail) return null;
  if (matchPerson(mail.from, people)) return "persona";
  if (mail.direct === true) return "directo";
  if (mail.asksReply === true) return "respuesta";
  return null;
}

const GENERIC_RE = /^(.{0,60}\s)?(sent (a|an) (message|image|file|attachment|photo|gif|sticker|video|voice message)|envi[oó] (un|una) (mensaje|imagen|archivo|adjunto|foto|gif|sticker|video|audio)|te envi[oó] (un|una) [\p{L} ]+|\(image\)|\(imagen\)|imagen|image|archivo adjunto|attachment)\.?$/iu;

/** ¿El texto del toast viene recortado, vacío o genérico? */
export function isTruncated(text) {
  const s = String(text || "").trim();
  if (!s) return true;
  if (/(\.\.\.|…)$/.test(s)) return true;
  return GENERIC_RE.test(s);
}

/** Grupos limpios [{ name, match }] (textos u objetos). null si no es válida. */
export function normalizeGroups(list) {
  if (!Array.isArray(list)) return null;
  const out = [], seen = new Set();
  for (const raw of list) {
    if (raw === null || raw === undefined) continue;
    const g = typeof raw === "string" ? { name: raw } : raw;
    if (typeof g !== "object") return null;
    const name = String(g.name ?? "").replace(/\s+/g, " ").trim();
    const match = g.match === undefined ? "exacta" : g.match;
    if (!MATCH_KINDS.includes(match)) return null;
    if (!name || name.length > 120 || seen.has(norm(name))) continue;
    seen.add(norm(name));
    out.push({ name, match });
  }
  return out.length > 50 ? null : out;
}

/** Personas limpias (sin vacíos ni duplicados). null si no es válida. */
export function normalizePeople(list) {
  if (!Array.isArray(list)) return null;
  const out = [], seen = new Set();
  for (const raw of list) {
    const s = String(raw ?? "").replace(/\s+/g, " ").trim();
    if (!s || s.length > 120 || seen.has(norm(s))) continue;
    seen.add(norm(s));
    out.push(s);
  }
  return out.length > 50 ? null : out;
}

/**
 * Ajustes de importancia a la forma v4: grupos como objetos (exacta por defecto), sin los
 * grupos excluidos del perfil, y lo que era parte del nombre de una persona importante (como
 * "JD") pasa a la lista de personas.
 */
export function migrateImportance(settings) {
  const s = { ...(settings || {}) };
  if (s.importanceVersion >= 4) return s;
  const people = normalizePeople(s.importantPeople) || [...DEFAULT_IMPORTANT_PEOPLE];
  const groups = [];
  for (const g of Array.isArray(s.importantGroups) ? s.importantGroups : DEFAULT_IMPORTANT_GROUPS) {
    const name = typeof g === "string" ? g : g && g.name;
    if (!name || EXCLUDED_GROUPS.some((x) => norm(x) === norm(name))) continue;
    if (people.some((p) => matchPerson(p, [name]))) { if (!people.some((p) => norm(p) === norm(name))) people.push(name.trim()); continue; }
    groups.push(typeof g === "string" ? { name: g, match: "exacta" } : g);
  }
  return { ...s, importantGroups: normalizeGroups(groups) || [], importantPeople: normalizePeople(people) || [], importanceVersion: 4 };
}

/** ¿Queda cupo hoy para pedir un mensaje completo? quota = { date, count }. */
export function quotaAllows(quota, now, max) {
  if (!(max > 0)) return false;
  const today = localDateKey(now);
  return !quota || quota.date !== today || (quota.count || 0) < max;
}

export function teamsRunningFrom(tasklistOutput) {
  return /ms-teams\.exe/i.test(String(tasklistOutput || ""));
}
