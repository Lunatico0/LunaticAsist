// Búsqueda web e imágenes con proveedores externos (Gemini, Perplexity) y la prueba de cada proveedor.
// I/O con fetch inyectable (fetchImpl) para los tests. Las claves llegan por parámetro (apiKey), leídas
// del entorno por quien llama: nunca se guardan, ni se loguean, ni salen en un mensaje.
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { httpError } from "./openai.mjs";
import { classifyFailure, failureMessage, resolveApiKey, forCapability, pickModel, isModelMissing, migrateProviders } from "./providers.mjs";
import { DATA_DIR, readJson, writeJsonAtomic } from "./store.mjs";

const trimUrl = (u) => String(u || "").replace(/\/+$/, "");

/** POST JSON con timeout y señal de cancelar. Error HTTP con status y retryAfter (como streamOpenAI). */
async function postJson(url, headers, body, { fetchImpl, signal, timeoutMs }) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(new Error("timeout")), timeoutMs);
  if (signal) {
    if (signal.aborted) ctrl.abort(signal.reason);
    else signal.addEventListener("abort", () => ctrl.abort(signal.reason), { once: true });
  }
  try {
    const res = await (fetchImpl || globalThis.fetch)(url, {
      method: "POST",
      headers: { "Content-Type": "application/json", ...headers },
      body: JSON.stringify(body),
      signal: ctrl.signal,
    });
    if (!res.ok) throw await httpError(res);
    return await res.json();
  } finally {
    clearTimeout(timer);
  }
}

/** GET JSON con timeout y señal de cancelar. Error HTTP con status y retryAfter (como postJson). */
async function getJson(url, headers, { fetchImpl, signal, timeoutMs }) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(new Error("timeout")), timeoutMs);
  if (signal) {
    if (signal.aborted) ctrl.abort(signal.reason);
    else signal.addEventListener("abort", () => ctrl.abort(signal.reason), { once: true });
  }
  try {
    const res = await (fetchImpl || globalThis.fetch)(url, { method: "GET", headers, signal: ctrl.signal });
    if (!res.ok) throw await httpError(res);
    return await res.json();
  } finally {
    clearTimeout(timer);
  }
}

/** Ids de los modelos que ofrece un proveedor compatible con OpenAI: GET {baseUrl}/models con la clave. */
export async function listModels(provider, { apiKey, fetchImpl, signal, timeoutMs = 15000 } = {}) {
  const j = await getJson(`${trimUrl(provider.baseUrl)}/models`, apiKey ? { Authorization: `Bearer ${apiKey}` } : {}, { fetchImpl, signal, timeoutMs });
  const list = Array.isArray(j && j.data) ? j.data : [];
  return list.map((m) => (m && typeof m.id === "string" ? m.id : "")).filter(Boolean);
}

/** Guarda el modelo elegido en settings.json (solo ese campo del proveedor). Sin ese proveedor guardado, lo agrega con los de fábrica. */
export async function saveProviderModel(id, model) {
  const raw = (await readJson("settings.json", {})) || {};
  const list = migrateProviders(raw);
  if (!list.some((p) => p.id === id)) return false;
  await writeJsonAtomic("settings.json", { ...raw, providers: list.map((p) => (p.id === id ? { ...p, model } : p)) });
  return true;
}

const geminiUrl = (p) => `${trimUrl(p.baseUrl)}/models/${p.model}:generateContent`;
const geminiHeaders = (apiKey) => (apiKey ? { "x-goog-api-key": apiKey } : {});
const partsOf = (j) => {
  const c = j && j.candidates && j.candidates[0];
  return (c && c.content && Array.isArray(c.content.parts) ? c.content.parts : []);
};

function dedupeSources(list) {
  const seen = new Set();
  const out = [];
  for (const s of list) {
    if (!s || !s.url || seen.has(s.url)) continue;
    seen.add(s.url);
    out.push({ title: String(s.title || s.url), url: String(s.url) });
  }
  return out;
}

/**
 * Busca en la web con un proveedor gemini (google_search) o perplexity (Agent API).
 * Devuelve { text, sources: [{ title, url }] } sin fuentes repetidas.
 */
export async function searchWeb(provider, query, { apiKey, fetchImpl, signal, timeoutMs = 60000 } = {}) {
  const opts = { fetchImpl, signal, timeoutMs };
  if (provider.tipo === "gemini") {
    const j = await postJson(geminiUrl(provider), geminiHeaders(apiKey), {
      contents: [{ role: "user", parts: [{ text: query }] }],
      tools: [{ google_search: {} }],
    }, opts);
    const text = partsOf(j).map((p) => (typeof p.text === "string" ? p.text : "")).join("").trim();
    const chunks = (j.candidates && j.candidates[0] && j.candidates[0].groundingMetadata && j.candidates[0].groundingMetadata.groundingChunks) || [];
    const sources = dedupeSources(chunks.map((c) => c && c.web && { title: c.web.title, url: c.web.uri }));
    if (!text) throw new Error("La búsqueda no devolvió texto.");
    return { text, sources };
  }
  if (provider.tipo === "perplexity") {
    const body = provider.model
      ? { model: provider.model, input: query, tools: [{ type: "web_search" }] }
      : { effort: "fast", input: query };
    const j = await postJson(`${trimUrl(provider.baseUrl)}/v1/agent`, apiKey ? { Authorization: `Bearer ${apiKey}` } : {}, body, opts);
    let text = "";
    const found = [];
    for (const item of Array.isArray(j.output) ? j.output : []) {
      if (item.type === "message") {
        for (const c of item.content || []) if (c.type === "output_text" && typeof c.text === "string") text += c.text;
      } else if (item.type === "search_results") {
        for (const r of item.results || []) found.push({ title: r.title, url: r.url });
      }
    }
    text = text.trim();
    if (!text) throw new Error("La búsqueda no devolvió texto.");
    return { text, sources: dedupeSources(found) };
  }
  throw new Error(`El proveedor ${provider.nombre || provider.id} no sabe buscar en la web.`);
}

/** Genera una imagen con un proveedor gemini. Devuelve { mime, data: Buffer, text }. */
export async function generateImage(provider, prompt, { apiKey, fetchImpl, signal, timeoutMs = 120000 } = {}) {
  const j = await postJson(geminiUrl(provider), geminiHeaders(apiKey), {
    contents: [{ role: "user", parts: [{ text: prompt }] }],
    generationConfig: { responseModalities: ["TEXT", "IMAGE"] },
  }, { fetchImpl, signal, timeoutMs });
  let text = "", img = null;
  for (const p of partsOf(j)) {
    if (typeof p.text === "string") text += p.text;
    const d = p.inlineData || p.inline_data;
    if (d && d.data && !img) img = { mime: d.mimeType || d.mime_type || "image/png", data: Buffer.from(d.data, "base64") };
  }
  text = text.trim();
  if (!img) throw new Error(`El modelo no devolvió una imagen.${text ? ` ${text}` : ""}`);
  return { mime: img.mime, data: img.data, text };
}

const scrub = (s, key) => (key ? String(s).split(key).join("***") : String(s));

/** Texto de "no hay clave": se pega en Ajustes. La variable de entorno no se nombra en pantalla. */
export function missingKeyMessage() {
  return "Falta la clave: pegala en Ajustes > Proveedores de IA.";
}

const CODE_OF = { auth: "badkey", billing: "nobalance", cuota: "limit", limite: "limit" };

/**
 * Prueba un proveedor con el pedido más barato posible. { ok, code, ms, message, resetsAt? }. Nunca devuelve
 * la clave. code: ok, nokey, badkey (401/403), nobalance (402 o facturación), limit (429, con resetsAt) o error.
 * Las imágenes cuestan una imagen paga: el mensaje de éxito lo aclara.
 */
export async function testProvider(provider, { env = process.env, userKeys, fetchImpl } = {}) {
  const apiKey = resolveApiKey(provider, { env, userKeys }).key || "";
  if (provider.apiKeyEnv && !apiKey) return { ok: false, code: "nokey", ms: 0, message: missingKeyMessage(provider) };
  const needsModel = provider.tipo === "openai-compatible" || provider.tipo === "gemini";
  const autoModel = provider.tipo === "openai-compatible";
  if (needsModel && !autoModel && !provider.model) return { ok: false, code: "error", ms: 0, message: "Falta elegir el modelo de este proveedor." };
  const caps = provider.capacidades || [];
  // Un Gemini unico se prueba por chat; si no tiene chat, por busqueda o por imagenes.
  const cap = provider.tipo === "gemini" ? (caps.includes("chat") ? "chat" : caps.includes("busqueda-web") ? "busqueda-web" : "imagenes") : provider.tipo === "perplexity" ? "busqueda-web" : "chat";
  const p = forCapability(provider, cap);
  const t0 = Date.now();
  try {
    if (cap === "chat") {
      const noFree = { ok: false, code: "error", ms: 0, message: `No encontré un modelo gratis para usar en ${provider.nombre || provider.id}.` };
      let model = p.model;
      // Sin modelo, o con uno que el proveedor no conoce: se pide la lista, se elige uno y se reintenta una sola vez.
      const choose = async () => pickModel(provider.id, await listModels(p, { apiKey, fetchImpl }));
      const ask = (m) => postJson(`${trimUrl(p.baseUrl)}/chat/completions`, apiKey ? { Authorization: `Bearer ${apiKey}` } : {}, {
        model: m,
        messages: [{ role: "user", content: "Respondé solo: ok" }],
        max_tokens: 5,
      }, { fetchImpl, timeoutMs: 30000 });
      if (!model && autoModel) {
        model = await choose();
        if (!model) return { ...noFree, ms: Date.now() - t0 };
      }
      let j;
      try {
        j = await ask(model);
      } catch (e) {
        if (!autoModel || !isModelMissing(e)) throw e;
        const next = await choose();
        if (!next) return { ...noFree, ms: Date.now() - t0 };
        if (next === model) throw e;
        model = next;
        j = await ask(model);
      }
      if (!j || !Array.isArray(j.choices)) throw new Error("La respuesta no tiene el formato esperado.");
      const done = { ok: true, code: "ok", ms: Date.now() - t0, message: "Funciona." };
      if (model !== provider.model) done.model = model;
      return done;
    }
    if (cap === "imagenes") {
      await generateImage(p, "un círculo negro simple sobre fondo blanco", { apiKey, fetchImpl, timeoutMs: 120000 });
      return { ok: true, code: "ok", ms: Date.now() - t0, message: "Funciona. La prueba generó una imagen paga." };
    }
    await searchWeb(p, "Respondé solo: ok", { apiKey, fetchImpl, timeoutMs: 60000 });
    return { ok: true, code: "ok", ms: Date.now() - t0, message: "Funciona." };
  } catch (e) {
    const ms = Date.now() - t0;
    const c = classifyFailure(e);
    // Un error de otro tipo ya trae el status en su mensaje; los clasificados lo suman al texto corto.
    if (c.kind !== "agotado") return { ok: false, code: "error", ms, message: c.kind === "error" ? scrub(String((e && e.message) || e).slice(0, 200), apiKey) : failureMessage(c, provider) };
    const code = CODE_OF[c.reason] || "error";
    const out = { ok: false, code, ms, message: `${failureMessage(c, provider)}${e && e.status ? ` (${e.status})` : ""}` };
    if (code === "limit") out.resetsAt = new Date(c.until).toISOString();
    return out;
  }
}

const EXT = { "image/png": "png", "image/jpeg": "jpg", "image/jpg": "jpg", "image/webp": "webp" };
const pad = (n) => String(n).padStart(2, "0");

/** Guarda la imagen en data/generated-images con nombre AAAAMMDD-HHMMSS-<slug del pedido>.<ext>. */
export async function saveGeneratedImage(buf, mime, prompt, { dir = path.join(DATA_DIR, "generated-images"), now = new Date() } = {}) {
  await mkdir(dir, { recursive: true });
  const stamp = `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}-${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}`;
  const slug = String(prompt || "").normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 40).replace(/-+$/g, "") || "imagen";
  const ext = EXT[String(mime || "").toLowerCase()] || "png";
  const name = `${stamp}-${slug}.${ext}`;
  const file = path.join(dir, name);
  await writeFile(file, buf);
  return { name, path: file };
}
