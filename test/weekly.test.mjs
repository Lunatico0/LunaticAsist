import "./helpers/profile.mjs";
// 5.4 Repaso del viernes: el disparo (viernes a la hora del cierre, una vez por semana), el armado
// local (reuniones, PRs mergeados, plan hecho y pendiente, sesiones, uso), la propuesta del lunes
// (una llamada barata, validada), aceptar con Deshacer, editar, descartar, el archivo
// data/weekly/<fecha>.md y el modo ahorro. Data temporal y claude falso: no gasta uso real.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

const DATA = mkdtempSync(path.join(tmpdir(), "asis-weekly-"));
process.env.ASISTENTE_DATA = DATA;
const W = await import("../lib/weekly.mjs");
const { weeklyDue } = await import("../lib/schedule.mjs");
const { readJson, writeJsonAtomic } = await import("../lib/store.mjs");
const { weeklyNotice } = await import("../lib/widget.mjs");
const { passesFocus } = await import("../lib/focus.mjs");

// Perfil de test: hora Argentina (UTC-3). El viernes 27/11/2026 a las 18:05 son las 21:05Z.
const FRI = "2026-11-27";
const at = (key, hhmm) => new Date(`${key}T${hhmm}:00-03:00`);
const ev = (id, start, end, over = {}) => ({ id, subject: `Reunión ${id}`, start: start.toISOString(), end: end.toISOString(), isAllDay: false, isCancelled: false, organizer: null, ...over });
const DASH = /[\u2013\u2014]/;

test("weeklyDue: el viernes desde la hora del cierre, una vez por semana", () => {
  const s = { closeTime: "18:00" };
  assert.equal(weeklyDue(at(FRI, "18:05"), s, {}), true);
  assert.equal(weeklyDue(at(FRI, "17:59"), s, {}), false, "antes del cierre no");
  assert.equal(weeklyDue(at("2026-11-26", "18:05"), s, {}), false, "el jueves no");
  assert.equal(weeklyDue(at(FRI, "18:05"), s, { weekly: { date: FRI } }), false, "ya armado esta semana");
  assert.equal(weeklyDue(at("2026-12-04", "18:30"), s, { weekly: { date: FRI } }), true, "el viernes siguiente sí");
  assert.equal(weeklyDue(at(FRI, "18:05"), { ...s, active: false }, {}), false, "asistente inactivo");
  assert.equal(weeklyDue(at(FRI, "18:05"), { ...s, workdays: [1, 2, 3, 4] }, {}), false, "viernes no hábil");
  assert.equal(weeklyDue(at("2026-11-26", "18:05"), s, {}, { weekday: 4 }), true, "el día se puede cambiar (server de test)");
});

test("weekRange: de lunes a la fecha, y el lunes siguiente", () => {
  assert.deepEqual(W.weekRange(FRI), { start: "2026-11-23", end: FRI, monday: "2026-11-30", days: ["2026-11-23", "2026-11-24", "2026-11-25", "2026-11-26", FRI] });
  assert.equal(W.weekRange("2026-11-26").monday, "2026-11-30");
  assert.equal(W.weekRange("2026-11-23").start, "2026-11-23");
});

test("meetingTime: suma las reuniones de la semana sin canceladas, de día completo, foco ni otras semanas", () => {
  const r = W.weekRange(FRI);
  const events = [
    ev("lun", at("2026-11-23", "10:00"), at("2026-11-23", "11:00")),
    ev("mar1", at("2026-11-24", "14:00"), at("2026-11-24", "14:30")),
    ev("mar2", at("2026-11-24", "14:15"), at("2026-11-24", "15:00")), // se pisa con mar1: cuenta una vez
    ev("canc", at("2026-11-25", "10:00"), at("2026-11-25", "12:00"), { isCancelled: true }),
    ev("todo", at("2026-11-25", "00:00"), at("2026-11-26", "00:00"), { isAllDay: true }),
    ev("foco", at("2026-11-26", "09:00"), at("2026-11-26", "11:00"), { subject: "Foco" }),
    ev("vieja", at("2026-11-20", "10:00"), at("2026-11-20", "11:00")),
    ev("prox", at("2026-11-30", "10:00"), at("2026-11-30", "11:00")),
  ];
  assert.deepEqual(W.meetingTime(events, r), { count: 3, minutes: 120 });
  assert.deepEqual(W.meetingTime(null, r), { count: 0, minutes: 0 });
  assert.equal(W.hoursText(120), "2 h");
  assert.equal(W.hoursText(95), "1 h 35 min");
  assert.equal(W.hoursText(40), "40 min");
});

test("planWeek: lo hecho y lo pendiente de lunes a viernes", () => {
  const plan = { version: 1, days: {
    "2026-11-20": [{ id: "v", text: "Semana pasada", done: false }],
    "2026-11-23": [{ id: "a", text: "Mandar la minuta", done: true }, { id: "b", text: "Revisar el PR de caja", time: "10:00", done: false }],
    [FRI]: [{ id: "c", text: "Cerrar el sprint", done: false }],
    "2026-11-30": [{ id: "x", text: "Lunes", done: false }],
  } };
  const p = W.planWeek(plan, W.weekRange(FRI));
  assert.deepEqual(p.done, [{ date: "2026-11-23", text: "Mandar la minuta" }]);
  assert.deepEqual(p.pending, [{ date: "2026-11-23", time: "10:00", text: "Revisar el PR de caja" }, { date: FRI, time: null, text: "Cerrar el sprint" }]);
  assert.deepEqual(W.planWeek(null, W.weekRange(FRI)), { done: [], pending: [] });
});

test("sessionsWeek: qué hizo cada sesión, de la que más trabajó a la que menos", () => {
  const r = W.weekRange(FRI);
  const msgs = [
    { from: "kiosko-api", project: "Kiosko MiniPOS", at: at("2026-11-23", "11:00").toISOString(), summary: "Arreglé el cobro" },
    { from: "kiosko-api", project: "Kiosko MiniPOS", at: at("2026-11-25", "11:00").toISOString(), summary: "Subí el PR del cobro" },
    { from: "caja-web", project: null, at: at("2026-11-24", "09:00").toISOString(), summary: null, text: "Dejé el build en verde" },
    { from: "kiosko-api", project: "Kiosko MiniPOS", at: at("2026-11-19", "11:00").toISOString(), summary: "De la semana pasada" },
  ];
  assert.deepEqual(W.sessionsWeek(msgs, r), [
    { name: "kiosko-api", project: "Kiosko MiniPOS", count: 2, last: ["Subí el PR del cobro", "Arreglé el cobro"] },
    { name: "caja-web", project: null, count: 1, last: ["Dejé el build en verde"] },
  ]);
});

test("fetchMergedPrs: gh local con los PRs tuyos mergeados desde el lunes; sin gh no rompe", async () => {
  const calls = [];
  const run = async (cmd, args) => {
    calls.push([cmd, ...args]);
    return { ok: true, stdout: JSON.stringify([{ number: 12, title: "Cobro con QR", url: "https://github.com/acme/kiosko/pull/12", repository: { nameWithOwner: "acme/kiosko", name: "kiosko" }, closedAt: "2026-11-24T15:00:00Z" }, { title: "sin número" }]) };
  };
  const r = await W.fetchMergedPrs({ run, since: "2026-11-23" });
  assert.equal(r.status, "ok");
  assert.deepEqual(r.prs, [{ repo: "acme/kiosko", number: 12, title: "Cobro con QR", url: "https://github.com/acme/kiosko/pull/12", mergedAt: "2026-11-24T15:00:00Z" }]);
  assert.equal(calls[0][0], "gh");
  assert.ok(calls[0].includes("--merged"));
  assert.ok(calls[0].includes("--author=@me"));
  assert.ok(calls[0].includes("--merged-at=>=2026-11-23"), calls[0].join(" "));
  const none = await W.fetchMergedPrs({ run: async () => ({ ok: false, missing: true, stderr: "" }), since: "2026-11-23" });
  assert.deepEqual(none, { status: "sin-gh", prs: [] });
  const boom = await W.fetchMergedPrs({ run: async () => { throw new Error("explotó"); }, since: "2026-11-23" });
  assert.equal(boom.status, "error");
});

function sampleReview() {
  return W.buildWeeklyReview({
    date: FRI,
    events: [ev("lun", at("2026-11-23", "10:00"), at("2026-11-23", "11:30"))],
    plan: { version: 1, days: { "2026-11-23": [{ id: "a", text: "Mandar la minuta", done: true }], [FRI]: [{ id: "c", text: "Cerrar el sprint", done: false }] } },
    messages: [{ from: "kiosko-api", project: "Kiosko MiniPOS", at: at("2026-11-24", "10:00").toISOString(), summary: "Subí el PR del cobro" }],
    gh: { status: "ok", prs: [{ repo: "acme/kiosko", number: 12, title: "Cobro con QR", url: "https://github.com/acme/kiosko/pull/12", mergedAt: "2026-11-24T15:00:00Z" }] },
    usage: { windows: { seven_day: { pct: 62, resetsAt: "2026-11-29T12:00:00Z" } } },
    now: at(FRI, "18:05"),
  });
}

test("buildWeeklyReview y weeklyLines: todo lo local, con el uso total (no hay medición por sesión)", () => {
  const r = sampleReview();
  assert.equal(r.date, FRI);
  assert.equal(r.monday, "2026-11-30");
  assert.deepEqual(r.meetings, { count: 1, minutes: 90 });
  assert.equal(r.prs.status, "ok");
  assert.equal(r.usage.weeklyPct, 62);
  assert.equal(r.usage.perSession, undefined);
  assert.equal(r.usage.approx, true);
  const lines = W.weeklyLines(r);
  assert.ok(lines.includes("Reuniones: 1, 1 h 30 min."), JSON.stringify(lines));
  assert.ok(lines.includes("PRs mergeados: 1."), JSON.stringify(lines));
  assert.ok(lines.includes("Plan: 1 hecho, 1 pendiente."), JSON.stringify(lines));
  assert.ok(lines.includes("Sesiones: kiosko-api (1)."), JSON.stringify(lines));
  assert.ok(lines.includes("Uso semanal: 62 % (total de la cuenta)."), JSON.stringify(lines));
  const noGh = W.weeklyLines({ ...r, prs: { status: "sin-gh", prs: [] } });
  assert.ok(noGh.includes("PRs mergeados: no pude leer gh (sin-gh)."), JSON.stringify(noGh));
});

test("weeklyCallPlan: corte del 95 % saltea la llamada; el modelo de weekly no cambia en modo ahorro", () => {
  assert.deepEqual(W.weeklyCallPlan({ settings: { syncModel: "sonnet" }, sv: { backgroundAllowed: false } }), { call: false, model: null, reason: "corte" });
  assert.deepEqual(W.weeklyCallPlan({ settings: { syncModel: "sonnet" }, sv: { backgroundAllowed: true, active: true, backgroundModel: "haiku" } }), { call: true, model: "sonnet", reason: null });
  assert.deepEqual(W.weeklyCallPlan({ settings: { syncModel: "sonnet" }, sv: { backgroundAllowed: true, active: false } }), { call: true, model: "sonnet", reason: null });
});

test("weeklyPrompt y parseWeeklyProposal: plan.add en el lunes, validados, sin guiones largos y con tope", () => {
  const r = sampleReview();
  const prompt = W.weeklyPrompt(r);
  assert.match(prompt, /2026-11-30/);
  assert.match(prompt, /Cerrar el sprint/);
  assert.ok(!DASH.test(prompt));
  const many = Array.from({ length: 12 }, (_, i) => ({ time: null, text: `Tarea ${i}` }));
  const p = W.parseWeeklyProposal({ summary: "Arrancar \u2014 con lo pendiente", items: [{ time: "09:00", text: "Cerrar el sprint \u2014 lo que quedó" }, { time: "25:00", text: "Hora rota" }, { time: null, text: "  " }, ...many] }, "2026-11-30");
  assert.equal(p.ok, true);
  assert.equal(p.summary, "Arrancar, con lo pendiente");
  assert.equal(p.items.length, W.WEEKLY_MAX_ITEMS);
  assert.deepEqual(p.items[0], { id: "w0", time: "09:00", text: "Cerrar el sprint, lo que quedó" });
  assert.equal(p.rejected, 2);
  assert.ok(p.items.every((i) => !DASH.test(i.text)));
  assert.equal(W.parseWeeklyProposal({ summary: "x" }, "2026-11-30").ok, false);
  assert.deepEqual(W.weeklyActions([{ time: "09:00", text: "A" }, { time: null, text: "B" }], "2026-11-30"), {
    ok: true, actions: [{ type: "plan.add", date: "2026-11-30", time: "09:00", text: "A" }, { type: "plan.add", date: "2026-11-30", time: null, text: "B" }],
  });
  assert.equal(W.weeklyActions([{ time: "9", text: "A" }], "2026-11-30").ok, false, "hora inválida");
  assert.equal(W.weeklyActions([], "2026-11-30").ok, false, "nada para aceptar");
});

test("runWeekly: arma, llama una vez y guarda data/weekly/<fecha>.json y .md", async () => {
  let calls = 0, model = null;
  const run = async (o) => { calls++; model = o.model; return { result: { ok: true, structured: { summary: "Arrancar por el sprint.", items: [{ time: "09:30", text: "Cerrar el sprint" }, { time: null, text: "Revisar el PR de caja" }] } } }; };
  const rec = await W.runWeekly({ review: sampleReview(), settings: { syncModel: "sonnet" }, sv: { backgroundAllowed: true, active: false }, run });
  assert.equal(calls, 1);
  assert.equal(model, "sonnet");
  assert.equal(rec.proposal.status, "ok");
  assert.equal(rec.proposal.items.length, 2);
  assert.equal(rec.decision, null);
  const saved = await readJson(path.join("weekly", `${FRI}.json`));
  assert.equal(saved.proposal.items[1].text, "Revisar el PR de caja");
  const md = readFileSync(path.join(DATA, "weekly", `${FRI}.md`), "utf8");
  assert.match(md, /^# Repaso de la semana/m);
  assert.match(md, /Reuniones: 1, 1 h 30 min\./);
  assert.match(md, /PR 12: Cobro con QR \(acme\/kiosko\)/);
  assert.match(md, /- 09:30 Cerrar el sprint/);
  assert.match(md, /Sin decidir todavía\./);
  assert.ok(!DASH.test(md));
  assert.equal((await W.latestWeekly()).date, FRI);
});

test("runWeekly en modo ahorro (corte del 95 %): el repaso local se arma igual y la llamada se saltea", async () => {
  let calls = 0;
  const review = { ...sampleReview(), date: "2026-11-20", monday: "2026-11-23" };
  const rec = await W.runWeekly({ review, settings: {}, sv: { backgroundAllowed: false }, run: async () => { calls++; } });
  assert.equal(calls, 0);
  assert.equal(rec.proposal.status, "corte");
  assert.deepEqual(rec.proposal.items, []);
  const md = readFileSync(path.join(DATA, "weekly", "2026-11-20.md"), "utf8");
  assert.match(md, /No propuse el plan del lunes: modo ahorro, corte del 95 % semanal\./);
  assert.match(md, /Reuniones: 1, 1 h 30 min\./);
});

test("runWeekly: si la llamada falla queda el repaso con el error, sin plan", async () => {
  const review = { ...sampleReview(), date: "2026-11-13", monday: "2026-11-16" };
  const rec = await W.runWeekly({ review, settings: {}, sv: { backgroundAllowed: true }, run: async () => ({ timedOut: true }) });
  assert.equal(rec.proposal.status, "error");
  assert.match(readFileSync(path.join(DATA, "weekly", "2026-11-13.md"), "utf8"), /No pude proponer el plan del lunes/);
});

async function seed(date, monday) {
  const rec = { version: 1, date, monday, builtAt: new Date().toISOString(), review: { ...sampleReview(), date, monday }, proposal: { status: "ok", summary: "", items: [{ id: "w0", time: "09:00", text: "Uno" }, { id: "w1", time: null, text: "Dos" }] }, decision: null };
  await writeJsonAtomic(path.join("weekly", `${date}.json`), rec);
  return rec;
}

test("acceptWeekly: aplica lo editado como plan.add en el lunes; Deshacer lo saca una vez", async () => {
  await seed("2026-10-30", "2026-11-02");
  const r = await W.acceptWeekly("2026-10-30", [{ time: "10:00", text: "Uno editado" }]);
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal(r.weekly.decision.status, "accepted");
  const day = (await readJson("plan.json")).days["2026-11-02"];
  assert.deepEqual(day.map((i) => [i.time, i.text]), [["10:00", "Uno editado"]], "solo lo que quedó después de editar");
  assert.match(readFileSync(path.join(DATA, "weekly", "2026-10-30.md"), "utf8"), /Aceptado: 1 en el plan del lunes/);
  assert.equal((await W.acceptWeekly("2026-10-30", [{ time: null, text: "Otra" }])).status, 409, "una sola decisión");
  const u = await W.undoWeekly("2026-10-30");
  assert.equal(u.ok, true, JSON.stringify(u));
  assert.equal(u.undone, 1);
  assert.deepEqual((await readJson("plan.json")).days["2026-11-02"] || [], []);
  assert.match(readFileSync(path.join(DATA, "weekly", "2026-10-30.md"), "utf8"), /Deshecho/);
  assert.equal((await W.undoWeekly("2026-10-30")).status, 409);
  assert.equal((await W.undoWeekly("2001-01-05")).status, 404);
});

test("acceptWeekly valida lo editado; discardWeekly descarta sin tocar el plan", async () => {
  await seed("2026-10-23", "2026-10-26");
  assert.equal((await W.acceptWeekly("2026-10-23", [])).status, 400);
  assert.equal((await W.acceptWeekly("2026-10-23", [{ time: "99:00", text: "Mala" }])).status, 400);
  assert.equal((await W.acceptWeekly("2001-01-05", [{ time: null, text: "x" }])).status, 404);
  const before = JSON.stringify((await readJson("plan.json", {})).days || {});
  const d = await W.discardWeekly("2026-10-23");
  assert.equal(d.ok, true);
  assert.equal(d.weekly.decision.status, "discarded");
  assert.equal(JSON.stringify((await readJson("plan.json", {})).days || {}), before);
  assert.match(readFileSync(path.join(DATA, "weekly", "2026-10-23.md"), "utf8"), /Descartado/);
  assert.equal((await W.discardWeekly("2026-10-23")).status, 409);
  assert.equal((await W.acceptWeekly("2026-10-23", [{ time: null, text: "x" }])).status, 409);
  assert.ok(existsSync(path.join(DATA, "weekly", "2026-10-23.json")));
});

test("weeklyNotice: aviso del widget con el resumen y Ver en Hoy", () => {
  const rec = { date: FRI, review: sampleReview(), proposal: { status: "corte", items: [] } };
  const n = weeklyNotice(rec);
  assert.equal(n.kind, "weekly");
  assert.equal(n.title, "Repaso de la semana");
  assert.equal(n.open, "#/hoy");
  assert.match(n.text, /Reuniones: 1, 1 h 30 min\./);
  assert.match(n.text, /No propuse el plan del lunes/);
  assert.ok(n.view.buttons.some((b) => b.act === "open" && b.hash === "#/hoy"), JSON.stringify(n.view));
  const ok = weeklyNotice({ ...rec, proposal: { status: "ok", items: [{ id: "w0", time: null, text: "A" }] } });
  assert.match(ok.text, /Propuesta para el lunes: 1 ítem\./);
  assert.ok(!DASH.test(n.text + ok.text));
  assert.equal(passesFocus(n), true, "como el cierre, pasa el modo foco");
});

test("buildWeeklyReview: byDay desde el log y byConversation con costo aproximado de la semana", () => {
  const msg = (key, hhmm, cost) => ({ role: "assistant", ts: at(key, hhmm).toISOString(), cost });
  const r = W.buildWeeklyReview({
    date: FRI, events: [], plan: null, messages: [], gh: { status: "ok", prs: [] },
    usage: { windows: { seven_day: { pct: 62, resetsAt: "2026-11-29T12:00:00Z" } } },
    dayLog: { "2026-11-22": { startPct: 0, pct: 5 }, "2026-11-23": { startPct: 10, pct: 22 }, "2026-11-25": { startPct: 30, pct: 28 } },
    conversations: [
      { title: "Chica", messages: [msg("2026-11-24", "10:00", 0.304), msg("2026-11-20", "10:00", 9)] },
      { title: "Grande", messages: [msg("2026-11-25", "10:00", 1.2), msg("2026-11-26", "10:00", 0.55)] },
      { title: "", messages: [msg("2026-11-26", "11:00", 0.1)] },
      { title: "Gratis", messages: [msg("2026-11-26", "11:00", 0), { role: "user", ts: at("2026-11-26", "11:00").toISOString() }] },
    ],
    now: at(FRI, "18:05"),
  });
  assert.deepEqual(r.usage.byDay, [{ date: "2026-11-23", usedPct: 12 }, { date: "2026-11-25", usedPct: 0 }]);
  assert.deepEqual(r.usage.byConversation, [{ title: "Grande", usd: 1.75 }, { title: "Chica", usd: 0.3 }, { title: "Sin título", usd: 0.1 }]);
  const none = W.buildWeeklyReview({ date: FRI, events: [], plan: null, messages: [], gh: null, usage: null, now: at(FRI, "18:05") });
  assert.deepEqual(none.usage.byDay, []);
  assert.deepEqual(none.usage.byConversation, []);
});
