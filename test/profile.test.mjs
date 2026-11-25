import "./helpers/profile.mjs";
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { deepMerge, loadProfile, deriveProfile, mentionRegex, utcOffsetLabel, publicProfile, profileFile, EXAMPLE_FILE } from "../lib/profile.mjs";

const tmp = () => mkdtempSync(path.join(os.tmpdir(), "asistente-perfil-"));
const write = (dir, name, obj) => { const f = path.join(dir, name); writeFileSync(f, typeof obj === "string" ? obj : JSON.stringify(obj)); return f; };
const silent = () => { const logs = []; return { logs, log: (m) => logs.push(m) }; };

test("deepMerge: mezcla objetos por clave; listas y valores sueltos se reemplazan", () => {
  const base = { a: { x: 1, y: [1, 2] }, b: "uno", c: null };
  const out = deepMerge(base, { a: { y: [3] }, b: "dos", c: { z: 1 } });
  assert.deepEqual(out, { a: { x: 1, y: [3] }, b: "dos", c: { z: 1 } });
  assert.deepEqual(base, { a: { x: 1, y: [1, 2] }, b: "uno", c: null }, "no muta la base");
});

test("loadProfile: sin profile.json usa el example y avisa", () => {
  const dir = tmp();
  const example = write(dir, "example.json", { app: { name: "Asistente" }, user: { displayName: "Usuario" } });
  const { logs, log } = silent();
  const { profile, source } = loadProfile({ file: path.join(dir, "profile.json"), exampleFile: example, root: dir, log });
  assert.equal(source, example);
  assert.equal(profile.app.name, "Asistente");
  assert.equal(profile.user.displayName, "Usuario");
  assert.equal(logs.length, 1);
  assert.match(logs[0], /no existe/);
});

test("loadProfile: JSON roto también cae al example", () => {
  const dir = tmp();
  const example = write(dir, "example.json", { app: { name: "Asistente" } });
  const { logs, log } = silent();
  const { profile } = loadProfile({ file: write(dir, "profile.json", "{ roto"), exampleFile: example, root: dir, log });
  assert.equal(profile.app.name, "Asistente");
  assert.equal(logs.length, 1);
});

test("loadProfile: el perfil se mezcla sobre el example (las claves que faltan quedan del example)", () => {
  const dir = tmp();
  const example = write(dir, "example.json", { app: { name: "Asistente", sessionBase: "asistente" }, user: { displayName: "Usuario", honorific: "" }, routine: { enabled: false, group: "asistente" } });
  const file = write(dir, "profile.json", { app: { name: "Asistente Acme" }, user: { displayName: "Ana" }, routine: { enabled: true } });
  const { logs, log } = silent();
  const { profile, source } = loadProfile({ file, exampleFile: example, root: dir, log });
  assert.equal(source, file);
  assert.equal(logs.length, 0);
  assert.equal(profile.app.name, "Asistente Acme");
  assert.equal(profile.app.sessionBase, "asistente");
  assert.equal(profile.user.displayName, "Ana");
  assert.equal(profile.routine.enabled, true);
  assert.equal(profile.routine.group, "asistente");
});

test("profileFile: ASISTENTE_PROFILE manda sobre ROOT/profile.json", () => {
  assert.equal(profileFile({ ASISTENTE_PROFILE: "C:/otro/perfil.json" }, "C:/app"), path.resolve("C:/otro/perfil.json"));
  assert.equal(profileFile({}, "C:/app"), path.join("C:/app", "profile.json"));
});

test("deriveProfile: vacío da los valores por defecto (cwd padre de ROOT, roots [cwd], prefijo del nombre de la carpeta)", () => {
  const root = path.resolve("C:/ws/acme/asistente");
  const p = deriveProfile({}, root);
  assert.equal(p.workspace.cwd, path.resolve("C:/ws/acme"));
  assert.deepEqual([...p.workspace.roots], [path.resolve("C:/ws/acme").replace(/\\/g, "/")]);
  assert.equal(p.workspace.sessionPrefix, "acme-");
  assert.equal(p.projects.root, "acme");
  assert.equal(p.app.name, "Lunatic");
  assert.equal(p.app.sessionBase, "lunatic");
  assert.equal(p.user.displayName, "Usuario");
  assert.equal(p.user.name, "Usuario");
  assert.equal(p.locale.timezone, Intl.DateTimeFormat().resolvedOptions().timeZone);
  assert.equal(p.routine.enabled, false);
});

test("deriveProfile: roots nunca queda vacía y la zona inválida cae a la del sistema", () => {
  const p = deriveProfile({ workspace: { cwd: "C:/ws/acme", roots: ["", "  "] }, locale: { timezone: "Marte/Olympus" } }, "C:/x/y");
  assert.equal(p.workspace.roots.length, 1);
  assert.equal(p.locale.timezone, Intl.DateTimeFormat().resolvedOptions().timeZone);
});

test("deriveProfile: valores explícitos, nombre del proyecto raíz y stateFile con ~", () => {
  const p = deriveProfile({
    user: { displayName: "Ana", fullName: "Ana Torres", mentionAliases: ["Ana", "Ani"] },
    locale: { timezone: "America/Argentina/Buenos_Aires" },
    workspace: { cwd: "C:/ws/acme", sessionPrefix: "x-" },
    projects: { names: { Acme: "Acme SA" } },
    teams: { importantGroups: ["Kiosko", { name: "Kiosko Testing", match: "contiene" }, { name: "" }] },
    routine: { enabled: true, stateFile: "~/.claude/acme-day/state.json" },
  }, "C:/x/y");
  assert.equal(p.user.name, "Ana Torres");
  assert.equal(p.workspace.sessionPrefix, "x-");
  assert.equal(p.projects.root, "Acme SA");
  assert.deepEqual(p.teams.importantGroups.map((g) => ({ ...g })), [{ name: "Kiosko", match: "exacta" }, { name: "Kiosko Testing", match: "contiene" }]);
  assert.equal(p.routine.stateFile, path.join(os.homedir(), ".claude", "acme-day", "state.json"));
  assert.equal(p.locale.timezone, "America/Argentina/Buenos_Aires");
});

test("mentionRegex: alias como palabra completa, nombre completo y frases genéricas", () => {
  const re = mentionRegex(["Ana", "Ani"], "Ana Torres");
  for (const s of ["@Ana revisá esto", "@ ani fijate", "hola Ana  Torres", "Juan mentioned you", "te mencionó Juan"]) assert.ok(re.test(s), s);
  for (const s of ["@Anabel", "@Anita", "Ana sola sin arroba"]) assert.ok(!re.test(s), s);
  const generic = mentionRegex([], "");
  assert.ok(generic.test("te nombró Juan"));
  assert.ok(!generic.test("@Ana"));
});

test("utcOffsetLabel: Buenos Aires es UTC-3 y UTC queda UTC", () => {
  assert.equal(utcOffsetLabel("America/Argentina/Buenos_Aires", new Date("2026-11-25T12:00:00Z")), "UTC-3");
  assert.equal(utcOffsetLabel("UTC"), "UTC");
});

test("publicProfile: solo lo que la UI necesita", () => {
  const p = deriveProfile({ app: { name: "Asistente Acme" }, user: { displayName: "Ana", fullName: "Ana Torres" }, workspace: { cwd: "C:/ws/acme", sessionPrefix: "acme-" }, routine: { enabled: true, doneCommand: "secreto" } }, "C:/x/y");
  assert.deepEqual(Object.keys(publicProfile(p)).sort(), ["appName", "displayName", "htmlLang", "rootProject", "sessionPrefix", "timezone", "tzLabel"]);
  assert.equal(publicProfile(p).appName, "Asistente Acme");
});

test("profile.example.json es genérico y carga sin datos personales", () => {
  const { logs, log } = silent();
  const { profile } = loadProfile({ file: EXAMPLE_FILE, log });
  assert.equal(logs.length, 0);
  assert.equal(profile.app.name, "Lunatic");
  assert.equal(profile.user.fullName, "");
  assert.equal(profile.user.honorific, "");
  assert.equal(profile.routine.enabled, false);
  assert.equal(profile.teams.importantPeople.length, 0);
});
