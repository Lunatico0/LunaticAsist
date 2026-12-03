import "./helpers/profile.mjs";
import { test } from "node:test";
import assert from "node:assert/strict";
import { widgetShouldRun, noticeFromNovedad, noticeFromChat, noticeFromWake, defaultPosition, usageAlert } from "../lib/widget.mjs";
import { DEFAULT_SETTINGS, applyClosingAnswer } from "../lib/schedule.mjs";

const S = (o = {}) => ({ ...DEFAULT_SETTINGS, ...o });
const now = new Date("2026-11-18T15:00:00Z"); // miércoles 12:00 AR

test("widgetShouldRun: prendido por defecto; respeta el switch, el asistente apagado, vacaciones y 'Cerrar todo'", () => {
  assert.equal(widgetShouldRun(S(), {}, now), true);
  assert.equal(widgetShouldRun(S({ widget: false }), {}, now), false);
  assert.equal(widgetShouldRun(S({ active: false }), {}, now), false);
  assert.equal(widgetShouldRun(S({ vacationUntil: "2026-11-20" }), {}, now), false);
  assert.equal(widgetShouldRun(S(), { closing: { date: "2026-11-18", closedForToday: true } }, now), false);
  assert.equal(widgetShouldRun(S(), {}, new Date("2026-11-21T15:00:00Z")), true, "un sábado igual corre si lo abrís");
});

test("noticeFromNovedad: corto, con quién y qué; las no importantes no avisan", () => {
  const { view, ...teams } = noticeFromNovedad({ important: true, source: "teams", sender: "Juan Perez", chat: null, body: "Dale, mañana lo deployamos.", kind: "message" });
  assert.deepEqual(teams, { kind: "teams", title: "Juan Perez", text: "Dale, mañana lo deployamos.", open: "#/hoy", chat: null });
  assert.equal(view.label, "Novedad de Teams");
  assert.equal(noticeFromNovedad({ important: true, source: "teams", sender: "Betsabe Amaguai", chat: "Kiosko Testing", body: "listo" }).title, "Betsabe Amaguai en Kiosko Testing");
  assert.equal(noticeFromNovedad({ important: false, source: "teams", sender: "X", body: "y" }), null);
  const prep = noticeFromNovedad({ important: true, source: "asistente", kind: "prep", title: "Preparación: UX Meet Estudio", body: "12:30: Pretest. Es para UX Meet Estudio a las 14:30." });
  assert.deepEqual([prep.kind, prep.title, prep.open, prep.view.label], ["prep", "Preparación: UX Meet Estudio", "#/hoy", "Preparación"]);
  const cal = noticeFromNovedad({ important: true, source: "calendario", kind: "calendar-change", title: "Movieron Daily de 15:30 a 16:00 (mié 18)", body: "" });
  assert.deepEqual([cal.kind, cal.text, cal.open], ["calendar", "Movieron Daily de 15:30 a 16:00 (mié 18)", "#/calendario"]);
  const long = noticeFromNovedad({ important: true, source: "teams", sender: "A", body: "x".repeat(400) });
  assert.ok(long.text.length <= 241 && long.text.endsWith("…"));
});

test("noticeFromChat: muestra el RESUMEN guardado, no el comienzo de la respuesta, y sus sugerencias", () => {
  const n = noticeFromChat({ content: "Mi señor, **listo**, te agendé `Gimnasio` a las 19.\n\n- uno\n- dos", summary: "Listo, gym a las 19.", suggestions: ["Gracias"], status: "ok" });
  assert.deepEqual(n, { kind: "chat", title: "El asistente respondió", text: "Listo, gym a las 19.", open: "#/chat", suggestions: ["Gracias"] });
  assert.equal(noticeFromChat({ content: "", status: "error", error: "sin uso" }).text, "No pude responder: sin uso");
});

test("noticeFromChat: sin RESUMEN guardado, la primera oración sin markdown (nunca la línea cruda)", () => {
  assert.equal(noticeFromChat({ content: "**Listo**, te agendé `Gimnasio` a las 19.\n\n- uno\n- dos", status: "ok" }).text, "Listo, te agendé Gimnasio a las 19.");
  assert.doesNotMatch(noticeFromChat({ content: "Mi señor, ok.", summary: "Todo ok.", status: "ok" }).text, /RESUMEN/);
});

test("noticeFromWake: con varias sugerencias el widget de escritorio sigue usando solo la primera", () => {
  assert.deepEqual(noticeFromWake({ from: "x", content: "ok", summary: "Listo.", suggestions: ["Uno", "Dos", "Tres"] }).suggestions, ["Uno"]);
  assert.deepEqual(noticeFromChat({ content: "ok", summary: "Listo.", suggestions: ["Uno", "Dos", "Tres"], status: "ok" }).suggestions, ["Uno"]);
});

test("noticeFromWake: el aviso de una respuesta de sesión lleva el resumen; sin texto del asistente, lo que dijo la sesión", () => {
  assert.deepEqual(noticeFromWake({ from: "peluqueria-0e", content: "Mi señor, terminó el build. Detalle.", summary: "Peluqueria terminó.", suggestions: ["Dale"] }),
    { kind: "agent", title: "Respuesta de peluqueria-0e", text: "Peluqueria terminó.", open: "#/chat", suggestions: ["Dale"] });
  assert.equal(noticeFromWake({ from: "x", content: "Mi señor, terminó el build. Detalle." }).text, "Terminó el build.");
  const peer = noticeFromWake({ from: null, content: "" }, "y".repeat(300));
  assert.equal(peer.title, "Respuesta de una sesión");
  assert.ok(peer.text.length <= 241 && peer.text.endsWith("…"));
  const failed = noticeFromWake({ from: "x", status: "error", content: "Mi señor, no pude resumir lo que contestó x. Lo que dijo:\n- x: Build listo" });
  assert.equal(failed.text, "Mi señor, no pude resumir lo que contestó x. Lo que dijo: - x: Build listo", "turno fallido: lo que dijo la sesión, como antes");
});

test("defaultPosition: a la derecha pero más arriba, fuera de la zona de los banners de Teams", () => {
  // Los banners reales de Teams ocupan x 1548 a 1920, y 656 a 942 en una pantalla de 1920x1032 útil.
  assert.deepEqual(defaultPosition({ right: 1920, bottom: 1032 }), { x: 1896, y: 632 }, "632 queda arriba del banner más alto visto (y 656)");
});

test("noticeFromNovedad: el título va corto aunque el remitente venga largo", () => {
  const n = noticeFromNovedad({ important: true, source: "teams", sender: "x".repeat(120), body: "hola" });
  assert.ok(n.title.length <= 61);
  assert.equal(n.text, "hola");
});

test("effectsForNovedad: una notificación de Teams no importante no da burbuja ni llama a Claude", async () => {
  const { effectsForNovedad } = await import("../lib/widget.mjs");
  const devx = { source: "teams", via: "banner", kind: "message", sender: "Bruno", chat: "[DevX]", body: "Logging in…", text: "Logging in…", important: false, reason: null };
  assert.deepEqual(effectsForNovedad(devx, S()), { widget: null, fullRead: false, calendarSync: false });
  const dm = { source: "teams", via: "banner", kind: "message", sender: "Matias Solis", chat: null, body: "¿Lo ves?", text: "¿Lo ves?", important: true, reason: "directo" };
  assert.equal(effectsForNovedad(dm, S()).widget.title, "Matias Solis");
  assert.equal(effectsForNovedad(dm, S()).fullRead, false, "el texto vino entero");
  assert.equal(effectsForNovedad({ ...dm, text: "Te envió una imagen" }, S()).fullRead, true, "importante y recortado: lee completo (con tope diario aparte)");
  assert.equal(effectsForNovedad(dm, S({ teamsBubble: "ninguno" })).widget, null, "switch en Ninguno");
  const prep = { source: "asistente", kind: "prep", title: "Preparación: UX", body: "12:30", important: true };
  assert.ok(effectsForNovedad(prep, S({ teamsBubble: "ninguno" })).widget, "el switch es solo para Teams");
  assert.equal(S().teamsBubble, "importantes", "default");
});

test("widgetShouldRun: pasada la hora de cierre sigue con el aviso pendiente, Seguir 30 min o Trabajo hasta tarde; solo Cerrar lo apaga", () => {
  const after = new Date("2026-11-18T22:30:00Z"); // miércoles 19:30 AR
  const s = S({ closeTime: "19:00" });
  const prompted = applyClosingAnswer({}, "prompted", new Date("2026-11-18T22:00:00Z"));
  assert.equal(widgetShouldRun(s, { closing: prompted }, after), true);
  assert.equal(widgetShouldRun(s, { closing: applyClosingAnswer(prompted, "snooze", after) }, after), true);
  assert.equal(widgetShouldRun(s, { closing: applyClosingAnswer(prompted, "late", after) }, after), true);
  assert.equal(widgetShouldRun(s, { closing: applyClosingAnswer(prompted, "close", after) }, after), false);
});

test("usageAlert: el texto usa el umbral real de Ajustes, no un 95 fijo", () => {
  const at = new Date("2026-11-18T15:00:00Z");
  const a = usageAlert({ key: "2026-11-20T10:00:00.000Z", pct: 82, alertPct: 80, now: at });
  assert.equal(a.item.id, "uso-semanal-2026-11-20T10:00:00.000Z");
  assert.equal(a.item.title, "Uso semanal de Claude al 82 %");
  assert.match(a.item.body, /^Pasaste el 80 % del uso semanal\./);
  assert.deepEqual({ kind: a.item.kind, important: a.item.important, seen: a.item.seen, at: a.item.at }, { kind: "usage", important: true, seen: false, at: at.toISOString() });
  assert.deepEqual(a.notice, { kind: "usage", title: "Uso semanal al 82 %", text: a.item.body, open: "#/ajustes" });
  assert.match(usageAlert({ key: "k", pct: 97, alertPct: 95, now: at }).item.body, /el 95 %/);
});

// ---------- Burbuja por tipo (diseño nuevo): color, botones y posponer ----------
import { bubbleView, queueNotice, TONE_COLORS } from "../lib/widget.mjs";

test("bubbleView: Teams va en celeste, con la cita y los botones Ver en Te necesitan y Silenciar 1 h, sin input", () => {
  const n = noticeFromNovedad({ important: true, source: "teams", sender: "Juan Perez", chat: "Acme", body: "¿Lo ves?" });
  assert.deepEqual(n.view, {
    tone: "info", color: TONE_COLORS.info, label: "Novedad de Teams", layout: "notice", quote: true, note: null,
    buttons: [
      { label: "Ver en Te necesitan", act: "open", hash: "#/hoy", primary: true },
      { label: "Silenciar 1 h", act: "mute", minutes: 60, done: "Silenciado por 1 h", primary: false },
    ],
  });
  assert.equal(noticeFromNovedad({ important: true, source: "outlook", sender: "Ana Torres", body: "Hola" }).view.label, "Novedad de Outlook");
});

test("bubbleView: la preparación va en amarillo con Entendido y Avisame en 10 min (posponer) si es un aviso del server", () => {
  const prep = { kind: "prep", title: "Preparación: Demo", text: "12:30: Pretest.", open: "#/hoy", id: "prep-2026-11-26-demo" };
  const v = bubbleView(prep);
  assert.deepEqual([v.tone, v.color, v.label, v.layout, v.quote], ["warning", TONE_COLORS.warning, "Preparación", "notice", false]);
  assert.deepEqual(v.buttons, [
    { label: "Entendido", act: "dismiss", primary: true },
    { label: "Avisame en 10 min", act: "snooze", id: "prep-2026-11-26-demo", minutes: 10, done: "Te aviso a las {hora}", primary: false },
  ]);
  assert.deepEqual(bubbleView({ ...prep, id: undefined }).buttons.map((b) => b.act), ["dismiss"], "sin id de prep no se puede posponer (el server solo acepta prep-)");
  assert.deepEqual(bubbleView({ ...prep, id: "otro-1" }).buttons.map((b) => b.act), ["dismiss"]);
  // El server arma el aviso con noticeFromNovedad(item) y le suma el id después: la vista ya sale con el id de la novedad.
  const fromNov = noticeFromNovedad({ id: "prep-2026-11-26-demo", important: true, source: "asistente", kind: "prep", title: "Preparación: Demo", body: "12:30" });
  assert.equal(fromNov.view.buttons[1].id, "prep-2026-11-26-demo");
});

test("bubbleView: respuestas del asistente y el resto siguen con input para responder, en el color de marca", () => {
  for (const n of [noticeFromChat({ content: "ok", summary: "Listo.", status: "ok" }), noticeFromWake({ from: "api", content: "x", summary: "Listo." }), { kind: "calendar", title: "Calendario", text: "x", open: "#/calendario" }, { kind: "usage", title: "Uso", text: "x", open: "#/ajustes" }]) {
    assert.deepEqual(bubbleView(n), { tone: "brand", color: TONE_COLORS.brand, label: n.title, layout: "reply", quote: false, note: null, buttons: [] }, n.kind);
  }
  assert.equal(bubbleView(null), null);
  const own = { kind: "chat", title: "x", view: { tone: "info" } };
  assert.equal(bubbleView(own), own.view, "si el aviso ya trae su vista, se respeta");
});

test("bubbleView: los colores por tipo son los tokens del tema oscuro", () => {
  assert.deepEqual(TONE_COLORS, { brand: "#2DD4BF", info: "#7DD3FC", warning: "#FBBF24" });
});

const QI = (o = {}) => ({ id: "q-1", kind: "question", status: "open", from: "api", title: null, detail: null, text: "¿Subo el fix a staging?", options: [], estimateUsd: null, ...o });

test("queueNotice: cada opción de la sesión es un botón que resuelve con su índice; copy, open y teams-reply llevan su efecto en el widget", () => {
  const n = queueNotice(QI({
    kind: "teams", title: "Contestale a Ana Torres", detail: "Le confirmo el deploy.",
    options: [
      { label: "Copiar borrador", action: { type: "teams-reply", text: "Ana, ya está en staging.", url: "https://teams.microsoft.com/l/chat/1" } },
      { label: "Solo copiar", action: { type: "copy", text: "ya está" } },
      { label: "Abrir el PR", action: { type: "open", url: "https://example.com/pr/1" } },
      { label: "Agendar", action: { type: "plan.add", date: "2026-11-27", text: "Deploy" } },
    ],
  }));
  assert.deepEqual([n.kind, n.title, n.text, n.open, n.queueId], ["agent", "Contestale a Ana Torres", "Le confirmo el deploy.", "#/hoy", "q-1"]);
  assert.deepEqual([n.view.tone, n.view.color, n.view.label, n.view.layout, n.view.quote], ["warning", TONE_COLORS.warning, "Para responder", "notice", true]);
  assert.deepEqual(n.view.buttons, [
    { label: "Copiar borrador", act: "resolve", id: "q-1", option: 0, copy: "Ana, ya está en staging.", url: "https://teams.microsoft.com/l/chat/1", done: "Copiado: pegalo en Teams", primary: true },
    { label: "Solo copiar", act: "resolve", id: "q-1", option: 1, copy: "ya está", done: "Copiado", primary: false },
    { label: "Abrir el PR", act: "resolve", id: "q-1", option: 2, url: "https://example.com/pr/1", done: "Abierto", primary: false },
    { label: "Agendar", act: "resolve", id: "q-1", option: 3, done: "Listo", primary: false },
    { label: "Marcar respondido", act: "resolve", id: "q-1", option: null, done: "Respondido", primary: false },
    { label: "Ver en Te necesitan", act: "open", hash: "#/hoy", primary: false },
  ]);
});

test("queueNotice: Teams sin opciones deja Marcar respondido como principal", () => {
  const b = queueNotice(QI({ kind: "teams" })).view.buttons;
  assert.deepEqual(b.map((x) => [x.label, x.primary]), [["Marcar respondido", true], ["Ver en Te necesitan", false]]);
});

test("queueNotice: la respuesta fría va en marca, con la nota del costo, Leerla con mi próximo mensaje y Procesar ahora", () => {
  const n = queueNotice(QI({ kind: "cold", title: "Respuesta de api", detail: "Build listo.", text: "Llegó con la conversación fría. Procesarla ahora cuesta entre US$ 0.10 y US$ 0.30.", estimateUsd: 0.3 }));
  assert.deepEqual([n.title, n.text], ["Respuesta de api", "Build listo."]);
  assert.deepEqual([n.view.tone, n.view.label, n.view.quote, n.view.note], ["brand", "Respuesta de una sesión", false, "Llegó con la conversación fría. Procesarla ahora cuesta entre US$ 0.10 y US$ 0.30."]);
  assert.deepEqual(n.view.buttons, [
    { label: "Leerla con mi próximo mensaje", act: "dismiss", primary: true },
    { label: "Procesar ahora", act: "process", id: "q-1", done: "Procesando", primary: false },
    { label: "Ver en Te necesitan", act: "open", hash: "#/hoy", primary: false },
  ]);
});

test("queueNotice: pregunta, decisión e info (sin diseño propio) van neutras: sus opciones más Ver en Te necesitan", () => {
  for (const kind of ["question", "decision", "info"]) {
    const n = queueNotice(QI({ kind, options: [{ label: "Sí", action: { type: "copy", text: "sí" } }] }));
    assert.deepEqual([n.title, n.text, n.view.tone, n.view.label, n.view.quote], ["Respuesta de api", "¿Subo el fix a staging?", "brand", "Te necesitan", false], kind);
    assert.deepEqual(n.view.buttons.map((b) => [b.label, b.act, b.primary]), [["Sí", "resolve", true], ["Ver en Te necesitan", "open", false]], kind);
  }
  assert.equal(queueNotice(null), null);
  assert.ok(queueNotice(QI({ text: "z".repeat(400) })).text.length <= 241);
});

test("queueNotice: la sesión trabada va en advertencia, Sesión trabada, con Ver en Te necesitan", () => {
  const n = queueNotice(QI({ kind: "stuck", title: "api espera que apruebes un permiso", text: "Le pediste algo a las 10:00 y no contestó." }));
  assert.deepEqual([n.title, n.view.tone, n.view.label], ["api espera que apruebes un permiso", "warning", "Sesión trabada"]);
  assert.deepEqual(n.view.buttons.map((b) => [b.label, b.act, b.primary]), [["Ver en Te necesitan", "open", true]]);
});

test("queueNotice: el seguimiento vencido va en advertencia, Sin respuesta, con Ver en Te necesitan", () => {
  const n = queueNotice(QI({ kind: "followup", from: "Beto", title: "Sin respuesta de Beto", detail: "Esperabas respuesta desde las 12:00.", text: "El presupuesto" }));
  assert.deepEqual([n.title, n.text, n.view.tone, n.view.label, n.view.quote], ["Sin respuesta de Beto", "Esperabas respuesta desde las 12:00.", "warning", "Sin respuesta", false]);
  assert.deepEqual(n.view.buttons.map((b) => b.label), ["Ver en Te necesitan"]);
});
