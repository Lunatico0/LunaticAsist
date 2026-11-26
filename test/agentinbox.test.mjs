import "./helpers/profile.mjs";
import { test } from "node:test";
import assert from "node:assert/strict";
import { REPLY_ENDPOINT, replyInstruction, validateReply, isDuplicateReply, importRepliesFromTimeline, replyKey, REPLY_KINDS, LOCAL_OPTION_TYPES, UI_OPTION_TYPES, OPTIONS_MAX, TITLE_MAX, DETAIL_MAX, FILES_MAX } from "../lib/agentinbox.mjs";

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

test("la instrucci\u00f3n documenta los campos de la cola (kind, title, detail, options) con un ejemplo v\u00e1lido", () => {
  const t = replyInstruction("4afa1abb-8ff1-4d76-ad21-7d0d76187995");
  for (const f of ["kind", "title", "detail", "options", "label", "action"]) assert.match(t, new RegExp(`"${f}"`), f);
  for (const k of REPLY_KINDS) assert.ok(t.includes(k), `kind ${k}`);
  assert.doesNotMatch(t, /"cold"/, "cold no lo mandan las sesiones");
  for (const a of [...LOCAL_OPTION_TYPES, ...UI_OPTION_TYPES]) assert.ok(t.includes(a), `acci\u00f3n ${a}`);
  assert.ok(t.includes(`hasta ${OPTIONS_MAX}`), "el tope de opciones");
  assert.ok(t.includes(String(TITLE_MAX)) && t.includes(String(DETAIL_MAX)), "los topes de title y detail");
  assert.match(t, /https/);
  assert.match(t, /msteams:/);
  // El ejemplo de la instrucci\u00f3n pasa la validaci\u00f3n real del agent-reply.
  const line = t.split("\n").find((l) => l.startsWith("Ejemplo con opciones: "));
  assert.ok(line, "hay un ejemplo con opciones");
  const ex = JSON.parse(line.slice("Ejemplo con opciones: ".length));
  const v = validateReply(ex);
  assert.equal(v.ok, true, v.errors.join(" "));
  assert.ok(v.reply.kind && v.reply.title && v.reply.options.length >= 2);
  assert.equal(ex.inReplyTo, "4afa1abb-8ff1-4d76-ad21-7d0d76187995");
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

test("validateReply: un body viejo sigue igual, sin campos nuevos en reply", () => {
  const r = validateReply({ from: "acme-api", text: "Listo", extra: 1 });
  assert.deepEqual(r, { ok: true, errors: [], reply: { from: "acme-api", project: null, inReplyTo: null, text: "Listo" } });
});

test("validateReply: kind, title, detail y options opcionales para la cola", () => {
  const body = {
    from: "acme-api", project: "Acme", text: "¿Migro la tabla hoy o mañana?", kind: "decision",
    title: " ¿Migro hoy? ", detail: "La migración tarda 10 minutos.",
    options: [
      { label: "Hoy", action: { type: "note.add", text: "Migrar Acme hoy", project: "Acme" } },
      { label: "Mañana", action: { type: "plan.add", date: "2026-11-26", text: "Migrar la tabla de Acme" } },
      { label: "Copiar", action: { type: "copy", text: "dale, migrá" } },
      { label: "Abrir", action: { type: "open", url: "https://example.com/pr/1" } },
    ],
  };
  const r = validateReply(body);
  assert.equal(r.ok, true, r.errors.join(" "));
  assert.equal(r.reply.kind, "decision");
  assert.equal(r.reply.title, "¿Migro hoy?");
  assert.equal(r.reply.detail, "La migración tarda 10 minutos.");
  assert.equal(r.reply.options.length, 4);
  assert.deepEqual(r.reply.options[2], { label: "Copiar", action: { type: "copy", text: "dale, migrá" } });
  // Solo kind: los demás no aparecen.
  assert.deepEqual(Object.keys(validateReply({ from: "a", text: "x", kind: "question" }).reply).sort(), ["from", "inReplyTo", "kind", "project", "text"]);
  // teams-reply con link de Teams.
  assert.equal(validateReply({ from: "a", text: "x", kind: "teams", options: [{ label: "Responder", action: { type: "teams-reply", text: "Hola Ana", url: "msteams:/l/message/1" } }] }).ok, true);
});

test("validateReply: una opción con acción local no conserva campos extra que mande el agente", () => {
  const r = validateReply({
    from: "a", text: "x",
    options: [{ label: "Ok", action: { type: "note.add", text: "Nota", project: "Acme", extra: "no debería quedar", foo: { bar: 1 } } }],
  });
  assert.equal(r.ok, true, r.errors.join(" "));
  assert.deepEqual(r.reply.options[0].action, { type: "note.add", text: "Nota", project: "Acme" });
});

test("validateReply: rechaza kind, options y acciones inválidas, con errores en español", () => {
  const base = { from: "a", text: "x" };
  const err = (extra) => { const r = validateReply({ ...base, ...extra }); assert.equal(r.ok, false, JSON.stringify(extra)); return r.errors.join(" "); };
  assert.match(err({ kind: "urgente" }), /kind/);
  assert.match(err({ kind: "cold" }), /kind/, "cold lo crea solo el server");
  assert.match(err({ title: "t".repeat(201) }), /title/);
  assert.match(err({ title: 5 }), /title/);
  assert.match(err({ detail: "d".repeat(4001) }), /detail/);
  assert.match(err({ options: "Hoy" }), /options/);
  const opt = { label: "Ok", action: { type: "copy", text: "ok" } };
  assert.match(err({ options: [opt, opt, opt, opt, opt] }), /4/);
  assert.match(err({ options: [{ action: { type: "copy", text: "ok" } }] }), /label/);
  assert.match(err({ options: [{ label: "Ok" }] }), /action/);
  assert.match(err({ options: [{ label: "Ok", action: { type: "session.open", prompt: "x", project: "Acme" } }] }), /no se permite/);
  assert.match(err({ options: [{ label: "Ok", action: { type: "plan.toggle", date: "2026-11-25", id: "p-1", done: true } }] }), /no se permite/);
  assert.match(err({ options: [{ label: "Ok", action: { type: "plan.add", text: "sin fecha" } }] }), /plan\.add necesita date/);
  assert.match(err({ options: [{ label: "Ok", action: { type: "copy" } }] }), /copy necesita text/);
  assert.match(err({ options: [{ label: "Ok", action: { type: "open", url: "http://example.com" } }] }), /https/);
  assert.match(err({ options: [{ label: "Ok", action: { type: "open", url: "javascript:alert(1)" } }] }), /https/);
  assert.match(err({ options: [{ label: "Ok", action: { type: "teams-reply", text: "hola" } }] }), /teams-reply/);
  assert.match(err({ options: [{ label: "Ok", action: { type: "teams-reply", url: "https://teams.example.com/x" } }] }), /teams-reply/);
});

test("validateReply: files opcional, rutas absolutas de Windows, sin UNC ni control, sin repetir", () => {
  const base = { from: "demo-web", text: "Listo el diseño" };
  assert.equal("files" in validateReply(base).reply, false, "sin files, reply no cambia");
  const r = validateReply({ ...base, files: [" C:\\ws\\acme\\web\\landing.html ", "C:\\ws\\acme\\web\\landing.html", "D:/ws/logo.svg"] });
  assert.equal(r.ok, true, r.errors.join(" "));
  assert.deepEqual(r.reply.files, ["C:\\ws\\acme\\web\\landing.html", "D:/ws/logo.svg"]);
  assert.equal(validateReply({ ...base, files: null }).ok, true);
  const err = (files) => { const v = validateReply({ ...base, files }); assert.equal(v.ok, false, JSON.stringify(files)); return v.errors.join(" "); };
  assert.match(err("C:\\a.html"), /files/);
  assert.match(err([""]), /files\[0\]/);
  assert.match(err([42]), /files\[0\]/);
  assert.match(err(["web/landing.html"]), /absoluta/);
  assert.match(err(["\\\\servidor\\compartido\\a.html"]), /files\[0\]/);
  assert.match(err(["//servidor/compartido/a.html"]), /files\[0\]/);
  assert.match(err(["C:\\a\u0000.html"]), /files\[0\]/);
  assert.match(err(["C:\\" + "a".repeat(600)]), /files\[0\]/);
  assert.match(err(Array.from({ length: FILES_MAX + 1 }, (_, i) => `C:\\ws\\f${i}.png`)), new RegExp(`a lo sumo ${FILES_MAX}`));
});

test("la instrucción documenta files para Vista", () => {
  const t = replyInstruction("c1");
  assert.match(t, /"files"/);
  assert.match(t, /Vista/);
  assert.doesNotMatch(t, /[\u2013\u2014]/);
});

test("validateReply: artifact opcional (6.2) con path absoluto, url https, status y detail", () => {
  const base = { from: "demo-web", text: "Publicado" };
  assert.equal("artifact" in validateReply(base).reply, false, "sin artifact, reply no cambia");
  const ok = validateReply({ ...base, artifact: { path: " C:\\ws\\web\\landing.html ", url: "https://claude.ai/artifact/abc", status: "published", detail: "" } });
  assert.equal(ok.ok, true, ok.errors.join(" "));
  assert.deepEqual(ok.reply.artifact, { path: "C:\\ws\\web\\landing.html", url: "https://claude.ai/artifact/abc", status: "published", detail: null });
  const conflict = validateReply({ ...base, artifact: { path: "C:\\ws\\web\\landing.html", status: "conflict", detail: "Alguien lo cambió en claude.ai" } });
  assert.equal(conflict.ok, true, conflict.errors.join(" "));
  assert.equal(conflict.reply.artifact.url, null);
  assert.equal(conflict.reply.artifact.detail, "Alguien lo cambió en claude.ai");
  const err = (artifact) => { const v = validateReply({ ...base, artifact }); assert.equal(v.ok, false, JSON.stringify(artifact)); return v.errors.join(" "); };
  assert.match(err("x"), /artifact/);
  assert.match(err({ path: "web/landing.html", url: "https://claude.ai/artifact/abc", status: "published" }), /artifact\.path/);
  assert.match(err({ path: "C:\\a.html", url: "http://claude.ai/artifact/abc", status: "published" }), /artifact\.url/);
  assert.match(err({ path: "C:\\a.html", status: "published" }), /artifact\.url/);
  assert.match(err({ path: "C:\\a.html", url: "https://claude.ai/artifact/abc", status: "listo" }), /artifact\.status/);
  assert.match(err({ path: "C:\\a.html", status: "error", detail: "x".repeat(DETAIL_MAX + 1) }), /artifact\.detail/);
});

test("la instrucción pide sumar a files el archivo enlazado a un artifact cuando lo cambia", () => {
  const t = replyInstruction("c1");
  assert.match(t, /artifact/);
  assert.match(t, /enlazado/);
  assert.doesNotMatch(t, /[\u2013\u2014]/);
});
