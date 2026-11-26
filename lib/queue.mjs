// Cola "Te necesitan" (data/queue.json): lo que las sesiones le dejan al usuario para
// mirar o decidir. Un ítem nace de un agent-reply (kind, title, detail, options opcionales)
// o del server (kind "cold": respuesta que llegó con la conversación fría, con su estimado).
// Nada vuelve a la sesión por sí solo: elegir una opción devuelve un efecto (acción local
// del asistente o acción de UI para el cliente) y el server o la UI lo aplican. Lógica pura.
import { REPLY_KINDS, LOCAL_OPTION_TYPES, validateQueueFields, isDuplicateReply, replyKey } from "./agentinbox.mjs";
import { isValidIsoUtc, localDateKey } from "./time.mjs";

// planner: tarea de Planner que llegó por mail (lib/planner.mjs), con "Sumar al plan".
// github: un PR o un CI que cambió (lib/ghwatch.mjs), con "Abrir" en GitHub.
// stuck: una sesión trabada (lib/stuck.mjs); sus botones (recordatorio, terminal) los pone la UI.
export const QUEUE_KINDS = [...REPLY_KINDS, "cold", "followup", "planner", "github", "stuck"];
export const QUEUE_STATUSES = ["open", "resolved", "moved", "discarded"];
export const EMPTY_QUEUE = Object.freeze({ version: 1, items: Object.freeze([]) });
export const PLAN_TEXT_MAX = 200;

const DATE_KEY = /^\d{4}-\d{2}-\d{2}$/;
const isObj = (v) => v !== null && typeof v === "object" && !Array.isArray(v);
const str = (v) => (typeof v === "string" ? v.trim() : "");
const docOf = (doc) => (doc && Array.isArray(doc.items) ? doc : EMPTY_QUEUE);
const clip = (s, n) => (s.length > n ? s.slice(0, n - 3).trimEnd() + "..." : s);
// Texto de la clave de dedupe. El text de una fría es solo el estimado: la clave suma la
// respuesta que cubre (detail), así una respuesta nueva no choca con la fría vieja.
const keyText = (kind, text, detail) => (kind === "cold" ? `${text}\n${detail || ""}` : text);

/**
 * Ítem nuevo, abierto, a partir de una respuesta (validada o no) o de un aviso del server.
 * input: { from, text, project?, inReplyTo?, kind?, title?, detail?, options?, estimateUsd? }.
 * Tira Error con todos los motivos juntos.
 */
export function normalizeQueueItem(input, { id, now = new Date() } = {}) {
  if (!str(id)) throw new Error("El ítem de la cola necesita id.");
  if (!isObj(input)) throw new Error("El ítem de la cola tiene que ser un objeto.");
  const errors = [];
  const from = str(input.from), text = str(input.text), project = str(input.project), inReplyTo = str(input.inReplyTo);
  if (!from) errors.push("Falta from (el nombre de la sesión).");
  else if (from.length > 100) errors.push("from es demasiado largo.");
  if (!text) errors.push("Falta text.");
  else if (text.length > 20000) errors.push("text es demasiado largo (máximo 20000).");
  const q = validateQueueFields(input, QUEUE_KINDS);
  errors.push(...q.errors);
  const kind = q.fields.kind || "info";
  const est = input.estimateUsd;
  if (kind === "cold" && !(typeof est === "number" && Number.isFinite(est) && est >= 0)) errors.push("kind cold necesita estimateUsd (US$, número desde 0).");
  if (kind !== "cold" && est !== undefined && est !== null) errors.push("estimateUsd solo va en kind cold.");
  if (errors.length) throw new Error(errors.join(" "));
  const ts = now.toISOString();
  return {
    id, kind, status: "open", from, project: project || null, inReplyTo: inReplyTo || null,
    title: q.fields.title || null, detail: q.fields.detail || null, text, options: q.fields.options || [],
    estimateUsd: kind === "cold" ? est : null, key: replyKey(from, keyText(kind, text, q.fields.detail)), createdAt: ts, updatedAt: ts,
    resolvedAt: null, resolution: null, movedTo: null,
  };
}

/**
 * Suma un ítem ya normalizado. Duplicado (misma clave y ventana que isDuplicateReply, contra
 * cualquier ítem, abierto o no): devuelve la misma cola. now: cuándo llegó la respuesta.
 */
export function addQueueItem(queue, item, now = new Date()) {
  const base = docOf(queue);
  const seen = base.items.map((i) => ({ key: i.key, from: i.from, text: i.text, at: i.createdAt }));
  if (isDuplicateReply(seen, { from: item.from, text: keyText(item.kind, item.text, item.detail) }, now)) return { queue, item: null, duplicate: true };
  if (base.items.some((i) => i.id === item.id)) throw new Error(`id repetido en la cola: ${item.id}.`);
  return { queue: { ...base, items: [...base.items, item] }, item, duplicate: false };
}

/**
 * ¿El ítem está abierto el día today (AAAA-MM-DD)? Open siempre; uno que pasó a mañana
 * ("moved") reaparece desde su movedTo, salvo el de teams, que pasó al plan.
 */
export function isOpenOn(item, today = null) {
  if (!item) return false;
  if (item.status === "open") return true;
  return Boolean(today) && item.status === "moved" && item.kind !== "teams" && DATE_KEY.test(String(item.movedTo || "")) && item.movedTo <= today;
}

function findOpen(base, id, now) {
  const i = base.items.findIndex((x) => x.id === id);
  if (i < 0) throw new Error(`No existe el ítem ${id} en la cola.`);
  if (!isOpenOn(base.items[i], localDateKey(now))) throw new Error(`El ítem ${id} ya no está abierto (${base.items[i].status}).`);
  return i;
}

const replaceAt = (base, i, item) => {
  const items = base.items.slice();
  items[i] = item;
  return { ...base, items };
};

/**
 * Resuelve un ítem abierto. optionIndex: la opción elegida, o null para darlo por visto.
 * effect: { kind: "local", action } (acción del asistente, para applyAction),
 * { kind: "ui", action } (copy, open o teams-reply, para el cliente) o null.
 * La cola vuelve con el ítem resuelto: si la acción local falla, no guardarla.
 */
export function resolveQueueItem(queue, id, optionIndex, now = new Date()) {
  const base = docOf(queue);
  const i = findOpen(base, id, now);
  const it = base.items[i];
  let option = null;
  if (optionIndex !== null && optionIndex !== undefined) {
    if (!Number.isInteger(optionIndex) || optionIndex < 0 || optionIndex >= it.options.length) throw new Error(`No existe la opción ${optionIndex} en el ítem ${id}.`);
    option = it.options[optionIndex];
  }
  const ts = now.toISOString();
  const next = { ...it, status: "resolved", updatedAt: ts, resolvedAt: ts, resolution: { option: option ? optionIndex : null, label: option ? option.label : null } };
  // "Sumar al plan" de Planner va al plan del día en que la resolvés, aunque la tarjeta sea de antes.
  const action = option && it.kind === "planner" && option.action.type === "plan.add" ? { ...option.action, date: localDateKey(now) } : option && option.action;
  const effect = option ? { kind: LOCAL_OPTION_TYPES.includes(action.type) ? "local" : "ui", action } : null;
  return { queue: replaceAt(base, i, next), effect };
}

/** Descarta un ítem abierto. */
export function discardQueueItem(queue, id, now = new Date()) {
  const base = docOf(queue);
  const i = findOpen(base, id, now);
  return replaceAt(base, i, { ...base.items[i], status: "discarded", updatedAt: now.toISOString() });
}

/**
 * Vuelve a abrir un ítem resuelto (mismo id, sin resolución). Lo usa "Procesar ahora" cuando el
 * turno arrancó pero falló: la respuesta sigue pendiente y el ítem vuelve a "Te necesitan".
 */
export function reopenQueueItem(queue, id, now = new Date()) {
  const base = docOf(queue);
  const i = base.items.findIndex((x) => x.id === id);
  if (i < 0) throw new Error(`No existe el ítem ${id} en la cola.`);
  const it = base.items[i];
  if (it.status !== "resolved") throw new Error(`El ítem ${id} no está resuelto (${it.status}).`);
  return replaceAt(base, i, { ...it, status: "open", updatedAt: now.toISOString(), resolvedAt: null, resolution: null });
}

/**
 * Las respuestas pendientes de convId ({ from, content } del chat) que no tienen su propio ítem
 * abierto el día today (misma clave que el inbox). Una fría no cuenta: se arma justamente para
 * las sueltas. Si todas tienen su ítem (por ejemplo, una pregunta), no hace falta la fría.
 */
export function repliesWithoutItem(queue, convId, pending, today = null) {
  const own = new Set(openItems(queue, today).filter((i) => i.kind !== "cold" && i.convId === convId).map((i) => i.key || replyKey(i.from, i.text)));
  return (pending || []).filter((m) => !own.has(replyKey(m.from, m.content)));
}

/** Los abiertos el día today (con los movidos que reaparecen, ver isOpenOn), el más viejo primero. Sin today, solo los open. */
export function openItems(queue, today = null) {
  return docOf(queue).items.filter((i) => isOpenOn(i, today)).sort((a, b) => String(a.createdAt).localeCompare(String(b.createdAt)));
}

/**
 * Cierre del día: cada abierto pasa a mañana ("move") o se descarta ("discard"); hace falta una
 * decisión para cada uno, así la cola arranca limpia. Un kind "teams" que pasa a mañana se
 * convierte en un ítem del plan: devuelve esos plan.add en planActions, sin aplicarlos.
 * Cuentan como abiertos los movidos que reaparecieron hoy (fecha local de now).
 */
export function closeDay(queue, decisions, tomorrow, now = new Date()) {
  if (!DATE_KEY.test(String(tomorrow || ""))) throw new Error("closeDay necesita tomorrow AAAA-MM-DD.");
  const base = docOf(queue);
  const dec = isObj(decisions) ? decisions : {};
  const open = new Set(openItems(base, localDateKey(now)).map((i) => i.id));
  const errors = [];
  for (const [id, d] of Object.entries(dec)) {
    if (!open.has(id)) errors.push(`No hay un ítem abierto ${id}.`);
    else if (d !== "move" && d !== "discard") errors.push(`Decisión inválida para ${id}: ${d} (va move o discard).`);
  }
  const missing = [...open].filter((id) => !(id in dec));
  if (missing.length) errors.push(`Falta decidir qué hacer con: ${missing.join(", ")}.`);
  if (errors.length) throw new Error(errors.join(" "));
  if (!open.size) return { queue, planActions: [] };
  const ts = now.toISOString();
  const planActions = [];
  const items = base.items.map((it) => {
    if (!open.has(it.id)) return it;
    if (dec[it.id] === "discard") return { ...it, status: "discarded", updatedAt: ts };
    if (it.kind === "teams") planActions.push({ type: "plan.add", date: tomorrow, text: clip((it.title || it.text).replace(/\s+/g, " ").trim(), PLAN_TEXT_MAX) });
    return { ...it, status: "moved", movedTo: tomorrow, updatedAt: ts };
  });
  return { queue: { ...base, items }, planActions };
}

export function validateQueue(doc) {
  const errors = [];
  if (!isObj(doc)) return { ok: false, errors: ["La cola no es un objeto."] };
  if (doc.version !== 1) errors.push("version debe ser 1");
  if (!Array.isArray(doc.items)) return { ok: false, errors: [...errors, "items debe ser una lista"] };
  const ids = new Set();
  doc.items.forEach((it, i) => {
    const w = `items[${i}]`;
    if (!isObj(it)) return errors.push(`${w}: no es un objeto`);
    if (!str(it.id)) errors.push(`${w}.id vacío`);
    else if (ids.has(it.id)) errors.push(`${w}.id repetido`);
    else ids.add(it.id);
    if (!QUEUE_KINDS.includes(it.kind)) errors.push(`${w}.kind inválido`);
    if (!QUEUE_STATUSES.includes(it.status)) errors.push(`${w}.status inválido`);
    if (!str(it.from)) errors.push(`${w}.from vacío`);
    if (!str(it.text)) errors.push(`${w}.text vacío`);
    if (!Array.isArray(it.options)) errors.push(`${w}.options debe ser una lista`);
    if (!isValidIsoUtc(it.createdAt) || !isValidIsoUtc(it.updatedAt)) errors.push(`${w}: createdAt y updatedAt en ISO UTC`);
  });
  return { ok: errors.length === 0, errors };
}
