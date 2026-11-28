import "./helpers/profile.mjs";
// Barra en anchos chicos: colapsa por prioridad (texto de los chips fuera, ícono queda) sin pisarse.
// El texto que se esconde sigue para el lector de pantalla: nunca display:none en un chip sin aria-label.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const src = readFileSync(path.join(ROOT, "public", "app.js"), "utf8");
const css = readFileSync(path.join(ROOT, "public", "app.css"), "utf8");

test("Mi día lleva su texto en .tb-txt (se puede esconder sin perder el nombre); el Ahorro vive solo en la pastilla de uso", () => {
  assert.match(src, /<span class="tb-txt">Mi día<\/span>/);
  assert.doesNotMatch(src, /<span class="tb-txt">Ahorro<\/span>/);
});

test("las pastillas de la barra no se encogen: no se pisan entre sí", () => {
  assert.match(css, /\.topbar > \.pill,[^{]*\{[^}]*flex-shrink: 0/);
});

test("colapso por prioridad: buscador, después la fecha, después atajo y Mi día", () => {
  assert.match(css, /@media \(max-width: 1439px\) \{[^@]*\.pill-search-txt/);
  assert.match(css, /\.pill\[data-pop="meet"\] > \.pill-title \{[^}]*flex-shrink: 1/, "el asunto de la reunión es lo único que se achica");
  assert.match(css, /@media \(max-width: 1120px\) \{[^@]*\.pill-when/);
  assert.match(css, /@media \(max-width: 1040px\) \{[^@]*\.pill-search \.kbd[^@]*\[data-day-toggle\] \.tb-txt/);
});

test(".tb-txt se esconde como sr-only, no con display:none", () => {
  const blocks = css.match(/[^{}]*\.tb-txt[^{}]*\{[^}]*\}/g) || [];
  assert.ok(blocks.length > 0, "hay reglas para .tb-txt");
  for (const b of blocks) assert.doesNotMatch(b, /display:\s*none/, b);
});
