import "./helpers/profile.mjs";
// launcher.mjs: argumentos y la marca de "Trabajo hoy" (por el server si corre, o en el estado si no).
// Importar launcher.mjs no arranca nada: main() solo corre cuando es el punto de entrada.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

const DATA = mkdtempSync(path.join(tmpdir(), "asis-launcher-"));
process.env.ASISTENTE_DATA = DATA;
const { parseLauncherArgs, markWorkToday } = await import("../launcher.mjs");

test("parseLauncherArgs: sin argumentos todo apagado", () => {
  assert.deepEqual(parseLauncherArgs([]), { morning: false, noBrowser: false, workToday: false });
});

test("parseLauncherArgs: --work-today, --morning y --no-browser", () => {
  assert.deepEqual(parseLauncherArgs(["--work-today"]), { morning: false, noBrowser: false, workToday: true });
  assert.deepEqual(parseLauncherArgs(["--morning", "--no-browser"]), { morning: true, noBrowser: true, workToday: false });
  assert.deepEqual(parseLauncherArgs(["--work-today", "--morning"]), { morning: true, noBrowser: false, workToday: true });
  assert.equal(parseLauncherArgs(["--work-todayy"]).workToday, false);
});

test("markWorkToday: con el server prendido le pide la marca al server y no escribe el estado", async () => {
  writeFileSync(path.join(DATA, "state.json"), JSON.stringify({ x: 1 }));
  const calls = [];
  const fetchImpl = async (url, opts) => { calls.push({ url, opts }); return { ok: true, status: 200, json: async () => ({ ok: true, workToday: true }) }; };
  const r = await markWorkToday({ isUp: async () => true, fetchImpl, base: "http://127.0.0.1:1" });
  assert.equal(r.ok, true);
  assert.equal(r.via, "server");
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, "http://127.0.0.1:1/api/work-today");
  assert.equal(calls[0].opts.method, "POST");
  assert.deepEqual(JSON.parse(calls[0].opts.body), { on: true });
  assert.deepEqual(JSON.parse(readFileSync(path.join(DATA, "state.json"), "utf8")), { x: 1 });
});

test("markWorkToday: si el server responde error no escribe el estado por su cuenta", async () => {
  writeFileSync(path.join(DATA, "state.json"), JSON.stringify({ x: 2 }));
  const fetchImpl = async () => ({ ok: false, status: 404, json: async () => ({}) });
  const r = await markWorkToday({ isUp: async () => true, fetchImpl, base: "http://127.0.0.1:1" });
  assert.equal(r.ok, false);
  assert.match(r.error, /404/);
  assert.deepEqual(JSON.parse(readFileSync(path.join(DATA, "state.json"), "utf8")), { x: 2 });
});

test("markWorkToday: con el server apagado escribe la marca en el estado sin pisar lo demás", async () => {
  writeFileSync(path.join(DATA, "state.json"), JSON.stringify({ x: 3, closing: { date: "2026-11-20" } }));
  let fetched = false;
  const r = await markWorkToday({ isUp: async () => false, fetchImpl: async () => { fetched = true; }, now: new Date("2026-11-21T15:00:00Z") });
  assert.equal(fetched, false);
  assert.equal(r.ok, true);
  assert.equal(r.via, "local");
  assert.deepEqual(JSON.parse(readFileSync(path.join(DATA, "state.json"), "utf8")), { x: 3, closing: { date: "2026-11-20" }, workToday: "2026-11-21" });
});
