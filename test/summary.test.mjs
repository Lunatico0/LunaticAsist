import "./helpers/profile.mjs";
import { test } from "node:test";
import assert from "node:assert/strict";
import { splitSummary, summaryFields, summaryOf, summaryFilter, updateDigest, digestUndo, buildDigest, digestText, compactDigestLines, digestFor, DIGEST_MAX_LINES } from "../lib/summary.mjs";
import { localDateKey, localTime } from "../lib/time.mjs";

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

// ---------- digest (1.1: resumen vivo de la conversación) ----------
const T0 = new Date("2026-11-20T13:00:00Z");
const at = (min) => new Date(T0.getTime() + min * 60000).toISOString();
const reply = (over = {}) => ({ role: "assistant", status: "ok", content: "Mi señor, listo.", summary: "Agendé la reunión con Ana.", ts: at(0), ...over });

test("updateDigest: cada respuesta suma su RESUMEN y lo que hizo, con fecha y hora local", () => {
  const msg = reply({ actions: [{ ok: true, summary: "Agregado al plan: llamar a Ana", undone: false }, { ok: true, summary: "deshecha", undone: true }] });
  const d = updateDigest(null, { msg, userMsg: { content: "agendá con Ana" } });
  assert.deepEqual(d.lines, [{ d: localDateKey(T0), t: localTime(T0), text: "Agendé la reunión con Ana. Hecho: Agregado al plan: llamar a Ana." }]);
  assert.deepEqual(d.pending, []);
  assert.equal(d.updatedAt, T0.toISOString());
});

test("updateDigest: sin RESUMEN usa el respaldo del cuerpo; el despertar dice de qué sesión", () => {
  const a = updateDigest(null, { msg: reply({ summary: undefined, content: "Mi señor, el build terminó bien. Detalle." }) });
  assert.equal(a.lines[0].text, "El build terminó bien.");
  const b = updateDigest(a, { msg: reply({ wake: true, from: "api", summary: "La API quedó deployada." }) });
  assert.equal(b.lines[1].text, "Sesión api: La API quedó deployada.");
  assert.equal(a.lines.length, 1, "no muta el digest anterior");
});

test("updateDigest: pendientes de un turno fallido, acciones que fallaron y sesiones sin resumir", () => {
  let d = updateDigest(null, { msg: reply({ status: "error", content: "" }), userMsg: { content: "¿qué dijo Juan?" } });
  assert.deepEqual(d.lines, [], "un turno fallido no suma línea");
  assert.deepEqual(d.pending, ['Quedó sin responder: "¿qué dijo Juan?"']);
  d = updateDigest(d, { msg: reply({ wake: true, from: "web", status: "error" }) });
  assert.deepEqual(d.pending, ['Quedó sin responder: "¿qué dijo Juan?"', "Sin resumir: respuesta de web"]);
  d = updateDigest(d, { msg: reply({ actions: [{ ok: false, type: "plan.add", error: "Falta el texto" }] }), userMsg: { content: "de nuevo" } });
  assert.deepEqual(d.pending, ["No se pudo: Falta el texto"], "el turno del usuario que llegó reemplaza los suyos y entrega las sesiones");
  d = updateDigest(d, { msg: reply({ wake: true, from: "web" }) });
  assert.deepEqual(d.pending, ["No se pudo: Falta el texto"]);
});

test("compactDigestLines: tope de líneas, lo viejo queda en una línea por día", () => {
  const lines = [];
  for (let i = 0; i < 30; i++) lines.push({ d: "2026-11-18", t: "10:00", text: `a${i}` });
  for (let i = 0; i < 15; i++) lines.push({ d: "2026-11-19", t: "11:00", text: `b${i}` });
  const out = compactDigestLines(lines, DIGEST_MAX_LINES);
  assert.equal(out.length, 16);
  assert.equal(out[0].d, "2026-11-18");
  assert.equal(out[0].t, null);
  assert.ok(out[0].text.startsWith("a0; a1; a2"));
  assert.deepEqual(out.slice(1).map((l) => l.text), lines.slice(30).map((l) => l.text), "el último día queda entero");
  const today = Array.from({ length: 42 }, (_, i) => ({ d: "2026-11-20", t: "09:00", text: `c${i}` }));
  const t = compactDigestLines(today, DIGEST_MAX_LINES);
  assert.equal(t.length, DIGEST_MAX_LINES);
  assert.equal(t[t.length - 1].text, "c41");
});

test("digestUndo, buildDigest, digestFor y digestText", () => {
  const msgs = [
    { role: "user", content: "hola", ts: at(0) },
    reply({ ts: at(1), summary: "Te saludé." }),
    { role: "agent", from: "web", content: "listo", ts: at(2) },
    reply({ ts: at(3), wake: true, from: "web", summary: "Web terminó." }),
    { role: "user", content: "y?", ts: at(4) },
    reply({ ts: at(5), status: "error", content: "" }),
  ];
  const d = buildDigest(msgs);
  assert.deepEqual(d.lines.map((l) => l.text), ["Te saludé.", "Sesión web: Web terminó."]);
  assert.deepEqual(d.pending, ['Quedó sin responder: "y?"']);
  assert.deepEqual(digestFor({ messages: msgs }), d, "sin digest guardado lo arma");
  const kept = { updatedAt: null, lines: [{ d: "2026-11-01", t: null, text: "guardado" }], pending: [] };
  assert.equal(digestFor({ digest: kept, messages: msgs }), kept, "con digest guardado usa ese");
  const u = digestUndo(d, "Agregado al plan: x", T0);
  assert.equal(u.lines[2].text, "Deshecho: Agregado al plan: x");
  const txt = digestText(u);
  assert.match(txt, /^- \d{4}-\d{2}-\d{2} \d{2}:\d{2}: Te saludé\./);
  assert.match(txt, /\nPendiente:\n- Quedó sin responder: "y\?"$/);
  assert.equal(digestText(null), "");
});
