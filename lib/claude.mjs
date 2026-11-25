// Claude Code en modo headless (claude -p). Arma los argumentos, lanza el
// proceso, lee el stream-json línea por línea y permite cancelarlo.
//
// Permisos: el chat y el proceso vivo corren con todos los permisos (decisión del 2026-11-23):
// --permission-mode bypassPermissions, sin --tools ni --allowedTools (todos los builtins y todos
// los servidores MCP). --disallowedTools sigue negando commit, push y lo que agregue el perfil en
// claude.extraDeny (las reglas deny valen también en bypass) y --permission-prompts none niega lo que igual pediría permiso, así
// nunca queda esperando. El sync sigue restringido: dontAsk con su lista de herramientas.
import { spawn, execFile } from "node:child_process";
import { existsSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { detectUsageLimit } from "./limits.mjs";
import { getProfile } from "./profile.mjs";

const PROFILE = getProfile();

// Red de seguridad: las reglas duras (nunca commit ni push) están en el rol. Un comando
// armado de otra forma esquiva estos patrones: no es garantía. El perfil suma los suyos
// (claude.extraDeny, por ejemplo un comando de build).
export const CHAT_DENY = Object.freeze(["Bash(git commit:*)", "Bash(git push:*)", ...PROFILE.claude.extraDeny]);

// Contexto liviano (medido en los syncs: de ~117k a ~56k tokens de entrada por llamada). El chat y el
// proceso vivo también lo usan: el rol ya trae lo que necesitan y cada turno relee todo el contexto.
// --strict-mcp-config y --setting-sources project cortan el conector de Microsoft 365: no sirven.
// autoCompactWindow: Opus 5.5 trae 1M de contexto aunque se pida "opus"; sin esto la sesión crece hasta ~1M.
export const LEAN_SETTINGS = Object.freeze({ disableAllHooks: true, claudeMdExcludes: ["**/CLAUDE.md", "**/.claude/rules/**"], autoCompactWindow: 200000 });

const STREAM = ["-p", "--output-format", "stream-json", "--verbose"];
const BASE = [...STREAM, "--permission-mode", "dontAsk", "--permission-prompts", "none"];
// Chat y proceso vivo: todos los permisos, nunca un prompt (ver la cabecera).
export const CHAT_PERMISSIONS = Object.freeze(["--permission-mode", "bypassPermissions", "--permission-prompts", "none"]);

// Nombre de la sesión del chat en ListAgents: uno por conversación (4 primeros del id), igual para
// el proceso vivo y para el turno por --resume, así las otras sesiones le contestan a ese nombre.
// Vive acá (y livechat lo reexporta) para no armar un import circular.
const ASSISTANT_BASE = PROFILE.app.sessionBase;
export const assistantName = (convId) => (convId ? `${ASSISTANT_BASE}-${String(convId).slice(0, 4)}` : ASSISTANT_BASE);

export function buildChatArgs({ convId, sessionId, resume, systemPrompt, model }) {
  const a = [...STREAM, ...CHAT_PERMISSIONS, "--include-partial-messages",
    "--disallowedTools", CHAT_DENY.join(","),
    "--append-system-prompt", systemPrompt, "--system-prompt-snapshot", "off", "--name", assistantName(convId),
    "--settings", JSON.stringify(LEAN_SETTINGS)];
  if (resume) a.push("--resume", sessionId);
  else a.push("--session-id", sessionId);
  if (model) a.push("--model", model);
  return a;
}

export function buildSyncArgs({ schema, tools, model, systemPrompt }) {
  const a = [...BASE, "--no-session-persistence",
    "--settings", JSON.stringify(LEAN_SETTINGS), "--disable-slash-commands", "--exclude-dynamic-system-prompt-sections",
    "--tools", "ToolSearch",
    "--allowedTools", ["ToolSearch", ...tools].join(","),
    "--json-schema", JSON.stringify(schema)];
  if (systemPrompt) a.push("--append-system-prompt", systemPrompt);
  if (model) a.push("--model", model);
  return a;
}

const shortTool = (n) => {
  const s = String(n || "");
  return s.startsWith("mcp__") ? s.slice(s.lastIndexOf("__") + 2) : s;
};

/** Traduce un evento de stream-json a eventos simples para la UI. */
export function mapStreamEvent(ev) {
  if (!ev || typeof ev !== "object") return [];
  const lim = detectUsageLimit(ev);
  if (lim.limited && ev.type === "rate_limit_event") return [{ kind: "limit", resetsAt: lim.resetsAt }];
  switch (ev.type) {
    case "stream_event": {
      const e = ev.event || {};
      if (e.type === "content_block_delta" && e.delta && e.delta.type === "text_delta") return [{ kind: "delta", text: e.delta.text }];
      if (e.type === "message_start") return [{ kind: "turn" }];
      return [];
    }
    case "assistant": {
      if (lim.limited) return [{ kind: "limit", resetsAt: lim.resetsAt }];
      const out = [];
      for (const b of (ev.message && ev.message.content) || []) {
        if (b.type === "tool_use") out.push({ kind: "tool", name: shortTool(b.name) });
        else if (b.type === "text" && b.text) out.push({ kind: "text", text: b.text });
      }
      return out;
    }
    case "result": {
      const r = { kind: "result", ok: !ev.is_error, text: ev.result ?? "", sessionId: ev.session_id, cost: ev.total_cost_usd };
      if (ev.structured_output !== undefined) r.structured = ev.structured_output;
      if (ev.usage) r.usage = { input: ev.usage.input_tokens || 0, cacheCreate: ev.usage.cache_creation_input_tokens || 0, cacheRead: ev.usage.cache_read_input_tokens || 0, output: ev.usage.output_tokens || 0 };
      if (lim.limited) return [{ kind: "limit", resetsAt: lim.resetsAt }, r];
      return [r];
    }
    default:
      return [];
  }
}

/** Server de los tests: sin escritorio o con datos en una carpeta temporal. */
export function isTestServer(env = process.env) {
  if (env.ASISTENTE_NO_DESKTOP === "1") return true;
  if (!env.ASISTENTE_DATA) return false;
  const rel = path.relative(path.resolve(os.tmpdir()), path.resolve(env.ASISTENTE_DATA));
  return Boolean(rel) && !rel.startsWith("..") && !path.isAbsolute(rel);
}

/** Ruta del claude.exe real (el de PATH es un .cmd de npm y no conviene lanzarlo con shell). */
export function resolveClaudeBin(env = process.env) {
  // Un server de test nunca usa el claude real (gasta uso): solo el falso que el test le pase.
  if (isTestServer(env)) return env.ASISTENTE_FAKE_CLAUDE && existsSync(env.ASISTENTE_FAKE_CLAUDE) ? env.ASISTENTE_FAKE_CLAUDE : null;
  if (env.CLAUDE_BIN && existsSync(env.CLAUDE_BIN)) return env.CLAUDE_BIN;
  const dirs = String(env.PATH || env.Path || "").split(path.delimiter).filter(Boolean);
  for (const d of dirs) {
    const exe = path.join(d, "claude.exe");
    if (existsSync(exe)) return exe;
    if (existsSync(path.join(d, "claude.cmd"))) {
      const inner = path.join(d, "node_modules", "@anthropic-ai", "claude-code", "bin", "claude.exe");
      if (existsSync(inner)) return inner;
    }
  }
  const appdata = env.APPDATA ? path.join(env.APPDATA, "npm", "node_modules", "@anthropic-ai", "claude-code", "bin", "claude.exe") : null;
  if (appdata && existsSync(appdata)) return appdata;
  return null;
}

// Variables que Claude Code le pone a los procesos que lanza una sesión. Si el server arrancó
// desde una sesión (por ejemplo, un reinicio hecho por Claude), las hereda, y todo claude que
// lance se cree hijo de esa sesión: comparte su socket de mensajes y no aparece en ListAgents.
const SESSION_VARS = new Set([
  "CLAUDECODE", "CLAUDE_PID", "CLAUDE_EFFORT", "CLAUDE_CODE_ENTRYPOINT", "CLAUDE_CODE_EXECPATH",
  "CLAUDE_CODE_SESSION_ID", "CLAUDE_CODE_CHILD_SESSION", "CLAUDE_CODE_SESSION_ATTENDED",
  "CLAUDE_CODE_MESSAGING_SOCKET", "CLAUDE_CODE_MESSAGING_TOKEN", "CLAUDE_CODE_SSE_PORT",
]);

/** Copia del entorno sin las variables de sesión (Windows no distingue mayúsculas). La config del usuario queda. */
export function cleanClaudeEnv(env = process.env) {
  return Object.fromEntries(Object.entries(env).filter(([k]) => !SESSION_VARS.has(k.toUpperCase())));
}

/** Mata el proceso y sus hijos (los MCP que levantó). */
export function killTree(child) {
  if (!child || child.exitCode !== null || child.killed) return;
  if (process.platform === "win32") {
    execFile("taskkill", ["/pid", String(child.pid), "/T", "/F"], { windowsHide: true }, () => {});
  } else {
    try { child.kill("SIGTERM"); } catch { /* ya terminó */ }
  }
}

/**
 * Corre claude -p. onEvent recibe cada evento mapeado. Devuelve un objeto con
 * promise (resuelve { code, limited, stderr, result, timedOut, cancelled }) y cancel().
 */
// Todos los rate_limit_event de cualquier claude -p del asistente pasan por acá (medidor de uso).
const rateLimitListeners = new Set();
export function onRateLimitEvent(fn) { rateLimitListeners.add(fn); return () => rateLimitListeners.delete(fn); }
export function emitRateLimit(ev) {
  if (!ev || ev.type !== "rate_limit_event") return;
  for (const fn of rateLimitListeners) { try { fn(ev); } catch { /* el medidor no corta nada */ } }
}

export function runClaude({ args, prompt, cwd, timeoutMs = 5 * 60 * 1000, onEvent = () => {}, onRaw = null, bin = resolveClaudeBin() }) {
  if (!bin) {
    if (isTestServer()) console.error(`claude: bloqueado en server de test (pid ${process.pid})`);
    const err = new Error("No encontré claude.exe. Instalá Claude Code o seteá CLAUDE_BIN.");
    return { promise: Promise.reject(err), cancel: () => {}, child: null };
  }
  const child = spawn(bin, args, { cwd, windowsHide: true, stdio: ["pipe", "pipe", "pipe"], env: cleanClaudeEnv() });
  let buf = "", stderr = "", limited = false, resetsAt = null, result = null, timedOut = false, cancelled = false;
  const emit = (ev) => {
    emitRateLimit(ev);
    if (onRaw) onRaw(ev);
    for (const m of mapStreamEvent(ev)) {
      if (m.kind === "limit") { limited = true; resetsAt = m.resetsAt || resetsAt; }
      if (m.kind === "result") result = m;
      onEvent(m);
    }
  };
  child.stdout.setEncoding("utf8");
  child.stdout.on("data", (chunk) => {
    buf += chunk;
    let i;
    while ((i = buf.indexOf("\n")) >= 0) {
      const line = buf.slice(0, i).trim();
      buf = buf.slice(i + 1);
      if (!line) continue;
      try { emit(JSON.parse(line)); } catch { /* línea que no es JSON: se ignora */ }
    }
  });
  child.stderr.setEncoding("utf8");
  child.stderr.on("data", (c) => { stderr += c; if (stderr.length > 20000) stderr = stderr.slice(-20000); });
  child.stdin.on("error", () => {});
  child.stdin.end(prompt, "utf8");
  const timer = setTimeout(() => { timedOut = true; killTree(child); }, timeoutMs);
  const promise = new Promise((resolve, reject) => {
    child.on("error", (e) => { clearTimeout(timer); reject(e); });
    child.on("close", (code) => {
      clearTimeout(timer);
      if (buf.trim()) { try { emit(JSON.parse(buf.trim())); } catch { /* resto incompleto */ } }
      if (!limited && detectUsageLimit(stderr).limited) limited = true;
      resolve({ code, limited, resetsAt, stderr, result, timedOut, cancelled });
    });
  });
  return { promise, child, cancel: () => { cancelled = true; killTree(child); } };
}

/** total_cost_usd de claude -p es acumulado por sesión: el costo de un mensaje es la diferencia. */
export function costDelta(prevTotal, total, resumed) {
  if (typeof total !== "number") return undefined;
  if (!resumed || typeof prevTotal !== "number" || total < prevTotal) return total;
  return total - prevTotal;
}
