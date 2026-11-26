import "./helpers/profile.mjs";
// 5.4 en el server: el repaso del viernes aparece solo (el tick lo arma a la hora del cierre, una vez,
// con el aviso del widget y data/weekly/<fecha>.md) y las rutas para verlo, aceptar lo editado,
// deshacer y descartar. El día del repaso se cambia con ASISTENTE_WEEKLY_DAY (solo en un server de
// test) para probarlo cualquier día. Data, gh y claude falsos o ninguno: no gasta uso real.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, readFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";

const DATA_B = mkdtempSync(path.join(tmpdir(), "asis-weekly-routes-"));
process.env.ASISTENTE_DATA = DATA_B;
const W = await import("../lib/weekly.mjs");
const { localDateKey, zonedParts, TZ } = await import("../lib/time.mjs");

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const JSON_HEADERS = { "Content-Type": "application/json" };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const iso = (minFromNow) => new Date(Date.now() + minFromNow * 60000).toISOString();
const write = (data, name, doc) => writeFileSync(path.join(data, name), JSON.stringify(doc));
const read = (data, name) => (existsSync(path.join(data, name)) ? JSON.parse(readFileSync(path.join(data, name), "utf8")) : null);

async function startServer({ port, data, env: extra = {} }) {
  const env = { ...process.env, ASISTENTE_PORT: String(port), ASISTENTE_DATA: data, ASISTENTE_NO_DESKTOP: "1", ...extra };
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

function fakeGh(dir) {
  const file = path.join(dir, "fake-gh.mjs");
  const merged = JSON.stringify([{ number: 7, title: "Cobro con QR", url: "https://github.com/acme/kiosko/pull/7", repository: { nameWithOwner: "acme/kiosko", name: "kiosko" }, closedAt: iso(-60) }]);
  writeFileSync(file, `import { appendFileSync } from "node:fs";
const args = process.argv.slice(2);
appendFileSync(process.env.FAKE_GH_LOG, args.join(" ") + "\\n");
process.stdout.write(args[0] === "search" && args.includes("--merged") ? ${JSON.stringify(merged)} : "[]");
`);
  return file;
}

test("server: el repaso aparece solo a la hora del cierre, una vez, y en el corte del 95 % no llama", { timeout: 60000 }, async () => {
  const data = mkdtempSync(path.join(tmpdir(), "asis-weekly-tick-"));
  const now = new Date();
  const today = localDateKey(now);
  write(data, "settings.json", { active: true, workdays: [0, 1, 2, 3, 4, 5, 6], closeTime: "00:00", liveChat: false, widget: true, savingMode: "auto" });
  const at = iso(-1);
  write(data, "state.json", { usage: { status: "allowed", at, windows: { five_hour: { pct: 20, resetsAt: iso(120), at }, seven_day: { pct: 96, resetsAt: iso(1440), at } } } });
  write(data, "calendar.json", { version: 1, syncedAt: iso(0), source: "outlook", timezone: "UTC", events: [
    { id: "m1", subject: "Daily Kiosko", start: iso(-1), end: iso(-1), isAllDay: false, isCancelled: false, organizer: null },
  ] });
  write(data, "plan.json", { version: 1, days: { [today]: [{ id: "p1", time: null, text: "Mandar la minuta", done: true }, { id: "p2", time: null, text: "Cerrar el sprint", done: false }] } });
  write(data, "agent-inbox.json", { version: 1, items: [{ id: "r1", from: "kiosko-api", project: "Kiosko MiniPOS", text: "Subí el PR del cobro", title: "PR del cobro", at: iso(-30) }] });
  const ghLog = path.join(data, "gh.log");
  const srv = await startServer({ port: 4634, data, env: {
    ASISTENTE_SCHEDULER: "1", ASISTENTE_FAKE_CLAUDE: process.execPath, ASISTENTE_WEEKLY_DAY: String(zonedParts(now, TZ).weekday),
    ASISTENTE_FAKE_GH: fakeGh(data), FAKE_GH_LOG: ghLog,
  } });
  try {
    let ev = null;
    for (let i = 0; i < 80 && !ev; i++) { ev = srv.widgetEvents().find((e) => e.kind === "weekly"); if (!ev) await sleep(150); }
    assert.ok(ev, JSON.stringify(srv.widgetEvents()));
    assert.equal(ev.title, "Repaso de la semana");
    assert.match(ev.text, /PRs mergeados: 1\./);
    assert.match(ev.text, /Plan: 1 hecho, 1 pendiente\./);
    assert.match(ev.text, /Sesiones: kiosko-api \(1\)\./);
    assert.match(ev.text, /Uso semanal: 96 %/);
    assert.match(ev.text, /No propuse el plan del lunes: modo ahorro/);
    assert.equal(read(data, "state.json").weekly.date, today);
    assert.ok(readFileSync(ghLog, "utf8").includes("search prs --author=@me --merged"), "gh local para los mergeados");
    const md = readFileSync(path.join(data, "weekly", `${today}.md`), "utf8");
    assert.match(md, /PR 7: Cobro con QR \(acme\/kiosko\)/);
    const got = await (await fetch(`${srv.base}/api/weekly`)).json();
    assert.equal(got.weekly.date, today);
    assert.equal(got.weekly.proposal.status, "corte");
    assert.equal(got.weekly.review.prs.prs.length, 1);
    // Una sola vez por semana.
    await sleep(800);
    assert.equal(srv.widgetEvents().filter((e) => e.kind === "weekly").length, 1);
  } finally {
    await srv.stop();
  }
});

async function seed(date, monday) {
  const review = W.buildWeeklyReview({ date, events: [], plan: null, messages: [], gh: { status: "ok", prs: [] }, usage: null, now: new Date(`${date}T21:00:00Z`) });
  assert.equal(review.monday, monday);
  const rec = { version: 1, date, monday, builtAt: review.builtAt, review, proposal: { status: "ok", summary: "", items: [{ id: "w0", time: "09:00", text: "Uno" }, { id: "w1", time: null, text: "Dos" }] }, decision: null };
  const { writeJsonAtomic } = await import("../lib/store.mjs");
  await writeJsonAtomic(path.join("weekly", `${date}.json`), rec);
}

test("server: GET /api/weekly, aceptar lo editado con Deshacer y descartar", { timeout: 60000 }, async () => {
  const data = DATA_B;
  write(data, "settings.json", { active: true, workdays: [0, 1, 2, 3, 4, 5, 6], liveChat: false });
  await seed("2026-10-30", "2026-11-02");
  await seed("2026-10-23", "2026-10-26");
  const srv = await startServer({ port: 4635, data });
  try {
    const latest = await (await fetch(`${srv.base}/api/weekly`)).json();
    assert.equal(latest.weekly.date, "2026-10-30", "el más reciente");
    assert.equal((await (await fetch(`${srv.base}/api/weekly?date=2026-10-23`)).json()).weekly.date, "2026-10-23");
    assert.equal((await fetch(`${srv.base}/api/weekly?date=..%2Fstate`)).status, 404);

    assert.equal((await srv.post("/api/weekly/2026-10-30/accept", { items: [] })).status, 400);
    assert.equal((await srv.post("/api/weekly/2001-01-05/accept", { items: [{ time: null, text: "x" }] })).status, 404);
    const ok = await srv.post("/api/weekly/2026-10-30/accept", { items: [{ time: "10:00", text: "Uno editado" }] });
    assert.equal(ok.status, 200);
    assert.equal((await ok.json()).weekly.decision.status, "accepted");
    assert.deepEqual(read(data, "plan.json").days["2026-11-02"].map((i) => i.text), ["Uno editado"]);
    assert.equal((await srv.post("/api/weekly/2026-10-30/accept", { items: [{ time: null, text: "Otra" }] })).status, 409);
    const u = await srv.post("/api/weekly/2026-10-30/undo");
    assert.equal(u.status, 200);
    assert.equal((await u.json()).summary, "Deshice 1 cambio");
    assert.deepEqual(read(data, "plan.json").days["2026-11-02"] || [], []);

    const d = await srv.post("/api/weekly/2026-10-23/discard");
    assert.equal(d.status, 200);
    assert.equal((await d.json()).weekly.decision.status, "discarded");
    assert.match(readFileSync(path.join(data, "weekly", "2026-10-23.md"), "utf8"), /Descartado/);
  } finally {
    await srv.stop();
  }
});
