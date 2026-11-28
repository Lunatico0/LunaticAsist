import "./helpers/profile.mjs";
// Hoy renovado: tarjeta de estado del dia, cola Ahora/Despues, sesiones plegables, chips por momento.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import * as H from "../public/hoy.js";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const app = readFileSync(path.join(ROOT, "public", "app.js"), "utf8").replace(/\r\n/g, "\n");
const css = readFileSync(path.join(ROOT, "public", "app.css"), "utf8").replace(/\r\n/g, "\n");
const dash = new RegExp(`[${String.fromCharCode(0x2013, 0x2014)}]`);

function body(src, signature) {
  const i = src.indexOf(signature);
  assert.ok(i >= 0, `no encuentro ${signature}`);
  const end = src.indexOf("\n}\n", i);
  return src.slice(i, end);
}

// ----- isWorkCard / splitQueue -----
test("isWorkCard: inbox, nov y los tipos de trabajo de la cola", () => {
  assert.equal(H.isWorkCard({ src: "inbox" }), true);
  assert.equal(H.isWorkCard({ src: "nov" }), true);
  for (const kind of ["teams", "mail", "planner", "followup", "github"]) assert.equal(H.isWorkCard({ src: "queue", kind }), true, kind);
  assert.equal(H.isWorkCard({ src: "queue", kind: "stuck" }), false);
  assert.equal(H.isWorkCard({ src: "queue", kind: "personal" }), false);
  assert.equal(H.isWorkCard({}), false);
  assert.equal(H.isWorkCard(null), false);
});

test("splitQueue: con trabajo prendido todo es ahora; si no, lo de trabajo espera, en orden", () => {
  const cards = [{ id: 1, src: "queue", kind: "teams" }, { id: 2, src: "queue", kind: "stuck" }, { id: 3, src: "inbox" }, { id: 4, src: "queue", kind: "personal" }];
  const on = H.splitQueue(cards, true);
  assert.deepEqual(on.now.map((c) => c.id), [1, 2, 3, 4]);
  assert.deepEqual(on.later, []);
  const off = H.splitQueue(cards, false);
  assert.deepEqual(off.now.map((c) => c.id), [2, 4]);
  assert.deepEqual(off.later.map((c) => c.id), [1, 3]);
});

// ----- nextWorkday -----
test("nextWorkday: manana, el lunes, vacaciones y sin dia", () => {
  // 2026-11-27 es viernes
  assert.deepEqual(H.nextWorkday("2026-11-24"), { key: "2026-11-25", label: "mañana", short: "Mañana", until: "a mañana" });
  assert.deepEqual(H.nextWorkday("2026-11-27"), { key: "2026-11-30", label: "el lunes", short: "El lunes", until: "al lunes" });
  const vac = H.nextWorkday("2026-11-24", { vacationUntil: "2026-11-27" });
  assert.equal(vac.key, "2026-11-30");
  assert.equal(vac.label, "el lunes");
  const none = H.nextWorkday("2026-11-24", { workdays: [] });
  assert.deepEqual(none, { key: null, label: "más adelante", short: "Después", until: "para después" });
  assert.equal(H.nextWorkday("2026-11-24", { workdays: [3] }).label, "mañana");
  assert.equal(H.nextWorkday("2026-11-25", { workdays: [3] }).label, "el miércoles");
});

// ----- dayStatus -----
const NEXT = { label: "el lunes" };
test("dayStatus: laboral, con 'Solo por hoy' si fue prendido a mano", () => {
  const a = H.dayStatus({ reason: null, workToday: false, todayKey: "2026-11-24", closeTime: "18:00", next: NEXT });
  assert.deepEqual(a, { mode: "laboral", title: "Martes · trabajando hasta las 18:00", sub: "Miro Teams, Outlook y Planner. Te aviso de reuniones, PRs y menciones.", action: "cut" });
  const b = H.dayStatus({ reason: null, workToday: true, todayKey: "2026-11-24", closeTime: "18:00", next: NEXT });
  assert.equal(b.sub, "Solo por hoy. Miro Teams, Outlook y Planner. Te aviso de reuniones, PRs y menciones.");
});

test("dayStatus: los motivos que dejan el dia libre", () => {
  const f = (reason) => H.dayStatus({ reason, workToday: false, todayKey: "2026-11-28", closeTime: "18:00", next: NEXT });
  assert.deepEqual(f("personal"), { mode: "libre", title: "Sábado · sin trabajo hoy", sub: "No miro Teams, Outlook ni Planner hasta el lunes. Lo tuyo y las sesiones siguen andando.", action: "work" });
  assert.deepEqual(f("no-habil"), { mode: "libre", title: "Sábado · fuera de horario", sub: "No miro Teams, Outlook ni Planner hasta el lunes. Lo tuyo y las sesiones siguen andando.", action: "work" });
  assert.deepEqual(f("vacaciones"), { mode: "libre", title: "Sábado · de vacaciones", sub: "No miro Teams, Outlook ni Planner hasta el lunes. Lo tuyo y las sesiones siguen andando.", action: "work" });
  assert.deepEqual(f("cerrado-hoy"), { mode: "libre", title: "Sábado · cerrado por hoy", sub: "Corté lo automático hasta el lunes. Lo tuyo y las sesiones siguen andando.", action: null });
  assert.deepEqual(f("inactivo"), { mode: "libre", title: "Asistente apagado", sub: "No corre nada automático. Lo prendés en Ajustes.", action: "ajustes" });
});

test("dayStatus: sin trabajo y cerrado en un dia habil dicen hasta mañana", () => {
  const MAN = { key: "2026-11-25", label: "mañana", short: "Mañana", until: "a mañana" };
  const f = (reason) => H.dayStatus({ reason, workToday: false, todayKey: "2026-11-24", closeTime: "18:00", next: MAN });
  assert.equal(f("personal").sub, "No miro Teams, Outlook ni Planner hasta mañana. Lo tuyo y las sesiones siguen andando.");
  assert.equal(f("cerrado-hoy").sub, "Corté lo automático hasta mañana. Lo tuyo y las sesiones siguen andando.");
});

// ----- sessionsSummary -----
test("sessionsSummary: grupos en orden, sin cerradas, con puntos", () => {
  assert.deepEqual(H.sessionsSummary([]), { dots: [], text: "Ninguna abierta" });
  assert.deepEqual(H.sessionsSummary([{ state: "cerrada" }]), { dots: [], text: "Ninguna abierta" });
  const s = H.sessionsSummary([{ state: "en espera" }, { state: "te necesita" }, { state: "trabajando" }, { state: "respondió" }, { state: "cerrada" }, { state: "inactiva" }]);
  assert.deepEqual(s.dots, ["success", "warning", "info", "muted", "muted"]);
  assert.equal(s.text, "1 trabajando · 1 te necesita · 1 respondió · 2 quietas");
  const m = H.sessionsSummary([{ state: "te necesita" }, { state: "te necesita" }, { state: "respondió" }, { state: "respondió" }]);
  assert.equal(m.text, "2 te necesitan · 2 respondieron");
  assert.equal(H.sessionsSummary(Array.from({ length: 12 }, () => ({ state: "trabajando" }))).dots.length, 8);
});

// ----- isLongQuote -----
test("isLongQuote: mas de 150 caracteres o mas de 4 lineas", () => {
  assert.equal(H.isLongQuote("corto"), false);
  assert.equal(H.isLongQuote("a".repeat(151)), true);
  assert.equal(H.isLongQuote("a".repeat(150)), false);
  assert.equal(H.isLongQuote("1\n2\n3\n4"), false);
  assert.equal(H.isLongQuote("1\n2\n3\n4\n5"), true);
  assert.equal(H.isLongQuote(""), false);
  assert.equal(H.isLongQuote(undefined), false);
});

// ----- app.js -----
test("app: tarjeta de estado del dia reemplaza alertsHtml y workTodayBlock", () => {
  assert.match(app, /function dayCardHtml\(/);
  assert.doesNotMatch(app, /alertsHtml|workTodayBlock/);
  assert.match(app, /class="lg-glass now-card"/);
  assert.match(app, /aria-label="Cómo está tu día"/);
});

test("app: los chips de Teams y notificaciones solo en modo laboral", () => {
  const b = body(app, "function dayCardHtml(");
  assert.match(b, /mode === "laboral"/);
  assert.match(b, /data-issue="teams"/);
  assert.match(b, /data-issue="watcher"/);
  assert.ok(b.indexOf('mode === "laboral"') < b.indexOf('data-issue="teams"'));
});

test("app: cola con Ahora y despues, y sesiones plegables", () => {
  assert.match(app, /data-q-filter/);
  assert.match(app, /H\.splitQueue\(/);
  assert.match(app, /function shownQueue\(/);
  assert.match(app, /data-q-full/);
  assert.match(app, /data-ses-toggle/);
  assert.match(app, /lunatic\.hoy\.sesOpen/);
  assert.match(app, /class="lg-glass s-bar"/);
  assert.doesNotMatch(app, /de Claude Code, por proyecto/);
});

test("app: pedidos rapidos por momento", () => {
  assert.match(app, /const CHAT_CHIPS = \[/);
  assert.match(app, /Anotar una idea/);
  assert.match(app, /Evento personal/);
  assert.match(app, /Recordame \$\{[^}]*label\}/);
  assert.match(app, /function paintChatChips\(/);
  assert.match(app, /function chatChipsHtml\(/);
});

test("app: el Ahorro solo vive en la pastilla de uso", () => {
  assert.doesNotMatch(body(app, "function savingChips("), /tb-saving/);
  assert.doesNotMatch(app, /tb-saving/);
  assert.doesNotMatch(body(app, "function composerHintText("), /Ahorro/);
  assert.doesNotMatch(body(app, "function liveHtml("), /Ahorro/);
  assert.match(body(app, "function usagePill("), /El chat sigue con tu modelo; lo de fondo pasa a Haiku\./);
});

test("css: lo nuevo existe y lo viejo se fue", () => {
  for (const sel of [".now-card", ".now-top", ".issue", ".seg-sm", ".q-wait", ".s-bar", ".ses-h", ".chev"]) assert.ok(css.includes(sel), sel);
  assert.doesNotMatch(css, /\.tb-saving/);
  assert.doesNotMatch(css, /\.s-foot/);
  assert.match(css, /\.quote\[data-clamp="true"\]/);
});

test("sin guiones largos ni medios en lo nuevo", () => {
  const tests = readFileSync(path.join(ROOT, "test", "hoy-renovado.test.mjs"), "utf8");
  assert.doesNotMatch(tests, dash);
  for (const t of [H.dayStatus({ reason: "inactivo" }).sub, H.nextWorkday("2026-11-27").label]) assert.doesNotMatch(String(t), dash);
});
