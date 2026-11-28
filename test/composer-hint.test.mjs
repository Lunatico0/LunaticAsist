import "./helpers/profile.mjs";
// B3 del diff de diseño: chips fijos de pedidos rápidos del chat y ayuda del compositor con el costo
// de retomar en % del límite de 5 h.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import * as H from "../public/hoy.js";
import { resumeEstimates, coldTurnEstimate } from "../lib/sessionturn.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const appSrc = readFileSync(path.join(ROOT, "public", "app.js"), "utf8");
const dash = new RegExp(`[${String.fromCharCode(0x2013, 0x2014)}]`);

const ts = (h) => new Date(Date.UTC(2026, 10, 20, h)).toISOString();
const coldPairs = (costs) => costs.flatMap((cost, i) => [{ role: "user", ts: ts(i * 3) }, { role: "assistant", ts: ts(i * 3), cost, usage: { cacheCreate: 100, cacheRead: 0 } }]);
// Livianas pegadas a la última pregunta (5 min entre sí): no cuentan como turnos fríos.
const light = (costs) => costs.map((cost, i) => ({ role: "assistant", resumeMode: "liviana", cost, ts: new Date(Date.UTC(2026, 10, 20, 14) + (i + 1) * 5 * 60000).toISOString() }));

// ----- resumeEstimates -----
test("resumeEstimates: sin datos usa el rango medido (liviana = el mínimo, completa = min y max)", () => {
  assert.deepEqual(resumeEstimates([]), { lightUsd: 1.4, fullMinUsd: 1.4, fullMaxUsd: 3.5 });
  assert.deepEqual(resumeEstimates(null), { lightUsd: 1.4, fullMinUsd: 1.4, fullMaxUsd: 3.5 });
});

test("resumeEstimates: con 3 o más livianas, la liviana es la mediana de esas; la completa sale de los fríos", () => {
  const conv = { messages: [...coldPairs([2, 3, 4, 5, 6]), ...light([0.1, 0.5, 0.3])] };
  const e = resumeEstimates([conv]);
  assert.equal(e.lightUsd, 0.3, "mediana de 0.1, 0.3, 0.5");
  assert.ok(e.fullMinUsd >= 2 && e.fullMaxUsd <= 6 && e.fullMinUsd < e.fullMaxUsd, "rango de los fríos, no de las livianas");
  assert.equal(resumeEstimates([{ messages: [...coldPairs([2, 3, 4, 5, 6]), ...light([0.1, 0.5, 0.3, 0.7])] }]).lightUsd, 0.4, "mediana par: promedio de los dos del medio");
});

test("resumeEstimates: con menos de 3 livianas la liviana es el mínimo de coldTurnEstimate", () => {
  const conv = { messages: [...coldPairs([2, 3, 4, 5, 6]), ...light([0.1, 0.2])] };
  assert.equal(resumeEstimates([conv]).lightUsd, coldTurnEstimate([conv]).minUsd);
});

test("resumeEstimates: solo mira las últimas 20 livianas", () => {
  const costs = [...Array(10).fill(9), ...Array(20).fill(0.2)];
  assert.equal(resumeEstimates([{ messages: light(costs) }]).lightUsd, 0.2);
});

// ----- composerHint -----
const TAB = "Tab completa la respuesta sugerida; Escape la descarta.";
const IDLE = "Enter manda. Empezá con nota: o plan: para guardar sin gastar.";
const EST = { lightUsd: 0.4, fullMinUsd: 1.4, fullMaxUsd: 3.5 };

test("composerHint: con sugerencia de Tab queda el texto de Tab, aunque haya nota: o fría", () => {
  assert.equal(H.composerHint({ tab: true, draft: "" }), TAB);
  assert.equal(H.composerHint({ tab: true, draft: "nota: algo", cold: true, est: EST, ratio: 5 }), TAB);
});

test("composerHint: nota: o plan: (sin importar mayúsculas) no usa Claude", () => {
  const T = "Lo guardo sin usar Claude: no toca tus límites.";
  for (const d of ["nota: validar stock", "Plan: lunes", "NOTA:x", "  plan: hoy"]) assert.equal(H.composerHint({ draft: d }), T, d);
  assert.equal(H.composerHint({ draft: "nota: x", cold: true, full: true, est: EST, ratio: 5 }), T, "manda sobre la fría");
  assert.equal(H.composerHint({ draft: "una nota: x" }), IDLE, "solo si empieza con eso");
});

test("composerHint: fría con borrador y ratio, en % de las 5 horas", () => {
  assert.equal(H.composerHint({ draft: "hola", cold: true, full: false, est: EST, ratio: 5 }), "Retoma con el resumen: ~2 % de las 5 horas.");
  assert.equal(H.composerHint({ draft: "hola", cold: true, full: true, est: EST, ratio: 5 }), "Retoma la conversación completa: entre 7 y 18 % de las 5 horas.");
  assert.equal(H.composerHint({ draft: "hola", cold: true, full: true, est: { lightUsd: 0.4, fullMinUsd: 1.4, fullMaxUsd: 1.41 }, ratio: 5 }), "Retoma la conversación completa: ~7 % de las 5 horas.");
});

test("composerHint: fría con borrador y sin ratio, en US$", () => {
  assert.equal(H.composerHint({ draft: "hola", cold: true, full: false, est: EST, ratio: null }), "Retoma con el resumen: ~US$ 0,40.");
  assert.equal(H.composerHint({ draft: "hola", cold: true, full: true, est: EST, ratio: null }), "Retoma la conversación completa: entre US$ 1,40 y US$ 3,50.");
});

test("composerHint: fría pero sin borrador, o con borrador y sin estimado, o caliente: el texto de siempre", () => {
  assert.equal(H.composerHint({ draft: "", cold: true, est: EST, ratio: 5 }), IDLE);
  assert.equal(H.composerHint({ draft: "   ", cold: true, est: EST, ratio: 5 }), IDLE);
  assert.equal(H.composerHint({ draft: "hola", cold: true, est: null, ratio: 5 }), IDLE);
  assert.equal(H.composerHint({ draft: "hola", cold: false, est: EST, ratio: 5 }), IDLE);
  assert.equal(H.composerHint(), IDLE);
});

test("composerHint: sin em dash ni en dash", () => {
  for (const a of [{ tab: true }, { draft: "nota: x" }, { draft: "a", cold: true, est: EST, ratio: 5 }, { draft: "a", cold: true, full: true, est: EST }, {}]) assert.doesNotMatch(H.composerHint(a), dash);
});

// ----- app.js -----
test("chips: tres fijos y en orden, Seguimiento escribe en el cuadro, los otros abren sus diálogos", () => {
  assert.doesNotMatch(appSrc, /QUICK_ASKS/, "se fueron las sugerencias genéricas");
  assert.match(appSrc, /const CHAT_CHIPS = \[\s*\{ id: "followup", label: "Seguimiento" \},\s*\{ id: "propose", label: "Proponer horarios" \},\s*\{ id: "focus", label: "Reservar foco" \},?\s*\];/);
  assert.match(appSrc, /const FOLLOWUP_DRAFT = "Avisame si {2}no contesta en 2 h";/);
  assert.match(appSrc, /data-chat-chip="\$\{c\.id\}"/);
  assert.match(appSrc, /id === "propose"\) return openProposeDialog\(\)/);
  assert.match(appSrc, /id === "focus"\) return openFocusDialog\(\)/);
  assert.match(appSrc, /FOLLOWUP_DRAFT\.indexOf\("  "\) \+ 1/, "el cursor queda entre los dos espacios");
  assert.doesNotMatch(appSrc, /chips = \(sugs\.length/, "los chips ya no salen de las sugerencias");
});

test("compositor: la ayuda sale de H.composerHint y se repinta al escribir", () => {
  assert.match(appSrc, /H\.composerHint\(/);
  assert.match(appSrc, /function paintHint\(\)/);
  assert.match(appSrc, /ghost-rest", host\)\.textContent = rest;\r?\n\s*paintHint\(\);/, "paintGhost repinta la ayuda (input, Tab y Escape)");
  assert.match(appSrc, /el\.innerHTML = liveHtml\(\);\r?\n\s*paintHint\(\);/, "Retomar completo y los metadatos tambien");
  assert.match(appSrc, /S\.status\.resumeEstimate/);
});

test("resumeEstimates: las livianas frías no entran en el rango de la completa", () => {
  // Livianas separadas 3 h de la anterior (frías por el hueco) y baratas: no achican el rango de la completa.
  const lightCold = [0.1, 0.1, 0.1, 0.1, 0.1].flatMap((cost, i) => [{ role: "user", ts: ts(20 + i * 3) }, { role: "assistant", resumeMode: "liviana", ts: ts(20 + i * 3), cost, usage: { cacheCreate: 100, cacheRead: 0 } }]);
  const e = resumeEstimates([{ messages: [...coldPairs([2, 3, 4, 5, 6]), ...lightCold] }]);
  assert.ok(e.fullMinUsd >= 2, `la completa sale solo de los fríos completos (dio ${e.fullMinUsd})`);
});
