import "./helpers/profile.mjs";
import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

process.env.ASISTENTE_DATA = mkdtempSync(path.join(tmpdir(), "asis-fb-"));
const { getConversation } = await import("../lib/store.mjs");
const chat = await import("../lib/chat.mjs");
const { exhaustion } = await import("../lib/providers.mjs");

process.env.FB_A = "key-a";
process.env.FB_B = "key-b";
process.env.FB_GEM = "key-gem";
const noop = () => {};
const RESETS = "2026-11-27T20:00:00.000Z";

const chatProv = (id, host, env) => ({ id, nombre: id.toUpperCase(), tipo: "openai-compatible", baseUrl: `https://${host}/v1`, model: "m", apiKeyEnv: env, capacidades: ["chat"], activo: true });
const A = chatProv("a", "a.test", "FB_A");
const B = chatProv("b", "b.test", "FB_B");
const SEARCH = { id: "gs", nombre: "Gem busqueda", tipo: "gemini", baseUrl: "https://gem.test/v1beta", model: "gm", apiKeyEnv: "FB_GEM", capacidades: ["busqueda-web"], activo: true };
const IMAGE = { id: "gi", nombre: "Gem imagenes", tipo: "gemini", baseUrl: "https://gem.test/v1beta", model: "gi", apiKeyEnv: "FB_GEM", capacidades: ["imagenes"], activo: true };

const sse = (text) => new Response(`data: ${JSON.stringify({ choices: [{ delta: { content: text } }] })}\n\ndata: [DONE]\n\n`, { status: 200 });
const json = (b, status = 200) => new Response(JSON.stringify(b), { status, headers: { "Content-Type": "application/json" } });

/** fetch falso por host: routes[host](call) -> Response. Guarda las llamadas. */
function useFetch(routes) {
  const calls = [];
  chat.setAltFetch(async (url, init) => {
    const u = new URL(String(url));
    calls.push({ url: String(url), host: u.host, body: init.body ? JSON.parse(init.body) : null });
    const r = routes[u.host];
    if (!r) throw new Error(`host inesperado ${u.host}`);
    return r(calls.at(-1));
  });
  return calls;
}

/** claude falso: limit, o ok con texto. Guarda los prompts. */
function useClaude({ limit = false, text = "RESUMEN: Listo.\nMi señor, listo." } = {}) {
  const prompts = [];
  chat.setLiveRunner(async () => null);
  chat.setClaudeRunner(({ prompt }) => {
    prompts.push(prompt);
    const res = limit
      ? { code: 0, limited: true, resetsAt: RESETS, stderr: "", timedOut: false, cancelled: false, result: null }
      : { code: 0, limited: false, stderr: "", timedOut: false, cancelled: false, result: { ok: true, text, cost: 0.01 } };
    return { cancel: noop, promise: Promise.resolve(res) };
  });
  return prompts;
}

const run = async (conv, text, settings, extra = {}) => {
  const events = [];
  const msg = await chat.sendChat({ convId: conv.id, text, settings: { provider: "claude", autoFallback: true, ...settings }, send: (e) => events.push(e), ...extra });
  return { msg, events };
};
const types = (events, t) => events.filter((e) => e.type === t);

beforeEach(() => { exhaustion.clearAll(); chat.setAltFetch(null); });

test("Claude en limit: el primero da 429, el segundo responde; el primero queda agotado y no se le pega", async () => {
  useClaude({ limit: true });
  const calls = useFetch({
    "a.test": () => new Response("slow down", { status: 429, headers: { "retry-after": "30" } }),
    "b.test": () => sse("Hola desde B"),
  });
  const conv = await chat.newConversation();
  const { msg, events } = await run(conv, "hola", { providers: [A, B] });
  assert.deepEqual(types(events, "fallback"), [
    { type: "fallback", from: "claude", to: "a", toName: "A", reason: "limite", resetsAt: RESETS },
    { type: "fallback", from: "a", to: "b", toName: "B", reason: "limite", resetsAt: null },
  ]);
  assert.equal(msg.status, "ok");
  assert.equal(msg.provider, "openai");
  assert.equal(msg.providerId, "b");
  assert.equal(msg.providerName, "B");
  assert.equal(msg.fallback, true);
  assert.match(msg.content, /Hola desde B/);
  assert.deepEqual(calls.map((c) => c.host), ["a.test", "b.test"]);
  assert.ok(exhaustion.get("a", Date.now()), "a quedó agotado");

  // Turno siguiente elegido directo: a se salta y no hay evento fallback.
  calls.length = 0;
  const next = await run(conv, "otra", { providers: [A, B] }, { provider: "openai" });
  assert.deepEqual(calls.map((c) => c.host), ["b.test"], "no le pega a a");
  assert.equal(types(next.events, "fallback").length, 0);
  assert.equal(next.msg.providerId, "b");
  assert.equal(next.msg.fallback, undefined);
  assert.equal((await getConversation(conv.id)).messages.at(-1).providerId, "b");
});

test("un proveedor caído se salta sin marcarlo; un error de otro tipo corta la cadena", async () => {
  useClaude({ limit: true });
  useFetch({ "a.test": () => { throw new TypeError("fetch failed"); }, "b.test": () => sse("B responde") });
  const conv = await chat.newConversation();
  const { msg, events } = await run(conv, "hola", { providers: [A, B] });
  assert.equal(msg.providerId, "b");
  assert.equal(types(events, "fallback")[1].reason, "caido");
  assert.equal(exhaustion.get("a", Date.now()), null, "caído no se marca");

  const calls = useFetch({ "a.test": () => new Response("boom", { status: 500 }), "b.test": () => sse("no debería") });
  const cut = await run(await chat.newConversation(), "hola", { providers: [A, B] });
  assert.equal(cut.msg.status, "error");
  assert.deepEqual(calls.map((c) => c.host), ["a.test"], "error 500 corta");
});

test("Claude en limit con la cadena vacía queda como hoy (status limit, sin fallback)", async () => {
  useClaude({ limit: true });
  const calls = useFetch({});
  delete process.env.FB_NOPE;
  const conv = await chat.newConversation();
  const { msg, events } = await run(conv, "hola", { providers: [chatProv("z", "z.test", "FB_NOPE")] });
  assert.equal(msg.status, "limit");
  assert.equal(msg.provider, "claude");
  assert.equal(types(events, "fallback").length, 0);
  assert.equal(calls.length, 0);
});

test("si todos fallan: error con el último motivo", async () => {
  useClaude({ limit: true });
  useFetch({ "a.test": () => new Response("x", { status: 401 }), "b.test": () => new Response("x", { status: 402 }) });
  const { msg } = await run(await chat.newConversation(), "hola", { providers: [A, B] });
  assert.equal(msg.status, "error");
  assert.equal(msg.error, "Ningún proveedor alternativo pudo responder: Sin crédito o sin facturación activa.");
  assert.ok(exhaustion.get("a", Date.now()) && exhaustion.get("b", Date.now()));
});

test("proveedor alternativo elegido y cadena vacía: error claro y sin fallback", async () => {
  useClaude();
  const { msg, events } = await run(await chat.newConversation(), "hola", { providers: [chatProv("z", "z.test", "FB_NOPE")] }, { provider: "openai" });
  assert.equal(msg.status, "error");
  assert.equal(msg.error, "No hay ninguna IA de reserva lista. Revisá Ajustes > Proveedores de IA.");
  assert.equal(types(events, "fallback").length, 0);
});

test("búsqueda web: el bloque entra al turno de Claude y el mensaje guarda las fuentes", async () => {
  const prompts = useClaude();
  const calls = useFetch({ "gem.test": () => json({ candidates: [{ content: { parts: [{ text: "El dólar está a 1000." }] }, groundingMetadata: { groundingChunks: [{ web: { uri: "https://a.test/n", title: "Nota" } }] } }] }) });
  const { msg, events } = await run(await chat.newConversation(), "buscá en internet el dólar de hoy", { providers: [A, SEARCH] });
  assert.equal(types(events, "search")[0].provider, "Gem busqueda");
  assert.match(types(events, "search")[0].query, /dólar/);
  assert.deepEqual(types(events, "search-done"), [{ type: "search-done", provider: "Gem busqueda", sources: [{ title: "Nota", url: "https://a.test/n" }] }]);
  assert.equal(calls.length, 1);
  assert.match(prompts[0], /\[Búsqueda web hecha con Gem busqueda\./);
  assert.match(prompts[0], /El dólar está a 1000\./);
  assert.match(prompts[0], /1\. Nota: https:\/\/a\.test\/n/);
  assert.deepEqual(msg.sources, [{ title: "Nota", url: "https://a.test/n" }]);
  assert.equal(msg.searchProvider, "Gem busqueda");
  assert.equal(msg.providerId, "claude");
});

test("búsqueda web que falla: avisa y el turno sigue sin búsqueda", async () => {
  const prompts = useClaude();
  useFetch({ "gem.test": () => new Response("no", { status: 401 }) });
  const { msg, events } = await run(await chat.newConversation(), "googleá el clima", { providers: [SEARCH] });
  assert.equal(types(events, "search-failed").length, 1);
  assert.match(types(events, "search-failed")[0].error, /clave/);
  assert.equal(msg.status, "ok");
  assert.doesNotMatch(prompts[0], /Búsqueda web hecha/);
  assert.equal(msg.sources, undefined);
});

test("sin proveedor de búsqueda usable no hay búsqueda ni eventos", async () => {
  const prompts = useClaude();
  const { events } = await run(await chat.newConversation(), "buscá en internet algo", { providers: [A] });
  assert.equal(types(events, "search").length, 0);
  assert.doesNotMatch(prompts[0], /Búsqueda web hecha/);
});

test("pedido de imagen: guarda el archivo y el mensaje, sin turno de modelo ni marcar entregadas", async () => {
  const prompts = useClaude();
  const png = Buffer.from("PNGDATA");
  const calls = useFetch({ "gem.test": () => json({ candidates: [{ content: { parts: [{ text: "Va." }, { inlineData: { mimeType: "image/png", data: png.toString("base64") } }] } }] }) });
  const conv = await chat.newConversation();
  await chat.appendAgentReply(conv.id, { from: "sesion-x", text: "build listo" });
  const { msg, events } = await run(conv, "generame una imagen de un búho", { providers: [A, IMAGE] });
  assert.equal(prompts.length, 0, "no corrió ningún modelo de texto");
  assert.equal(calls.length, 1);
  assert.deepEqual(types(events, "image"), [{ type: "image", provider: "Gem imagenes" }]);
  assert.equal(types(events, "done").length, 1);
  assert.equal(msg.provider, "imagen");
  assert.equal(msg.providerId, "gi");
  assert.equal(msg.status, "ok");
  assert.equal(msg.summary, "Imagen generada");
  assert.match(msg.content, /^Listo, acá está la imagen\./);
  assert.match(msg.content, /Va\./);
  assert.equal(msg.images.length, 1);
  assert.equal(msg.images[0].mime, "image/png");
  assert.ok(existsSync(msg.images[0].path));
  assert.match(msg.images[0].name, /-un-buho/);
  const saved = await getConversation(conv.id);
  assert.equal(saved.messages.at(-1).id, msg.id);
  assert.equal(saved.messages.find((m) => m.role === "agent").delivered, false);
});

test("pedido de imagen que falla (billing): mensaje con status error y el texto de failureMessage", async () => {
  useClaude();
  useFetch({ "gem.test": () => new Response(JSON.stringify({ error: { status: "FAILED_PRECONDITION" } }), { status: 400 }) });
  const { msg, events } = await run(await chat.newConversation(), "/imagen un gato", { providers: [IMAGE] });
  assert.equal(msg.status, "error");
  assert.equal(msg.provider, "imagen");
  assert.match(msg.error, /imágenes de Gemini son pagas/);
  assert.equal(msg.images, undefined);
  assert.equal(types(events, "done").length, 1);
});

test("pedido de imagen sin proveedor de imágenes usable sigue el camino normal", async () => {
  const prompts = useClaude();
  const { msg } = await run(await chat.newConversation(), "generame una imagen de un gato", { providers: [A] });
  assert.equal(prompts.length, 1);
  assert.equal(msg.provider, "claude");
});
