// Recetas (3.4): pedidos guardados que se le mandan a una sesión, con huecos ({pr}, {rama}) que
// se llenan con lo que se sabe de la sesión (git y gh) o con lo que escribís. Viven en
// data/recipes.json ({ version: 1, recipes: [{ id, name, projects: "todos" | [proyectos], text }] });
// si no existe, se crea con las iniciales. Se usan desde Sesiones (botón Receta) y desde el chat
// (/receta). Para sumar, cambiar o borrar una, se edita ese archivo: el server lo lee cada vez.
// Lo puro arriba; leer y escribir el archivo se inyecta (createRecipeStore).
import { replyInstruction } from "./agentinbox.mjs";
import { memoryPromptBlock } from "./memory.mjs";

export const RECIPES_FILE = "recipes.json";
const ID_RE = /^[a-z0-9][a-z0-9-]{0,39}$/;
const HOLE_RE = /\{([a-z][\w-]*)\}/gi;
const NAME_MAX = 60, TEXT_MAX = 4000;

export const DEFAULT_RECIPES = Object.freeze({
  version: 1,
  recipes: Object.freeze([
    Object.freeze({ id: "revisar-pr", name: "Revisá el PR", projects: "todos", text: "Revisá el PR {pr}: leé el diff completo y contame qué bugs, riesgos o faltantes de tests encontrás. No cambies nada todavía." }),
    Object.freeze({ id: "staging", name: "Dejalo en staging", projects: "todos", text: "Dejá la rama {rama} en staging siguiendo el flujo del repo y avisame cuando esté desplegada, o qué falló si no se pudo." }),
    Object.freeze({ id: "tests", name: "Corré los tests y arreglá lo que falle", projects: "todos", text: "Corré los tests y arreglá lo que falle. Después contame qué fallaba, qué cambiaste y cómo quedó la suite." }),
    Object.freeze({ id: "resumen", name: "Resumime lo que hiciste hoy", projects: "todos", text: "Resumime lo que hiciste hoy: qué quedó hecho, qué quedó a medias y qué necesitás de mí." }),
  ]),
});

const isObj = (v) => v !== null && typeof v === "object" && !Array.isArray(v);
const str = (v) => (typeof v === "string" ? v.trim() : "");
/** Minúsculas, sin tildes y con los espacios colapsados: para comparar nombres y proyectos. */
export const norm = (s) => String(s || "").normalize("NFD").replace(/\p{M}/gu, "").toLowerCase().replace(/\s+/g, " ").trim();
const keyOf = (name) => String(name || "").replace(/\s+/g, " ").trim().toLowerCase();

export function validateRecipes(doc) {
  if (!isObj(doc)) return { ok: false, errors: ["Las recetas no son un objeto."] };
  const errors = [];
  if (doc.version !== 1) errors.push("version debe ser 1.");
  if (!Array.isArray(doc.recipes)) return { ok: false, errors: [...errors, "recipes debe ser una lista."] };
  const ids = new Set();
  doc.recipes.forEach((r, i) => {
    const w = `recipes[${i}]`;
    if (!isObj(r)) return errors.push(`${w} no es un objeto.`);
    if (!ID_RE.test(String(r.id || ""))) errors.push(`${w}.id inválido (minúsculas, números y guiones, hasta 40).`);
    else if (ids.has(r.id)) errors.push(`${w}.id repetido: ${r.id}.`);
    else ids.add(r.id);
    if (!str(r.name) || r.name.length > NAME_MAX) errors.push(`${w}.name vacío o de más de ${NAME_MAX} caracteres.`);
    const okProjects = r.projects === "todos" || (Array.isArray(r.projects) && r.projects.length > 0 && r.projects.every((p) => str(p)));
    if (!okProjects) errors.push(`${w}.projects va "todos" o una lista de proyectos.`);
    if (!str(r.text) || r.text.length > TEXT_MAX) errors.push(`${w}.text vacío o de más de ${TEXT_MAX} caracteres.`);
  });
  return { ok: errors.length === 0, errors };
}

/** Los huecos del texto, sin repetir y en orden: "PR {pr} en {rama}" -> ["pr", "rama"]. */
export function holesOf(text) {
  return [...new Set([...String(text || "").matchAll(HOLE_RE)].map((m) => m[1].toLowerCase()))];
}

const applies = (recipe, project) => recipe.projects === "todos" || (Boolean(project) && Array.isArray(recipe.projects) && recipe.projects.some((p) => norm(p) === norm(project)));

/** Las recetas para un proyecto: las de "todos" más las de ese proyecto. */
export function recipesFor(recipes, project) {
  return (Array.isArray(recipes) ? recipes : []).filter((r) => applies(r, project));
}

/** Llena los huecos con values ({ pr: "12" }). Devuelve { text, missing } (los huecos sin valor). */
export function fillRecipe(recipe, values = {}) {
  const v = Object.fromEntries(Object.entries(values || {}).map(([k, x]) => [k.toLowerCase(), String(x ?? "").trim()]));
  const missing = holesOf(recipe.text).filter((h) => !v[h]);
  const text = String(recipe.text).replace(HOLE_RE, (all, h) => v[h.toLowerCase()] || all);
  return { text, missing };
}

/** Lo que se sabe de la sesión para los huecos: rama (su git) y pr (el PR de esa rama en gh). */
export function holeDefaults(session) {
  const out = {};
  if (session && session.git && session.git.branch) out.rama = String(session.git.branch);
  if (session && session.gh && session.gh.pr && session.gh.pr.number) out.pr = String(session.gh.pr.number);
  return out;
}

/**
 * El pedido para la sesión: la receta llena, la memoria del proyecto si hay (5.1, project y
 * memory: el texto del archivo) y, al final, cómo contestarle al asistente.
 */
export function buildRecipeMessage(recipe, values, { convId, liveName = null, project = null, memory = "" } = {}) {
  const { text, missing } = fillRecipe(recipe, values);
  if (missing.length) return { text: null, missing };
  const mem = project ? memoryPromptBlock(project, memory) : "";
  return { text: `${text}${mem ? `\n\n${mem}` : ""}\n${replyInstruction(convId, liveName)}`, missing: [] };
}

/** Lo que se escribe en el chat del asistente para que se lo mande tal cual a la sesión. */
export function recipeChatText(session, message) {
  return `Pedile a ${session} este pedido tal cual, sin cambiarlo. Ya trae al final cómo contestarte: no le sumes otro bloque.\n\n${message}`;
}

/** Por id o por nombre (sin tildes ni mayúsculas); null si no está. */
export function findRecipe(recipes, query) {
  const q = norm(query);
  if (!q) return null;
  return (Array.isArray(recipes) ? recipes : []).find((r) => r.id === q || norm(r.name) === q) || null;
}

/** Para la paleta (Ctrl+K, fase 5): las recetas del proyecto con sus huecos. */
export function recipeForPalette(recipes, { project = null } = {}) {
  return recipesFor(recipes, project).map((r) => ({ id: r.id, name: r.name, holes: holesOf(r.text) }));
}

const usage = (r, session = "<sesión>") => `/receta ${r.id} ${session}${holesOf(r.text).map((h) => ` ${h}=...`).join("")}`;

/**
 * /receta en el chat. args: "<receta> [sesión] [clave=valor ...]" (la receta por id o por nombre).
 * sessions: las de /api/sessions (con git y gh). Devuelve { kind: "list"|"ask"|"error", text } o
 * { kind: "send", recipe, session, values } cuando está todo para mandarla.
 */
export function recipeCommand(args, { recipes, sessions = [] }) {
  const words = String(args || "").trim().split(/\s+/).filter(Boolean);
  const given = {};
  const rest = [];
  for (const w of words) {
    const kv = /^([a-z][\w-]*)=(.+)$/i.exec(w);
    if (kv) given[kv[1].toLowerCase()] = kv[2];
    else rest.push(w);
  }
  if (!rest.length) {
    if (!recipes.length) return { kind: "list", text: "No hay recetas. Se suman editando data/recipes.json." };
    const lines = recipes.map((r) => `- ${r.name}${r.projects === "todos" ? "" : ` (solo ${r.projects.join(", ")})`}: ${usage(r)}`);
    return { kind: "list", text: ["Recetas:", ...lines, "Los huecos que no pongas salen de la sesión (rama de git, PR de gh) o te los pregunto. Para sumar o cambiar recetas, editá data/recipes.json."].join("\n") };
  }
  let recipe = null, cut = 0;
  for (let k = rest.length; k >= 1 && !recipe; k--) {
    recipe = findRecipe(recipes, rest.slice(0, k).join(" "));
    if (recipe) cut = k;
  }
  if (!recipe) return { kind: "error", text: `No encontré la receta "${rest.join(" ")}". Mandá /receta para ver las que hay.` };
  const sessionName = rest.slice(cut).join(" ");
  const list = Array.isArray(sessions) ? sessions : [];
  if (!sessionName) {
    const active = list.filter((s) => s.state !== "inactiva" && applies(recipe, s.project)).map((s) => s.name);
    if (!active.length) return { kind: "ask", text: `¿A qué sesión le mando "${recipe.name}"? No hay sesiones activas para esa receta: ${usage(recipe)}` };
    return { kind: "ask", text: `¿A qué sesión le mando "${recipe.name}"? Activas: ${active.join(", ")}. Mandá ${usage(recipe)}` };
  }
  const session = list.find((s) => keyOf(s.name) === keyOf(sessionName));
  if (!session) return { kind: "error", text: `No encontré la sesión ${sessionName}.` };
  if (!applies(recipe, session.project)) return { kind: "error", text: `La receta "${recipe.name}" no es para ${session.project || session.name}.` };
  const values = { ...holeDefaults(session), ...given };
  const { missing } = fillRecipe(recipe, values);
  if (missing.length) {
    return { kind: "ask", missing, text: `A "${recipe.name}" le falta ${missing.map((h) => `{${h}}`).join(", ")}. Mandá /receta ${recipe.id} ${session.name} ${missing.map((h) => `${h}=...`).join(" ")}` };
  }
  return { kind: "send", recipe, session: session.name, project: session.project || null, values };
}

/**
 * El archivo de recetas. read(): el JSON o null si no existe; write(doc). Sin archivo, crea las
 * iniciales una sola vez; uno inválido no se pisa (tira con el motivo). Las escrituras van en serie.
 */
export function createRecipeStore({ read, write }) {
  let chain = Promise.resolve();
  const serial = (fn) => { const p = chain.catch(() => {}).then(fn); chain = p; return p; };
  const check = (doc) => {
    const v = validateRecipes(doc);
    if (!v.ok) throw new Error(`data/${RECIPES_FILE} no es válido: ${v.errors.join(" ")}`);
    return doc;
  };
  return {
    async load() {
      const doc = await read();
      if (doc) return check(doc);
      return serial(async () => {
        const again = await read();
        if (again) return check(again);
        const fresh = structuredClone(DEFAULT_RECIPES);
        await write(fresh);
        return fresh;
      });
    },
    async save(doc) {
      check(doc);
      await serial(() => write(doc));
      return doc;
    },
  };
}
