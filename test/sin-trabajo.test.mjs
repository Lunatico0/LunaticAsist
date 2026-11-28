import "./helpers/profile.mjs";
// "Sin trabajo hoy": el servidor corta lo de trabajo con workFlowOn y la app lo ofrece en el chip,
// el popover de uso y Ajustes. Lectura de fuente, al estilo de topbar-narrow.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const read = (...p) => readFileSync(path.join(ROOT, ...p), "utf8").replace(/\r\n/g, "\n");
const server = read("server.mjs");
const app = read("public", "app.js");
const chatSrc = read("lib", "chat.mjs");

/** Cuerpo de una funcion de primer nivel: desde su firma hasta la primera llave de cierre en columna 0. */
function body(src, signature) {
  const i = src.indexOf(signature);
  assert.ok(i >= 0, `no encuentro ${signature}`);
  const end = src.indexOf("\n}\n", i);
  return src.slice(i, end);
}

test("el arranque del dia solo va si lo de trabajo corre", () => {
  assert.match(chatSrc, /dayStartPending\(now\) && workFlowOn\(now, settings, await getState\(\)\)/);
});

test("server: onNovedad, plannerTick, watchTick y artifactTick vuelven si esta fuera del flujo de trabajo", () => {
  for (const sig of ["async function onNovedad(", "async function plannerTick(", "function watchTick(", "async function artifactTick("]) {
    assert.match(body(server, sig), /workFlowOn\(/, sig);
  }
});

test("server: onNovedad guarda el cursor antes de cortar, asi al volver no relee lo viejo", () => {
  const b = body(server, "async function onNovedad(");
  assert.ok(b.indexOf("wpnCursor") < b.indexOf("workFlowOn("), "el cursor se guarda primero");
  assert.ok(b.indexOf("workFlowOn(") < b.indexOf("updateNovedades"), "el corte va antes de guardar la novedad");
});

test("server: el Sincronizar ahora manual y las respuestas de sesiones no se cortan", () => {
  assert.doesNotMatch(body(server, "async function importRepliesFromTranscripts("), /workFlowOn\(/);
  assert.doesNotMatch(body(server, "function livenessTick("), /workFlowOn\(/);
});

test("app: el chip dice 'Sin trabajo hoy'", () => {
  assert.match(app, /personal: \["info", "Sin trabajo hoy"\]/);
});

test("app: el popover de uso tiene los switches Sin trabajo hoy y Widget, y la barra los maneja", () => {
  const pop = body(app, "function usagePop(");
  assert.match(pop, /data-personal-mode="\$\{[^}]*\}"/);
  assert.match(pop, /data-pop-widget/);
  assert.match(pop, /role="switch"/);
  assert.match(pop, /aria-labelledby="l-pop-personal"/);
  assert.match(pop, /aria-labelledby="l-pop-widget"/);
  const click = body(app, "async function topClick(");
  assert.match(click, /\[data-personal-mode\]/);
  assert.match(click, /setPersonalMode\(/);
  assert.match(click, /\[data-pop-widget\]/);
  assert.match(click, /\/api\/settings", \{ widget: /);
});

test("app: los textos ya no dicen 'Modo personal' y Ajustes habla de Sin trabajo hoy", () => {
  assert.doesNotMatch(app, /Modo personal/i);
  assert.match(app, /Sin trabajo hoy \(hasta las 00:00\)/);
  const hoy = read("public", "hoy.js");
  assert.match(app, /H\.dayStatus\(/, "la tarjeta del día sale de dayStatus");
  assert.match(hoy, /sin trabajo hoy`/);
  assert.match(app, /Listo: sin trabajo hasta las 00:00/);
  assert.match(hoy, /No miro Teams, Outlook ni Planner hasta \$\{nextLabel\}/);
  assert.match(app, /Apagado, la app sale del flujo de trabajo/);
  assert.match(app, /Hasta esa fecha la app queda fuera del flujo de trabajo/);
});

test("sin guiones largos ni medios en lo que se agrega", () => {
  assert.doesNotMatch(read("test", "sin-trabajo.test.mjs").replace(/\u201[34]/g, ""), /[\u2013\u2014]/);
});
