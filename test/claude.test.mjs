import "./helpers/profile.mjs";
import { test } from "node:test";
import assert from "node:assert/strict";
import { detectUsageLimit } from "../lib/limits.mjs";
import { buildChatArgs, buildSyncArgs, mapStreamEvent, CHAT_DENY, cleanClaudeEnv } from "../lib/claude.mjs";

test("detectUsageLimit: rate_limit_event rechazado es límite", () => {
  const ev = { type: "rate_limit_event", rate_limit_info: { status: "rejected", rateLimitType: "five_hour", resetsAt: 1794959400 } };
  const r = detectUsageLimit(ev);
  assert.equal(r.limited, true);
  assert.equal(r.resetsAt, "2026-11-17T23:50:00.000Z");
});

test("detectUsageLimit: el aviso 'allowed_warning' NO es límite", () => {
  const ev = { type: "rate_limit_event", rate_limit_info: { status: "allowed_warning", utilization: 0.94 } };
  assert.equal(detectUsageLimit(ev).limited, false);
});

test("detectUsageLimit: result con error 429 o texto de límite", () => {
  assert.equal(detectUsageLimit({ type: "result", is_error: true, api_error_status: 429 }).limited, true);
  assert.equal(detectUsageLimit({ type: "result", is_error: true, result: "Claude AI usage limit reached|1794959400" }).limited, true);
  assert.equal(detectUsageLimit({ type: "result", is_error: false, result: "Te cuento del usage limit de la API" }).limited, false);
  assert.equal(detectUsageLimit({ type: "assistant", error: "rate_limit", message: { content: [{ type: "text", text: "You've hit your limit · resets 7pm" }] } }).limited, true);
});

test("detectUsageLimit: texto de stderr", () => {
  assert.equal(detectUsageLimit("Error: You've hit your session limit. Resets at 3pm").limited, true);
  assert.equal(detectUsageLimit("5-hour limit reached ∙ resets 7pm").limited, true);
  assert.equal(detectUsageLimit("Credit balance is too low").limited, true);
  assert.equal(detectUsageLimit("ENOENT").limited, false);
  assert.equal(detectUsageLimit(null).limited, false);
});

test("buildChatArgs: primera vez crea la sesión con --session-id", () => {
  const a = buildChatArgs({ sessionId: "11111111-1111-4111-8111-111111111111", resume: false, systemPrompt: "rol" });
  assert.ok(a.includes("-p"));
  assert.deepEqual(a.slice(a.indexOf("--output-format"), a.indexOf("--output-format") + 2), ["--output-format", "stream-json"]);
  assert.ok(a.includes("--verbose"));
  assert.equal(a[a.indexOf("--session-id") + 1], "11111111-1111-4111-8111-111111111111");
  assert.equal(a.includes("--resume"), false);
  assert.equal(a[a.indexOf("--append-system-prompt") + 1], "rol");
});

test("buildChatArgs: después usa --resume", () => {
  const a = buildChatArgs({ sessionId: "11111111-1111-4111-8111-111111111111", resume: true, systemPrompt: "rol" });
  assert.equal(a[a.indexOf("--resume") + 1], "11111111-1111-4111-8111-111111111111");
  assert.equal(a.includes("--session-id"), false);
});

test("buildChatArgs: todos los permisos (bypassPermissions), sin lista de herramientas, nunca queda esperando", () => {
  const a = buildChatArgs({ sessionId: "11111111-1111-4111-8111-111111111111", resume: false, systemPrompt: "x" });
  assert.equal(a[a.indexOf("--permission-mode") + 1], "bypassPermissions");
  assert.equal(a[a.indexOf("--permission-prompts") + 1], "none");
  assert.equal(a.includes("--tools"), false, "todos los builtins");
  assert.equal(a.includes("--allowedTools"), false, "todos los servidores MCP");
});

test("buildChatArgs: --disallowedTools niega commit, push y build (red de seguridad)", () => {
  const a = buildChatArgs({ sessionId: "11111111-1111-4111-8111-111111111111", resume: false, systemPrompt: "x" });
  const i = a.indexOf("--disallowedTools");
  assert.ok(i > 0, "lleva --disallowedTools");
  assert.deepEqual(a[i + 1].split(","), ["Bash(git commit:*)", "Bash(git push:*)", "Bash(flutter build:*)"]);
  assert.deepEqual([...CHAT_DENY], ["Bash(git commit:*)", "Bash(git push:*)", "Bash(flutter build:*)"]);
  const s = buildSyncArgs({ schema: { type: "object" }, tools: ["x"] });
  assert.equal(s.includes("--disallowedTools"), false, "el sync no cambia");
});

test("buildChatArgs: modelo opcional", () => {
  const a = buildChatArgs({ sessionId: "11111111-1111-4111-8111-111111111111", resume: true, systemPrompt: "x", model: "sonnet" });
  assert.equal(a[a.indexOf("--model") + 1], "sonnet");
  const b = buildChatArgs({ sessionId: "11111111-1111-4111-8111-111111111111", resume: true, systemPrompt: "x" });
  assert.equal(b.includes("--model"), false);
});

test("buildSyncArgs: sin persistencia, con esquema y solo herramientas de lectura", () => {
  const a = buildSyncArgs({ schema: { type: "object" }, tools: ["mcp__claude_ai_Microsoft_365__outlook_calendar_search"], model: "sonnet" });
  assert.ok(a.includes("--no-session-persistence"));
  assert.equal(a[a.indexOf("--json-schema") + 1], '{"type":"object"}');
  assert.equal(a[a.indexOf("--tools") + 1], "ToolSearch");
  assert.match(a[a.indexOf("--allowedTools") + 1], /outlook_calendar_search/);
  assert.equal(a[a.indexOf("--permission-mode") + 1], "dontAsk");
});

test("mapStreamEvent: texto parcial, herramientas y resultado", () => {
  const delta = { type: "stream_event", event: { type: "content_block_delta", delta: { type: "text_delta", text: "Ho" } } };
  assert.deepEqual(mapStreamEvent(delta), [{ kind: "delta", text: "Ho" }]);
  const tool = { type: "assistant", message: { content: [{ type: "tool_use", name: "mcp__claude_ai_Microsoft_365__outlook_calendar_search", input: {} }] } };
  assert.deepEqual(mapStreamEvent(tool), [{ kind: "tool", name: "outlook_calendar_search" }]);
  const text = { type: "assistant", message: { content: [{ type: "text", text: "Hola" }] } };
  assert.deepEqual(mapStreamEvent(text), [{ kind: "text", text: "Hola" }]);
  const res = { type: "result", subtype: "success", is_error: false, result: "Hola", session_id: "s", total_cost_usd: 0.1 };
  assert.deepEqual(mapStreamEvent(res), [{ kind: "result", ok: true, text: "Hola", sessionId: "s", cost: 0.1 }]);
  const lim = { type: "rate_limit_event", rate_limit_info: { status: "rejected", resetsAt: 1794959400 } };
  assert.deepEqual(mapStreamEvent(lim), [{ kind: "limit", resetsAt: "2026-11-17T23:50:00.000Z" }]);
  assert.deepEqual(mapStreamEvent({ type: "system", subtype: "hook_started" }), []);
});

test("buildSyncArgs liviano: sin hooks, sin CLAUDE.md, sin skills (sin cortar el MCP de Microsoft 365)", () => {
  const a = buildSyncArgs({ schema: { type: "object" }, tools: ["x"], model: "sonnet" });
  const settings = JSON.parse(a[a.indexOf("--settings") + 1]);
  assert.equal(settings.disableAllHooks, true);
  assert.ok(settings.claudeMdExcludes.includes("**/CLAUDE.md"));
  assert.ok(a.includes("--disable-slash-commands"));
  assert.ok(a.includes("--exclude-dynamic-system-prompt-sections"));
  // --strict-mcp-config y --setting-sources project cortan el conector de Microsoft 365: no van.
  assert.equal(a.includes("--strict-mcp-config"), false);
  assert.equal(a.includes("--setting-sources"), false);
});

test("mapStreamEvent: el resultado trae el uso de tokens", () => {
  const res = { type: "result", subtype: "success", is_error: false, result: "ok", session_id: "s", total_cost_usd: 0.2,
    usage: { input_tokens: 6, cache_creation_input_tokens: 100, cache_read_input_tokens: 900, output_tokens: 50 } };
  const [r] = mapStreamEvent(res);
  assert.deepEqual(r.usage, { input: 6, cacheCreate: 100, cacheRead: 900, output: 50 });
});

test("buildChatArgs: el system prompt se renderiza en cada pedido (los cambios de rol llegan a chats viejos)", () => {
  const a = buildChatArgs({ sessionId: "11111111-1111-4111-8111-111111111111", resume: true, systemPrompt: "x" });
  assert.equal(a[a.indexOf("--system-prompt-snapshot") + 1], "off");
});

test("costDelta: total_cost_usd es acumulado por sesión; el costo del mensaje es la diferencia", async () => {
  const { costDelta } = await import("../lib/claude.mjs");
  assert.equal(costDelta(undefined, 0.2449, false), 0.2449);
  assert.equal(Number(costDelta(0.2449, 0.2555, true).toFixed(4)), 0.0106);
  assert.equal(costDelta(0.5, 0.1, true), 0.1, "si el total bajó es otra sesión: se toma entero");
  assert.equal(costDelta(0.3, undefined, true), undefined);
});

test("buildChatArgs: contexto liviano, sin CLAUDE.md, rules ni hooks (cada turno relee menos)", () => {
  const a = buildChatArgs({ sessionId: "11111111-1111-4111-8111-111111111111", resume: true, systemPrompt: "x" });
  const s = JSON.parse(a[a.indexOf("--settings") + 1]);
  assert.equal(s.disableAllHooks, true);
  assert.ok(s.claudeMdExcludes.includes("**/CLAUDE.md"));
  assert.ok(s.claudeMdExcludes.includes("**/.claude/rules/**"));
});

test("LEAN_SETTINGS: compacta a los 200k aunque el modelo tenga 1M de contexto", () => {
  const a = buildChatArgs({ sessionId: "11111111-1111-4111-8111-111111111111", resume: true, systemPrompt: "x" });
  assert.equal(JSON.parse(a[a.indexOf("--settings") + 1]).autoCompactWindow, 200000);
});

test("cleanClaudeEnv saca las variables de una sesión de Claude (sin mirar mayúsculas) y deja la config del usuario", () => {
  const env = { Path: "C:/bin", CLAUDE_BIN: "x", CLAUDE_CONFIG_DIR: "y", CLAUDE_CODE_GIT_BASH_PATH: "z", CLAUDECODE: "1", claude_pid: "2",
    CLAUDE_EFFORT: "low", CLAUDE_CODE_SESSION_ID: "s", CLAUDE_CODE_CHILD_SESSION: "1", CLAUDE_CODE_SESSION_ATTENDED: "1",
    CLAUDE_CODE_ENTRYPOINT: "cli", CLAUDE_CODE_EXECPATH: "e", CLAUDE_CODE_MESSAGING_SOCKET: "m", CLAUDE_CODE_MESSAGING_TOKEN: "t", CLAUDE_CODE_SSE_PORT: "1" };
  assert.deepEqual(Object.keys(cleanClaudeEnv(env)).sort(), ["CLAUDE_BIN", "CLAUDE_CODE_GIT_BASH_PATH", "CLAUDE_CONFIG_DIR", "Path"]);
});
