import "./helpers/profile.mjs";
import { test } from "node:test";
import assert from "node:assert/strict";
import { REPLY_ENDPOINT, replyInstruction, validateReply, isDuplicateReply, importRepliesFromTimeline, replyKey } from "../lib/agentinbox.mjs";

test("la instrucción para la sesión destino: endpoint, campos, y NO SendMessage", () => {
  assert.equal(REPLY_ENDPOINT, "http://127.0.0.1:4521/api/agent-reply");
  const t = replyInstruction("4afa1abb-8ff1-4d76-ad21-7d0d76187995");
  assert.match(t, /http:\/\/127\.0\.0\.1:4521\/api\/agent-reply/);
  assert.match(t, /NO (me )?contestes por SendMessage/i);
  assert.match(t, /"from"/);
  assert.match(t, /"project"/);
  assert.match(t, /"inReplyTo": ?"4afa1abb-8ff1-4d76-ad21-7d0d76187995"/);
  assert.match(t, /"text"/);
  assert.match(t, /curl/);
  assert.match(t, /Invoke-RestMethod/);
  assert.doesNotMatch(t, /[\u2013\u2014]/);
});

test("validateReply: from y text obligatorios, tamaños acotados", () => {
  assert.deepEqual(validateReply({ from: " kiosko-minipos-d8 ", project: "Kiosko", inReplyTo: "abc", text: " Arranqué " }),
    { ok: true, errors: [], reply: { from: "kiosko-minipos-d8", project: "Kiosko", inReplyTo: "abc", text: "Arranqué" } });
  assert.equal(validateReply({ text: "x" }).ok, false);
  assert.equal(validateReply({ from: "a", text: "" }).ok, false);
  assert.equal(validateReply({ from: "a", text: "x".repeat(20001) }).ok, false);
  assert.equal(validateReply({ from: "a".repeat(101), text: "x" }).ok, false);
  assert.equal(validateReply(null).ok, false);
});

test("isDuplicateReply: mismo remitente y mismo texto dentro de 30 min es la misma respuesta", () => {
  const prev = [{ from: "estudio-app-peluqueria-0e", text: "Arranque Peluqueria 18/11: todo ok", at: "2026-11-18T11:20:00.000Z", key: replyKey("estudio-app-peluqueria-0e", "Arranque Peluqueria 18/11: todo ok") }];
  assert.equal(isDuplicateReply(prev, { from: "estudio-app-peluqueria-0e", text: "Arranque Peluqueria 18/11:  todo ok" }, new Date("2026-11-18T11:40:00Z")), true, "espacios de más no cuentan");
  assert.equal(isDuplicateReply(prev, { from: "estudio-app-peluqueria-0e", text: "Otra cosa" }, new Date("2026-11-18T11:40:00Z")), false);
  assert.equal(isDuplicateReply(prev, { from: "estudio-app-peluqueria-0e", text: "Arranque Peluqueria 18/11: todo ok" }, new Date("2026-11-18T13:00:00Z")), false, "más tarde es otra");
});

const msg = (from, to, ts, body) => ({ msgId: `${from}-${ts}`, ts, from, to, body, summary: "", fromProject: "", toProject: "" });

test("importRepliesFromTimeline: trae respuestas a pedidos del asistente que cayeron en otra sesión acme-*", () => {
  const messages = [
    msg("acme-44", "kiosko-minipos-d8", "2026-11-18T11:00:00.000Z", "¿Cómo arrancás hoy?"),
    msg("acme-44", "estudio-app-peluqueria-0e", "2026-11-18T11:00:05.000Z", "¿Cómo arrancás hoy?"),
    msg("kiosko-minipos-d8", "acme-54", "2026-11-18T11:05:00.000Z", "Arranque Kiosko 18/11: ..."),
    msg("estudio-app-peluqueria-0e", "acme-54", "2026-11-18T11:06:00.000Z", "Arranque Peluqueria 18/11: ..."),
    msg("kiosko-minipos-e5", "acme-54", "2026-11-18T11:07:00.000Z", "Esto se lo mandé a acme-54 por su pedido"),
    msg("kiosko-minipos-d8", "acme-44", "2026-11-18T09:00:00.000Z", "Antes del pedido: no cuenta"),
  ];
  const out = importRepliesFromTimeline(messages, new Set(["acme-44"]), []);
  assert.deepEqual(out.map((r) => [r.from, r.text, r.source]), [
    ["kiosko-minipos-d8", "Arranque Kiosko 18/11: ...", "transcript"],
    ["estudio-app-peluqueria-0e", "Arranque Peluqueria 18/11: ...", "transcript"],
  ]);
  // Ya importadas: no se repiten
  assert.deepEqual(importRepliesFromTimeline(messages, new Set(["acme-44"]), out), []);
});

test("importRepliesFromTimeline: también las que llegaron a la sesión del asistente (ya murió)", () => {
  const messages = [
    msg("acme-44", "kiosko-minipos-d8", "2026-11-18T11:00:00.000Z", "pedido"),
    msg("kiosko-minipos-d8", "acme-44", "2026-11-18T11:05:00.000Z", "respuesta directa"),
  ];
  assert.deepEqual(importRepliesFromTimeline(messages, new Set(["acme-44"]), []).map((r) => r.text), ["respuesta directa"]);
});

test("POST /api/agent-reply guarda la respuesta en la conversación que la pidió, sin duplicar", { skip: process.platform !== "win32" && false, timeout: 60000 }, async () => {
  const { spawn } = await import("node:child_process");
  const { mkdtempSync } = await import("node:fs");
  const { tmpdir } = await import("node:os");
  const path = (await import("node:path")).default;
  const { fileURLToPath } = await import("node:url");
  const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
  const port = 4598;
  const server = spawn(process.execPath, [path.join(ROOT, "server.mjs")], {
    env: { ...process.env, ASISTENTE_PORT: String(port), ASISTENTE_DATA: mkdtempSync(path.join(tmpdir(), "asis-inbox-")), ASISTENTE_NO_DESKTOP: "1" }, stdio: "ignore", windowsHide: true,
  });
  try {
    const base = `http://127.0.0.1:${port}`;
    for (let i = 0; i < 40; i++) { try { if ((await fetch(`${base}/api/health`)).ok) break; } catch { /* arranca */ } await new Promise((r) => setTimeout(r, 150)); }
    const conv = await (await fetch(`${base}/api/chat/new`, { method: "POST" })).json();
    const body = { from: "kiosko-minipos-d8", project: "Kiosko MiniPOS", inReplyTo: conv.id, text: "Arranque Kiosko 18/11: probando contra staging. Ñandú ok." };
    const r1 = await fetch(`${base}/api/agent-reply`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
    assert.equal(r1.status, 200);
    const j1 = await r1.json();
    assert.equal(j1.convId, conv.id);
    const r2 = await (await fetch(`${base}/api/agent-reply`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) })).json();
    assert.equal(r2.duplicate, true);
    const bad = await fetch(`${base}/api/agent-reply`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ text: "sin remitente" }) });
    assert.equal(bad.status, 400);
    const c = await (await fetch(`${base}/api/chat/${conv.id}`)).json();
    assert.deepEqual(c.messages.map((m) => [m.role, m.from, m.content]), [["agent", "kiosko-minipos-d8", body.text]]);
    const inbox = await (await fetch(`${base}/api/agent-inbox`)).json();
    assert.equal(inbox.items.length, 1);
    const agents = await (await fetch(`${base}/api/agents`)).json();
    assert.ok(agents.messages.some((m) => m.from === "kiosko-minipos-d8" && m.body === body.text), "aparece en Agentes");
  } finally {
    server.kill();
  }
});
