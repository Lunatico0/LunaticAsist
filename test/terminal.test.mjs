import "./helpers/profile.mjs";
// Comandos interactivos de Claude Code: se abren en una consola aparte con `claude "<comando>"`.
import { test } from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { buildTerminalCommand, launchTerminal } from "../lib/terminal.mjs";

const CWD = "C:\\ws\\acme\\asistente";
const BIN = "C:\\npm\\claude.exe";
const WT = "C:\\WindowsApps\\wt.exe";

test("buildTerminalCommand: con wt abre una pestaña en la carpeta con claude y el comando", () => {
  const r = buildTerminalCommand("/login", CWD, "win32", { claudeBin: BIN, wtBin: WT });
  assert.equal(r.file, WT);
  assert.equal(r.verbatim, false);
  assert.deepEqual(r.args, ["-w", "0", "new-tab", "--title", "Claude /login", "-d", CWD, BIN, "/login"]);
});

test("buildTerminalCommand: con wt, el ; se escapa (wt lo toma como separador)", () => {
  const r = buildTerminalCommand("/resume a;b", CWD, "win32", { claudeBin: BIN, wtBin: WT });
  assert.equal(r.args.at(-1), "/resume a\\;b");
});

test("buildTerminalCommand: sin wt cae a cmd start con cmd /k claude \"<comando>\"", () => {
  const r = buildTerminalCommand("/mcp", CWD, "win32", { claudeBin: BIN, wtBin: null, comspec: "C:\\Windows\\cmd.exe" });
  assert.equal(r.file, "C:\\Windows\\cmd.exe");
  assert.equal(r.verbatim, true);
  assert.deepEqual(r.args.slice(0, 3), ["/d", "/s", "/c"]);
  assert.equal(r.args[3], `"start "" /D "${CWD}" cmd /k ""${BIN}" "/mcp"""`);
});

test("buildTerminalCommand: en el fallback cmd los caracteres peligrosos no pasan", () => {
  const r = buildTerminalCommand("/resume a&b %x%", CWD, "win32", { claudeBin: BIN, wtBin: null });
  assert.doesNotMatch(r.args[3], /[&%]/);
});

test("buildTerminalCommand: fuera de Windows o sin claude no hay comando", () => {
  assert.equal(buildTerminalCommand("/login", CWD, "linux", { claudeBin: BIN, wtBin: WT }), null);
  assert.equal(buildTerminalCommand("/login", CWD, "win32", { claudeBin: null, wtBin: WT }), null);
});

function fakeSpawn() {
  const calls = [];
  const fn = (file, args, opts) => { calls.push({ file, args, opts }); const c = new EventEmitter(); c.unref = () => {}; return c; };
  fn.calls = calls;
  return fn;
}

test("launchTerminal: en un server de test nunca abre una ventana", () => {
  const spawn = fakeSpawn();
  const logs = [];
  const r = launchTerminal("/login", { cwd: CWD, platform: "win32", spawn, claudeBin: BIN, wtBin: WT, testServer: true, log: (l) => logs.push(l) });
  assert.equal(r.ok, true);
  assert.equal(r.skipped, true);
  assert.equal(spawn.calls.length, 0);
  assert.match(logs.join("\n"), /terminal: server de test/);
});

test("launchTerminal: fuera de test lanza suelto, sin shell y sin las variables de sesión", () => {
  const spawn = fakeSpawn();
  const r = launchTerminal("/login", { cwd: CWD, platform: "win32", spawn, claudeBin: BIN, wtBin: WT, testServer: false, env: { PATH: "x", CLAUDECODE: "1" } });
  assert.equal(r.ok, true);
  assert.equal(spawn.calls.length, 1);
  const { file, args, opts } = spawn.calls[0];
  assert.equal(file, WT);
  assert.equal(args.at(-1), "/login");
  assert.equal(opts.detached, true);
  assert.equal(opts.shell, false);
  assert.equal(opts.env.CLAUDECODE, undefined);
});

test("launchTerminal: sin claude no lanza y devuelve el error", () => {
  const spawn = fakeSpawn();
  const r = launchTerminal("/login", { cwd: CWD, platform: "win32", spawn, claudeBin: null, wtBin: WT, testServer: false });
  assert.equal(r.ok, false);
  assert.match(r.error, /claude/);
  assert.equal(spawn.calls.length, 0);
});
