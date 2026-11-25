import "./helpers/profile.mjs";
// Sonido del widget en el server: el nivel viaja en el aviso, "Silenciar 1 h" se guarda y el widget
// pregunta el nivel de nuevo en cada repetición.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

test("server: /api/widget/sound, /api/widget/mute y el nivel en el aviso", { timeout: 30000 }, async () => {
  const port = 4594;
  const data = mkdtempSync(path.join(tmpdir(), "asis-sound-"));
  writeFileSync(path.join(data, "settings.json"), JSON.stringify({ active: true, workdays: [] }));
  const server = spawn(process.execPath, [path.join(ROOT, "server.mjs")], {
    env: { ...process.env, ASISTENTE_PORT: String(port), ASISTENTE_DATA: data, ASISTENTE_NO_DESKTOP: "1" }, stdio: "ignore", windowsHide: true,
  });
  const base = `http://127.0.0.1:${port}`;
  const get = async (p) => (await fetch(`${base}${p}`)).json();
  const post = (p, body) => fetch(`${base}${p}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  const ac = new AbortController();
  try {
    for (let i = 0; i < 40; i++) { try { if ((await fetch(`${base}/api/health`)).ok) break; } catch { /* arranca */ } await new Promise((r) => setTimeout(r, 150)); }

    assert.deepEqual(await get("/api/widget/sound?kind=agent"), { sound: "fuerte", repeat: { everyMs: 300000, max: 2 } });
    assert.deepEqual(await get("/api/widget/sound?kind=calendar"), { sound: "suave", repeat: { everyMs: 300000, max: 2 } });
    assert.deepEqual(await get("/api/widget/sound?kind=usage"), { sound: null, repeat: null });

    for (const bad of [{}, { minutes: -1 }, { minutes: 1441 }, { minutes: 1.5 }, { minutes: "60" }]) {
      assert.equal((await post("/api/widget/mute", bad)).status, 400, `debería rechazar ${JSON.stringify(bad)}`);
    }
    const r = await post("/api/widget/mute", { minutes: 60 });
    assert.equal(r.status, 200);
    const body = await r.json();
    assert.equal(body.ok, true);
    const until = Date.parse(body.mutedUntil);
    assert.ok(until > Date.now() + 59 * 60000 && until <= Date.now() + 60 * 60000, body.mutedUntil);
    assert.equal(JSON.parse(readFileSync(path.join(data, "state.json"), "utf8")).soundMutedUntil, body.mutedUntil);
    assert.deepEqual(await get("/api/widget/sound?kind=agent"), { sound: null, repeat: null }, "silenciado");

    const off = await (await post("/api/widget/mute", { minutes: 0 })).json();
    assert.equal(off.mutedUntil, null);
    assert.equal((await get("/api/widget/sound?kind=agent")).sound, "fuerte");

    // El aviso que llega al widget por SSE lleva el nivel (el de prueba no suena).
    const es = await fetch(`${base}/api/events`, { signal: ac.signal });
    const reader = es.body.getReader();
    const dec = new TextDecoder();
    await new Promise((r) => setTimeout(r, 200));
    await post("/api/widget/test", { title: "x", text: "y" });
    let buf = "", ev = null;
    const deadline = Date.now() + 5000;
    while (!ev && Date.now() < deadline) {
      const { value, done } = await reader.read();
      if (done) break;
      buf += dec.decode(value, { stream: true });
      for (const line of buf.split("\n")) {
        if (!line.startsWith("data: ")) continue;
        const e = JSON.parse(line.slice(6));
        if (e.type === "widget") ev = e;
      }
    }
    assert.ok(ev, "no llegó el aviso");
    assert.equal(ev.kind, "test");
    assert.ok("sound" in ev, "el aviso no trae el nivel");
    assert.equal(ev.sound, null);
    assert.equal(ev.repeat, null);
  } finally {
    ac.abort();
    server.kill();
  }
});
