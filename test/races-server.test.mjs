import "./helpers/profile.mjs";
// Carreras del server: dos cierres a la vez, un ítem que se resuelve mientras el cierre escribe,
// "Procesar ahora" cuando el turno tira antes de arrancar y resolver con la cola que no se puede
// guardar. Cada server con su puerto y su data temporal.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, readFileSync, mkdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { localDateKey, addDays } from "../lib/time.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const JSON_HEADERS = { "Content-Type": "application/json" };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const readData = (data, name) => JSON.parse(readFileSync(path.join(data, name), "utf8"));

async function startServer(port, data) {
  const server = spawn(process.execPath, [path.join(ROOT, "server.mjs")], {
    env: { ...process.env, ASISTENTE_PORT: String(port), ASISTENTE_DATA: data, ASISTENTE_NO_DESKTOP: "1" }, stdio: "ignore", windowsHide: true,
  });
  const exited = new Promise((r) => server.on("exit", r));
  const base = `http://127.0.0.1:${port}`;
  for (let i = 0; i < 40; i++) { try { if ((await fetch(`${base}/api/health`)).ok) break; } catch { /* arranca */ } await sleep(150); }
  const post = (p, body) => fetch(`${base}${p}`, { method: "POST", headers: JSON_HEADERS, body: JSON.stringify(body || {}) });
  return { server, exited, base, post };
}

// Muchos pendientes del inbox: el cierre tarda (dos escrituras por cada uno) y la carrera tiene lugar.
function closingData(prefix, n) {
  const data = mkdtempSync(path.join(tmpdir(), prefix));
  const today = localDateKey(new Date());
  const iso = new Date().toISOString();
  writeFileSync(path.join(data, "settings.json"), JSON.stringify({ active: true, workdays: [0, 1, 2, 3, 4, 5, 6] }));
  writeFileSync(path.join(data, "plan.json"), JSON.stringify({ version: 1, days: { [today]: [] } }));
  writeFileSync(path.join(data, "queue.json"), JSON.stringify({ version: 1, items: [] }));
  writeFileSync(path.join(data, "inbox.json"), JSON.stringify({ version: 1, items: Array.from({ length: n }, (_, i) => ({ id: `i-${i}`, from: "Ana Torres", text: `Pedido ${i} de Kiosko`, status: "pendiente", date: iso })) }));
  return { data, today, tomorrow: addDays(today, 1) };
}

const teamsReply = (convId) => ({ from: "kiosko-web", project: "Kiosko", inReplyTo: convId, text: "Ana Torres pregunta por el deploy de Kiosko", kind: "teams", options: [
  { label: "Responder", action: { type: "teams-reply", text: "Hola Ana, sale hoy.", url: "https://teams.example.com/l/1" } },
] });

test("server: dos cierres a la vez: el segundo da 409 y no duplica lo que pasa a mañana", { timeout: 40000 }, async () => {
  const N = 40;
  const { data, tomorrow } = closingData("asis-close2-", N);
  const { server, exited, post } = await startServer(4608, data);
  try {
    const decisions = Object.fromEntries(Array.from({ length: N }, (_, i) => [`i-${i}`, "move"]));
    const rs = await Promise.all([post("/api/closing", { answer: "close", decisions }), post("/api/closing", { answer: "close", decisions })]);
    const bodies = await Promise.all(rs.map((r) => r.json()));
    assert.deepEqual(rs.map((r) => r.status).sort(), [200, 409], JSON.stringify(bodies));
    assert.match(bodies.find((b) => b.error).error, /Ya estoy cerrando el día/);
    await Promise.race([exited, sleep(5000)]);
    const next = readData(data, "plan.json").days[tomorrow] || [];
    assert.equal(next.length, N, "un plan.add por pendiente, sin duplicados");
    assert.ok(readData(data, "inbox.json").items.every((i) => i.status === "respondido"));
  } finally {
    server.kill();
  }
});

test("server: un ítem que se resuelve mientras el cierre escribe no recibe su plan.add", { timeout: 40000 }, async () => {
  const N = 40;
  const { data, tomorrow } = closingData("asis-closeresolve-", N);
  const { server, exited, base, post } = await startServer(4609, data);
  try {
    const conv = await (await fetch(`${base}/api/chat/new`, { method: "POST" })).json();
    assert.equal((await post("/api/agent-reply", teamsReply(conv.id))).status, 200);
    const teams = (await (await fetch(`${base}/api/queue`)).json()).items.find((i) => i.kind === "teams");
    assert.ok(teams);
    const decisions = { [teams.id]: "move", ...Object.fromEntries(Array.from({ length: N }, (_, i) => [`i-${i}`, "move"])) };
    const closing = post("/api/closing", { answer: "close", decisions });
    await sleep(60);
    const resolve = await post(`/api/queue/${teams.id}/resolve`, { option: 0 });
    const close = await closing;
    await Promise.race([exited, sleep(5000)]);
    const it = readData(data, "queue.json").items.find((i) => i.id === teams.id);
    const added = (readData(data, "plan.json").days[tomorrow] || []).filter((p) => /deploy de Kiosko/.test(p.text));
    // Gana uno solo: o el cierre lo pasa a mañana (con su plan.add) o se resuelve (y el cierre no lo toca).
    assert.equal(added.length, it.status === "moved" ? 1 : 0, `cierre ${close.status}, resolver ${resolve.status}, ítem ${it.status}, plan.add ${added.length}`);
    assert.notEqual(close.status === 200, resolve.status === 200, `cierre ${close.status}, resolver ${resolve.status}`);
  } finally {
    server.kill();
  }
});

test("server: \"Procesar ahora\" con un turno que tira antes de arrancar contesta 409 y el ítem queda abierto", { timeout: 40000 }, async () => {
  const data = mkdtempSync(path.join(tmpdir(), "asis-processthrow-"));
  const settings = { active: true, workdays: [0, 1, 2, 3, 4, 5, 6], coldPolicy: "preguntar" };
  writeFileSync(path.join(data, "settings.json"), JSON.stringify(settings));
  const { server, base, post } = await startServer(4610, data);
  try {
    const conv = await (await fetch(`${base}/api/chat/new`, { method: "POST" })).json();
    assert.equal((await post("/api/agent-reply", { from: "acme-api", project: "Acme", inReplyTo: conv.id, text: "Terminé la migración de Acme." })).status, 200);
    const cold = (await (await fetch(`${base}/api/queue`)).json()).items.find((i) => i.kind === "cold");
    assert.ok(cold);
    // Ajustes rotos (workdays no es una lista): la decisión del turno tira antes de arrancar.
    writeFileSync(path.join(data, "settings.json"), JSON.stringify({ ...settings, workdays: 5 }));
    let r;
    try {
      r = await fetch(`${base}/api/queue/${cold.id}/process`, { method: "POST", headers: JSON_HEADERS, body: "{}", signal: AbortSignal.timeout(5000) });
    } catch (e) {
      assert.fail(`el pedido quedó colgado: ${e.message}`);
    }
    assert.equal(r.status, 409);
    assert.ok((await r.json()).error);
    assert.equal(readData(data, "queue.json").items.find((i) => i.id === cold.id).status, "open");
  } finally {
    server.kill();
  }
});

test("server: resolver con la cola que no se puede guardar no aplica la acción; un segundo click no la repite", { timeout: 40000 }, async () => {
  const data = mkdtempSync(path.join(tmpdir(), "asis-resolvewrite-"));
  writeFileSync(path.join(data, "settings.json"), JSON.stringify({ active: true, workdays: [0, 1, 2, 3, 4, 5, 6] }));
  const { server, base, post } = await startServer(4611, data);
  try {
    const conv = await (await fetch(`${base}/api/chat/new`, { method: "POST" })).json();
    const reply = { from: "acme-api", project: "Acme", inReplyTo: conv.id, text: "¿Anoto lo de Acme?", kind: "question", options: [
      { label: "Anotar", action: { type: "note.add", text: "Revisar la migración de Acme", project: "Acme" } },
    ] };
    assert.equal((await post("/api/agent-reply", reply)).status, 200);
    const q = (await (await fetch(`${base}/api/queue`)).json()).items.find((i) => i.kind === "question");
    const notes = async () => (await (await fetch(`${base}/api/notes`)).json()).notes.filter((n) => n.text === "Revisar la migración de Acme");
    // Una carpeta en el lugar del temporal: guardar queue.json falla.
    const blocker = path.join(data, `queue.json.${server.pid}.tmp`);
    mkdirSync(blocker);
    for (let click = 0; click < 2; click++) {
      const r = await post(`/api/queue/${q.id}/resolve`, { option: 0 });
      assert.notEqual(r.status, 200, `click ${click + 1}`);
      assert.equal((await notes()).length, 0, `click ${click + 1}: la nota no se anotó`);
    }
    rmSync(blocker, { recursive: true });
    const ok = await post(`/api/queue/${q.id}/resolve`, { option: 0 });
    assert.equal(ok.status, 200, await ok.clone().text());
    assert.equal((await notes()).length, 1);
    assert.equal(readData(data, "queue.json").items.find((i) => i.id === q.id).status, "resolved");
    assert.equal((await post(`/api/queue/${q.id}/resolve`, { option: 0 })).status, 409, "ya estaba resuelto: 409 con closed");
    assert.equal((await notes()).length, 1, "no se repite");
  } finally {
    server.kill();
  }
});
