// Proveedores alternativos de IA: lista ordenada con fallback en cadena, búsqueda web e imágenes.
// Lógica pura: sin I/O salvo leer el env que se le pasa. Las claves NUNCA viajan acá: cada proveedor
// guarda solo el NOMBRE de la variable de entorno (apiKeyEnv) y la clave se lee con resolveApiKey al usarla.

import { keystore } from "./keystore.mjs";

export const PROVIDER_TYPES = ["openai-compatible", "gemini", "perplexity"];
export const CAPABILITIES = ["chat", "busqueda-web", "imagenes"];

/** Capacidades que admite cada tipo. */
const TYPE_CAPS = {
  "openai-compatible": ["chat"],
  gemini: ["chat", "busqueda-web", "imagenes"],
  perplexity: ["busqueda-web"],
};

const GEMINI_NATIVE = "https://generativelanguage.googleapis.com/v1beta";
const GEMINI_MODELS = { chat: "gemini-3.5-flash-lite", "busqueda-web": "gemini-2.5-flash-lite", imagenes: "gemini-3.1-flash-image" };
const GEMINI_OLD = ["gemini-texto", "gemini-busqueda", "gemini-imagenes"];
const P = (o) => Object.freeze({ ...o, capacidades: Object.freeze([...o.capacidades]) });

export const DEFAULT_PROVIDERS = Object.freeze([
  P({ id: "gemini", nombre: "Gemini", tipo: "gemini", baseUrl: GEMINI_NATIVE, model: GEMINI_MODELS.chat, apiKeyEnv: "GEMINI_API_KEY", capacidades: ["chat", "busqueda-web"], activo: true }),
  P({ id: "groq", nombre: "Groq", tipo: "openai-compatible", baseUrl: "https://api.groq.com/openai/v1", model: "llama-3.3-70b-versatile", apiKeyEnv: "GROQ_API_KEY", capacidades: ["chat"], activo: true }),
  P({ id: "openrouter", nombre: "OpenRouter", tipo: "openai-compatible", baseUrl: "https://openrouter.ai/api/v1", model: "", apiKeyEnv: "OPENROUTER_API_KEY", capacidades: ["chat"], activo: true }),
  P({ id: "perplexity", nombre: "Perplexity", tipo: "perplexity", baseUrl: "https://api.perplexity.ai", model: "", apiKeyEnv: "PERPLEXITY_API_KEY", capacidades: ["busqueda-web"], activo: false }),
]);

/**
 * Vista del proveedor para UNA capacidad. Un solo Gemini hace chat (endpoint compatible con OpenAI), busqueda
 * e imagenes (endpoint nativo) con modelos distintos: los modelos de busqueda e imagenes salen de la tabla
 * interna. Los demas tipos vuelven sin cambios.
 */
export function forCapability(p, capability) {
  if (!p || p.tipo !== "gemini") return p;
  const base = String(p.baseUrl || GEMINI_NATIVE).replace(/\/+$/, "");
  if (capability === "chat") return { ...p, baseUrl: `${base}/openai`, model: p.model || GEMINI_MODELS.chat };
  return { ...p, baseUrl: base, model: GEMINI_MODELS[capability] || p.model };
}


const FIELDS = ["id", "nombre", "tipo", "baseUrl", "model", "apiKeyEnv", "capacidades", "activo"];
const str = (v) => (typeof v === "string" ? v.trim() : v == null ? "" : String(v).trim());

/** Copia con solo los campos conocidos (descarta apiKey y cualquier otro). No valida. */
function normalizeOne(p) {
  const o = p && typeof p === "object" ? p : {};
  return {
    id: str(o.id),
    nombre: str(o.nombre),
    tipo: str(o.tipo),
    baseUrl: str(o.baseUrl).replace(/\/+$/, ""),
    model: str(o.model),
    apiKeyEnv: str(o.apiKeyEnv),
    capacidades: Array.isArray(o.capacidades) ? [...new Set(o.capacidades.map(str))] : [],
    activo: Boolean(o.activo),
  };
}

const copyDefault = (p) => ({ ...p, capacidades: [...p.capacidades] });

const LOCAL_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]", "::1", "0.0.0.0"]);
const LOCAL_MSG = "Solo proveedores por API: no se aceptan modelos locales.";

/** ¿La base URL apunta a esta máquina (localhost, loopback, 0.0.0.0) o al puerto :11434? Todo va por API. */
function isLocalUrl(baseUrl) {
  try {
    const u = new URL(baseUrl);
    return LOCAL_HOSTS.has(u.hostname.toLowerCase()) || u.port === "11434";
  } catch {
    return /localhost|127\.0\.0\.1|::1|0\.0\.0\.0|:11434/i.test(String(baseUrl || ""));
  }
}

/**
 * Las tres entradas viejas de Gemini (texto, busqueda, imagenes) pasan a UNA "gemini", en el lugar de la
 * primera: capacidades = unión de las activas (si ninguna lo estaba, de todas), activa si alguna lo estaba,
 * modelo de chat el de gemini-texto. Sin entradas viejas la lista vuelve igual.
 */
function mergeGemini(list) {
  const old = list.filter((p) => GEMINI_OLD.includes(p.id));
  if (!old.length) return list;
  const act = old.filter((p) => p.activo);
  const caps = new Set((act.length ? act : old).flatMap((p) => p.capacidades));
  const texto = old.find((p) => p.id === "gemini-texto");
  const merged = {
    id: "gemini", nombre: "Gemini", tipo: "gemini",
    baseUrl: GEMINI_NATIVE,
    model: (texto && texto.model) || GEMINI_MODELS.chat,
    apiKeyEnv: (old.find((p) => p.apiKeyEnv) || {}).apiKeyEnv || "GEMINI_API_KEY",
    capacidades: ["chat", "busqueda-web", "imagenes"].filter((c) => caps.has(c)),
    activo: act.length > 0,
  };
  if (!merged.capacidades.length) merged.capacidades = ["chat", "busqueda-web"];
  const out = [];
  let put = false;
  for (const p of list) {
    if (GEMINI_OLD.includes(p.id)) { if (!put) { out.push(merged); put = true; } } else out.push(p);
  }
  return out;
}

/**
 * Proveedores de los ajustes crudos. Con providers guardados (array) los devuelve normalizados. Sin
 * ellos arma los de fábrica y, si settings.openai apunta a un host que no es local y tiene modelo, lo
 * agrega al final como "alternativo" (chat). Un host local no se migra. settings.openai no se toca.
 */
export function migrateProviders(rawSettings) {
  const raw = rawSettings || {};
  if (Array.isArray(raw.providers)) return mergeGemini(raw.providers.map(normalizeOne));
  const list = DEFAULT_PROVIDERS.map(copyDefault);
  const o = raw.openai && typeof raw.openai === "object" ? raw.openai : {};
  const baseUrl = str(o.baseUrl).replace(/\/+$/, ""), model = str(o.model);
  if (baseUrl && model && !isLocalUrl(baseUrl)) {
    list.push({ id: "alternativo", nombre: "Alternativo (migrado)", tipo: "openai-compatible", baseUrl, model, apiKeyEnv: str(o.apiKeyEnv), capacidades: ["chat"], activo: true });
  }
  return list;
}

const ID_RE = /^[a-z0-9-]{1,40}$/;
const MODEL_RE = /^[\w.\-:/@[\]]{1,100}$/;
const ENV_RE = /^[A-Za-z_][A-Za-z0-9_]*$/;
const KEY_PREFIX = /^(sk-|AIza|gsk_|pplx-)/;
export const MAX_PROVIDERS = 20;
const KEY_MSG = "Eso parece una clave, no el nombre de una variable de entorno.";

/** ¿Lo que se pegó como "nombre de variable" parece una clave de API? */
function looksLikeKey(v) {
  if (KEY_PREFIX.test(v)) return true;
  return v.length >= 30 && /[a-z]/.test(v) && /\d/.test(v);
}

/** Valida la lista completa. Devuelve { ok, errors, providers } (providers ya normalizados, sin campos de más). */
export function validateProviders(list) {
  if (!Array.isArray(list)) return { ok: false, errors: ["Los proveedores tienen que ser una lista."], providers: [] };
  const errors = [];
  if (list.length > MAX_PROVIDERS) errors.push(`Máximo ${MAX_PROVIDERS} proveedores.`);
  const seen = new Set();
  const providers = list.map(normalizeOne);
  list.forEach((raw, i) => {
    const p = providers[i];
    const at = `Proveedor ${i + 1}${p.id ? ` (${p.id})` : ""}`;
    const bad = (m) => errors.push(`${at}: ${m}`);
    if (!ID_RE.test(p.id)) bad("el id son 1 a 40 caracteres entre a-z, 0-9 y guion.");
    else if (seen.has(p.id)) bad("el id está repetido.");
    else seen.add(p.id);
    if (p.nombre.length < 1 || p.nombre.length > 60) bad("el nombre tiene que tener de 1 a 60 caracteres.");
    if (!PROVIDER_TYPES.includes(p.tipo)) bad("tipo desconocido.");
    if (!/^https?:\/\/\S+$/.test(p.baseUrl)) bad("la base URL tiene que empezar con http:// o https://.");
    else if (isLocalUrl(p.baseUrl)) bad(LOCAL_MSG);
    if (p.model && !MODEL_RE.test(p.model)) bad("el modelo tiene caracteres que no se aceptan.");
    if (p.apiKeyEnv) {
      if (looksLikeKey(p.apiKeyEnv)) bad(KEY_MSG);
      else if (!ENV_RE.test(p.apiKeyEnv)) bad("el nombre de la variable de entorno no es válido.");
    }
    const rawActivo = raw && typeof raw === "object" ? raw.activo : undefined;
    if (typeof rawActivo !== "boolean") bad("activo tiene que ser verdadero o falso.");
    const allowed = TYPE_CAPS[p.tipo] || [];
    if (!p.capacidades.length) bad("tiene que tener al menos una capacidad.");
    else if (p.capacidades.some((c) => !CAPABILITIES.includes(c) || !allowed.includes(c))) bad(`las capacidades no corresponden al tipo ${p.tipo || "?"}.`);
  });
  return { ok: errors.length === 0, errors, providers: errors.length ? [] : providers };
}

/** Qué proveedores necesitan modelo para usarse (el de Perplexity corre sin él). */
const NEEDS_MODEL = new Set(["openai-compatible", "gemini"]);

/**
 * Única puerta de lectura de claves. Acá se enchufa el almacén de claves por usuario: hoy hay un solo
 * usuario y un solo archivo (keystore, cifrado con DPAPI). Devuelve { key, source }: la clave guardada
 * (userKeys[id]) gana sobre la variable de entorno. Sin userKeys usa la del almacén cargado; un null
 * explícito no mira el almacén. La clave no se guarda, no se loguea y no sale de quien la usa.
 */
export function resolveApiKey(provider, { env = process.env, userKeys } = {}) {
  const keys = userKeys === undefined ? keystore.keys() : userKeys;
  const u = keys && provider ? String(keys[provider.id] || "").trim() : "";
  if (u) return { key: u, source: "guardada" };
  const e = provider && provider.apiKeyEnv ? String((env || {})[provider.apiKeyEnv] || "").trim() : "";
  return e ? { key: e, source: "env" } : { key: null, source: null };
}

/**
 * Estado de un proveedor. usable: activo, con clave resuelta (si usa clave), con modelo (si hace falta) y
 * sin estar agotado. reason dice por qué no. La clave nunca se devuelve: solo si existe y de dónde sale.
 */
export function providerStatus(p, { env = process.env, now = Date.now(), exhaustion: ex = exhaustion, userKeys } = {}) {
  const { source: keySource } = resolveApiKey(p, { env, userKeys });
  const keyDefined = p.apiKeyEnv || keySource ? keySource !== null : null;
  const saved = keystore.info(p.id);
  const ex1 = ex && ex.get ? ex.get(p.id, now) : null;
  let reason = null;
  if (!p.activo) reason = "inactivo";
  else if (keyDefined === false) reason = "sin-clave";
  else if (NEEDS_MODEL.has(p.tipo) && !p.model) reason = "sin-modelo";
  else if (ex1) reason = "agotado";
  return {
    keyDefined,
    keySource,
    keySaved: saved.hasKey === true,
    keyLast4: saved.hasKey ? saved.last4 || null : null,
    usable: reason === null,
    reason,
    exhaustedUntil: reason === "agotado" ? new Date(ex1.until).toISOString() : null,
    exhaustedReason: reason === "agotado" ? ex1.reason : null,
  };
}

/** Los proveedores usables con esa capacidad, en el orden de la lista. */
export function chainFor(providers, capability, opts = {}) {
  return (providers || []).filter((p) => (p.capacidades || []).includes(capability) && providerStatus(p, opts).usable);
}

/** Proveedores agotados, en MEMORIA (nunca en disco: al reiniciar el server vuelven a probarse). */
export function createExhaustion() {
  const m = new Map();
  return {
    mark(id, untilMs, reason) { m.set(id, { until: untilMs, reason }); },
    get(id, nowMs = Date.now()) {
      const e = m.get(id);
      if (!e) return null;
      if (e.until <= nowMs) { m.delete(id); return null; }
      return { until: e.until, reason: e.reason };
    },
    clear(id) { m.delete(id); },
    clearAll() { m.clear(); },
  };
}
export const exhaustion = createExhaustion();

const MIN = 60000;
const HOUR = 3600000;
const QUOTA_RE = /quota|per day|daily|exceeded your current quota/i;
const BILLING_RE = /billing|insufficient (credits|funds|balance)|payment required|FAILED_PRECONDITION/i;
const NET_RE = /fetch failed|ECONNREFUSED|ENOTFOUND|ETIMEDOUT|timeout/i;

/**
 * Qué hacer con un error de un proveedor. err: { status?, retryAfter? (segundos), message, code?, cause? }.
 * agotado: se marca hasta until y se sigue con el próximo. caido: se salta sin marcar. error: corta la cadena.
 */
export function classifyFailure(err, nowMs = Date.now()) {
  const e = err || {};
  const msg = String(e.message || "");
  const status = Number(e.status) || 0;
  if (status === 429) {
    if (QUOTA_RE.test(msg)) return { kind: "agotado", reason: "cuota", until: nowMs + 6 * HOUR };
    const ra = Number(e.retryAfter);
    const wait = Number.isFinite(ra) && ra > 0 ? Math.min(ra * 1000, HOUR) : 10 * MIN;
    return { kind: "agotado", reason: "limite", until: nowMs + wait };
  }
  if (status === 402 || BILLING_RE.test(msg)) return { kind: "agotado", reason: "billing", until: nowMs + 6 * HOUR };
  if (status === 401 || status === 403) return { kind: "agotado", reason: "auth", until: nowMs + 6 * HOUR };
  const codes = [e.code, e.cause && e.cause.code].filter(Boolean).join(" ");
  if (NET_RE.test(`${msg} ${codes}`)) return { kind: "caido" };
  return { kind: "error" };
}

const NOT_CHAT_RE = /whisper|tts|guard|embed|orpheus/i;

/**
 * Elige un modelo de chat de la lista de ids que devuelve GET /models. Función pura.
 * openrouter: solo los ":free" (nunca uno pago), prefiere llama, gemma, mistral, qwen, deepseek. Sin gratis: "".
 * groq: llama versatile, llama instant, cualquier llama, y si no el primero de chat. Otros: el primero de chat.
 */
export function pickModel(providerId, ids) {
  const list = (Array.isArray(ids) ? ids : []).map((x) => String(x || "")).filter(Boolean);
  const chat = list.filter((id) => !NOT_CHAT_RE.test(id));
  const has = (id, ...words) => words.every((w) => id.toLowerCase().includes(w));
  if (providerId === "openrouter") {
    const free = list.filter((id) => id.endsWith(":free"));
    for (const w of ["llama", "gemma", "mistral", "qwen", "deepseek"]) {
      const hit = free.find((id) => has(id, w));
      if (hit) return hit;
    }
    return free[0] || "";
  }
  if (providerId === "groq") {
    return chat.find((id) => has(id, "llama", "versatile")) || chat.find((id) => has(id, "llama", "instant")) || chat.find((id) => has(id, "gpt-oss-120b")) || chat.find((id) => has(id, "qwen")) || chat.find((id) => has(id, "gpt-oss")) || chat.find((id) => has(id, "llama")) || chat[0] || "";
  }
  return chat[0] || "";
}

/** ¿El error dice que el modelo no existe o no hay acceso? (model_not_found, o un 404 que habla del modelo). */
export function isModelMissing(err) {
  const e = err || {};
  const msg = String(e.message || "");
  return /model_not_found/i.test(msg) || (Number(e.status) === 404 && /model/i.test(msg));
}

/** Texto corto en español para mostrar por qué falló un proveedor. */
export function failureMessage(classified, provider) {
  const c = classified || {};
  if (c.kind === "caido") return "No responde (¿está corriendo?).";
  if (c.kind === "agotado") {
    if (c.reason === "auth") return "La clave no es válida o no tiene permiso.";
    if (c.reason === "billing") {
      const img = provider && provider.tipo === "gemini" && (provider.capacidades || []).includes("imagenes");
      return img ? "Las imágenes de Gemini son pagas: activá la facturación de tu proyecto en Google AI Studio." : "Sin crédito o sin facturación activa.";
    }
    if (c.reason === "cuota") return "Se agotó la cuota del día.";
    if (c.reason === "limite") return "Llegó al límite de uso, probá en un rato.";
  }
  return "El proveedor respondió con un error.";
}

/** Minúsculas y sin tildes, para comparar pedidos escritos de cualquier forma. */
const plain = (s) => String(s || "").normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase();

const WEB_CMD = /^\s*\/web\b/;
const WEB_PHRASE = /\b(busca|buscame|buscalo|busque|averigua|averiguame|investiga|investigame)\b[^.\n]{0,30}\b(en|por)\s+(internet|la web|google|la red)\b/;
const GOOGLE = /\bgooglea(me|lo)?\b/;

/** ¿Pide buscar en internet? "buscá en internet ...", "googleá ...", o empieza con /web. */
export function wantsWebSearch(text) {
  const t = plain(text);
  return WEB_CMD.test(t) || WEB_PHRASE.test(t) || GOOGLE.test(t);
}

const IMG_CMD = /^\s*\/imagen\b/;
const IMG_NOUN = "imagen|foto|ilustracion|logo|logotipo|icono|dibujo|banner|poster|afiche";
const IMG_PHRASE = new RegExp(`\\b(genera|generame|generar|crea|creame|crear|hace|haceme|disena|disename|arma|armame)\\s+(?:me\\s+)?(?:(?:una?|el|la)\\s+)?(?:nueva\\s+)?(${IMG_NOUN})\\b`);
const DRAW = /\b(dibuja|dibujame)\b/;

/** ¿Pide generar una imagen? "generame una imagen de ...", "creá un logo ...", "dibujame ...", o /imagen. */
export function wantsImage(text) {
  const t = plain(text);
  return IMG_CMD.test(t) || IMG_PHRASE.test(t) || DRAW.test(t);
}

/** Bloque que va en el turno con lo que encontró la búsqueda, para que el modelo lo use y cite. */
export function webSearchBlock({ provider, text, sources }) {
  const name = provider && typeof provider === "object" ? provider.nombre : String(provider || "");
  const lines = [`[Búsqueda web hecha con ${name}. Usala para responder y poné las fuentes con su link al final.]`, String(text || "")];
  const list = (sources || []).filter((s) => s && s.url);
  if (list.length) {
    lines.push("Fuentes:");
    list.forEach((s, i) => lines.push(`${i + 1}. ${s.title || s.url}: ${s.url}`));
  }
  return lines.join("\n");
}
