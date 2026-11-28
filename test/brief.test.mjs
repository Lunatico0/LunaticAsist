import "./helpers/profile.mjs";
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

process.env.ASISTENTE_DATA = mkdtempSync(path.join(tmpdir(), "asis-brief-"));
const B = await import("../lib/brief.mjs");
const { readJson, writeJsonAtomic } = await import("../lib/store.mjs");

const NOW = new Date("2026-11-18T16:00:00Z");
const EV = {
  id: "AAMk-ux", subject: "Daily Kiosko MiniPOS", start: "2026-11-18T17:30:00Z", end: "2026-11-18T17:45:00Z", isAllDay: false, isCancelled: false,
  organizer: { name: "Juan Perez", email: "juan@acme.test" },
  attendees: [{ name: "Ana Torres", email: "ana@acme.test" }, { name: "Juan Perez", email: "juan@acme.test" }, { name: "Sofia Ruiz", email: "sofia@acme.test" }],
};
const PLAN = { version: 1, days: { "2026-11-18": [
  { id: "p1", time: "15:30", text: "Revisar el PR del login", done: false, meetingRef: { id: "AAMk-ux", subject: "Daily Kiosko MiniPOS", date: "2026-11-18" }, leadMin: null },
  { id: "p2", time: "09:00", text: "Otra cosa", done: false },
] } };
const NAMES = { "kiosko-minipos": "Kiosko MiniPOS", "caja-minipos": "Caja MiniPOS", acme: "Acme" };
const SESSIONS = [
  { name: "kiosko-login", project: "kiosko-minipos", cwd: "C:/ws/kiosko-minipos", state: "te necesita", git: { branch: "feat/login" }, gh: { pr: { number: 12, url: "https://github.com/x/y/pull/12" }, ci: { conclusion: "failure", status: "completed" } } },
  { name: "caja", project: "caja-minipos", cwd: "C:/ws/caja-minipos", state: "trabajando", git: null, gh: null },
];
const USERS = ["Ana Torres", "Ana"];
const local = (over = {}) => B.buildLocalBrief({ event: EV, plan: PLAN, events: [EV], sessions: SESSIONS, projectNames: NAMES, userNames: USERS, now: NOW, ...over });

test("briefAttendees: los del evento sin vos, organizador incluido y sin repetir", () => {
  assert.deepEqual(B.briefAttendees(EV, USERS), ["Juan Perez", "Sofia Ruiz"]);
  assert.deepEqual(B.briefAttendees({ ...EV, attendees: [] }, USERS), ["Juan Perez"]);
  assert.deepEqual(B.briefAttendees({ subject: "x" }, USERS), []);
});

test("meetingProject: el nombre del proyecto en el título; gana el más largo", () => {
  const c = B.projectCandidates(NAMES, SESSIONS);
  assert.deepEqual(B.meetingProject("Daily Kiosko MiniPOS", c), { key: "kiosko-minipos", name: "Kiosko MiniPOS" });
  assert.deepEqual(B.meetingProject("demo de caja-minipos", c), { key: "caja-minipos", name: "Caja MiniPOS" });
  assert.equal(B.meetingProject("Almuerzo", c), null);
  assert.equal(B.meetingProject("Kioskos varios", c), null, "palabra entera, no un pedazo");
});

test("buildLocalBrief: arma todo con datos locales, sin llamar a nadie", () => {
  const b = local();
  assert.equal(b.eventId, "AAMk-ux");
  assert.deepEqual(b.attendees, ["Juan Perez", "Sofia Ruiz"]);
  assert.equal(b.project.name, "Kiosko MiniPOS");
  assert.deepEqual(b.project.sessions, [{ name: "kiosko-login", state: "te necesita", branch: "feat/login", ci: "failure", pr: 12 }]);
  assert.deepEqual(b.items.map((i) => i.text), ["Revisar el PR del login"]);
  assert.deepEqual(b.teams, { status: "pending", messages: [] });
  assert.equal(b.builtAt, NOW.toISOString());
});

test("buildLocalBrief: sin proyecto en el título, project null", () => {
  assert.equal(local({ event: { ...EV, subject: "Almuerzo" } }).project, null);
});

test("briefLines: el texto para el widget y el calendario", () => {
  const b = { ...local(), teams: { status: "ok", messages: [{ from: "Juan Perez", text: "Mañana vemos el login", date: "2026-11-17T20:00:00Z" }] } };
  const lines = B.briefLines(b);
  assert.equal(lines[0], "Van: Juan Perez y Sofia Ruiz.");
  assert.match(lines[1], /Teams, Juan Perez: Mañana vemos el login/);
  assert.match(lines.join("\n"), /Proyecto Kiosko MiniPOS: kiosko-login \(te necesita, feat\/login, CI rojo, PR #12\)/);
  assert.match(lines.join("\n"), /Del plan: Revisar el PR del login\./);
  assert.match(B.briefLines({ ...b, teams: { status: "corte", messages: [] } }).join("\n"), /Teams: no lo busqué \(modo ahorro/);
  assert.match(B.briefLines({ ...b, teams: { status: "tope", messages: [] } }).join("\n"), /tope diario/);
  for (const l of B.briefLines(b)) assert.doesNotMatch(l, /[\u2013\u2014]/);
});

test("briefCallPlan: tope diario, modo ahorro con Haiku y corte del 95 % sin llamada", () => {
  const settings = { syncModel: "sonnet", briefDailyMax: 6 };
  assert.deepEqual(B.briefCallPlan({ settings, sv: null, count: 0 }), { call: true, model: "sonnet", reason: null });
  assert.deepEqual(B.briefCallPlan({ settings, sv: null, count: 6 }), { call: false, model: null, reason: "tope" });
  assert.deepEqual(B.briefCallPlan({ settings: { ...settings, briefDailyMax: 0 }, sv: null, count: 0 }), { call: false, model: null, reason: "tope" });
  const saving = { on: true, backgroundAllowed: true, backgroundModel: "haiku", intervalFactor: 2 };
  assert.deepEqual(B.briefCallPlan({ settings, sv: saving, count: 0 }), { call: true, model: "haiku", reason: null });
  const cut = { on: true, backgroundAllowed: false, backgroundModel: "haiku", intervalFactor: 2 };
  assert.deepEqual(B.briefCallPlan({ settings, sv: cut, count: 0 }), { call: false, model: null, reason: "corte" });
  assert.equal(B.briefCallPlan({ settings: { syncModel: "sonnet" }, sv: null, count: 5 }).call, true, "sin ajuste: tope 6");
  assert.equal(B.briefCallPlan({ settings: { syncModel: "sonnet" }, sv: null, count: 6 }).call, false);
});

test("parseTeamsBrief: valida, recorta y ordena lo que devuelve el conector", () => {
  const ok = B.parseTeamsBrief({ messages: [
    { from: "Sofia Ruiz", text: "Ya subí el build", date: "2026-11-16T10:00:00Z" },
    { from: "Juan Perez", text: "Mañana vemos el login \u2014 traé la demo", date: "2026-11-17T20:00:00Z" },
    { from: "", text: "sin autor", date: null },
    { from: "X", text: 42 },
    { from: "Y", text: "y".repeat(500), date: "no es fecha" },
    { from: "Z", text: "cuarto", date: "2026-11-15T10:00:00Z" },
  ] });
  assert.equal(ok.ok, true);
  assert.equal(ok.messages.length, 3, "máximo 3");
  assert.equal(ok.messages[0].from, "Juan Perez", "el más nuevo primero");
  assert.equal(ok.messages[0].text, "Mañana vemos el login, traé la demo", "sin guiones largos");
  assert.equal(ok.messages[2].from, "Z", "los sin fecha van al final y quedan afuera");
  const [y] = B.parseTeamsBrief({ messages: [{ from: "Y", text: "y".repeat(500), date: "no es fecha" }] }).messages;
  assert.ok(y.text.length <= 201);
  assert.equal(y.date, null);
  assert.equal(B.parseTeamsBrief(null).ok, false);
  assert.equal(B.parseTeamsBrief({ messages: "x" }).ok, false);
  assert.deepEqual(B.parseTeamsBrief({ messages: [] }), { ok: true, messages: [] });
});

test("teamsBriefPrompt: solo lectura, una búsqueda, con los nombres", () => {
  const p = B.teamsBriefPrompt(["Juan Perez", "Sofia Ruiz"], NOW);
  assert.match(p, /chat_message_search/);
  assert.match(p, /Juan Perez/);
  assert.match(p, /Sofia Ruiz/);
  assert.doesNotMatch(p, /[\u2013\u2014]/);
});

const fakeRun = (structured, calls) => async (req) => { calls.push(req); return { result: { ok: true, structured, cost: 0.001 } }; };
const CTX = { plan: PLAN, events: [EV], sessions: SESSIONS, projectNames: NAMES, userNames: USERS };

test("ensureBrief: una llamada por reunión, persiste por evento y la segunda vez reusa", async () => {
  const calls = [];
  const settings = { syncModel: "sonnet", briefDailyMax: 6 };
  const run = fakeRun({ messages: [{ from: "Juan Perez", text: "Mañana vemos el login", date: "2026-11-17T20:00:00Z" }] }, calls);
  const b = await B.ensureBrief({ ...CTX, event: EV, settings, sv: null, now: NOW, run });
  assert.equal(calls.length, 1);
  assert.equal(calls[0].model, "sonnet");
  assert.match(calls[0].prompt, /Juan Perez/);
  assert.equal(b.teams.status, "ok");
  assert.equal(b.teams.messages[0].text, "Mañana vemos el login");
  const doc = await readJson("briefs.json");
  assert.equal(doc.items["AAMk-ux"].teams.status, "ok");
  assert.deepEqual(doc.calls, { date: "2026-11-18", count: 1 });
  assert.deepEqual(await B.getBrief("AAMk-ux"), doc.items["AAMk-ux"]);
  const again = await B.ensureBrief({ ...CTX, event: EV, settings, sv: null, now: new Date(NOW.getTime() + 600000), run });
  assert.equal(calls.length, 1, "la segunda vez no llama");
  assert.equal(again.teams.messages[0].from, "Juan Perez");
});

test("ensureBrief: con el corte del 95 % arma solo lo local y no llama", async () => {
  const calls = [];
  const ev = { ...EV, id: "AAMk-cut" };
  const cut = { on: true, backgroundAllowed: false, backgroundModel: "haiku", intervalFactor: 2 };
  const b = await B.ensureBrief({ ...CTX, event: ev, settings: { syncModel: "sonnet", briefDailyMax: 6 }, sv: cut, now: NOW, run: fakeRun({ messages: [] }, calls) });
  assert.equal(calls.length, 0);
  assert.equal(b.teams.status, "corte");
  assert.equal(b.project.name, "Kiosko MiniPOS", "lo local sí");
  assert.equal((await readJson("briefs.json")).calls.count, 1, "no consume el tope");
});

test("ensureBrief: modo ahorro llama con Haiku", async () => {
  const calls = [];
  const saving = { on: true, backgroundAllowed: true, backgroundModel: "haiku", intervalFactor: 2 };
  await B.ensureBrief({ ...CTX, event: { ...EV, id: "AAMk-save" }, settings: { syncModel: "sonnet", briefDailyMax: 6 }, sv: saving, now: NOW, run: fakeRun({ messages: [] }, calls) });
  assert.equal(calls.length, 1);
  assert.equal(calls[0].model, "haiku");
});

test("ensureBrief: el tope diario corta la llamada y se reinicia al otro día", async () => {
  const doc = await readJson("briefs.json");
  await writeJsonAtomic("briefs.json", { ...doc, calls: { date: "2026-11-18", count: 2 } });
  const calls = [];
  const settings = { syncModel: "sonnet", briefDailyMax: 2 };
  const b = await B.ensureBrief({ ...CTX, event: { ...EV, id: "AAMk-tope" }, settings, sv: null, now: NOW, run: fakeRun({ messages: [] }, calls) });
  assert.equal(calls.length, 0);
  assert.equal(b.teams.status, "tope");
  const next = await B.ensureBrief({ ...CTX, event: { ...EV, id: "AAMk-otrodia", start: "2026-11-19T17:30:00Z" }, settings, sv: null, now: new Date("2026-11-19T12:00:00Z"), run: fakeRun({ messages: [] }, calls) });
  assert.equal(calls.length, 1);
  assert.equal(next.teams.status, "ok");
  assert.deepEqual((await readJson("briefs.json")).calls, { date: "2026-11-19", count: 1 });
});

test("ensureBrief: una respuesta inválida del conector queda como error, con lo local igual", async () => {
  const b = await B.ensureBrief({ ...CTX, event: { ...EV, id: "AAMk-bad" }, settings: { syncModel: "sonnet", briefDailyMax: 50 }, sv: null, now: NOW, run: fakeRun({ nada: 1 }, []) });
  assert.equal(b.teams.status, "error");
  assert.deepEqual(b.attendees, ["Juan Perez", "Sofia Ruiz"]);
  const failed = await B.ensureBrief({ ...CTX, event: { ...EV, id: "AAMk-throw" }, settings: { syncModel: "sonnet", briefDailyMax: 50 }, sv: null, now: NOW, run: async () => { throw new Error("sin claude"); } });
  assert.equal(failed.teams.status, "error");
});

test("ensureBrief: sin gente con quien hablar no llama", async () => {
  const calls = [];
  const ev = { ...EV, id: "AAMk-solo", organizer: { name: "Ana Torres" }, attendees: [] };
  const b = await B.ensureBrief({ ...CTX, event: ev, settings: { syncModel: "sonnet", briefDailyMax: 50 }, sv: null, now: NOW, run: fakeRun({ messages: [] }, calls) });
  assert.equal(calls.length, 0);
  assert.equal(b.teams.status, "sin-gente");
});

test("pruneBriefs: borra los de reuniones de hace más de 7 días", () => {
  const items = { a: { start: "2026-11-01T10:00:00Z" }, b: { start: "2026-11-17T10:00:00Z" } };
  assert.deepEqual(Object.keys(B.pruneBriefs(items, NOW)), ["b"]);
});
