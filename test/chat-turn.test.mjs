import "./helpers/profile.mjs";
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

process.env.ASISTENTE_DATA = mkdtempSync(path.join(tmpdir(), "asis-turn-"));
const { getConversation } = await import("../lib/store.mjs");
const chat = await import("../lib/chat.mjs");

const settings = { provider: "claude", autoFallback: false };
const noop = () => {};

// Runner falso con la misma forma que el proceso vivo: run({ prompt, onEvent }) -> { promise, cancel }.
function fakeLive({ ok = true, during = null, text = null } = {}) {
  const prompts = [];
  const live = {
    prompts,
    run: ({ prompt }) => {
      prompts.push(prompt);
      const promise = (async () => {
        if (during) await during();
        return { live: true, code: 0, limited: false, stderr: "", timedOut: false, cancelled: false, result: { ok, text: text ?? (ok ? "Mi señor, listo." : "falló"), cost: 0.01 } };
      })();
      return { promise, cancel: noop };
    },
  };
  chat.setLiveRunner(async () => live);
  return live;
}

const agentMsgs = (c) => c.messages.filter((m) => m.role === "agent");

test("una respuesta que entra durante el turno no se pisa y se entrega en el turno siguiente", async () => {
  const conv = await chat.newConversation();
  fakeLive({ during: () => chat.appendAgentReply(conv.id, { from: "kioskoone-d8", project: "Kiosko", text: "respuesta durante el turno" }) });
  await chat.sendChat({ convId: conv.id, text: "hola", settings, send: noop });

  let saved = await getConversation(conv.id);
  assert.deepEqual(agentMsgs(saved).map((m) => [m.content, m.delivered]), [["respuesta durante el turno", false]], "sigue en la conversación, sin entregar");
  assert.equal(saved.messages.filter((m) => m.role === "assistant").length, 1);
  assert.equal(saved.claudeStarted, true, "el estado de la sesión del turno se guarda");

  const live = fakeLive();
  await chat.sendChat({ convId: conv.id, text: "¿qué dijo?", settings, send: noop });
  assert.match(live.prompts[0], /kioskoone-d8 \(Kiosko\): respuesta durante el turno/);
  saved = await getConversation(conv.id);
  assert.equal(agentMsgs(saved)[0].delivered, true, "recién ahora queda entregada");
});

test("un turno con error no marca entregadas las respuestas pendientes", async () => {
  const conv = await chat.newConversation();
  await chat.appendAgentReply(conv.id, { from: "peluqueria-0e", text: "build listo" });

  const bad = fakeLive({ ok: false });
  const msg = await chat.sendChat({ convId: conv.id, text: "hola", settings, send: noop });
  assert.equal(msg.status, "error");
  assert.match(bad.prompts[0], /peluqueria-0e: build listo/);
  let saved = await getConversation(conv.id);
  assert.equal(agentMsgs(saved)[0].delivered, false, "el modelo no la procesó: queda para el turno siguiente");

  const good = fakeLive();
  await chat.sendChat({ convId: conv.id, text: "de nuevo", settings, send: noop });
  assert.match(good.prompts[0], /peluqueria-0e: build listo/);
  saved = await getConversation(conv.id);
  assert.equal(agentMsgs(saved)[0].delivered, true);
});

// ---------- turno de sesión: una respuesta que llega sin mensaje de Ana ----------

test("runSessionTurn: resume la respuesta como mensaje propio y no la vuelve a inyectar en el siguiente mensaje de Ana", async () => {
  const conv = await chat.newConversation();
  await chat.appendAgentReply(conv.id, { from: "kiosko-minipos-d8", project: "Kiosko", text: "Build 1.4.2 listo, falta probar propinas" });
  await chat.appendAgentReply(conv.id, { from: "peluqueria-0e", text: "Arranqué el fix del turno" });
  const live = fakeLive({ text: "Mi señor, Kiosko terminó el build 1.4.2; conviene probar propinas.\n```asistente-suggest\n[\"Dale, probalo\"]\n```" });
  const out = await chat.runSessionTurn({ convId: conv.id, settings });
  assert.equal(out.status, "ok");
  assert.equal(live.prompts.length, 1, "UN solo turno para las dos");
  assert.match(live.prompts[0], /\[Conversación /);
  assert.match(live.prompts[0], /kiosko-minipos-d8 \(Kiosko\): Build 1\.4\.2 listo/);
  assert.match(live.prompts[0], /peluqueria-0e: Arranqué el fix del turno/);
  assert.match(live.prompts[0], /1 a 3 líneas/);
  assert.doesNotMatch(live.prompts[0], /[\u2013\u2014]/);

  let saved = await getConversation(conv.id);
  const last = saved.messages.at(-1);
  assert.equal(last.role, "assistant");
  assert.equal(last.wake, true);
  assert.equal(last.status, "ok");
  assert.equal(last.from, "kiosko-minipos-d8, peluqueria-0e");
  assert.equal(last.content, "Mi señor, Kiosko terminó el build 1.4.2; conviene probar propinas.");
  assert.deepEqual(last.suggestions, ["Dale, probalo"]);
  assert.equal(last.cost, 0.01);
  assert.ok(Math.abs(saved.claudeCostTotal - 0.01) < 1e-9, "el costo suma al total");
  assert.equal(saved.messages.filter((m) => m.role === "user").length, 0, "no inventa un mensaje de Ana");
  assert.deepEqual(agentMsgs(saved).map((m) => m.delivered), [true, true]);

  const next = fakeLive();
  await chat.sendChat({ convId: conv.id, text: "¿algo más?", settings, send: noop });
  assert.doesNotMatch(next.prompts[0], /Respuestas de sesiones/, "ya resumida: no se mezcla con la pregunta de Ana");
});

test("runSessionTurn: sin respuestas pendientes no gasta nada", async () => {
  const conv = await chat.newConversation();
  const live = fakeLive();
  const out = await chat.runSessionTurn({ convId: conv.id, settings });
  assert.equal(out.status, "empty");
  assert.equal(live.prompts.length, 0);
});

test("runSessionTurn: si el turno falla queda en el chat lo que dijo la sesión y sigue pendiente para el próximo mensaje", async () => {
  const conv = await chat.newConversation();
  await chat.appendAgentReply(conv.id, { from: "peluqueria-0e", text: "Build listo" });
  fakeLive({ ok: false });
  const out = await chat.runSessionTurn({ convId: conv.id, settings });
  assert.equal(out.status, "error");
  let saved = await getConversation(conv.id);
  const last = saved.messages.at(-1);
  assert.equal(last.role, "assistant");
  assert.equal(last.wake, true);
  assert.equal(last.status, "error");
  assert.match(last.content, /peluqueria-0e: Build listo/);
  assert.equal(agentMsgs(saved)[0].delivered, false);

  const next = fakeLive();
  await chat.sendChat({ convId: conv.id, text: "¿qué pasó?", settings, send: noop });
  assert.match(next.prompts[0], /peluqueria-0e: Build listo/, "entra en el próximo mensaje como hoy");
});

test("runSessionTurn: un turno sin texto también deja lo que dijo la sesión", async () => {
  const conv = await chat.newConversation();
  await chat.appendAgentReply(conv.id, { from: "kioskoone-d8", text: "Listo" });
  fakeLive({ text: "" });
  const out = await chat.runSessionTurn({ convId: conv.id, settings });
  assert.equal(out.status, "error");
  const saved = await getConversation(conv.id);
  assert.match(saved.messages.at(-1).content, /kioskoone-d8: Listo/);
  assert.equal(agentMsgs(saved)[0].delivered, false);
});

test("runSessionTurn: si claude ni arranca (one-shot sin binario) no revienta y deja el mensaje", async () => {
  const conv = await chat.newConversation();
  await chat.appendAgentReply(conv.id, { from: "kioskoone-d8", text: "Respuesta" });
  chat.setLiveRunner(async () => null); // sin vivo: va por --resume, que en test no tiene claude
  const out = await chat.runSessionTurn({ convId: conv.id, settings });
  assert.equal(out.status, "error");
  assert.equal(chat.chatBusy(), false, "no queda trabado como ocupado");
  const saved = await getConversation(conv.id);
  assert.match(saved.messages.at(-1).content, /kioskoone-d8: Respuesta/);
});

// ---------- RESUMEN: una línea para leer de un vistazo en el widget ----------

test("el rol pide la línea RESUMEN en los tres caminos (vivo, one-shot y turno de sesión) y una sola vez", async () => {
  const { buildChatArgs } = await import("../lib/claude.mjs");
  const { buildLiveArgs } = await import("../lib/livechat.mjs");
  assert.match(chat.SUMMARY_HELP, /RESUMEN: /);
  assert.match(chat.SUMMARY_HELP, /15 palabras/);
  assert.doesNotMatch(chat.SUMMARY_HELP, /[\u2013\u2014]/);
  const once = (s) => s.split(chat.SUMMARY_HELP).length - 1;
  const oneShot = buildChatArgs({ convId: "c", sessionId: "s", resume: true, systemPrompt: chat.ROLE });
  const live = buildLiveArgs({ convId: "c", sessionId: "s", resume: true, systemPrompt: chat.roleLive("asistente-c") });
  assert.equal(once(oneShot[oneShot.indexOf("--append-system-prompt") + 1]), 1, "one-shot y turno de sesión por --resume");
  assert.equal(once(live[live.indexOf("--append-system-prompt") + 1]), 1, "proceso vivo (también atiende el turno de sesión)");
  assert.equal(once(chat.OPENAI_ROLE), 1, "proveedor alternativo");
  assert.match(chat.ROLE, /después de la línea RESUMEN/, "Mi señor va después del resumen, no compite por la primera línea");
});

function fakeLiveStream(chunks) {
  const live = fakeLive({ text: chunks.join("") });
  const run = live.run;
  live.run = (o) => {
    const r = run(o);
    for (const c of chunks) o.onEvent({ kind: "delta", text: c });
    return r;
  };
  return live;
}

test("sendChat: guarda el body sin RESUMEN y el resumen aparte; el stream manda summary y nunca la línea cruda", async () => {
  const conv = await chat.newConversation();
  fakeLiveStream(["RESUMEN: Listo, ", "te agendé el gym.\n", "\nMi señor, agendé Gimnasio a las 19.\n```asistente-suggest\n[\"Gracias\"]\n```"]);
  const evs = [];
  const msg = await chat.sendChat({ convId: conv.id, text: "agendá gym", settings, send: (e) => evs.push(e) });
  assert.equal(msg.content, "Mi señor, agendé Gimnasio a las 19.");
  assert.equal(msg.summary, "Listo, te agendé el gym.");
  assert.deepEqual(msg.suggestions, ["Gracias"]);
  const saved = (await getConversation(conv.id)).messages.at(-1);
  assert.equal(saved.content, "Mi señor, agendé Gimnasio a las 19.", "la web renderiza el body");
  assert.equal(saved.summary, "Listo, te agendé el gym.");
  assert.deepEqual(evs.filter((e) => e.type === "summary"), [{ type: "summary", text: "Listo, te agendé el gym." }]);
  const streamed = evs.filter((e) => e.type === "delta").map((e) => e.text).join("");
  assert.doesNotMatch(streamed, /RESUMEN/);
  assert.match(streamed, /^Mi señor, agendé/);
  const done = evs.find((e) => e.type === "done");
  assert.equal(done.summary, "Listo, te agendé el gym.", "el widget recibe el resumen al terminar");
});

test("sendChat: sin RESUMEN no guarda summary y el done lleva el derivado (primera oración)", async () => {
  const conv = await chat.newConversation();
  fakeLive({ text: "Mi señor, listo. Otra cosa." });
  const evs = [];
  const msg = await chat.sendChat({ convId: conv.id, text: "hola", settings, send: (e) => evs.push(e) });
  assert.equal(msg.content, "Mi señor, listo. Otra cosa.");
  assert.equal("summary" in msg && msg.summary !== undefined, false);
  assert.equal(evs.find((e) => e.type === "done").summary, "Listo.");
});

test("runSessionTurn: el resumen de una sesión guarda el body y el RESUMEN aparte", async () => {
  const conv = await chat.newConversation();
  await chat.appendAgentReply(conv.id, { from: "peluqueria-0e", text: "Build listo" });
  fakeLive({ text: "RESUMEN: Peluqueria terminó, no tenés que hacer nada.\nMi señor, peluqueria-0e terminó el build." });
  const out = await chat.runSessionTurn({ convId: conv.id, settings });
  assert.equal(out.status, "ok");
  assert.equal(out.msg.content, "Mi señor, peluqueria-0e terminó el build.");
  assert.equal(out.msg.summary, "Peluqueria terminó, no tenés que hacer nada.");
  const saved = (await getConversation(conv.id)).messages.at(-1);
  assert.equal(saved.summary, "Peluqueria terminó, no tenés que hacer nada.");
  assert.doesNotMatch(saved.content, /RESUMEN/);
});

test("openaiHistory: el asistente con resumen viaja con su línea RESUMEN, así el alternativo sigue el formato", () => {
  const h = chat.openaiHistory([
    { role: "user", content: "hola" },
    { role: "assistant", content: "Mi señor, hecho.", summary: "Listo." },
    { role: "assistant", content: "Mi señor, viejo." },
    { role: "agent", from: "peluqueria-0e", content: "build" },
  ]);
  assert.deepEqual(h, [
    { role: "user", content: "hola" },
    { role: "assistant", content: "RESUMEN: Listo.\nMi señor, hecho." },
    { role: "assistant", content: "Mi señor, viejo." },
    { role: "user", content: "[Respuesta de peluqueria-0e] build" },
  ]);
});

// ---------- Arranque del día: el asistente es dueño de la rutina diaria ----------

const DAY_LINE = "[Arranque del día pendiente: antes de responder, corré la sección Arranque del día de la skill acme-daily-log.]";
const NOW = new Date("2026-11-23T13:00:00Z"); // 10:00 en Argentina

test("buildTurnPrompt: con dayStart la línea del arranque va justo después de la hora; sin él o en el alternativo, no", () => {
  const on = chat.buildTurnPrompt({ now: NOW, convId: "c1", text: "hola", dayStart: true }).split("\n");
  assert.match(on[0], /^\[Ahora: .*\[Conversación c1\]$/);
  assert.equal(on[1], DAY_LINE);
  assert.equal(on[2], "hola");
  assert.doesNotMatch(chat.buildTurnPrompt({ now: NOW, convId: "c1", text: "hola" }), /Arranque del día/);
  assert.doesNotMatch(chat.buildTurnPrompt({ now: NOW, convId: "c1", text: "hola", dayStart: false }), /Arranque del día/);
  assert.doesNotMatch(chat.buildTurnPrompt({ now: NOW, convId: "c1", text: "hola", dayStart: true, provider: "openai" }), /Arranque del día/, "el alternativo no tiene herramientas");
  assert.doesNotMatch(DAY_LINE, /[\u2013\u2014]/);
});

test("buildSessionTurnPrompt: nunca lleva la línea del arranque", () => {
  assert.doesNotMatch(chat.buildSessionTurnPrompt({ now: NOW, convId: "c1", pending: [{ from: "x", content: "y" }] }), /Arranque del día/);
});

test("dayStartPending: solo falso si hoy (fecha local Argentina) el grupo asistente ya está hecho", async () => {
  const { writeFileSync } = await import("node:fs");
  const dir = mkdtempSync(path.join(tmpdir(), "asis-day-"));
  const f = path.join(dir, "state.json");
  const put = (o) => writeFileSync(f, typeof o === "string" ? o : JSON.stringify(o));
  // 23/11 01:30 UTC es todavía 22/11 en Argentina: la fecha es la local, no la de toISOString.
  const lateNight = new Date("2026-11-23T01:30:00Z");
  put({ date: "2026-11-22", groups: { asistente: "2026-11-22T12:00:00Z" } });
  assert.equal(chat.dayStartPending(lateNight, f), false, "hoy local con asistente hecho");
  assert.equal(chat.dayStartPending(NOW, f), true, "otra fecha");
  put({ date: "2026-11-23", groups: { estudio: "2026-11-23T12:00:00Z" } });
  assert.equal(chat.dayStartPending(NOW, f), true, "hoy pero sin asistente");
  put("{ roto");
  assert.equal(chat.dayStartPending(NOW, f), true, "corrupto");
  assert.equal(chat.dayStartPending(NOW, path.join(dir, "no-existe.json")), true, "inexistente");
});

test("sendChat: el primer turno del día lleva la línea del arranque; ya hecho, no", async () => {
  const { writeFileSync, mkdirSync } = await import("node:fs");
  const home = mkdtempSync(path.join(tmpdir(), "asis-home-"));
  const prev = { USERPROFILE: process.env.USERPROFILE, HOME: process.env.HOME };
  process.env.USERPROFILE = home; process.env.HOME = home;
  try {
    const conv = await chat.newConversation();
    let live = fakeLive();
    await chat.sendChat({ convId: conv.id, text: "buen día", settings, send: noop });
    assert.ok(live.prompts[0].split("\n").includes(DAY_LINE), "sin estado: pendiente");
    mkdirSync(path.join(home, ".claude", "acme-day"), { recursive: true });
    const { localDateKey } = await import("../lib/time.mjs");
    writeFileSync(path.join(home, ".claude", "acme-day", "state.json"), JSON.stringify({ date: localDateKey(new Date()), groups: { asistente: new Date().toISOString() } }));
    live = fakeLive();
    await chat.sendChat({ convId: conv.id, text: "otra", settings, send: noop });
    assert.doesNotMatch(live.prompts[0], /Arranque del día pendiente/);
  } finally {
    for (const [k, v] of Object.entries(prev)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
  }
});

test("el rol trae la rutina diaria y conserva la línea NUNCA tal cual", () => {
  assert.equal(typeof chat.ROUTINE_HELP, "string");
  assert.ok(chat.ROLE.includes(chat.ROUTINE_HELP));
  assert.ok(chat.roleLive("asistente-c").includes(chat.ROUTINE_HELP));
  assert.match(chat.ROUTINE_HELP, /acme-daily-log/);
  assert.match(chat.ROUTINE_HELP, /\[Arranque del día pendiente\]/);
  assert.match(chat.ROUTINE_HELP, /acme-day-start\.mjs done asistente/);
  assert.match(chat.ROUTINE_HELP, /nunca lo envíes/);
  assert.match(chat.ROUTINE_HELP, /no existen Artifact ni ArtifactComments/);
  assert.ok(chat.ROUTINE_HELP.includes("acme-day/publish/"));
  assert.ok(chat.ROUTINE_HELP.includes("session.open con path C:/ws/acme/asistente"));
  assert.match(chat.ROUTINE_HELP, /Publicar desde la consola/);
  assert.doesNotMatch(chat.ROUTINE_HELP, /[\u2013\u2014]/);
  assert.ok(chat.ROLE.includes("NUNCA enviás mensajes a Teams ni mails, NUNCA commiteás, pusheás ni buildeás. Si algo requiere eso, redactá el texto o el paso y dejá que Ana lo haga."));
});
