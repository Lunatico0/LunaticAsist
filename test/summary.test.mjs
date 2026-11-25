import "./helpers/profile.mjs";
import { test } from "node:test";
import assert from "node:assert/strict";
import { splitSummary, summaryFields, summaryOf, summaryFilter } from "../lib/summary.mjs";

test("splitSummary: la primera línea RESUMEN es el resumen y sale del body", () => {
  const r = splitSummary("RESUMEN: Kiosko listo, probá propinas.\nMi señor, el build 1.4.2 terminó.\n\nDetalle largo.");
  assert.equal(r.summary, "Kiosko listo, probá propinas.");
  assert.equal(r.body, "Mi señor, el build 1.4.2 terminó.\n\nDetalle largo.");
  assert.equal(r.explicit, true);
});

test("splitSummary: tolera mayúsculas, espacios, líneas vacías antes y negrita", () => {
  assert.equal(splitSummary("\n\n  resumen :   Todo bien, nada que hacer.  \nMi señor, ok.").summary, "Todo bien, nada que hacer.");
  const b = splitSummary("**Resumen:** Hay que firmar el PR hoy.\n\nMi señor, falta tu firma.");
  assert.equal(b.summary, "Hay que firmar el PR hoy.");
  assert.equal(b.body, "Mi señor, falta tu firma.");
  assert.equal(splitSummary("RESUMEN: Solo esto.").body, "", "respuesta de una sola línea: body vacío");
});

test("splitSummary: sin línea RESUMEN, el resumen es la primera oración del body sin markdown", () => {
  const r = splitSummary("Mi señor, **listo** el `build`. Después probá propinas.\n- otra cosa");
  assert.equal(r.summary, "Listo el build.", "sin el saludo: en el widget cada palabra cuenta");
  assert.equal(r.body, "Mi señor, **listo** el `build`. Después probá propinas.\n- otra cosa", "el body queda entero");
  assert.equal(r.explicit, false);
  assert.equal(splitSummary("## Título\n- [Link](http://x) importante sin punto").summary, "Título");
  const long = splitSummary("a".repeat(300)).summary;
  assert.ok(long.length <= 121 && long.endsWith("…"), "recorta a ~120");
  assert.equal(splitSummary("```js\nx()\n```\nMi señor, hecho.").summary, "Hecho.", "un bloque de código no es resumen");
});

test("splitSummary: una línea RESUMEN que no es la primera no cuenta como resumen", () => {
  const t = "Mi señor, ya está.\nRESUMEN: esto no va.";
  const r = splitSummary(t);
  assert.equal(r.summary, "Ya está.");
  assert.equal(r.body, t);
  assert.equal(r.explicit, false);
});

test("splitSummary: vacío o nulo", () => {
  assert.deepEqual(splitSummary(""), { summary: "", body: "", explicit: false });
  assert.deepEqual(splitSummary(null), { summary: "", body: "", explicit: false });
  assert.deepEqual(splitSummary("RESUMEN:"), { summary: "", body: "", explicit: false }, "RESUMEN vacío no es resumen");
});

test("summaryFields: content es el body; summary solo si el modelo lo escribió", () => {
  assert.deepEqual(summaryFields("RESUMEN: Listo.\nMi señor, hecho."), { content: "Mi señor, hecho.", summary: "Listo." });
  assert.deepEqual(summaryFields("Mi señor, hecho."), { content: "Mi señor, hecho.", summary: undefined });
  assert.deepEqual(summaryFields("RESUMEN: Solo esto."), { content: "Solo esto.", summary: undefined }, "sin body, el resumen queda como contenido");
});

test("summaryOf: el guardado o, si no hay, el derivado del contenido", () => {
  assert.equal(summaryOf({ summary: "Guardado.", content: "Mi señor, otra cosa." }), "Guardado.");
  assert.equal(summaryOf({ content: "Mi señor, hecho. Más." }), "Hecho.");
  assert.equal(summaryOf({}), "");
});

function collect() {
  const evs = [];
  const f = summaryFilter((e) => evs.push(e));
  return { evs, f, text: () => evs.filter((e) => e.type === "delta").map((e) => e.text).join("") };
}

test("summaryFilter: la línea RESUMEN llega como evento summary y nunca como delta, aunque venga en pedazos", () => {
  const { evs, f, text } = collect();
  for (const d of ["RES", "UMEN: Listo", " el build.", "\n", "\nMi señor, ", "hecho."]) f({ type: "delta", text: d });
  f.flush();
  assert.deepEqual(evs.filter((e) => e.type === "summary"), [{ type: "summary", text: "Listo el build." }]);
  assert.equal(text(), "Mi señor, hecho.");
  assert.ok(evs.findIndex((e) => e.type === "summary") < evs.findIndex((e) => e.type === "delta"), "el resumen va antes que el body");
});

test("summaryFilter: sin RESUMEN deja pasar todo igual; otros eventos pasan siempre", () => {
  const { evs, f, text } = collect();
  f({ type: "tool", name: "Read" });
  f({ type: "delta", text: "Mi " });
  f({ type: "delta", text: "señor, ok." });
  f.flush();
  assert.equal(text(), "Mi señor, ok.");
  assert.equal(evs[0].type, "tool");
  assert.equal(evs.some((e) => e.type === "summary"), false);
});

test("summaryFilter: una respuesta de una sola línea sin salto se resuelve al flush", () => {
  const a = collect();
  a.f({ type: "delta", text: "RESUMEN: Nada para hacer." });
  assert.equal(a.evs.length, 0, "todavía no se sabe si la línea terminó");
  a.f.flush();
  assert.deepEqual(a.evs, [{ type: "summary", text: "Nada para hacer." }]);
  const b = collect();
  b.f({ type: "delta", text: "Mi señor" });
  b.f.flush();
  assert.equal(b.text(), "Mi señor");
});

test("summaryFilter: el fallback de proveedor reinicia el filtro", () => {
  const { evs, f, text } = collect();
  f({ type: "delta", text: "RESUMEN: uno\nMi señor, a" });
  f({ type: "fallback", from: "claude", to: "openai" });
  f({ type: "delta", text: "RESUMEN: dos\nMi señor, b" });
  f.flush();
  assert.deepEqual(evs.filter((e) => e.type === "summary").map((e) => e.text), ["uno", "dos"]);
  assert.equal(evs.filter((e) => e.type === "fallback").length, 1);
  assert.equal(text(), "Mi señor, aMi señor, b");
});
