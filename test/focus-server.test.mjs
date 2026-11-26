import "./helpers/profile.mjs";
// Modo foco (2.4) en el server: durante una reunión del calendario los avisos que no son urgentes
// no llegan al widget, sobreviven a un reinicio (data/state.json) y salen juntos al terminar.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const JSON_HEADERS = { "Content-Type": "application/json" };
const PORT = 4618;
const base = `http://127.0.0.1:${PORT}`;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const iso = (minFromNow) => new Date(Date.now() + minFromNow * 60000).toISOString();

function calendar(data, start, end) {
  const events = [{ id: "ev-ux", subject: "UX Meet", start, end, isAllDay: false, isCancelled: false, organizer: null, attendees: [], location: "", teamsUrl: null, webLink: null }];
  writeFileSync(path.join(data, "calendar.json"), JSON.stringify({ version: 1, syncedAt: new Date().toISOString(), source: "outlook", timezone: "UTC", events }));
}

async function startServer(data) {
  const server = spawn(process.execPath, [path.join(ROOT, "server.mjs")], {
    env: { ...process.env, ASISTENTE_PORT: String(PORT), ASISTENTE_DATA: data, ASISTENTE_NO_DESKTOP: "1" }, stdio: "ignore", windowsHide: true,
  });
  for (let i = 0; i < 60; i++) { try { if ((await fetch(`${base}/api/health`)).ok) break; } catch { /* arranca */ } await sleep(150); }
  const ctrl = new AbortController();
  const box = { sse: "" };
  const ev = await fetch(`${base}/api/events`, { signal: ctrl.signal });
  (async () => { try { for await (const c of ev.body) box.sse += Buffer.from(c).toString("utf8"); } catch { /* cortado */ } })();
  const widgetEvents = () => box.sse.split("\n").filter((l) => l.startsWith("data:") && l.includes('"type":"widget"')).map((l) => JSON.parse(l.slice(5)));
  const stop = async () => {
    ctrl.abort();
    const gone = new Promise((r) => server.once("exit", r));
    server.kill();
    await gone;
  };
  return { widgetEvents, stop };
}

const post = (p, body) => fetch(`${base}${p}`, { method: "POST", headers: JSON_HEADERS, body: JSON.stringify(body || {}) });
const heldOnDisk = (data) => JSON.parse(readFileSync(path.join(data, "state.json"), "utf8")).focusHeld;

test("server: durante una reunión el aviso espera, sobrevive al reinicio y sale el resumen al terminar", { timeout: 60000 }, async () => {
  const data = mkdtempSync(path.join(tmpdir(), "asis-foco-srv-"));
  writeFileSync(path.join(data, "settings.json"), JSON.stringify({ active: true, workdays: [0, 1, 2, 3, 4, 5, 6] }));
  calendar(data, iso(-10), iso(50));
  let srv = await startServer(data);
  try {
    const conv = await (await fetch(`${base}/api/chat/new`, { method: "POST" })).json();
    // Respuesta de una sesión con la conversación fría: antes iba directo al widget; en reunión, espera.
    assert.equal((await post("/api/agent-reply", { from: "acme-api", project: "Acme", inReplyTo: conv.id, text: "Deploy de Acme listo." })).status, 200);
    await sleep(400);
    assert.ok(!srv.widgetEvents().some((e) => e.title === "Respuesta de acme-api"), JSON.stringify(srv.widgetEvents()));
    assert.equal(heldOnDisk(data).count, 1);
    // La prueba de Ajustes pasa igual.
    assert.equal((await post("/api/widget/test", { title: "Prueba" })).status, 200);
    await sleep(300);
    assert.ok(srv.widgetEvents().some((e) => e.kind === "test"), "la prueba pasa");

    // Reinicio en medio de la reunión: lo retenido sigue y suma.
    await srv.stop();
    srv = await startServer(data);
    assert.equal((await post("/api/agent-reply", { from: "kiosko-web", project: "Kiosko", inReplyTo: conv.id, text: "Tests en verde." })).status, 200);
    await sleep(400);
    assert.ok(!srv.widgetEvents().some((e) => e.title === "Respuesta de kiosko-web"));
    assert.equal(heldOnDisk(data).count, 2);

    // Terminó la reunión: el primer aviso saca antes el resumen con la cuenta de los dos.
    calendar(data, iso(-70), iso(-10));
    assert.equal((await post("/api/agent-reply", { from: "acme-api", project: "Acme", inReplyTo: conv.id, text: "Otra cosa." })).status, 200);
    await sleep(400);
    const evs = srv.widgetEvents();
    const sum = evs.find((e) => e.kind === "focus");
    assert.ok(sum, JSON.stringify(evs));
    assert.equal(sum.title, "Mientras estabas en UX Meet: 2 avisos");
    assert.match(sum.text, /acme-api[\s\S]*kiosko-web/);
    assert.ok(evs.some((e) => e.title === "Respuesta de acme-api"), "el aviso nuevo sale después del resumen");
    assert.equal(heldOnDisk(data), undefined);
  } finally {
    await srv.stop();
  }
});
