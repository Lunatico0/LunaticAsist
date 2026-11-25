// Perfil del usuario: todo lo personal (nombre, empresa, carpetas, grupos de Teams, rutina)
// vive en profile.json, fuera del código. Se carga una sola vez, sincrónico, al importar.
// Orden: env ASISTENTE_PROFILE, después ROOT/profile.json. Si falta o el JSON está roto, se usa
// profile.example.json (avisando por consola). Siempre se mezcla sobre el example, así un perfil
// viejo o parcial tiene todas las claves.
// Solo importa módulos de Node: lo usan store, time y casi todo lib, y no puede armar un ciclo.
import { readFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

export const PROFILE_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
export const EXAMPLE_FILE = path.join(PROFILE_ROOT, "profile.example.json");

const isObj = (v) => Boolean(v) && typeof v === "object" && !Array.isArray(v);

/** Mezcla over sobre base: los objetos se mezclan por clave; listas y valores sueltos se reemplazan. */
export function deepMerge(base, over) {
  if (!isObj(base)) return over === undefined ? base : over;
  if (!isObj(over)) return over === undefined ? { ...base } : over;
  const out = { ...base };
  for (const [k, v] of Object.entries(over)) {
    if (v === undefined) continue;
    out[k] = isObj(base[k]) && isObj(v) ? deepMerge(base[k], v) : v;
  }
  return out;
}

/** Archivo de perfil a usar: env ASISTENTE_PROFILE o ROOT/profile.json. */
export function profileFile(env = process.env, root = PROFILE_ROOT) {
  return env.ASISTENTE_PROFILE ? path.resolve(env.ASISTENTE_PROFILE) : path.join(root, "profile.json");
}

const str = (v) => (typeof v === "string" ? v.trim() : "");
const strList = (v) => (Array.isArray(v) ? v.map(str).filter(Boolean) : []);
const escRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** La zona sirve si Intl la conoce. */
export function validTimeZone(tz) {
  if (!str(tz)) return false;
  try { new Intl.DateTimeFormat("en-US", { timeZone: tz }); return true; } catch { return false; }
}
const systemTimeZone = () => {
  try { return Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC"; } catch { return "UTC"; }
};

/** "UTC-3" para esa zona en ese momento ("UTC" si no tiene diferencia). */
export function utcOffsetLabel(tz, date = new Date()) {
  try {
    const part = new Intl.DateTimeFormat("en-US", { timeZone: tz, timeZoneName: "shortOffset" }).formatToParts(date).find((p) => p.type === "timeZoneName");
    const v = part ? part.value.replace(/^GMT/, "UTC") : "UTC";
    return /^UTC([+-]0+(:00)?)?$/.test(v) ? "UTC" : v;
  } catch {
    return "UTC";
  }
}

/** Menciones: frases genéricas de Teams, "@alias" (palabra completa) y el nombre completo. */
export function mentionRegex(aliases = [], fullName = "") {
  const parts = ["mentioned you", "te mencion[oó]", "te nombr[oó]"];
  for (const a of strList(aliases)) parts.push(`@\\s*${escRe(a)}(?![\\p{L}\\p{N}])`);
  const full = str(fullName);
  if (full) parts.push(full.split(/\s+/).map(escRe).join("\\s+"));
  return new RegExp(parts.join("|"), "iu");
}

const expandHome = (p) => (p === "~" || /^~[\\/]/.test(p) ? path.join(os.homedir(), p.slice(1)) : p);

/** Perfil completo y con los derivados (cwd, roots, sessionPrefix, timezone, mentionRe, nombres). */
export function deriveProfile(raw, root = PROFILE_ROOT) {
  const r = isObj(raw) ? raw : {};
  const g = (k) => (isObj(r[k]) ? r[k] : {});
  const app = g("app"), user = g("user"), locale = g("locale"), ws = g("workspace"), projects = g("projects"), teams = g("teams"), routine = g("routine"), claude = g("claude");

  const cwd = str(ws.cwd) ? path.resolve(expandHome(str(ws.cwd))) : path.resolve(root, "..");
  const slash = (p) => p.replace(/\\/g, "/");
  const roots = strList(ws.roots).map((p) => slash(expandHome(p)));
  const base = path.basename(cwd);
  const names = isObj(projects.names) ? Object.fromEntries(Object.entries(projects.names).filter(([k, v]) => str(k) && str(v)).map(([k, v]) => [k.toLowerCase(), str(v)])) : {};
  const displayName = str(user.displayName) || "Usuario";
  const fullName = str(user.fullName);
  const aliases = strList(user.mentionAliases);
  const tz = validTimeZone(locale.timezone) ? str(locale.timezone) : systemTimeZone();
  const groups = Array.isArray(teams.importantGroups) ? teams.importantGroups.filter((x) => typeof x === "string" ? str(x) : isObj(x) && str(x.name)) : [];
  const stateFile = str(routine.stateFile);

  return Object.freeze({
    app: Object.freeze({ name: str(app.name) || "Lunatic", sessionBase: str(app.sessionBase) || "lunatic" }),
    user: Object.freeze({
      displayName, fullName, company: str(user.company), mentionAliases: Object.freeze(aliases), honorific: str(user.honorific),
      // Cómo se lo nombra en los prompts: el nombre completo si está, si no el de pila.
      name: fullName || displayName,
    }),
    locale: Object.freeze({
      timezone: tz, tzLabel: str(locale.tzLabel) || "hora local", htmlLang: str(locale.htmlLang) || "es",
      style: str(locale.style) || "español neutro", language: str(locale.language) || "español",
    }),
    workspace: Object.freeze({
      cwd, roots: Object.freeze(roots.length ? roots : [slash(cwd)]),
      sessionPrefix: str(ws.sessionPrefix) || `${base.toLowerCase()}-`,
    }),
    projects: Object.freeze({
      names: Object.freeze(names), groupFolders: Object.freeze(strList(projects.groupFolders)),
      // Proyecto de la carpeta raíz del workspace (ahí corre el asistente).
      root: names[base.toLowerCase()] || base,
    }),
    teams: Object.freeze({
      importantGroups: Object.freeze(groups.map((x) => Object.freeze(typeof x === "string" ? { name: str(x), match: "exacta" } : { ...x, name: str(x.name) }))),
      importantPeople: Object.freeze(strList(teams.importantPeople)),
      excludedGroups: Object.freeze(strList(teams.excludedGroups)),
    }),
    routine: Object.freeze({
      enabled: routine.enabled === true, skill: str(routine.skill),
      // El ~ se resuelve en cada lectura (os.homedir() del momento), no al cargar el perfil.
      get stateFile() { return stateFile ? path.resolve(expandHome(stateFile)) : ""; },
      group: str(routine.group) || "asistente", doneCommand: str(routine.doneCommand), publishDir: str(routine.publishDir),
      publishSessionPath: str(routine.publishSessionPath), extraText: str(routine.extraText),
    }),
    claude: Object.freeze({ extraDeny: Object.freeze(strList(claude.extraDeny)) }),
    mentionRe: mentionRegex(aliases, fullName),
  });
}

const readJsonFile = (file) => JSON.parse(readFileSync(file, "utf8").replace(/^﻿/, ""));

/**
 * Lee el perfil (file) mezclado sobre el example. Si file falta o está roto, avisa con log y
 * queda el example solo. source: el archivo que se usó.
 */
export function loadProfile({ file = profileFile(), exampleFile = EXAMPLE_FILE, root = PROFILE_ROOT, log = console.error } = {}) {
  let example = {};
  try { example = readJsonFile(exampleFile); } catch (e) { log(`perfil: no pude leer ${exampleFile} (${e.message}).`); }
  let own = null;
  try {
    own = readJsonFile(file);
    if (!isObj(own)) throw new Error("no es un objeto JSON");
  } catch (e) {
    own = null;
    log(`perfil: no pude usar ${file} (${e.code === "ENOENT" ? "no existe" : e.message}); uso profile.example.json. Copialo a profile.json y completalo.`);
  }
  const profile = deriveProfile(deepMerge(example, own || {}), root);
  return { profile, source: own ? file : exampleFile };
}

let cached = null;
/** Perfil de esta instancia, cargado una sola vez. */
export function getProfile() {
  if (!cached) cached = loadProfile().profile;
  return cached;
}

/** Lo que la UI necesita del perfil (nada de rutas ni de la rutina). */
export function publicProfile(p = getProfile()) {
  return { appName: p.app.name, displayName: p.user.displayName, tzLabel: p.locale.tzLabel, timezone: p.locale.timezone, sessionPrefix: p.workspace.sessionPrefix, rootProject: p.projects.root, htmlLang: p.locale.htmlLang };
}
