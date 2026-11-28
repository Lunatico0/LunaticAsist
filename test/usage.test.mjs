import "./helpers/profile.mjs";
import { test } from "node:test";
import assert from "node:assert/strict";
import { parseRateLimitEvent, mergeUsage, usageLevel, usageView, weeklyAlertKey, usageSummary, dailyBudgetPct, dailyUsageSnapshot, dailyUsageView, usageDayLog, DEFAULT_USAGE_ALERT_PCT } from "../lib/usage.mjs";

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

// ---------- 1.4 modo ahorro ----------
// Semana al 50 %: el reinicio semanal es en 3,5 días. Ventana de 5 h que se reinicia en 2 h.
const NOW = new Date("2026-11-26T15:00:00Z");
const HOUR = 3600000;
const atMs = (ms) => new Date(NOW.getTime() + ms).toISOString();
function usageAt({ weekly = 10, five = 10, ageMs = 0, weekResetIn = 3.5 * 24 * HOUR, fiveResetIn = 2 * HOUR } = {}) {
  const at = atMs(-ageMs);
  return { status: "allowed", at, windows: {
    five_hour: { pct: five, resetsAt: atMs(fiveResetIn), at },
    seven_day: { pct: weekly, resetsAt: atMs(weekResetIn), at },
  } };
}

test("savingState: adelantado es el % semanal usado menos el % de semana transcurrida; prende con más de 15 puntos", async () => {
  const { savingState } = await import("../lib/usage.mjs");
  const off = savingState({ usage: usageAt({ weekly: 65 }), now: NOW, setting: "auto" });
  assert.equal(off.aheadPts, 15);
  assert.equal(off.weeklyPct, 65);
  assert.equal(off.on, false, "15 justo no alcanza");
  assert.equal(off.backgroundModel, null);
  assert.equal(off.intervalFactor, 1);
  const on = savingState({ usage: usageAt({ weekly: 66 }), now: NOW, setting: "auto" });
  assert.equal(on.aheadPts, 16);
  assert.equal(on.on, true);
  assert.equal(on.reason, "adelantado");
  assert.equal(on.backgroundModel, "haiku");
  assert.equal(on.intervalFactor, 2);
  assert.equal(on.backgroundAllowed, true);
  assert.equal(on.stale, false);
  assert.equal(on.staleHours, null);
});

test("savingState: la ventana de 5 h prende desde el 80 %", async () => {
  const { savingState } = await import("../lib/usage.mjs");
  assert.equal(savingState({ usage: usageAt({ five: 79 }), now: NOW }).on, false);
  const sv = savingState({ usage: usageAt({ five: 80 }), now: NOW });
  assert.equal(sv.on, true);
  assert.equal(sv.reason, "ventana");
  assert.equal(sv.windowPct, 80);
  const both = savingState({ usage: usageAt({ five: 90, weekly: 70 }), now: NOW });
  assert.deepEqual(both.reasons, ["adelantado", "ventana"]);
});

test("savingState: se apaga solo al volver al ritmo con la ventana bajo 80, o cuando la ventana se reinicia", async () => {
  const { savingState } = await import("../lib/usage.mjs");
  const prev = savingState({ usage: usageAt({ five: 85 }), now: NOW }).decision;
  assert.equal(prev.on, true);
  assert.equal(savingState({ usage: usageAt({ five: 40, weekly: 50 }), now: NOW, prev }).on, false, "dato nuevo, al ritmo y ventana baja");
  assert.equal(savingState({ usage: usageAt({ five: 40, weekly: 70 }), now: NOW, prev }).on, true, "sigue adelantado");
  // La ventana ya se reinició (su resetsAt pasó): cuenta como 0 aunque el dato sea de antes.
  const reset = savingState({ usage: usageAt({ five: 85, fiveResetIn: -10 * 60000, ageMs: 30 * 60000 }), now: NOW, prev });
  assert.equal(reset.windowPct, 0);
  assert.equal(reset.on, false);
});

test("savingState: un dato de más de 2 h es viejo, avisa hace cuánto y no prende ni apaga el modo", async () => {
  const { savingState } = await import("../lib/usage.mjs");
  const fresh = savingState({ usage: usageAt({ weekly: 70, ageMs: 119 * 60000 }), now: NOW });
  assert.equal(fresh.stale, false, "1 h 59 todavía sirve");
  const onPrev = savingState({ usage: usageAt({ weekly: 70 }), now: NOW }).decision;
  const offPrev = savingState({ usage: usageAt({ weekly: 10 }), now: NOW }).decision;
  // Mismo dato viejo (3 h) que diría "apagado": manda el último estado decidido con datos frescos.
  const old = usageAt({ weekly: 10, ageMs: 3 * HOUR });
  const kept = savingState({ usage: old, now: NOW, prev: onPrev });
  assert.equal(kept.stale, true);
  assert.equal(kept.staleHours, 3);
  assert.equal(kept.on, true, "no lo apaga");
  assert.equal(kept.reason, "adelantado");
  const oldHigh = usageAt({ weekly: 90, ageMs: 3 * HOUR });
  assert.equal(savingState({ usage: oldHigh, now: NOW, prev: offPrev }).on, false, "no lo prende");
  assert.equal(savingState({ usage: oldHigh, now: NOW, prev: null }).on, false, "sin estado previo queda apagado");
  assert.deepEqual(savingState({ usage: old, now: NOW, prev: onPrev }).decision, onPrev, "la decisión guardada no cambia con datos viejos");
  // Viejo pero la ventana que lo prendió ya se reinició: eso sí se sabe sin dato nuevo.
  const winPrev = savingState({ usage: usageAt({ five: 85 }), now: NOW }).decision;
  const oldWin = usageAt({ five: 85, ageMs: 3 * HOUR, fiveResetIn: -HOUR });
  assert.equal(savingState({ usage: oldWin, now: NOW, prev: winPrev }).on, false);
  const none = savingState({ usage: null, now: NOW });
  assert.equal(none.on, false);
  assert.equal(none.stale, false, "sin datos no es viejo: es sin datos");
});

test("savingState: desde el 95 % semanal no corre nada de fondo", async () => {
  const { savingState } = await import("../lib/usage.mjs");
  assert.equal(savingState({ usage: usageAt({ weekly: 94 }), now: NOW }).backgroundAllowed, true);
  const cut = savingState({ usage: usageAt({ weekly: 95 }), now: NOW });
  assert.equal(cut.backgroundAllowed, false);
  assert.equal(cut.on, true);
  assert.equal(savingState({ usage: usageAt({ weekly: 96, ageMs: 5 * HOUR }), now: NOW }).backgroundAllowed, false, "la semanal solo sube hasta el reinicio: el corte vale con dato viejo");
  assert.equal(savingState({ usage: usageAt({ weekly: 96, weekResetIn: -HOUR, ageMs: 5 * HOUR }), now: NOW }).backgroundAllowed, true, "semana reiniciada");
});

test("savingState: siempre lo fuerza; nunca lo apaga y tampoco corta en 95 %", async () => {
  const { savingState } = await import("../lib/usage.mjs");
  const always = savingState({ usage: usageAt({ weekly: 10 }), now: NOW, setting: "always" });
  assert.equal(always.on, true);
  assert.equal(always.reason, "siempre");
  assert.equal(always.backgroundModel, "haiku");
  assert.equal(always.intervalFactor, 2);
  assert.equal(savingState({ usage: null, now: NOW, setting: "always" }).on, true, "sin datos también");
  const never = savingState({ usage: usageAt({ weekly: 99, five: 99 }), now: NOW, setting: "never" });
  assert.equal(never.on, false);
  assert.equal(never.backgroundAllowed, true);
  assert.equal(never.backgroundModel, null);
  assert.equal(never.intervalFactor, 1);
  assert.equal(never.decision.on, true, "la decisión automática se sigue guardando para cuando vuelva a automático");
});

test("savingText y staleText: el aviso del chat y el chip del dato viejo", async () => {
  const { savingState, savingText, staleText } = await import("../lib/usage.mjs");
  assert.equal(savingText(savingState({ usage: usageAt({ weekly: 70 }), now: NOW })), "Modo ahorro: vas 20 puntos adelantado esta semana.");
  assert.equal(savingText(savingState({ usage: usageAt({ five: 85 }), now: NOW })), "Modo ahorro: ventana de 5 h al 85 %.");
  assert.equal(savingText(savingState({ usage: usageAt({ weekly: 96 }), now: NOW })), "Modo ahorro: semanal al 96 %, no corro nada de fondo hasta el reinicio. Lo manual sigue andando.");
  assert.equal(savingText(savingState({ usage: null, now: NOW, setting: "always" })), "Modo ahorro: prendido a mano en Ajustes.");
  assert.equal(savingText(savingState({ usage: usageAt(), now: NOW })), "");
  assert.equal(staleText(savingState({ usage: usageAt({ ageMs: 3 * HOUR }), now: NOW })), "uso de hace 3 h");
  assert.equal(staleText(savingState({ usage: usageAt(), now: NOW })), "");
  assert.doesNotMatch(savingText(savingState({ usage: usageAt({ weekly: 90, five: 99 }), now: NOW })), /[\u2013\u2014]/);
});

test("backgroundSettings: en modo ahorro lo de fondo va con Haiku y a la mitad; con el corte, sin despertares ni lecturas", async () => {
  const { savingState, backgroundSettings } = await import("../lib/usage.mjs");
  const base = { models: { chat: "opus", sync: "sonnet", wake: "sonnet" }, autoWakeDailyMax: 15, fullReadDailyMax: 20 };
  assert.deepEqual(backgroundSettings(base, savingState({ usage: usageAt(), now: NOW })), base, "apagado: igual");
  const on = backgroundSettings(base, savingState({ usage: usageAt({ weekly: 70 }), now: NOW }));
  assert.deepEqual(on, { models: { chat: "opus", sync: "haiku", wake: "haiku", brief: "haiku" }, autoWakeDailyMax: 7, fullReadDailyMax: 10 }, "el chat sigue con su modelo");
  const cut = backgroundSettings(base, savingState({ usage: usageAt({ weekly: 96 }), now: NOW }));
  assert.equal(cut.autoWakeDailyMax, 0);
  assert.equal(cut.fullReadDailyMax, 0);
  assert.deepEqual(base.models, { chat: "opus", sync: "sonnet", wake: "sonnet" }, "no muta los ajustes");
});

test("usageDayLog: guarda startPct y pct del dia, no muta y conserva 14 fechas", () => {
  const now = new Date("2026-11-27T15:00:00Z");
  const usage = { windows: { seven_day: { pct: 40, resetsAt: "2026-11-29T12:00:00Z" } } };
  const snap = { date: "2026-11-27", weeklyStartPct: 30, resetsAt: "2026-11-29T12:00:00Z" };
  const prev = { "2026-11-26": { startPct: 20, pct: 30 } };
  const out = usageDayLog(prev, snap, usage, now);
  assert.deepEqual(out, { "2026-11-26": { startPct: 20, pct: 30 }, "2026-11-27": { startPct: 30, pct: 40 } });
  assert.deepEqual(prev, { "2026-11-26": { startPct: 20, pct: 30 } }, "no muta");
  assert.equal(usageDayLog(prev, { ...snap, date: "2026-11-26" }, usage, now), prev, "snap viejo: sin cambios");
  assert.deepEqual(usageDayLog(null, snap, { windows: {} }, now), {}, "sin pct");
  const many = {};
  for (let d = 1; d <= 20; d++) many[`2026-11-${String(d).padStart(2, "0")}`] = { startPct: 0, pct: 1 };
  const keys = Object.keys(usageDayLog(many, snap, usage, now));
  assert.equal(keys.length, 14);
  assert.equal(keys[keys.length - 1], "2026-11-27");
  assert.ok(!keys.includes("2026-11-01"));
});
