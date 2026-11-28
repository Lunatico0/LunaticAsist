import "./helpers/profile.mjs";
// Panel "Mi día" renovado (pestaña Hoy): helpers puros de hoy.js y el markup de app.js.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import * as H from "../public/hoy.js";
import * as T from "../lib/time.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const app = readFileSync(path.join(ROOT, "public", "app.js"), "utf8").replace(/\r\n/g, "\n");
const css = readFileSync(path.join(ROOT, "public", "app.css"), "utf8").replace(/\r\n/g, "\n");

function pick(name) {
  const m = new RegExp(`\\n(function ${name}\\(.*?\\n})\\n`, "s").exec(app);
  assert.ok(m, `public/app.js tiene ${name}`);
  return m[1];
}

const esc = (s) => String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/"/g, "&quot;");
const chip = (tone, label) => `<span class="lg-chip" data-tone="${tone}">${label}</span>`;
const icon = (n, s) => `<i data-icon="${n}${s ? "-" + s : ""}"></i>`;
const btn = (label, o = {}) => `<button type="button" class="lg-btn lg-btn-${o.variant || "glass"}" data-size="${o.size || ""}" ${o.attrs || ""}>${o.iconOnly ? "" : label}</button>`;

// ---------- planItemView ----------
test("planItemView: title explícito manda", () => {
  assert.deepEqual(H.planItemView({ title: "Hacer X", project: "Acme", detail: "Detalle", text: "ignorado" }), { title: "Hacer X", project: "Acme", detail: "Detalle" });
  assert.deepEqual(H.planItemView({ title: "Solo título", text: "x" }), { title: "Solo título", project: null, detail: null });
});

test("planItemView: proyecto al inicio, título y detalle partidos en ': '", () => {
  assert.deepEqual(H.planItemView({ text: "Peluqueria, investigación de notificaciones: sacar el chip" }), { title: "Investigación de notificaciones", project: "Peluqueria", detail: "Sacar el chip" });
});

test("planItemView: el proyecto puede traer paréntesis", () => {
  const v = H.planItemView({ text: "Kiosko (Acme): confirmar" });
  assert.equal(v.project, "Kiosko (Acme)");
  assert.equal(v.title, "Confirmar");
  assert.equal(v.detail, null);
});

test("planItemView: 'Sesión aparte Peluqueria: deploy' no tiene proyecto", () => {
  const v = H.planItemView({ text: "Sesión aparte Peluqueria: deploy" });
  assert.equal(v.project, null);
  assert.equal(v.title, "Sesión aparte Peluqueria");
  assert.equal(v.detail, "Deploy");
});

test("planItemView: texto corto sin ':' es solo título, sin punto final", () => {
  assert.deepEqual(H.planItemView({ text: "llamar al contador." }), { title: "Llamar al contador", project: null, detail: null });
});

test("planItemView: texto largo sin ':' se corta en el último espacio antes del 72 y el detalle es el texto entero", () => {
  const text = "revisar con calma todos los mails pendientes de la semana pasada y responder los que faltan antes del cierre";
  const v = H.planItemView({ text });
  assert.ok(v.title.endsWith("…"));
  assert.ok(v.title.length <= 73);
  assert.equal(v.title, "Revisar con calma todos los mails pendientes de la semana pasada y…");
  assert.equal(v.detail, "Revisar con calma todos los mails pendientes de la semana pasada y responder los que faltan antes del cierre");
});

// ---------- planPeek ----------
test("planPeek: 0, 1 y N pendientes", () => {
  const items = [{ text: "A: uno", done: true }, { text: "B: dos" }, { text: "C: tres" }];
  assert.equal(H.planPeek([{ text: "x", done: true }], "hoy"), "Todo el plan está hecho.");
  assert.equal(H.planPeek([], "hoy"), "Todo el plan está hecho.");
  assert.equal(H.planPeek([{ text: "Link de descarga" }], "mañana"), "1 tarea para mañana. La primera: Link de descarga.");
  assert.equal(H.planPeek(items, "el lunes"), "2 tareas para el lunes. La primera: Dos.");
});

// ---------- dayHeader ----------
const NOW = Date.parse("2026-11-28T12:00:00Z");
const ev = (o) => ({ startMs: NOW, endMs: NOW + 3600e3, title: "Reu", allDay: false, kind: "outlook", dayLabel: "sábado 28", time: "09:00", today: false, ...o });

test("dayHeader: libre con próxima reunión (ignora personales, todo el día y pasadas)", () => {
  const events = [
    ev({ startMs: NOW - 5 * 3600e3, endMs: NOW - 4 * 3600e3, title: "Pasada" }),
    ev({ startMs: NOW + 3600e3, title: "Personal", kind: "personal" }),
    ev({ startMs: NOW + 7200e3, title: "Todo el día", allDay: true }),
    ev({ startMs: NOW + 5 * 86400e3, title: "Tercera", dayLabel: "jueves 3", time: "10:00" }),
    ev({ startMs: NOW + 2 * 86400e3, title: "Project - Estudio Daily", dayLabel: "lunes 30", time: "16:00" }),
  ];
  assert.deepEqual(H.dayHeader({ mode: "libre", nowMs: NOW, events }), { chip: "Día libre", tone: "neutral", sub: "Próxima reunión: lunes 30 · 16:00 · Project - Estudio Daily" });
});

test("dayHeader: libre sin ninguna", () => {
  assert.deepEqual(H.dayHeader({ mode: "libre", nowMs: NOW, events: [] }), { chip: "Día libre", tone: "neutral", sub: "Sin reuniones en los próximos días" });
});

test("dayHeader: laboral cuenta las que quedan hoy (la actual sí, la pasada y la personal no)", () => {
  const pasada = ev({ today: true, startMs: NOW - 3 * 3600e3, endMs: NOW - 2 * 3600e3 });
  const actual = ev({ today: true, startMs: NOW - 600e3, endMs: NOW + 3000e3 });
  const luego = ev({ today: true, startMs: NOW + 7200e3, endMs: NOW + 9000e3 });
  const pers = ev({ today: true, kind: "personal", startMs: NOW + 3600e3, endMs: NOW + 4000e3 });
  const manana = ev({ today: false, startMs: NOW + 86400e3, endMs: NOW + 90000e3 });
  const sub = (events) => H.dayHeader({ mode: "laboral", nowMs: NOW, events });
  assert.deepEqual(sub([pasada, pers, manana]), { chip: "Laboral", tone: "brand", sub: "No quedan reuniones hoy" });
  assert.equal(sub([pasada, actual, pers]).sub, "Queda 1 reunión hoy");
  assert.equal(sub([pasada, actual, luego, pers, manana]).sub, "Quedan 2 reuniones hoy");
});

// ---------- isLongNote ----------
test("isLongNote: corte a 2 líneas (80 caracteres o más de 2 líneas)", () => {
  assert.equal(H.isLongNote("x".repeat(80)), false);
  assert.equal(H.isLongNote("x".repeat(81)), true);
  assert.equal(H.isLongNote("a\nb"), false);
  assert.equal(H.isLongNote("a\nb\nc"), true);
});

// ---------- render: planHtml ----------
function renderPlan({ planOpen = null, planItem = null, mode = "laboral", items } = {}) {
  const S = { plan: { days: { "2026-11-28": items } }, hoy: { planOpen, planItem }, calendar: { events: [] }, settings: {} };
  const TT = { ...T, localDateKey: () => "2026-11-28" };
  const stubs = { S, T: TT, H, esc, chip, icon, btn, describePrep: () => "Prep 09:00", computePrep: () => ({}), todayStatus: () => ({ mode }) };
  const names = Object.keys(stubs);
  return new Function(...names, `${pick("planHtml")}\nreturn planHtml();`)(...names.map((n) => stubs[n]));
}
const ITEMS = [
  { id: "a", text: "Peluqueria, investigación de notificaciones: sacar el chip" },
  { id: "b", text: "Llamar al contador", done: true },
  { id: "c", text: "Reunión", meetingRef: { subject: "Daily" } },
];

test("planHtml: abierto (laboral por defecto) con checkbox, detalle solo si hay y Anticipación", () => {
  const html = renderPlan({ items: ITEMS });
  assert.match(html, /<button type="button" class="plan-sh" data-plan-toggle aria-expanded="true" aria-controls="plan-items">/);
  assert.match(html, /1\/3/);
  assert.match(html, /<div class="plan-bar" aria-hidden="true"><i style="width:33%"><\/i><\/div>/);
  assert.match(html, /<div class="plan-items" id="plan-items">/);
  assert.match(html, /class="plan-cb" role="checkbox" aria-checked="false" aria-label="Investigación de notificaciones" data-plan="2026-11-28\|a"/);
  assert.match(html, /class="plan-cb" role="checkbox" aria-checked="true"[^>]*data-plan="2026-11-28\|b"/);
  assert.match(html, /data-done="true"/);
  assert.match(html, /<button type="button" class="plan-itx" data-plan-open="2026-11-28\|a" aria-expanded="false">/);
  assert.doesNotMatch(html, /data-plan-open="2026-11-28\|b"/);
  assert.match(html, /<div class="plan-itx">/);
  assert.match(html, /Ver detalle/);
  assert.doesNotMatch(html, /plan-peek/);
  assert.match(html, /data-lead="2026-11-28\|c"/);
  assert.doesNotMatch(html, /data-lead="2026-11-28\|a"/);
  assert.match(html, /Prep 09:00/);
  assert.match(html, /data-tone="neutral">Peluqueria</);
});

test("planHtml: el ítem abierto muestra su detalle y se marca aria-expanded", () => {
  const html = renderPlan({ items: ITEMS, planItem: "a" });
  assert.match(html, /data-plan-open="2026-11-28\|a" aria-expanded="true"/);
  assert.match(html, /<span class="plan-itd">Sacar el chip<\/span>/);
  assert.doesNotMatch(html, /Ver detalle/);
});

test("planHtml: cerrado muestra el peek y no la lista", () => {
  const html = renderPlan({ items: ITEMS, planOpen: false });
  assert.match(html, /aria-expanded="false"/);
  assert.match(html, /<p class="xs muted plan-peek">2 tareas para hoy\. La primera: Investigación de notificaciones\.<\/p>/);
  assert.doesNotMatch(html, /class="plan-items"/);
  assert.doesNotMatch(html, /data-plan="/);
});

test("planHtml: en día libre arranca cerrado salvo que lo abras", () => {
  assert.match(renderPlan({ items: ITEMS, mode: "libre" }), /aria-expanded="false"/);
  assert.match(renderPlan({ items: ITEMS, mode: "libre", planOpen: true }), /aria-expanded="true"/);
});

// ---------- render: timelineHtml (sección Hoy) ----------
function renderHoy({ events = [], mode = "laboral", closeTime = "19:00" } = {}) {
  const S = { settings: { closeTime } };
  const now = new Date();
  const stubs = { S, T, H, esc, chip, icon, btn, todayEvents: () => events, todayStatus: () => ({ mode }) };
  const names = Object.keys(stubs);
  return { now, html: new Function(...names, `${pick("timelineHtml")}\nreturn timelineHtml();`)(...names.map((n) => stubs[n])) };
}

test("timelineHtml: libre sin eventos muestra el vacío con el botón y sin cierre", () => {
  const { html } = renderHoy({ mode: "libre" });
  assert.match(html, /<section aria-labelledby="h-day-hoy"><p class="eyebrow" id="h-day-hoy">Hoy<\/p>/);
  assert.match(html, /<div class="day-empty">/);
  assert.match(html, /data-icon="moon-16"/);
  assert.match(html, /Sin reuniones ni eventos\. Es día libre: hoy no hay cierre\./);
  assert.match(html, /\+ Evento personal/);
  assert.match(html, /data-day-add-ev/);
  assert.doesNotMatch(html, /closerow/);
});

test("timelineHtml: laboral sin eventos dice 'Sin reuniones hoy.' sin botón, con el cierre", () => {
  const { html } = renderHoy({});
  assert.match(html, /Sin reuniones hoy\./);
  assert.doesNotMatch(html, /data-day-add-ev/);
  assert.match(html, /<div class="closerow">/);
});

test("timelineHtml: laboral con eventos, fila actual con 'Ahora · hasta' y closerow al final sin fila de cierre", () => {
  const n = Date.now();
  const cur = { id: "e1", subject: "UX Meet", start: new Date(n - 600e3).toISOString(), end: new Date(n + 3000e3).toISOString(), isAllDay: false, organizer: { name: "Ana" } };
  const later = { id: "e2", subject: "Daily", start: new Date(n + 7200e3).toISOString(), end: new Date(n + 9000e3).toISOString(), isAllDay: false, organizer: { name: "Beto" } };
  const { html } = renderHoy({ events: [cur, later] });
  const hasta = T.localTime(new Date(cur.end));
  assert.match(html, new RegExp(`Ahora · hasta las ${hasta}`));
  assert.match(html, /data-state="current"[^>]*data-ev="e1"/);
  assert.match(html, />Beto</);
  assert.doesNotMatch(html, /data-kind="closing"/);
  assert.match(html, /<div class="closerow">[^]*19:00 · Cierre del día[^]*<button type="button" class="more" data-closing-open>Ver<\/button><\/div>/);
  assert.match(html, /data-icon="power-16"/);
  assert.ok(html.lastIndexOf("closerow") > html.lastIndexOf("data-ev="));
});

test("timelineHtml: libre con eventos no lleva closerow", () => {
  const n = Date.now();
  const e = { id: "p1", kind: "personal", subject: "Gimnasio", start: new Date(n + 3600e3).toISOString(), end: new Date(n + 7200e3).toISOString(), isAllDay: false, notes: "" };
  const { html } = renderHoy({ events: [e], mode: "libre" });
  assert.match(html, /data-ev="p1"/);
  assert.doesNotMatch(html, /closerow/);
  assert.doesNotMatch(html, /day-empty/);
});

// ---------- render: notesHtml ----------
const LONG = "Peluqueria: el detalle de una cita con garantía de tarjeta dice 'Pay at the salon' y no muestra la tarjeta retenida.";
function renderNotes(notes, open = new Set()) {
  const NOTES = { visibleNotes: (d) => d.notes, noteAgeLabel: () => "desde ayer" };
  const S = { notes: { notes }, hoy: { noteFull: open } };
  const stubs = { NOTES, S, esc, chip, H, btn };
  const names = Object.keys(stubs);
  return new Function(...names, `${pick("notesHtml")}\nreturn notesHtml();`)(...names.map((n) => stubs[n]));
}

test("notesHtml: contador sin las hechas, note-meta con proyecto, edad y Ver más solo en la larga", () => {
  const html = renderNotes([{ id: "n1", text: LONG, project: "Peluqueria" }, { id: "n2", text: "Corta" }, { id: "n3", text: "Hecha", doneAt: "2026-11-28T10:00:00Z" }]);
  assert.match(html, /<section[^>]*aria-labelledby="h-day-mej"/);
  assert.match(html, /<span class="count" aria-label="2 notas">2<\/span>/);
  assert.match(html, /class="note-meta"/);
  assert.match(html, /data-tone="brand">Peluqueria</);
  assert.match(html, /desde ayer/);
  assert.match(html, /Hecha hoy/);
  assert.match(html, /data-note-full="n1" aria-expanded="false" aria-controls="note-t-n1">Ver más<\/button>/);
  assert.match(html, /data-note-full="n2" aria-expanded="false" aria-controls="note-t-n2">Ver más<\/button>/);
  assert.doesNotMatch(html, /data-note-full="n3"/);
  assert.match(html, /id="note-t-n1" data-clamp="true"/);
});

test("notesHtml: abierta dice Menos", () => {
  const html = renderNotes([{ id: "n1", text: LONG }], new Set(["n1"]));
  assert.match(html, /data-note-full="n1" aria-expanded="true" aria-controls="note-t-n1">Menos<\/button>/);
  assert.doesNotMatch(html, /data-clamp/);
});

// ---------- app.js: cableado ----------
test("app.js: handlers del plan y del evento personal, estado nuevo y foco de paintDay", () => {
  assert.match(app, /closest\("\[data-plan-toggle\]"\)/);
  assert.match(app, /closest\("\[data-plan-open\]"\)/);
  assert.match(app, /closest\("\[data-day-add-ev\]"\)/);
  assert.match(app, /planOpen: null/);
  assert.match(app, /planItem: null/);
  const pd = pick("paintDay");
  for (const a of ["data-plan-toggle", "data-plan-open", "data-day-add-ev"]) assert.ok(pd.includes(`"${a}"`), `paintDay devuelve el foco a ${a}`);
  for (const a of ["data-note-propose", "data-note-done"]) assert.ok(pd.includes(`"${a}"`), `paintDay devuelve el foco a ${a}`);
  assert.match(pd, /dayHeadHtml\(title\)/);
  assert.match(pd, /dayHeadHtml\(title, btn\("Cerrar"[^)]*data-day-close/);
  assert.match(pick("dayHeadHtml"), /<div class="day-head">[^]*<h2 class="ptitle" id="t-day">[^]*<p class="xs muted day-sub">/);
  assert.doesNotMatch(app, /function closingHtml/);
  assert.doesNotMatch(pd, /closingHtml/);
  assert.match(app, /function todayStatus\(/);
});

test("app.js: el orden de Mi día es Hoy, Plan, Mejoras, repaso", () => {
  assert.match(pick("paintDay"), /timelineHtml\(\)\}\$\{planHtml\(\)\}\$\{notesHtml\(\)\}\$\{weeklyHtml\(\)\}/);
});

test("css: encabezado, scroll con máscara y clases nuevas del plan", () => {
  assert.match(css, /\.day-head \{[^}]*padding: 16px 16px 12px;[^}]*border-bottom: 1px solid var\(--glass-edge\)/);
  assert.match(css, /\.day-scroll \{[^}]*padding: 14px 12px 28px;[^}]*gap: 18px;[^}]*mask-image: linear-gradient\(to bottom, #000 calc\(100% - 28px\), transparent\)/);
  for (const c of [".day-empty", ".closerow", ".plan-sh", ".plan-bar", ".plan-items", ".plan-it", ".plan-cb", ".plan-itx", ".plan-itt", ".plan-itd", ".plan-tags"]) {
    assert.ok(css.includes(`${c} {`) || css.includes(`${c},`) || css.includes(`${c}[`), `app.css define ${c}`);
  }
  assert.match(css, /\.plan-sh\[aria-expanded="true"\] \.plan-chev \{[^}]*rotate\(180deg\)/);
  assert.match(css, /\.qlist \{[^}]*padding: 0 var\(--space-3\) 24px;[^}]*mask-image: linear-gradient\(to bottom, #000 calc\(100% - 24px\), transparent\)/);
});
