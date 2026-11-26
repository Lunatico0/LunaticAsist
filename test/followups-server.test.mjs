import "./helpers/profile.mjs";
// 2.1 y 2.3 en el server: "¿Lo mandaste?" marca respondido (y, si se pide, deja un seguimiento
// de 2 horas), y un seguimiento vencido aparece en Te necesitan con el tick, sin tokens, aunque
// el modo ahorro frene lo de fondo. Data temporal y claude falso: no toca nada real.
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

async function withServer({ port, scheduler = false, files = {} }, fn) {
  const data = mkdtempSync(path.join(tmpdir(), "asis-followups-srv-"));
  const now = Date.now();
  // Semanal en 96 %: modo ahorro con lo de fondo frenado (ningún sync arranca solo).
  writeFileSync(path.join(data, "settings.json"), JSON.stringify({ active: true, workdays: [0, 1, 2, 3, 4, 5, 6], liveChat: false, savingMode: "auto" }));
  writeFileSync(path.join(data, "state.json"), JSON.stringify({
    usage: { status: "allowed", at: iso(now - 60000), windows: {
      five_hour: { pct: 20, resetsAt: iso(now + 2 * 3600000), at: iso(now - 60000) },
      seven_day: { pct: 96, resetsAt: iso(now + 86400000), at: iso(now - 60000) },
    } },
  }));
  for (const [name, doc] of Object.entries(files)) writeFileSync(path.join(data, name), JSON.stringify(doc));
  const env = { ...process.env, ASISTENTE_PORT: String(port), ASISTENTE_DATA: data, ASISTENTE_NO_DESKTOP: "1" };
  if (scheduler) Object.assign(env, { ASISTENTE_SCHEDULER: "1", ASISTENTE_FAKE_CLAUDE: process.execPath });
  const server = spawn(process.execPath, [path.join(ROOT, "server.mjs")], { env, stdio: "ignore", windowsHide: true });
  try {
    const base = `http://127.0.0.1:${port}`;
    for (let i = 0; i < 40; i++) { try { if ((await fetch(`${base}/api/health`)).ok) break; } catch { /* arranca */ } await sleep(150); }
    const read = (name) => (existsSync(path.join(data, name)) ? JSON.parse(readFileSync(path.join(data, name), "utf8")) : null);
    await fn({ base, read });
  } finally {
    server.kill();
  }
}

const inboxItem = (id, o = {}) => ({ id, from: "Ana Torres", where: "Ana Torres", date: iso(Date.now() - 3600000), text: "¿Me pasás el presupuesto?", status: "pendiente", link: null, draft: "Te lo paso hoy", source: "teams", ...o });
const patch = (base, id, body) => fetch(`${base}/api/inbox/${encodeURIComponent(id)}`, { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });

test("server: ¿Lo mandaste? marca respondido; con followup deja un seguimiento de 2 horas", { timeout: 40000 }, async () => {
  const files = { "inbox.json": { version: 1, items: [inboxItem("teams-1"), inboxItem("teams-2", { from: "Beto", text: "¿Venís a la demo?" }), inboxItem("teams-3")] } };
  await withServer({ port: 4614, files }, async ({ base, read }) => {
    const r1 = await patch(base, "teams-1", { status: "respondido" });
    assert.equal(r1.status, 200);
    assert.equal(read("inbox.json").items.find((i) => i.id === "teams-1").status, "respondido");
    assert.equal(read("followups.json"), null, "sin followup no hay seguimiento");

    const t0 = Date.now();
    const r2 = await patch(base, "teams-2", { status: "respondido", followup: true });
    assert.equal(r2.status, 200);
    const out = await r2.json();
    assert.equal(read("inbox.json").items.find((i) => i.id === "teams-2").status, "respondido");
    const f = read("followups.json").items;
    assert.equal(f.length, 1);
    assert.deepEqual([f[0].who, f[0].about, f[0].status, f[0].source], ["Beto", "¿Venís a la demo?", "open", "inbox:teams-2"]);
    assert.equal(Date.parse(f[0].until) - Date.parse(f[0].since), 2 * 3600000, "2 horas por defecto");
    assert.ok(Date.parse(f[0].since) >= t0 - 1000);
    assert.equal(out.followup.id, f[0].id);

    const bad = await patch(base, "teams-3", { status: "pendiente", followup: true });
    assert.equal(bad.status, 400, "el seguimiento va con respondido");
    assert.equal(read("inbox.json").items.find((i) => i.id === "teams-3").status, "pendiente", "nada cambió");
    assert.equal(read("followups.json").items.length, 1);
  });
});

test("server: un seguimiento vencido es una tarjeta de Te necesitan (por reloj, con modo ahorro)", { timeout: 40000 }, async () => {
  const now = Date.now();
  const f = (id, who, untilMs) => ({ id, who, about: "El presupuesto", since: iso(now - 3 * 3600000), until: iso(untilMs), status: "open", source: "chat" });
  const files = { "followups.json": { version: 1, items: [f("f-1", "Beto", now - 60000), f("f-2", "Caro", now + 3600000)] } };
  await withServer({ port: 4615, scheduler: true, files }, async ({ read }) => {
    let q = null;
    for (let i = 0; i < 60; i++) { q = read("queue.json"); if (q && q.items.length) break; await sleep(100); }
    assert.ok(q && q.items.length, "apareció la tarjeta");
    assert.equal(q.items.length, 1, "solo el vencido");
    const card = q.items[0];
    assert.deepEqual([card.kind, card.status, card.from, card.title, card.text], ["followup", "open", "Beto", "Sin respuesta de Beto", "El presupuesto"]);
    const after = read("followups.json").items;
    assert.equal(after.find((x) => x.id === "f-1").status, "overdue");
    assert.equal(after.find((x) => x.id === "f-1").queueId, card.id);
    assert.equal(after.find((x) => x.id === "f-2").status, "open");
  });
});
