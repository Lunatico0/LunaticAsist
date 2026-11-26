import "./helpers/profile.mjs";
import { test } from "node:test";
import assert from "node:assert/strict";
import { parseActions, validateAction, applyInbox, applyPlan, applyPersonal, applyNotes, applyFollowups, ACTION_TYPES } from "../lib/actions.mjs";
import { ACTIONS_HELP } from "../lib/chat.mjs";
import { stripActionBlocks } from "../public/md.js";

const now = new Date("2026-11-17T22:00:00Z");

test("parseActions saca los bloques asistente-action del texto y los parsea", () => {
  const text = "Listo, lo marqué.\n\n```asistente-action\n{\"type\":\"inbox.setStatus\",\"from\":\"Juan\",\"status\":\"respondido\"}\n```\n\n```asistente-action\n[{\"type\":\"sync.calendar\"},{\"type\":\"plan.add\",\"date\":\"2026-11-18\",\"time\":null,\"text\":\"Llamar a Fran\"}]\n```";
  const r = parseActions(text);
  assert.equal(r.clean, "Listo, lo marqué.");
  assert.deepEqual(r.items.map((i) => i.action && i.action.type), ["inbox.setStatus", "sync.calendar", "plan.add"]);
  assert.equal(r.items.every((i) => !i.error), true);
});

test("parseActions marca el JSON roto como error sin romper el resto", () => {
  const r = parseActions("Hola\n```asistente-action\n{type: mal}\n```\nchau");
  assert.equal(r.clean, "Hola\n\nchau");
  assert.equal(r.items.length, 1);
  assert.match(r.items[0].error, /JSON/);
});

test("parseActions sin bloques devuelve el texto igual", () => {
  assert.deepEqual(parseActions("Nada que hacer."), { clean: "Nada que hacer.", items: [] });
  // Un bloque de código común no es una acción
  assert.equal(parseActions("```json\n{\"a\":1}\n```").items.length, 0);
});

test("stripActionBlocks oculta bloques completos y el que todavía se está escribiendo", () => {
  assert.equal(stripActionBlocks("Hecho.\n```asistente-action\n{\"type\":\"sync.inbox\"}\n```"), "Hecho.\n");
  assert.equal(stripActionBlocks("Hecho.\n```asistente-act"), "Hecho.\n");
  assert.equal(stripActionBlocks("Hecho.\n```asistente-action\n{\"ty"), "Hecho.\n");
  assert.equal(stripActionBlocks("```js\nx\n```"), "```js\nx\n```");
});

test("validateAction acepta los tipos de la v2 y rechaza lo desconocido", () => {
  assert.deepEqual(ACTION_TYPES, ["sync.calendar", "sync.inbox", "inbox.setStatus", "plan.toggle", "plan.add", "plan.remove", "plan.move", "plan.update", "personal.add", "personal.update", "personal.remove", "session.open", "note.add", "note.update", "note.done", "followup.add", "memory.add"]);
  assert.equal(validateAction({ type: "sync.calendar" }).ok, true);
  assert.equal(validateAction({ type: "teams.send", text: "hola" }).ok, false);
  assert.equal(validateAction({ type: "plan.restore", date: "2026-11-18", item: { id: "x", text: "y", done: false } }).ok, false, "plan.restore es solo interno (deshacer)");
  assert.equal(validateAction(null).ok, false);
  assert.equal(validateAction("sync.calendar").ok, false);
});

test("validateAction revisa los campos de cada tipo", () => {
  assert.equal(validateAction({ type: "inbox.setStatus", id: "x", status: "respondido" }).ok, true);
  assert.equal(validateAction({ type: "inbox.setStatus", from: "Juan", status: "respondido" }).ok, true);
  assert.equal(validateAction({ type: "inbox.setStatus", status: "respondido" }).ok, false, "falta id o from");
  assert.equal(validateAction({ type: "inbox.setStatus", id: "x", status: "listo" }).ok, false);
  assert.equal(validateAction({ type: "plan.toggle", date: "2026-11-18", id: "p18-1", done: true }).ok, true);
  assert.equal(validateAction({ type: "plan.toggle", date: "2026-11-18", text: "Juan", done: true }).ok, true);
  assert.equal(validateAction({ type: "plan.toggle", date: "18/11", id: "p", done: true }).ok, false);
  assert.equal(validateAction({ type: "plan.add", date: "2026-11-18", time: "25:00", text: "x" }).ok, false);
  assert.equal(validateAction({ type: "plan.add", date: "2026-11-18", text: "x" }).ok, true, "time opcional");
  assert.equal(validateAction({ type: "personal.add", title: "Gym", start: "2026-11-18T19:00", end: "2026-11-18T20:00" }).ok, true);
  assert.equal(validateAction({ type: "personal.add", title: "Gym", start: "2026-11-18T19:00" }).ok, false);
  assert.equal(validateAction({ type: "personal.update", id: "p1", title: "Gym 2" }).ok, true);
  assert.equal(validateAction({ type: "personal.update", id: "p1" }).ok, false, "sin cambios");
  assert.equal(validateAction({ type: "personal.remove", id: "p1" }).ok, true);
  assert.equal(validateAction({ type: "personal.remove" }).ok, false);
});

const inbox = () => ({ version: 1, items: [
  { id: "m1", from: "Juan Perez", text: "Scheduler", status: "pendiente", source: "manual" },
  { id: "d1", from: "Sofia Ruiz", text: "Exchange", status: "pendiente", source: "manual" },
  { id: "b1", from: "Betsabe Amaguai", text: "Versión", status: "pendiente", source: "manual" },
  { id: "b2", from: "Betsabe Amaguai", text: "Lista TC", status: "respondido", source: "teams" },
] });

test("applyInbox por id o por nombre, con resumen y deshacer", () => {
  const r = applyInbox(inbox(), { type: "inbox.setStatus", from: "juan", status: "respondido" });
  assert.equal(r.doc.items.find((i) => i.id === "m1").status, "respondido");
  assert.match(r.summary, /Juan Perez/);
  assert.deepEqual(r.undo, { type: "inbox.setStatus", id: "m1", status: "pendiente" });
  // Betsabe tiene dos: gana el pendiente
  const r2 = applyInbox(inbox(), { type: "inbox.setStatus", from: "Betsabe", status: "decidido" });
  assert.equal(r2.doc.items.find((i) => i.id === "b1").status, "decidido");
  assert.throws(() => applyInbox(inbox(), { type: "inbox.setStatus", from: "Fran", status: "respondido" }), /No encontré/);
});

const plan = () => ({ version: 1, days: { "2026-11-18": [
  { id: "p18-1", time: "08:00", text: "Deploy de service", done: false },
  { id: "p18-2", time: null, text: "Coordinar con Juan Perez el deploy", done: false },
] } });

test("applyPlan toggle por id o por texto, add y su deshacer", () => {
  const t = applyPlan(plan(), { type: "plan.toggle", date: "2026-11-18", text: "juan", done: true });
  assert.equal(t.doc.days["2026-11-18"][1].done, true);
  assert.deepEqual(t.undo, { type: "plan.toggle", date: "2026-11-18", id: "p18-2", done: false });
  const a = applyPlan(plan(), { type: "plan.add", date: "2026-11-19", time: "10:00", text: "Llamar a Fran" }, { newId: "n1" });
  assert.deepEqual(a.doc.days["2026-11-19"], [{ id: "n1", time: "10:00", text: "Llamar a Fran", done: false }]);
  assert.deepEqual(a.undo, { type: "plan.remove", date: "2026-11-19", id: "n1" });
  const back = applyPlan(a.doc, a.undo);
  assert.deepEqual(back.doc.days["2026-11-19"], []);
  assert.throws(() => applyPlan(plan(), { type: "plan.toggle", date: "2026-11-18", text: "nada", done: true }), /No encontré/);
});

test("applyPlan ordena por hora al agregar (sin hora al final)", () => {
  const a = applyPlan(plan(), { type: "plan.add", date: "2026-11-18", time: "07:30", text: "Café" }, { newId: "n2" });
  assert.deepEqual(a.doc.days["2026-11-18"].map((i) => i.id), ["n2", "p18-1", "p18-2"]);
});

const linked = { id: "p18-3", time: "10:00", text: "Pretest UX", done: true, meetingRef: { id: "AAMk1", subject: "UX Meet", date: "2026-11-18" }, leadMin: 120, prepAt: "2026-11-18T13:00:00.000Z" };
const planWithLinked = () => { const p = plan(); p.days["2026-11-18"] = [p.days["2026-11-18"][0], linked, p.days["2026-11-18"][1]]; return p; };

test("validateAction revisa plan.remove, plan.move y plan.update", () => {
  assert.equal(validateAction({ type: "plan.remove", date: "2026-11-18", id: "p18-1" }).ok, true);
  assert.equal(validateAction({ type: "plan.remove", date: "2026-11-18", text: "deploy" }).ok, true);
  assert.equal(validateAction({ type: "plan.remove", date: "2026-11-18" }).ok, false, "falta id o text");
  assert.equal(validateAction({ type: "plan.remove", id: "p18-1" }).ok, false, "falta date");
  assert.equal(validateAction({ type: "plan.move", date: "2026-11-18", id: "p18-1", toDate: "2026-11-19" }).ok, true);
  assert.equal(validateAction({ type: "plan.move", date: "2026-11-18", id: "p18-1", toDate: "2026-11-19", time: null }).ok, true, "time null deja sin hora");
  assert.equal(validateAction({ type: "plan.move", date: "2026-11-18", id: "p18-1", toDate: "2026-11-18", time: "09:30" }).ok, true, "mismo día con otra hora");
  assert.equal(validateAction({ type: "plan.move", date: "2026-11-18", id: "p18-1", toDate: "19/11" }).ok, false);
  assert.equal(validateAction({ type: "plan.move", date: "2026-11-18", toDate: "2026-11-19" }).ok, false, "sin id");
  assert.equal(validateAction({ type: "plan.move", date: "2026-11-18", id: "p18-1", toDate: "2026-11-19", time: "9" }).ok, false);
  assert.equal(validateAction({ type: "plan.update", date: "2026-11-18", id: "p18-1", text: "Deploy" }).ok, true);
  assert.equal(validateAction({ type: "plan.update", date: "2026-11-18", id: "p18-1", time: null }).ok, true);
  assert.equal(validateAction({ type: "plan.update", date: "2026-11-18", id: "p18-1" }).ok, false, "no cambia nada");
  assert.equal(validateAction({ type: "plan.update", date: "2026-11-18", id: "p18-1", text: "  " }).ok, false, "texto vacío");
  assert.equal(validateAction({ type: "plan.update", date: "2026-11-18", id: "p18-1", time: "24:00" }).ok, false);
  assert.equal(validateAction({ type: "plan.update", date: "2026-11-18", text: "x" }).ok, false, "sin id");
});

test("plan.remove por id o texto y su deshacer restaura el item exacto en su lugar", () => {
  const r = applyPlan(planWithLinked(), { type: "plan.remove", date: "2026-11-18", id: "p18-3" });
  assert.deepEqual(r.doc.days["2026-11-18"].map((i) => i.id), ["p18-1", "p18-2"]);
  assert.match(r.summary, /Pretest UX/);
  assert.deepEqual(r.undo, { type: "plan.restore", date: "2026-11-18", item: linked, index: 1 });
  assert.equal(validateAction(r.undo, { internal: true }).ok, true);
  const back = applyPlan(r.doc, r.undo);
  assert.deepEqual(back.doc.days["2026-11-18"], planWithLinked().days["2026-11-18"]);
  assert.deepEqual(back.undo, { type: "plan.remove", date: "2026-11-18", id: "p18-3" });
  assert.throws(() => applyPlan(back.doc, r.undo), /ya está/);
  const t = applyPlan(plan(), { type: "plan.remove", date: "2026-11-18", text: "juan" });
  assert.deepEqual(t.doc.days["2026-11-18"].map((i) => i.id), ["p18-1"]);
  assert.throws(() => applyPlan(plan(), { type: "plan.remove", date: "2026-11-18", text: "deploy" }), /Hay 2/);
  assert.throws(() => applyPlan(plan(), { type: "plan.remove", date: "2026-11-18", id: "nada" }), /No encontré/);
});

test("plan.move pasa el item a otro día (con o sin hora nueva) y su deshacer lo devuelve", () => {
  const m = applyPlan(plan(), { type: "plan.move", date: "2026-11-18", id: "p18-1", toDate: "2026-11-19", time: "11:00" });
  assert.deepEqual(m.doc.days["2026-11-18"].map((i) => i.id), ["p18-2"]);
  assert.deepEqual(m.doc.days["2026-11-19"], [{ id: "p18-1", time: "11:00", text: "Deploy de service", done: false }]);
  assert.match(m.summary, /2026-11-19 a las 11:00/);
  assert.deepEqual(m.undo, { type: "plan.move", date: "2026-11-19", id: "p18-1", toDate: "2026-11-18", time: "08:00" });
  assert.deepEqual(applyPlan(m.doc, m.undo).doc.days, { ...plan().days, "2026-11-19": [] });
  // Sin time conserva la hora; mismo día cambia solo la hora y reordena.
  assert.equal(applyPlan(plan(), { type: "plan.move", date: "2026-11-18", id: "p18-1", toDate: "2026-11-20" }).doc.days["2026-11-20"][0].time, "08:00");
  const same = applyPlan(plan(), { type: "plan.move", date: "2026-11-18", id: "p18-2", toDate: "2026-11-18", time: "07:00" });
  assert.deepEqual(same.doc.days["2026-11-18"].map((i) => i.id), ["p18-2", "p18-1"]);
  // Un item ligado a una reunión no se mueve: su hora sale de la reunión.
  assert.throws(() => applyPlan(planWithLinked(), { type: "plan.move", date: "2026-11-18", id: "p18-3", toDate: "2026-11-19" }), /ligado a la reunión/);
  assert.throws(() => applyPlan(plan(), { type: "plan.move", date: "2026-11-18", id: "nada", toDate: "2026-11-19" }), /No encontré/);
});

test("plan.update cambia texto u hora y su deshacer devuelve solo lo que cambió", () => {
  const u = applyPlan(plan(), { type: "plan.update", date: "2026-11-18", id: "p18-2", text: " Coordinar deploy con Juan ", time: "07:15" });
  assert.deepEqual(u.doc.days["2026-11-18"], [{ id: "p18-2", time: "07:15", text: "Coordinar deploy con Juan", done: false }, plan().days["2026-11-18"][0]]);
  assert.deepEqual(u.undo, { type: "plan.update", date: "2026-11-18", id: "p18-2", text: "Coordinar con Juan Perez el deploy", time: null });
  assert.deepEqual(applyPlan(u.doc, u.undo).doc.days["2026-11-18"], plan().days["2026-11-18"]);
  // Item ligado: el texto se puede cambiar y el deshacer no toca la hora; la hora no.
  const l = applyPlan(planWithLinked(), { type: "plan.update", date: "2026-11-18", id: "p18-3", text: "Pretest UX v2" });
  assert.deepEqual(l.doc.days["2026-11-18"][1], { ...linked, text: "Pretest UX v2" });
  assert.deepEqual(l.undo, { type: "plan.update", date: "2026-11-18", id: "p18-3", text: "Pretest UX" });
  assert.throws(() => applyPlan(planWithLinked(), { type: "plan.update", date: "2026-11-18", id: "p18-3", time: "09:00" }), /ligado a la reunión/);
  assert.throws(() => applyPlan(plan(), { type: "plan.update", date: "2026-11-18", id: "nada", text: "x" }), /No encontré/);
});

test("applyPersonal add, update y remove con deshacer exacto", () => {
  const empty = { version: 1, events: [] };
  const a = applyPersonal(empty, { type: "personal.add", title: "Gym", start: "2026-11-18T19:00", end: "2026-11-18T20:00" }, { newId: "e1", now, by: "asistente" });
  assert.equal(a.doc.events[0].start, "2026-11-18T22:00:00.000Z");
  assert.equal(a.doc.events[0].createdBy, "asistente");
  assert.deepEqual(a.undo, { type: "personal.remove", id: "e1" });
  const u = applyPersonal(a.doc, { type: "personal.update", id: "e1", title: "Gimnasio" }, { now });
  assert.equal(u.doc.events[0].title, "Gimnasio");
  assert.deepEqual(u.undo, { type: "personal.update", id: "e1", title: "Gym", start: "2026-11-18T22:00:00.000Z", end: "2026-11-18T23:00:00.000Z", notes: "" });
  const r = applyPersonal(u.doc, { type: "personal.remove", id: "e1" }, { now });
  assert.deepEqual(r.doc.events, []);
  assert.equal(r.undo.type, "personal.restore");
  const back = applyPersonal(r.doc, r.undo, { now });
  assert.equal(back.doc.events[0].title, "Gimnasio");
});

test("session.open necesita prompt y project o path", () => {
  assert.equal(validateAction({ type: "session.open", project: "blog", prompt: "Revisá mis postulaciones" }).ok, true);
  assert.equal(validateAction({ type: "session.open", path: "C:/ws/personal/blog", prompt: "x", name: "blog" }).ok, true);
  assert.equal(validateAction({ type: "session.open", project: "blog", prompt: "   " }).ok, false, "prompt vacío");
  assert.equal(validateAction({ type: "session.open", project: "blog" }).ok, false, "sin prompt");
  assert.equal(validateAction({ type: "session.open", prompt: "x" }).ok, false, "sin project ni path");
  assert.equal(validateAction({ type: "session.open", project: "x", prompt: "x", name: "" }).ok, false, "name vacío");
  assert.equal(validateAction({ type: "session.open", project: "x", prompt: "y".repeat(8001) }).ok, false, "prompt demasiado largo");
});

test("plan.add acepta una reunión y la anticipación (preparación)", () => {
  assert.equal(validateAction({ type: "plan.add", date: "2026-11-18", text: "Pretest", meeting: "UX Meet Estudio", leadMin: 120 }).ok, true);
  assert.equal(validateAction({ type: "plan.add", date: "2026-11-18", text: "Pretest", meeting: "UX Meet Estudio", leadMin: -5 }).ok, false);
  assert.equal(validateAction({ type: "plan.add", date: "2026-11-18", text: "Pretest", meeting: "" }).ok, false);
  const a = applyPlan({ version: 1, days: {} }, { type: "plan.add", date: "2026-11-18", text: "Pretest", meeting: "UX Meet Estudio", leadMin: 90 }, { newId: "n9" });
  assert.deepEqual(a.doc.days["2026-11-18"][0], { id: "n9", time: null, text: "Pretest", done: false, meetingRef: { subject: "UX Meet Estudio", date: "2026-11-18" }, leadMin: 90 });
});

test("applyAction deja en el log la acción que falla (validación o al aplicarla)", async () => {
  const { applyAction } = await import("../lib/actions-io.mjs");
  const lines = [];
  const log = (m) => lines.push(m);
  const bad = await applyAction({ type: "session.open", prompt: "x" }, { log });
  assert.equal(bad.ok, false);
  const out = await applyAction({ type: "session.open", path: "C:/fuera-de-las-raices", prompt: "x" }, { log });
  assert.equal(out.ok, false);
  assert.equal(lines.length, 2);
  assert.match(lines[0], /session\.open.*project o path/);
  assert.match(lines[1], /session\.open.*fuera de las carpetas permitidas/);
});

test("validateAction revisa note.add, note.update y note.done; note.remove es solo interno", () => {
  assert.equal(validateAction({ type: "note.add", text: "Taxes por producto en Kiosko" }).ok, true);
  assert.equal(validateAction({ type: "note.add", text: "Taxes", project: "Kiosko" }).ok, true);
  assert.equal(validateAction({ type: "note.add", text: "Taxes", project: null }).ok, true, "project null es sin proyecto");
  assert.equal(validateAction({ type: "note.add", text: "   " }).ok, false, "sin texto");
  assert.equal(validateAction({ type: "note.add" }).ok, false);
  assert.equal(validateAction({ type: "note.add", text: "x".repeat(1001) }).ok, false, "texto demasiado largo");
  assert.equal(validateAction({ type: "note.add", text: "x", project: 3 }).ok, false, "project es texto");
  assert.equal(validateAction({ type: "note.add", text: "x", project: "p".repeat(61) }).ok, false, "project demasiado largo");
  assert.equal(validateAction({ type: "note.update", id: "n-1", text: "Otra" }).ok, true);
  assert.equal(validateAction({ type: "note.update", id: "n-1", project: null }).ok, true);
  assert.equal(validateAction({ type: "note.update", id: "n-1" }).ok, false, "no cambia nada");
  assert.equal(validateAction({ type: "note.update", text: "Otra" }).ok, false, "sin id");
  assert.equal(validateAction({ type: "note.update", id: "n-1", text: "" }).ok, false, "texto vacío");
  assert.equal(validateAction({ type: "note.done", id: "n-1", done: true }).ok, true);
  assert.equal(validateAction({ type: "note.done", id: "n-1", done: false }).ok, true);
  assert.equal(validateAction({ type: "note.done", id: "n-1" }).ok, false, "falta done");
  assert.equal(validateAction({ type: "note.done", id: "n-1", done: "si" }).ok, false);
  assert.equal(validateAction({ type: "note.done", done: true }).ok, false, "sin id");
  assert.equal(validateAction({ type: "note.remove", id: "n-1" }).ok, false, "solo para deshacer");
  assert.equal(validateAction({ type: "note.remove", id: "n-1" }, { internal: true }).ok, true);
});

test("applyNotes add, update y done con deshacer exacto", () => {
  const empty = { version: 1, notes: [] };
  const a = applyNotes(empty, { type: "note.add", text: "Taxes por producto", project: "Kiosko" }, { newId: "n-1", now });
  assert.deepEqual(a.doc.notes, [{ id: "n-1", text: "Taxes por producto", project: "Kiosko", createdAt: now.toISOString(), updatedAt: now.toISOString(), doneAt: null }]);
  assert.match(a.summary, /Taxes por producto/);
  assert.deepEqual(a.undo, { type: "note.remove", id: "n-1" });
  assert.deepEqual(applyNotes(a.doc, a.undo, { now }).doc.notes, []);

  const later = new Date("2026-11-18T12:00:00Z");
  const u = applyNotes(a.doc, { type: "note.update", id: "n-1", text: "Taxes detallados por producto" }, { now: later });
  assert.equal(u.doc.notes[0].text, "Taxes detallados por producto");
  assert.equal(u.doc.notes[0].project, "Kiosko");
  assert.deepEqual(u.undo, { type: "note.update", id: "n-1", text: "Taxes por producto", project: "Kiosko" });
  const backU = applyNotes(u.doc, u.undo, { now: later });
  assert.equal(backU.doc.notes[0].text, "Taxes por producto");

  const d = applyNotes(a.doc, { type: "note.done", id: "n-1", done: true }, { now: later });
  assert.equal(d.doc.notes[0].doneAt, later.toISOString());
  assert.deepEqual(d.undo, { type: "note.done", id: "n-1", done: false });
  assert.equal(applyNotes(d.doc, d.undo, { now: later }).doc.notes[0].doneAt, null);
  // Desmarcar una hecha: el deshacer la vuelve a dejar hecha con su fecha original.
  const r = applyNotes(d.doc, { type: "note.done", id: "n-1", done: false }, { now });
  assert.deepEqual(r.undo, { type: "note.done", id: "n-1", done: true, doneAt: later.toISOString() });
  assert.equal(validateAction(r.undo, { internal: true }).ok, true);
  assert.equal(validateAction(r.undo).ok, false, "doneAt es solo para deshacer");
  assert.equal(applyNotes(r.doc, r.undo, { now }).doc.notes[0].doneAt, later.toISOString());

  assert.throws(() => applyNotes(a.doc, { type: "note.done", id: "nada", done: true }, { now }), /No existe/);
});

test("followup.add: valida who, about y minutes; followup.remove es solo interno (deshacer)", () => {
  assert.equal(validateAction({ type: "followup.add", who: "Beto", about: "El presupuesto" }).ok, true);
  assert.equal(validateAction({ type: "followup.add", who: "Beto", about: "El presupuesto", minutes: 30 }).ok, true);
  assert.equal(validateAction({ type: "followup.add", about: "El presupuesto" }).ok, false, "sin who");
  assert.equal(validateAction({ type: "followup.add", who: "Beto" }).ok, false, "sin about");
  for (const minutes of [0, 1.5, 10081, "120"]) assert.equal(validateAction({ type: "followup.add", who: "Beto", about: "x", minutes }).ok, false, String(minutes));
  assert.equal(validateAction({ type: "followup.add", who: "B".repeat(101), about: "x" }).ok, false);
  assert.equal(validateAction({ type: "followup.add", who: "Beto", about: "x".repeat(301) }).ok, false);
  assert.equal(validateAction({ type: "followup.remove", id: "f-1" }).ok, false, "el modelo no lo puede pedir");
  assert.equal(validateAction({ type: "followup.remove", id: "f-1" }, { internal: true }).ok, true);
});

test("applyFollowups: followup.add suma uno abierto y su deshacer lo saca", () => {
  const r = applyFollowups(null, { type: "followup.add", who: "Beto", about: "El presupuesto", minutes: 60 }, { newId: "f-1", now });
  assert.equal(r.doc.items.length, 1);
  assert.deepEqual(r.undo, { type: "followup.remove", id: "f-1" });
  assert.equal(r.followup.until, "2026-11-17T23:00:00.000Z");
  assert.match(r.summary, /Beto/);
  const u = applyFollowups(r.doc, r.undo, { now });
  assert.deepEqual(u.doc.items, []);
  assert.equal(u.undo, null);
});

test("el chat conoce followup.add (lista de acciones del prompt)", () => {
  assert.ok(ACTIONS_HELP.includes("followup.add"));
  assert.equal(ACTIONS_HELP.includes("followup.remove"), false, "el deshacer no se anuncia");
});
