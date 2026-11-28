import "./helpers/profile.mjs";
// B1 barra, B2 paleta y C1 popover de uso: la lógica pura vive en public/app.js, que no se puede
// importar en Node: se toma el texto de cada función y se evalúa sola (mismo patrón que propose-ui).
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { paletteItems } from "../public/palette.js";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const src = readFileSync(path.join(ROOT, "public", "app.js"), "utf8");

function pick(name) {
  const m = new RegExp(`(?:^|\\n)((?:async )?function ${name}\\(.*?\\r?\\n}|const ${name} = .*?;)(?=\\r?\\n)`, "s").exec(src);
  assert.ok(m, `public/app.js tiene ${name}`);
  return m[1];
}
const load = (names, ret) => new Function(`${names.map(pick).join("\n")}\nreturn ${ret};`)();
const NO_DASH = new RegExp("[\u2013\u2014]");

test("usageLabel: 5 h y semanal con punto medio", () => {
  const { usageLabel } = load(["usageLabel"], "{ usageLabel }");
  assert.equal(usageLabel(37, 44, false), "37 % · 5 h · 44 % sem.");
  assert.equal(usageLabel(0, 0, false), "0 % · 5 h · 0 % sem.");
});

test("usageLabel: en modo ahorro la segunda parte dice ahorro", () => {
  const { usageLabel } = load(["usageLabel"], "{ usageLabel }");
  assert.equal(usageLabel(37, 44, true), "37 % · 5 h · ahorro");
});

test("usageLabel: sin dato semanal solo la parte de 5 h; sin 5 h, sin dato", () => {
  const { usageLabel } = load(["usageLabel"], "{ usageLabel }");
  assert.equal(usageLabel(37, null, false), "37 % · 5 h");
  assert.equal(usageLabel(null, null, false), "sin dato");
  assert.equal(usageLabel(null, 44, false), "sin dato · 44 % sem.");
  assert.doesNotMatch(usageLabel(37, 44, true) + usageLabel(37, 44, false), NO_DASH);
});

test("paletteNeedsClaude: chat, recetas y sincronizaciones usan Claude; navegar, abrir y capturar no", () => {
  const { paletteNeedsClaude } = load(["PAL_GROUPS", "PAL_CLAUDE_KINDS", "paletteNeedsClaude"], "{ paletteNeedsClaude }");
  for (const kind of ["chat", "recipe", "sync", "close"]) assert.equal(paletteNeedsClaude({ kind }), true, kind);
  for (const kind of ["screen", "conv", "event", "note", "plan", "answered", "complete"]) assert.equal(paletteNeedsClaude({ kind }), false, kind);
  assert.equal(paletteNeedsClaude({ kind: "desconocido" }), true, "ante la duda, Usa Claude");
});

test("paletteNeedsClaude: clasifica todos los tipos que arma paletteItems", () => {
  const { paletteNeedsClaude } = load(["PAL_GROUPS", "PAL_CLAUDE_KINDS", "paletteNeedsClaude"], "{ paletteNeedsClaude }");
  const ctx = { today: "2026-12-01", convs: [{ id: "c1", title: "Reunion Ana" }], sessions: [{ name: "s1", project: "p", state: "activa" }], recipes: { s1: [{ id: "r1", name: "Revisar el PR" }] }, inbox: [{ id: "i1", from: "Ana", text: "hola", status: "pendiente" }] };
  const kinds = new Set();
  for (const q of ["", "ir", "evento mañana 18 gym", "nota: algo", "marcar ana", "sincronizar", "cerrar", "revisar", "reunion", "not", "zzzz"]) for (const it of paletteItems(q, ctx)) kinds.add(it.kind);
  for (const k of kinds) assert.equal(typeof paletteNeedsClaude({ kind: k }), "boolean", k);
  assert.ok(kinds.size >= 8);
});

test("paletteGroups: agrupa en Acciones, Recetas, Ir a y Asistente, en ese orden, y omite los vacíos", () => {
  const { paletteGroups } = load(["PAL_GROUPS", "paletteGroups"], "{ paletteGroups }");
  const items = [
    { id: "a", kind: "chat" }, { id: "b", kind: "screen" }, { id: "c", kind: "recipe" }, { id: "d", kind: "event" },
    { id: "e", kind: "conv" }, { id: "f", kind: "sync" }, { id: "g", kind: "answered" },
  ];
  const g = paletteGroups(items);
  assert.deepEqual(g.map((x) => x.title), ["Acciones", "Recetas", "Ir a", "Asistente"]);
  assert.deepEqual(g.map((x) => x.items.map((i) => i.id)), [["d", "f", "g"], ["c"], ["b", "e"], ["a"]]);
  assert.deepEqual(paletteGroups([{ id: "x", kind: "chat" }]).map((x) => x.title), ["Asistente"]);
  assert.deepEqual(paletteGroups([]), []);
});

test("paletteGroups: nada se pierde, aunque el tipo sea desconocido (cae en Acciones)", () => {
  const { paletteGroups } = load(["PAL_GROUPS", "paletteGroups"], "{ paletteGroups }");
  const g = paletteGroups([{ id: "z", kind: "raro" }, { id: "y", kind: "screen" }]);
  assert.equal(g.flatMap((x) => x.items).length, 2);
});

test("paletteCapture: plan: y nota: dan un solo ítem de captura", () => {
  const { paletteCapture } = load(["paletteCapture"], "{ paletteCapture }");
  const p = paletteCapture("plan: llamar a Ana");
  assert.equal(p.kind, "plan");
  assert.equal(p.label, "Sumar al plan: llamar a Ana");
  assert.deepEqual(p.run, { text: "llamar a Ana" });
  const n = paletteCapture("  Nota:   revisar   el deploy ");
  assert.equal(n.kind, "note");
  assert.equal(n.label, "Sumar a notas: revisar el deploy");
  assert.deepEqual(n.run, { text: "revisar el deploy" });
  assert.doesNotMatch(p.label + n.label, NO_DASH);
});

test("paletteCapture: sin prefijo o sin texto no captura", () => {
  const { paletteCapture } = load(["paletteCapture"], "{ paletteCapture }");
  assert.equal(paletteCapture("planificar algo"), null);
  assert.equal(paletteCapture("plan:"), null);
  assert.equal(paletteCapture("nota:   "), null);
  assert.equal(paletteCapture("hola"), null);
  assert.equal(paletteCapture(""), null);
  assert.equal(paletteCapture("nota sin dos puntos"), null);
});

test("paletteFoot: cantidad de resultados con singular y plural", () => {
  const { paletteFoot } = load(["paletteFoot"], "{ paletteFoot }");
  assert.equal(paletteFoot(1), "1 resultado");
  assert.equal(paletteFoot(5), "5 resultados");
  assert.equal(paletteFoot(0), "0 resultados");
});

test("usageEquivLine: el dinero va chico y como equivalente", () => {
  const { usageEquivLine } = load(["usageEquivLine"], "{ usageEquivLine }");
  assert.equal(usageEquivLine("US$ 1,20"), "equivalente US$ 1,20");
  assert.equal(usageEquivLine(""), "equivalente US$ 0,00");
  assert.doesNotMatch(src, /Gastado hoy/);
});
