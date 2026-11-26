import "./helpers/profile.mjs";
import { test } from "node:test";
import assert from "node:assert/strict";
import { calendarRange, buildCalendarDoc, buildInboxDoc, calendarPrompt, inboxPrompt, INBOX_SCHEMA } from "../lib/sync.mjs";
import { validateCalendar, validateInbox } from "../lib/validate.mjs";

const now = new Date("2026-11-18T15:00:00Z"); // miércoles 12:00 AR

test("calendarRange: lunes de esta semana a lunes en dos semanas, en hora Argentina", () => {
  assert.deepEqual(calendarRange(now), { start: "2026-11-16T03:00:00.000Z", end: "2026-11-30T03:00:00.000Z", monday: "2026-11-16" });
});

test("los prompts piden la herramienta exacta, el rango y no enviar nada", () => {
  const c = calendarPrompt(now);
  assert.match(c, /outlook_calendar_search/);
  assert.match(c, /2026-11-16T03:00:00.000Z/);
  assert.match(c, /"\*"/);
  assert.match(c, /oldest/);
  const i = inboxPrompt(now);
  assert.match(i, /chat_message_search/);
  assert.match(i, /read_resource/);
  assert.match(i, /mentions/);
  for (const p of [c, i]) assert.doesNotMatch(p, /[\u2013\u2014]/);
});

test("buildCalendarDoc arma un documento válido y normaliza campos faltantes", () => {
  const doc = buildCalendarDoc({ events: [{ id: "AAMk1", subject: " Daily ", start: "2026-11-18T18:30:00Z", end: "2026-11-18T18:45:00Z", isAllDay: false }] }, now);
  assert.equal(validateCalendar(doc).ok, true, validateCalendar(doc).errors.join("; "));
  assert.equal(doc.events[0].subject, "Daily");
  assert.equal(doc.events[0].teamsUrl, null);
  assert.equal(doc.source, "outlook");
  assert.equal(doc.syncedAt, now.toISOString());
});

test("buildCalendarDoc con fechas sin zona produce un documento inválido (y no se guarda)", () => {
  const doc = buildCalendarDoc({ events: [{ id: "x", subject: "y", start: "2026-11-18T15:30:00", end: "2026-11-18T16:00:00", isAllDay: false }] }, now);
  assert.equal(validateCalendar(doc).ok, false);
});

test("buildInboxDoc prefija ids, saca guiones largos y conserva lo manual", () => {
  const prev = { version: 1, items: [{ id: "manual-1", from: "Juan Perez", text: "Avisar", status: "pendiente", source: "manual" }] };
  const doc = buildInboxDoc({ items: [{ id: "123", from: "Sofia Ruiz", where: "Kiosko", date: "2026-11-16T15:00:00Z", text: "Pregunta \u2014 exchange", status: "pendiente", link: null, draft: "" }] }, prev, now);
  assert.equal(validateInbox(doc).ok, true, validateInbox(doc).errors.join("; "));
  assert.deepEqual(doc.items.map((i) => i.id).sort(), ["manual-1", "teams-123"]);
  assert.equal(doc.items.find((i) => i.id === "teams-123").text, "Pregunta, exchange");
});

test("2.1: el sync de menciones pide mail y tipo de chat, con search_people solo para los que no conoce", () => {
  const i = inboxPrompt(now, ["ana torres", "beto"]);
  assert.match(i, /select:\S*search_people/);
  assert.match(i, /chatType/);
  assert.match(i, /oneOnOne/);
  assert.match(i, /email/);
  assert.match(i, /ana torres, beto/, "lista los ya conocidos para no buscarlos de nuevo");
  assert.doesNotMatch(inboxPrompt(now), /Ya conocés/, "sin conocidos no hay lista");
  assert.doesNotMatch(i, /[\u2013\u2014]/);
  const props = INBOX_SCHEMA.properties.items.items.properties;
  assert.deepEqual(props.email, { type: ["string", "null"] });
  assert.deepEqual(props.chatType.enum, ["oneOnOne", "group", "channel"]);
});

test("2.1: buildInboxDoc guarda email y chatType; sin mail usa el de people.json", () => {
  const people = { version: 1, people: { "beto nunez": "beto@acme.example" } };
  const msg = (o) => ({ id: "1", from: "Ana Torres", where: "Ana Torres", date: "2026-11-18T14:00:00Z", text: "x", status: "pendiente", link: null, draft: "Dale", ...o });
  const doc = buildInboxDoc({ items: [
    msg({ id: "1", email: "ana@acme.example", chatType: "oneOnOne" }),
    msg({ id: "2", from: "Beto Núñez", email: null, chatType: "group" }),
    msg({ id: "3", from: "Caro", email: "no es mail", chatType: "otro" }),
  ] }, null, now, people);
  assert.equal(validateInbox(doc).ok, true, validateInbox(doc).errors.join("; "));
  const by = Object.fromEntries(doc.items.map((i) => [i.id, [i.email, i.chatType]]));
  assert.deepEqual(by, { "teams-1": ["ana@acme.example", "oneOnOne"], "teams-2": ["beto@acme.example", "group"], "teams-3": [null, null] });
});
