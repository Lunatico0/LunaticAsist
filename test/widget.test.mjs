import "./helpers/profile.mjs";
import { test } from "node:test";
import assert from "node:assert/strict";
import { widgetShouldRun, noticeFromNovedad, noticeFromChat, noticeFromWake, defaultPosition } from "../lib/widget.mjs";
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
  assert.deepEqual(noticeFromNovedad({ important: true, source: "teams", sender: "Juan Perez", chat: null, body: "Dale, mañana lo deployamos.", kind: "message" }),
    { kind: "teams", title: "Juan Perez", text: "Dale, mañana lo deployamos.", open: "#/hoy", chat: null });
  assert.equal(noticeFromNovedad({ important: true, source: "teams", sender: "Betsabe Amaguai", chat: "Kiosko Testing", body: "listo" }).title, "Betsabe Amaguai en Kiosko Testing");
  assert.equal(noticeFromNovedad({ important: false, source: "teams", sender: "X", body: "y" }), null);
  const prep = noticeFromNovedad({ important: true, source: "asistente", kind: "prep", title: "Preparación: UX Meet Estudio", body: "12:30: Pretest. Es para UX Meet Estudio a las 14:30." });
  assert.deepEqual([prep.kind, prep.title, prep.open], ["prep", "Preparación: UX Meet Estudio", "#/hoy"]);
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
