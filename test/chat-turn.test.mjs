import "./helpers/profile.mjs";
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

process.env.ASISTENTE_DATA = mkdtempSync(path.join(tmpdir(), "asis-turn-"));
const { getConversation, updateConversation } = await import("../lib/store.mjs");
const chat = await import("../lib/chat.mjs");

const settings = { provider: "claude", autoFallback: false };
const noop = () => {};
// Todos los dias son habiles: el arranque del dia depende de que el asistente este encendido.
const workSettings = { ...settings, workdays: [0, 1, 2, 3, 4, 5, 6, 7] };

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

test("ROLE y roleLive: la regla de respuesta corta manda sobre el resto del prompt", () => {
  const RULE = "Regla estricta, manda sobre cualquier otra: respondé siempre resumido, lo más corto posible y explicado simple, como para un niño. Corto siempre gana.";
  assert.ok(chat.ROLE.includes(RULE), "ROLE lleva la regla");
  assert.equal(chat.ROLE.indexOf(RULE), 0, "va primero: manda sobre el resto");
  const live = chat.roleLive("sesion-x");
  assert.ok(live.includes(RULE), "roleLive lleva la regla");
  assert.equal(live.indexOf(RULE), 0, "en roleLive también va primero");
});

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
    await chat.sendChat({ convId: conv.id, text: "buen día", settings: workSettings, send: noop });
    assert.ok(live.prompts[0].split("\n").includes(DAY_LINE), "sin estado: pendiente");
    mkdirSync(path.join(home, ".claude", "acme-day"), { recursive: true });
    const { localDateKey } = await import("../lib/time.mjs");
    writeFileSync(path.join(home, ".claude", "acme-day", "state.json"), JSON.stringify({ date: localDateKey(new Date()), groups: { asistente: new Date().toISOString() } }));
    live = fakeLive();
    await chat.sendChat({ convId: conv.id, text: "otra", settings: workSettings, send: noop });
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

// ---------- 1.1 digest, 1.2 reanudación liviana y 1.5 wakeModel ----------

// claude -p falso: guarda args y prompt de cada llamada, sin correr nada.
function fakeClaude({ ok = true, text = "RESUMEN: Listo.\nMi señor, listo.", cost = 0.05 } = {}) {
  const calls = [];
  chat.setLiveRunner(async () => null);
  chat.setClaudeRunner(({ args, prompt }) => {
    calls.push({ args, prompt });
    return { cancel: noop, promise: Promise.resolve({ code: 0, limited: false, stderr: "", timedOut: false, cancelled: false, result: { ok, text: ok ? text : "falló", cost, usage: { input: 10, output: 5, cacheCreate: 100, cacheRead: 0 } } }) };
  });
  return calls;
}
const argAfter = (args, flag) => { const i = args.indexOf(flag); return i >= 0 ? args[i + 1] : null; };
const hoursAgo = (h) => new Date(Date.now() - h * 3600000).toISOString();

/** Conversación que ya habló con Claude, con el último turno hace `hours` horas. */
async function startedConv(hours) {
  const conv = await chat.newConversation();
  await updateConversation(conv.id, (c) => {
    c.claudeStarted = true;
    c.claudeCostTotal = 3;
    c.messages.push(
      { id: "u1", role: "user", content: "¿Qué tengo hoy?", ts: hoursAgo(hours + 0.1) },
      { id: "a1", role: "assistant", status: "ok", summary: "Tenés la daily a las 10.", content: "Mi señor, la daily a las 10.", ts: hoursAgo(hours) },
    );
  });
  return getConversation(conv.id);
}

test("sendChat: cada respuesta actualiza el digest con su RESUMEN y lo hecho; deshacer suma la línea", async () => {
  const conv = await chat.newConversation();
  fakeLive({ text: "RESUMEN: Guardé la idea del filtro.\nMi señor, guardada.\n```asistente-action\n{\"type\":\"note.add\",\"text\":\"Filtro por fecha\"}\n```" });
  const msg = await chat.sendChat({ convId: conv.id, text: "anotá lo del filtro", settings, send: noop });
  let saved = await getConversation(conv.id);
  assert.equal(saved.digest.lines.length, 1);
  assert.match(saved.digest.lines[0].text, /^Guardé la idea del filtro\. Hecho: .+\.$/);
  assert.deepEqual(saved.digest.pending, []);
  await chat.undoChatAction({ convId: conv.id, actionId: msg.actions[0].id, startSync: noop });
  saved = await getConversation(conv.id);
  assert.match(saved.digest.lines[1].text, /^Deshecho: /);
});

test("sendChat: una conversación sin digest (de antes) lo arma con sus mensajes al primer turno", async () => {
  const conv = await startedConv(0.1);
  fakeLive({ text: "RESUMEN: Nada nuevo.\nMi señor, nada." });
  await chat.sendChat({ convId: conv.id, text: "¿algo?", settings, send: noop });
  const saved = await getConversation(conv.id);
  assert.deepEqual(saved.digest.lines.map((l) => l.text), ["Tenés la daily a las 10.", "Nada nuevo."]);
});

test("sendChat en frío: sesión nueva (sin --resume) con el digest y los últimos mensajes, no recarga todo", async () => {
  const conv = await startedConv(2);
  const oldSession = conv.claudeSessionId;
  const calls = fakeClaude({ cost: 0.07 });
  const msg = await chat.sendChat({ convId: conv.id, text: "¿y mañana?", settings: { ...settings, claudeModel: "opus", wakeModel: "sonnet" }, send: noop });
  assert.equal(calls.length, 1);
  const { args, prompt } = calls[0];
  assert.equal(argAfter(args, "--resume"), null, "no usa --resume");
  const fresh = argAfter(args, "--session-id");
  assert.ok(fresh && fresh !== oldSession, "sesión nueva");
  assert.equal(argAfter(args, "--model"), "opus", "el chat con vos sigue con tu modelo");
  assert.match(prompt, /^\[Retomo esta conversación en una sesión nueva/);
  assert.match(prompt, /Tenés la daily a las 10\./, "lleva el digest");
  assert.match(prompt, /Últimos mensajes:\n- Ana, .+: ¿Qué tengo hoy\?/);
  assert.match(prompt, /¿y mañana\?$/, "el mensaje va al final");
  assert.equal((prompt.match(/¿y mañana\?/g) || []).length, 1, "el mensaje del turno no se repite entre los últimos");
  assert.equal(msg.resumeMode, "liviana");
  const saved = await getConversation(conv.id);
  assert.equal(saved.claudeSessionId, fresh);
  assert.equal(saved.claudeStarted, true);
  assert.equal(saved.lightResume, undefined, "ya arrancó: el próximo es --resume de la nueva");
  assert.equal(saved.claudeCostTotal, 0.07, "el total es el de la sesión nueva");
  assert.equal(saved.messages.at(-1).cost, 0.07);

  const again = fakeClaude();
  await chat.sendChat({ convId: conv.id, text: "gracias", settings, send: noop });
  assert.equal(argAfter(again[0].args, "--resume"), fresh, "caliente: --resume de la sesión nueva, sin preámbulo");
  assert.doesNotMatch(again[0].prompt, /Retomo esta conversación/);
});

test("sendChat en frío: si el turno falla, la rotación queda y el próximo vuelve a llevar el resumen", async () => {
  const conv = await startedConv(2);
  fakeClaude({ ok: false });
  await chat.sendChat({ convId: conv.id, text: "uno", settings, send: noop });
  let saved = await getConversation(conv.id);
  assert.equal(saved.lightResume.from, conv.claudeSessionId);
  assert.equal(saved.claudeStarted, false);
  const calls = fakeClaude();
  await chat.sendChat({ convId: conv.id, text: "dos", settings, send: noop });
  assert.equal(argAfter(calls[0].args, "--session-id"), saved.claudeSessionId, "misma sesión nueva, no otra rotación");
  assert.match(calls[0].prompt, /Retomo esta conversación/);
  saved = await getConversation(conv.id);
  assert.equal(saved.lightResume, undefined);
});

test("sendChat con full (Retomar completo): --resume de la sesión de siempre, aunque esté fría", async () => {
  const conv = await startedConv(2);
  const calls = fakeClaude();
  const msg = await chat.sendChat({ convId: conv.id, text: "seguí con el log", settings, send: noop, full: true });
  assert.equal(argAfter(calls[0].args, "--resume"), conv.claudeSessionId);
  assert.doesNotMatch(calls[0].prompt, /Retomo esta conversación/);
  assert.equal(msg.resumeMode, "completa");
});

test("prepareResume: rota la fría antes de arrancar el vivo; con full vuelve a la original; la caliente no cambia", async () => {
  const warm = await startedConv(0.1);
  assert.equal((await chat.prepareResume(warm.id)).claudeSessionId, warm.claudeSessionId);
  const cold = await startedConv(2);
  const r = await chat.prepareResume(cold.id);
  assert.notEqual(r.claudeSessionId, cold.claudeSessionId);
  assert.equal(r.claudeStarted, false);
  assert.equal(r.lightResume.from, cold.claudeSessionId);
  const back = await chat.prepareResume(cold.id, { full: true });
  assert.equal(back.claudeSessionId, cold.claudeSessionId);
  assert.equal(back.claudeStarted, true);
  assert.equal(back.claudeCostTotal, 3);
  assert.equal(back.lightResume, undefined);
});

test("runSessionTurn: arranque liviano con wakeModel; caliente sigue con el modelo del chat", async () => {
  const s = { ...settings, claudeModel: "opus", wakeModel: "sonnet" };
  const cold = await startedConv(2);
  await chat.appendAgentReply(cold.id, { from: "api", text: "deploy listo" });
  let calls = fakeClaude({ text: "RESUMEN: La API quedó deployada.\nMi señor, deploy listo." });
  const r = await chat.runSessionTurn({ convId: cold.id, settings: s });
  assert.equal(r.status, "ok");
  assert.equal(argAfter(calls[0].args, "--model"), "sonnet");
  assert.ok(argAfter(calls[0].args, "--session-id"));
  assert.match(calls[0].prompt, /Retomo esta conversación/);
  assert.equal(r.msg.resumeMode, "liviana");
  let saved = await getConversation(cold.id);
  assert.match(saved.digest.lines.at(-1).text, /^Sesión api: La API quedó deployada\.$/);

  const warm = await startedConv(0.1);
  await chat.appendAgentReply(warm.id, { from: "api", text: "otra cosa" });
  calls = fakeClaude();
  await chat.runSessionTurn({ convId: warm.id, settings: s });
  assert.equal(argAfter(calls[0].args, "--model"), "opus", "cambiar de modelo sobre un --resume caliente pierde la cache");
  assert.equal(argAfter(calls[0].args, "--resume"), warm.claudeSessionId);
  chat.setClaudeRunner(null);
});

test("runSessionTurn en modo ahorro: el turno de fondo que arranca sesión va con Haiku; el chat con vos no cambia", async () => {
  const { savingState, backgroundSettings } = await import("../lib/usage.mjs");
  const s = { ...settings, claudeModel: "opus", wakeModel: "sonnet" };
  const sv = savingState({ usage: null, now: new Date(), setting: "always" });
  const cold = await startedConv(2);
  await chat.appendAgentReply(cold.id, { from: "api", text: "deploy listo" });
  let calls = fakeClaude();
  await chat.runSessionTurn({ convId: cold.id, settings: backgroundSettings(s, sv) });
  assert.equal(argAfter(calls[0].args, "--model"), "haiku");
  const conv = await startedConv(2);
  calls = fakeClaude();
  await chat.sendChat({ convId: conv.id, text: "¿y mañana?", settings: s, send: noop });
  assert.equal(argAfter(calls[0].args, "--model"), "opus", "el chat sigue con tu modelo");
  chat.setClaudeRunner(null);
});

// ---------- vivo en sesión liviana: el contexto va en el arranque, así un despertar no responde a ciegas ----------

test("liveSystemPrompt: la sesión liviana arranca el vivo con el digest y los últimos mensajes; si no, solo el rol", async () => {
  const conv = await startedConv(2);
  assert.equal(chat.liveSystemPrompt(conv, "ROL VIVO"), "ROL VIVO", "sin rotar: solo el rol");
  const rotated = await chat.prepareResume(conv.id);
  assert.ok(rotated.lightResume, "fría: rotó a la sesión liviana");
  const sp = chat.liveSystemPrompt(rotated, "ROL VIVO");
  assert.match(sp, /^ROL VIVO\n\n\[Retomo esta conversación en una sesión nueva/);
  assert.match(sp, /Tenés la daily a las 10\./, "lleva el digest");
  assert.match(sp, /Últimos mensajes:\n- Ana, .+: ¿Qué tengo hoy\?/, "y los últimos mensajes");
  // Un despertar ya llegó a la sesión nueva (claudeStarted) pero el usuario todavía no: si el vivo se reinicia, lo sigue llevando.
  assert.match(chat.liveSystemPrompt({ ...rotated, claudeStarted: true }, "ROL VIVO"), /Retomo esta conversación/);
});

test("sendChat por un vivo que arrancó con el contexto: el turno no repite el preámbulo; por un vivo sin él, sí", async () => {
  const conv = await startedConv(2);
  const rotated = await chat.prepareResume(conv.id);
  const primed = fakeLive({ text: "RESUMEN: Ok.\nMi señor, ok." });
  primed.primed = true;
  primed.sessionId = rotated.claudeSessionId;
  const msg = await chat.sendChat({ convId: conv.id, text: "¿y mañana?", settings, send: noop });
  assert.equal(primed.prompts.length, 1);
  assert.doesNotMatch(primed.prompts[0], /Retomo esta conversación/, "el contexto ya está en el system prompt del vivo");
  assert.match(primed.prompts[0], /¿y mañana\?/);
  assert.equal(msg.resumeMode, "liviana");

  const conv2 = await startedConv(2);
  const rotated2 = await chat.prepareResume(conv2.id);
  const plain = fakeLive({ text: "RESUMEN: Ok.\nMi señor, ok." });
  plain.sessionId = rotated2.claudeSessionId;
  await chat.sendChat({ convId: conv2.id, text: "¿y mañana?", settings, send: noop });
  assert.match(plain.prompts[0], /^\[Retomo esta conversación en una sesión nueva/, "vivo sin contexto: va en el turno");
});

test("sendChat con full y respuestas de sesión sin resumir: las lee este turno en la sesión de siempre y quedan entregadas", async () => {
  const conv = await startedConv(2);
  const oldSession = conv.claudeSessionId;
  await chat.appendAgentReply(conv.id, { from: "acme-api", text: "Deploy andando." });
  const calls = fakeClaude();
  const msg = await chat.sendChat({ convId: conv.id, text: "seguí", settings, send: noop, full: true });
  assert.equal(argAfter(calls[0].args, "--resume"), oldSession, "no rotó: va la sesión completa");
  assert.match(calls[0].prompt, /Deploy andando\./, "la respuesta de la sesión va en este turno");
  assert.equal(msg.resumeMode, "completa");
  const saved = await getConversation(conv.id);
  assert.ok(saved.messages.filter((m) => m.role === "agent").every((m) => m.delivered), "entregadas");
});

// ---------- 5.1 memoria por proyecto en la reanudación liviana ----------

test("lightResumePrompt: lleva la memoria del proyecto de la conversación y no la de otros", async () => {
  const { writeMemory } = await import("../lib/memory.mjs");
  await writeMemory("proyecto-luna", "- Los PR van contra develop\n");
  await writeMemory("proyecto-sol", "- Nunca tocar el módulo viejo\n");
  const conv = await startedConv(2);
  await updateConversation(conv.id, (c) => { c.messages.push({ id: "g1", role: "agent", from: "luna-1", project: "proyecto-luna", content: "Listo el PR", ts: hoursAgo(1.9), delivered: true }); });
  const p = chat.lightResumePrompt(await getConversation(conv.id));
  assert.match(p, /\[Memoria del proyecto proyecto-luna/);
  assert.match(p, /Los PR van contra develop/);
  assert.doesNotMatch(p, /Nunca tocar el módulo viejo/, "solo la del proyecto de esta conversación");
  assert.doesNotMatch(chat.lightResumePrompt(await startedConv(2)), /Memoria del proyecto/, "sin proyecto, sin memoria");
});

test("sendChat: memory.add del asistente queda con Deshacer y el deshacer saca la línea", async () => {
  const { readMemory } = await import("../lib/memory.mjs");
  const conv = await chat.newConversation();
  fakeLive({ text: "RESUMEN: Anotado.\nMi señor, anotado.\n```asistente-action\n{\"type\":\"memory.add\",\"project\":\"proyecto-mar\",\"text\":\"Gina aprueba los deploys\"}\n```" });
  const msg = await chat.sendChat({ convId: conv.id, text: "acordate de lo de Gina", settings, send: noop });
  assert.equal(msg.actions[0].ok, true, msg.actions[0].error);
  assert.equal(await readMemory("proyecto-mar"), "- Gina aprueba los deploys\n");
  await chat.undoChatAction({ convId: conv.id, actionId: msg.actions[0].id, startSync: noop });
  assert.equal(await readMemory("proyecto-mar"), "");
});

test("sendChat: con 'Sin trabajo hoy' prendido el turno no lleva la linea del arranque", async () => {
  const { updateState } = await import("../lib/store.mjs");
  const { localDateKey } = await import("../lib/time.mjs");
  const { writeFileSync, mkdirSync } = await import("node:fs");
  const home = mkdtempSync(path.join(tmpdir(), "asis-home2-"));
  const prev = { USERPROFILE: process.env.USERPROFILE, HOME: process.env.HOME };
  process.env.USERPROFILE = home; process.env.HOME = home;
  try {
    mkdirSync(path.join(home, ".claude", "acme-day"), { recursive: true });
    writeFileSync(path.join(home, ".claude", "acme-day", "state.json"), JSON.stringify({ date: "2000-01-01", groups: {} }));
    const conv = await chat.newConversation();
    await updateState((s) => ({ ...s, personalToday: localDateKey(new Date()) }));
    let live = fakeLive();
    await chat.sendChat({ convId: conv.id, text: "hola", settings: workSettings, send: noop });
    assert.doesNotMatch(live.prompts[0], /Arranque del día pendiente/, "sin trabajo hoy no hay arranque");
    await updateState((s) => { const n = { ...s }; delete n.personalToday; return n; });
    live = fakeLive();
    await chat.sendChat({ convId: conv.id, text: "hola", settings: workSettings, send: noop });
    assert.ok(live.prompts[0].split("\n").includes(DAY_LINE), "en dia de trabajo si");
  } finally {
    for (const [k, v] of Object.entries(prev)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
  }
});
