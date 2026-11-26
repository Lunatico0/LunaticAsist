import "./helpers/profile.mjs";
// Modo foco (2.4): durante una reunión del calendario el widget junta los avisos que no son
// urgentes y los muestra juntos al terminar. Lo retenido vive en data/state.json (focusHeld).
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { fileURLToPath, pathToFileURL } from "node:url";

process.env.ASISTENTE_DATA = mkdtempSync(path.join(tmpdir(), "asis-foco-"));
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const { currentFocus, passesFocus, holdNotice, focusEnded, gateNotice, flushFocus } = await import("../lib/focus.mjs");
const { effectsForNovedad, focusSummaryNotice } = await import("../lib/widget.mjs");
const { DEFAULT_SETTINGS } = await import("../lib/schedule.mjs");
const { getState, updateState, DATA_DIR } = await import("../lib/store.mjs");

const S = (o = {}) => ({ ...DEFAULT_SETTINGS, importantPeople: ["Ana Gomez"], ...o });
const NOW = new Date("2026-11-26T15:30:00Z");
const ev = (id, subject, start, end, o = {}) => ({ id, subject, start, end, isAllDay: false, isCancelled: false, ...o });
const UX = ev("ev-ux", "UX Meet", "2026-11-26T15:00:00Z", "2026-11-26T16:00:00Z");
const DURING = { settings: S(), events: [UX], now: NOW };
const AFTER = { settings: S(), events: [UX], now: new Date("2026-11-26T16:01:00Z") };
const groupMsg = { kind: "teams", title: "Beto en Diseño", text: "¿Vieron el mock?", chat: "Diseño", open: "#/hoy" };
const resetState = () => updateState(() => ({}));

test("currentFocus: la reunión en curso; fuera de horario, cancelada o de día completo no cuenta", () => {
  assert.equal(currentFocus([UX], NOW).id, "ev-ux");
  assert.equal(currentFocus([UX], NOW).subject, "UX Meet");
  assert.equal(currentFocus([UX], new Date("2026-11-26T14:59:00Z")), null, "antes");
  assert.equal(currentFocus([UX], new Date("2026-11-26T16:00:00Z")), null, "el fin no cuenta");
  assert.equal(currentFocus([{ ...UX, isCancelled: true }], NOW), null);
  assert.equal(currentFocus([{ ...UX, isAllDay: true }], NOW), null);
  assert.equal(currentFocus([], NOW), null);
  assert.equal(currentFocus(null, NOW), null);
  const long = ev("ev-largo", "Taller", "2026-11-26T15:15:00Z", "2026-11-26T17:00:00Z");
  assert.equal(currentFocus([UX, long], NOW).id, "ev-largo", "superpuestas: la que termina última");
});

test("passesFocus: pasan el directo urgente, la preparación y el cierre; lo demás espera", () => {
  assert.equal(passesFocus({ kind: "prep", title: "Preparación: Demo" }), true);
  assert.equal(passesFocus({ kind: "closing", title: "Son las 18:00" }), true);
  assert.equal(passesFocus({ kind: "teams", title: "Ana Gomez", chat: null, urgent: true }), true);
  assert.equal(passesFocus({ kind: "chat", title: "El asistente respondió" }), true, "la respuesta a lo que preguntaste");
  assert.equal(passesFocus({ kind: "test" }), true, "la prueba de Ajustes");
  assert.equal(passesFocus(groupMsg), false);
  assert.equal(passesFocus({ kind: "teams", title: "Beto", chat: null }), false, "directo de alguien que no es importante");
  assert.equal(passesFocus({ kind: "agent", title: "Respuesta de acme-api" }), false);
  assert.equal(passesFocus({ kind: "calendar", title: "Cambios en tu calendario" }), false);
  assert.equal(passesFocus({ kind: "usage", title: "Uso semanal al 80 %" }), false);
});

test("effectsForNovedad: solo el directo de una persona importante sale marcado urgente", () => {
  const dm = { source: "teams", via: "banner", kind: "message", sender: "Ana Gomez", chat: null, text: "¿Tenés un minuto?", important: true, reason: "directo" };
  assert.equal(effectsForNovedad(dm, S()).widget.urgent, true);
  assert.equal(effectsForNovedad({ ...dm, sender: "Beto Ruiz" }, S()).widget.urgent, false, "directo de otra persona");
  assert.equal(effectsForNovedad({ ...dm, chat: "Diseño", reason: "persona" }, S()).widget.urgent, false, "la persona importante en un grupo");
  const mail = { source: "outlook", kind: "message", sender: "Ana Gomez", chat: null, text: "Te mando el doc", important: true, reason: "directo" };
  assert.equal(effectsForNovedad(mail, S()).widget.urgent, true, "un mail directo de una persona importante también");
});

test("holdNotice y focusEnded: suma a lo retenido de la reunión y termina al salir o al cambiar de reunión", () => {
  const f = currentFocus([UX], NOW);
  let held = holdNotice(null, f, groupMsg, NOW);
  held = holdNotice(held, f, { kind: "agent", title: "Respuesta de acme-api", text: "Deploy listo." }, NOW);
  assert.equal(held.eventId, "ev-ux");
  assert.equal(held.subject, "UX Meet");
  assert.equal(held.count, 2);
  assert.deepEqual(held.items.map((i) => i.title), ["Beto en Diseño", "Respuesta de acme-api"]);
  assert.equal(focusEnded(held, f), false, "sigue la misma reunión");
  assert.equal(focusEnded(held, null), true, "terminó");
  assert.equal(focusEnded(held, { id: "otra", subject: "Daily" }), true, "empezó otra");
  assert.equal(focusEnded(held, f, false), true, "se apagó el modo foco");
  assert.equal(focusEnded(null, null), false, "sin nada retenido no hay resumen");
});

test("focusSummaryNotice: 'Mientras estabas en <título>: N avisos' con la lista y Ver en Te necesitan", () => {
  const f = currentFocus([UX], NOW);
  let held = null;
  for (let i = 0; i < 3; i++) held = holdNotice(held, f, { kind: "teams", title: `Beto ${i}`, text: `Mensaje ${i}` }, NOW);
  const n = focusSummaryNotice(held);
  assert.equal(n.kind, "focus");
  assert.equal(n.title, "Mientras estabas en UX Meet: 3 avisos");
  assert.match(n.text, /Beto 0: Mensaje 0\n.*Beto 1: Mensaje 1\n.*Beto 2: Mensaje 2/);
  assert.equal(n.view.layout, "notice");
  assert.ok(n.view.buttons.some((b) => b.act === "open" && b.hash === "#/hoy"), "forma de ver la lista completa");
  assert.equal(focusSummaryNotice(holdNotice(null, f, groupMsg, NOW)).title, "Mientras estabas en UX Meet: 1 aviso", "singular");
  // Con muchos, la lista se corta pero la cuenta es la real.
  let many = null;
  for (let i = 0; i < 30; i++) many = holdNotice(many, f, { kind: "teams", title: `M${i}`, text: "x" }, NOW);
  const big = focusSummaryNotice(many);
  assert.equal(big.title, "Mientras estabas en UX Meet: 30 avisos");
  assert.match(big.text, /Y \d+ más\./);
});

test("gateNotice: durante la reunión un aviso normal espera; el directo importante, el prep y el cierre pasan", async () => {
  await resetState();
  assert.deepEqual(await gateNotice(groupMsg, DURING), [], "espera");
  const urgent = { kind: "teams", title: "Ana Gomez", text: "¿Tenés un minuto?", chat: null, urgent: true };
  assert.deepEqual(await gateNotice(urgent, DURING), [urgent]);
  const prep = { kind: "prep", title: "Preparación: Demo", text: "Revisar el deck" };
  assert.deepEqual(await gateNotice(prep, DURING), [prep]);
  const closing = { kind: "closing", title: "Son las 18:00", text: "¿Cerramos todo?" };
  assert.deepEqual(await gateNotice(closing, DURING), [closing]);
  assert.deepEqual(await gateNotice({ kind: "agent", title: "Respuesta de acme-api", text: "Deploy listo." }, DURING), []);
  const st = await getState();
  assert.equal(st.focusHeld.count, 2, "solo los dos que esperaron");
});

test("gateNotice: fuera de reunión todo sale como antes y no escribe nada", async () => {
  await resetState();
  const outside = { settings: S(), events: [UX], now: new Date("2026-11-26T14:00:00Z") };
  assert.deepEqual(await gateNotice(groupMsg, outside), [groupMsg]);
  assert.deepEqual(await gateNotice(groupMsg, { ...DURING, events: [] }), [groupMsg], "sin calendario");
  assert.deepEqual(await gateNotice(groupMsg, { ...DURING, settings: S({ focusMode: false }) }), [groupMsg], "modo foco apagado");
  assert.equal((await getState()).focusHeld, undefined);
});

test("flushFocus: al terminar sale el resumen con la cuenta correcta, una sola vez", async () => {
  await resetState();
  for (let i = 0; i < 3; i++) await gateNotice({ ...groupMsg, title: `Beto ${i}` }, DURING);
  assert.equal(await flushFocus(DURING), null, "la reunión sigue");
  const sum = await flushFocus(AFTER);
  assert.equal(sum.title, "Mientras estabas en UX Meet: 3 avisos");
  assert.equal((await getState()).focusHeld, undefined, "lo retenido se borra");
  assert.equal(await flushFocus(AFTER), null, "no se repite");
});

test("gateNotice: el primer aviso después de la reunión saca antes el resumen pendiente", async () => {
  await resetState();
  await gateNotice(groupMsg, DURING);
  const next = { kind: "agent", title: "Respuesta de acme-api", text: "Listo." };
  const out = await gateNotice(next, AFTER);
  assert.equal(out.length, 2);
  assert.equal(out[0].title, "Mientras estabas en UX Meet: 1 aviso");
  assert.equal(out[1], next);
});

test("reinicio: lo retenido queda en data/state.json y otro proceso arma el resumen", async () => {
  await resetState();
  await gateNotice(groupMsg, DURING);
  await gateNotice({ kind: "agent", title: "Respuesta de acme-api", text: "Listo." }, DURING);
  const disk = JSON.parse(readFileSync(path.join(DATA_DIR, "state.json"), "utf8"));
  assert.equal(disk.focusHeld.count, 2, "en disco, no en memoria");
  // Un proceso nuevo (como el server después de reiniciarse) con los mismos datos.
  const focusUrl = pathToFileURL(path.join(ROOT, "lib", "focus.mjs")).href;
  const script = `const { flushFocus } = await import(${JSON.stringify(focusUrl)});
const s = await flushFocus({ settings: {}, events: [], now: new Date("2026-11-26T16:01:00Z") });
process.stdout.write(JSON.stringify(s));`;
  const out = execFileSync(process.execPath, ["--input-type=module", "-e", script], { env: process.env, encoding: "utf8" });
  assert.equal(JSON.parse(out).title, "Mientras estabas en UX Meet: 2 avisos");
  assert.equal((await getState()).focusHeld, undefined);
});

test.after(() => { try { rmSync(process.env.ASISTENTE_DATA, { recursive: true, force: true }); } catch { /* en uso */ } });

// ----- 4.3: un bloque personal de foco cuenta como reunión -----
test("focusEvents: el calendario de Outlook más los bloques personales con focus: true, nada más", async () => {
  const { focusEvents } = await import("../lib/focus.mjs");
  const personal = { version: 1, events: [
    { id: "pe-f", title: "Foco", start: "2026-11-26T15:00:00Z", end: "2026-11-26T16:00:00Z", notes: "", focus: true },
    { id: "pe-g", title: "Gimnasio", start: "2026-11-26T15:00:00Z", end: "2026-11-26T16:00:00Z", notes: "" },
  ] };
  const evs = focusEvents([UX], personal);
  assert.deepEqual(evs.map((e) => e.id), ["ev-ux", "pe-f"]);
  assert.deepEqual(focusEvents(null, null), []);
  assert.deepEqual(focusEvents(undefined, personal).map((e) => e.id), ["pe-f"]);
});

test("gateNotice y flushFocus: durante un bloque personal de foco el aviso espera y sale al terminar", async () => {
  const { focusEvents } = await import("../lib/focus.mjs");
  await resetState();
  const personal = { version: 1, events: [{ id: "pe-f", title: "Foco", start: "2026-11-26T15:00:00Z", end: "2026-11-26T16:00:00Z", notes: "", focus: true }] };
  const events = focusEvents([], personal);
  assert.deepEqual(await gateNotice(groupMsg, { settings: S(), events, now: NOW }), [], "espera");
  assert.equal((await getState()).focusHeld.eventId, "pe-f");
  const sum = await flushFocus({ settings: S(), events, now: new Date("2026-11-26T16:01:00Z") });
  assert.equal(sum.title, "Mientras estabas en Foco: 1 aviso");
});
