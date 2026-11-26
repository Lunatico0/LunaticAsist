import "./helpers/profile.mjs";
// Cola "Te necesitan" en el server: qué respuesta crea ítem, resolver (acción local o de UI),
// descartar, procesar la fría (sin turno queda abierta), persistencia en data/queue.json y el evento SSE "queue".
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { validateQueue } from "../lib/queue.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const JSON_HEADERS = { "Content-Type": "application/json" };

test("server: la cola nace de agent-reply y de la fría; resolver, descartar y procesar", { timeout: 40000 }, async () => {
  const port = 4600;
  const data = mkdtempSync(path.join(tmpdir(), "asis-queue-"));
  writeFileSync(path.join(data, "settings.json"), JSON.stringify({ active: true, workdays: [0, 1, 2, 3, 4, 5, 6], coldPolicy: "preguntar" }));
  const server = spawn(process.execPath, [path.join(ROOT, "server.mjs")], {
    env: { ...process.env, ASISTENTE_PORT: String(port), ASISTENTE_DATA: data, ASISTENTE_NO_DESKTOP: "1" }, stdio: "ignore", windowsHide: true,
  });
  const ctrl = new AbortController();
  try {
    const base = `http://127.0.0.1:${port}`;
    for (let i = 0; i < 40; i++) { try { if ((await fetch(`${base}/api/health`)).ok) break; } catch { /* arranca */ } await new Promise((r) => setTimeout(r, 150)); }
    let sse = "";
    const ev = await fetch(`${base}/api/events`, { signal: ctrl.signal });
    (async () => { try { for await (const c of ev.body) sse += Buffer.from(c).toString("utf8"); } catch { /* cortado */ } })();
    const post = (p, body) => fetch(`${base}${p}`, { method: "POST", headers: JSON_HEADERS, body: JSON.stringify(body || {}) });
    const queue = async () => (await (await fetch(`${base}/api/queue`)).json()).items;
    const conv = await (await fetch(`${base}/api/chat/new`, { method: "POST" })).json();

    // Pregunta con opciones que llega con la conversación fría (coldPolicy "preguntar"): SOLO el
    // ítem question. La pregunta ya es su ítem: no se arma la fría.
    const q1 = { from: "acme-api", project: "Acme", inReplyTo: conv.id, text: "¿Migro la tabla de Acme hoy?", kind: "question", options: [
      { label: "Anotar", action: { type: "note.add", text: "Migrar la tabla de Acme", project: "Acme" } },
      { label: "Marcar nota", action: { type: "note.done", id: "n-nada", done: true } },
    ] };
    assert.equal((await post("/api/agent-reply", q1)).status, 200);
    let items = await queue();
    assert.deepEqual(items.map((i) => i.kind), ["question"], JSON.stringify(items));
    const question = items[0];
    assert.equal(question.convId, conv.id);
    // Info sin opciones: no crea su propio ítem; como está suelta y la conversación sigue fría, arma la fría.
    assert.equal((await post("/api/agent-reply", { from: "kiosko-web", project: "Kiosko", inReplyTo: conv.id, text: "Deploy de Kiosko listo." })).status, 200);
    items = await queue();
    assert.deepEqual(items.map((i) => i.kind).sort(), ["cold", "question"], JSON.stringify(items));
    assert.ok(!items.some((i) => i.from === "kiosko-web" && i.kind !== "cold"), "info sin options no crea su ítem");
    const cold = items.find((i) => i.kind === "cold");
    assert.equal(cold.from, "kiosko-web");
    assert.equal(cold.detail, "Deploy de Kiosko listo.");
    assert.equal(cold.convId, conv.id);
    assert.equal(cold.estimateUsd, 3.5, "sin turnos fríos guardados: el máximo del rango medido");
    assert.match(cold.text, /1\.40.*3\.50/);
    // El widget recibe el aviso del ítem (con sus botones), no el aviso crudo.
    await new Promise((r) => setTimeout(r, 200));
    const widgetEvents = sse.split("\n").filter((l) => l.startsWith("data:") && l.includes('"type":"widget"')).map((l) => JSON.parse(l.slice(5)));
    const forQuestion = widgetEvents.find((e) => e.queueId === question.id);
    assert.ok(forQuestion, JSON.stringify(widgetEvents));
    assert.ok(forQuestion.view.buttons.some((b) => b.label === "Anotar"), "trae las opciones de la sesión");
    assert.ok(!widgetEvents.some((e) => e.title === "Respuesta de acme-api" && !e.queueId), "sin aviso crudo para la pregunta");
    assert.ok(widgetEvents.some((e) => e.queueId === cold.id), "la info suelta avisa con la fría");

    // Acción local que falla: 400 y la cola no cambia.
    const bad = await post(`/api/queue/${question.id}/resolve`, { option: 1 });
    assert.equal(bad.status, 400);
    assert.ok((await queue()).some((i) => i.id === question.id), "sigue abierto");
    // Acción local que anda: la aplica el server y el ítem se cierra.
    const ok = await post(`/api/queue/${question.id}/resolve`, { option: 0 });
    assert.equal(ok.status, 200);
    const okBody = await ok.json();
    assert.equal(okBody.effect.kind, "local");
    assert.equal(okBody.effect.action.type, "note.add");
    const notes = await (await fetch(`${base}/api/notes`)).json();
    assert.ok(notes.notes.some((n) => n.text === "Migrar la tabla de Acme"), "la nota quedó anotada");
    assert.equal((await post(`/api/queue/${question.id}/resolve`, { option: 0 })).status, 409, "ya estaba resuelto: 409 con closed");
    assert.equal((await post("/api/queue/q-nada/resolve", { option: 0 })).status, 404);

    // teams-reply: el server resuelve y devuelve la acción de UI; nada vuelve a la sesión.
    const tr = { from: "kiosko-web", project: "Kiosko", inReplyTo: conv.id, text: "Ana Torres pregunta por el deploy de Kiosko", kind: "teams", options: [
      { label: "Responder", action: { type: "teams-reply", text: "Hola Ana, sale hoy.", url: "https://teams.example.com/l/1" } },
    ] };
    await post("/api/agent-reply", tr);
    const teams = (await queue()).find((i) => i.kind === "teams");
    const trRes = await (await post(`/api/queue/${teams.id}/resolve`, { option: 0 })).json();
    assert.deepEqual(trRes, { ok: true, effect: { kind: "ui", action: tr.options[0].action } });

    // Descartar.
    await post("/api/agent-reply", { from: "acme-api", project: "Acme", inReplyTo: conv.id, text: "¿Borro la rama vieja?", kind: "decision" });
    const dec = (await queue()).find((i) => i.kind === "decision");
    assert.equal((await post(`/api/queue/${dec.id}/process`)).status, 400, "procesar es solo para la fría");
    assert.equal((await post(`/api/queue/${dec.id}/discard`)).status, 200);
    // Procesar la fría: en el server de test el turno no corre, así que queda abierta con el error
    // (el camino que corre está en queue-process-server.test.mjs).
    const proc = await post(`/api/queue/${cold.id}/process`);
    assert.equal(proc.status, 409);
    assert.ok((await proc.json()).error);
    assert.deepEqual((await queue()).map((i) => i.id), [cold.id], "solo queda la fría");

    const doc = JSON.parse(readFileSync(path.join(data, "queue.json"), "utf8"));
    assert.equal(validateQueue(doc).ok, true, validateQueue(doc).errors.join(" "));
    assert.deepEqual(Object.fromEntries(doc.items.map((i) => [i.kind, i.status])), { question: "resolved", cold: "open", teams: "resolved", decision: "discarded" });
    await new Promise((r) => setTimeout(r, 200));
    assert.match(sse, /"type":"queue"/, "avisa por SSE");
  } finally {
    ctrl.abort();
    server.kill();
  }
});
