import "./helpers/profile.mjs";
// 3.4 recetas: pedidos guardados con huecos ({pr}, {rama}) que se mandan a una sesión. Puro:
// huecos, filtro por proyecto, el bloque de cómo contestar al final, el archivo inicial y /receta.
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  DEFAULT_RECIPES, validateRecipes, holesOf, recipesFor, fillRecipe, holeDefaults, buildRecipeMessage,
  findRecipe, recipeCommand, recipeForPalette, createRecipeStore,
} from "../lib/recipes.mjs";
import { replyInstruction } from "../lib/agentinbox.mjs";

const R = (o) => ({ id: "r", name: "Receta", projects: "todos", text: "Hacé algo", ...o });

test("recetas iniciales: las cuatro del plan, válidas y para todos los proyectos", () => {
  assert.deepEqual(DEFAULT_RECIPES.recipes.map((r) => r.name), ["Revisá el PR", "Dejalo en staging", "Corré los tests y arreglá lo que falle", "Resumime lo que hiciste hoy"]);
  assert.equal(validateRecipes(DEFAULT_RECIPES).ok, true, validateRecipes(DEFAULT_RECIPES).errors.join(" "));
  assert.ok(DEFAULT_RECIPES.recipes.every((r) => r.projects === "todos"));
  assert.deepEqual(holesOf(DEFAULT_RECIPES.recipes[0].text), ["pr"]);
  assert.deepEqual(holesOf(DEFAULT_RECIPES.recipes[1].text), ["rama"]);
  assert.doesNotMatch(JSON.stringify(DEFAULT_RECIPES), /[\u2013\u2014]/);
});

test("validateRecipes: id, nombre, proyectos y texto; ids únicos", () => {
  const bad = validateRecipes({ version: 1, recipes: [R({ id: "Mal Id" }), R({ id: "a", name: "" }), R({ id: "b", projects: [] }), R({ id: "c", text: "" }), R({ id: "d" }), R({ id: "d" })] });
  assert.equal(bad.ok, false);
  assert.equal(bad.errors.length, 5, bad.errors.join(" | "));
  assert.equal(validateRecipes({ version: 1, recipes: [R({ projects: ["Demo API"] })] }).ok, true);
  assert.equal(validateRecipes(null).ok, false);
});

test("holesOf: los huecos sin repetir, en orden", () => {
  assert.deepEqual(holesOf("PR {pr} en {rama}, de nuevo {pr}"), ["pr", "rama"]);
  assert.deepEqual(holesOf("sin huecos { } ni {1x}"), []);
});

test("fillRecipe: llena los huecos y dice cuáles faltan", () => {
  const r = R({ text: "Revisá el PR {pr} de la rama {rama}." });
  assert.deepEqual(fillRecipe(r, { pr: "12", rama: "feat/x" }), { text: "Revisá el PR 12 de la rama feat/x.", missing: [] });
  assert.deepEqual(fillRecipe(r, { pr: " 12 ", rama: "  " }).missing, ["rama"]);
  assert.deepEqual(fillRecipe(r, {}).missing, ["pr", "rama"]);
});

test("recipesFor: las de todos más las del proyecto, sin mirar mayúsculas ni tildes", () => {
  const list = [R({ id: "a" }), R({ id: "b", projects: ["Demo API"] }), R({ id: "c", projects: ["otra"] })];
  assert.deepEqual(recipesFor(list, "demo api").map((r) => r.id), ["a", "b"]);
  assert.deepEqual(recipesFor(list, null).map((r) => r.id), ["a"]);
  assert.deepEqual(recipesFor(list, "Otrá").map((r) => r.id), ["a", "c"]);
});

test("holeDefaults: rama desde git y PR desde gh de la sesión", () => {
  assert.deepEqual(holeDefaults({ git: { branch: "feat/x" }, gh: { pr: { number: 12 } } }), { rama: "feat/x", pr: "12" });
  assert.deepEqual(holeDefaults({ git: null, gh: null }), {});
});

test("buildRecipeMessage: el texto lleno con el bloque de replyInstruction al final", () => {
  const r = R({ text: "Revisá el PR {pr}." });
  const out = buildRecipeMessage(r, { pr: "12" }, { convId: "c-1", liveName: "asistente-c1" });
  assert.equal(out.missing.length, 0);
  assert.equal(out.text, `Revisá el PR 12.\n${replyInstruction("c-1", "asistente-c1")}`);
  assert.ok(out.text.endsWith(replyInstruction("c-1", "asistente-c1")));
  assert.deepEqual(buildRecipeMessage(r, {}, { convId: "c-1" }).missing, ["pr"]);
});

test("buildRecipeMessage con memoria (5.1): la memoria del proyecto va entre el pedido y cómo contestar", () => {
  const r = R({ text: "Revisá el PR {pr}." });
  const out = buildRecipeMessage(r, { pr: "12" }, { convId: "c-1", liveName: "asistente-c1", project: "demo-api", memory: "- Los PR van contra develop\n" });
  assert.equal(out.text, `Revisá el PR 12.\n\n[Memoria del proyecto demo-api (decisiones, gente clave, convenciones y qué no repetir):\n- Los PR van contra develop]\n${replyInstruction("c-1", "asistente-c1")}`);
  const none = buildRecipeMessage(r, { pr: "12" }, { convId: "c-1", liveName: "asistente-c1", project: "demo-api", memory: "  " });
  assert.equal(none.text, `Revisá el PR 12.\n${replyInstruction("c-1", "asistente-c1")}`, "sin memoria, igual que antes");
});

test("findRecipe: por id o por nombre, sin tildes ni mayúsculas", () => {
  const list = DEFAULT_RECIPES.recipes;
  assert.equal(findRecipe(list, "revisar-pr").name, "Revisá el PR");
  assert.equal(findRecipe(list, "revisa el pr").id, "revisar-pr");
  assert.equal(findRecipe(list, "nada"), null);
});

test("recipeForPalette: lo que necesita Ctrl+K (fase 5) para listar y pedir los huecos", () => {
  const out = recipeForPalette(DEFAULT_RECIPES.recipes, { project: "demo" });
  assert.equal(out.length, 4);
  assert.deepEqual(out[0], { id: "revisar-pr", name: "Revisá el PR", holes: ["pr"] });
});

const sessions = [
  { name: "demo-api-1", project: "demo-api", state: "trabajando", git: { branch: "feat/x" }, gh: { pr: { number: 12 } } },
  { name: "demo-web-2", project: "demo-web", state: "respondió", git: { branch: "main" }, gh: null },
  { name: "vieja-3", project: "demo-web", state: "inactiva", git: null, gh: null },
];
const recipes = DEFAULT_RECIPES.recipes;

test("/receta sin nada: lista las recetas", () => {
  const r = recipeCommand("", { recipes, sessions });
  assert.equal(r.kind, "list");
  assert.match(r.text, /Revisá el PR/);
  assert.match(r.text, /\/receta revisar-pr/);
});

test("/receta <nombre> <sesión>: arma el pedido con los huecos de la sesión", () => {
  const r = recipeCommand("revisar-pr demo-api-1", { recipes, sessions });
  assert.equal(r.kind, "send");
  assert.equal(r.session, "demo-api-1");
  assert.equal(r.recipe.id, "revisar-pr");
  assert.deepEqual(r.values, { rama: "feat/x", pr: "12" });
  assert.equal(r.project, "demo-api", "el proyecto de la sesión, para sumar su memoria");
  const byName = recipeCommand("Revisá el PR demo-api-1 pr=40", { recipes, sessions });
  assert.equal(byName.kind, "send");
  assert.equal(byName.values.pr, "40", "clave=valor gana sobre lo de gh");
});

test("/receta con huecos que faltan: los pide, con el comando para completarlos", () => {
  const r = recipeCommand("revisar-pr demo-web-2", { recipes, sessions });
  assert.equal(r.kind, "ask");
  assert.deepEqual(r.missing, ["pr"]);
  assert.match(r.text, /\/receta revisar-pr demo-web-2 pr=/);
});

test("/receta sin sesión: pregunta a cuál, con las activas", () => {
  const r = recipeCommand("tests", { recipes, sessions });
  assert.equal(r.kind, "ask");
  assert.match(r.text, /demo-api-1/);
  assert.match(r.text, /demo-web-2/);
  assert.doesNotMatch(r.text, /vieja-3/, "la inactiva no");
});

test("/receta con receta o sesión que no existe: lo dice", () => {
  assert.match(recipeCommand("nada demo-api-1", { recipes, sessions }).text, /No encontré la receta/);
  assert.match(recipeCommand("tests nadie", { recipes, sessions }).text, /No encontré la sesión nadie/);
});

test("/receta: una receta de otro proyecto no se manda a esa sesión", () => {
  const own = [...recipes, R({ id: "solo-web", name: "Solo web", projects: ["demo-web"] })];
  assert.equal(recipeCommand("solo-web demo-web-2", { recipes: own, sessions }).kind, "send");
  assert.match(recipeCommand("solo-web demo-api-1", { recipes: own, sessions }).text, /no es para demo-api/);
});

test("createRecipeStore: sin archivo crea las iniciales una sola vez; las escrituras van en serie", async () => {
  let disk = null, writes = 0;
  const store = createRecipeStore({
    read: async () => (disk ? JSON.parse(disk) : null),
    write: async (doc) => { writes++; await new Promise((r) => setTimeout(r, 10)); disk = JSON.stringify(doc); },
  });
  const [a, b] = await Promise.all([store.load(), store.load()]);
  assert.deepEqual(a, DEFAULT_RECIPES);
  assert.deepEqual(b, DEFAULT_RECIPES);
  assert.equal(writes, 1, "el archivo inicial se escribe una sola vez");
  const order = [];
  const slow = { version: 1, recipes: [R({ id: "uno" })] }, fast = { version: 1, recipes: [R({ id: "dos" })] };
  const s2 = createRecipeStore({ read: async () => null, write: async (doc) => { await new Promise((r) => setTimeout(r, doc.recipes[0].id === "uno" ? 30 : 0)); order.push(doc.recipes[0].id); } });
  await Promise.all([s2.save(slow), s2.save(fast)]);
  assert.deepEqual(order, ["uno", "dos"]);
  await assert.rejects(() => s2.save({ version: 1, recipes: [R({ id: "" })] }), /id/);
});

test("createRecipeStore: un archivo roto no se pisa", async () => {
  let writes = 0;
  const store = createRecipeStore({ read: async () => ({ version: 1, recipes: [R({ id: "" })] }), write: async () => { writes++; } });
  await assert.rejects(() => store.load(), /recipes\.json/);
  assert.equal(writes, 0);
});
