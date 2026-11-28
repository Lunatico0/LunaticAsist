import "./helpers/profile.mjs";
// A3, Calendario: Proponer horarios. La lógica pura (mensaje con los huecos tildados, cuándo se puede
// abrir Teams, a dónde va) vive en public/app.js, que no se puede importar en Node: se toma el texto de
// cada función y se evalúa sola, con T y H (los módulos del navegador) inyectados.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import * as T from "../lib/time.mjs";
import * as H from "../public/hoy.js";
import { proposeMessage } from "../lib/slots.mjs";
import { getProfile } from "../lib/profile.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const src = readFileSync(path.join(ROOT, "public", "app.js"), "utf8");
const TZ = getProfile().locale.tzLabel;

function pick(name) {
  const m = new RegExp(`(?:^|\\n)((?:async )?function ${name}\\(.*?\\r?\\n}|const ${name} = .*?;)(?=\\r?\\n)`, "s").exec(src);
  assert.ok(m, `public/app.js tiene ${name}`);
  return m[1];
}
const load = (names, ret) => new Function("T", "H", `${names.map(pick).join("\n")}\nreturn ${ret};`)(T, H);

const SLOTS = [
  { start: "2026-12-01T13:00:00.000Z", end: "2026-12-01T13:30:00.000Z" },
  { start: "2026-12-02T14:00:00.000Z", end: "2026-12-02T14:30:00.000Z" },
  { start: "2026-12-03T15:00:00.000Z", end: "2026-12-03T15:30:00.000Z" },
];

test("proposeMessageText: igual que el mensaje del chat (proposeMessage) con los tres huecos", () => {
  const { proposeMessageText } = load(["proposeSlotLabel", "proposeMessageText"], "{ proposeMessageText }");
  assert.equal(proposeMessageText("Ana Gomez", SLOTS, 30, TZ), proposeMessage("Ana Gomez", SLOTS, 30));
});

test("proposeMessageText: solo arma con los huecos que le pasan (los tildados) y ajusta el plural", () => {
  const { proposeMessageText } = load(["proposeSlotLabel", "proposeMessageText"], "{ proposeMessageText }");
  const two = proposeMessageText("Ana", [SLOTS[0], SLOTS[2]], 30, TZ);
  assert.equal(two, proposeMessage("Ana", [SLOTS[0], SLOTS[2]], 30));
  assert.match(two, /dos horarios/);
  assert.equal(two.split("\n").filter((l) => l.startsWith("- ")).length, 2);
  assert.match(proposeMessageText("Ana", [SLOTS[1]], 30, TZ), /un horario/);
  assert.doesNotMatch(two, new RegExp("[\\u2013\\u2014]"));
});

test("proposeReady: sin nombre o sin ningún hueco tildado no se puede abrir Teams", () => {
  const { proposeReady } = load(["proposeReady"], "{ proposeReady }");
  assert.equal(proposeReady("Ana", [true, true, true]), true);
  assert.equal(proposeReady("Ana", [false, true, false]), true);
  assert.equal(proposeReady("", [true, true, true]), false);
  assert.equal(proposeReady("   ", [true]), false);
  assert.equal(proposeReady("Ana", [false, false, false]), false);
  assert.equal(proposeReady("Ana", []), false);
});

test("proposePlan: con mail abre el chat de Teams con el texto; con un nombre copia el texto y abre Teams", () => {
  const { proposePlan } = load(["PROPOSE_TEAMS", "proposePlan"], "{ proposePlan }");
  assert.deepEqual(proposePlan("ana@acme.example", "Hola\n- lunes"), { url: H.teamsChatLink("ana@acme.example", "Hola\n- lunes"), copy: false });
  assert.deepEqual(proposePlan("Ana Gomez", "Hola"), { url: "https://teams.microsoft.com/", copy: true });
});

test("Calendario: el botón Proponer horarios está en la barra, al lado de Reservar foco, y su click abre el diálogo", () => {
  assert.match(src, /btn\("Reservar foco"[^\n]*data-focus-open"[^\n]*\)\}\$\{btn\("Proponer horarios", \{ variant: "glass", size: "sm", icon: "user", attrs: "data-propose-open" \}\)/);
  assert.match(src, /if \(e\.target\.closest\("\[data-propose-open\]"\)\) return openProposeDialog\(\);/);
  assert.match(src, /async function openProposeDialog\(/);
  assert.match(src, /api\("GET", "\/api\/slots\/focus\?minutes=30"\)/);
  assert.match(src, /Abrir en Teams con el mensaje/);
  assert.match(src, /No encontré huecos libres en los próximos días\./);
});

test("proposeSlots: cada hueco libre se recorta a la duración de la reunión, desde su inicio, y como mucho tres", () => {
  const { proposeSlots } = load(["proposeSlots"], "{ proposeSlots }");
  const free = [
    { start: "2026-11-30T12:00:00.000Z", end: "2026-11-30T15:00:00.000Z" },
    { start: "2026-11-30T19:45:00.000Z", end: "2026-11-30T21:00:00.000Z" },
    { start: "2026-12-01T12:00:00.000Z", end: "2026-12-01T14:00:00.000Z" },
    { start: "2026-12-02T12:00:00.000Z", end: "2026-12-02T14:00:00.000Z" },
  ];
  assert.deepEqual(proposeSlots(free, 30), [
    { start: "2026-11-30T12:00:00.000Z", end: "2026-11-30T12:30:00.000Z" },
    { start: "2026-11-30T19:45:00.000Z", end: "2026-11-30T20:15:00.000Z" },
    { start: "2026-12-01T12:00:00.000Z", end: "2026-12-01T12:30:00.000Z" },
  ]);
  assert.deepEqual(proposeSlots(undefined, 30), []);
});
