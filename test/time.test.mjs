import "./helpers/profile.mjs";
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  TZ, localDateKey, localTime, zonedToUtc, addDays, weekdayOf, weekStart,
  weekDays, monthGrid, groupEventsByDay, nextEvent, formatCountdown,
} from "../lib/time.mjs";

test("localDateKey y localTime convierten de UTC a Buenos Aires (UTC-3)", () => {
  const d = new Date("2026-11-18T17:30:00Z");
  assert.equal(TZ, "America/Argentina/Buenos_Aires");
  assert.equal(localDateKey(d), "2026-11-18");
  assert.equal(localTime(d), "14:30");
});

test("un evento de las 01:00 UTC cae el día anterior en Argentina", () => {
  const d = new Date("2026-11-19T01:00:00Z");
  assert.equal(localDateKey(d), "2026-11-18");
  assert.equal(localTime(d), "22:00");
});

test("zonedToUtc es la inversa de la conversión local", () => {
  const d = zonedToUtc("2026-11-18", "08:00");
  assert.equal(d.toISOString(), "2026-11-18T11:00:00.000Z");
});

test("addDays, weekdayOf y weekStart (lunes) sobre claves de fecha", () => {
  assert.equal(addDays("2026-11-30", 1), "2026-12-01");
  assert.equal(addDays("2026-01-01", -1), "2025-12-31");
  assert.equal(weekdayOf("2026-11-17"), 2); // martes
  assert.equal(weekdayOf("2026-11-22"), 0); // domingo
  assert.equal(weekStart("2026-11-22"), "2026-11-16");
  assert.equal(weekStart("2026-11-16"), "2026-11-16");
  assert.deepEqual(weekDays("2026-11-18"), [
    "2026-11-16", "2026-11-17", "2026-11-18", "2026-11-19", "2026-11-20", "2026-11-21", "2026-11-22",
  ]);
});

test("monthGrid arma 6 semanas que empiezan en lunes", () => {
  const g = monthGrid("2026-11-17");
  assert.equal(g.length, 42);
  assert.equal(g[0], "2026-10-26");
  assert.equal(g[41], "2026-12-06");
});

test("groupEventsByDay agrupa por día local y ordena por inicio", () => {
  const events = [
    { id: "b", subject: "Daily", start: "2026-11-17T19:30:00Z", end: "2026-11-17T19:45:00Z" },
    { id: "a", subject: "Testing", start: "2026-11-17T14:00:00Z", end: "2026-11-17T14:30:00Z" },
    { id: "c", subject: "Tarde", start: "2026-11-18T01:00:00Z", end: "2026-11-18T01:30:00Z" },
  ];
  const g = groupEventsByDay(events);
  assert.deepEqual(g.get("2026-11-17").map((e) => e.id), ["a", "b", "c"]);
  assert.equal(g.has("2026-11-18"), false);
});

test("groupEventsByDay reparte un evento de todo el día de varios días", () => {
  const events = [{ id: "v", subject: "Viaje", isAllDay: true, start: "2026-11-19T00:00:00Z", end: "2026-11-21T00:00:00Z" }];
  const g = groupEventsByDay(events);
  assert.deepEqual([...g.keys()], ["2026-11-19", "2026-11-20"]);
});

test("groupEventsByDay ignora eventos cancelados y sin fecha válida", () => {
  const g = groupEventsByDay([
    { id: "x", isCancelled: true, start: "2026-11-17T14:00:00Z", end: "2026-11-17T15:00:00Z" },
    { id: "y", start: "nada", end: "nada" },
  ]);
  assert.equal(g.size, 0);
});

test("nextEvent devuelve el próximo no terminado y si está en curso", () => {
  const events = [
    { id: "a", start: "2026-11-17T14:00:00Z", end: "2026-11-17T14:30:00Z" },
    { id: "b", start: "2026-11-17T19:00:00Z", end: "2026-11-17T19:15:00Z" },
  ];
  const now = new Date("2026-11-17T14:10:00Z");
  assert.deepEqual(nextEvent(events, now), { event: events[0], ongoing: true });
  assert.deepEqual(nextEvent(events, new Date("2026-11-17T15:00:00Z")), { event: events[1], ongoing: false });
  assert.equal(nextEvent(events, new Date("2026-11-17T20:00:00Z")), null);
});

test("formatCountdown en español corto", () => {
  assert.equal(formatCountdown(45 * 1000), "menos de 1 min");
  assert.equal(formatCountdown(5 * 60000), "5 min");
  assert.equal(formatCountdown(125 * 60000), "2 h 5 min");
  assert.equal(formatCountdown(2 * 60 * 60000), "2 h");
});
