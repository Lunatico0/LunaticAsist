import "./helpers/profile.mjs";
import { test } from "node:test";
import assert from "node:assert/strict";
import { resolveSessionDir, buildLaunch, finalPrompt, launchSession, openSession, resolveWtBin } from "../lib/opensession.mjs";
import { replyInstruction } from "../lib/agentinbox.mjs";
import { assistantName } from "../lib/livechat.mjs";

// Disco de mentira: solo carpetas, Windows (sin distinguir mayúsculas).
const DIRS = [
  "C:\\ws\\acme\\asistente",
  "C:\\ws\\acme\\estudio_service\\node_modules\\mi-blog",
  "C:\\ws\\acme\\.hidden\\mi-blog",
  "C:\\ws\\acme\\kiosko_minipos\\build\\kiosko",
  "C:\\ws\\acme\\kiosko_minipos\\.dart_tool\\kiosko",
  "C:\\ws\\acme\\notas\\web",
  "C:\\ws\\acme\\a\\b\\c\\deep",
  "C:\\ws\\personal\\mi-blog",
  "C:\\ws\\personal\\portfolio\\web",
  "E:\\Workspace\\Secret",
  "C:\\ws\\acmex\\foo",
  "C:\\Windows",
];
function fakeFs(dirs = DIRS) {
  const all = new Map();
  for (const d of dirs) {
    const parts = d.split("\\");
    for (let i = 1; i <= parts.length; i++) {
      const p = parts.slice(0, i).join("\\");
      const parent = parts.slice(0, i - 1).join("\\").toLowerCase();
      if (!all.has(p.toLowerCase())) all.set(p.toLowerCase(), { name: parts[i - 1], parent });
    }
  }
  return {
    isDir: (p) => all.has(String(p).replace(/[\\/]+$/, "").toLowerCase()),
    listDirs: (p) => [...all.values()].filter((v) => v.parent === String(p).toLowerCase()).map((v) => v.name),
  };
}
const deps = () => ({ ...fakeFs(), realpath: (p) => p });

test("resolveSessionDir encuentra un proyecto por nombre normalizado", () => {
  assert.equal(resolveSessionDir({ project: "Mi Blog" }, deps()), "C:\\ws\\personal\\mi-blog");
  assert.equal(resolveSessionDir({ project: "mi_blog" }, deps()), "C:\\ws\\personal\\mi-blog");
});

test("resolveSessionDir ignora node_modules, build, .dart_tool y carpetas ocultas", () => {
  // mi-blog también está en node_modules y en .hidden: no cuentan.
  assert.equal(resolveSessionDir({ project: "mi-blog" }, deps()), "C:\\ws\\personal\\mi-blog");
  assert.throws(() => resolveSessionDir({ project: "kiosko" }, deps()), /No encontré/);
});

test("resolveSessionDir con varias coincidencias lista las candidatas", () => {
  assert.throws(() => resolveSessionDir({ project: "web" }, deps()), (e) => {
    assert.match(e.message, /2 carpetas/);
    assert.match(e.message, /C:\\ws\\acme\\notas\\web/);
    assert.match(e.message, /C:\\ws\\personal\\portfolio\\web/);
    assert.match(e.message, /path/);
    return true;
  });
});

test("resolveSessionDir busca hasta profundidad 3 y nada más", () => {
  assert.equal(resolveSessionDir({ project: "c" }, deps()), "C:\\ws\\acme\\a\\b\\c");
  assert.throws(() => resolveSessionDir({ project: "deep" }, deps()), /No encontré/);
  assert.throws(() => resolveSessionDir({ project: "inexistente" }, deps()), /No encontré/);
});

test("resolveSessionDir acepta un path absoluto dentro de una raíz, sin distinguir mayúsculas", () => {
  assert.equal(resolveSessionDir({ path: "C:/ws/personal/mi-blog" }, deps()), "C:\\ws\\personal\\mi-blog");
  assert.equal(resolveSessionDir({ path: "c:\\WS\\Personal\\Mi-Blog" }, deps()), "c:\\WS\\Personal\\Mi-Blog");
  // path manda sobre project
  assert.equal(resolveSessionDir({ project: "web", path: "C:/ws/acme/asistente" }, deps()), "C:\\ws\\acme\\asistente");
});

test("resolveSessionDir rechaza paths fuera de las raíces, con .. o relativos", () => {
  assert.throws(() => resolveSessionDir({ path: "C:/Windows" }, deps()), /fuera/);
  assert.throws(() => resolveSessionDir({ path: "C:/ws/acme/../Secret" }, deps()), /fuera/);
  assert.throws(() => resolveSessionDir({ path: "C:/ws/acmex/foo" }, deps()), /fuera/, "un prefijo parecido no es la raíz");
  assert.throws(() => resolveSessionDir({ path: "mi-blog" }, deps()), /absoluto/);
  assert.throws(() => resolveSessionDir({ path: "C:/ws/acme/no-existe" }, deps()), /no existe/);
});

test("resolveSessionDir rechaza un path cuya ruta real (junction) sale de las raíces", () => {
  const d = { ...deps(), realpath: (p) => (/asistente$/i.test(p) ? "C:\\Windows" : p) };
  assert.throws(() => resolveSessionDir({ path: "C:/ws/acme/asistente" }, d), /fuera/);
});

test("finalPrompt suma el bloque de respuesta al asistente si hay conversación", () => {
  const p = finalPrompt("  Entrá a mi mail y fijate mis postulaciones  ", "c0nv-123");
  assert.ok(p.startsWith("Entrá a mi mail y fijate mis postulaciones"));
  assert.ok(p.endsWith(replyInstruction("c0nv-123", assistantName("c0nv-123"))));
  assert.match(p, /SendMessage a asistente-c0nv\./, "el nombre de ESA conversación");
  assert.equal(finalPrompt("Hacé X", null), "Hacé X");
});

const WT = "C:\\Users\\P\\AppData\\Local\\Microsoft\\WindowsApps\\wt.exe";
const CLAUDE = "C:\\npm\\claude.exe";
const DIR = "C:\\ws\\personal\\mi-blog";

test("buildLaunch arma wt new-tab con título, carpeta, --name y el prompt", () => {
  const l = buildLaunch({ dir: DIR, prompt: "Revisá el mail", claudeBin: CLAUDE, wtBin: WT });
  assert.equal(l.file, WT);
  assert.deepEqual(l.args, ["-w", "0", "new-tab", "--title", "mi-blog", "-d", DIR, CLAUDE, "--name", "mi-blog", "Revisá el mail"]);
  assert.equal(l.verbatim, false);
});

test("buildLaunch escapa ; para wt en título, name y prompt", () => {
  const l = buildLaunch({ dir: DIR, name: "a;b", prompt: "uno; dos;tres", claudeBin: CLAUDE, wtBin: WT });
  assert.equal(l.args[4], "a\\;b");
  assert.equal(l.args[9], "a\\;b");
  assert.equal(l.args[10], "uno\\; dos\\;tres");
});

test("buildLaunch escapa las comillas dobles del prompt para la línea de comando que arma wt", () => {
  const l = buildLaunch({ dir: DIR, prompt: "mandá {\"a\": 1} y C:\\x\\", claudeBin: CLAUDE, wtBin: WT });
  // Comilla: \" ; barras finales duplicadas porque wt la envuelve entre comillas.
  assert.equal(l.args[10], "mandá {\\\"a\\\": 1} y C:\\x\\\\");
});

test("buildLaunch sin wt cae a cmd start con el prompt saneado", () => {
  const l = buildLaunch({ dir: DIR, prompt: "Fijate \"esto\" & aquello | <x> ^y 50%\nsegunda línea", claudeBin: CLAUDE, wtBin: null });
  assert.match(l.file, /cmd\.exe$/i);
  assert.equal(l.verbatim, true);
  const line = l.args.join(" ");
  assert.ok(line.includes(`start "mi-blog" /D "${DIR}" "${CLAUDE}" --name "mi-blog" "Fijate 'esto'`));
  const prompt = line.slice(line.indexOf("Fijate"));
  assert.doesNotMatch(prompt.slice(0, -2), /["&|<>^%\n\r]/, "el prompt no lleva nada que cmd interprete");
});

test("buildLaunch sin claude.exe da un error claro", () => {
  assert.throws(() => buildLaunch({ dir: DIR, prompt: "x", claudeBin: null, wtBin: WT }), /claude\.exe/);
});

function fakeSpawn() {
  const calls = [];
  const fn = (file, args, opts) => {
    const child = { listeners: {}, unrefd: false, on(ev, cb) { this.listeners[ev] = cb; return this; }, unref() { this.unrefd = true; } };
    calls.push({ file, args, opts, child });
    return child;
  };
  fn.calls = calls;
  return fn;
}

test("launchSession lanza desacoplado, sin shell, sin stdio, y no se cae si el proceso falla", () => {
  const spawn = fakeSpawn();
  launchSession({ file: WT, args: ["-w", "0"], verbatim: false }, { spawn });
  assert.equal(spawn.calls.length, 1);
  const c = spawn.calls[0];
  assert.equal(c.file, WT);
  assert.equal(c.opts.detached, true);
  assert.equal(c.opts.stdio, "ignore");
  assert.ok(!c.opts.shell);
  assert.equal(c.opts.windowsVerbatimArguments, false);
  assert.equal(c.child.unrefd, true);
  assert.equal(typeof c.child.listeners.error, "function", "sin listener de error un ENOENT tumba el server");
});

test("openSession resuelve la carpeta, arma el prompt final y lanza una sola vez", () => {
  const spawn = fakeSpawn();
  const r = openSession({ type: "session.open", project: "mi blog", prompt: "Entrá a mi mail" }, { convId: "c1", ...deps(), spawn, claudeBin: CLAUDE, wtBin: WT });
  assert.equal(spawn.calls.length, 1);
  const args = spawn.calls[0].args;
  assert.equal(args[6], DIR);
  assert.equal(args[9], "mi-blog");
  assert.match(args[10], /^Entrá a mi mail/);
  assert.match(args[10], /c1/);
  assert.equal(r.dir, DIR);
  assert.equal(r.name, "mi-blog");
  assert.match(r.summary, /Abrí una sesión de Claude en C:\\ws\\personal\\mi-blog/);
});

test("openSession no lanza nada si la carpeta no se resuelve", () => {
  const spawn = fakeSpawn();
  assert.throws(() => openSession({ type: "session.open", project: "web", prompt: "x" }, { ...deps(), spawn, claudeBin: CLAUDE, wtBin: WT }), /2 carpetas/);
  assert.equal(spawn.calls.length, 0);
});

test("resolveWtBin encuentra el alias de WindowsApps aunque existsSync diga que no", () => {
  const env = { PATH: "C:\\x;C:\\Users\\P\\AppData\\Local\\Microsoft\\WindowsApps" };
  assert.equal(resolveWtBin(env, (p) => p === WT), WT);
  assert.equal(resolveWtBin(env, () => false), null);
});

test("launchSession no le pasa a la pestaña las variables de la sesión de Claude que levantó el server", () => {
  // Si el server arrancó desde una sesión de Claude, hereda su socket de mensajes y su id: la sesión
  // nueva se cree hija de esa y no aparece en ListAgents (bug de kiosko2, peluqueria2, peluqueria-qa).
  const env = { PATH: "C:/bin", CLAUDE_BIN: "C:/c/claude.exe", CLAUDECODE: "1", CLAUDE_PID: "9", CLAUDE_CODE_SESSION_ID: "s",
    CLAUDE_CODE_CHILD_SESSION: "1", Claude_Code_Messaging_Socket: "pipe-x", CLAUDE_CODE_MESSAGING_TOKEN: "t", CLAUDE_CODE_ENTRYPOINT: "cli" };
  const spawn = fakeSpawn();
  launchSession({ file: WT, args: [], verbatim: false }, { spawn, env });
  const got = spawn.calls[0].opts.env;
  assert.deepEqual(Object.keys(got).sort(), ["CLAUDE_BIN", "PATH"]);
  assert.equal(env.CLAUDECODE, "1", "no toca el entorno original");
});
