import "./helpers/profile.mjs";
// 5.1 memoria por proyecto: un archivo data/memory/<proyecto>.md con decisiones, gente clave,
// convenciones y qué no repetir. memory.add (con Deshacer), tope de palabras, nombre saneado,
// y el bloque que se inyecta en la reanudación liviana y en las recetas.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, existsSync, readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

process.env.ASISTENTE_DATA = mkdtempSync(path.join(tmpdir(), "asis-memory-"));
const DATA = process.env.ASISTENTE_DATA;
const mem = await import("../lib/memory.mjs");
const { validateAction, applyMemory } = await import("../lib/actions.mjs");
const chat = await import("../lib/chat.mjs");

test("sanitizeProject: sin rutas, sin .. y sin caracteres de Windows; vacío da null", () => {
  assert.equal(mem.sanitizeProject("demo-api"), "demo-api");
  assert.equal(mem.sanitizeProject("  Demo API  "), "Demo API");
  assert.equal(mem.sanitizeProject("../../etc/passwd"), "etc passwd");
  assert.equal(mem.sanitizeProject("a\\b:c*d?e\"f<g>h|i"), "a b c d e f g h i");
  assert.equal(mem.sanitizeProject("..."), null);
  assert.equal(mem.sanitizeProject(""), null);
  assert.equal(mem.sanitizeProject(null), null);
  assert.equal(mem.sanitizeProject("con"), "con_", "nombre reservado de Windows");
  assert.equal(mem.sanitizeProject("x".repeat(200)).length, mem.MEMORY_PROJECT_MAX);
});

test("memoryFile: siempre adentro de data/memory, con .md", () => {
  const dir = path.join(DATA, mem.MEMORY_DIR);
  for (const p of ["demo-api", "../../fuera", "a/b"]) {
    const f = mem.memoryFile(p);
    assert.equal(path.dirname(f), dir, f);
    assert.ok(f.endsWith(".md"));
  }
  assert.equal(mem.memoryFile(".."), null);
});

test("wordCount y appendMemory: agrega una línea; pasado el tope rechaza sin recortar", () => {
  assert.equal(mem.wordCount(""), 0);
  assert.equal(mem.wordCount("- uno dos\n- tres"), 3, "las viñetas no cuentan");
  assert.equal(mem.appendMemory("", "Usamos pnpm"), "- Usamos pnpm\n");
  assert.equal(mem.appendMemory("- Uno\n", "Dos"), "- Uno\n- Dos\n");
  assert.equal(mem.appendMemory("- Uno", "Dos"), "- Uno\n- Dos\n", "suma el salto que falta");
  const almost = "- " + Array.from({ length: mem.MEMORY_MAX_WORDS - 2 }, () => "w").join(" ") + "\n";
  assert.equal(mem.wordCount(mem.appendMemory(almost, "dos palabras")), mem.MEMORY_MAX_WORDS, "justo en el tope entra");
  const full = "- " + Array.from({ length: mem.MEMORY_MAX_WORDS - 1 }, () => "w").join(" ") + "\n";
  assert.throws(() => mem.appendMemory(full, "dos palabras"), (e) => e.code === "MEMORY_FULL" && /llena/.test(e.message) && /Sesiones/.test(e.message));
});

test("validateAction: memory.add necesita project y text; memory.restore es solo interno", () => {
  assert.equal(validateAction({ type: "memory.add", project: "demo-api", text: "Usamos pnpm" }).ok, true);
  assert.equal(validateAction({ type: "memory.add", text: "x" }).ok, false);
  assert.equal(validateAction({ type: "memory.add", project: "..", text: "x" }).ok, false);
  assert.equal(validateAction({ type: "memory.add", project: "demo", text: " " }).ok, false);
  assert.equal(validateAction({ type: "memory.restore", project: "demo", content: "" }).ok, false);
  assert.equal(validateAction({ type: "memory.restore", project: "demo", content: "" }, { internal: true }).ok, true);
});

test("applyMemory: add suma la línea con resumen y deshacer al contenido anterior", () => {
  const r = applyMemory("- Uno\n", { type: "memory.add", project: "demo", text: "Dos" });
  assert.equal(r.content, "- Uno\n- Dos\n");
  assert.match(r.summary, /^Memoria de demo: agregué "Dos"/);
  assert.deepEqual(r.undo, { type: "memory.restore", project: "demo", content: "- Uno\n" });
  const back = applyMemory(r.content, r.undo);
  assert.equal(back.content, "- Uno\n");
  assert.equal(back.undo, null);
});

test("applyAnyAction memory.add: escribe data/memory/<proyecto>.md y su deshacer lo deja como estaba", async () => {
  const r = await chat.applyAnyAction({ type: "memory.add", project: "demo-api", text: "Los PR van contra develop" }, { by: "user" });
  assert.equal(r.ok, true, r.error);
  const file = path.join(DATA, "memory", "demo-api.md");
  assert.equal(readFileSync(file, "utf8"), "- Los PR van contra develop\n");
  const u = await chat.applyAnyAction(r.undo, { by: "user", internal: true });
  assert.equal(u.ok, true, u.error);
  assert.equal(existsSync(file), false, "sin memoria previa, el deshacer borra el archivo");
});

test("applyAnyAction memory.add: el proyecto se busca sin mayúsculas contra el archivo que ya existe", async () => {
  mkdirSync(path.join(DATA, "memory"), { recursive: true });
  writeFileSync(path.join(DATA, "memory", "Demo-Web.md"), "- Primero\n");
  const r = await chat.applyAnyAction({ type: "memory.add", project: "demo-web", text: "Segundo" }, { by: "user" });
  assert.equal(r.ok, true, r.error);
  assert.equal(readFileSync(path.join(DATA, "memory", "Demo-Web.md"), "utf8"), "- Primero\n- Segundo\n");
  assert.match(r.summary, /Memoria de Demo-Web/);
});

test("applyAnyAction memory.add: con la memoria llena no escribe y dice que se edita en Sesiones", async () => {
  const full = "- " + Array.from({ length: mem.MEMORY_MAX_WORDS }, () => "w").join(" ") + "\n";
  await mem.writeMemory("llena", full);
  const r = await chat.applyAnyAction({ type: "memory.add", project: "llena", text: "una más" }, { by: "user", log: () => {} });
  assert.equal(r.ok, false);
  assert.match(r.error, /memoria de llena está llena/i);
  assert.equal(await mem.readMemory("llena"), full);
});

test("applyAnyAction: lo que no es memory.* sigue por applyAction", async () => {
  const r = await chat.applyAnyAction({ type: "note.add", text: "Idea suelta" }, { by: "user" });
  assert.equal(r.ok, true, r.error);
  assert.equal(r.type, "note.add");
});

test("readMemory, writeMemory y listMemoryProjects", async () => {
  await mem.writeMemory("lista-uno", "- algo\n");
  assert.equal(await mem.readMemory("lista-uno"), "- algo\n");
  assert.equal(mem.readMemorySync("LISTA-UNO"), "- algo\n", "sin mayúsculas");
  assert.equal(await mem.readMemory("no-existe"), "");
  assert.ok(mem.listMemoryProjects().includes("lista-uno"));
  await mem.writeMemory("lista-uno", "  ");
  assert.equal(existsSync(path.join(DATA, "memory", "lista-uno.md")), false, "vacía se borra");
});

test("conversationProject: el último proyecto con memoria que aparece en la conversación", () => {
  const projects = ["demo-api", "demo-web"];
  const conv = { messages: [
    { role: "user", content: "mirá demo-web" },
    { role: "agent", project: "demo-api", content: "listo" },
    { role: "assistant", content: "ok" },
  ] };
  assert.equal(mem.conversationProject(conv, projects), "demo-api", "el más reciente gana");
  assert.equal(mem.conversationProject({ messages: [{ role: "user", content: "algo de DEMO-WEB hoy" }] }, projects), "demo-web");
  assert.equal(mem.conversationProject({ messages: [{ role: "user", content: "demo-webapp" }] }, projects), null, "palabra entera");
  assert.equal(mem.conversationProject({ messages: [] }, projects), null);
});

test("memoryPromptBlock: el bloque con el proyecto; sin memoria, vacío", () => {
  assert.equal(mem.memoryPromptBlock("demo", ""), "");
  const b = mem.memoryPromptBlock("demo", "- Usamos pnpm\n");
  assert.match(b, /^\[Memoria del proyecto demo/);
  assert.match(b, /- Usamos pnpm/);
  assert.match(b, /\]$/);
});
