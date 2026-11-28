// Proveedores alternativos: cualquier API compatible con OpenAI (Groq, OpenRouter, Gemini).
// Sin herramientas: el contexto del día va en el system prompt.
import { localDateKey, localTime, groupEventsByDay, longDate } from "./time.mjs";
import { getProfile } from "./profile.mjs";

const TZ_LABEL = getProfile().locale.tzLabel;

/** Parsea líneas SSE "data: {...}". Devuelve los deltas, si terminó y el resto sin procesar. */
export function parseSseLines(text) {
  const deltas = [];
  let done = false;
  const parts = text.split("\n");
  const rest = parts.pop();
  for (const raw of parts) {
    const line = raw.trim();
    if (!line.startsWith("data:")) continue;
    const payload = line.slice(5).trim();
    if (payload === "[DONE]") { done = true; continue; }
    try {
      const j = JSON.parse(payload);
      const d = j.choices && j.choices[0] && (j.choices[0].delta || j.choices[0].message);
      if (d && typeof d.content === "string" && d.content) deltas.push(d.content);
      if (j.error) throw new Error(j.error.message || String(j.error));
    } catch (e) {
      if (e instanceof SyntaxError) continue;
      throw e;
    }
  }
  return { deltas, done, rest };
}

/** Texto con el plan, las reuniones de hoy y lo que hay para responder. */
export function buildContextPrompt({ now = new Date(), plan, calendar, inbox, personal }) {
  const today = localDateKey(now);
  const lines = [`Hoy es ${longDate(today)}, ${localTime(now)} (${TZ_LABEL}).`, ""];
  const items = (plan && plan.days && plan.days[today]) || [];
  lines.push("Plan del día:");
  if (!items.length) lines.push("- (sin plan cargado)");
  for (const it of items) lines.push(`- [${it.done ? "hecho" : "pendiente"}] ${it.time ? it.time + " " : ""}${it.text}`);
  lines.push("", "Reuniones de hoy:");
  const own = ((personal && personal.events) || []).map((e) => ({ id: e.id, subject: `${e.title} (personal, id ${e.id})`, start: e.start, end: e.end }));
  const evs = groupEventsByDay([...((calendar && calendar.events) || []), ...own]).get(today) || [];
  if (!evs.length) lines.push("- (ninguna)");
  for (const e of evs) {
    lines.push(e.isAllDay ? `- Todo el día: ${e.subject}` : `- ${localTime(new Date(e.start))} a ${localTime(new Date(e.end))} ${e.subject}${e.organizer && e.organizer.name ? ` (${e.organizer.name})` : ""}`);
  }
  lines.push("", "Para responder:");
  const open = ((inbox && inbox.items) || []).filter((i) => i.status === "pendiente");
  if (!open.length) lines.push("- (nada pendiente)");
  for (const i of open) lines.push(`- ${i.from}${i.where ? " (" + i.where + ")" : ""}: ${i.text}`);
  return lines.join("\n");
}

/**
 * Error de una respuesta HTTP que no es ok: trae status y retryAfter (segundos, o null) además del
 * mensaje con el cuerpo recortado a 300. Lo usan el chat y los proveedores de búsqueda e imágenes.
 */
export async function httpError(res) {
  const t = await res.text().catch(() => "");
  const err = new Error(`El proveedor respondió ${res.status}: ${t.slice(0, 300)}`);
  err.status = res.status;
  const raw = res.headers && res.headers.get ? res.headers.get("retry-after") : null;
  const ra = raw === null || raw === "" ? NaN : Number(raw);
  err.retryAfter = Number.isFinite(ra) && ra >= 0 ? ra : null;
  return err;
}

/**
 * Chat con streaming. onDelta(text) por cada pedazo. Devuelve el texto completo.
 * signal: AbortSignal para Detener.
 */
export async function streamOpenAI({ baseUrl, model, apiKey, messages, onDelta, signal, timeoutMs = 120000, fetchImpl }) {
  const url = String(baseUrl || "").replace(/\/+$/, "") + "/chat/completions";
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(new Error("timeout")), timeoutMs);
  if (signal) signal.addEventListener("abort", () => ctrl.abort(signal.reason), { once: true });
  try {
    const res = await (fetchImpl || globalThis.fetch)(url, {
      method: "POST",
      headers: { "Content-Type": "application/json", ...(apiKey ? { Authorization: `Bearer ${apiKey}` } : {}) },
      body: JSON.stringify({ model, messages, stream: true }),
      signal: ctrl.signal,
    });
    if (!res.ok) throw await httpError(res);
    const dec = new TextDecoder();
    let rest = "", full = "";
    for await (const chunk of res.body) {
      const r = parseSseLines(rest + dec.decode(chunk, { stream: true }));
      rest = r.rest;
      for (const d of r.deltas) { full += d; onDelta(d); }
      if (r.done) break;
    }
    return full;
  } finally {
    clearTimeout(timer);
  }
}
