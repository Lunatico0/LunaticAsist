import "./helpers/profile.mjs";
// Registro de sesiones y cierre del día en el server: GET /api/sessions, abrir y pedirle algo a
// una sesión, el resumen del cierre y "Cerrar" con decisiones para la cola, el plan y el inbox.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { localDateKey, addDays } from "../lib/time.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const JSON_HEADERS = { "Content-Type": "application/json" };

test("server: registro de sesiones, pedirle a una sesión, resumen y cierre con decisiones", { timeout: 40000 }, async () => {
  const port = 4601;
  const data = mkdtempSync(path.join(tmpdir(), "asis-sessions-"));
  const today = localDateKey(new Date());
  const tomorrow = addDays(today, 1);
  const iso = new Date().toISOString();
  writeFileSync(path.join(data, "settings.json"), JSON.stringify({ active: true, workdays: [0, 1, 2, 3, 4, 5, 6], autoWakeDailyMax: 9 }));
  writeFileSync(path.join(data, "plan.json"), JSON.stringify({ version: 1, days: { [today]: [
    { id: "p-1", text: "Revisar el deploy de Kiosko", time: null, done: false },
    { id: "p-2", text: "Ordenar tickets de Acme", time: null, done: false },
    { id: "p-3", text: "Daily", time: "09:00", done: true },
  ] } }));
  writeFileSync(path.join(data, "inbox.json"), JSON.stringify({ version: 1, items: [
    { id: "i-1", from: "Ana Torres", text: "¿Me pasás el link del deploy de Kiosko?", status: "pendiente", date: iso },
    { id: "i-2", from: "Ana Torres", text: "Gracias", status: "respondido", date: iso },
    { id: "i-3", from: "Acme", text: "Recordatorio de la demo", status: "decidido", date: iso },
  ] }));
  writeFileSync(path.join(data, "notes.json"), JSON.stringify({ version: 1, notes: [
    { id: "n-1", text: "Mejorar el resumen del cierre", project: null, createdAt: iso, updatedAt: iso, doneAt: null },
    { id: "n-2", text: "Ya hecha", project: null, createdAt: iso, updatedAt: iso, doneAt: iso },
  ] }));
  const server = spawn(process.execPath, [path.join(ROOT, "server.mjs")], {
    env: { ...process.env, ASISTENTE_PORT: String(port), ASISTENTE_DATA: data, ASISTENTE_NO_DESKTOP: "1" }, stdio: "ignore", windowsHide: true,
  });
  const exited = new Promise((r) => server.on("exit", r));
  try {
    const base = `http://127.0.0.1:${port}`;
    for (let i = 0; i < 40; i++) { try { if ((await fetch(`${base}/api/health`)).ok) break; } catch { /* arranca */ } await new Promise((r) => setTimeout(r, 150)); }
    const post = (p, body) => fetch(`${base}${p}`, { method: "POST", headers: JSON_HEADERS, body: JSON.stringify(body || {}) });
    const sessions = async () => (await (await fetch(`${base}/api/sessions`)).json()).sessions;
    assert.deepEqual(await sessions(), []);

    // Sin conversación activa ni ninguna guardada: arma una nueva y deja el pedido ahí.
    const first = await post("/api/sessions/acme-api/ask", { text: "¿Cómo va?" });
    assert.equal(first.status, 200);
    await first.text();
    const created = (await (await fetch(`${base}/api/chat`)).json()).conversations;
    assert.equal(created.length, 1);
    const firstConv = await (await fetch(`${base}/api/chat/${created[0].id}`)).json();
    assert.ok(firstConv.messages.some((m) => m.role === "user" && m.content === "Pedile a acme-api: ¿Cómo va?"));
    const conv = await (await fetch(`${base}/api/chat/new`, { method: "POST" })).json();
    await post(`/api/chat/${conv.id}/activate`);

    // Respuestas entrantes: "in" en el registro.
    await post("/api/agent-reply", { from: "acme-api", project: "Acme", inReplyTo: conv.id, text: "Terminé la migración de Acme." });
    await post("/api/agent-reply", { from: "kiosko-web", project: "Kiosko", inReplyTo: conv.id, text: "¿Publico la versión de Kiosko?", kind: "question" });
    let list = await sessions();
    const by = Object.fromEntries(list.map((s) => [s.name, s]));
    assert.equal(by["acme-api"].state, "respondió");
    assert.equal(by["acme-api"].lastSummary, "Terminé la migración de Acme.");
    assert.equal(by["kiosko-web"].state, "te necesita");
    assert.equal(by["kiosko-web"].project, "Kiosko");

    // Abrir: valida y falla en el server de test (sin claude ni carpetas): no registra nada.
    assert.equal((await post("/api/sessions/open", { project: "Acme" })).status, 400, "falta text");
    const open = await post("/api/sessions/open", { project: "Acme", text: "Revisá los tests de Acme" });
    assert.equal(open.status, 400);
    assert.ok((await open.json()).error);
    assert.equal((await sessions()).length, 2);

    // Pedirle algo a una sesión: no le escribe, deja el mensaje del usuario en la conversación activa.
    assert.equal((await post("/api/sessions/acme-api/ask", { text: "  " })).status, 400);
    const ask = await post("/api/sessions/acme-api/ask", { text: "¿Cómo va el deploy?" });
    assert.equal(ask.status, 200);
    const events = (await ask.text()).split("\n\n").filter((b) => b.startsWith("data: ")).map((b) => JSON.parse(b.slice(6)));
    assert.equal(events.find((e) => e.type === "start").userMessage.content, "Pedile a acme-api: ¿Cómo va el deploy?");
    const saved = await (await fetch(`${base}/api/chat/${conv.id}`)).json();
    assert.ok(saved.messages.some((m) => m.role === "user" && m.content === "Pedile a acme-api: ¿Cómo va el deploy?"));

    // Resumen del cierre.
    const sum = await (await fetch(`${base}/api/closing/summary`)).json();
    assert.equal(sum.date, today);
    const s = Object.fromEntries(sum.sessions.map((x) => [x.name, x]));
    assert.deepEqual(s["acme-api"].messages.map((m) => [m.text, m.source]), [["Terminé la migración de Acme.", "inbox"]]);
    assert.equal(s["acme-api"].summary, "Terminé la migración de Acme.");
    assert.equal(s["kiosko-web"].messages.length, 1);
    assert.deepEqual(sum.pending.queue.map((i) => i.from), ["kiosko-web"]);
    assert.deepEqual(sum.pending.plan.map((i) => i.id), ["p-1", "p-2"]);
    assert.deepEqual(sum.pending.inbox.map((i) => i.id), ["i-1", "i-3"]);
    assert.deepEqual(sum.notes.map((n) => n.id), ["n-1"]);
    assert.equal(sum.costToday, null);
    assert.deepEqual(sum.wakes, { count: 0, max: 9 });

    // Cerrar con decisiones inválidas o incompletas: 400 y el server sigue.
    const qid = sum.pending.queue[0].id;
    assert.equal((await post("/api/closing", { answer: "close", decisions: { [qid]: "move", "p-9": "move" } })).status, 400);
    assert.equal((await post("/api/closing", { answer: "close", decisions: { "p-1": "move" } })).status, 400, `falta ${qid}`);
    assert.equal((await post("/api/closing", { answer: "close", decisions: { [qid]: "guardar" } })).status, 400);
    assert.ok((await fetch(`${base}/api/health`)).ok, "sigue vivo");

    const close = await post("/api/closing", { answer: "close", decisions: { [qid]: "move", "p-1": "move", "p-2": "discard", "i-1": "move", "i-3": "discard" } });
    assert.equal(close.status, 200);
    await Promise.race([exited, new Promise((r) => setTimeout(r, 5000))]);

    const plan = JSON.parse(readFileSync(path.join(data, "plan.json"), "utf8"));
    assert.deepEqual(plan.days[today].map((i) => i.id), ["p-3"], "p-1 pasó a mañana y p-2 se borró");
    const next = plan.days[tomorrow].map((i) => i.text);
    assert.ok(next.includes("Revisar el deploy de Kiosko"));
    assert.ok(next.some((t) => /Ana Torres/.test(t) && /link del deploy/.test(t)), JSON.stringify(next));
    const inbox = JSON.parse(readFileSync(path.join(data, "inbox.json"), "utf8"));
    assert.deepEqual(Object.fromEntries(inbox.items.map((i) => [i.id, i.status])), { "i-1": "respondido", "i-2": "respondido", "i-3": "descartado" });
    const queue = JSON.parse(readFileSync(path.join(data, "queue.json"), "utf8"));
    const moved = queue.items.find((i) => i.id === qid);
    assert.equal(moved.status, "moved");
    assert.equal(moved.movedTo, tomorrow);
    const reg = JSON.parse(readFileSync(path.join(data, "sessions.json"), "utf8"));
    assert.deepEqual(Object.keys(reg.sessions).sort(), ["acme-api", "kiosko-web"]);
    const state = JSON.parse(readFileSync(path.join(data, "state.json"), "utf8"));
    assert.equal(state.closing.closedForToday, true);
  } finally {
    server.kill();
  }
});

test("server: un cierre que no se puede guardar entero no toca nada, y reintentarlo no duplica", { timeout: 40000 }, async () => {
  const port = 4604;
  const data = mkdtempSync(path.join(tmpdir(), "asis-closing-"));
  const today = localDateKey(new Date());
  const tomorrow = addDays(today, 1);
  const planDoc = { version: 1, days: { [today]: [{ id: "p-1", text: "Revisar el deploy de Kiosko", time: null, done: false }] } };
  // Fecha que no es ISO: el inbox ya no pasa la validación cuando se lo quiere guardar.
  const inboxDoc = { version: 1, items: [{ id: "i-1", from: "Juan Perez", text: "¿Sale hoy lo de Acme?", status: "pendiente", date: "26/11 10:00" }] };
  writeFileSync(path.join(data, "settings.json"), JSON.stringify({ active: true, workdays: [0, 1, 2, 3, 4, 5, 6] }));
  writeFileSync(path.join(data, "plan.json"), JSON.stringify(planDoc));
  writeFileSync(path.join(data, "inbox.json"), JSON.stringify(inboxDoc));
  const server = spawn(process.execPath, [path.join(ROOT, "server.mjs")], {
    env: { ...process.env, ASISTENTE_PORT: String(port), ASISTENTE_DATA: data, ASISTENTE_NO_DESKTOP: "1" }, stdio: "ignore", windowsHide: true,
  });
  try {
    const base = `http://127.0.0.1:${port}`;
    for (let i = 0; i < 40; i++) { try { if ((await fetch(`${base}/api/health`)).ok) break; } catch { /* arranca */ } await new Promise((r) => setTimeout(r, 150)); }
    const close = () => fetch(`${base}/api/closing`, { method: "POST", headers: JSON_HEADERS, body: JSON.stringify({ answer: "close", decisions: { "p-1": "move", "i-1": "move" } }) });
    for (let attempt = 0; attempt < 2; attempt++) {
      const r = await close();
      assert.equal(r.status, 409, `intento ${attempt + 1}`);
      assert.match((await r.json()).error, /inbox/i);
      const plan = JSON.parse(readFileSync(path.join(data, "plan.json"), "utf8"));
      assert.deepEqual(plan.days[today].map((i) => i.id), ["p-1"], "p-1 sigue hoy");
      assert.ok(!(plan.days[tomorrow] || []).length, "nada pasó a mañana");
      assert.deepEqual(JSON.parse(readFileSync(path.join(data, "inbox.json"), "utf8")), inboxDoc);
    }
    assert.ok((await fetch(`${base}/api/health`)).ok, "sigue vivo");
  } finally {
    server.kill();
  }
});
