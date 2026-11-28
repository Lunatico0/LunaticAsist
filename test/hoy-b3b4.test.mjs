import "./helpers/profile.mjs";
// B3 y B4 del diff de diseño (pantalla Hoy): costo de la fría en % del límite de 5 h, tarjeta de
// Planner con sus tres botones y respuesta en Teams con el borrador (más el copiado de respaldo).
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import * as H from "../public/hoy.js";
import { plannerCard } from "../lib/planner.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const appSrc = readFileSync(path.join(ROOT, "public", "app.js"), "utf8");

// ----- B3.1 -----
test("fiveHourRatio: % usado de la ventana de 5 h sobre los US$ gastados en esa misma ventana", () => {
  assert.equal(H.fiveHourRatio({ pct: 20, usd: 4 }), 5);
  assert.equal(H.fiveHourRatio({ pct: 20, usd: 0 }), null, "sin gasto no hay ratio");
  assert.equal(H.fiveHourRatio({ pct: 0, usd: 4 }), null, "sin uso no hay ratio");
  assert.equal(H.fiveHourRatio({ pct: null, usd: 4 }), null);
  assert.equal(H.fiveHourRatio({ pct: 20, usd: null }), null);
  assert.equal(H.fiveHourRatio({}), null);
  assert.equal(H.fiveHourRatio(), null);
});

test("costPctLabel: un valor es '~N %' (mínimo ~1 %), un rango es 'A a B %', sin ratio es null", () => {
  assert.equal(H.costPctLabel(0.4, 0.4, 5), "~2 %");
  assert.equal(H.costPctLabel(0.01, 0.01, 5), "~1 %", "nunca ~0 %");
  assert.equal(H.costPctLabel(3.6, 8.8, 5), "18 a 44 %");
  assert.equal(H.costPctLabel(1.4, 1.41, 5), "~7 %", "extremos que redondean igual se muestran como uno");
  assert.equal(H.costPctLabel(0.4, 0.4, null), null);
  assert.equal(H.costPctLabel(null, null, 5), null);
  assert.equal(H.costPctLabel(undefined, 2, 5), "~10 %", "solo el máximo (estimateUsd de la fría)");
});

test("fiveHourSince y costSince: lo gastado desde que arrancó la ventana de 5 h", () => {
  const now = new Date("2026-11-27T15:00:00.000Z");
  const usage = { windows: { five_hour: { pct: 30, resetsAt: "2026-11-27T17:00:00.000Z" } } };
  assert.equal(H.fiveHourSince(usage, now), Date.parse("2026-11-27T12:00:00.000Z"));
  assert.equal(H.fiveHourSince({ windows: { five_hour: { pct: 30, resetsAt: "2026-11-27T14:00:00.000Z" } } }, now), null, "ventana vencida: sin dato");
  assert.equal(H.fiveHourSince(null, now), null);
  const convs = [{ messages: [
    { ts: "2026-11-27T11:59:00.000Z", cost: 9 },
    { ts: "2026-11-27T12:30:00.000Z", cost: 1.5 },
    { ts: "2026-11-27T14:00:00.000Z", cost: 0.5 },
    { ts: "2026-11-27T14:10:00.000Z" },
  ] }, { messages: [{ ts: "2026-11-27T13:00:00.000Z", cost: 1 }] }];
  assert.equal(H.costSince(convs, Date.parse("2026-11-27T12:00:00.000Z")), 3);
  assert.equal(H.costSince(convs, Date.parse("2026-11-27T20:00:00.000Z")), null);
  assert.equal(H.costSince([], 0), null);
});

test("la tarjeta fría de app.js muestra el % del límite y deja el US$ solo si falta el ratio", () => {
  assert.match(appSrc, /H\.costPctLabel\(/);
  assert.match(appSrc, /H\.fiveHourRatio\(/);
  assert.match(appSrc, /H\.formatUsd\(c\.estimateUsd\)/, "el US$ queda de respaldo");
});

// ----- B3.3 -----
test("plannerCard: 'Sumar al plan de hoy' y 'Abrir en Planner' (sin link, solo el primero)", () => {
  const withLink = plannerCard({ key: "t:1", title: "Armar la demo", plan: "", due: null, link: "https://planner.cloud.microsoft/t/1" }, "2026-11-27");
  assert.deepEqual(withLink.options.map((o) => o.label), ["Sumar al plan de hoy", "Abrir en Planner"]);
  assert.deepEqual(plannerCard({ key: "t:2", title: "x", plan: "", due: null, link: null }, "2026-11-27").options.map((o) => o.label), ["Sumar al plan de hoy"]);
});

test("laterOutcome: 'Después' en una tarea de Planner la deja abierta (solo se colapsa)", () => {
  assert.deepEqual(H.laterOutcome({ kind: "planner" }), { resolve: false, collapse: true, tone: "info", text: "Queda para después" });
});

test("la tarjeta de Planner de app.js lleva el botón Después", () => {
  assert.match(appSrc, /c\.kind === "planner"[^\n]*Después[^\n]*data-q-later/);
});

// ----- B4 -----
test("inboxReply en chat 1:1: abre Teams con el borrador y además lo copia como respaldo", () => {
  const r = H.inboxReply({ id: "teams-1", from: "Ana", chatType: "oneOnOne", email: "ana@acme.example", draft: "Dale", link: "https://teams.microsoft.com/l/message/1" });
  assert.equal(r.mode, "chat");
  assert.equal(r.label, "Abrir en Teams con el borrador");
  assert.equal(r.url, H.teamsChatLink("ana@acme.example", "Dale"));
  assert.equal(r.copy, "Dale");
});

test("effectSteps teams-reply: con mail abre el chat con el borrador (y copia); sin mail queda como hoy", () => {
  const withMail = H.effectSteps({ kind: "ui", action: { type: "teams-reply", text: "dale", url: "msteams:/l/chat/1", email: "ana@acme.example" } });
  assert.deepEqual(withMail, [
    { do: "copy", text: "dale" },
    { do: "open", url: H.teamsChatLink("ana@acme.example", "dale") },
    { do: "toast", text: "Abrí Teams con el borrador (también lo copié): revisalo y mandalo vos", tone: "info" },
  ]);
  const noMail = H.effectSteps({ kind: "ui", action: { type: "teams-reply", text: "dale", url: "msteams:/l/chat/1" } });
  assert.deepEqual(noMail, [{ do: "copy", text: "dale" }, { do: "open", url: "msteams:/l/chat/1" }, { do: "toast", text: "Respuesta copiada: pegala en Teams", tone: "info" }]);
  const badMail = H.effectSteps({ kind: "ui", action: { type: "teams-reply", text: "dale", url: "msteams:/l/chat/1", email: "no-es-mail" } });
  assert.deepEqual(badMail, noMail);
});

test("sin em dash ni en dash en lo nuevo", () => {
  const re = new RegExp("[\u2013\u2014]");
  for (const t of [H.costPctLabel(1, 2, 5), H.laterOutcome({ kind: "planner" }).text]) assert.doesNotMatch(String(t), re);
});
