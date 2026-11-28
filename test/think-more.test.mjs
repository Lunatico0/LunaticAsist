import "./helpers/profile.mjs";
// B7: "Pensar más" manda un turno con opus aunque haya modo ahorro, y no va por el proceso vivo
// (arrancó con otro modelo): va por claude -p con --resume y --model opus.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

process.env.ASISTENTE_DATA = mkdtempSync(path.join(tmpdir(), "asis-think-"));
const chat = await import("../lib/chat.mjs");
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const appSrc = readFileSync(path.join(ROOT, "public", "app.js"), "utf8");
const serverSrc = readFileSync(path.join(ROOT, "server.mjs"), "utf8");

const noop = () => {};
const settings = { provider: "claude", autoFallback: false, models: { chat: "opus" } };
const argAfter = (args, flag) => { const i = args.indexOf(flag); return i >= 0 ? args[i + 1] : null; };

function setup() {
  const calls = [];
  const liveRuns = [];
  chat.setClaudeRunner(({ args }) => {
    calls.push(args);
    return { promise: Promise.resolve({ live: false, code: 0, limited: false, stderr: "", timedOut: false, cancelled: false, result: { ok: true, text: "Mi señor, listo.", cost: 0.01 } }), cancel: noop };
  });
  chat.setLiveRunner(async () => ({ run: () => { liveRuns.push(1); return { promise: Promise.resolve({ live: true, code: 0, limited: false, stderr: "", timedOut: false, cancelled: false, result: { ok: true, text: "vivo", cost: 0.01 } }), cancel: noop }; }, sessionId: null, primed: false }));
  return { calls, liveRuns };
}

test("sendChat con think: va por claude -p con --model opus, aunque haya modo ahorro y un vivo", async () => {
  const { calls, liveRuns } = setup();
  const conv = await chat.newConversation();
  await chat.sendChat({ convId: conv.id, text: "pensá esto", settings, send: noop, think: true, saving: true });
  assert.equal(liveRuns.length, 0, "no usa el vivo");
  assert.equal(calls.length, 1);
  assert.equal(argAfter(calls[0], "--model"), "opus");
});

test("sendChat sin think y con modo ahorro: el chat en opus baja a sonnet", async () => {
  const { calls } = setup();
  chat.setLiveRunner(async () => null);
  const conv = await chat.newConversation();
  await chat.sendChat({ convId: conv.id, text: "hola", settings, send: noop, saving: true });
  assert.equal(argAfter(calls[0], "--model"), "sonnet");
  const conv2 = await chat.newConversation();
  await chat.sendChat({ convId: conv2.id, text: "hola", settings, send: noop });
  assert.equal(argAfter(calls[1], "--model"), "opus", "sin ahorro queda el elegido");
});

test("sendChat sin think usa el vivo si está", async () => {
  const { calls, liveRuns } = setup();
  const conv = await chat.newConversation();
  await chat.sendChat({ convId: conv.id, text: "hola", settings, send: noop });
  assert.equal(liveRuns.length, 1);
  assert.equal(calls.length, 0);
});

test("server: el POST del chat lee think y lo pasa a sendChat", () => {
  assert.match(serverSrc, /think:\s*think/);
  assert.match(serverSrc, /body\.think|think\s*=\s*think === true|think === true/);
});

// ----- botón en app.js -----
function pick(name) {
  const m = new RegExp(`(?:^|\\n)((?:async )?function ${name}\\(.*?\\r?\\n})(?=\\r?\\n)`, "s").exec(appSrc);
  assert.ok(m, `public/app.js tiene ${name}`);
  return m[1];
}
const thinkMoreDisabled = new Function(`${pick("thinkMoreDisabled")}\nreturn thinkMoreDisabled;`)();
const withThink = new Function(`${pick("withThink")}\nreturn withThink;`)();

test("thinkMoreDisabled: vacío, respondiendo, nota: y plan: deshabilitan el botón", () => {
  assert.equal(thinkMoreDisabled("", false), true);
  assert.equal(thinkMoreDisabled("   ", false), true);
  assert.equal(thinkMoreDisabled("hola", true), true);
  assert.equal(thinkMoreDisabled("nota: algo", false), true);
  assert.equal(thinkMoreDisabled("Plan : algo", false), true);
  assert.equal(thinkMoreDisabled("planificá la semana", false), false);
  assert.equal(thinkMoreDisabled("hola", false), false);
});

test("withThink: suma think true solo cuando se pide", () => {
  assert.deepEqual(withThink({ text: "a" }, true), { text: "a", think: true });
  assert.deepEqual(withThink({ text: "a" }, false), { text: "a" });
});

test("app.js: Pensar más manda con think y conserva su tooltip", () => {
  assert.match(appSrc, /data-think/);
  assert.match(appSrc, /Pensar más: manda este mensaje con Opus/);
  assert.match(appSrc, /submitComposer\(ta, \{ think: true \}\)/);
});

// ----- Pensar más vive en el menú contextual de Enviar -----
const cssSrc = readFileSync(path.join(ROOT, "public", "app.css"), "utf8");

test("composer: ya no hay botón visible Pensar más al lado de Enviar", () => {
  assert.doesNotMatch(appSrc, /think-btn/);
  assert.doesNotMatch(cssSrc, /think-btn/);
});

test("composer: Enviar abre un menú con el ítem Pensar más (Opus)", () => {
  assert.match(appSrc, /data-send aria-haspopup="menu" aria-expanded="false" aria-controls="send-menu"/);
  assert.match(appSrc, /id="send-menu" role="menu"[^>]*hidden/);
  assert.match(appSrc, /role="menuitem"[^>]*data-think/);
  assert.match(appSrc, /<span>Pensar más \(Opus\)<\/span>/);
});

const isMenuKey = new Function(`${pick("isMenuKey")}\nreturn isMenuKey;`)();

test("isMenuKey: tecla de menú y Shift+F10 abren el menú; F10 solo o Enter no", () => {
  assert.equal(isMenuKey({ key: "ContextMenu", shiftKey: false }), true);
  assert.equal(isMenuKey({ key: "F10", shiftKey: true }), true);
  assert.equal(isMenuKey({ key: "F10", shiftKey: false }), false);
  assert.equal(isMenuKey({ key: "Enter", shiftKey: false }), false);
});

test("bindSendMenu: clic derecho, teclado, mantener apretado en touch y Escape", () => {
  const src = pick("bindSendMenu");
  assert.match(src, /"contextmenu"/);
  assert.match(src, /isMenuKey\(e\)/);
  assert.match(src, /pointerType !== "touch"/);
  assert.match(src, /"Escape"/);
  assert.match(src, /aria-disabled/);
  assert.match(appSrc, /bindSendMenu\(host\)/);
});

test("css: el menú tiene bordes redondeados del diseño y el ítem usa la tinta, no opacidad", () => {
  assert.match(cssSrc, /\.send-menu \{[^}]*border-radius: var\(--radius-md\)/);
  assert.match(cssSrc, /\.send-menu\[hidden\] \{ display: none; \}/);
  assert.match(cssSrc, /\.send-mi \{[^}]*color: var\(--ink\)/);
  assert.match(cssSrc, /\.send-mi\[aria-disabled="true"\] \{[^}]*color: var\(--ink-muted\)/);
});
