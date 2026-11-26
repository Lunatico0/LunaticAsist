import "./helpers/profile.mjs";
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, appendFileSync, utimesSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import {
  projectFromFolder, extractRecords, buildTimeline, TranscriptScanner, isSubagentTarget, Extractor,
} from "../lib/transcripts.mjs";

// ---------- líneas con la forma real de los transcripts ----------
const sendLine = (id, to, message, summary, ts, sid = "S-A") => JSON.stringify({
  type: "assistant", timestamp: ts, sessionId: sid, cwd: "C:\\ws\\acme",
  message: { role: "assistant", content: [{ type: "tool_use", id, name: "SendMessage", input: { to, message, summary } }] },
});
const sendResult = (toolId, msgId, ts, sid = "S-A") => JSON.stringify({
  type: "user", timestamp: ts, sessionId: sid,
  message: { role: "user", content: [{ tool_use_id: toolId, type: "tool_result", content: [{ type: "text", text: JSON.stringify({ success: true, message: "ok", msg_id: msgId }) }] }] },
});
const inboundUser = (msgId, from, body, ts, sid = "S-B") => JSON.stringify({
  type: "user", isMeta: true, timestamp: ts, sessionId: sid,
  message: { role: "user", content: `Another Claude session sent a message:\n<cross-session-message from="uds:x" from-name="${from}">\n${body}\n</cross-session-message>` },
  origin: { kind: "peer", msg_id: msgId, name: from, body, fromMode: "prompting" },
});
const inboundQueued = (msgId, from, body, ts, sid = "S-A") => JSON.stringify({
  type: "attachment", timestamp: ts, sessionId: sid,
  attachment: { type: "queued_command", prompt: `<cross-session-message from-name="${from}">${body}</cross-session-message>`, origin: { kind: "peer", msg_id: msgId, name: from, body } },
});
const queueOp = (from, body, ts) => JSON.stringify({
  type: "queue-operation", operation: "enqueue", timestamp: ts, content: `<cross-session-message from-name="${from}">${body}</cross-session-message>`,
});
const listAgents = (name, ts, sid = "S-A") => JSON.stringify({
  type: "user", timestamp: ts, sessionId: sid,
  message: { role: "user", content: [{ tool_use_id: "t-la", type: "tool_result", content: `This session is ${name} [fa74bd] \u2014 the name other sessions use to message it` }] },
});

test("projectFromFolder deriva el proyecto del nombre de carpeta", () => {
  assert.deepEqual(projectFromFolder("C--ws-acme"), { key: "acme", name: "Acme" });
  assert.deepEqual(projectFromFolder("c--ws-acme-Kiosko-kiosko-minipos"), { key: "kiosko-minipos", name: "Kiosko MiniPOS" });
  assert.deepEqual(projectFromFolder("C--ws-acme-caja-minipos"), { key: "caja-minipos", name: "Caja MiniPOS" });
  assert.deepEqual(projectFromFolder("c--ws-acme-Estudio-estudio-app-peluqueria"), { key: "estudio-app-peluqueria", name: "Peluqueria" });
  assert.deepEqual(projectFromFolder("C--ws-personal-blog"), { key: "personal-blog", name: "personal blog" });
});

test("isSubagentTarget distingue subagentes internos de otras sesiones", () => {
  assert.equal(isSubagentTarget("a4ffba1622ccf584d"), true);
  assert.equal(isSubagentTarget("main"), true);
  assert.equal(isSubagentTarget("kiosko-minipos-e5"), false);
});

test("extractRecords: SendMessage saliente con su msg_id", () => {
  const recs = extractRecords([
    sendLine("tu1", "kiosko-minipos-e5", "Pedido de estado", "ask e5", "2026-11-17T19:13:10Z"),
    sendResult("tu1", "m-1", "2026-11-17T19:13:11Z"),
  ].map((l) => JSON.parse(l)));
  const out = recs.filter((r) => r.kind === "out");
  assert.equal(out.length, 1);
  assert.deepEqual(
    { to: out[0].to, body: out[0].body, summary: out[0].summary, msgId: out[0].msgId, ts: out[0].ts },
    { to: "kiosko-minipos-e5", body: "Pedido de estado", summary: "ask e5", msgId: "m-1", ts: "2026-11-17T19:13:10Z" },
  );
});

test("extractRecords: entrantes por user y por queued_command; ignora queue-operation", () => {
  const recs = extractRecords([
    inboundUser("m-2", "kiosko-minipos-86", "ya podés buildear", "2026-11-16T20:11:32Z"),
    inboundQueued("m-3", "kiosko-minipos-f7", "Estado de Kiosko", "2026-11-17T19:13:27Z"),
    queueOp("kiosko-minipos-f7", "Estado de Kiosko", "2026-11-17T19:13:27Z"),
  ].map((l) => JSON.parse(l)));
  const inbound = recs.filter((r) => r.kind === "in");
  assert.deepEqual(inbound.map((r) => [r.from, r.msgId, r.body]), [
    ["kiosko-minipos-86", "m-2", "ya podés buildear"],
    ["kiosko-minipos-f7", "m-3", "Estado de Kiosko"],
  ]);
});

test("extractRecords: nombre propio desde ListAgents; ignora sends a subagentes", () => {
  const recs = extractRecords([
    listAgents("acme-54", "2026-11-17T19:12:00Z"),
    sendLine("tu9", "a4ffba1622ccf584d", "subtarea", "", "2026-11-17T19:12:30Z"),
  ].map((l) => JSON.parse(l)));
  assert.deepEqual(recs, [{ kind: "self", name: "acme-54" }]);
});

test("extractRecords ignora las entregas de subagentes (senderTaskId o hand-back)", () => {
  const recs = extractRecords([
    { type: "user", timestamp: "2026-11-17T19:15:30Z", origin: { kind: "peer", from: "a04f9f6c1393ebc58", senderTaskId: "a04f9f6c1393ebc58", body: "[Subagent hand-back] informe", name: "general-purpose" } },
    { type: "user", timestamp: "2026-11-17T19:15:31Z", origin: { kind: "peer", from: "uds:x", msg_id: "z", name: "explore", body: "[Subagent hand-back] otro" } },
  ]);
  assert.deepEqual(recs, []);
});

test("buildTimeline traduce un destino 'uds:' al nombre de la sesión dueña de esa dirección", () => {
  const files = [
    { file: "A.jsonl", sessionId: "S-A", project: { key: "acme", name: "Acme" }, records: [
      { kind: "self", name: "acme-54" },
      { kind: "in", from: "kiosko-minipos-e5", fromAddr: "uds:\\\\.\\pipe\\LOCAL\\cc-msg-abc", body: "hola", msgId: "m-1", ts: "2026-11-17T19:13:10Z" },
    ] },
    { file: "B.jsonl", sessionId: "S-B", project: { key: "kiosko-minipos", name: "Kiosko MiniPOS" }, records: [
      { kind: "out", to: "uds:\\\\.\\pipe\\LOCAL\\cc-msg-def", body: "a una dirección sin nombre", summary: "", msgId: "m-3", ts: "2026-11-17T19:14:00Z" },
      { kind: "out", to: "uds:\\\\.\\pipe\\LOCAL\\cc-msg-abc", body: "a mí misma por dirección", summary: "", msgId: "m-4", ts: "2026-11-17T19:15:00Z" },
    ] },
  ];
  const tl = buildTimeline(files, { since: new Date("2026-11-10T00:00:00Z") });
  const m3 = tl.messages.find((m) => m.msgId === "m-3");
  assert.equal(m3.to, "sesión sin nombre (def)");
  const m4 = tl.messages.find((m) => m.msgId === "m-4");
  assert.equal(m4.to, "kiosko-minipos-e5");
});

test("buildTimeline une saliente y entrante por msg_id y resuelve nombres", () => {
  const files = [
    { file: "A.jsonl", sessionId: "S-A", project: { key: "acme", name: "Acme" }, records: [
      { kind: "self", name: "acme-54" },
      { kind: "out", to: "kiosko-minipos-e5", body: "Pedido", summary: "ask", msgId: "m-1", ts: "2026-11-17T19:13:10Z" },
      { kind: "in", from: "kiosko-minipos-e5", body: "Respuesta", msgId: "m-9", ts: "2026-11-17T19:20:00Z" },
    ] },
    { file: "B.jsonl", sessionId: "S-B", project: { key: "kiosko-minipos", name: "Kiosko MiniPOS" }, records: [
      { kind: "in", from: "acme-54", body: "Pedido", msgId: "m-1", ts: "2026-11-17T19:13:12Z" },
      { kind: "out", to: "acme-54", body: "Respuesta", summary: "status", msgId: "m-9", ts: "2026-11-17T19:19:59Z" },
    ] },
  ];
  const tl = buildTimeline(files, { since: new Date("2026-11-10T00:00:00Z") });
  assert.equal(tl.messages.length, 2, "cada mensaje aparece una sola vez");
  const [m1, m2] = tl.messages;
  assert.deepEqual([m1.from, m1.to, m1.fromProject, m1.toProject], ["acme-54", "kiosko-minipos-e5", "Acme", "Kiosko MiniPOS"]);
  assert.deepEqual([m2.from, m2.to, m2.summary], ["kiosko-minipos-e5", "acme-54", "status"]);
  assert.equal(m1.conversation, m2.conversation);
  assert.equal(tl.sessions.find((s) => s.name === "kiosko-minipos-e5").project, "Kiosko MiniPOS");
  assert.equal(tl.sessions.find((s) => s.name === "kiosko-minipos-e5").lastSaid.body, "Respuesta");
  assert.deepEqual(tl.sessionNames, { "S-A": "acme-54", "S-B": "kiosko-minipos-e5" }, "id de sesión a nombre (para saber cuáles son del asistente)");
});

test("Extractor guarda la carpeta (cwd) de la sesión, sin sumarla a los registros (3.2)", () => {
  const ex = new Extractor();
  ex.feed(JSON.parse(listAgents("acme-54", "2026-11-17T19:12:00Z")));
  assert.equal(ex.cwd, null, "esa línea no trae cwd");
  ex.feed(JSON.parse(sendLine("tu1", "kiosko-minipos-e5", "hola", "", "2026-11-17T19:13:10Z")));
  assert.equal(ex.cwd, "C:\\ws\\acme");
  assert.deepEqual(ex.records.map((r) => r.kind), ["self", "out"]);
});

test("buildTimeline: sessionCwds lleva el nombre de cada sesión a su carpeta (3.2)", () => {
  const files = [
    { file: "A.jsonl", sessionId: "S-A", project: { key: "acme", name: "Acme" }, cwd: "C:\\ws\\acme", records: [{ kind: "self", name: "acme-54" }] },
    { file: "B.jsonl", sessionId: "S-B", project: { key: "acme", name: "Acme" }, cwd: null, records: [{ kind: "self", name: "acme-55" }] },
  ];
  assert.deepEqual(buildTimeline(files).sessionCwds, { "acme-54": "C:\\ws\\acme" });
});

test("buildTimeline filtra por fecha y usa un nombre de respaldo si no hay nombre", () => {
  const files = [{ file: "C.jsonl", sessionId: "abcd1234-0000", project: { key: "acme", name: "Acme" }, records: [
    { kind: "out", to: "kiosko-minipos-e5", body: "viejo", summary: "", msgId: "m-old", ts: "2026-11-01T10:00:00Z" },
    { kind: "out", to: "kiosko-minipos-e5", body: "nuevo", summary: "", msgId: null, ts: "2026-11-17T10:00:00Z" },
  ] }];
  const tl = buildTimeline(files, { since: new Date("2026-11-10T00:00:00Z") });
  assert.equal(tl.messages.length, 1);
  assert.equal(tl.messages[0].from, "acme (abcd1234)");
});

test("TranscriptScanner lee incremental: solo lo nuevo de cada archivo", async () => {
  const root = mkdtempSync(path.join(tmpdir(), "asis-tr-"));
  const dirA = path.join(root, "C--ws-acme");
  const dirB = path.join(root, "c--ws-acme-Kiosko-kiosko-minipos");
  mkdirSync(dirA); mkdirSync(dirB); mkdirSync(path.join(dirA, "S-A", "subagents"), { recursive: true });
  const fa = path.join(dirA, "S-A.jsonl");
  const fb = path.join(dirB, "S-B.jsonl");
  const recent = new Date().toISOString();
  writeFileSync(fa, [listAgents("acme-54", recent), sendLine("tu1", "kiosko-minipos-e5", "Pedido", "ask", recent), sendResult("tu1", "m-1", recent)].join("\n") + "\n");
  writeFileSync(fb, inboundUser("m-1", "acme-54", "Pedido", recent) + "\n");
  // Un subagente no se lee
  writeFileSync(path.join(dirA, "S-A", "subagents", "agent-x.jsonl"), sendLine("tu5", "main", "x", "", recent) + "\n");
  // Una línea a medio escribir no rompe nada
  appendFileSync(fb, '{"type":"user","timest');

  const sc = new TranscriptScanner({ root, days: 7 });
  let tl = await sc.scan();
  assert.equal(tl.messages.length, 1);
  assert.equal(sc.stats.linesParsed > 0, true);

  const before = sc.stats.bytesRead;
  tl = await sc.scan();
  assert.equal(sc.stats.bytesRead, before, "sin cambios no relee");

  // Se completa la línea a medias y llega una respuesta
  appendFileSync(fb, 'amp":"x"}\n' + sendLine("tu2", "acme-54", "Respuesta", "status", recent, "S-B") + "\n" + sendResult("tu2", "m-2", recent, "S-B") + "\n");
  tl = await sc.scan();
  assert.equal(tl.messages.length, 2);
  // S-B nunca llamó a ListAgents: su nombre sale del msg_id m-1 que le mandaron a "kiosko-minipos-e5"
  assert.equal(tl.messages.find((m) => m.msgId === "m-2").from, "kiosko-minipos-e5");
  assert.equal(tl.messages.find((m) => m.msgId === "m-2").to, "acme-54");
  // La carpeta de cada sesión sale de la línea del transcript (3.2: git por proyecto)
  assert.equal(tl.sessionCwds["acme-54"], "C:\\ws\\acme");
});

test("TranscriptScanner ignora archivos de más de N días", async () => {
  const root = mkdtempSync(path.join(tmpdir(), "asis-tr-"));
  const dir = path.join(root, "C--ws-acme");
  mkdirSync(dir);
  const f = path.join(dir, "old.jsonl");
  writeFileSync(f, sendLine("tu1", "kiosko-minipos-e5", "viejo", "", "2026-10-01T10:00:00Z") + "\n");
  const old = new Date(Date.now() - 20 * 86400000);
  utimesSync(f, old, old);
  const sc = new TranscriptScanner({ root, days: 7 });
  const tl = await sc.scan();
  assert.equal(tl.messages.length, 0);
  assert.equal(sc.stats.filesRead, 0);
});

// ---------- 3.3: herramienta pendiente (permiso), nombre de la sesión y actividad ----------
const toolUse = (id, name, ts, sid = "S-A") => JSON.stringify({
  type: "assistant", timestamp: ts, sessionId: sid, cwd: "C:\\ws\\acme",
  message: { role: "assistant", content: [{ type: "text", text: "voy" }, { type: "tool_use", id, name, input: { command: "npm test" } }] },
});
const toolResult = (id, ts, sid = "S-A", text = "salida larga") => JSON.stringify({
  type: "user", timestamp: ts, sessionId: sid,
  message: { role: "user", content: [{ tool_use_id: id, type: "tool_result", content: [{ type: "text", text }] }] },
});
const agentName = (name, sid = "S-A") => JSON.stringify({ type: "agent-name", agentName: name, sessionId: sid });

test("Extractor: un tool_use sin su tool_result queda pendiente (3.3)", () => {
  const ex = new Extractor();
  assert.equal(ex.pendingTool(), null);
  ex.feed(JSON.parse(toolUse("tb1", "Bash", "2026-11-26T14:00:00Z")));
  assert.deepEqual(ex.pendingTool(), { id: "tb1", name: "Bash", ts: "2026-11-26T14:00:00Z" });
  ex.feed(JSON.parse(toolResult("tb1", "2026-11-26T14:00:05Z")));
  assert.equal(ex.pendingTool(), null, "con su resultado ya no está pendiente");
  ex.feed(JSON.parse(sendLine("ts1", "kiosko-minipos-e5", "hola", "", "2026-11-26T14:01:00Z")));
  assert.equal(ex.pendingTool().name, "SendMessage");
  assert.deepEqual(ex.records.map((r) => r.kind), ["out"], "los registros de mensajes no cambian");
});

test("Extractor: el nombre de claude --name (registro agent-name) (3.3)", () => {
  const ex = new Extractor();
  ex.feed(JSON.parse(agentName("acme-54")));
  assert.equal(ex.agentName, "acme-54");
  assert.deepEqual(ex.records, [], "no suma registros: la línea de tiempo no cambia");
});

test("buildTimeline: sessionActivity por nombre (en minúsculas) con el mtime y la herramienta pendiente (3.3)", () => {
  const files = [
    { file: "A.jsonl", sessionId: "S-A", project: { key: "acme", name: "Acme" }, records: [{ kind: "self", name: "Acme-54" }], mtimeMs: 1000, pendingTool: { id: "t", name: "Bash", ts: null } },
    { file: "B.jsonl", sessionId: "S-B", project: { key: "acme", name: "Acme" }, records: [], agentName: "demo-1", mtimeMs: 2000, pendingTool: null },
    { file: "C.jsonl", sessionId: "S-C", project: { key: "acme", name: "Acme" }, records: [], agentName: "demo-1", mtimeMs: 500, pendingTool: { id: "x", name: "Bash", ts: null } },
  ];
  const act = buildTimeline(files).sessionActivity;
  assert.deepEqual(act["acme-54"], { mtimeMs: 1000, pendingTool: { id: "t", name: "Bash", ts: null } });
  assert.deepEqual(act["demo-1"], { mtimeMs: 2000, pendingTool: null }, "gana el transcript más nuevo");
});

test("TranscriptScanner: sessionActivity desde los archivos reales, sin parsear los tool_result largos (3.3)", async () => {
  const root = mkdtempSync(path.join(tmpdir(), "asis-tr-"));
  const dir = path.join(root, "C--ws-acme");
  mkdirSync(dir);
  const f = path.join(dir, "S-A.jsonl");
  const recent = new Date().toISOString();
  writeFileSync(f, [agentName("demo-api-1"), toolUse("tb1", "Read", recent), toolResult("tb1", recent), toolUse("tb2", "Bash", recent)].join("\n") + "\n");
  const when = new Date(Date.now() - 50 * 60000);
  utimesSync(f, when, when);
  const sc = new TranscriptScanner({ root, days: 7 });
  const tl = await sc.scan();
  const a = tl.sessionActivity["demo-api-1"];
  assert.ok(a, JSON.stringify(tl.sessionActivity));
  assert.equal(Math.round(a.mtimeMs / 1000), Math.round(when.getTime() / 1000));
  assert.equal(a.pendingTool.name, "Bash");
  assert.equal(sc.stats.linesParsed, 3, "el tool_result se cierra sin JSON.parse");
  appendFileSync(f, toolResult("tb2", recent) + "\n");
  const tl2 = await sc.scan();
  assert.equal(tl2.sessionActivity["demo-api-1"].pendingTool, null);
});
