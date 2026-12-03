import "./helpers/profile.mjs";
import { test } from "node:test";
import assert from "node:assert/strict";
import { extractSuggestions, ghostFor, tabComplete, createDrafts } from "../public/suggest.js";
import { stripActionBlocks } from "../public/md.js";

test("extractSuggestions saca el bloque y guarda hasta 2 sugerencias, en orden (la primera es la recomendada)", () => {
  const r = extractSuggestions('Listo, lo agendé.\n\n```asistente-suggest\n["Gracias", "¿Qué más tengo hoy?", "Movelo a las 16", "Una cuarta"]\n```');
  assert.equal(r.clean, "Listo, lo agendé.");
  assert.deepEqual(r.suggestions, ["Gracias", "¿Qué más tengo hoy?"]);
});

test("extractSuggestions: las 2 salen de las válidas (saltea vacías) y cada una topa en 200 caracteres", () => {
  const r = extractSuggestions('x\n```asistente-suggest\n["", "  ", "Uno", "' + "a".repeat(250) + '", "Tres"]\n```');
  assert.equal(r.suggestions.length, 2);
  assert.equal(r.suggestions[0], "Uno");
  assert.equal(r.suggestions[1].length, 200);
});

test("extractSuggestions acepta una por línea o un texto suelto, y saltea las vacías", () => {
  assert.deepEqual(extractSuggestions("Hola\n```asistente-suggest\n\n- Dale\n* Mañana\n```").suggestions, ["Dale", "Mañana"]);
  assert.deepEqual(extractSuggestions('Hola\n```asistente-suggest\n"Dale, agendalo"\n```').suggestions, ["Dale, agendalo"]);
});

test("extractSuggestions sin bloque no cambia nada", () => {
  assert.deepEqual(extractSuggestions("Texto"), { clean: "Texto", suggestions: [] });
});

test("ghostFor: muestra lo que falta solo si la sugerencia empieza con lo escrito (sin mayúsculas)", () => {
  assert.equal(ghostFor("", "Gracias"), "Gracias");
  assert.equal(ghostFor("gra", "Gracias"), "cias");
  assert.equal(ghostFor("Hola", "Gracias"), "");
  assert.equal(ghostFor("Gracias", "Gracias"), "");
  assert.equal(ghostFor("x", null), "");
});

test("tabComplete: completa la única sugerencia; ya completa o con otro texto, Tab no hace nada (sin ciclo)", () => {
  const s = ["Gracias"];
  assert.deepEqual(tabComplete("", s), { value: "Gracias", index: 0 });
  assert.deepEqual(tabComplete("gra", s), { value: "Gracias", index: 0 });
  assert.equal(tabComplete("Gracias", s), null, "ya está completa: no cicla");
  assert.equal(tabComplete("Gracias", ["Gracias", "Otra"]), null, "aunque vengan más, no pasa a otra");
  assert.equal(tabComplete("Hola che", s), null, "si escribió otra cosa, Tab no pisa nada");
  assert.equal(tabComplete("", []), null);
});

test("el system prompt pide hasta 2 respuestas rápidas cortas", async () => {
  const { SUGGEST_HELP } = await import("../lib/chat.mjs");
  assert.match(SUGGEST_HELP, /hasta 2 respuestas/);
  assert.doesNotMatch(SUGGEST_HELP, /UNA sola/);
  assert.doesNotMatch(SUGGEST_HELP, /de 1 a 3/);
});

test("stripActionBlocks también oculta el bloque de sugerencias mientras se escribe", () => {
  assert.equal(stripActionBlocks('Hecho.\n```asistente-suggest\n["Gracias"]\n```'), "Hecho.\n");
  assert.equal(stripActionBlocks("Hecho.\n```asistente-sugg"), "Hecho.\n");
});

test("borradores del campo: se guardan por conversación y sobreviven a un re-render; mandar limpia solo el de esa", () => {
  const d = createDrafts();
  assert.equal(d.get("c1"), "", "sin borrador: vacío");
  d.set("c1", "estoy escribiendo");
  d.set("c2", "otro");
  assert.equal(d.get("c1"), "estoy escribiendo", "llega un mensaje y se redibuja: el texto sigue");
  d.clear("c1");
  assert.equal(d.get("c1"), "");
  assert.equal(d.get("c2"), "otro");
  d.set("c2", "");
  assert.equal(d.get("c2"), "", "borrar todo a mano también se guarda");
});
