// Guía paso a paso para conectar una IA (public/guia-ia.js): lo que tiene comportamiento y se puede probar sin navegador.
import { test } from "node:test";
import assert from "node:assert/strict";

const G = () => import("../public/guia-ia.js");
const UI = () => import("../public/providers-ui.js");
const lt = () => "23:40";

test("guia: un proveedor conocido no tiene el paso de datos; Otra sí, antes de guardar la clave", async () => {
  const { guideSteps } = await G();
  assert.deepEqual(guideSteps("groq"), ["elegir", "clave", "guardar", "probar", "respaldo"]);
  assert.deepEqual(guideSteps(null), ["elegir", "clave", "guardar", "probar", "respaldo"]);
  assert.deepEqual(guideSteps("otra"), ["elegir", "clave", "lunatic", "guardar", "probar", "respaldo"]);
  for (const id of ["gemini", "groq", "openrouter", "perplexity"]) assert.ok(!guideSteps(id).includes("lunatic"), id);
});

test("guia: desde 'Como consigo una clave' abre en el paso Clave con ese proveedor ya elegido", async () => {
  const { guideStart } = await G();
  assert.deepEqual(guideStart("groq"), { pick: "groq", step: "clave" });
  assert.deepEqual(guideStart(), { pick: null, step: "elegir" });
  assert.deepEqual(guideStart(null), { pick: null, step: "elegir" });
});

test("guia: el texto de Probar es el de la fila, con su ayuda adaptada a la guia", async () => {
  const { testOutcome } = await G();
  const { probeResult } = await UI();
  const o = (r) => testOutcome(r, "Groq", lt, probeResult);
  assert.deepEqual(o({ ok: true, code: "ok", ms: 900 }), { text: "✓ Anda: contestó en 0,9 s", tone: "success", tip: "" });
  assert.equal(o({ ok: false, code: "badkey" }).text, probeResult({ code: "badkey" }, "Groq", lt).text);
  assert.equal(o({ ok: false, code: "nobalance" }).text, "Sin saldo: cargá crédito en Groq o dejala apagada.");
  assert.equal(o({ ok: false, code: "limit", resetsAt: "2026-11-27T23:40:00Z" }).text, "Sin uso hasta 23:40.");
  // "pegala arriba" habla de la fila, no de la guía
  const nk = o({ ok: false, code: "nokey" });
  assert.doesNotMatch(nk.text, /arriba/);
  assert.equal(nk.text, "Falta la clave: volvé al paso Guardar y pegala.");
  assert.equal(nk.tone, "warning");
  assert.match(o({ ok: false, code: "badkey" }).tip, /Guardar/);
  assert.equal(o({ ok: false, code: "error", message: "no respondió" }).text, "no respondió");
});

test("guia: la recomendacion sale de las respuestas y cae a la primera si falta", async () => {
  const { recommend } = await G();
  const ids = ["gemini", "groq", "openrouter", "perplexity"];
  assert.equal(recommend({ work: "yes", priority: "long" }, ids), "groq", "con datos del trabajo, una que no entrena");
  assert.equal(recommend({ work: "no", priority: "fast" }, ids), "groq");
  assert.equal(recommend({ work: "no", priority: "long" }, ids), "gemini");
  assert.equal(recommend({ work: "no", priority: "easy" }, ids), "openrouter");
  assert.equal(recommend({ work: "no", priority: "fast" }, ["gemini"]), "gemini");
  assert.equal(recommend({ work: "no", priority: "fast" }, []), null);
});

test("guia: nada tecnico a la vista en los textos de los conocidos", async () => {
  const { GUIDE_INFO } = await G();
  for (const [id, i] of Object.entries(GUIDE_INFO)) {
    const all = JSON.stringify(i);
    assert.doesNotMatch(all, /setx|variable de entorno|_API_KEY|https?:\/\//i, id);
    assert.doesNotMatch(all, new RegExp("[\u2013\u2014]"), id);
  }
});
