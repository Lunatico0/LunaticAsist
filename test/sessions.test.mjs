import "./helpers/profile.mjs";
// Registro de sesiones (data/sessions.json): lógica pura de lib/sessions.mjs.
import { test } from "node:test";
import assert from "node:assert/strict";
import { EMPTY_SESSIONS, SESSION_STATES, applySessionEvent, sessionState, listSessions, validateSessions } from "../lib/sessions.mjs";

const t = (hhmm) => `2026-11-25T${hhmm}:00.000Z`;

test("applySessionEvent: open, out e in arman la entrada; no muta el índice", () => {
  let idx = applySessionEvent(EMPTY_SESSIONS, { type: "open", name: "acme-api", project: "Acme", cwd: "C:\\work\\acme", openedBy: "asistente", at: t("10:00") });
  assert.deepEqual(idx.sessions["acme-api"], {
    name: "acme-api", project: "Acme", cwd: "C:\\work\\acme", openedBy: "asistente", lastInAt: null, lastOutAt: t("10:00"), lastSummary: null,
  });
  assert.deepEqual(EMPTY_SESSIONS, { version: 1, sessions: {} });
  idx = applySessionEvent(idx, { type: "in", name: "acme-api", at: t("10:20"), summary: "Arranqué con la migración" });
  assert.equal(idx.sessions["acme-api"].lastInAt, t("10:20"));
  assert.equal(idx.sessions["acme-api"].lastSummary, "Arranqué con la migración");
  assert.equal(idx.sessions["acme-api"].project, "Acme", "sin project en el evento se conserva");
  idx = applySessionEvent(idx, { type: "out", name: "acme-api", at: t("10:30") });
  assert.equal(idx.sessions["acme-api"].lastOutAt, t("10:30"));
});

test("applySessionEvent: sesión nueva por mensaje entrante, nombre sin importar mayúsculas", () => {
  const idx = applySessionEvent(EMPTY_SESSIONS, { type: "in", name: "Kiosko-Web", project: "Kiosko", at: t("09:00"), text: "x".repeat(500) });
  const e = idx.sessions["kiosko-web"];
  assert.equal(e.name, "Kiosko-Web");
  assert.equal(e.openedBy, null);
  assert.equal(e.cwd, null);
  assert.ok(e.lastSummary.length <= 200 && e.lastSummary.endsWith("..."), "sin summary usa el texto recortado");
  const again = applySessionEvent(idx, { type: "in", name: "kiosko-web", at: t("09:10"), summary: "Otra" });
  assert.equal(Object.keys(again.sessions).length, 1);
});

test("applySessionEvent: un evento más viejo (transcript importado tarde) no retrocede las fechas", () => {
  let idx = applySessionEvent(EMPTY_SESSIONS, { type: "in", name: "acme-api", at: t("12:00"), summary: "Nuevo" });
  idx = applySessionEvent(idx, { type: "in", name: "acme-api", at: t("11:00"), summary: "Viejo" });
  assert.equal(idx.sessions["acme-api"].lastInAt, t("12:00"));
  assert.equal(idx.sessions["acme-api"].lastSummary, "Nuevo");
  idx = applySessionEvent(idx, { type: "out", name: "acme-api", at: t("12:30") });
  idx = applySessionEvent(idx, { type: "out", name: "acme-api", at: t("11:30") });
  assert.equal(idx.sessions["acme-api"].lastOutAt, t("12:30"));
});

test("applySessionEvent: valida el evento", () => {
  assert.throws(() => applySessionEvent(EMPTY_SESSIONS, { type: "ping", name: "a", at: t("10:00") }), /type/);
  assert.throws(() => applySessionEvent(EMPTY_SESSIONS, { type: "in", name: "", at: t("10:00") }), /name/);
  assert.throws(() => applySessionEvent(EMPTY_SESSIONS, { type: "in", name: "a", at: "ayer" }), /at/);
  assert.throws(() => applySessionEvent(EMPTY_SESSIONS, { type: "open", name: "a", at: t("10:00"), openedBy: "otro" }), /openedBy/);
  assert.throws(() => applySessionEvent(EMPTY_SESSIONS, null), /evento/);
});

const queueOf = (...items) => ({ version: 1, items });
const qi = (from, status = "open") => ({ id: `q-${from}-${status}`, from, status });

test("sessionState: te necesita, respondió, trabajando, inactiva y en espera, en ese orden", () => {
  const now = new Date(t("15:00"));
  const day = (d, hhmm) => `2026-11-${d}T${hhmm}:00.000Z`;
  const entry = (lastInAt, lastOutAt) => ({ name: "acme-api", project: "Acme", cwd: null, openedBy: null, lastInAt, lastOutAt, lastSummary: null });
  assert.deepEqual(SESSION_STATES, ["te necesita", "respondió", "trabajando", "inactiva", "en espera"]);
  // te necesita: ítem abierto de la sesión en la cola, gana sobre todo.
  assert.equal(sessionState(entry(t("14:30"), t("14:00")), queueOf(qi("Acme-API")), now), "te necesita");
  assert.equal(sessionState(entry(t("14:00"), t("14:30")), queueOf(qi("acme-api")), now), "te necesita", "gana sobre trabajando");
  assert.equal(sessionState(entry(null, null), queueOf(qi("acme-api")), now), "te necesita");
  const moved = { id: "q-m", from: "acme-api", kind: "info", status: "moved", movedTo: "2026-11-25" };
  assert.equal(sessionState(entry(day(23, "10:00"), null), queueOf(moved), now), "te necesita", "un movido que reaparece hoy cuenta");
  // respondió: la última respuesta es posterior al último pedido y es reciente.
  assert.equal(sessionState(entry(t("14:30"), t("14:00")), queueOf(qi("acme-api", "resolved"), qi("kiosko-web")), now), "respondió", "cerrados u otras sesiones no cuentan");
  assert.equal(sessionState(entry(t("14:30"), null), queueOf(), now), "respondió", "sin pedido registrado");
  assert.equal(sessionState(entry(t("10:00"), t("09:00")), queueOf(), now), "en espera", "respondió hace más de 4 horas");
  assert.equal(sessionState(entry(t("10:00"), t("09:00")), queueOf(), now, { idleHours: 6 }), "respondió", "N es parámetro");
  // trabajando: el último pedido es posterior a la última respuesta, hace menos de 24 horas.
  assert.equal(sessionState(entry(t("14:00"), t("14:30")), queueOf(), now), "trabajando");
  assert.equal(sessionState(entry(null, t("14:30")), queueOf(), now), "trabajando", "pedido sin respuesta todavía");
  assert.equal(sessionState(entry(t("08:00"), t("09:00")), queueOf(), now), "trabajando", "más de 4 horas pero menos de 24");
  // inactiva: más de 24 horas sin actividad.
  assert.equal(sessionState(entry(null, day(24, "14:00")), queueOf(), now), "inactiva", "pedido de hace más de 24 horas");
  assert.equal(sessionState(entry(day(24, "14:00"), day(24, "13:00")), queueOf(), now), "inactiva");
  assert.equal(sessionState(entry(day(24, "16:00"), day(24, "13:00")), queueOf(), now), "en espera", "23 horas: todavía no");
  assert.equal(sessionState(entry(null, null), queueOf(), now), "inactiva", "sin actividad registrada");
});

test("sessionState: un nombre con espacios de más igual matchea el ítem de su sesión", () => {
  const now = new Date(t("15:00"));
  // El registro guarda el nombre con los espacios colapsados; la cola guarda el from tal cual (solo trim).
  const idx = applySessionEvent(EMPTY_SESSIONS, { type: "in", name: "Acme  API", at: t("14:00") });
  const [entry] = Object.values(idx.sessions);
  assert.equal(entry.name, "Acme API");
  assert.equal(sessionState(entry, queueOf(qi("acme  api")), now), "te necesita");
  assert.equal(sessionState({ ...entry, name: "Acme   API " }, queueOf(qi("Acme API")), now), "te necesita");
  assert.equal(validateSessions(idx).ok, true, validateSessions(idx).errors.join("; "));
});

test("listSessions: cada sesión con su estado, la de actividad más reciente primero", () => {
  let idx = EMPTY_SESSIONS;
  idx = applySessionEvent(idx, { type: "in", name: "acme-api", at: t("14:00"), summary: "Listo" });
  idx = applySessionEvent(idx, { type: "out", name: "kiosko-web", at: t("14:50") });
  idx = applySessionEvent(idx, { type: "in", name: "acme-web", at: t("08:00") });
  const out = listSessions(idx, queueOf(qi("acme-api")), new Date(t("15:00")));
  assert.deepEqual(out.map((s) => [s.name, s.state]), [["kiosko-web", "trabajando"], ["acme-api", "te necesita"], ["acme-web", "en espera"]]);
  idx = applySessionEvent(idx, { type: "in", name: "acme-old", at: "2026-11-23T08:00:00.000Z" });
  assert.equal(listSessions(idx, queueOf(), new Date(t("15:00"))).find((s) => s.name === "acme-old").state, "inactiva");
  assert.deepEqual(listSessions(null, null, new Date(t("15:00"))), []);
});

test("validateSessions valida el documento entero", () => {
  const idx = applySessionEvent(EMPTY_SESSIONS, { type: "in", name: "acme-api", at: t("14:00") });
  assert.equal(validateSessions(idx).ok, true);
  assert.equal(validateSessions({ version: 1, sessions: { "acme-api": { ...idx.sessions["acme-api"], lastInAt: "ayer" } } }).ok, false);
  assert.equal(validateSessions({ version: 1, sessions: { otra: idx.sessions["acme-api"] } }).ok, false, "la clave es el nombre en minúsculas");
  assert.equal(validateSessions({ version: 1, sessions: [] }).ok, false);
  assert.equal(validateSessions(null).ok, false);
});
