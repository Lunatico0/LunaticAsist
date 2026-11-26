// Lógica pura de las pantallas Sesiones y Calendario (public/hoy.js): hilos de mensajes entre el
// asistente y las sesiones de Claude Code, pedido en curso, y preparación por reunión.
import { test } from "node:test";
import assert from "node:assert/strict";
import * as H from "../public/hoy.js";

const ME = "lunatic-ab12";
const msg = (o) => ({ msgId: o.ts, from: ME, to: "acme-api", body: "", summary: "", fromProject: "Kiosko", toProject: "Acme", delivered: true, ...o });
// La etiqueta del server ordena el par alfabéticamente: el primero no siempre es la sesión.
const conv = (a, b) => { const p = [a, b].sort(); return { conversation: p.join("|"), conversationLabel: `${p[0]} ↔ ${p[1]}` }; };
const MSGS = [
  msg({ ts: "2026-11-26T10:00:00Z", from: ME, to: "acme-api", body: "Revisá el PR", ...conv(ME, "acme-api") }),
  msg({ ts: "2026-11-26T10:05:00Z", from: "acme-api", to: ME, body: "Listo, se puede mergear", summary: "PR revisado", fromProject: "Acme", toProject: "Kiosko", ...conv(ME, "acme-api") }),
  msg({ ts: "2026-11-26T09:00:00Z", from: ME, to: "kiosko-web", body: "Corré los tests", fromProject: "Kiosko", toProject: "Kiosko", ...conv(ME, "kiosko-web") }),
  msg({ ts: "2026-11-26T11:00:00Z", from: "kiosko-widget", to: "asistente (inbox)", body: "Terminé", fromProject: "Kiosko", toProject: "Kiosko", ...conv("kiosko-widget", "asistente (inbox)") }),
];

test("sessionThreads: agrupa por conversación, la más reciente primero, con el nombre de la sesión", () => {
  const th = H.sessionThreads(MSGS, { me: ME, rootProject: "Kiosko" });
  assert.deepEqual(th.map((t) => t.name), ["kiosko-widget", "acme-api", "kiosko-web"]);
  const acme = th[1];
  assert.equal(acme.key, [ME, "acme-api"].sort().join("|"));
  assert.deepEqual(acme.msgs.map((m) => m.ts), ["2026-11-26T10:00:00Z", "2026-11-26T10:05:00Z"]);
  assert.equal(acme.last.ts, "2026-11-26T10:05:00Z");
  assert.equal(acme.count, 2);
  // El proyecto raíz (donde corre el asistente) no cuenta si hay otro.
  assert.equal(acme.project, "Acme");
  assert.deepEqual(acme.projects, ["Acme"]);
  assert.equal(th[2].project, "Kiosko");
  assert.deepEqual(H.sessionThreads([], { me: ME }), []);
  assert.deepEqual(H.sessionThreads(undefined, { me: ME }), []);
});

test("sessionThreads: el nombre de la sesión no es el asistente aunque la etiqueta lo ponga primero", () => {
  const m = msg({ ts: "2026-11-26T10:00:00Z", from: "zeta-api", to: ME, ...conv(ME, "zeta-api") });
  const m2 = msg({ ts: "2026-11-26T10:00:00Z", from: "aaa-api", to: ME, ...conv(ME, "aaa-api") });
  assert.equal(H.sessionThreads([m], { me: ME })[0].name, "zeta-api");
  assert.equal(H.sessionThreads([m2], { me: ME })[0].name, "aaa-api");
});

test("sessionThreads: punto y estado de cada fila", () => {
  const sessions = [{ name: "kiosko-web", state: "trabajando" }, { name: "acme-api", state: "en espera" }];
  const th = H.sessionThreads(MSGS, { me: ME, rootProject: "Kiosko", sessions });
  const by = Object.fromEntries(th.map((t) => [t.name, t]));
  // La sesión trabaja en un pedido: verde y "Trabajando en tu pedido".
  assert.equal(by["kiosko-web"].waiting, true);
  assert.equal(by["kiosko-web"].tone, "success");
  assert.equal(by["kiosko-web"].stateLabel, "Trabajando en tu pedido");
  // Lo último lo escribió la sesión: info.
  assert.equal(by["acme-api"].waiting, false);
  assert.equal(by["acme-api"].tone, "info");
  // Si el registro dice que te necesita, manda el registro.
  const need = H.sessionThreads(MSGS, { me: ME, sessions: [{ name: "acme-api", state: "te necesita" }] });
  assert.equal(need.find((t) => t.name === "acme-api").tone, "warning");
  assert.equal(need.find((t) => t.name === "acme-api").stateLabel, "Te necesita");
  // Lo último lo escribió el asistente y no hay registro: apagado.
  const mine = H.sessionThreads([MSGS[2]], { me: ME })[0];
  assert.equal(mine.tone, "muted");
  assert.equal(mine.lastFromMe, true);
  // La respuesta al buzón del asistente también es de la sesión.
  assert.equal(by["kiosko-widget"].lastFromMe, false);
});

test("sessionThreads: el registro se busca con la misma clave que lib/sessions (trim y minúsculas)", () => {
  // El registro guarda el nombre como llegó; el hilo puede traerlo con otras mayúsculas.
  const m = msg({ ts: "2026-11-26T10:00:00Z", from: "Acme-API", to: ME, ...conv(ME, "Acme-API") });
  const th = H.sessionThreads([m], { me: ME, sessions: [{ name: " acme-api ", state: "trabajando" }] })[0];
  assert.equal(th.name, "Acme-API", "el nombre que se muestra no cambia");
  assert.equal(th.session && th.session.state, "trabajando");
  assert.equal(th.waiting, true);
});

test("sessionThreads: vista previa con el resumen delante", () => {
  const th = H.sessionThreads(MSGS, { me: ME });
  assert.equal(th.find((t) => t.name === "acme-api").preview, "PR revisado: Listo, se puede mergear");
  assert.equal(th.find((t) => t.name === "kiosko-web").preview, "Corré los tests");
});

test("filterThreads: por proyecto y por texto (nombre, resumen o cuerpo)", () => {
  const th = H.sessionThreads(MSGS, { me: ME, rootProject: "Kiosko" });
  assert.deepEqual(H.filterThreads(th, { project: "all", q: "" }).map((t) => t.name), ["kiosko-widget", "acme-api", "kiosko-web"]);
  assert.deepEqual(H.filterThreads(th, { project: "Acme", q: "" }).map((t) => t.name), ["acme-api"]);
  assert.deepEqual(H.filterThreads(th, { project: "all", q: "MERGEAR" }).map((t) => t.name), ["acme-api"]);
  assert.deepEqual(H.filterThreads(th, { project: "all", q: "kiosko-w" }).map((t) => t.name), ["kiosko-widget", "kiosko-web"]);
  assert.deepEqual(H.filterThreads(th, { project: "Acme", q: "tests" }), []);
});

test("groupThreads: un grupo por proyecto, en el orden del hilo más reciente", () => {
  const th = H.sessionThreads(MSGS, { me: ME, rootProject: "Kiosko" });
  const g = H.groupThreads(th);
  assert.deepEqual(g.map((x) => x.name), ["Kiosko", "Acme"]);
  assert.deepEqual(g[0].threads.map((t) => t.name), ["kiosko-widget", "kiosko-web"]);
  assert.deepEqual(H.groupThreads([]), []);
});

test("initials: dos letras por palabra; las del asistente llevan su marca", () => {
  assert.equal(H.initials("acme-api", { me: ME, mark: "L" }), "AA");
  assert.equal(H.initials("Ana Torres", { me: ME, mark: "L" }), "AT");
  assert.equal(H.initials("kiosko", { me: ME, mark: "L" }), "K");
  assert.equal(H.initials(ME, { me: ME, mark: "L" }), "L");
  assert.equal(H.initials("asistente (inbox)", { me: ME, mark: "L" }), "L");
  assert.equal(H.initials("", { me: ME, mark: "L" }), "?");
});

test("applyPending: el pedido aparece sin confirmar hasta que llega el mensaje real, y espera hasta que la sesión contesta", () => {
  const th = H.sessionThreads(MSGS, { me: ME });
  const acme = th.find((t) => t.name === "acme-api");
  const pending = { at: "2026-11-26T10:30:00Z", text: "Sumá un test" };
  const a = H.applyPending(acme, pending, ME);
  assert.equal(a.msgs.length, 3);
  assert.deepEqual({ ...a.msgs[2], ts: undefined }, { from: ME, to: "acme-api", body: "Sumá un test", summary: "", pending: true, ts: undefined });
  assert.equal(a.waiting, true);
  assert.equal(a.tone, "success");
  assert.equal(a.answered, false);
  // Llega el mensaje real del asistente: se va el provisorio, sigue esperando.
  const real = msg({ ts: "2026-11-26T10:31:00Z", from: ME, to: "acme-api", body: "Sumá un test por favor", ...conv(ME, "acme-api") });
  const b = H.applyPending(H.sessionThreads([...MSGS, real], { me: ME }).find((t) => t.name === "acme-api"), pending, ME);
  assert.equal(b.msgs.filter((m) => m.pending).length, 0);
  assert.equal(b.waiting, true);
  // Contesta la sesión: ya no espera y el pedido se puede olvidar.
  const reply = msg({ ts: "2026-11-26T10:40:00Z", from: "acme-api", to: ME, body: "Hecho", ...conv(ME, "acme-api") });
  const c = H.applyPending(H.sessionThreads([...MSGS, real, reply], { me: ME }).find((t) => t.name === "acme-api"), pending, ME);
  assert.equal(c.waiting, false);
  assert.equal(c.answered, true);
  // Sin pedido, el hilo queda igual.
  assert.equal(H.applyPending(acme, null, ME), acme);
});

test("fmtLead: minutos, horas, y horas con minutos", () => {
  assert.equal(H.fmtLead(45), "45 min");
  assert.equal(H.fmtLead(120), "2 h");
  assert.equal(H.fmtLead(90), "1 h 30 min");
  assert.equal(H.fmtLead(0), "0 min");
});

test("prepView: línea de la preparación de una reunión", () => {
  const timeOf = (iso) => iso.slice(11, 16);
  assert.deepEqual(H.prepView({ enabled: true, leadMin: 120, at: "2026-11-26T12:30:00Z", done: false, itemId: "p1", date: "2026-11-26" }, { timeOf, text: "Repasar la demo" }),
    { on: true, line: "Preparación 12:30 · 2 h antes", text: "Repasar la demo", leadMin: 120, done: false });
  assert.deepEqual(H.prepView({ enabled: true, leadMin: 45, at: null, done: true }, { timeOf }),
    { on: true, line: "Preparación 45 min antes", text: "", leadMin: 45, done: true });
  assert.deepEqual(H.prepView({ enabled: false, leadMin: 120 }, { timeOf }), { on: false, line: "", text: "", leadMin: 120, done: false });
  assert.equal(H.prepView(undefined, { timeOf }), null);
});

test("canPrep: solo reuniones de Outlook que no son de día completo ni canceladas", () => {
  assert.equal(H.canPrep({ id: "e1", prep: { enabled: false } }), true);
  assert.equal(H.canPrep({ id: "e1", isAllDay: true, prep: { enabled: false } }), false);
  assert.equal(H.canPrep({ id: "e1", isCancelled: true, prep: { enabled: false } }), false);
  assert.equal(H.canPrep({ id: "e1", kind: "personal" }), false);
  assert.equal(H.canPrep({ id: "e1" }), false);
});

test("parseLead: vacío es la anticipación de Ajustes; si no, minutos enteros de 0 a 1440", () => {
  assert.deepEqual(H.parseLead(""), { ok: true, value: null });
  assert.deepEqual(H.parseLead(" 90 "), { ok: true, value: 90 });
  assert.deepEqual(H.parseLead("0"), { ok: true, value: 0 });
  assert.equal(H.parseLead("1441").ok, false);
  assert.equal(H.parseLead("-5").ok, false);
  assert.equal(H.parseLead("1.5").ok, false);
  assert.equal(H.parseLead("dos").ok, false);
});

test("prepToast: el motivo del server manda; si no, qué cambió", () => {
  assert.deepEqual(H.prepToast({ enabled: false }, { ok: true, prep: { enabled: true, leadMin: 120 }, reason: "La preparación ya está hecha: no la saco." }),
    { tone: "info", text: "La preparación ya está hecha: no la saco." });
  assert.deepEqual(H.prepToast({ enabled: false }, { ok: true, prep: { enabled: false }, reason: null }), { tone: "success", text: "Preparación apagada" });
  assert.deepEqual(H.prepToast({ enabled: true }, { ok: true, prep: { enabled: true, leadMin: 120 } }), { tone: "success", text: "Preparación prendida: 2 h antes" });
  assert.deepEqual(H.prepToast({ enabled: true, leadMin: 45 }, { ok: true, prep: { enabled: true, leadMin: 45 } }), { tone: "success", text: "Anticipación guardada: 45 min antes" });
});

test("popPlace: el popover del evento queda al costado del evento y adentro del calendario", () => {
  const box = { left: 0, top: 0, width: 960, height: 800 };
  // Hay lugar a la derecha.
  assert.deepEqual(H.popPlace({ left: 100, top: 200, right: 260, bottom: 260 }, box, { w: 320, h: 300 }), { left: 268, top: 200 });
  // No entra a la derecha: va a la izquierda.
  assert.deepEqual(H.popPlace({ left: 700, top: 200, right: 860, bottom: 260 }, box, { w: 320, h: 300 }), { left: 372, top: 200 });
  // No entra abajo: sube hasta que entre.
  assert.deepEqual(H.popPlace({ left: 100, top: 700, right: 260, bottom: 760 }, box, { w: 320, h: 300 }), { left: 268, top: 488 });
  // No entra a ningún costado: queda pegado al borde izquierdo.
  assert.deepEqual(H.popPlace({ left: 10, top: 20, right: 950, bottom: 60 }, { left: 0, top: 0, width: 960, height: 800 }, { w: 320, h: 300 }), { left: 12, top: 20 });
});

test("sessionKey: igual que keyOf de lib/sessions.mjs (espacios colapsados, sin bordes, minúsculas)", () => {
  assert.equal(H.sessionKey("  Acme   API "), "acme api");
  assert.equal(H.sessionKey("acme-api"), "acme-api");
  assert.equal(H.sessionKey(null), "");
  // Un nombre con doble espacio encuentra su sesión en el registro (que guarda el nombre colapsado).
  const th = H.sessionThreads([msg({ ts: "2026-11-26T10:05:00Z", from: "acme  api", to: ME, ...conv(ME, "acme  api") })], { me: ME, sessions: [{ name: "Acme API", state: "te necesita" }] });
  assert.equal(th[0].stateLabel, "Te necesita");
});

// ----- 3.1 y 3.2: barra de git y estado de gh en Sesiones -----
test("queueKindMeta: las tarjetas del vigía de GitHub tienen su rótulo", () => {
  assert.deepEqual(H.queueKindMeta("github"), { label: "GitHub", tone: "info", icon: "external" });
});

test("queueKindMeta: la tarjeta de sesión trabada tiene su rótulo", () => {
  assert.deepEqual(H.queueKindMeta("stuck"), { label: "Sesión trabada", tone: "warning", icon: "clock" });
});

test("gitBar: rama, commits de hoy, sin commitear, PR con checks y CI", () => {
  const s = { git: { repo: true, branch: "feat/x", commitsToday: 3, uncommitted: 2 }, gh: { pr: { number: 12, checks: "green" }, ci: { status: "completed", conclusion: "failure" } } };
  assert.deepEqual(H.gitBar(s), [
    { text: "feat/x", tone: "muted", mono: true },
    { text: "3 commits hoy", tone: "muted" },
    { text: "2 sin commitear", tone: "warning" },
    { text: "PR 12: checks en verde", tone: "success" },
    { text: "CI en rojo", tone: "danger" },
  ]);
});

test("gitBar: singular, todo commiteado, HEAD suelto, checks en rojo o corriendo y CI en curso", () => {
  const one = H.gitBar({ git: { repo: true, branch: null, commitsToday: 1, uncommitted: 0 }, gh: { pr: { number: 3, checks: "red" }, ci: { status: "in_progress", conclusion: "" } } });
  assert.deepEqual(one.map((p) => p.text), ["HEAD suelto", "1 commit hoy", "Sin cambios sin commitear", "PR 3: checks en rojo", "CI corriendo"]);
  assert.equal(one[3].tone, "danger");
  const none = H.gitBar({ git: { repo: true, branch: "main", commitsToday: 0, uncommitted: 0 }, gh: { pr: { number: 4, checks: "pending" }, ci: { status: "completed", conclusion: "success" } } });
  assert.deepEqual(none.map((p) => p.text), ["main", "Sin commits hoy", "Sin cambios sin commitear", "PR 4: checks corriendo", "CI en verde"]);
  assert.deepEqual(H.gitBar({ git: { repo: true, branch: "main", commitsToday: 0, uncommitted: 0 }, gh: { pr: { number: 5, checks: "none" }, ci: null } }).at(-1).text, "PR 5");
});

test("gitBar: sin datos no muestra nada; carpeta sin repo o git con error, una sola línea", () => {
  assert.deepEqual(H.gitBar({}), []);
  assert.deepEqual(H.gitBar(null), []);
  assert.deepEqual(H.gitBar({ git: { repo: false, error: null } }), [{ text: "La carpeta no es un repo de git", tone: "muted" }]);
  assert.deepEqual(H.gitBar({ git: { repo: false, error: "timeout" } }), [{ text: "No pude leer git en esta carpeta", tone: "muted" }]);
});

test("ghStatusText: aviso de gh en Sesiones, nunca pide credenciales", () => {
  assert.equal(H.ghStatusText({ status: "sin-auth" }), "Conectá gh con gh auth login");
  assert.equal(H.ghStatusText({ status: "sin-gh" }), "No encontré gh (GitHub CLI): instalalo y conectalo con gh auth login");
  assert.equal(H.ghStatusText({ status: "error" }), "No pude consultar GitHub con gh; reintento en 5 minutos");
  assert.equal(H.ghStatusText({ status: "ok" }), "");
  assert.equal(H.ghStatusText(null), "");
});
