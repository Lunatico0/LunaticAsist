import "./helpers/profile.mjs";
// Calendario: Reservar foco (A3). GET /api/slots/focus devuelve huecos libres de los eventos que el
// server ya tiene (Outlook y personal), sin llamar a claude ni a Microsoft 365. POST /api/personal
// acepta focus: true para el destino "Solo personal". Data temporal, sin claude.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const PORT = 4680;
const base = `http://127.0.0.1:${PORT}`;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const post = (url, body) => fetch(base + url, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
const overlaps = (a, b) => Date.parse(a.start) < Date.parse(b.end) && Date.parse(b.start) < Date.parse(a.end);

test("server: /api/slots/focus ofrece huecos que no pisan Outlook ni lo personal; POST personal guarda focus", { timeout: 60000 }, async () => {
  const data = mkdtempSync(path.join(tmpdir(), "asis-slots-ui-"));
  writeFileSync(path.join(data, "settings.json"), JSON.stringify({ active: true, workdays: [0, 1, 2, 3, 4, 5, 6], liveChat: false }));
  const server = spawn(process.execPath, [path.join(ROOT, "server.mjs")], {
    env: { ...process.env, ASISTENTE_PORT: String(PORT), ASISTENTE_DATA: data, ASISTENTE_NO_DESKTOP: "1" }, stdio: ["ignore", "pipe", "pipe"], windowsHide: true,
  });
  let out = "";
  server.stdout.on("data", (c) => { out += c; });
  server.stderr.on("data", (c) => { out += c; });
  try {
    for (let i = 0; i < 60; i++) { try { if ((await fetch(`${base}/api/health`)).ok) break; } catch { /* arranca */ } await sleep(150); }
    const first = await (await fetch(`${base}/api/slots/focus`)).json();
    assert.equal(first.minutes, 90);
    assert.ok(first.slots.length >= 1 && first.slots.length <= 3, JSON.stringify(first));
    for (const s of first.slots) assert.ok(Date.parse(s.end) - Date.parse(s.start) >= 90 * 60000, "90 min o mas");
    const [a, b] = first.slots;

    // El primer hueco se ocupa con un evento personal y el segundo con uno de Outlook: ya no se ofrecen.
    const pr = await post("/api/personal", { title: "Gimnasio", start: a.start, end: a.end });
    assert.equal(pr.status, 200, await pr.clone().text());
    if (b) writeFileSync(path.join(data, "calendar.json"), JSON.stringify({ version: 1, source: "outlook", syncedAt: new Date().toISOString(), events: [{ id: "o1", subject: "Reunion", start: b.start, end: b.end, isAllDay: false }] }));
    const second = await (await fetch(`${base}/api/slots/focus?minutes=120`)).json();
    assert.equal(second.minutes, 120);
    for (const s of second.slots) {
      assert.ok(Date.parse(s.end) - Date.parse(s.start) >= 120 * 60000);
      assert.equal(overlaps(s, a), false, "no pisa lo personal");
      if (b) assert.equal(overlaps(s, b), false, "no pisa Outlook");
    }

    // Solo personal: el bloque se guarda con focus: true.
    const f = await post("/api/personal", { title: "Foco", start: a.start, end: a.end, notes: "Reservado desde el Calendario.", focus: true });
    assert.equal(f.status, 200, await f.clone().text());
    const personal = await (await fetch(`${base}/api/personal`)).json();
    const saved = personal.events.find((e) => e.title === "Foco");
    assert.equal(saved.focus, true);
    assert.equal(personal.events.find((e) => e.title === "Gimnasio").focus, undefined);
    assert.doesNotMatch(out, /claude: bloqueado|vivo:/, out);
  } finally {
    const gone = new Promise((r) => server.once("exit", r));
    server.kill();
    await gone;
  }
});
