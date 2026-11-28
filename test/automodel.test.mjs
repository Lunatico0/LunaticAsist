import "./helpers/profile.mjs";
// Elegir el modelo solo: pickModel, listModels, testProvider (modelo vacío o model_not_found), el chat y la ruta del server.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import http from "node:http";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";

const DATA = mkdtempSync(path.join(tmpdir(), "asis-automodel-"));
process.env.ASISTENTE_DATA = DATA;
const { pickModel } = await import("../lib/providers.mjs");
const { listModels, testProvider, saveProviderModel } = await import("../lib/aiproviders.mjs");
const chat = await import("../lib/chat.mjs");
const { exhaustion } = await import("../lib/providers.mjs");

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
const NOT_FOUND = () => json({ error: { message: "The model `llama-3.3-70b-versatile` does not exist or you do not have access to it.", code: "model_not_found" } }, 404);
const models = (...ids) => json({ data: ids.map((id) => ({ id })) });
const SECRET = "gsk_secreto-de-prueba-0123456789-ABCDEF";

/** fetch falso: guarda url y body; contesta con fn(call, n). */
function fakeFetch(fn) {
  const calls = [];
  const f = async (url, init) => {
    calls.push({ url: String(url), method: init.method || "GET", headers: init.headers, body: init.body ? JSON.parse(init.body) : null });
    return fn(calls.at(-1), calls.length);
  };
  f.calls = calls;
  return f;
}

const GROQ = { id: "groq", nombre: "Groq", tipo: "openai-compatible", baseUrl: "https://api.groq.com/openai/v1", model: "llama-3.3-70b-versatile", apiKeyEnv: "GROQ_API_KEY", capacidades: ["chat"], activo: true };
const ORR = { id: "openrouter", nombre: "OpenRouter", tipo: "openai-compatible", baseUrl: "https://openrouter.ai/api/v1", model: "", apiKeyEnv: "OPENROUTER_API_KEY", capacidades: ["chat"], activo: true };
const keys = (id) => ({ [id]: SECRET });

test("pickModel openrouter: solo :free, prefiere llama, gemma, mistral, qwen, deepseek; nunca uno pago", () => {
  assert.equal(pickModel("openrouter", ["openai/gpt-5", "qwen/qwen3:free", "meta-llama/llama-3.3-70b:free", "google/gemma-3:free"]), "meta-llama/llama-3.3-70b:free");
  assert.equal(pickModel("openrouter", ["x/pago", "z/otro:free", "deepseek/r1:free", "qwen/q:free"]), "qwen/q:free");
  assert.equal(pickModel("openrouter", ["x/pago", "z/otro:free"]), "z/otro:free");
  assert.equal(pickModel("openrouter", ["openai/gpt-5", "meta-llama/llama-3.3-70b"]), "", "sin gratis, vacío");
  assert.equal(pickModel("openrouter", []), "");
});

test("pickModel groq: llama versatile, después llama instant, después cualquier llama; excluye whisper, tts, guard y embedding", () => {
  assert.equal(pickModel("groq", ["whisper-large-v3", "llama-3.1-8b-instant", "llama-3.3-70b-versatile"]), "llama-3.3-70b-versatile");
  assert.equal(pickModel("groq", ["whisper-large-v3", "llama-3.1-8b-instant", "llama-guard-4-12b", "llama-4-scout"]), "llama-3.1-8b-instant");
  assert.equal(pickModel("groq", ["whisper-large-v3", "llama-guard-4-12b", "llama-4-scout"]), "llama-4-scout");
  assert.equal(pickModel("groq", ["whisper-large-v3", "playai-tts", "gemma2-9b-it"]), "gemma2-9b-it");
  assert.equal(pickModel("groq", ["whisper-large-v3", "playai-tts"]), "");
});

test("pickModel otros: el primero que no está excluido", () => {
  assert.equal(pickModel("otro", ["text-embedding-3", "gpt-x", "gpt-y"]), "gpt-x");
  assert.equal(pickModel("otro", []), "");
});

test("listModels: GET {baseUrl}/models con la clave y devuelve los ids", async () => {
  const f = fakeFetch(() => models("a", "b"));
  const ids = await listModels(GROQ, { apiKey: "K", fetchImpl: f });
  assert.deepEqual(ids, ["a", "b"]);
  assert.equal(f.calls[0].url, "https://api.groq.com/openai/v1/models");
  assert.equal(f.calls[0].method, "GET");
  assert.equal(f.calls[0].headers.Authorization, "Bearer K");
});

test("testProvider con modelo vacío: lista, elige, prueba con ese y devuelve el modelo elegido", async () => {
  const f = fakeFetch((c) => (c.url.endsWith("/models") ? models("openai/gpt-5", "meta-llama/llama-3.3-70b:free") : json({ choices: [{ message: { content: "ok" } }] })));
  const r = await testProvider(ORR, { userKeys: keys("openrouter"), fetchImpl: f });
  assert.equal(r.ok, true);
  assert.equal(r.model, "meta-llama/llama-3.3-70b:free");
  assert.equal(f.calls.length, 2);
  assert.equal(f.calls[1].body.model, "meta-llama/llama-3.3-70b:free");
  assert.ok(!JSON.stringify(r).includes(SECRET));
});

test("testProvider con modelo vacío y sin modelo gratis: mensaje simple y no prueba con uno pago", async () => {
  const f = fakeFetch(() => models("openai/gpt-5"));
  const r = await testProvider(ORR, { userKeys: keys("openrouter"), fetchImpl: f });
  assert.equal(r.ok, false);
  assert.equal(r.code, "error");
  assert.equal(r.message, "No encontré un modelo gratis para usar en OpenRouter.");
  assert.equal(f.calls.length, 1, "solo pidió /models");
});

test("testProvider con model_not_found: elige otro y reintenta una sola vez", async () => {
  const f = fakeFetch((c, n) => {
    if (c.url.endsWith("/models")) return models("whisper-large-v3", "llama-3.1-8b-instant");
    return n === 1 ? NOT_FOUND() : json({ choices: [] });
  });
  const r = await testProvider(GROQ, { userKeys: keys("groq"), fetchImpl: f });
  assert.equal(r.ok, true);
  assert.equal(r.model, "llama-3.1-8b-instant");
  assert.deepEqual(f.calls.map((c) => c.url.split("/").pop()), ["completions", "models", "completions"]);
  assert.equal(f.calls[2].body.model, "llama-3.1-8b-instant");
});

test("testProvider: si el reintento vuelve a fallar no hay un tercer intento", async () => {
  const f = fakeFetch((c) => (c.url.endsWith("/models") ? models("llama-3.1-8b-instant") : NOT_FOUND()));
  const r = await testProvider(GROQ, { userKeys: keys("groq"), fetchImpl: f });
  assert.equal(r.ok, false);
  assert.equal(r.code, "error");
  assert.equal(f.calls.filter((c) => c.url.endsWith("/completions")).length, 2);
  assert.equal(f.calls.filter((c) => c.url.endsWith("/models")).length, 1);
  assert.ok(!JSON.stringify(r).includes(SECRET));
});

test("saveProviderModel: guarda el modelo en settings.json sin tocar lo demás", async () => {
  writeFileSync(path.join(DATA, "settings.json"), JSON.stringify({ active: true, providers: [{ ...GROQ, model: "viejo" }, ORR] }));
  await saveProviderModel("groq", "llama-3.1-8b-instant");
  const s = JSON.parse(readFileSync(path.join(DATA, "settings.json"), "utf8"));
  assert.equal(s.providers.find((p) => p.id === "groq").model, "llama-3.1-8b-instant");
  assert.equal(s.providers.find((p) => p.id === "openrouter").model, "");
  assert.equal(s.active, true);
});

test("chat: si el proveedor responde model_not_found elige otro modelo y reintenta una vez", async () => {
  process.env.AM_A = "key-a";
  exhaustion.clearAll();
  const A = { id: "a", nombre: "A", tipo: "openai-compatible", baseUrl: "https://a.test/v1", model: "viejo", apiKeyEnv: "AM_A", capacidades: ["chat"], activo: true };
  const calls = [];
  chat.setAltFetch(async (url, init) => {
    calls.push({ url: String(url), body: init.body ? JSON.parse(init.body) : null });
    if (String(url).endsWith("/models")) return models("llama-3.1-8b-instant");
    if (calls.filter((c) => c.url.endsWith("/chat/completions")).length === 1) return NOT_FOUND();
    return new Response(`data: ${JSON.stringify({ choices: [{ delta: { content: "Hola" } }] })}\n\ndata: [DONE]\n\n`, { status: 200 });
  });
  try {
    const conv = await chat.newConversation();
    const events = [];
    const send = (e) => events.push(e);
    const r = await chat.runChatChain({ conv, turn: () => "hola", providers: [A], send });
    assert.equal(r.out.status, "ok");
    assert.equal(r.out.text, "Hola");
    assert.equal(calls.filter((c) => c.url.endsWith("/chat/completions")).length, 2);
    assert.equal(calls.at(-1).body.model, "llama-3.1-8b-instant");
  } finally { chat.setAltFetch(null); }
});

test("server: POST /api/providers/:id/test elige el modelo y lo guarda en settings (sin la clave)", { timeout: 40000 }, async () => {
  const hits = [];
  const upstream = http.createServer((req, res) => {
    let body = "";
    req.on("data", (c) => { body += c; });
    req.on("end", () => {
      hits.push(`${req.method} ${req.url}`);
      res.setHeader("Content-Type", "application/json");
      if (req.url === "/v1/models") return res.end(JSON.stringify({ data: [{ id: "whisper-large-v3" }, { id: "llama-3.3-70b-versatile" }] }));
      const m = body ? JSON.parse(body).model : "";
      if (m !== "llama-3.3-70b-versatile") { res.statusCode = 404; return res.end(JSON.stringify({ error: { message: "model_not_found", code: "model_not_found" } })); }
      res.end(JSON.stringify({ choices: [{ message: { content: "ok" } }] }));
    });
  });
  await new Promise((r) => upstream.listen(0, "127.0.0.1", r));
  const up = upstream.address().port;
  const port = 4693;
  const data = mkdtempSync(path.join(tmpdir(), "asis-amsrv-"));
  writeFileSync(path.join(data, "settings.json"), JSON.stringify({ active: true, providers: [{ ...GROQ, baseUrl: `http://127.0.0.1:${up}/v1`, model: "" }] }));
  const server = spawn(process.execPath, [path.join(ROOT, "server.mjs")], {
    env: { ...process.env, ASISTENTE_PORT: String(port), ASISTENTE_DATA: data, ASISTENTE_NO_DESKTOP: "1", GROQ_API_KEY: SECRET },
    stdio: "ignore", windowsHide: true,
  });
  try {
    const base = `http://127.0.0.1:${port}`;
    for (let i = 0; i < 40; i++) { try { if ((await fetch(`${base}/api/health`)).ok) break; } catch { /* arranca */ } await sleep(150); }
    const r = await fetch(`${base}/api/providers/groq/test`, { method: "POST" });
    const t = await r.text();
    assert.ok(!t.includes(SECRET));
    const out = JSON.parse(t);
    assert.equal(out.ok, true, t);
    const saved = readFileSync(path.join(data, "settings.json"), "utf8");
    assert.equal(JSON.parse(saved).providers[0].model, "llama-3.3-70b-versatile");
    assert.ok(!saved.includes(SECRET));
    assert.ok(hits.includes("GET /v1/models"));
  } finally {
    server.kill();
    upstream.close();
  }
});

test("pickModel groq sin llama (lista real de nov 2026): gpt-oss-120b antes que qwen y allam; nunca orpheus (voz)", () => {
  const real = ["meta-llama/llama-prompt-guard-2-22m", "whisper-large-v3", "canopylabs/orpheus-v1-english", "openai/gpt-oss-20b", "canopylabs/orpheus-arabic-saudi", "openai/gpt-oss-120b", "meta-llama/llama-prompt-guard-2-86m", "allam-2-7b", "whisper-large-v3-turbo", "qwen/qwen3.8-27b", "openai/gpt-oss-safeguard-20b"];
  assert.equal(pickModel("groq", real), "openai/gpt-oss-120b");
  assert.equal(pickModel("groq", real.filter((x) => !x.includes("gpt-oss"))), "qwen/qwen3.8-27b");
  assert.equal(pickModel("groq", ["canopylabs/orpheus-v1-english", "whisper-large-v3"]), "");
});
