import "./helpers/profile.mjs";
// 2.2 y 2.5 en el server: una tarea de Planner guardada es una tarjeta de Te necesitan (por reloj,
// cero tokens, también con el corte del 95 %), "Sumar al plan" la agrega al plan de hoy, y el sync
// de mail arranca solo con el scheduler salvo en el corte. Data temporal y claude falso.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, readFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const iso = (ms) => new Date(ms).toISOString();

async function withServer({ port, savingMode, weekly, files = {} }, fn) {
  const data = mkdtempSync(path.join(tmpdir(), "asis-mail-srv-"));
  const now = Date.now();
  writeFileSync(path.join(data, "settings.json"), JSON.stringify({ active: true, workdays: [0, 1, 2, 3, 4, 5, 6], liveChat: false, savingMode }));
  writeFileSync(path.join(data, "state.json"), JSON.stringify({
    usage: { status: "allowed", at: iso(now - 60000), windows: {
      five_hour: { pct: 20, resetsAt: iso(now + 2 * 3600000), at: iso(now - 60000) },
      seven_day: { pct: weekly, resetsAt: iso(now + 86400000), at: iso(now - 60000) },
    } },
  }));
  for (const [name, doc] of Object.entries(files)) writeFileSync(path.join(data, name), JSON.stringify(doc));
  const server = spawn(process.execPath, [path.join(ROOT, "server.mjs")], {
    env: { ...process.env, ASISTENTE_PORT: String(port), ASISTENTE_DATA: data, ASISTENTE_NO_DESKTOP: "1", ASISTENTE_SCHEDULER: "1", ASISTENTE_FAKE_CLAUDE: process.execPath },
    stdio: "ignore", windowsHide: true,
  });
  try {
    const base = `http://127.0.0.1:${port}`;
    for (let i = 0; i < 40; i++) { try { if ((await fetch(`${base}/api/health`)).ok) break; } catch { /* arranca */ } await sleep(150); }
    const read = (name) => (existsSync(path.join(data, name)) ? JSON.parse(readFileSync(path.join(data, name), "utf8")) : null);
    await fn({ base, read });
  } finally {
    server.kill();
  }
}

const task = { key: "task:TaskAAA111", title: "Armar la demo", plan: "Lanzamiento", due: null, link: "https://planner.cloud.microsoft/webui/plan/abc/view/board/task/TaskAAA111", mailId: "m4", date: iso(Date.now() - 3600000), seenAt: iso(Date.now() - 600000), queueId: null };

test("server: tarea de Planner a Te necesitan con el corte del 95 %; Sumar al plan la suma al plan de hoy", { timeout: 40000 }, async () => {
  await withServer({ port: 4616, savingMode: "auto", weekly: 96, files: { "planner.json": { version: 1, items: [task] } } }, async ({ base, read }) => {
    let q = null;
    for (let i = 0; i < 60; i++) { q = read("queue.json"); if (q && q.items.length) break; await sleep(100); }
    assert.ok(q && q.items.length, "apareció la tarjeta");
    assert.equal(q.items.length, 1);
    const card = q.items[0];
    assert.deepEqual([card.kind, card.from, card.title, card.options[0].label], ["planner", "Planner", "Armar la demo", "Sumar al plan de hoy"]);
    assert.equal(read("planner.json").items[0].queueId, card.id, "la tarea queda con su tarjeta: no se repite");
    assert.equal((read("state.json").lastRuns || {}).mail, undefined, "en el corte el sync de mail no arranca solo");

    const r = await fetch(`${base}/api/queue/${card.id}/resolve`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ option: 0 }) });
    assert.equal(r.status, 200);
    const out = await r.json();
    assert.equal(out.effect.kind, "local");
    assert.equal(out.effect.action.type, "plan.add");
    const days = read("plan.json").days;
    const today = out.effect.action.date;
    assert.ok((days[today] || []).some((i) => i.text === "Armar la demo"), "quedó en el plan de hoy");
    assert.equal(read("queue.json").items[0].status, "resolved");
  });
});

test("server: el sync de mail arranca solo con el scheduler y tiene su ruta manual", { timeout: 40000 }, async () => {
  await withServer({ port: 4617, savingMode: "never", weekly: 10 }, async ({ base, read }) => {
    for (let i = 0; i < 40 && !((read("state.json") || {}).lastRuns || {}).mail; i++) await sleep(100);
    assert.ok(read("state.json").lastRuns.mail, "corrió el automático de mail");
    const st = await (await fetch(`${base}/api/status`)).json();
    assert.ok(st.jobs.mail, "/api/status lista el job de mail");
    const m = await fetch(`${base}/api/sync/mail`, { method: "POST" });
    assert.notEqual(m.status, 404, "la ruta manual existe");
  });
});
