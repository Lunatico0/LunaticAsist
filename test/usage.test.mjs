import "./helpers/profile.mjs";
import { test } from "node:test";
import assert from "node:assert/strict";
import { parseRateLimitEvent, mergeUsage, usageLevel, usageView, weeklyAlertKey } from "../lib/usage.mjs";

// Evento real del stream de claude -p (CLI 2.1.280, 18/11 10:05 AR).
const REAL = {
  type: "rate_limit_event",
  rate_limit_info: {
    status: "allowed", resetsAt: 1795022400, rateLimitType: "five_hour", overageStatus: "rejected", overageResetsAt: 1796083200,
    overageDisabledReason: "org_level_disabled_until", isUsingOverage: false,
    unifiedWindows: { five_hour: { utilization: 0.21, resetsAt: 1795022400 }, seven_day: { utilization: 0.03, resetsAt: 1795590000 } },
  },
  uuid: "247ae68e", session_id: "4d0d17f5",
};

test("parseRateLimitEvent: separa las ventanas, utilization es fracción, resetsAt en segundos", () => {
  assert.deepEqual(parseRateLimitEvent(REAL), {
    status: "allowed",
    windows: {
      five_hour: { pct: 21, resetsAt: "2026-11-18T17:20:00.000Z" },
      seven_day: { pct: 3, resetsAt: "2026-11-25T07:00:00.000Z" },
    },
  });
  assert.equal(parseRateLimitEvent({ type: "result" }), null);
  assert.equal(parseRateLimitEvent(null), null);
});

test("parseRateLimitEvent: sin unifiedWindows usa la ventana del evento; ventanas extra (por modelo) quedan aparte", () => {
  assert.deepEqual(parseRateLimitEvent({ type: "rate_limit_event", rate_limit_info: { status: "allowed_warning", rateLimitType: "seven_day", utilization: 0.82, resetsAt: 1795590000 } }),
    { status: "allowed_warning", windows: { seven_day: { pct: 82, resetsAt: "2026-11-25T07:00:00.000Z" } } });
  const extra = parseRateLimitEvent({ type: "rate_limit_event", rate_limit_info: { status: "allowed", unifiedWindows: { seven_day_opus: { utilization: 0.5, resetsAt: 1795590000 } } } });
  assert.deepEqual(Object.keys(extra.windows), ["seven_day_opus"]);
  assert.equal(parseRateLimitEvent({ type: "rate_limit_event", rate_limit_info: { status: "allowed" } }), null, "sin datos de uso no pisa nada");
});

test("mergeUsage: guarda el último valor de cada ventana con su hora, sin borrar las que no vinieron", () => {
  const now = new Date("2026-11-18T13:05:00Z");
  const a = mergeUsage(null, parseRateLimitEvent(REAL), now);
  assert.deepEqual(a.windows.five_hour, { pct: 21, resetsAt: "2026-11-18T17:20:00.000Z", at: now.toISOString() });
  const later = new Date("2026-11-18T14:00:00Z");
  const b = mergeUsage(a, { status: "allowed", windows: { five_hour: { pct: 40, resetsAt: "2026-11-18T17:20:00.000Z" } } }, later);
  assert.equal(b.windows.five_hour.pct, 40);
  assert.equal(b.windows.seven_day.pct, 3, "la semanal queda");
  assert.equal(b.at, later.toISOString());
});

test("usageLevel: advertencia desde 80 y peligro desde 95, con texto", () => {
  assert.deepEqual(usageLevel(79), { level: "ok", text: "" });
  assert.deepEqual(usageLevel(80), { level: "warn", text: "Cerca del tope" });
  assert.deepEqual(usageLevel(94), { level: "warn", text: "Cerca del tope" });
  assert.deepEqual(usageLevel(95), { level: "danger", text: "Casi sin uso" });
  assert.deepEqual(usageLevel(100), { level: "danger", text: "Sin uso" });
});

test("usageView: textos de reinicio y de actualización, en hora de Argentina", () => {
  const now = new Date("2026-11-18T13:05:00Z"); // mié 10:05
  const u = mergeUsage(null, parseRateLimitEvent(REAL), new Date("2026-11-18T12:50:00Z"));
  const v = usageView(u, now);
  assert.deepEqual(v.five_hour, { label: "Sesión 5 h", pct: 21, level: "ok", levelText: "", reset: "se reinicia a las 14:20", stale: false });
  assert.deepEqual(v.seven_day, { label: "Semanal", pct: 3, level: "ok", levelText: "", reset: "se reinicia el mié 25 4:00", stale: false });
  assert.equal(v.updated, "actualizado hace 15 min");
  // Pasada la hora de reinicio, el valor viejo no sirve.
  const after = usageView(u, new Date("2026-11-18T17:30:00Z"));
  assert.equal(after.five_hour.pct, null);
  assert.equal(after.five_hour.stale, true);
  assert.equal(after.five_hour.reset, "se reinició a las 14:20");
  assert.equal(usageView(null, now).updated, "sin datos todavía");
});

test("weeklyAlertKey: avisa una sola vez por semana cuando pasa el 95%", () => {
  const u = mergeUsage(null, { status: "allowed", windows: { seven_day: { pct: 96, resetsAt: "2026-11-25T07:00:00.000Z" } } }, new Date());
  assert.equal(weeklyAlertKey(u, null), "2026-11-25T07:00:00.000Z");
  assert.equal(weeklyAlertKey(u, "2026-11-25T07:00:00.000Z"), null, "ya avisado esta semana");
  const low = mergeUsage(null, { status: "allowed", windows: { seven_day: { pct: 90, resetsAt: "2026-11-25T07:00:00.000Z" } } }, new Date());
  assert.equal(weeklyAlertKey(low, null), null);
});

test("usageSummary: una línea para el tooltip del widget", async () => {
  const { usageSummary } = await import("../lib/usage.mjs");
  const u = mergeUsage(null, parseRateLimitEvent(REAL), new Date("2026-11-18T12:50:00Z"));
  assert.equal(usageSummary(u, new Date("2026-11-18T13:05:00Z")),
    "Uso de Claude\nSesión 5 h: 21 %, se reinicia a las 14:20\nSemanal: 3 %, se reinicia el mié 25 4:00\nactualizado hace 15 min");
  assert.equal(usageSummary(null, new Date()), "Uso de Claude: sin datos todavía");
});
