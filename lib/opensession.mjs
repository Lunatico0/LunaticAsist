// Acción session.open: abre una sesión interactiva de Claude Code en una pestaña visible de
// Windows Terminal, en la carpeta de un proyecto, con el pedido ya cargado y el bloque para
// que le conteste al asistente. Resolver la carpeta y armar el comando es puro; el spawn se inyecta.
import { spawn as nodeSpawn } from "node:child_process";
import { readdirSync, statSync, lstatSync, realpathSync } from "node:fs";
import path from "node:path";
import { resolveClaudeBin, cleanClaudeEnv, assistantName } from "./claude.mjs";
import { replyInstruction } from "./agentinbox.mjs";
import { getProfile } from "./profile.mjs";

const win = path.win32;
// Raíces del perfil (workspace.roots); el perfil garantiza que nunca queda vacía.
export const ALLOWED_ROOTS = getProfile().workspace.roots.map((r) => win.resolve(r));
const USER = getProfile().user.displayName;
const SKIP = new Set(["node_modules", ".git", "build", ".dart_tool"]);
const MAX_DEPTH = 3;

/** Nombre comparable: minúsculas, sin espacios, guiones ni guiones bajos. */
export const normName = (s) => String(s || "").toLowerCase().replace(/[\s\-_]+/g, "");

/** p está dentro de root (o es root), sin importar mayúsculas. Lo usa también Vista (lib/view.mjs). */
export const inside = (p, root) => {
  const rel = win.relative(root.toLowerCase(), p.toLowerCase());
  return !rel.startsWith("..") && !win.isAbsolute(rel);
};
export const inRoots = (p, roots) => roots.some((r) => inside(p, r));

const fsDeps = {
  isDir: (p) => { try { return statSync(p).isDirectory(); } catch { return false; } },
  // Solo carpetas de verdad: los junctions y symlinks no son Dirent.isDirectory, así no se sale de las raíces.
  listDirs: (p) => { try { return readdirSync(p, { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => d.name); } catch { return []; } },
  realpath: (p) => { try { return realpathSync.native(p); } catch { return p; } },
};

/**
 * Carpeta donde abrir la sesión. path (absoluto, dentro de una raíz) manda sobre project.
 * project: carpeta con ese nombre normalizado hasta profundidad 3. Tira Error con un texto para el usuario.
 */
export function resolveSessionDir({ project, path: p } = {}, { roots = ALLOWED_ROOTS, isDir = fsDeps.isDir, listDirs = fsDeps.listDirs, realpath = fsDeps.realpath } = {}) {
  if (typeof p === "string" && p.trim()) {
    const raw = p.trim();
    if (!win.isAbsolute(raw)) throw new Error(`El path tiene que ser absoluto: ${raw}`);
    const dir = win.resolve(raw);
    if (!inRoots(dir, roots)) throw new Error(`${dir} queda fuera de las carpetas permitidas (${roots.join(", ")}).`);
    if (!isDir(dir)) throw new Error(`La carpeta ${dir} no existe.`);
    const real = win.resolve(realpath(dir));
    if (!inRoots(real, roots)) throw new Error(`${dir} apunta a ${real}, que queda fuera de las carpetas permitidas.`);
    return dir;
  }
  const want = normName(project);
  if (!want) throw new Error("session.open necesita project o path.");
  const hits = [];
  const walk = (dir, depth) => {
    if (depth > MAX_DEPTH) return;
    for (const name of listDirs(dir)) {
      if (name.startsWith(".") || SKIP.has(name.toLowerCase())) continue;
      const child = win.join(dir, name);
      if (normName(name) === want) hits.push(child);
      walk(child, depth + 1);
    }
  };
  for (const r of roots) walk(r, 1);
  if (!hits.length) throw new Error(`No encontré ninguna carpeta "${project}" en ${roots.join(" ni en ")}. Pedila con path.`);
  if (hits.length > 1) throw new Error(`Hay ${hits.length} carpetas "${project}": ${hits.join(", ")}. Pedila de nuevo con path.`);
  return hits[0];
}

/** Pedido del modelo más el bloque para que la sesión le conteste al asistente (si hay conversación). */
export function finalPrompt(prompt, convId) {
  const base = String(prompt || "").trim();
  if (!convId) return base;
  return `${base}\n\nCuando termines (o si necesitás algo de ${USER}), avisame.\n${replyInstruction(convId, assistantName(convId))}`;
}

// wt separa comandos con ; aunque esté dentro de un argumento: se escapa como \;
export const wtSemi = (s) => String(s).replace(/;/g, "\\;");
// wt vuelve a armar la línea de comando de claude envolviendo entre comillas los argumentos con
// espacios, sin escapar lo de adentro. Por eso las comillas internas van como \" (reglas de
// CommandLineToArgv) y las barras finales se duplican para no comerse la comilla de cierre.
// Si una versión de wt sí escapa, lo peor que pasa es que claude vea alguna barra de más.
export const innerArg = (s) => {
  let out = String(s).replace(/(\\*)"/g, (_, bs) => `${bs}${bs}\\"`);
  if (out.includes(" ")) out = out.replace(/(\\+)$/, "$1$1");
  return out;
};
// Fallback cmd: dentro de comillas cmd igual expande %, y un salto de línea corta el comando.
// Comillas dobles pasan a simples; & | < > ^ % y los saltos de línea pasan a espacio.
export const cmdSafe = (s) => String(s).replace(/"/g, "'").replace(/[&|<>^%\r\n]+/g, " ").replace(/ {2,}/g, " ").trim();

/** Arma { file, args, verbatim } para abrir la pestaña. Sin wt cae a cmd start. */
export function buildLaunch({ dir, name, prompt, claudeBin, wtBin, comspec = "cmd.exe" }) {
  if (!claudeBin) throw new Error("No encontré claude.exe. Instalá Claude Code o seteá CLAUDE_BIN.");
  const title = String(name || "").trim() || win.basename(dir);
  if (wtBin) {
    const args = ["-w", "0", "new-tab", "--title", wtSemi(title), "-d", wtSemi(dir), wtSemi(claudeBin), "--name", wtSemi(innerArg(title)), wtSemi(innerArg(prompt))];
    return { file: wtBin, args, verbatim: false };
  }
  // verbatim: Node no recomilla nada; /s hace que cmd saque solo las comillas de afuera.
  const t = cmdSafe(title);
  const line = `start "${t}" /D "${dir}" "${claudeBin}" --name "${t}" "${cmdSafe(prompt)}"`;
  return { file: comspec, args: ["/d", "/s", "/c", `"${line}"`], verbatim: true };
}

/** wt.exe en el PATH. El de WindowsApps es un alias: existsSync da false, lstat sí lo ve. */
export function resolveWtBin(env = process.env, exists = (p) => { try { lstatSync(p); return true; } catch { return false; } }) {
  const dirs = String(env.PATH || env.Path || "").split(";").filter(Boolean);
  for (const d of dirs) {
    const p = win.join(d, "wt.exe");
    if (exists(p)) return p;
  }
  return null;
}

/**
 * Lanza y suelta: la pestaña vive sola. Sin listener de error, un ENOENT tumbaría el server.
 * Sin las variables de sesión de Claude: wt le pasa a la pestaña nueva el entorno de quien lo llama.
 */
export function launchSession({ file, args, verbatim }, { spawn = nodeSpawn, log = () => {}, env = process.env } = {}) {
  const child = spawn(file, args, { detached: true, stdio: "ignore", shell: false, windowsVerbatimArguments: Boolean(verbatim), env: cleanClaudeEnv(env) });
  child.on("error", (e) => log(`session.open: no pude lanzar ${file}: ${e.message}`));
  child.unref();
  return child;
}

/** Aplica session.open. Devuelve { dir, name, summary }; tira Error si no se puede. */
export function openSession(a, { convId = null, spawn, log, claudeBin = resolveClaudeBin(), wtBin = resolveWtBin(), comspec = process.env.ComSpec || "cmd.exe", ...fs } = {}) {
  const dir = resolveSessionDir({ project: a.project, path: a.path }, fs);
  const name = String(a.name || "").trim() || win.basename(dir);
  const launch = buildLaunch({ dir, name, prompt: finalPrompt(a.prompt, convId), claudeBin, wtBin, comspec });
  launchSession(launch, { spawn, log });
  return { dir, name, summary: `Abrí una sesión de Claude en ${dir} (se llama "${name}")` };
}
