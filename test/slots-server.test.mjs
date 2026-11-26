import "./helpers/profile.mjs";
// Reservar foco y proponer horarios (4.3) en el server: un bloque personal con focus: true retiene los
// avisos como una reunión, y "Proponele a X tres horarios" con alguien que no está en people.json
// contesta sin llamar a claude ni inventar un mail. Data temporal, sin claude: no gasta uso real.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const PORT = 4627;
const base = `http://127.0.0.1:${PORT}`;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const iso = (minFromNow) => new Date(Date.now() + minFromNow * 60000).toISOString();
const write = (data, name, doc) => writeFileSync(path.join(data, name), JSON.stringify(doc));

async function sendSse(convId, text) {
  const res = await fetch(`${base}/api/chat/${convId}/send`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ text, from: "app" }) });
  assert.equal(res.status, 200, await res.clone().text());
  return (await res.text()).split("\n\n").filter((b) => b.startsWith("data: ")).map((b) => JSON.parse(b.slice(6)));
}

test("server: un bloque personal de foco retiene avisos; proponer horarios a alguien sin mail no llama a claude", { timeout: 60000 }, async () => {
  const data = mkdtempSync(path.join(tmpdir(), "asis-slots-srv-"));
  write(data, "settings.json", { active: true, workdays: [0, 1, 2, 3, 4, 5, 6], liveChat: false });
  write(data, "personal.json", { version: 1, events: [{ id: "pe-f", title: "Foco", start: iso(-10), end: iso(50), notes: "", createdBy: "asistente", createdAt: iso(-20), updatedAt: iso(-20), focus: true }] });
  write(data, "people.json", { version: 1, people: { "ana gomez": "ana@acme.test" } });
  const server = spawn(process.execPath, [path.join(ROOT, "server.mjs")], {
    env: { ...process.env, ASISTENTE_PORT: String(PORT), ASISTENTE_DATA: data, ASISTENTE_NO_DESKTOP: "1" }, stdio: ["ignore", "pipe", "pipe"], windowsHide: true,
  });
  let out = "";
  server.stdout.on("data", (c) => { out += c; });
  server.stderr.on("data", (c) => { out += c; });
  const ctrl = new AbortController();
  try {
    for (let i = 0; i < 60; i++) { try { if ((await fetch(`${base}/api/health`)).ok) break; } catch { /* arranca */ } await sleep(150); }
    let sse = "";
    const evs = await fetch(`${base}/api/events`, { signal: ctrl.signal });
    (async () => { try { for await (const c of evs.body) sse += Buffer.from(c).toString("utf8"); } catch { /* cortado */ } })();
    const conv = await (await fetch(`${base}/api/chat/new`, { method: "POST" })).json();

    // Durante el bloque de foco personal, la respuesta de una sesión espera.
    const reply = await fetch(`${base}/api/agent-reply`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ from: "acme-api", project: "Acme", inReplyTo: conv.id, text: "Deploy listo." }) });
    assert.equal(reply.status, 200);
    await sleep(400);
    assert.doesNotMatch(sse, /Respuesta de acme-api/);
    const held = JSON.parse(readFileSync(path.join(data, "state.json"), "utf8")).focusHeld;
    assert.equal(held.eventId, "pe-f");
    assert.equal(held.count, 1);

    // Proponer horarios a alguien que no está en people.json: respuesta directa, sin claude.
    const done = (await sendSse(conv.id, "Proponele a Zoe Ruiz tres horarios")).find((e) => e.type === "done");
    assert.ok(done, "terminó");
    assert.equal(done.message.command, "horarios");
    assert.match(done.message.content, /No encontré a Zoe Ruiz en people\.json/);
    assert.doesNotMatch(done.message.content, /@/);
    await sleep(200);
    assert.doesNotMatch(out, /claude: bloqueado/, out);
    assert.doesNotMatch(out, /vivo:/, "no despertó al vivo");
  } finally {
    ctrl.abort();
    const gone = new Promise((r) => server.once("exit", r));
    server.kill();
    await gone;
  }
});
