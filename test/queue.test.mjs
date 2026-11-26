import "./helpers/profile.mjs";
// Cola "Te necesitan" (data/queue.json): lógica pura de lib/queue.mjs.
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  EMPTY_QUEUE, QUEUE_KINDS, QUEUE_STATUSES, normalizeQueueItem, addQueueItem, resolveQueueItem, discardQueueItem, openItems, closeDay, validateQueue,
  reopenQueueItem, repliesWithoutItem,
} from "../lib/queue.mjs";
import { replyKey } from "../lib/agentinbox.mjs";

const now = new Date("2026-11-25T15:00:00Z");
const later = (min) => new Date(now.getTime() + min * 60000);
const reply = (extra = {}) => ({ from: "acme-api", project: "Acme", inReplyTo: null, text: "¿Migro la tabla hoy?", ...extra });

test("normalizeQueueItem: kind info por default, campos ordenados y clave del inbox", () => {
  const it = normalizeQueueItem(reply(), { id: "q-1", now });
  assert.deepEqual(it, {
    id: "q-1", kind: "info", status: "open", from: "acme-api", project: "Acme", inReplyTo: null,
    title: null, detail: null, text: "¿Migro la tabla hoy?", options: [], estimateUsd: null,
    key: replyKey("acme-api", "¿Migro la tabla hoy?"), createdAt: now.toISOString(), updatedAt: now.toISOString(),
    resolvedAt: null, resolution: null, movedTo: null,
  });
  assert.deepEqual(QUEUE_KINDS, ["question", "decision", "info", "teams", "cold", "followup", "planner", "github", "stuck"]);
  assert.deepEqual(QUEUE_STATUSES, ["open", "resolved", "moved", "discarded"]);
  assert.deepEqual(EMPTY_QUEUE, { version: 1, items: [] });
});

test("normalizeQueueItem: cold necesita el estimado en US$ y valida lo mismo que agent-reply", () => {
  const c = normalizeQueueItem(reply({ kind: "cold", estimateUsd: 0.42 }), { id: "q-2", now });
  assert.equal(c.kind, "cold");
  assert.equal(c.estimateUsd, 0.42);
  assert.throws(() => normalizeQueueItem(reply({ kind: "cold" }), { id: "q-3", now }), /estimateUsd/);
  assert.throws(() => normalizeQueueItem(reply({ kind: "cold", estimateUsd: -1 }), { id: "q-3", now }), /estimateUsd/);
  assert.throws(() => normalizeQueueItem(reply({ kind: "info", estimateUsd: 1 }), { id: "q-3", now }), /estimateUsd/);
  assert.throws(() => normalizeQueueItem(reply({ kind: "urgente" }), { id: "q-3", now }), /kind/);
  assert.throws(() => normalizeQueueItem(reply({ text: "" }), { id: "q-3", now }), /text/);
  assert.throws(() => normalizeQueueItem(reply({ from: "" }), { id: "q-3", now }), /from/);
  assert.throws(() => normalizeQueueItem(reply({ options: [{ label: "x", action: { type: "open", url: "http://a" } }] }), { id: "q-3", now }), /https/);
  assert.throws(() => normalizeQueueItem(reply(), { now }), /id/);
});

test("addQueueItem: deduplica con la misma clave y ventana que isDuplicateReply", () => {
  const a = normalizeQueueItem(reply(), { id: "q-1", now });
  const r1 = addQueueItem(EMPTY_QUEUE, a, now);
  assert.equal(r1.duplicate, false);
  assert.deepEqual(r1.queue.items.map((i) => i.id), ["q-1"]);
  const again = normalizeQueueItem(reply({ text: "¿Migro  la tabla hoy?" }), { id: "q-2", now: later(10) });
  const r2 = addQueueItem(r1.queue, again, later(10));
  assert.equal(r2.duplicate, true, "espacios de más no cuentan");
  assert.equal(r2.queue, r1.queue, "no cambia la cola");
  const r3 = addQueueItem(r1.queue, normalizeQueueItem(reply(), { id: "q-3", now: later(40) }), later(40));
  assert.equal(r3.duplicate, false, "pasados 30 minutos es otra");
  const other = addQueueItem(r1.queue, normalizeQueueItem(reply({ from: "kiosko-web" }), { id: "q-4", now }), now);
  assert.equal(other.duplicate, false, "otro remitente");
  assert.throws(() => addQueueItem(r3.queue, { ...a, id: "q-3" }, later(90)), /repetido/);
});

test("addQueueItem: una fría nueva no choca con la vieja si cubre otra respuesta (mismo estimado)", () => {
  const cold = (id, detail, at) => normalizeQueueItem(reply({ kind: "cold", estimateUsd: 3.5, text: "Llegó con la conversación fría.", detail }), { id, now: at });
  let q = addQueueItem(EMPTY_QUEUE, cold("q-1", "Deploy de Kiosko listo.", now), now).queue;
  q = discardQueueItem(q, "q-1", later(1));
  const otra = addQueueItem(q, cold("q-2", "Terminé la migración de Acme.", later(5)), later(5));
  assert.equal(otra.duplicate, false, "otra respuesta: tarjeta nueva aunque el texto del estimado sea igual");
  assert.deepEqual(openItems(otra.queue).map((i) => i.id), ["q-2"]);
  const misma = addQueueItem(q, cold("q-3", "Deploy de Kiosko listo.", later(5)), later(5));
  assert.equal(misma.duplicate, true, "la misma respuesta sigue siendo duplicado");
});

const decision = () => normalizeQueueItem(reply({
  kind: "decision",
  options: [
    { label: "Anotar", action: { type: "note.add", text: "Migrar Acme", project: "Acme" } },
    { label: "Copiar", action: { type: "copy", text: "dale" } },
    { label: "Responder", action: { type: "teams-reply", text: "Hola Ana", url: "https://teams.example.com/l/1" } },
  ],
}), { id: "q-1", now });

test("resolveQueueItem: marca resuelto y devuelve el efecto local o de UI, sin tocar la sesión", () => {
  const q = addQueueItem(EMPTY_QUEUE, decision(), now).queue;
  const local = resolveQueueItem(q, "q-1", 0, later(5));
  assert.deepEqual(local.effect, { kind: "local", action: { type: "note.add", text: "Migrar Acme", project: "Acme" } });
  const it = local.queue.items[0];
  assert.equal(it.status, "resolved");
  assert.equal(it.resolvedAt, later(5).toISOString());
  assert.deepEqual(it.resolution, { option: 0, label: "Anotar" });
  assert.equal(q.items[0].status, "open", "no muta la original");
  assert.deepEqual(resolveQueueItem(q, "q-1", 1, now).effect, { kind: "ui", action: { type: "copy", text: "dale" } });
  const tr = resolveQueueItem(q, "q-1", 2, now);
  assert.deepEqual(tr.effect, { kind: "ui", action: { type: "teams-reply", text: "Hola Ana", url: "https://teams.example.com/l/1" } });
  assert.equal(tr.queue.items[0].status, "resolved", "teams-reply deja el ítem respondido");
  // Sin opción: se da por visto.
  const seen = resolveQueueItem(q, "q-1", null, now);
  assert.equal(seen.effect, null);
  assert.deepEqual(seen.queue.items[0].resolution, { option: null, label: null });
  assert.throws(() => resolveQueueItem(q, "q-1", 3, now), /opción/);
  assert.throws(() => resolveQueueItem(q, "q-1", 1.5, now), /opción/);
  assert.throws(() => resolveQueueItem(q, "nada", 0, now), /No existe/);
  assert.throws(() => resolveQueueItem(local.queue, "q-1", 0, now), /abierto/);
});

test("discardQueueItem descarta un ítem abierto", () => {
  const q = addQueueItem(EMPTY_QUEUE, decision(), now).queue;
  const d = discardQueueItem(q, "q-1", later(1));
  assert.equal(d.items[0].status, "discarded");
  assert.equal(d.items[0].updatedAt, later(1).toISOString());
  assert.throws(() => discardQueueItem(d, "q-1", now), /abierto/);
});

test("openItems: solo los abiertos, el más viejo primero", () => {
  let q = EMPTY_QUEUE;
  q = addQueueItem(q, normalizeQueueItem(reply({ text: "segundo" }), { id: "q-2", now: later(5) }), later(5)).queue;
  q = addQueueItem(q, normalizeQueueItem(reply({ text: "primero" }), { id: "q-1", now }), now).queue;
  q = addQueueItem(q, normalizeQueueItem(reply({ text: "tercero" }), { id: "q-3", now: later(9) }), later(9)).queue;
  q = discardQueueItem(q, "q-3", later(10));
  assert.deepEqual(openItems(q).map((i) => i.id), ["q-1", "q-2"]);
  assert.deepEqual(openItems(null), []);
});

test("closeDay: cada abierto pasa a mañana o se descarta; teams a mañana devuelve un plan.add", () => {
  let q = EMPTY_QUEUE;
  q = addQueueItem(q, normalizeQueueItem(reply({ text: "info" }), { id: "q-1", now }), now).queue;
  q = addQueueItem(q, normalizeQueueItem(reply({ from: "kiosko-web", kind: "teams", title: "Contestarle a Juan Perez", text: "Juan Perez pregunta por el deploy" }), { id: "q-2", now }), now).queue;
  q = addQueueItem(q, normalizeQueueItem(reply({ from: "kiosko-web", kind: "teams", text: "Ana Torres pide el link" }), { id: "q-3", now }), now).queue;
  q = addQueueItem(q, normalizeQueueItem(reply({ text: "ya resuelto" }), { id: "q-4", now }), now).queue;
  q = resolveQueueItem(q, "q-4", null, now).queue;
  const r = closeDay(q, { "q-1": "move", "q-2": "move", "q-3": "discard" }, "2026-11-26", later(60));
  const by = Object.fromEntries(r.queue.items.map((i) => [i.id, i]));
  assert.equal(by["q-1"].status, "moved");
  assert.equal(by["q-1"].movedTo, "2026-11-26");
  assert.equal(by["q-2"].status, "moved");
  assert.equal(by["q-3"].status, "discarded");
  assert.equal(by["q-4"].status, "resolved", "lo cerrado no cambia");
  assert.deepEqual(r.planActions, [{ type: "plan.add", date: "2026-11-26", text: "Contestarle a Juan Perez" }]);
  assert.deepEqual(openItems(r.queue), [], "la cola arranca limpia");
  // Teams sin title: usa el texto, recortado.
  const long = addQueueItem(EMPTY_QUEUE, normalizeQueueItem(reply({ kind: "teams", text: "x".repeat(400) }), { id: "q-9", now }), now).queue;
  const t = closeDay(long, { "q-9": "move" }, "2026-11-26", now).planActions[0].text;
  assert.ok(t.length <= 200 && t.endsWith("..."));
});

test("closeDay: exige una decisión válida para cada abierto", () => {
  let q = addQueueItem(EMPTY_QUEUE, normalizeQueueItem(reply({ text: "a" }), { id: "q-1", now }), now).queue;
  q = addQueueItem(q, normalizeQueueItem(reply({ text: "b" }), { id: "q-2", now }), now).queue;
  assert.throws(() => closeDay(q, { "q-1": "move" }, "2026-11-26", now), /q-2/);
  assert.throws(() => closeDay(q, { "q-1": "move", "q-2": "guardar" }, "2026-11-26", now), /guardar/);
  assert.throws(() => closeDay(q, { "q-1": "move", "q-2": "move", "q-7": "move" }, "2026-11-26", now), /q-7/);
  assert.throws(() => closeDay(q, { "q-1": "move", "q-2": "move" }, "mañana", now), /AAAA-MM-DD/);
  assert.deepEqual(closeDay(EMPTY_QUEUE, {}, "2026-11-26", now), { queue: EMPTY_QUEUE, planActions: [] });
});

test("openItems con today: lo movido (no teams) reaparece abierto el día al que pasó", () => {
  let q = EMPTY_QUEUE;
  q = addQueueItem(q, normalizeQueueItem(reply({ text: "info" }), { id: "q-1", now }), now).queue;
  q = addQueueItem(q, normalizeQueueItem(reply({ from: "kiosko-web", kind: "teams", text: "Ana Torres pide el link" }), { id: "q-2", now }), now).queue;
  q = closeDay(q, { "q-1": "move", "q-2": "move" }, "2026-11-26", now).queue;
  assert.deepEqual(openItems(q, "2026-11-25").map((i) => i.id), [], "hoy ya no está");
  assert.deepEqual(openItems(q, "2026-11-26").map((i) => i.id), ["q-1"], "mañana reaparece; el de teams pasó al plan");
  assert.deepEqual(openItems(q, "2026-11-28").map((i) => i.id), ["q-1"], "y sigue si no se tocó");
  assert.deepEqual(openItems(q).map((i) => i.id), [], "sin today, solo los open");
  // Al otro día (now de mañana) se puede resolver, descartar o volver a pasar.
  const tomorrow = new Date("2026-11-26T15:00:00Z");
  assert.equal(resolveQueueItem(q, "q-1", null, tomorrow).queue.items[0].status, "resolved");
  assert.equal(discardQueueItem(q, "q-1", tomorrow).items[0].status, "discarded");
  assert.throws(() => discardQueueItem(q, "q-1", now), /abierto/, "hoy todavía no");
  assert.throws(() => discardQueueItem(q, "q-2", tomorrow), /abierto/, "el de teams no reaparece");
  const again = closeDay(q, { "q-1": "move" }, "2026-11-27", tomorrow);
  assert.equal(again.queue.items[0].movedTo, "2026-11-27");
  assert.throws(() => closeDay(q, {}, "2026-11-27", tomorrow), /q-1/, "el que reapareció también necesita decisión");
});

test("reopenQueueItem: un resuelto vuelve a quedar abierto, mismo id y sin resolución", () => {
  let q = addQueueItem(EMPTY_QUEUE, normalizeQueueItem(reply({ kind: "cold", estimateUsd: 3.5 }), { id: "q-1", now }), now).queue;
  q = resolveQueueItem(q, "q-1", null, later(1)).queue;
  const r = reopenQueueItem(q, "q-1", later(2));
  const it = r.items[0];
  assert.equal(it.id, "q-1");
  assert.equal(it.status, "open");
  assert.equal(it.resolution, null);
  assert.equal(it.resolvedAt, null);
  assert.equal(it.updatedAt, later(2).toISOString());
  assert.equal(it.createdAt, now.toISOString(), "conserva cuándo nació");
  assert.equal(q.items[0].status, "resolved", "no muta la original");
  assert.deepEqual(openItems(r).map((i) => i.id), ["q-1"]);
  assert.throws(() => reopenQueueItem(r, "q-1", now), /resuelto/, "uno abierto no se reabre");
  assert.throws(() => reopenQueueItem(discardQueueItem(r, "q-1", now), "q-1", now), /resuelto/, "uno descartado tampoco");
  assert.throws(() => reopenQueueItem(q, "nada", now), /No existe/);
});

test("repliesWithoutItem: las respuestas pendientes que no tienen su ítem abierto en la cola", () => {
  const pending = [
    { id: "m-1", role: "agent", from: "acme-api", content: "¿Migro la tabla hoy?" },
    { id: "m-2", role: "agent", from: "kiosko-web", content: "Deploy de Kiosko listo." },
  ];
  let q = addQueueItem(EMPTY_QUEUE, { ...normalizeQueueItem(reply({ kind: "question" }), { id: "q-1", now }), convId: "c-1" }, now).queue;
  assert.deepEqual(repliesWithoutItem(q, "c-1", pending, "2026-11-25").map((m) => m.id), ["m-2"], "la pregunta ya tiene su ítem");
  assert.deepEqual(repliesWithoutItem(q, "c-1", pending.slice(0, 1), "2026-11-25"), [], "todas cubiertas: nada");
  assert.deepEqual(repliesWithoutItem(q, "c-2", pending, "2026-11-25").map((m) => m.id), ["m-1", "m-2"], "otra conversación no cuenta");
  // Una fría abierta no cuenta como el ítem de la respuesta: la fría se arma justamente para ella.
  const cold = addQueueItem(EMPTY_QUEUE, { ...normalizeQueueItem(reply({ kind: "cold", estimateUsd: 3.5 }), { id: "q-2", now }), convId: "c-1" }, now).queue;
  assert.deepEqual(repliesWithoutItem(cold, "c-1", pending, "2026-11-25").map((m) => m.id), ["m-1", "m-2"]);
  // Resuelta la pregunta, la respuesta vuelve a estar suelta.
  q = resolveQueueItem(q, "q-1", null, now).queue;
  assert.deepEqual(repliesWithoutItem(q, "c-1", pending, "2026-11-25").map((m) => m.id), ["m-1", "m-2"]);
  assert.deepEqual(repliesWithoutItem(null, "c-1", pending, "2026-11-25").map((m) => m.id), ["m-1", "m-2"]);
});

test("validateQueue valida el documento entero", () => {
  const q = addQueueItem(EMPTY_QUEUE, decision(), now).queue;
  assert.equal(validateQueue(q).ok, true, validateQueue(q).errors.join(" "));
  assert.equal(validateQueue({ version: 1, items: [q.items[0], q.items[0]] }).ok, false, "ids repetidos");
  assert.equal(validateQueue({ version: 1, items: [{ ...q.items[0], status: "rara" }] }).ok, false);
  assert.equal(validateQueue({ version: 1, items: [{ ...q.items[0], kind: "rara" }] }).ok, false);
  assert.equal(validateQueue({ version: 2, items: [] }).ok, false);
  assert.equal(validateQueue(null).ok, false);
});
