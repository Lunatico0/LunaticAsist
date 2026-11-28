import "./helpers/profile.mjs";
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

process.env.ASISTENTE_DATA = mkdtempSync(path.join(tmpdir(), "asis-aip-"));
const { searchWeb, generateImage, testProvider, saveGeneratedImage, missingKeyMessage } = await import("../lib/aiproviders.mjs");

const json = (body, status = 200, headers = {}) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json", ...headers } });
/** fetch falso: guarda url, headers y body de cada pedido y contesta con lo que devuelve fn(call). */
function fakeFetch(fn) {
  const calls = [];
  const f = async (url, init) => {
    const call = { url: String(url), headers: init.headers, body: init.body ? JSON.parse(init.body) : null };
    calls.push(call);
    return fn(call, calls.length);
  };
  f.calls = calls;
  return f;
}

const GEM = { id: "gb", nombre: "Gemini búsqueda", tipo: "gemini", baseUrl: "https://generativelanguage.googleapis.com/v1beta", model: "gemini-2.5-flash-lite", apiKeyEnv: "GEMINI_API_KEY", capacidades: ["busqueda-web"], activo: true };
const IMG = { ...GEM, id: "gi", nombre: "Gemini imágenes", model: "gemini-3.1-flash-image", capacidades: ["imagenes"] };
const PPLX = { id: "pp", nombre: "Perplexity", tipo: "perplexity", baseUrl: "https://api.perplexity.ai", model: "", apiKeyEnv: "PERPLEXITY_API_KEY", capacidades: ["busqueda-web"], activo: true };
const CHAT = { id: "g", nombre: "Groq", tipo: "openai-compatible", baseUrl: "https://api.groq.com/openai/v1/", model: "llama-3.3-70b-versatile", apiKeyEnv: "GROQ_API_KEY", capacidades: ["chat"], activo: true };

test("searchWeb gemini: generateContent con google_search, texto y fuentes sin duplicados", async () => {
  const f = fakeFetch(() => json({ candidates: [{ content: { parts: [{ text: "El dólar " }, { text: "sube." }] }, groundingMetadata: { groundingChunks: [{ web: { uri: "https://a.test", title: "A" } }, { web: { uri: "https://a.test", title: "A de nuevo" } }, { web: { uri: "https://b.test", title: "B" } }, {}] } }] }));
  const r = await searchWeb(GEM, "dólar hoy", { apiKey: "KEY", fetchImpl: f });
  assert.equal(r.text, "El dólar sube.");
  assert.deepEqual(r.sources, [{ title: "A", url: "https://a.test" }, { title: "B", url: "https://b.test" }]);
  const c = f.calls[0];
  assert.equal(c.url, "https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash-lite:generateContent");
  assert.equal(c.headers["x-goog-api-key"], "KEY");
  assert.deepEqual(c.body.tools, [{ google_search: {} }]);
  assert.equal(c.body.contents[0].parts[0].text, "dólar hoy");
});

test("searchWeb perplexity: Agent API con effort fast, o con modelo y web_search", async () => {
  const body = { output: [{ type: "search_results", results: [{ id: 1, url: "https://p.test", title: "P", snippet: "s" }, { id: 2, url: "https://p.test", title: "P2" }] }, { type: "message", content: [{ type: "output_text", text: "Respuesta." }] }] };
  const f = fakeFetch(() => json(body));
  const r = await searchWeb(PPLX, "algo", { apiKey: "PK", fetchImpl: f });
  assert.equal(r.text, "Respuesta.");
  assert.deepEqual(r.sources, [{ title: "P", url: "https://p.test" }]);
  assert.equal(f.calls[0].url, "https://api.perplexity.ai/v1/agent");
  assert.equal(f.calls[0].headers.Authorization, "Bearer PK");
  assert.deepEqual(f.calls[0].body, { effort: "fast", input: "algo" });
  await searchWeb({ ...PPLX, model: "perplexity/sonar" }, "algo", { apiKey: "PK", fetchImpl: f });
  assert.deepEqual(f.calls[1].body, { model: "perplexity/sonar", input: "algo", tools: [{ type: "web_search" }] });
});

test("searchWeb: error HTTP con status, retryAfter y cuerpo recortado a 300", async () => {
  const f = fakeFetch(() => new Response("x".repeat(1000), { status: 429, headers: { "retry-after": "42" } }));
  await assert.rejects(searchWeb(GEM, "q", { apiKey: "K", fetchImpl: f }), (e) => {
    assert.equal(e.status, 429);
    assert.equal(e.retryAfter, 42);
    assert.ok(e.message.length < 400);
    return true;
  });
  const g = fakeFetch(() => new Response("no", { status: 500 }));
  await assert.rejects(searchWeb(PPLX, "q", { apiKey: "K", fetchImpl: g }), (e) => e.status === 500 && e.retryAfter === null);
});

test("generateImage: responseModalities, imagen en base64 y texto opcional", async () => {
  const png = Buffer.from("PNGDATA");
  const f = fakeFetch(() => json({ candidates: [{ content: { parts: [{ text: "Acá va." }, { inlineData: { mimeType: "image/png", data: png.toString("base64") } }] } }] }));
  const r = await generateImage(IMG, "un búho", { apiKey: "K", fetchImpl: f });
  assert.equal(r.mime, "image/png");
  assert.deepEqual(r.data, png);
  assert.equal(r.text, "Acá va.");
  assert.equal(f.calls[0].url, "https://generativelanguage.googleapis.com/v1beta/models/gemini-3.1-flash-image:generateContent");
  assert.deepEqual(f.calls[0].body.generationConfig, { responseModalities: ["TEXT", "IMAGE"] });
  const g = fakeFetch(() => json({ candidates: [{ content: { parts: [{ inline_data: { mime_type: "image/webp", data: png.toString("base64") } }] } }] }));
  assert.equal((await generateImage(IMG, "x", { apiKey: "K", fetchImpl: g })).mime, "image/webp");
});

test("generateImage: sin imagen en la respuesta falla con el texto que haya", async () => {
  const f = fakeFetch(() => json({ candidates: [{ content: { parts: [{ text: "No puedo." }] } }] }));
  await assert.rejects(generateImage(IMG, "x", { apiKey: "K", fetchImpl: f }), /El modelo no devolvió una imagen\..*No puedo\./);
});

test("testProvider: sin variable de la clave y sin modelo", async () => {
  const f = fakeFetch(() => json({}));
  const noKey = await testProvider(CHAT, { env: {}, fetchImpl: f });
  assert.deepEqual(noKey, { ok: false, code: "nokey", ms: 0, message: "Falta la clave: pegala en Ajustes > Proveedores de IA." });
  assert.equal(missingKeyMessage({ apiKeyEnv: "GROQ_API_KEY" }), "Falta la clave: pegala en Ajustes > Proveedores de IA.", "la variable no se nombra");
  const noModel = await testProvider({ ...CHAT, model: "" }, { env: { GROQ_API_KEY: "k" }, fetchImpl: f });
  assert.equal(noModel.ok, false);
  assert.match(noModel.message, /modelo/i);
  assert.equal(f.calls.length, 1, "sin modelo solo pidió la lista de modelos");
  assert.ok(f.calls[0].url.endsWith("/models"));
});

test("testProvider openai-compatible: chat/completions no streaming y la clave nunca vuelve", async () => {
  const f = fakeFetch(() => json({ choices: [{ message: { content: "ok" } }] }));
  const r = await testProvider(CHAT, { env: { GROQ_API_KEY: "SECRETA123" }, fetchImpl: f });
  assert.equal(r.ok, true);
  assert.equal(f.calls[0].url, "https://api.groq.com/openai/v1/chat/completions");
  assert.equal(f.calls[0].headers.Authorization, "Bearer SECRETA123");
  assert.deepEqual(f.calls[0].body, { model: "llama-3.3-70b-versatile", messages: [{ role: "user", content: "Respondé solo: ok" }], max_tokens: 5 });
  assert.doesNotMatch(JSON.stringify(r), /SECRETA123/);
  const sinClave = await testProvider({ ...CHAT, baseUrl: "https://sin-clave.test/v1", apiKeyEnv: "" }, { env: {}, fetchImpl: f });
  assert.equal(sinClave.ok, true);
  assert.equal(f.calls[1].headers.Authorization, undefined);
});

test("testProvider: 401 da el mensaje de clave con el status, sin filtrar la clave", async () => {
  const f = fakeFetch(() => new Response("invalid key SECRETA123", { status: 401 }));
  const r = await testProvider(CHAT, { env: { GROQ_API_KEY: "SECRETA123" }, fetchImpl: f });
  assert.equal(r.ok, false);
  assert.match(r.message, /La clave no es válida o no tiene permiso\./);
  assert.match(r.message, /401/);
  assert.doesNotMatch(r.message, /SECRETA123/);
});

test("testProvider gemini: búsqueda por searchWeb e imágenes avisando el costo; billing de imágenes", async () => {
  const ok = fakeFetch(() => json({ candidates: [{ content: { parts: [{ text: "ok" }] } }] }));
  const s = await testProvider(GEM, { env: { GEMINI_API_KEY: "k" }, fetchImpl: ok });
  assert.equal(s.ok, true);
  assert.ok(ok.calls[0].body.tools);
  const img = fakeFetch(() => json({ candidates: [{ content: { parts: [{ inlineData: { mimeType: "image/png", data: "QQ==" } }] } }] }));
  const i = await testProvider(IMG, { env: { GEMINI_API_KEY: "k" }, fetchImpl: img });
  assert.equal(i.ok, true);
  assert.match(i.message, /imagen paga/);
  const billing = fakeFetch(() => new Response(JSON.stringify({ error: { status: "FAILED_PRECONDITION", message: "billing" } }), { status: 400 }));
  const b = await testProvider(IMG, { env: { GEMINI_API_KEY: "k" }, fetchImpl: billing });
  assert.equal(b.ok, false);
  assert.match(b.message, /imágenes de Gemini son pagas/);
  const pp = fakeFetch(() => json({ output: [{ type: "message", content: [{ type: "output_text", text: "ok" }] }] }));
  assert.equal((await testProvider(PPLX, { env: { PERPLEXITY_API_KEY: "k" }, fetchImpl: pp })).ok, true);
});

test("saveGeneratedImage: crea la carpeta y nombra AAAAMMDD-HHMMSS-slug.ext", async () => {
  const dir = path.join(mkdtempSync(path.join(tmpdir(), "asis-img-")), "generated-images");
  const now = new Date(2026, 10, 27, 9, 5, 7);
  const r = await saveGeneratedImage(Buffer.from("abc"), "image/png", "Un Búho, con sombrero!!! " + "x".repeat(80), { dir, now });
  assert.match(r.name, /^20261127-090507-un-buho-con-sombrero-x+\.png$/);
  assert.ok(r.name.split("-").slice(2).join("-").replace(/\.png$/, "").length <= 40);
  assert.equal(r.path, path.join(dir, r.name));
  assert.equal(readFileSync(r.path, "utf8"), "abc");
  assert.equal((await saveGeneratedImage(Buffer.from("j"), "image/jpeg", "", { dir, now })).name.endsWith(".jpg"), true);
  assert.equal((await saveGeneratedImage(Buffer.from("w"), "image/webp", "a", { dir, now })).name.endsWith(".webp"), true);
  const def = await saveGeneratedImage(Buffer.from("d"), "image/png", "por defecto", { now });
  assert.ok(existsSync(def.path));
  assert.ok(def.path.startsWith(process.env.ASISTENTE_DATA));
});

test("testProvider: code ok con ms medidos", async () => {
  const f = fakeFetch(() => json({ choices: [{ message: { content: "ok" } }] }));
  const r = await testProvider(CHAT, { env: { GROQ_API_KEY: "k" }, fetchImpl: f });
  assert.equal(r.code, "ok");
  assert.equal(typeof r.ms, "number");
  assert.ok(r.ms >= 0);
});

test("testProvider: 401 y 403 badkey, 402 nobalance, 429 limit con resetsAt, red o 500 error", async () => {
  const run = (status, headers = {}, body = "x") => testProvider(CHAT, { env: { GROQ_API_KEY: "k" }, fetchImpl: fakeFetch(() => new Response(body, { status, headers })) });
  assert.equal((await run(401)).code, "badkey");
  assert.equal((await run(403)).code, "badkey");
  assert.equal((await run(402)).code, "nobalance");
  const l = await run(429, { "retry-after": "30" }, "slow down");
  assert.equal(l.code, "limit");
  assert.ok(Date.parse(l.resetsAt) > Date.now(), "resetsAt es una fecha futura");
  const q = await run(429, {}, "You exceeded your current quota");
  assert.equal(q.code, "limit");
  assert.ok(q.resetsAt);
  assert.equal((await run(500)).code, "error");
  const net = await testProvider(CHAT, { env: { GROQ_API_KEY: "k" }, fetchImpl: async () => { throw new Error("fetch failed"); } });
  assert.equal(net.code, "error");
  assert.equal(net.ok, false);
  assert.equal((await testProvider({ ...CHAT, model: "" }, { env: { GROQ_API_KEY: "k" }, fetchImpl: fakeFetch(() => json({})) })).code, "error");
});

test("testProvider gemini unico: prueba por chat con el endpoint compatible", async () => {
  const f = fakeFetch(() => json({ choices: [{ message: { content: "ok" } }] }));
  const G = { id: "gemini", nombre: "Gemini", tipo: "gemini", baseUrl: "https://generativelanguage.googleapis.com/v1beta", model: "gemini-3.5-flash-lite", apiKeyEnv: "GEMINI_API_KEY", capacidades: ["chat", "busqueda-web"], activo: true };
  const r = await testProvider(G, { env: { GEMINI_API_KEY: "k" }, fetchImpl: f });
  assert.equal(r.code, "ok");
  assert.equal(f.calls[0].url, "https://generativelanguage.googleapis.com/v1beta/openai/chat/completions");
});
