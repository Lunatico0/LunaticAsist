import "./helpers/profile.mjs";
// Router de mensajes: qué va a una terminal, qué se contesta local, qué es consulta rápida
// y qué sigue al chat como siempre.
import { test } from "node:test";
import assert from "node:assert/strict";
import { routeMessage, quickPendingFor, normalizeFarewell, QUICK_TTL_MS, QUICK_MAX_CHARS } from "../lib/router.mjs";

test("routeMessage: los comandos interactivos van a una terminal con el texto tal cual", () => {
  for (const c of ["login", "logout", "design-login", "permissions", "doctor", "terminal-setup", "ide", "status", "resume", "hooks", "agents", "memory", "plugin"]) {
    assert.deepEqual(routeMessage(`/${c}`), { kind: "terminal", command: `/${c}` }, c);
  }
  assert.deepEqual(routeMessage("  /Login  "), { kind: "terminal", command: "/Login" }, "mayúsculas y espacios");
  assert.deepEqual(routeMessage("/resume abc-123"), { kind: "terminal", command: "/resume abc-123" }, "con argumentos también");
});

test("routeMessage: /mcp y /config van a la terminal solo pelados", () => {
  assert.deepEqual(routeMessage("/mcp"), { kind: "terminal", command: "/mcp" });
  assert.deepEqual(routeMessage("/config"), { kind: "terminal", command: "/config" });
  assert.equal(routeMessage("/mcp reconnect x").kind, "chat");
  assert.equal(routeMessage("/config set theme dark").kind, "chat");
});

test("routeMessage: el resto de los comandos y los mensajes comunes siguen al chat", () => {
  for (const t of ["/model opus", "/model", "/acme-daily-log", "/compact", "hola", "", "  ", "login", "a /login", "/", "//login"]) {
    assert.deepEqual(routeMessage(t), { kind: "chat" }, JSON.stringify(t));
  }
});

test("routeMessage: /estado es local; /teams y /hoy son consulta rápida, solo pelados", () => {
  assert.deepEqual(routeMessage("/estado"), { kind: "local", command: "estado" });
  assert.deepEqual(routeMessage("/Estado "), { kind: "local", command: "estado" });
  assert.deepEqual(routeMessage("/teams"), { kind: "quick", command: "teams" });
  assert.deepEqual(routeMessage("/hoy"), { kind: "quick", command: "hoy" });
  assert.equal(routeMessage("/teams de ayer").kind, "chat");
  assert.equal(routeMessage("/hoy y mañana").kind, "chat");
  assert.equal(routeMessage("/estado del vivo").kind, "chat");
});

test("routeMessage: /receta es local, pelada o con argumentos (3.4)", () => {
  assert.deepEqual(routeMessage("/receta"), { kind: "local", command: "receta", args: "" });
  assert.deepEqual(routeMessage("/Receta  revisar-pr demo-api-1 pr=12 "), { kind: "local", command: "receta", args: "revisar-pr demo-api-1 pr=12" });
  assert.equal(routeMessage("/recetas").kind, "chat");
});

test("routeMessage: despedida exacta, normalizada (mayúsculas, espacios, puntuación final, acentos)", () => {
  for (const t of ["hasta mañana", "Hasta mañana!", "  HASTA   MAÑANA.  ", "hasta manana", "chau", "Chau!!", "chau.", "nos vemos mañana", "Nos vemos manana...", "buenas noches", "Buenas noches!", "¡Buenas noches!"]) {
    assert.deepEqual(routeMessage(t), { kind: "local", command: "farewell" }, JSON.stringify(t));
  }
});

test("routeMessage: una despedida con un pedido NO es despedida", () => {
  for (const t of ["hasta mañana, hacé X", "chau, mandale a Juan", "buenas noches. Antes, revisá el plan", "chau chau", "chauu", "hasta"]) {
    assert.deepEqual(routeMessage(t), { kind: "chat" }, JSON.stringify(t));
  }
});

test("routeMessage: reservar foco y proponer horarios son consulta rápida con lo que se entendió (4.3)", () => {
  assert.deepEqual(routeMessage("Reservame foco a la tarde"), { kind: "quick", command: "foco", args: { personal: false, period: "tarde", dayOffset: 0, minutes: 60 } });
  assert.deepEqual(routeMessage("  bloqueame foco personal mañana "), { kind: "quick", command: "foco", args: { personal: true, period: "dia", dayOffset: 1, minutes: 60 } });
  assert.deepEqual(routeMessage("Proponele a Ana Gomez tres horarios"), { kind: "quick", command: "horarios", args: { name: "Ana Gomez", minutes: 30 } });
  for (const t of ["qué es el modo foco", "contame del foco", "/foco", "tres horarios"]) assert.deepEqual(routeMessage(t), { kind: "chat" }, t);
});

test("routeMessage: \"acordate de que en <proyecto> ...\" es local y va a la memoria de ese proyecto (5.1)", () => {
  const mem = (project, text) => ({ kind: "local", command: "memoria", args: { project, text } });
  assert.deepEqual(routeMessage("Acordate de que en demo-api los PR van contra develop"), mem("demo-api", "los PR van contra develop"));
  assert.deepEqual(routeMessage("acuérdate que en demo-web: Gina aprueba los deploys"), mem("demo-web", "Gina aprueba los deploys"));
  assert.deepEqual(routeMessage("Recordá que en Demo API, no tocar el módulo viejo"), mem("Demo API", "no tocar el módulo viejo"));
  assert.deepEqual(routeMessage("recorda de que en demo-api usamos pnpm"), mem("demo-api", "usamos pnpm"));
  assert.deepEqual(routeMessage("acordate de que en demo-api los PR van contra develop, no main"), mem("demo-api", "los PR van contra develop, no main"), "una coma lejos no corta el proyecto");
  for (const t of ["acordate de que mañana hay daily", "acordate de que en la reunión hablamos de X", "acordate de que en demo-api", "acordate de llamar a Gina", "no te acordás de que en demo-api ..."]) {
    assert.deepEqual(routeMessage(t), { kind: "chat" }, t);
  }
});

test("routeMessage: \"nota: ...\" y \"plan: ...\" se guardan sin Claude (5.3)", () => {
  assert.deepEqual(routeMessage("nota: filtro por fecha en el inbox"), { kind: "local", command: "nota", args: { text: "filtro por fecha en el inbox" } });
  assert.deepEqual(routeMessage("  Nota:Botón de copiar más grande "), { kind: "local", command: "nota", args: { text: "Botón de copiar más grande" } });
  assert.deepEqual(routeMessage("plan: llamar al proveedor"), { kind: "local", command: "plan", args: { text: "llamar al proveedor" } });
  assert.deepEqual(routeMessage("PLAN : revisar el deploy"), { kind: "local", command: "plan", args: { text: "revisar el deploy" } });
  for (const t of ["nota:", "plan:   ", "una nota: algo", "el plan: algo", "notas: algo", "nota sin dos puntos"]) {
    assert.deepEqual(routeMessage(t), { kind: "chat" }, t);
  }
});

test("normalizeFarewell: minúsculas, sin acentos, espacios colapsados, sin puntuación final", () => {
  assert.equal(normalizeFarewell("  ¡Hasta   MAÑANA!!  "), "hasta manana");
  assert.equal(normalizeFarewell("Buenas noches..."), "buenas noches");
  assert.equal(normalizeFarewell("hasta mañana, hacé X"), "hasta manana, hace x");
});

const NOW = new Date("2026-11-23T13:00:00Z");
const ago = (min) => new Date(NOW.getTime() - min * 60000).toISOString();

test("quickPendingFor: dentro de los 10 minutos devuelve la línea compacta", () => {
  assert.equal(QUICK_TTL_MS, 10 * 60 * 1000);
  const line = quickPendingFor(NOW, { command: "teams", text: "Juan pidió el build de Kiosko.", at: ago(3) });
  assert.match(line, /^\[Consulta rápida \(\/teams\) de hace 3 min/);
  assert.match(line, /Juan pidió el build de Kiosko\.\]$/);
  assert.doesNotMatch(line, /[–—]/);
});

test("quickPendingFor: vencido, consumido, futuro o vacío no devuelve nada", () => {
  assert.equal(quickPendingFor(NOW, { command: "hoy", text: "x", at: ago(11) }), null, "vencido");
  assert.equal(quickPendingFor(NOW, { command: "hoy", text: "x", at: ago(10.1) }), null, "apenas vencido");
  assert.equal(quickPendingFor(NOW, { command: "hoy", text: "x", at: ago(2), consumed: true }), null, "consumido");
  assert.equal(quickPendingFor(NOW, { command: "hoy", text: "x", at: new Date(NOW.getTime() + 60000).toISOString() }), null, "futuro");
  assert.equal(quickPendingFor(NOW, null), null);
  assert.equal(quickPendingFor(NOW, undefined), null);
  assert.equal(quickPendingFor(NOW, { command: "hoy", text: "   ", at: ago(1) }), null, "sin texto");
});

test("quickPendingFor: la línea nunca pasa del tope de caracteres", () => {
  assert.ok(QUICK_MAX_CHARS <= 600);
  const line = quickPendingFor(NOW, { command: "hoy", text: "palabra ".repeat(400), at: ago(1) });
  assert.ok(line.length <= QUICK_MAX_CHARS, String(line.length));
  assert.match(line, /\.\.\.\]$/);
});
