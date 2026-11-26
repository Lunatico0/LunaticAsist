import "./helpers/profile.mjs";
import { test } from "node:test";
import assert from "node:assert/strict";
import { parseRateLimitEvent, mergeUsage, usageLevel, usageView, weeklyAlertKey, usageSummary, dailyBudgetPct, dailyUsageSnapshot, dailyUsageView, DEFAULT_USAGE_ALERT_PCT } from "../lib/usage.mjs";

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

test("weeklyAlertKey: avisa una sola vez por semana cuando pasa el umbral", () => {
  const u = mergeUsage(null, { status: "allowed", windows: { seven_day: { pct: 96, resetsAt: "2026-11-25T07:00:00.000Z" } } }, new Date());
  assert.equal(weeklyAlertKey(u, null, 95), "2026-11-25T07:00:00.000Z");
  assert.equal(weeklyAlertKey(u, "2026-11-25T07:00:00.000Z", 95), null, "ya avisado esta semana");
  const low = mergeUsage(null, { status: "allowed", windows: { seven_day: { pct: 90, resetsAt: "2026-11-25T07:00:00.000Z" } } }, new Date());
  assert.equal(weeklyAlertKey(low, null, 95), null);
});

test("weeklyAlertKey: el umbral es el ajuste usageAlertPct (80 por defecto)", () => {
  const at = (pct) => mergeUsage(null, { status: "allowed", windows: { seven_day: { pct, resetsAt: "2026-11-25T07:00:00.000Z" } } }, new Date());
  assert.equal(DEFAULT_USAGE_ALERT_PCT, 80);
  assert.equal(weeklyAlertKey(at(80), null), "2026-11-25T07:00:00.000Z", "sin umbral usa 80");
  assert.equal(weeklyAlertKey(at(79), null), null);
  assert.equal(weeklyAlertKey(at(60), null, 50), "2026-11-25T07:00:00.000Z");
  assert.equal(weeklyAlertKey(at(99), null, 100), null);
  assert.equal(weeklyAlertKey(at(100), null, 100), "2026-11-25T07:00:00.000Z");
});

const weekly = (pct, resetsAt = "2026-11-25T07:00:00.000Z") => mergeUsage(null, { status: "allowed", windows: { seven_day: { pct, resetsAt } } }, new Date("2026-11-23T12:00:00Z"));

test("dailyBudgetPct: automático es 100 dividido los días hábiles, redondeado; un número lo pisa", () => {
  assert.equal(dailyBudgetPct({ workdays: [1, 2, 3, 4, 5], dailyUsagePct: null }), 20);
  assert.equal(dailyBudgetPct({ workdays: [1, 2, 3, 4, 5, 6], dailyUsagePct: null }), 17);
  assert.equal(dailyBudgetPct({ workdays: [], dailyUsagePct: null }), 100, "sin días hábiles no divide por 0");
  assert.equal(dailyBudgetPct({ workdays: [1, 2, 3, 4, 5], dailyUsagePct: 30 }), 30);
  assert.equal(dailyBudgetPct({}), 20, "sin ajustes: los defaults (L a V)");
});

test("dailyUsageSnapshot: guarda la base la primera vez del día local y la conserva en el día", () => {
  const morning = new Date("2026-11-23T12:00:00Z"); // lun 09:00 AR
  const a = dailyUsageSnapshot(null, weekly(30), morning);
  assert.deepEqual(a, { date: "2026-11-23", weeklyStartPct: 30, resetsAt: "2026-11-25T07:00:00.000Z" });
  const b = dailyUsageSnapshot(a, weekly(41), new Date("2026-11-23T18:00:00Z"));
  assert.deepEqual(b, a, "más tarde el mismo día no mueve la base");
  const c = dailyUsageSnapshot(b, weekly(44), new Date("2026-11-24T12:00:00Z"));
  assert.deepEqual(c, { date: "2026-11-24", weeklyStartPct: 44, resetsAt: "2026-11-25T07:00:00.000Z" }, "día nuevo, base nueva");
  const late = dailyUsageSnapshot(null, weekly(10), new Date("2026-11-24T02:30:00Z")); // lun 23:30 AR
  assert.equal(late.date, "2026-11-23", "el día es el local, no el UTC");
  assert.equal(dailyUsageSnapshot(a, null, morning), a, "sin dato semanal no toca nada");
  assert.equal(dailyUsageSnapshot(undefined, null, morning), null);
});

test("dailyUsageSnapshot: si la semanal se reinicia en el día, la base pasa a 0", () => {
  const a = { date: "2026-11-25", weeklyStartPct: 92, resetsAt: "2026-11-25T07:00:00.000Z" };
  const now = new Date("2026-11-25T15:00:00Z");
  assert.deepEqual(dailyUsageSnapshot(a, weekly(4, "2026-12-02T07:00:00.000Z"), now), { date: "2026-11-25", weeklyStartPct: 0, resetsAt: "2026-12-02T07:00:00.000Z" }, "bajó el pct");
  assert.equal(dailyUsageSnapshot({ ...a, weeklyStartPct: 3 }, weekly(5, "2026-12-02T07:00:00.000Z"), now).weeklyStartPct, 0, "reinicio sin baja visible: cambió resetsAt en una semana");
});

test("dailyUsageView: usado hoy contra el presupuesto; sin base de hoy, sin dato", () => {
  const now = new Date("2026-11-23T18:00:00Z");
  const snap = { date: "2026-11-23", weeklyStartPct: 30, resetsAt: "2026-11-25T07:00:00.000Z" };
  assert.deepEqual(dailyUsageView(snap, weekly(41), 20, now), { usedTodayPct: 11, budgetPct: 20, over: false });
  assert.deepEqual(dailyUsageView(snap, weekly(52), 20, now), { usedTodayPct: 22, budgetPct: 20, over: true });
  assert.deepEqual(dailyUsageView(snap, weekly(50), 20, now), { usedTodayPct: 20, budgetPct: 20, over: false }, "justo en el presupuesto no se pasa");
  assert.deepEqual(dailyUsageView({ ...snap, date: "2026-11-22" }, weekly(41), 20, now), { usedTodayPct: null, budgetPct: 20, over: false }, "la base es de otro día");
  assert.deepEqual(dailyUsageView(null, weekly(41), 20, now), { usedTodayPct: null, budgetPct: 20, over: false });
  assert.equal(dailyUsageView(snap, weekly(41), 20, new Date("2026-11-25T08:00:00Z")).usedTodayPct, null, "dato semanal vencido");
});

test("usageView y usageSummary: suman el uso de hoy solo si se les pasa la base", () => {
  const now = new Date("2026-11-23T18:00:00Z");
  const snap = { date: "2026-11-23", weeklyStartPct: 30, resetsAt: "2026-11-25T07:00:00.000Z" };
  const u = weekly(41);
  assert.equal("daily" in usageView(u, now), false, "sin base no cambia nada");
  assert.deepEqual(usageView(u, now, { dailySnap: snap, dailyBudgetPct: 20 }).daily, { usedTodayPct: 11, budgetPct: 20, over: false });
  assert.match(usageSummary(u, now, { dailySnap: snap, dailyBudgetPct: 20 }), /\nHoy: 11 % de 20 %\n/);
  assert.match(usageSummary(u, now, { dailySnap: { ...snap, weeklyStartPct: 10 }, dailyBudgetPct: 20 }), /Hoy: 31 % de 20 % \(pasaste el presupuesto del día\)/);
  assert.doesNotMatch(usageSummary(u, now), /Hoy:/);
});

test("usageSummary: una línea para el tooltip del widget", async () => {
  const { usageSummary } = await import("../lib/usage.mjs");
  const u = mergeUsage(null, parseRateLimitEvent(REAL), new Date("2026-11-18T12:50:00Z"));
  assert.equal(usageSummary(u, new Date("2026-11-18T13:05:00Z")),
    "Uso de Claude\nSesión 5 h: 21 %, se reinicia a las 14:20\nSemanal: 3 %, se reinicia el mié 25 4:00\nactualizado hace 15 min");
  assert.equal(usageSummary(null, new Date()), "Uso de Claude: sin datos todavía");
});
