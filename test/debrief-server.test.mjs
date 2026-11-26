import "./helpers/profile.mjs";
// 4.1 y 4.2 en el server: el brief de la reunión en GET /api/calendar y en la burbuja de preparación
// (en el corte del 95 % sin llamar a Teams), el "¿Cómo salió?" que sale solo al terminar una reunión,
// la ruta que reparte y Deshacer todo. Data temporal y claude falso (o ninguno): no gasta uso real.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, readFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";

// La data del test A la arman los módulos de verdad (mismo ASISTENTE_DATA que el server que se lanza).
const DATA_A = mkdtempSync(path.join(tmpdir(), "asis-debrief-srv-"));
process.env.ASISTENTE_DATA = DATA_A;
const { runDebrief } = await import("../lib/debrief.mjs");
const { ensureBrief } = await import("../lib/brief.mjs");
const { localDateKey } = await import("../lib/time.mjs");

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const JSON_HEADERS = { "Content-Type": "application/json" };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const iso = (minFromNow) => new Date(Date.now() + minFromNow * 60000).toISOString();
const ev = (id, subject, start, end, attendees = []) => ({ id, subject, start, end, isAllDay: false, isCancelled: false, organizer: null, attendees, location: "", teamsUrl: null, webLink: null });
const write = (data, name, doc) => writeFileSync(path.join(data, name), JSON.stringify(doc));
const read = (data, name) => (existsSync(path.join(data, name)) ? JSON.parse(readFileSync(path.join(data, name), "utf8")) : null);

function usageState(weekly) {
  const at = iso(-1);
  return { usage: { status: "allowed", at, windows: { five_hour: { pct: 20, resetsAt: iso(120), at }, seven_day: { pct: weekly, resetsAt: iso(1440), at } } } };
}

async function startServer({ port, data, scheduler = false }) {
  const env = { ...process.env, ASISTENTE_PORT: String(port), ASISTENTE_DATA: data, ASISTENTE_NO_DESKTOP: "1" };
  if (scheduler) Object.assign(env, { ASISTENTE_SCHEDULER: "1", ASISTENTE_FAKE_CLAUDE: process.execPath });
  const server = spawn(process.execPath, [path.join(ROOT, "server.mjs")], { env, stdio: "ignore", windowsHide: true });
  const base = `http://127.0.0.1:${port}`;
  for (let i = 0; i < 60; i++) { try { if ((await fetch(`${base}/api/health`)).ok) break; } catch { /* arranca */ } await sleep(150); }
  const ctrl = new AbortController();
  const box = { sse: "" };
  const evs = await fetch(`${base}/api/events`, { signal: ctrl.signal });
  (async () => { try { for await (const c of evs.body) box.sse += Buffer.from(c).toString("utf8"); } catch { /* cortado */ } })();
  const widgetEvents = () => box.sse.split("\n").filter((l) => l.startsWith("data:") && l.includes('"type":"widget"')).map((l) => JSON.parse(l.slice(5)));
  const stop = async () => {
    ctrl.abort();
    const gone = new Promise((r) => server.once("exit", r));
    server.kill();
    await gone;
  };
  const post = (p, body) => fetch(`${base}${p}`, { method: "POST", headers: JSON_HEADERS, body: JSON.stringify(body || {}) });
  return { base, post, widgetEvents, stop };
}

test("server: GET /api/calendar trae el brief; POST /api/debriefs valida y Deshacer todo revierte el reparto una vez", { timeout: 60000 }, async () => {
  const data = DATA_A;
  const done = ev("ev-1", "Revisión Kiosko MiniPOS", iso(-50), iso(-20), [{ name: "Juan Perez", email: "juan@acme.test" }]);
  write(data, "settings.json", { active: true, workdays: [0, 1, 2, 3, 4, 5, 6], liveChat: false });
  write(data, "calendar.json", { version: 1, syncedAt: iso(0), source: "outlook", timezone: "UTC", events: [done] });
  write(data, "people.json", { version: 1, people: { "juan perez": "juan@acme.test" } });
  // Brief armado con un conector falso: una sola llamada, guardado por reunión.
  const teams = async () => ({ result: { ok: true, structured: { messages: [{ from: "Juan Perez", text: "Mañana vemos el cierre de caja", at: iso(-600) }] } } });
  await ensureBrief({ event: done, plan: null, events: [done], sessions: [], projectNames: {}, userNames: ["Ana Torres", "Ana"], settings: { briefDailyMax: 6 }, sv: { backgroundAllowed: true }, now: new Date(), run: teams });
  // Reparto con un turno falso: plan, seguimiento, nota y un borrador.
  const today = localDateKey(new Date());
  const turn = async () => ({ result: { ok: true, structured: {
    summary: "Quedó mandar la minuta.",
    actions: [
      { type: "plan.add", date: today, time: null, text: "Mandar la minuta" },
      { type: "followup.add", who: "Juan Perez", about: "el presupuesto", minutes: 240 },
      { type: "note.add", text: "La caja podría recordar el último turno" },
    ],
    drafts: [{ to: "Juan Perez", text: "Te paso la minuta hoy" }],
  } } });
  const rec = (await runDebrief({ event: done, text: "Quedó mandar la minuta", now: new Date(), model: "haiku", run: turn })).debrief;
  assert.ok(rec, "el reparto quedó guardado");

  const srv = await startServer({ port: 4624, data });
  try {
    const cal = await (await fetch(`${srv.base}/api/calendar`)).json();
    const b = cal.events[0].brief;
    assert.ok(b, JSON.stringify(cal.events[0]));
    assert.ok(b.lines.includes("Van: Juan Perez."), JSON.stringify(b.lines));
    assert.ok(b.lines.some((l) => l.startsWith("Teams, Juan Perez: Mañana vemos")), JSON.stringify(b.lines));

    // Validación: sin texto 400, reunión que no existe 404.
    assert.equal((await srv.post("/api/debriefs", { eventId: "ev-1", text: "  " })).status, 400);
    assert.equal((await srv.post("/api/debriefs", { eventId: "no-existe", text: "algo" })).status, 404);
    // El server de test no tiene claude: el turno falla (502) y no se aplica nada.
    const planBefore = JSON.stringify(read(data, "plan.json"));
    const failed = await srv.post("/api/debriefs", { eventId: "ev-1", text: "Otra cosa" });
    assert.equal(failed.status, 502);
    assert.match((await failed.json()).error, /^No pude repartirlo/);
    assert.equal(JSON.stringify(read(data, "plan.json")), planBefore);

    // Deshacer todo: las tres acciones de un clic.
    const u = await srv.post(`/api/debriefs/${encodeURIComponent(rec.id)}/undo`);
    assert.equal(u.status, 200);
    const out = await u.json();
    assert.equal(out.undone, 3);
    assert.equal(out.summary, "Deshice 3 cambios");
    assert.deepEqual(read(data, "plan.json").days[today] || [], []);
    assert.equal(read(data, "notes.json").notes.length, 0);
    assert.equal(read(data, "followups.json").items.length, 0);
    assert.equal((await srv.post(`/api/debriefs/${encodeURIComponent(rec.id)}/undo`)).status, 409, "una sola vez");
    assert.equal((await srv.post("/api/debriefs/no-existe/undo")).status, 404);
  } finally {
    await srv.stop();
  }
});

/** Una reunión que terminó hace 5 min y otra en 30 min con su preparación ya vencida (60 min antes). */
function seedMeetings(data, settings) {
  const done = ev("ev-done", "Daily Peluqueria", iso(-35), iso(-5), [{ name: "Juan Perez" }]);
  const next = ev("ev-next", "Revisión Caja MiniPOS", iso(30), iso(60), [{ name: "Sofia Ruiz" }]);
  write(data, "settings.json", { active: true, workdays: [0, 1, 2, 3, 4, 5, 6], liveChat: false, savingMode: "auto", ...settings });
  write(data, "state.json", usageState(96));
  write(data, "calendar.json", { version: 1, syncedAt: iso(0), source: "outlook", timezone: "UTC", events: [done, next] });
  const date = localDateKey(new Date());
  write(data, "plan.json", { version: 1, days: { [date]: [{ id: "p-prep", time: null, text: "Repasar el cierre de caja", done: false, meetingRef: { id: "ev-next", subject: next.subject, date }, leadMin: 60 }] } });
}

test("server: al terminar una reunión pregunta ¿Cómo salió? y la preparación trae el brief sin llamar a Teams en el corte", { timeout: 60000 }, async () => {
  const data = mkdtempSync(path.join(tmpdir(), "asis-debrief-tick-"));
  seedMeetings(data, {});
  const srv = await startServer({ port: 4625, data, scheduler: true });
  try {
    let evs = [];
    for (let i = 0; i < 60; i++) {
      evs = srv.widgetEvents();
      if (evs.some((e) => e.kind === "debrief") && evs.some((e) => e.kind === "prep")) break;
      await sleep(150);
    }
    const ask = evs.find((e) => e.kind === "debrief");
    assert.ok(ask, JSON.stringify(evs));
    assert.equal(ask.title, "¿Cómo salió Daily Peluqueria?");
    assert.equal(ask.view.layout, "reply");
    assert.equal(ask.view.send, "/api/debriefs");
    assert.equal(ask.view.sendId, "ev-done");
    assert.ok(read(data, "state.json").debriefAsked.includes("ev-done"));

    const prep = evs.find((e) => e.kind === "prep");
    assert.ok(prep, JSON.stringify(evs));
    assert.match(prep.text, /Van: Sofia Ruiz\./);
    assert.match(prep.text, /Proyecto Caja MiniPOS/);
    assert.match(prep.text, /corte del 95 %/);
    const briefs = read(data, "briefs.json");
    assert.equal(briefs.items["ev-next"].teams.status, "corte");
    assert.ok(!briefs.calls || briefs.calls.count === 0, "en el corte no se cuenta ni se hace la llamada");

    // Una sola vez: el tick siguiente no vuelve a preguntar.
    const n = srv.widgetEvents().filter((e) => e.kind === "debrief").length;
    await sleep(500);
    assert.equal(srv.widgetEvents().filter((e) => e.kind === "debrief").length, n);
  } finally {
    await srv.stop();
  }
});

test("server: con ¿Cómo salió? apagado en Ajustes no pregunta", { timeout: 60000 }, async () => {
  const data = mkdtempSync(path.join(tmpdir(), "asis-debrief-off-"));
  seedMeetings(data, { debriefPrompt: false });
  const srv = await startServer({ port: 4626, data, scheduler: true });
  try {
    // La preparación sale en el mismo tick: cuando llega, el tick ya pasó por el "¿Cómo salió?".
    for (let i = 0; i < 60 && !srv.widgetEvents().some((e) => e.kind === "prep"); i++) await sleep(150);
    assert.ok(srv.widgetEvents().some((e) => e.kind === "prep"), "el tick corrió");
    await sleep(500);
    assert.ok(!srv.widgetEvents().some((e) => e.kind === "debrief"), JSON.stringify(srv.widgetEvents()));
    assert.equal((read(data, "state.json").debriefAsked || []).length, 0);
  } finally {
    await srv.stop();
  }
});
