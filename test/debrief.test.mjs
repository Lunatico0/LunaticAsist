import "./helpers/profile.mjs";
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

process.env.ASISTENTE_DATA = mkdtempSync(path.join(tmpdir(), "asis-debrief-"));
const D = await import("../lib/debrief.mjs");
const { readJson, writeJsonAtomic } = await import("../lib/store.mjs");
const { debriefNotice, debriefResultNotice, focusSummaryNotice } = await import("../lib/widget.mjs");

const ev = (id, start, end, over = {}) => ({ id, subject: `Reunión ${id}`, start, end, isAllDay: false, isCancelled: false, attendees: [], ...over });
const A = ev("a", "2026-11-18T14:00:00Z", "2026-11-18T15:00:00Z");
const B = ev("b", "2026-11-18T15:00:00Z", "2026-11-18T15:30:00Z");
const NOW = new Date("2026-11-18T15:31:00Z");

test("debriefDue: pregunta por la que terminó recién, una sola vez", () => {
  const r = D.debriefDue([A, B], [], NOW);
  assert.equal(r.event.id, "b", "la que terminó última");
  assert.deepEqual(r.ended.sort(), ["a", "b"], "las dos quedan preguntadas");
  assert.deepEqual(D.debriefDue([A, B], ["a", "b"], NOW), { event: null, ended: [] });
});

test("debriefDue: un bloque de foco no pregunta ¿Cómo salió?", () => {
  const F = ev("f", "2026-11-18T14:30:00Z", "2026-11-18T15:30:00Z", { subject: "Foco" });
  assert.deepEqual(D.debriefDue([F], [], NOW), { event: null, ended: [] });
  assert.equal(D.debriefDue([A, F], [], NOW).event.id, "a", "la reunión real sí");
});

test("debriefDue: ni canceladas, ni de día completo, ni las viejas, ni durante otra reunión", () => {
  assert.equal(D.debriefDue([{ ...B, isCancelled: true }], [], NOW).event, null);
  assert.equal(D.debriefDue([{ ...B, isAllDay: true }], [], NOW).event, null);
  assert.equal(D.debriefDue([A], [], new Date("2026-11-18T17:00:00Z")).event, null, "hace más de una hora");
  const C = ev("c", "2026-11-18T15:30:00Z", "2026-11-18T16:00:00Z");
  assert.deepEqual(D.debriefDue([B, C], [], NOW), { event: null, ended: [] }, "en otra reunión espera");
  assert.equal(D.debriefDue([B, C], [], new Date("2026-11-18T16:01:00Z")).event.id, "c");
  assert.equal(D.debriefDue([B], [], new Date("2026-11-18T15:29:00Z")).event, null, "todavía no terminó");
});

test("debriefNotice: burbuja con input que manda a /api/debriefs, y el pie de Win+H", () => {
  const n = debriefNotice(B);
  assert.equal(n.kind, "debrief");
  assert.equal(n.title, "¿Cómo salió Reunión b?");
  assert.match(n.text, /Win\+H/);
  assert.equal(n.view.layout, "reply");
  assert.equal(n.view.send, "/api/debriefs");
  assert.equal(n.view.sendId, "b");
});

test("debriefNotice: con el resumen del modo foco va en la misma burbuja", () => {
  const sum = focusSummaryNotice({ eventId: "b", subject: "Reunión b", count: 2, items: [{ title: "Teams", text: "hola" }, { title: "Mail", text: "" }] });
  const n = debriefNotice(B, sum);
  assert.match(n.text, /Mientras estabas en Reunión b: 2 avisos/);
  assert.match(n.text, /Teams: hola/);
  assert.match(n.text, /Win\+H/);
  assert.equal(n.view.send, "/api/debriefs");
});

test("parseDebrief: solo plan.add, followup.add y note.add validadas, y borradores", () => {
  const r = D.parseDebrief({
    summary: "Se decidió \u2014 salir el lunes",
    actions: [
      { type: "plan.add", date: "2026-11-19", time: null, text: "Mandar la minuta" },
      { type: "followup.add", who: "Juan Perez", about: "el presupuesto", minutes: 240 },
      { type: "note.add", text: "El login podría recordar el usuario" },
      { type: "plan.remove", date: "2026-11-19", id: "p1" },
      { type: "session.open", project: "x", prompt: "y" },
      { type: "plan.add", date: "mañana", text: "sin fecha válida" },
    ],
    drafts: [{ to: "Juan Perez", text: "Te paso la minuta hoy" }, { to: "", text: "x" }],
  });
  assert.equal(r.ok, true);
  assert.equal(r.summary, "Se decidió, salir el lunes");
  assert.deepEqual(r.actions.map((a) => a.type), ["plan.add", "followup.add", "note.add"]);
  assert.equal(r.rejected.length, 3);
  assert.deepEqual(r.drafts, [{ to: "Juan Perez", text: "Te paso la minuta hoy" }]);
  assert.equal(D.parseDebrief(null).ok, false);
  assert.equal(D.parseDebrief({ summary: "x", actions: "no", drafts: [] }).ok, false);
});

test("debriefPrompt: trae la reunión, la fecha de hoy y lo que dijiste", () => {
  const p = D.debriefPrompt({ event: { ...B, attendees: [{ name: "Juan Perez" }] }, text: "Quedó mandar la minuta", now: NOW });
  assert.match(p, /Reunión b/);
  assert.match(p, /2026-11-18/);
  assert.match(p, /Quedó mandar la minuta/);
  assert.match(p, /Juan Perez/);
  assert.doesNotMatch(p, /[\u2013\u2014]/);
});

const STRUCT = {
  summary: "Quedó mandar la minuta y esperar el presupuesto.",
  actions: [
    { type: "plan.add", date: "2026-11-19", time: null, text: "Mandar la minuta" },
    { type: "followup.add", who: "Juan Perez", about: "el presupuesto", minutes: 240 },
    { type: "note.add", text: "El login podría recordar el usuario" },
  ],
  drafts: [{ to: "Juan Perez", text: "Te paso la minuta hoy" }, { to: "Sofia Ruiz", text: "Gracias por la demo" }],
};
const fakeTurn = (structured, calls = []) => async (req) => { calls.push(req); return { result: { ok: true, structured, cost: 0.002 } }; };

test("runDebrief: un solo turno reparte en acciones, guarda el registro y arma los borradores", async () => {
  await writeJsonAtomic("people.json", { version: 1, people: { "juan perez": "juan@acme.test" } });
  const calls = [];
  const r = await D.runDebrief({ event: B, text: "Quedó mandar la minuta", now: NOW, model: "haiku", run: fakeTurn(STRUCT, calls) });
  assert.equal(calls.length, 1, "un solo turno");
  assert.equal(calls[0].model, "haiku");
  assert.equal(r.ok, true, r.error);
  const rec = r.debrief;
  assert.equal(rec.eventId, "b");
  assert.deepEqual(rec.actions.map((a) => [a.type, a.ok]), [["plan.add", true], ["followup.add", true], ["note.add", true]]);
  assert.ok(rec.actions.every((a) => a.undo && !a.undone));
  const plan = await readJson("plan.json");
  assert.deepEqual(plan.days["2026-11-19"].map((i) => i.text), ["Mandar la minuta"]);
  assert.equal((await readJson("notes.json")).notes.length, 1);
  assert.equal((await readJson("followups.json")).items.length, 1);
  assert.match(rec.drafts[0].url, /^https:\/\/teams\.microsoft\.com\/l\/chat\/0\/0\?users=juan%40acme\.test&message=/);
  assert.equal(rec.drafts[1].url, null, "sin mail: solo copiar");
  const saved = await readJson("debriefs.json");
  assert.equal(saved.items[0].id, rec.id);
});

test("debriefResultNotice: botones de borradores (abrir o copiar) y Deshacer todo", () => {
  const rec = { id: "d1", eventId: "b", subject: "Reunión b", summary: "Listo", actions: [{ id: "a0", type: "plan.add", ok: true, summary: "Agregué Mandar la minuta", undo: { type: "plan.remove" }, undone: false }, { id: "a1", type: "note.add", ok: false, error: "x", undo: null, undone: false }], drafts: [{ to: "Juan Perez", text: "Hola", url: "https://teams.microsoft.com/l/chat/0/0?users=a%40b.c&message=Hola" }, { to: "Sofia Ruiz", text: "Chau", url: null }] };
  const n = debriefResultNotice(rec);
  assert.equal(n.kind, "debrief");
  assert.match(n.text, /Agregué Mandar la minuta/);
  assert.match(n.text, /No pude/);
  const b = n.view.buttons;
  assert.equal(n.view.layout, "notice");
  assert.deepEqual(b.map((x) => x.act), ["dismiss", "copy", "copy", "undoall"]);
  assert.equal(b[1].url, rec.drafts[0].url);
  assert.equal(b[1].copy, "Hola");
  assert.equal(b[2].url, undefined);
  assert.equal(b[3].id, "d1");
  const none = debriefResultNotice({ ...rec, actions: [], drafts: [] });
  assert.deepEqual(none.view.buttons.map((x) => x.act), ["dismiss"], "sin nada que deshacer no hay Deshacer todo");
});

test("undoDebrief: Deshacer todo revierte lo del reparto de un clic, una sola vez", async () => {
  const { items } = await readJson("debriefs.json");
  const r = await D.undoDebrief(items[0].id);
  assert.equal(r.ok, true, r.error);
  assert.equal(r.undone, 3);
  assert.deepEqual((await readJson("plan.json")).days["2026-11-19"] || [], []);
  assert.equal((await readJson("notes.json")).notes.length, 0);
  assert.equal((await readJson("followups.json")).items.length, 0);
  assert.ok((await readJson("debriefs.json")).items[0].actions.every((a) => a.undone));
  const again = await D.undoDebrief(items[0].id);
  assert.equal(again.ok, false);
  assert.equal(again.status, 409);
  assert.equal((await D.undoDebrief("no-existe")).status, 404);
});

test("runDebrief: un turno que falla o trae basura no aplica nada", async () => {
  const before = JSON.stringify(await readJson("plan.json"));
  const bad = await D.runDebrief({ event: B, text: "x", now: NOW, model: "haiku", run: fakeTurn({ nada: true }) });
  assert.equal(bad.ok, false);
  const thrown = await D.runDebrief({ event: B, text: "x", now: NOW, model: "haiku", run: async () => { throw new Error("sin claude"); } });
  assert.equal(thrown.ok, false);
  const limited = await D.runDebrief({ event: B, text: "x", now: NOW, model: "haiku", run: async () => ({ limited: true, result: null }) });
  assert.equal(limited.ok, false);
  assert.equal(JSON.stringify(await readJson("plan.json")), before);
});

test("prepWithBrief: la burbuja de preparación suma el brief abajo, una línea por dato", async () => {
  const { prepWithBrief } = await import("../lib/widget.mjs");
  const prep = { kind: "prep", title: "Preparación: Daily", text: "15:30: Revisar el PR. Es para Daily a las 17:30.", view: { layout: "notice" } };
  const n = prepWithBrief(prep, ["Van: Juan Perez.", "Teams, Juan Perez: mañana lo vemos"]);
  assert.equal(n.text, `${prep.text}\nVan: Juan Perez.\nTeams, Juan Perez: mañana lo vemos`);
  assert.equal(n.view, prep.view, "la vista (botones de posponer) no cambia");
  assert.equal(prepWithBrief(prep, []), prep, "sin brief queda igual");
  assert.equal(prepWithBrief(prep, null), prep);
});
