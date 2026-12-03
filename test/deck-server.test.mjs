import "./helpers/profile.mjs";
// GET /api/deck y el evento SSE "deck" en el server de verdad. Cada server con su puerto y data
// temporal; las conversaciones se arman como archivos antes de arrancar (sin claude).
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const T = (min) => `2026-12-01T10:${String(min).padStart(2, "0")}:00.000Z`;
const asst = (min, extra = {}) => ({ id: `a-${min}`, role: "assistant", content: `Contenido ${min}`, summary: `Resumen ${min}`, ts: T(min), status: "ok", ...extra });
const user = (min) => ({ id: `u-${min}`, role: "user", content: "hola", ts: T(min) });

function saveConv(data, id, messages) {
  mkdirSync(path.join(data, "chat"), { recursive: true });
  writeFileSync(path.join(data, "chat", `${id}.json`), JSON.stringify({ id, title: id, createdAt: T(0), claudeSessionId: "11111111-1111-4111-8111-111111111111", claudeStarted: true, messages }));
}

async function withServer(port, fn) {
  const data = mkdtempSync(path.join(tmpdir(), "asis-deck-"));
  writeFileSync(path.join(data, "settings.json"), JSON.stringify({ active: true, workdays: [0, 1, 2, 3, 4, 5, 6], liveChat: false }));
  const ctx = { data, saveConv: (id, m) => saveConv(data, id, m) };
  await fn.setup?.(ctx);
  const server = spawn(process.execPath, [path.join(ROOT, "server.mjs")], {
    env: { ...process.env, ASISTENTE_PORT: String(port), ASISTENTE_DATA: data, ASISTENTE_NO_DESKTOP: "1" }, stdio: "ignore", windowsHide: true,
  });
  const base = `http://127.0.0.1:${port}`;
  try {
    for (let i = 0; i < 60; i++) { try { if ((await fetch(`${base}/api/health`)).ok) break; } catch { /* arranca */ } await sleep(150); }
    await fn.run({ ...ctx, base });
  } finally {
    const gone = new Promise((r) => server.once("exit", r));
    server.kill();
    await gone;
  }
}

test("GET /api/deck: sin conversaciones es idle y last null", { timeout: 40000 }, async () => {
  await withServer(4631, { run: async ({ base }) => {
    const r = await fetch(`${base}/api/deck`);
    assert.equal(r.status, 200);
    assert.deepEqual(await r.json(), { version: 1, state: "idle", unanswered: 0, last: null });
  } });
});

test("GET /api/deck: waiting con la cantidad sin contestar y el último mensaje más reciente entre ellas", { timeout: 40000 }, async () => {
  await withServer(4632, {
    setup: ({ saveConv: save }) => {
      save("conv-aaa", [user(1), asst(2, { suggestions: ["Seguí", "Ver resumen", "Después"] })]);
      save("conv-bbb", [asst(5, { from: "kiosko-0a", wake: true })]);
      save("conv-ccc", [asst(9), user(10)]);
    },
    run: async ({ base }) => {
      const d = await (await fetch(`${base}/api/deck`)).json();
      assert.equal(d.version, 1);
      assert.equal(d.state, "waiting");
      assert.equal(d.unanswered, 2);
      assert.deepEqual(d.last, { conversationId: "conv-bbb", summary: "Resumen 5", content: "Contenido 5", suggestions: [], ts: T(5) });
    },
  });
});

test("GET /api/deck: idle con todo contestado trae el último mensaje del asistente para 'llegó a las HH:MM'", { timeout: 40000 }, async () => {
  await withServer(4633, {
    setup: ({ saveConv: save }) => { save("conv-aaa", [asst(2), user(3)]); save("conv-bbb", [asst(7), user(8)]); },
    run: async ({ base }) => {
      const d = await (await fetch(`${base}/api/deck`)).json();
      assert.equal(d.state, "idle");
      assert.equal(d.unanswered, 0);
      assert.equal(d.last.conversationId, "conv-bbb");
      assert.equal(d.last.ts, T(7));
    },
  });
});

test("SSE deck: sale event: deck con el mismo JSON solo cuando cambia, y no se repite", { timeout: 40000 }, async () => {
  await withServer(4634, {
    setup: ({ saveConv: save }) => save("conv-aaa", [user(1), asst(2)]),
    run: async ({ base, saveConv: save }) => {
      const ctrl = new AbortController();
      let sse = "";
      const res = await fetch(`${base}/api/events`, { signal: ctrl.signal });
      (async () => { try { for await (const c of res.body) sse += Buffer.from(c).toString("utf8"); } catch { /* cortado */ } })();
      const deckEvents = () => sse.split("\n\n").filter((f) => f.startsWith("event: deck\n")).map((f) => JSON.parse(f.split("\n").find((l) => l.startsWith("data:")).slice(5)));
      const note = () => fetch(`${base}/api/actions`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ action: { type: "note.add", text: "Una nota", project: "Acme" } }) });
      try {
        await sleep(300);
        // data-changed sin cambio en las conversaciones: no hay evento deck.
        assert.equal((await note()).status, 200);
        assert.equal((await note()).status, 200);
        await sleep(400);
        assert.equal(deckEvents().length, 0, "nada cambió");
        // El usuario contesta: waiting pasa a idle, un solo evento aunque haya varios data-changed.
        save("conv-aaa", [user(1), asst(2), user(3)]);
        await note();
        await sleep(400);
        await note();
        await sleep(400);
        const evs = deckEvents();
        assert.equal(evs.length, 1, JSON.stringify(evs));
        assert.deepEqual(evs[0], await (await fetch(`${base}/api/deck`)).json());
        assert.equal(evs[0].state, "idle");
        assert.equal(evs[0].unanswered, 0);
      } finally {
        ctrl.abort();
      }
    },
  });
});
