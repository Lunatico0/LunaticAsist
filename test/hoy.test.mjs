// Lógica pura de la pantalla Hoy (public/hoy.js): cola "Te necesitan", sesiones, línea del
// proceso vivo, montos, anillo de uso y línea de tiempo del día.
import { test } from "node:test";
import assert from "node:assert/strict";
import * as H from "../public/hoy.js";

test("formatUsd: US$ con coma decimal; sin dato devuelve null", () => {
  assert.equal(H.formatUsd(1.62), "US$ 1,62");
  assert.equal(H.formatUsd(0), "US$ 0,00");
  assert.equal(H.formatUsd(3.5), "US$ 3,50");
  assert.equal(H.formatUsd(null), null);
  assert.equal(H.formatUsd(undefined), null);
  assert.equal(H.formatUsd(Number.NaN), null);
  assert.equal(H.formatUsd(-1), null);
});

test("formatTokens: miles en k y millones en M, con coma", () => {
  assert.equal(H.formatTokens(850), "850");
  assert.equal(H.formatTokens(12300), "12,3 k");
  assert.equal(H.formatTokens(1500000), "1,5 M");
  assert.equal(H.formatTokens(null), null);
});

test("queueKindMeta: rótulo, tono e ícono por tipo", () => {
  assert.deepEqual(H.queueKindMeta("reply"), { label: "Para responder", tone: "warning", icon: "chat" });
  assert.deepEqual(H.queueKindMeta("nov", "teams"), { label: "Novedad de Teams", tone: "info", icon: "info" });
  assert.equal(H.queueKindMeta("nov", "outlook").label, "Novedad de Outlook");
  assert.equal(H.queueKindMeta("nov", "calendario").label, "Cambio en el calendario");
  assert.deepEqual(H.queueKindMeta("cold"), { label: "Respuesta de una sesión", tone: "brand", icon: "agents" });
  assert.equal(H.queueKindMeta("question").tone, "warning");
  assert.equal(H.queueKindMeta("decision").tone, "warning");
  assert.equal(H.queueKindMeta("teams").tone, "warning");
  assert.equal(H.queueKindMeta("info").tone, "info");
  assert.equal(H.queueKindMeta("raro").tone, "info");
});

const QITEM = (o) => ({ id: "q1", kind: "question", from: "acme-api", project: "Acme", title: null, detail: null, text: "¿Sigo con el cambio?", options: [], estimateUsd: null, createdAt: "2026-11-26T12:00:00.000Z", convId: "c1", ...o });

test("buildQueue: junta cola, para responder y novedades, la más vieja primero", () => {
  const cards = H.buildQueue({
    queue: [QITEM({ createdAt: "2026-11-26T12:00:00.000Z" })],
    inbox: [
      { id: "i1", from: "Ana Torres", where: "Chat privado", text: "¿Mañana hacemos la demo?", draft: "Sí, mañana.", date: "2026-11-26T11:00:00.000Z", status: "pendiente" },
      { id: "i2", from: "Juan Perez", where: "Kiosko", text: "Listo", date: "2026-11-26T10:00:00.000Z", status: "respondido" },
    ],
    novedades: [
      { id: "n1", source: "teams", sender: "Juan Perez", chat: "Kiosko", reason: "mención", text: "¿Ya está el deploy…", at: "2026-11-26T11:30:00.000Z", seen: false, important: true },
      { id: "n2", source: "teams", sender: "Ana Torres", text: "hola", at: "2026-11-26T09:00:00.000Z", seen: true, important: true },
      { id: "n3", source: "teams", sender: "Ana Torres", text: "grupo", at: "2026-11-26T09:00:00.000Z", seen: false, important: false },
    ],
  });
  assert.deepEqual(cards.map((c) => c.id), ["in-i1", "nov-n1", "q-q1"]);
  const [reply, nov, q] = cards;
  assert.equal(reply.kind, "reply");
  assert.equal(reply.title, "Ana Torres te escribió");
  assert.equal(reply.where, "Chat privado");
  assert.equal(reply.draft, "Sí, mañana.");
  assert.equal(reply.quote, "¿Mañana hacemos la demo?");
  assert.equal(nov.kind, "nov");
  assert.equal(nov.title, "Juan Perez te mencionó");
  assert.equal(nov.where, "Kiosko");
  assert.equal(nov.cut, true);
  assert.equal(q.kind, "question");
  assert.equal(q.title, "¿Sigo con el cambio?");
  assert.equal(q.where, "acme-api · Acme");
  assert.equal(q.quote, null, "sin título y con texto corto, el texto ya es el título");
});

test("buildQueue: ítem frío lleva la respuesta como cita y el estimado como nota", () => {
  const [c] = H.buildQueue({ queue: [QITEM({ kind: "cold", title: "Respuesta de acme-api", detail: "Deploy andando.", text: "Llegó con la conversación fría.", estimateUsd: 3.5 })] });
  assert.equal(c.kind, "cold");
  assert.equal(c.title, "Respuesta de acme-api");
  assert.equal(c.quote, "Deploy andando.");
  assert.equal(c.note, "Llegó con la conversación fría.");
  assert.equal(c.where, "acme-api · Acme · sesión de Claude Code");
});

test("buildQueue: novedad leída completa no está recortada; la de calendario nunca", () => {
  const cards = H.buildQueue({ novedades: [
    { id: "n1", source: "teams", sender: "Ana Torres", text: "Hola…", full: { status: "ok", text: "Hola, ¿cómo va todo?" }, at: "2026-11-26T11:00:00.000Z", seen: false, important: true },
    { id: "n2", source: "calendario", kind: "calendar-change", title: "Se movió la daily", text: "", at: "2026-11-26T11:01:00.000Z", seen: false, important: true },
  ] });
  assert.equal(cards[0].cut, false);
  assert.equal(cards[0].quote, "Hola, ¿cómo va todo?");
  assert.equal(cards[0].title, "Ana Torres te escribió");
  assert.equal(cards[1].cut, false);
  assert.equal(cards[1].title, "Se movió la daily");
});

test("isCutText: vacío, con puntos suspensivos o genérico", () => {
  assert.equal(H.isCutText(""), true);
  assert.equal(H.isCutText("Necesito confirmar con…"), true);
  assert.equal(H.isCutText("Necesito confirmar con..."), true);
  assert.equal(H.isCutText("Ana Torres sent an image"), true);
  assert.equal(H.isCutText("Te envió un archivo"), true);
  assert.equal(H.isCutText("¿Mañana hacemos la demo?"), false);
});

test("effectSteps: qué hace la UI con el efecto de una opción", () => {
  assert.deepEqual(H.effectSteps(null), []);
  assert.deepEqual(H.effectSteps({ kind: "local", action: { type: "plan.add" }, summary: "Sumé al plan: llamar a Ana" }), [{ do: "toast", text: "Sumé al plan: llamar a Ana", tone: "success" }]);
  assert.deepEqual(H.effectSteps({ kind: "ui", action: { type: "copy", text: "hola" } }), [{ do: "copy", text: "hola" }, { do: "toast", text: "Copiado", tone: "success" }]);
  assert.deepEqual(H.effectSteps({ kind: "ui", action: { type: "open", url: "https://acme.example/x" } }), [{ do: "open", url: "https://acme.example/x" }]);
  assert.deepEqual(H.effectSteps({ kind: "ui", action: { type: "teams-reply", text: "dale", url: "msteams:/l/chat/1" } }), [
    { do: "copy", text: "dale" }, { do: "open", url: "msteams:/l/chat/1" }, { do: "toast", text: "Respuesta copiada: pegala en Teams", tone: "info" },
  ]);
  assert.deepEqual(H.effectSteps({ kind: "ui", action: { type: "open", url: "javascript:alert(1)" } }), [], "solo https y msteams");
});

test("laterOutcome: Leerla con mi próximo mensaje no cierra la fría; Visto sí cierra", () => {
  // La fría queda abierta hasta tu próximo mensaje en esa conversación: no llama al server y la tarjeta se colapsa, sin salir.
  assert.deepEqual(H.laterOutcome({ kind: "cold" }), { resolve: false, collapse: true, tone: "info", text: "La leo con tu próximo mensaje" });
  assert.deepEqual(H.laterOutcome({ kind: "info" }), { resolve: true, collapse: false, tone: "info", text: "Listo" });
  assert.deepEqual(H.laterOutcome(null), { resolve: true, collapse: false, tone: "info", text: "Listo" });
});

test("processOutcome: Procesar ahora según la respuesta del server", () => {
  assert.deepEqual(H.processOutcome(200, { ok: true }), { done: true, tone: "success", text: "Procesando la respuesta: aparece en el chat" });
  assert.deepEqual(H.processOutcome(200, { ok: true, empty: true }), { done: true, tone: "info", text: "Ya no había respuestas pendientes" });
  assert.deepEqual(H.processOutcome(409, { error: "Ya la estoy procesando." }), { done: false, tone: "info", text: "Ya la estoy procesando." });
  assert.deepEqual(H.processOutcome(404, { error: "No existe" }), { done: true, tone: "info", text: "Ya no estaba en la lista" });
  assert.deepEqual(H.processOutcome(500, {}), { done: false, tone: "danger", text: "Error 500" });
  // Ya estaba cerrado (por ejemplo, tu mensaje ya la procesó): cuenta como hecho, en tono info.
  assert.deepEqual(H.processOutcome(409, { error: "Ya se procesó con tu mensaje.", closed: true }), { done: true, tone: "info", text: "Ya se procesó con tu mensaje." });
  assert.deepEqual(H.processOutcome(400, { error: "El ítem q-1 ya no está abierto (resolved)." }).tone, "danger", "un 400 sigue siendo error");
});

test("closedOutcome: resolver o descartar un ítem que ya estaba cerrado cuenta como hecho", () => {
  assert.deepEqual(H.closedOutcome(409, { error: "Esto ya estaba resuelto.", closed: true }), { done: true, tone: "info", text: "Esto ya estaba resuelto." });
  assert.deepEqual(H.closedOutcome(409, { closed: true }), { done: true, tone: "info", text: "Esto ya estaba resuelto." });
  assert.equal(H.closedOutcome(409, { error: "Ya la estoy procesando." }), null, "un 409 sin closed no es eso");
  assert.equal(H.closedOutcome(404, { error: "No existe el ítem q-1 en la cola." }), null);
  assert.equal(H.closedOutcome(200, { ok: true }), null);
});

test("sessionStateMeta: rótulo y tono por estado", () => {
  assert.deepEqual(H.sessionStateMeta("te necesita"), { label: "Te necesita", tone: "warning" });
  assert.deepEqual(H.sessionStateMeta("respondió"), { label: "Respondió", tone: "info" });
  assert.deepEqual(H.sessionStateMeta("trabajando"), { label: "Trabajando", tone: "success" });
  assert.deepEqual(H.sessionStateMeta("en espera"), { label: "En espera", tone: "muted" });
  assert.deepEqual(H.sessionStateMeta("inactiva"), { label: "Inactiva", tone: "muted" });
  assert.deepEqual(H.sessionStateMeta("cerrada"), { label: "Cerrada", tone: "muted" });
});

test("liveLine: estado del proceso vivo y de la conversación", () => {
  assert.deepEqual(H.liveLine({ streaming: true, hasConv: true, warmMin: 0 }), { tone: "brand", text: "Proceso vivo respondiendo" });
  assert.deepEqual(H.liveLine({ hasConv: true, warmMin: null }), { tone: "success", text: "Proceso vivo esperando: seguir esta conversación sale barato" });
  assert.deepEqual(H.liveLine({ hasConv: true, warmMin: 12 }), { tone: "success", text: "Conversación caliente por 12 min más" });
  assert.deepEqual(H.liveLine({ hasConv: true, warmMin: 0 }), { tone: "muted", text: "Conversación fría: el próximo mensaje arranca una sesión nueva con un resumen" });
  assert.deepEqual(H.liveLine({ hasConv: false }), { tone: "muted", text: "Conversación nueva" });
});

test("ringDash: arco del anillo de uso (r=9), acotado de 0 a 100", () => {
  assert.equal(H.ringDash(0), "0.0 57");
  assert.equal(H.ringDash(40), "22.6 57");
  assert.equal(H.ringDash(120), H.ringDash(100));
  assert.equal(H.ringDash(null), "0.0 57");
});

test("fullReadsLeft: tope diario menos las de hoy", () => {
  assert.equal(H.fullReadsLeft({ max: 5, fullReads: { date: "2026-11-26", count: 2 }, today: "2026-11-26" }), 3);
  assert.equal(H.fullReadsLeft({ max: 5, fullReads: { date: "2026-11-25", count: 4 }, today: "2026-11-26" }), 5);
  assert.equal(H.fullReadsLeft({ max: 2, fullReads: { date: "2026-11-26", count: 9 }, today: "2026-11-26" }), 0);
  assert.equal(H.fullReadsLeft({ max: 5, fullReads: null, today: "2026-11-26" }), 5);
});

test("nextOpenId: después de resolver, abre la siguiente o la anterior", () => {
  assert.equal(H.nextOpenId(["a", "b", "c"], "b"), "c");
  assert.equal(H.nextOpenId(["a", "b", "c"], "c"), "b");
  assert.equal(H.nextOpenId(["a"], "a"), null);
  assert.equal(H.nextOpenId(["a", "b"], "x"), "a");
});

test("layoutFor: ancho con columna del día desde 1200 px", () => {
  assert.equal(H.layoutFor(1440), "wide");
  assert.equal(H.layoutFor(1200), "wide");
  assert.equal(H.layoutFor(1199), "narrow");
  assert.equal(H.layoutFor(960), "narrow");
});

test("timelineRows: orden por hora, pasadas, en curso, la próxima y el cierre", () => {
  const at = (h) => Date.parse(`2026-11-26T${h}:00`);
  const rows = H.timelineRows([
    { id: "e2", time: "14:30", startMs: at("14:30"), endMs: at("15:30"), title: "Demo con Acme", kind: "outlook" },
    { id: "e1", time: "09:30", startMs: at("09:30"), endMs: at("09:45"), title: "Daily", kind: "outlook" },
    { id: "p1", time: "11:00", startMs: at("11:00"), endMs: at("12:00"), title: "Turno", kind: "personal" },
    { id: "e3", time: "17:00", startMs: at("17:00"), endMs: at("17:30"), title: "Sync Kiosko", kind: "outlook" },
  ], { nowMs: at("11:30"), nowHHMM: "11:30", closeTime: "18:00" });
  assert.deepEqual(rows.map((r) => r.id), ["e1", "p1", "e2", "e3", "closing"]);
  assert.deepEqual(rows.map((r) => [r.past, r.current, r.next]), [[true, false, false], [false, true, false], [false, false, true], [false, false, false], [false, false, false]]);
  assert.equal(rows[4].kind, "closing");
  assert.equal(rows[4].time, "18:00");
  const late = H.timelineRows([], { nowMs: at("19:00"), nowHHMM: "19:00", closeTime: "18:00" });
  assert.deepEqual(late.map((r) => [r.id, r.past]), [["closing", true]]);
  const early = H.timelineRows([{ id: "e9", time: "19:00", startMs: at("19:00"), endMs: at("19:30"), title: "Tarde", kind: "outlook" }], { nowMs: at("10:00"), nowHHMM: "10:00", closeTime: "18:00" });
  assert.deepEqual(early.map((r) => r.id), ["closing", "e9"]);
});

test("costOn: suma el costo de los mensajes de ese día; sin ninguno devuelve null", () => {
  const keyOf = (ts) => ts.slice(0, 10);
  const msgs = [
    { role: "assistant", ts: "2026-01-10T12:00:00Z", cost: 0.5 },
    { role: "assistant", ts: "2026-01-10T13:00:00Z", cost: 0.25 },
    { role: "assistant", ts: "2026-01-09T13:00:00Z", cost: 9 },
    { role: "user", ts: "2026-01-10T12:00:00Z" },
    { role: "assistant", ts: "2026-01-10T14:00:00Z", cost: Number.NaN },
  ];
  assert.equal(H.costOn(msgs, "2026-01-10", keyOf), 0.75);
  assert.equal(H.costOn(msgs, "2026-01-11", keyOf), null);
  assert.equal(H.costOn([], "2026-01-10", keyOf), null);
  assert.equal(H.costOn(undefined, "2026-01-10", keyOf), null);
});

test("wakesView: porcentaje del tope y texto; tope 0 lo da por apagado", () => {
  assert.deepEqual(H.wakesView({ today: 3, max: 15 }), { pct: 20, text: "3 de 15", off: false });
  assert.deepEqual(H.wakesView({ today: 20, max: 15 }), { pct: 100, text: "20 de 15", off: false });
  assert.deepEqual(H.wakesView({ today: 0, max: 0 }), { pct: 0, text: "apagados", off: true });
  assert.deepEqual(H.wakesView(null), { pct: 0, text: "sin dato", off: false });
});

test("emphasis: con borrador en el chat, la acción primaria pasa a Enviar y la tarjeta baja a glass", () => {
  assert.deepEqual(H.emphasis(false), { card: "primary", send: "glass" });
  assert.deepEqual(H.emphasis(true), { card: "glass", send: "primary" });
});

test("fullResumeOffer: el botón Retomar completo solo aparece con la reanudación liviana y sin turno en curso", () => {
  assert.deepEqual(H.fullResumeOffer({ meta: { resumeMode: "liviana" }, streaming: false, armed: false }), { show: true, pressed: false, label: "Retomar completo" });
  assert.deepEqual(H.fullResumeOffer({ meta: { resumeMode: "liviana" }, streaming: false, armed: true }), { show: true, pressed: true, label: "Retomar completo" });
  assert.equal(H.fullResumeOffer({ meta: { resumeMode: "liviana" }, streaming: true, armed: false }).show, false);
  for (const resumeMode of ["caliente", "nueva", "completa", undefined]) assert.equal(H.fullResumeOffer({ meta: { resumeMode }, streaming: false }).show, false, String(resumeMode));
  assert.equal(H.fullResumeOffer({ meta: null }).show, false);
});

test("chatSendBody: suma full solo cuando pediste Retomar completo", () => {
  assert.deepEqual(H.chatSendBody({ text: "hola" }), { text: "hola" });
  assert.deepEqual(H.chatSendBody({ text: "hola", attachments: ["a.png"] }), { text: "hola", attachments: ["a.png"] });
  assert.deepEqual(H.chatSendBody({ text: "hola", attachments: [], full: true }), { text: "hola", full: true });
  assert.deepEqual(H.chatSendBody({ text: "hola", full: false }), { text: "hola" });
});

// ----- 2.1: responder en Teams con el borrador ya escrito -----
test("teamsChatLink: chat 1:1 con el mensaje cargado, todo con encodeURIComponent", () => {
  assert.equal(H.teamsChatLink("ana@acme.example", "Dale, lo veo"), "https://teams.microsoft.com/l/chat/0/0?users=ana%40acme.example&message=Dale%2C%20lo%20veo");
  assert.equal(H.teamsChatLink(" beto@acme.example ", ""), "https://teams.microsoft.com/l/chat/0/0?users=beto%40acme.example&message=", "sin texto: abre el chat vacío");
});

test("teamsChatLink: caracteres especiales (acentos, signos, &, #, %, +, saltos de línea) viajan encodeados", () => {
  const url = H.teamsChatLink("ana+test@acme.example", "¿Mañana 50% & #1?\nSí");
  assert.equal(url, `https://teams.microsoft.com/l/chat/0/0?users=${encodeURIComponent("ana+test@acme.example")}&message=${encodeURIComponent("¿Mañana 50% & #1?\nSí")}`);
  const u = new URL(url);
  assert.equal(u.searchParams.get("users"), "ana+test@acme.example");
  assert.equal(u.searchParams.get("message"), "¿Mañana 50% & #1?\nSí");
});

test("teamsChatLink: sin mail válido no hay link", () => {
  for (const m of [null, undefined, "", "Ana Torres", "ana@", "@acme.example", "ana @acme.example", "ana@acme.example&message=x"]) assert.equal(H.teamsChatLink(m, "hola"), null, String(m));
});

test("inboxReply: chat 1:1 con mail y borrador abre Teams con el borrador", () => {
  const r = H.inboxReply({ id: "teams-1", from: "Ana Torres", chatType: "oneOnOne", email: "ana@acme.example", draft: "Dale", link: "https://teams.microsoft.com/l/message/1" });
  assert.equal(r.mode, "chat");
  assert.equal(r.label, "Abrir en Teams con el borrador");
  assert.equal(r.url, H.teamsChatLink("ana@acme.example", "Dale"));
  assert.equal(r.copy, "Dale", "el borrador tambien se copia, de respaldo");
  assert.equal(r.link, "https://teams.microsoft.com/l/message/1", "el mensaje original sigue a mano");
});

test("inboxReply: sin mail, en grupo o canal, o sin saber el tipo: copia el borrador y abre el mensaje original", () => {
  const base = { id: "teams-1", from: "Ana Torres", draft: "Dale", link: "https://teams.microsoft.com/l/message/1" };
  for (const extra of [{ chatType: "oneOnOne", email: null }, { chatType: "group", email: "ana@acme.example" }, { chatType: "channel", email: "ana@acme.example" }, { email: "ana@acme.example" }]) {
    const r = H.inboxReply({ ...base, ...extra });
    assert.equal(r.mode, "copy", JSON.stringify(extra));
    assert.equal(r.label, "Copiar y abrir en Teams");
    assert.equal(r.copy, "Dale");
    assert.equal(r.url, "https://teams.microsoft.com/l/message/1");
  }
  const noLink = H.inboxReply({ ...base, link: null });
  assert.deepEqual([noLink.mode, noLink.label, noLink.copy, noLink.url], ["copy", "Copiar borrador", "Dale", null], "sin link: el comportamiento de antes");
  const bad = H.inboxReply({ ...base, link: "javascript:alert(1)" });
  assert.equal(bad.url, null, "solo https");
  assert.equal(bad.link, null);
});

test("inboxReply: sin borrador no hay botón de responder", () => {
  const r = H.inboxReply({ id: "teams-1", from: "Ana Torres", chatType: "oneOnOne", email: "ana@acme.example", draft: "", link: null });
  assert.equal(r.mode, "none");
  assert.equal(r.label, null);
});

// ----- 2.3: seguimientos vencidos en Te necesitan -----
test("buildQueue: un seguimiento vencido es una tarjeta propia", () => {
  const [c] = H.buildQueue({ queue: [{ id: "q-1", kind: "followup", from: "Beto", title: "Sin respuesta de Beto", text: "El presupuesto", options: [], createdAt: "2026-11-26T12:00:00.000Z" }] });
  assert.equal(c.label, "Sin respuesta");
  assert.equal(c.tone, "warning");
  assert.equal(c.icon, "clock");
  assert.equal(c.title, "Sin respuesta de Beto");
});

// ----- 4.3: reservar foco -----
test("outlookEventLink: compose del calendario de Outlook web con asunto, inicio y fin en UTC y el cuerpo", () => {
  const url = H.outlookEventLink({ subject: "Foco (tarde)", start: "2026-11-26T18:00:00.000Z", end: "2026-11-26T19:00:00Z", body: "Reservado por el asistente." });
  const u = new URL(url);
  assert.equal(u.origin + u.pathname, "https://outlook.office.com/calendar/0/deeplink/compose");
  assert.equal(u.searchParams.get("subject"), "Foco (tarde)");
  assert.equal(u.searchParams.get("startdt"), "2026-11-26T18:00:00Z");
  assert.equal(u.searchParams.get("enddt"), "2026-11-26T19:00:00Z");
  assert.equal(u.searchParams.get("body"), "Reservado por el asistente.");
  assert.doesNotMatch(url, /[()*']/, "sin parentesis crudos: el link de markdown no se corta");
  assert.equal(H.outlookEventLink({ subject: "Foco", start: "mañana", end: "2026-11-26T19:00:00Z" }), null);
  assert.equal(H.outlookEventLink({ subject: "Foco", start: "2026-11-26T19:00:00Z", end: "2026-11-26T18:00:00Z" }), null);
});

test("mdUrl: deja un link apto para [texto](url) aunque traiga parentesis, asteriscos o comillas", () => {
  const url = H.teamsChatLink("ana@acme.example", "Hola (hora Argentina) *ya* l'hora");
  const safe = H.mdUrl(url);
  assert.doesNotMatch(safe, /[()*' ]/);
  assert.equal(new URL(safe).searchParams.get("message"), "Hola (hora Argentina) *ya* l'hora");
  assert.equal(H.mdUrl(null), null);
});

test("isFocusEvent: el bloque personal con focus: true o el evento de Outlook con asunto Foco", () => {
  assert.equal(H.isFocusEvent({ subject: "Gimnasio", focus: true }), true);
  assert.equal(H.isFocusEvent({ subject: "Foco" }), true);
  assert.equal(H.isFocusEvent({ subject: " foco " }), true);
  assert.equal(H.isFocusEvent({ subject: "Foco del sprint" }), false);
  assert.equal(H.isFocusEvent({ subject: "UX Meet" }), false);
  assert.equal(H.isFocusEvent(null), false);
});
