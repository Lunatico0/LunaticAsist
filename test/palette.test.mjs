// 5.2 paleta Ctrl+K: qué resultados salen para lo que escribís. Puro: lo que hace cada uno lo corre app.js.
import { test } from "node:test";
import assert from "node:assert/strict";
import { paletteItems, parseEvent, normalize, PALETTE_MAX, EVENT_DEFAULT_MIN } from "../public/palette.js";

const ctx = {
  today: "2026-11-26", // jueves
  convs: [
    { id: "c1", title: "Plan de la demo", updatedAt: "2026-11-26T10:00:00.000Z" },
    { id: "c2", title: "Presupuesto del kiosko", updatedAt: "2026-11-25T10:00:00.000Z" },
  ],
  sessions: [
    { name: "demo-api", project: "demo-api", state: "trabajando" },
    { name: "demo-web", project: "demo-web", state: "inactiva" },
  ],
  recipes: {
    "demo-api": [
      { id: "revisar-pr", name: "Revisá el PR", holes: ["pr"] },
      { id: "tests", name: "Corré los tests y arreglá lo que falle", holes: [] },
    ],
  },
  inbox: [
    { id: "in-1", from: "Gina Paz", text: "¿Me pasás el link del tablero?", status: "pendiente" },
    { id: "in-2", from: "Beto Ruiz", text: "Ya está el deploy", status: "respondido" },
  ],
};

const kinds = (items) => items.map((i) => i.kind);
const first = (q, c = ctx) => paletteItems(q, c)[0];

test("normalize: minúsculas, sin tildes ni signos", () => {
  assert.equal(normalize("  Revisá   el PR!  "), "revisa el pr");
  assert.equal(normalize("Mañana"), "manana");
});

test("vacío: las conversaciones (como el Ctrl+K de antes) y las pantallas, sin mandar al chat", () => {
  const items = paletteItems("", ctx);
  assert.deepEqual(items.slice(0, 2).map((i) => i.run), [{ convId: "c1" }, { convId: "c2" }]);
  assert.ok(items.some((i) => i.kind === "screen" && i.run.route === "calendario"));
  assert.ok(!kinds(items).includes("chat"));
});

test("pantalla: 'calen' va al calendario, 'ajust' a Ajustes", () => {
  assert.deepEqual(first("calen"), { ...first("calen"), kind: "screen", run: { route: "calendario" } });
  assert.equal(first("ir a ajust").run.route, "ajustes");
  assert.equal(first("sesiones").run.route, "sesiones");
});

test("pantalla: Vista por su nombre y por lo que muestra", () => {
  assert.deepEqual(first("vista"), { ...first("vista"), kind: "screen", run: { route: "vista" } });
  assert.equal(first("visor").run.route, "vista");
  assert.equal(first("ir a vis").run.route, "vista");
});

test("conversaciones: por título, abre la conversación", () => {
  const it = first("presupuesto");
  assert.equal(it.kind, "conv");
  assert.deepEqual(it.run, { convId: "c2" });
});

test("receta con sesión: combina la receta y la sesión activa; la inactiva no aparece", () => {
  const it = first("revisa pr demo");
  assert.equal(it.kind, "recipe");
  assert.deepEqual(it.run, { session: "demo-api", recipeId: "revisar-pr" });
  assert.match(it.label, /Revisá el PR/);
  assert.match(it.label, /demo-api/);
  assert.ok(!paletteItems("receta demo-web", ctx).some((i) => i.kind === "recipe"), "demo-web está inactiva");
  assert.equal(paletteItems("receta", ctx).filter((i) => i.kind === "recipe").length, 2);
});

test("evento personal: 'evento mañana 18 gimnasio' queda listo para crear", () => {
  const it = first("evento mañana 18 gimnasio");
  assert.equal(it.kind, "event");
  assert.deepEqual(it.run, { title: "gimnasio", date: "2026-11-27", from: "18:00", to: "19:00" });
});

test("parseEvent: fechas, horas y rangos", () => {
  const p = (t) => parseEvent(t, { today: ctx.today });
  assert.deepEqual(p("evento hoy 9:30 dentista"), { title: "dentista", date: "2026-11-26", from: "09:30", to: "10:30" });
  assert.deepEqual(p("evento pasado mañana 18-19:30 padel con Ana"), { title: "padel con Ana", date: "2026-11-28", from: "18:00", to: "19:30" });
  assert.deepEqual(p("evento el lunes a las 8 médico"), { title: "médico", date: "2026-11-30", from: "08:00", to: "09:00" });
  assert.deepEqual(p("evento jueves 20hs cena"), { title: "cena", date: "2026-11-26", from: "20:00", to: "21:00" }, "el mismo día de la semana es hoy");
  assert.deepEqual(p("evento 3/12 10 a 11 trámite"), { title: "trámite", date: "2026-12-03", from: "10:00", to: "11:00" });
  assert.deepEqual(p("evento 2/1 10 vacuna"), { title: "vacuna", date: "2027-01-02", from: "10:00", to: "11:00" }, "una fecha que ya pasó es del año que viene");
  assert.deepEqual(p("evento 23:30 llamada"), { title: "llamada", date: "2026-11-26", from: "23:30", to: "23:59" }, "no pasa de medianoche");
  assert.equal(EVENT_DEFAULT_MIN, 60);
  assert.deepEqual(p("evento mañana gimnasio"), { title: "gimnasio", date: "2026-11-27", from: null, to: null });
  assert.deepEqual(p("evento"), { title: "", date: "2026-11-26", from: null, to: null });
  assert.equal(p("gimnasio mañana"), null, "sin la palabra evento no es un evento");
  assert.equal(p("evento 31/2 algo").date, null, "fecha imposible");
});

test("evento sin hora: abre el diálogo con lo que se entendió", () => {
  const it = first("evento mañana gimnasio");
  assert.equal(it.kind, "event");
  assert.deepEqual(it.run, { dialog: true, title: "gimnasio", date: "2026-11-27", from: null });
});

test("nota: 'nota: filtro por fecha' anota la mejora", () => {
  const it = first("nota: filtro por fecha");
  assert.equal(it.kind, "note");
  assert.deepEqual(it.run, { text: "filtro por fecha" });
  assert.deepEqual(first("mejora buscar en el historial").run, { text: "buscar en el historial" });
});

test("comando a medias: 'nota' solo completa el campo en vez de mandar al chat", () => {
  const it = first("nota");
  assert.deepEqual(it.run, { complete: "nota: " });
  assert.deepEqual(first("event").run, { complete: "evento " });
});

test("marcar respondido: solo con la palabra, solo los pendientes, filtra por quién", () => {
  const it = first("respondido gina");
  assert.equal(it.kind, "answered");
  assert.deepEqual(it.run, { inboxId: "in-1" });
  assert.ok(!paletteItems("respondido beto", ctx).some((i) => i.kind === "answered"), "ya estaba respondido");
  assert.ok(!paletteItems("gina", ctx).some((i) => i.kind === "answered"), "sin la palabra no marca nada");
  assert.ok(paletteItems("marcar", ctx).some((i) => i.kind === "answered"));
});

test("sincronizar: calendario, Teams y mail", () => {
  const items = paletteItems("sincronizar", ctx).filter((i) => i.kind === "sync");
  assert.deepEqual(items.map((i) => i.run.kind), ["calendar", "inbox", "mail"]);
  assert.equal(first("sync mail").run.kind, "mail");
});

test("cerrar por hoy", () => {
  const it = first("cerrar por hoy");
  assert.equal(it.kind, "close");
});

test("sin coincidencias: lo único es mandarlo al chat", () => {
  const items = paletteItems("che cuánto falta para la reunión", ctx);
  assert.deepEqual(kinds(items), ["chat"]);
  assert.deepEqual(items[0].run, { text: "che cuánto falta para la reunión" });
});

test("con coincidencias, mandar al chat queda al final como opción", () => {
  const items = paletteItems("plan", ctx);
  assert.equal(items.at(-1).kind, "chat");
  assert.equal(items[0].kind, "conv");
});

test("tope de resultados y ids únicos", () => {
  const many = { ...ctx, convs: Array.from({ length: 30 }, (_, i) => ({ id: `x${i}`, title: `Charla ${i}`, updatedAt: "2026-11-26T10:00:00.000Z" })) };
  const items = paletteItems("charla", many);
  assert.equal(items.filter((i) => i.kind !== "chat").length, PALETTE_MAX);
  assert.equal(new Set(items.map((i) => i.id)).size, items.length);
});

test("contexto vacío o faltante no rompe", () => {
  assert.deepEqual(kinds(paletteItems("zzz", { today: "2026-11-26" })), ["chat"]);
  assert.ok(paletteItems("", {}).length > 0);
});
