// Tareas de Planner que llegan por mail (2.5), en data/planner.json. El sync de mail las separa
// de los mails y las suma acá sin repetir; cada una nueva es una tarjeta de Te necesitan con
// "Sumar al plan". Solo lectura: no ve el tablero ni marca tareas. Lo puro arriba; los helpers de
// archivo van dentro de runSerialized (no se encolan solos).
import { readJson, writeJsonAtomic } from "./store.mjs";
import { norm } from "./importance.mjs";
import { isValidIsoUtc } from "./time.mjs";

export const PLANNER_MAX = 500; // las más nuevas; alcanza para no repetir tarjetas de meses
export const PLANNER_TITLE_MAX = 200;
const DATE_KEY = /^\d{4}-\d{2}-\d{2}$/;
const isObj = (v) => v !== null && typeof v === "object" && !Array.isArray(v);
const clean = (s) => String(s ?? "").replace(/\s+/g, " ").trim();
const clip = (s, n) => (s.length > n ? s.slice(0, n - 3).trimEnd() + "..." : s);
const docOf = (doc) => (isObj(doc) && Array.isArray(doc.items) ? doc : { version: 1, items: [] });
// El id de la tarea en los links de Planner: .../task/<id> (web nueva) o .../Task/<id> (tasks.office.com).
const TASK_RE = /\/task\/([A-Za-z0-9_-]{6,})/i;

/** Solo https; si no, null. */
export function httpsOrNull(u) {
  if (typeof u !== "string" || !u.trim() || u.length > 2000) return null;
  try { return new URL(u.trim()).protocol === "https:" ? u.trim() : null; } catch { return null; }
}

/** La clave de dedupe: el id de la tarea del link; sin link, el título y el plan normalizados. */
export function plannerKey(task) {
  const m = TASK_RE.exec(String((task && task.link) || ""));
  if (m) return `task:${m[1]}`;
  return `t:${norm(task && task.title)}|${norm(task && task.plan)}`;
}

/**
 * Suma tareas ({ title, plan, due, link, mailId, date }) sin repetir por clave. Una que ya estaba
 * conserva su tarjeta (queueId) y toma el vencimiento y el link nuevos si vinieron.
 * Devuelve { doc, added } (added: las nuevas, todavía sin tarjeta).
 */
export function mergePlanner(doc, tasks, now = new Date()) {
  const base = docOf(doc);
  const items = base.items.slice();
  const index = new Map(items.map((t, i) => [t.key, i]));
  const added = [];
  for (const raw of tasks || []) {
    const title = clip(clean(raw && raw.title), PLANNER_TITLE_MAX);
    if (!title) continue;
    const t = {
      title, plan: clean(raw.plan), due: DATE_KEY.test(String(raw.due || "")) ? raw.due : null,
      link: httpsOrNull(raw.link), mailId: clean(raw.mailId) || null, date: isValidIsoUtc(raw.date) ? raw.date : null,
    };
    const key = plannerKey(t);
    if (index.has(key)) {
      const i = index.get(key);
      items[i] = { ...items[i], due: t.due || items[i].due, link: t.link || items[i].link };
      continue;
    }
    const item = { key, ...t, seenAt: now.toISOString(), queueId: null };
    index.set(key, items.length);
    items.push(item);
    added.push(item);
  }
  const kept = items.length > PLANNER_MAX ? items.slice(items.length - PLANNER_MAX) : items;
  // added por clave: una repetida en la misma corrida reemplaza el objeto en items.
  const keptKeys = new Map(kept.map((t) => [t.key, t]));
  return { doc: { version: 1, items: kept }, added: added.filter((a) => keptKeys.has(a.key)).map((a) => keptKeys.get(a.key)) };
}

/** Las que todavía no tienen tarjeta en Te necesitan. */
export const pendingPlanner = (doc) => docOf(doc).items.filter((t) => !t.queueId);

/** Anota la tarjeta de una tarea. */
export function markQueued(doc, key, queueId) {
  const base = docOf(doc);
  return { ...base, items: base.items.map((t) => (t.key === key ? { ...t, queueId } : t)) };
}

const ddmm = (key) => `${key.slice(8, 10)}/${key.slice(5, 7)}`;

/**
 * La tarjeta de Te necesitan de una tarea (entrada para normalizeQueueItem). today: AAAA-MM-DD.
 * "Sumar al plan" es plan.add al plan de hoy (la cola lo pasa al día en que la resolvés);
 * "Abrir en Planner" solo si el mail trajo el link de la tarea.
 */
export function plannerCard(task, today) {
  const detail = [task.plan ? `Plan: ${task.plan}.` : "", task.due ? `Vence el ${ddmm(task.due)}.` : ""].filter(Boolean).join(" ");
  const options = [{ label: "Sumar al plan de hoy", action: { type: "plan.add", date: today, text: clip(task.title, PLANNER_TITLE_MAX) } }];
  if (task.link) options.push({ label: "Abrir en Planner", action: { type: "open", url: task.link } });
  return {
    kind: "planner", from: "Planner", title: clip(task.title, PLANNER_TITLE_MAX), detail: detail || null,
    text: task.plan ? `${task.title} (${task.plan})` : task.title, options,
  };
}

export function validatePlanner(doc) {
  const errors = [];
  if (!isObj(doc)) return { ok: false, errors: ["planner.json no es un objeto."] };
  if (doc.version !== 1) errors.push("version debe ser 1");
  if (!Array.isArray(doc.items)) return { ok: false, errors: [...errors, "items debe ser una lista"] };
  const keys = new Set();
  doc.items.forEach((t, i) => {
    const w = `items[${i}]`;
    if (!isObj(t)) return errors.push(`${w}: no es un objeto`);
    if (typeof t.key !== "string" || !t.key) errors.push(`${w}.key vacía`);
    else if (keys.has(t.key)) errors.push(`${w}.key repetida`);
    else keys.add(t.key);
    if (!clean(t.title)) errors.push(`${w}.title vacío`);
    if (t.due !== null && t.due !== undefined && !DATE_KEY.test(String(t.due))) errors.push(`${w}.due es AAAA-MM-DD o null`);
    if (t.link !== null && t.link !== undefined && !httpsOrNull(t.link)) errors.push(`${w}.link debe ser https o null`);
    if (t.queueId !== null && t.queueId !== undefined && (typeof t.queueId !== "string" || !t.queueId)) errors.push(`${w}.queueId inválido`);
  });
  return { ok: errors.length === 0, errors };
}

export async function readPlanner() {
  const doc = await readJson("planner.json");
  return doc && validatePlanner(doc).ok ? doc : { version: 1, items: [] };
}

export async function writePlanner(doc) {
  const v = validatePlanner(doc);
  if (!v.ok) throw new Error(v.errors.join("; "));
  await writeJsonAtomic("planner.json", doc);
}

/** Lee, suma y guarda solo si hubo nuevas o cambios. Llamar dentro de runSerialized. */
export async function savePlannerTasks(tasks, now = new Date()) {
  if (!Array.isArray(tasks) || !tasks.length) return { added: [] };
  const before = await readPlanner();
  const r = mergePlanner(before, tasks, now);
  if (JSON.stringify(r.doc) !== JSON.stringify(before)) await writePlanner(r.doc);
  return { added: r.added };
}
