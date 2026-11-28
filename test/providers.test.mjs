import "./helpers/profile.mjs";
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  PROVIDER_TYPES, CAPABILITIES, DEFAULT_PROVIDERS, migrateProviders, validateProviders, providerStatus, resolveApiKey, chainFor,
  createExhaustion, forCapability, classifyFailure, failureMessage, wantsWebSearch, wantsImage, webSearchBlock,
} from "../lib/providers.mjs";
import { setKeystore, createKeystore } from "../lib/keystore.mjs";

const NOW = Date.parse("2026-11-27T12:00:00Z");
const H = 3600000;
const ids = (l) => l.map((p) => p.id);
const prov = (o = {}) => ({ id: "x", nombre: "X", tipo: "openai-compatible", baseUrl: "https://x.test/v1", model: "m", apiKeyEnv: "X_KEY", capacidades: ["chat"], activo: true, ...o });

test("constantes y DEFAULT_PROVIDERS: orden, congelado y sin campo de clave", () => {
  assert.deepEqual(PROVIDER_TYPES, ["openai-compatible", "gemini", "perplexity"]);
  assert.deepEqual(CAPABILITIES, ["chat", "busqueda-web", "imagenes"]);
  assert.deepEqual(ids(DEFAULT_PROVIDERS), ["gemini", "groq", "openrouter", "perplexity"]);
  assert.ok(Object.isFrozen(DEFAULT_PROVIDERS));
  assert.deepEqual(DEFAULT_PROVIDERS.map((p) => p.activo), [true, true, true, false]);
  const g = DEFAULT_PROVIDERS[0];
  assert.equal(g.tipo, "gemini");
  assert.deepEqual(g.capacidades, ["chat", "busqueda-web"], "imagenes queda opcional y apagada");
  assert.equal(g.baseUrl, "https://generativelanguage.googleapis.com/v1beta");
  assert.equal(g.model, "gemini-3.5-flash-lite");
  assert.equal(DEFAULT_PROVIDERS.find((p) => p.id === "openrouter").model, "");
  assert.equal(DEFAULT_PROVIDERS.find((p) => p.id === "ollama"), undefined, "nada de modelos locales");
  assert.ok(DEFAULT_PROVIDERS.every((p) => !/ollama|localhost|127.0.0.1|:11434/i.test(JSON.stringify(p))));
  for (const p of DEFAULT_PROVIDERS) assert.ok(!("apiKey" in p));
  assert.equal(validateProviders(DEFAULT_PROVIDERS).ok, true);
});

test("migrateProviders: sin providers ni openai devuelve los de fábrica", () => {
  const m = migrateProviders({});
  assert.deepEqual(m, DEFAULT_PROVIDERS.map((p) => ({ ...p, capacidades: [...p.capacidades] })));
  assert.notEqual(m[0], DEFAULT_PROVIDERS[0], "es una copia");
});

test("migrateProviders: openai local (localhost, 127.0.0.1, ::1, 0.0.0.0 o puerto 11434) no se migra", () => {
  for (const baseUrl of ["http://localhost:11434/v1", "http://127.0.0.1:8080/v1", "http://[::1]:9000/v1", "http://0.0.0.0:1234/v1", "http://192.168.1.5:11434/v1", "http://LOCALHOST/v1"]) {
    const m = migrateProviders({ openai: { baseUrl, model: "llama3.1", apiKeyEnv: "" } });
    assert.deepEqual(ids(m), ids(DEFAULT_PROVIDERS), baseUrl);
  }
});

test("migrateProviders: openai de otro host con modelo se agrega al final como 'alternativo' sin perder datos", () => {
  const m = migrateProviders({ openai: { baseUrl: "https://api.openai.com/v1", model: "gpt-x", apiKeyEnv: "OPENAI_API_KEY" } });
  assert.deepEqual(ids(m), [...ids(DEFAULT_PROVIDERS), "alternativo"]);
  const a = m.at(-1);
  assert.equal(a.nombre, "Alternativo (migrado)");
  assert.deepEqual([a.baseUrl, a.model, a.apiKeyEnv], ["https://api.openai.com/v1", "gpt-x", "OPENAI_API_KEY"]);
  assert.deepEqual(a.capacidades, ["chat"]);
  assert.equal(a.tipo, "openai-compatible");
  assert.equal(a.activo, true);
});

test("migrateProviders: openai de otro host sin modelo o sin base no agrega nada", () => {
  assert.deepEqual(ids(migrateProviders({ openai: { baseUrl: "https://api.openai.com/v1", model: "", apiKeyEnv: "" } })), ids(DEFAULT_PROVIDERS));
  assert.deepEqual(ids(migrateProviders({ openai: { baseUrl: "", model: "", apiKeyEnv: "" } })), ids(DEFAULT_PROVIDERS));
});

test("validateProviders: rechaza una baseUrl local", () => {
  for (const baseUrl of ["http://localhost:11434/v1", "http://127.0.0.1/v1", "http://[::1]:80/v1", "http://0.0.0.0:5/v1", "https://otro.test:11434/v1"]) {
    const r = validateProviders([prov({ baseUrl })]);
    assert.equal(r.ok, false, baseUrl);
    assert.ok(r.errors.some((e) => e.includes("Solo proveedores por API: no se aceptan modelos locales.")), baseUrl);
  }
  assert.equal(validateProviders([prov()]).ok, true);
});

test("resolveApiKey: la clave de usuario gana sobre el env, y el env sobre nada", () => {
  const p = prov({ id: "g", apiKeyEnv: "G_KEY" });
  assert.deepEqual(resolveApiKey(p, { env: { G_KEY: "ENVK" } }), { key: "ENVK", source: "env" });
  assert.deepEqual(resolveApiKey(p, { env: { G_KEY: "ENVK" }, userKeys: { g: "USERK" } }), { key: "USERK", source: "guardada" });
  assert.deepEqual(resolveApiKey(p, { env: { G_KEY: "ENVK" }, userKeys: { otro: "X" } }), { key: "ENVK", source: "env" });
  assert.deepEqual(resolveApiKey(p, { env: {} }), { key: null, source: null });
  assert.deepEqual(resolveApiKey(p, { env: { G_KEY: "  " } }), { key: null, source: null });
  assert.deepEqual(resolveApiKey(prov({ apiKeyEnv: "" }), { env: {} }), { key: null, source: null });
  assert.deepEqual(resolveApiKey(prov({ id: "g", apiKeyEnv: "" }), { env: {}, userKeys: { g: "USERK" } }), { key: "USERK", source: "guardada" });
});

test("providerStatus: keySource y keyDefined salen de resolveApiKey", () => {
  const p = prov({ id: "g", apiKeyEnv: "G_KEY" });
  assert.equal(providerStatus(p, { env: { G_KEY: "k" } }).keySource, "env");
  assert.equal(providerStatus(p, { env: {}, userKeys: { g: "u" } }).keySource, "guardada");
  assert.equal(providerStatus(p, { env: {}, userKeys: { g: "u" } }).usable, true);
  const s = providerStatus(p, { env: {} });
  assert.equal(s.keySource, null);
  assert.equal(s.keyDefined, false);
  assert.equal(s.reason, "sin-clave");
  assert.equal(providerStatus(prov({ apiKeyEnv: "" }), { env: {} }).keyDefined, null);
  assert.doesNotMatch(JSON.stringify(providerStatus(p, { env: { G_KEY: "SECRETO" } })), /SECRETO/);
});

test("migrateProviders: con providers guardados los normaliza y no mira settings.openai", () => {
  const raw = { openai: { baseUrl: "https://otra.test/v1", model: "z" }, providers: [{ id: "a", nombre: " A ", tipo: "gemini", baseUrl: "https://g.test", model: "m", apiKeyEnv: "K", capacidades: ["busqueda-web"], activo: 1, apiKey: "SECRETO", extra: 1 }] };
  const m = migrateProviders(raw);
  assert.equal(m.length, 1);
  assert.deepEqual(m[0], { id: "a", nombre: "A", tipo: "gemini", baseUrl: "https://g.test", model: "m", apiKeyEnv: "K", capacidades: ["busqueda-web"], activo: true });
});

test("validateProviders: lista válida y campos desconocidos (apiKey incluida) descartados", () => {
  const r = validateProviders([{ ...prov(), apiKey: "no", otro: 1 }]);
  assert.equal(r.ok, true, r.errors.join(" "));
  assert.deepEqual(Object.keys(r.providers[0]).sort(), ["activo", "apiKeyEnv", "baseUrl", "capacidades", "id", "model", "nombre", "tipo"]);
});

test("validateProviders: reglas de id, nombre, tipo, url, modelo y activo", () => {
  const bad = (o, re) => { const r = validateProviders([prov(o)]); assert.equal(r.ok, false, JSON.stringify(o)); assert.match(r.errors.join(" "), re, JSON.stringify(o)); };
  bad({ id: "Mayus" }, /id/i);
  bad({ id: "" }, /id/i);
  bad({ id: "a".repeat(41) }, /id/i);
  bad({ nombre: "" }, /nombre/i);
  bad({ nombre: "n".repeat(61) }, /nombre/i);
  bad({ tipo: "otro" }, /tipo/i);
  bad({ baseUrl: "ftp://x" }, /url/i);
  bad({ model: "con espacio" }, /modelo/i);
  bad({ activo: "si" }, /activo/i);
  assert.equal(validateProviders([prov({ model: "" })]).ok, true, "modelo vacío se acepta al guardar");
  assert.equal(validateProviders([prov({ model: "google/gemma-3:free" })]).ok, true);
});

test("validateProviders: id repetido, máximo 20 y no-lista", () => {
  assert.match(validateProviders([prov(), prov()]).errors.join(" "), /repetido/i);
  const many = Array.from({ length: 21 }, (_, i) => prov({ id: `p${i}` }));
  assert.match(validateProviders(many).errors.join(" "), /20/);
  assert.equal(validateProviders(many.slice(0, 20)).ok, true);
  assert.equal(validateProviders("x").ok, false);
});

test("validateProviders: capacidades vacías o que no corresponden al tipo", () => {
  assert.equal(validateProviders([prov({ capacidades: [] })]).ok, false);
  assert.equal(validateProviders([prov({ capacidades: ["imagenes"] })]).ok, false, "openai-compatible solo chat");
  assert.equal(validateProviders([prov({ tipo: "gemini", capacidades: ["chat", "busqueda-web"] })]).ok, true, "un solo Gemini hace chat y busqueda");
  assert.equal(validateProviders([prov({ tipo: "gemini", capacidades: ["busqueda-web", "imagenes"] })]).ok, true);
  assert.equal(validateProviders([prov({ tipo: "perplexity", capacidades: ["busqueda-web"] })]).ok, true);
  assert.equal(validateProviders([prov({ tipo: "perplexity", capacidades: ["imagenes"] })]).ok, false);
  assert.equal(validateProviders([prov({ capacidades: ["raro"] })]).ok, false);
});

test("validateProviders: una clave pegada en apiKeyEnv se rechaza con el aviso", () => {
  const MSG = /Eso parece una clave, no el nombre de una variable de entorno\./;
  for (const k of ["sk-abc123", "AIzaSyDxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx", "gsk_abcdef123456", "pplx-abcdef", "abcd1234efgh5678ijkl9012mnop3456"]) {
    const r = validateProviders([prov({ apiKeyEnv: k })]);
    assert.equal(r.ok, false, k);
    assert.match(r.errors.join(" "), MSG, k);
  }
  for (const k of ["GEMINI_API_KEY", "GROQ_API_KEY", "mi_variable", ""]) assert.equal(validateProviders([prov({ apiKeyEnv: k })]).ok, true, k);
  const bad = validateProviders([prov({ apiKeyEnv: "con espacio" })]);
  assert.equal(bad.ok, false);
  assert.doesNotMatch(bad.errors.join(" "), MSG);
});

test("providerStatus: inactivo, sin-clave, sin-modelo, agotado y usable", () => {
  const exhaustion = createExhaustion();
  const st = (p, env = { X_KEY: "k" }) => providerStatus(p, { env, now: NOW, exhaustion });
  assert.deepEqual(st(prov()), { keyDefined: true, keySource: "env", keySaved: false, keyLast4: null, usable: true, reason: null, exhaustedUntil: null, exhaustedReason: null });
  assert.equal(st(prov({ activo: false })).reason, "inactivo");
  assert.equal(st(prov({ activo: false })).usable, false);
  assert.equal(st(prov(), {}).reason, "sin-clave");
  assert.equal(st(prov(), {}).keyDefined, false);
  assert.equal(st(prov({ model: "" })).reason, "sin-modelo");
  assert.equal(st(prov({ tipo: "gemini", capacidades: ["busqueda-web"], model: "" })).reason, "sin-modelo");
  assert.equal(st(prov({ tipo: "perplexity", capacidades: ["busqueda-web"], model: "" })).usable, true, "perplexity no necesita modelo");
  const sinClave = st(prov({ apiKeyEnv: "" }), {});
  assert.equal(sinClave.keyDefined, null);
  assert.equal(sinClave.usable, true);
  exhaustion.mark("x", NOW + H, "cuota");
  const ex = st(prov());
  assert.equal(ex.reason, "agotado");
  assert.equal(ex.usable, false);
  assert.equal(ex.exhaustedUntil, new Date(NOW + H).toISOString());
  assert.equal(ex.exhaustedReason, "cuota");
  assert.equal(providerStatus(prov(), { env: { X_KEY: "k" }, now: NOW + 2 * H, exhaustion }).usable, true, "vencido vuelve a servir");
});

test("chainFor: solo los usables con esa capacidad, en orden", () => {
  const exhaustion = createExhaustion();
  const list = [
    prov({ id: "a", apiKeyEnv: "A" }),
    prov({ id: "b", apiKeyEnv: "B" }),
    prov({ id: "c", apiKeyEnv: "C", model: "" }),
    prov({ id: "d", apiKeyEnv: "D", activo: false }),
    prov({ id: "e", apiKeyEnv: "", capacidades: ["chat"] }),
    prov({ id: "f", apiKeyEnv: "F", tipo: "gemini", capacidades: ["busqueda-web"] }),
  ];
  const env = { A: "1", B: "1", C: "1", D: "1", F: "1" };
  assert.deepEqual(ids(chainFor(list, "chat", { env, now: NOW, exhaustion })), ["a", "b", "e"]);
  assert.deepEqual(ids(chainFor(list, "busqueda-web", { env, now: NOW, exhaustion })), ["f"]);
  assert.deepEqual(chainFor(list, "imagenes", { env, now: NOW, exhaustion }), []);
  exhaustion.mark("a", NOW + H, "limite");
  assert.deepEqual(ids(chainFor(list, "chat", { env, now: NOW, exhaustion })), ["b", "e"]);
  assert.deepEqual(ids(chainFor(list, "chat", { env: { A: "1" }, now: NOW + 2 * H, exhaustion })), ["a", "e"], "vencido vuelve; sin clave se salta");
});

test("createExhaustion: mark, get (vencido es null), clear y clearAll", () => {
  const e = createExhaustion();
  e.mark("a", NOW + 1000, "limite");
  assert.deepEqual(e.get("a", NOW), { until: NOW + 1000, reason: "limite" });
  assert.equal(e.get("a", NOW + 1000), null);
  assert.equal(e.get("a", NOW + 5000), null);
  e.mark("a", NOW + 1000, "x"); e.mark("b", NOW + 1000, "y");
  e.clear("a");
  assert.equal(e.get("a", NOW), null);
  assert.ok(e.get("b", NOW));
  e.clearAll();
  assert.equal(e.get("b", NOW), null);
});

test("classifyFailure: cada caso", () => {
  const c = (err) => classifyFailure(err, NOW);
  assert.deepEqual(c({ status: 429, message: "You exceeded your current quota" }), { kind: "agotado", reason: "cuota", until: NOW + 6 * H });
  assert.deepEqual(c({ status: 429, message: "Quota exceeded: requests per day" }), { kind: "agotado", reason: "cuota", until: NOW + 6 * H });
  assert.deepEqual(c({ status: 429, message: "slow down", retryAfter: 30 }), { kind: "agotado", reason: "limite", until: NOW + 30000 });
  assert.deepEqual(c({ status: 429, message: "slow down", retryAfter: 99999 }), { kind: "agotado", reason: "limite", until: NOW + H }, "tope 1 h");
  assert.deepEqual(c({ status: 429, message: "slow down", retryAfter: null }), { kind: "agotado", reason: "limite", until: NOW + 10 * 60000 });
  assert.deepEqual(c({ status: 402, message: "x" }), { kind: "agotado", reason: "billing", until: NOW + 6 * H });
  assert.equal(c({ status: 400, message: "Billing not enabled" }).reason, "billing");
  assert.equal(c({ status: 400, message: "insufficient credits" }).reason, "billing");
  assert.equal(c({ status: 400, message: "FAILED_PRECONDITION: free tier" }).reason, "billing");
  assert.deepEqual(c({ status: 401, message: "bad key" }), { kind: "agotado", reason: "auth", until: NOW + 6 * H });
  assert.equal(c({ status: 403, message: "x" }).reason, "auth");
  for (const err of [{ message: "fetch failed" }, { message: "x", code: "ECONNREFUSED" }, { message: "x", cause: { code: "ENOTFOUND" } }, { message: "connect ETIMEDOUT" }, { message: "timeout" }]) {
    assert.deepEqual(c(err), { kind: "caido" }, JSON.stringify(err));
  }
  assert.deepEqual(c({ status: 500, message: "boom" }), { kind: "error" });
  assert.deepEqual(c({ status: 400, message: "bad request" }), { kind: "error" });
});

test("failureMessage: texto corto por motivo", () => {
  const p = prov();
  assert.equal(failureMessage({ kind: "agotado", reason: "auth" }, p), "La clave no es válida o no tiene permiso.");
  assert.equal(failureMessage({ kind: "agotado", reason: "billing" }, p), "Sin crédito o sin facturación activa.");
  assert.match(failureMessage({ kind: "agotado", reason: "billing" }, prov({ tipo: "gemini", capacidades: ["imagenes"] })), /imágenes de Gemini son pagas.*Google AI Studio/);
  assert.equal(failureMessage({ kind: "agotado", reason: "cuota" }, p), "Se agotó la cuota del día.");
  assert.equal(failureMessage({ kind: "agotado", reason: "limite" }, p), "Llegó al límite de uso, probá en un rato.");
  assert.equal(failureMessage({ kind: "caido" }, p), "No responde (¿está corriendo?).");
});

test("wantsWebSearch: pedidos de búsqueda en internet, de ambos lados", () => {
  for (const t of ["buscá en internet el dólar de hoy", "Buscame en la web qué es Tauri", "googleá el clima de mañana", "averiguá en internet cuándo sale", "/web precio del dólar", "buscá en google algo"]) assert.equal(wantsWebSearch(t), true, t);
  for (const t of ["buscá el archivo plan.json", "qué es internet", "hola", "", "la web está caída", null]) assert.equal(wantsWebSearch(t), false, String(t));
});

test("wantsImage: pedidos de imagen, de ambos lados", () => {
  for (const t of ["generame una imagen de un búho", "creá un logo para la app", "dibujame un gato", "/imagen un atardecer", "Generá una foto de una playa"]) assert.equal(wantsImage(t), true, t);
  for (const t of ["mirá esta imagen", "hacé un resumen", "qué dice la imagen adjunta", "", null]) assert.equal(wantsImage(t), false, String(t));
});

test("webSearchBlock: encabezado, texto y fuentes numeradas", () => {
  const b = webSearchBlock({ provider: { nombre: "Gemini búsqueda" }, text: "El dólar está a 1000.", sources: [{ title: "Ámbito", url: "https://a.test/x" }, { title: "BNA", url: "https://b.test" }] });
  assert.equal(b, "[Búsqueda web hecha con Gemini búsqueda. Usala para responder y poné las fuentes con su link al final.]\nEl dólar está a 1000.\nFuentes:\n1. Ámbito: https://a.test/x\n2. BNA: https://b.test");
  assert.doesNotMatch(webSearchBlock({ provider: { nombre: "P" }, text: "t", sources: [] }), /Fuentes:/);
  assert.doesNotMatch(b, /[–—]/);
});

const fakeCrypto = { protect: async (p) => "x:" + Buffer.from(p).toString("base64"), unprotect: async (b) => Buffer.from(b.slice(2), "base64").toString() };

test("almacen guardado: resolveApiKey sin userKeys usa el del singleton y gana sobre el env", async () => {
  const { mkdtempSync, rmSync } = await import("node:fs");
  const { tmpdir } = await import("node:os");
  const dir = mkdtempSync(tmpdir() + "/prov-ks-");
  const ks = createKeystore({ file: dir + "/secrets/keys.json", crypto: fakeCrypto });
  setKeystore(ks);
  try {
    await ks.load();
    const p = prov({ id: "g", apiKeyEnv: "G_KEY" });
    assert.deepEqual(resolveApiKey(p, { env: { G_KEY: "ENVK" } }), { key: "ENVK", source: "env" });
    const s0 = providerStatus(p, { env: { G_KEY: "ENVK" } });
    assert.equal(s0.keySaved, false);
    assert.equal(s0.keyLast4, null);
    await ks.set("g", "GUARDADA-1234");
    assert.deepEqual(resolveApiKey(p, { env: { G_KEY: "ENVK" } }), { key: "GUARDADA-1234", source: "guardada" });
    assert.deepEqual(resolveApiKey(p, { env: {}, userKeys: null }), { key: null, source: null }, "userKeys explícito null no mira el almacén");
    const s = providerStatus(p, { env: {} });
    assert.equal(s.keySource, "guardada");
    assert.equal(s.keySaved, true);
    assert.equal(s.keyLast4, "1234");
    assert.equal(s.usable, true);
    assert.doesNotMatch(JSON.stringify(s), /GUARDADA/);
    await ks.remove("g");
    assert.deepEqual(resolveApiKey(p, { env: { G_KEY: "ENVK" } }), { key: "ENVK", source: "env" }, "sin guardada vuelve el env");
  } finally {
    setKeystore(null);
    rmSync(dir, { recursive: true, force: true });
  }
});

const OLD3 = () => [
  { id: "gemini-texto", nombre: "Gemini texto (gratis)", tipo: "openai-compatible", baseUrl: "https://generativelanguage.googleapis.com/v1beta/openai", model: "gemini-3.5-flash-lite", apiKeyEnv: "GEMINI_API_KEY", capacidades: ["chat"], activo: true },
  { id: "groq", nombre: "Groq", tipo: "openai-compatible", baseUrl: "https://api.groq.com/openai/v1", model: "m", apiKeyEnv: "GROQ_API_KEY", capacidades: ["chat"], activo: true },
  { id: "gemini-busqueda", nombre: "Gemini busqueda", tipo: "gemini", baseUrl: "https://generativelanguage.googleapis.com/v1beta", model: "gemini-2.5-flash-lite", apiKeyEnv: "GEMINI_API_KEY", capacidades: ["busqueda-web"], activo: true },
  { id: "gemini-imagenes", nombre: "Gemini imagenes", tipo: "gemini", baseUrl: "https://generativelanguage.googleapis.com/v1beta", model: "gemini-3.1-flash-image", apiKeyEnv: "GEMINI_API_KEY", capacidades: ["imagenes"], activo: false },
];

test("migrateProviders: las tres entradas viejas de Gemini pasan a UNA 'gemini' en el lugar de la primera", () => {
  const m = migrateProviders({ providers: OLD3() });
  assert.deepEqual(ids(m), ["gemini", "groq"]);
  const g = m[0];
  assert.equal(g.nombre, "Gemini");
  assert.equal(g.tipo, "gemini");
  assert.equal(g.baseUrl, "https://generativelanguage.googleapis.com/v1beta");
  assert.equal(g.model, "gemini-3.5-flash-lite");
  assert.equal(g.apiKeyEnv, "GEMINI_API_KEY");
  assert.deepEqual(g.capacidades, ["chat", "busqueda-web"], "unión de las activas: la de imagenes estaba apagada");
  assert.equal(g.activo, true);
  assert.equal(validateProviders(m).ok, true);
});

test("migrateProviders: Gemini unificado conserva imagenes si esa entrada estaba activa, y activo si alguna lo estaba", () => {
  const l = OLD3(); l[3].activo = true;
  assert.deepEqual(migrateProviders({ providers: l })[0].capacidades, ["chat", "busqueda-web", "imagenes"]);
  const off = OLD3().map((p) => ({ ...p, activo: false }));
  const g = migrateProviders({ providers: off })[0];
  assert.equal(g.activo, false);
  assert.ok(g.capacidades.length >= 1);
  const solo = OLD3().map((p) => ({ ...p, activo: p.id === "gemini-busqueda" }));
  const g2 = migrateProviders({ providers: solo }).find((p) => p.id === "gemini");
  assert.equal(g2.activo, true);
  assert.deepEqual(g2.capacidades, ["busqueda-web"]);
});

test("migrateProviders: es idempotente y no toca una lista sin entradas viejas", () => {
  const once = migrateProviders({ providers: OLD3() });
  assert.deepEqual(migrateProviders({ providers: once }), once);
  assert.deepEqual(ids(migrateProviders({ providers: [prov({ id: "groq" })] })), ["groq"]);
});

test("chainFor: el Gemini unico entra por chat y por busqueda-web, y por imagenes solo si la tiene", () => {
  const exhaustion = createExhaustion();
  const env = { GEMINI_API_KEY: "k" };
  const m = migrateProviders({ providers: OLD3() });
  assert.deepEqual(ids(chainFor(m, "chat", { env, now: NOW, exhaustion })), ["gemini"]);
  assert.deepEqual(ids(chainFor(m, "busqueda-web", { env, now: NOW, exhaustion })), ["gemini"]);
  assert.deepEqual(chainFor(m, "imagenes", { env, now: NOW, exhaustion }), []);
  const def = migrateProviders({});
  assert.deepEqual(ids(chainFor(def, "chat", { env, now: NOW, exhaustion })), ["gemini"]);
  assert.deepEqual(ids(chainFor(def, "busqueda-web", { env, now: NOW, exhaustion })), ["gemini"]);
});

test("forCapability: Gemini usa su endpoint compatible para chat y el nativo con su modelo para el resto", () => {
  const g = DEFAULT_PROVIDERS[0];
  const chat = forCapability(g, "chat");
  assert.equal(chat.baseUrl, "https://generativelanguage.googleapis.com/v1beta/openai");
  assert.equal(chat.model, "gemini-3.5-flash-lite");
  assert.equal(forCapability(g, "busqueda-web").baseUrl, "https://generativelanguage.googleapis.com/v1beta");
  assert.equal(forCapability(g, "busqueda-web").model, "gemini-2.5-flash-lite");
  assert.equal(forCapability(g, "imagenes").model, "gemini-3.1-flash-image");
  const o = prov();
  assert.equal(forCapability(o, "chat"), o, "los demas tipos no cambian");
});
