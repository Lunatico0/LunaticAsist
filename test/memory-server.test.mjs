import "./helpers/profile.mjs";
// 5.1 y 5.3 en el server: "acordate de que en <proyecto> ...", "nota: ..." y "plan: ..." se guardan
// sin llamar a claude, con Deshacer; y la memoria de un proyecto se lee y se edita (GET y PUT).
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, readFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

async function withServer(port, fn) {
  const data = mkdtempSync(path.join(tmpdir(), "asis-memsrv-"));
  writeFileSync(path.join(data, "settings.json"), JSON.stringify({ active: true, workdays: [0, 1, 2, 3, 4, 5, 6] }));
  const server = spawn(process.execPath, [path.join(ROOT, "server.mjs")], {
    env: { ...process.env, ASISTENTE_PORT: String(port), ASISTENTE_DATA: data, ASISTENTE_NO_DESKTOP: "1" }, stdio: ["ignore", "pipe", "pipe"], windowsHide: true,
  });
  let out = "";
  server.stdout.on("data", (c) => { out += c; });
  server.stderr.on("data", (c) => { out += c; });
  const base = `http://127.0.0.1:${port}`;
  try {
    for (let i = 0; i < 40; i++) { try { if ((await fetch(`${base}/api/health`)).ok) break; } catch { /* arranca */ } await new Promise((r) => setTimeout(r, 150)); }
    await fn({ base, data, log: () => out });
  } finally {
    server.kill();
  }
}

async function send(base, convId, text) {
  const res = await fetch(`${base}/api/chat/${convId}/send`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ text, from: "app" }) });
  assert.equal(res.status, 200, await res.clone().text());
  const events = (await res.text()).split("\n\n").filter((b) => b.startsWith("data: ")).map((b) => JSON.parse(b.slice(6)));
  const done = events.find((e) => e.type === "done");
  assert.ok(done, JSON.stringify(events));
  return done.message;
}

const undo = (base, convId, actionId) => fetch(`${base}/api/chat/${convId}/actions/${actionId}/undo`, { method: "POST" });

test("server: acordate, nota: y plan: se guardan sin claude y se deshacen", { timeout: 40000 }, async () => {
  await withServer(4628, async ({ base, data, log }) => {
    const conv = await (await fetch(`${base}/api/chat/new`, { method: "POST" })).json();
    const file = path.join(data, "memory", "demo-api.md");

    const mem = await send(base, conv.id, "Acordate de que en demo-api los PR van contra develop");
    assert.equal(mem.local, true);
    assert.equal(mem.actions.length, 1);
    assert.equal(mem.actions[0].type, "memory.add");
    assert.match(mem.content, /Memoria de demo-api: agregué "los PR van contra develop"/);
    assert.equal(readFileSync(file, "utf8"), "- los PR van contra develop\n");
    assert.equal((await undo(base, conv.id, mem.actions[0].id)).status, 200);
    assert.equal(existsSync(file), false);

    const note = await send(base, conv.id, "nota: filtro por fecha en el inbox");
    assert.equal(note.actions[0].type, "note.add");
    const notes = await (await fetch(`${base}/api/notes`)).json();
    assert.deepEqual(notes.notes.map((n) => n.text), ["filtro por fecha en el inbox"]);
    assert.equal((await undo(base, conv.id, note.actions[0].id)).status, 200);
    assert.equal((await (await fetch(`${base}/api/notes`)).json()).notes.length, 0);

    const plan = await send(base, conv.id, "plan: llamar al proveedor");
    assert.equal(plan.actions[0].type, "plan.add");
    const doc = JSON.parse(readFileSync(path.join(data, "plan.json"), "utf8"));
    const items = Object.values(doc.days).flat();
    assert.deepEqual(items.map((i) => [i.text, i.time ?? null]), [["llamar al proveedor", null]]);
    assert.equal((await undo(base, conv.id, plan.actions[0].id)).status, 200);
    assert.equal(Object.values(JSON.parse(readFileSync(path.join(data, "plan.json"), "utf8")).days).flat().length, 0);

    await new Promise((r) => setTimeout(r, 200));
    assert.doesNotMatch(log(), /claude: bloqueado/, "ninguno llamó a claude");
  });
});

test("server: la memoria llena se rechaza con el aviso, sin escribir", { timeout: 40000 }, async () => {
  await withServer(4629, async ({ base }) => {
    const full = "- " + Array.from({ length: 1500 }, () => "w").join(" ") + "\n";
    assert.equal((await fetch(`${base}/api/memory/demo-api`, { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ text: full }) })).status, 200);
    const conv = await (await fetch(`${base}/api/chat/new`, { method: "POST" })).json();
    const msg = await send(base, conv.id, "acordate de que en demo-api una cosa más");
    assert.equal(msg.status, "error");
    assert.match(msg.error, /memoria de demo-api está llena/i);
    assert.equal((await (await fetch(`${base}/api/memory/demo-api`)).json()).text, full);
  });
});

test("server: GET y PUT de /api/memory/:proyecto, con nombre saneado y tope", { timeout: 40000 }, async () => {
  await withServer(4630, async ({ base, data }) => {
    const get = async (p) => (await fetch(`${base}/api/memory/${encodeURIComponent(p)}`)).json();
    const put = (p, text) => fetch(`${base}/api/memory/${encodeURIComponent(p)}`, { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ text }) });
    assert.deepEqual(await get("demo-web"), { project: "demo-web", text: "", items: [], words: 0, max: 1500 });
    assert.equal((await put("demo-web", "- Gina aprueba los deploys\n")).status, 200);
    const got = await get("Demo-Web");
    assert.equal(got.text, "- Gina aprueba los deploys\n");
    assert.equal(got.project, "demo-web", "el nombre del archivo que ya existe");
    assert.equal(got.words, 4);
    assert.equal(readFileSync(path.join(data, "memory", "demo-web.md"), "utf8"), "- Gina aprueba los deploys\n");

    const over = await put("demo-web", Array.from({ length: 1501 }, () => "w").join(" "));
    assert.equal(over.status, 400);
    assert.match((await over.json()).error, /llena/);
    assert.equal((await get("demo-web")).text, "- Gina aprueba los deploys\n", "no pisó");

    assert.equal((await put("::", "x")).status, 400, "nombre que no sirve");
    assert.equal((await put("../fuera", "- algo\n")).status, 200);
    assert.equal(existsSync(path.join(data, "fuera.md")), false, "nunca sale de data/memory");
    assert.equal(existsSync(path.join(data, "memory", "fuera.md")), true);
  });
});
