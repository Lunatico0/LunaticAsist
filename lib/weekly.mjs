// Repaso del viernes (5.4): a la hora del cierre del viernes (lib/schedule.mjs weeklyDue) un repaso
// como el del cierre diario pero de la semana. Todo local, cero tokens: qué hizo cada sesión
// (transcripts), los PRs tuyos mergeados (gh local), las horas en reuniones (calendario), el plan
// hecho y pendiente y el uso semanal (total de la cuenta; por día y gasto aproximado por conversación). UNA llamada barata (el
// modelo de weekly, lib/models.mjs effectiveModel, opus baja a sonnet en modo ahorro; ninguna con el corte del 95 %) propone el plan del lunes
// como plan.add, que aceptás (con lo que hayas editado, y Deshacer), o descartás. Queda en
// data/weekly/<fecha>.json (lo que lee la UI) y data/weekly/<fecha>.md (para leer).
import { readdir, writeFile, rename, mkdir } from "node:fs/promises";
import path from "node:path";
import { buildSyncArgs, runClaude } from "./claude.mjs";
import { readJson, writeJsonAtomic, dataPath } from "./store.mjs";
import { runSerialized } from "./actions-io.mjs";
import { validateAction } from "./actions.mjs";
import { effectiveModel } from "./models.mjs";
import { ghStatusOf } from "./ghwatch.mjs";
import { localDateKey, localTime, addDays, weekStart, dayShort, shortDate, longDate } from "./time.mjs";
import { getProfile } from "./profile.mjs";
import { withoutDashes } from "./sync.mjs";
import { structuredOf } from "./brief.mjs";
import { conversationCost } from "./quick.mjs";
import { isFocusEvent, hoursText, weeklyLines as hoyWeeklyLines, proposalLine as hoyProposalLine } from "../public/hoy.js";

const P = getProfile();
const USER = P.user.displayName;
export const WEEKLY_DIR = "weekly";
/** Tope de tareas que propone la llamada para el lunes. */
export const WEEKLY_MAX_ITEMS = 8;
const MAX_SESSIONS = 8, LAST_PER_SESSION = 3, MAX_PRS = 30, TEXT_MAX = 200;
const CALL_TIMEOUT_MS = 90 * 1000;
const GH_TIMEOUT_MS = 20000;
const DATE_KEY = /^\d{4}-\d{2}-\d{2}$/;

const isObj = (v) => v !== null && typeof v === "object" && !Array.isArray(v);
const str = (v) => typeof v === "string" && v.trim().length > 0;
const clip = (s, n) => {
  const t = String(s ?? "").replace(/\s+/g, " ").trim();
  return t.length > n ? t.slice(0, n - 3).trimEnd() + "..." : t;
};
const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;

/** La semana de esa fecha: de su lunes hasta ella (days), y el lunes siguiente. */
export function weekRange(dateKey) {
  const start = weekStart(dateKey);
  const days = [];
  for (let k = start; k <= dateKey; k = addDays(k, 1)) days.push(k);
  return { start, end: dateKey, monday: addDays(start, 7), days };
}

const inRange = (key, r) => key >= r.start && key <= r.end;
const realMeeting = (e) => e && !e.isCancelled && !e.isAllDay && !isFocusEvent(e) && Number.isFinite(Date.parse(e.start)) && Number.isFinite(Date.parse(e.end));

/** Reuniones de la semana (sin canceladas, de día completo ni foco). minutes: sin contar dos veces lo que se pisa. */
export function meetingTime(events, range) {
  const list = (Array.isArray(events) ? events : []).filter((e) => realMeeting(e) && inRange(localDateKey(new Date(e.start)), range));
  const spans = list.map((e) => [Date.parse(e.start), Date.parse(e.end)]).filter(([s, f]) => f > s).sort((a, b) => a[0] - b[0]);
  let ms = 0, cur = null;
  for (const [s, f] of spans) {
    if (!cur || s > cur[1]) { if (cur) ms += cur[1] - cur[0]; cur = [s, f]; } else cur[1] = Math.max(cur[1], f);
  }
  if (cur) ms += cur[1] - cur[0];
  return { count: list.length, minutes: Math.round(ms / 60000) };
}

export { hoursText };

/** Plan de la semana: lo hecho y lo pendiente, día por día. */
export function planWeek(plan, range) {
  const days = (plan && isObj(plan.days)) ? plan.days : {};
  const done = [], pending = [];
  for (const d of range.days) {
    for (const i of Array.isArray(days[d]) ? days[d] : []) {
      if (!i || !str(i.text)) continue;
      if (i.done) done.push({ date: d, text: i.text });
      else pending.push({ date: d, time: i.time || null, text: i.text });
    }
  }
  return { done, pending };
}

/**
 * Qué hizo cada sesión: los mensajes que te mandaron en la semana ({ from, project, at, summary, text }),
 * por sesión, con los últimos resúmenes (el más nuevo primero). De la que más trabajó a la que menos.
 */
export function sessionsWeek(messages, range) {
  const groups = new Map();
  for (const m of Array.isArray(messages) ? messages : []) {
    if (!m || !str(m.from) || !Number.isFinite(Date.parse(m.at)) || !inRange(localDateKey(new Date(m.at)), range)) continue;
    const k = m.from.trim().toLowerCase();
    if (!groups.has(k)) groups.set(k, { name: m.from.trim(), project: null, msgs: [] });
    const g = groups.get(k);
    if (!g.project && str(m.project)) g.project = m.project;
    g.msgs.push(m);
  }
  return [...groups.values()].map((g) => {
    g.msgs.sort((a, b) => Date.parse(b.at) - Date.parse(a.at));
    const last = g.msgs.map((m) => clip(m.summary || m.text, TEXT_MAX)).filter(Boolean).slice(0, LAST_PER_SESSION);
    return { name: g.name, project: g.project, count: g.msgs.length, last, _t: Date.parse(g.msgs[0].at) };
  }).sort((a, b) => b.count - a.count || b._t - a._t).slice(0, MAX_SESSIONS).map(({ _t, ...s }) => s);
}

/** `gh search prs --merged`: [{ repo, number, title, url, mergedAt }]. */
export function parseMergedPrs(out) {
  let list;
  try { list = JSON.parse(String(out || "")); } catch { return []; }
  if (!Array.isArray(list)) return [];
  return list.filter((p) => isObj(p) && Number.isInteger(p.number) && str(p.url)).slice(0, MAX_PRS).map((p) => ({
    repo: str(p.repository && p.repository.nameWithOwner) ? p.repository.nameWithOwner : "",
    number: p.number, title: str(p.title) ? p.title.trim() : "", url: p.url.trim(), mergedAt: str(p.closedAt) ? p.closedAt : null,
  }));
}

/**
 * Tus PRs mergeados desde esa fecha, con gh local (cero tokens). ghwatch solo mira los abiertos, así
 * que es una consulta aparte, una vez por semana. Sin gh, sin sesión o con error no rompe: { status, prs: [] }.
 */
export async function fetchMergedPrs({ run, since, timeout = GH_TIMEOUT_MS }) {
  let res;
  try {
    res = await run("gh", ["search", "prs", "--author=@me", "--merged", `--merged-at=>=${since}`, "--json", "number,title,url,repository,closedAt", "--limit", String(MAX_PRS)], { timeout });
  } catch (e) {
    return { status: "error", prs: [], error: clip(e && e.message, 200) };
  }
  const status = ghStatusOf(res);
  if (status === "ok") return { status, prs: parseMergedPrs(res.stdout) };
  return status === "error" ? { status, prs: [], error: clip(res && res.stderr, 200) } : { status, prs: [] };
}

/** Uso por día de la semana desde el registro: [{ date, usedPct }] en orden, solo las fechas con dato. */
function byDay(dayLog, range) {
  const log = isObj(dayLog) ? dayLog : {};
  const out = [];
  for (const d of range.days) {
    const e = log[d];
    if (isObj(e) && Number.isFinite(e.pct) && Number.isFinite(e.startPct)) out.push({ date: d, usedPct: Math.max(0, e.pct - e.startPct) });
  }
  return out;
}

/** Gasto aproximado en US$ por conversación (mensajes de la semana), de mayor a menor, hasta 5. */
function byConversation(conversations, range) {
  const out = [];
  for (const c of Array.isArray(conversations) ? conversations : []) {
    const messages = ((c && c.messages) || []).filter((m) => m && m.ts && Number.isFinite(Date.parse(m.ts)) && inRange(localDateKey(new Date(m.ts)), range));
    const { usd } = conversationCost({ messages });
    const rounded = usd === null ? 0 : Math.round(usd * 100) / 100;
    if (rounded > 0) out.push({ title: str(c.title) ? c.title : "Sin título", usd: rounded });
  }
  return out.sort((a, b) => b.usd - a.usd).slice(0, 5);
}

/** Todo lo local del repaso. Puro. usage: state.usage (la ventana de 7 días es el total de la cuenta). */
export function buildWeeklyReview({ date, events, plan, messages, gh, usage, dayLog, conversations, now = new Date() }) {
  const range = weekRange(date);
  const w = usage && usage.windows && usage.windows.seven_day;
  const mondayPlan = ((plan && isObj(plan.days) && plan.days[range.monday]) || []).filter((i) => i && str(i.text)).map((i) => ({ time: i.time || null, text: i.text }));
  const mondayMeetings = (Array.isArray(events) ? events : [])
    .filter((e) => realMeeting(e) && localDateKey(new Date(e.start)) === range.monday)
    .sort((a, b) => Date.parse(a.start) - Date.parse(b.start))
    .map((e) => ({ time: localTime(new Date(e.start)), subject: clip(e.subject, 120) }));
  return {
    date, start: range.start, end: range.end, monday: range.monday, builtAt: now.toISOString(),
    meetings: meetingTime(events, range),
    prs: gh && gh.status ? { ...gh, prs: gh.prs || [] } : { status: "error", prs: [], error: "Sin dato de gh." },
    plan: planWeek(plan, range),
    sessions: sessionsWeek(messages, range),
    usage: { weeklyPct: w && Number.isFinite(w.pct) ? w.pct : null, resetsAt: (w && w.resetsAt) || null, byDay: byDay(dayLog, range), byConversation: byConversation(conversations, range), approx: true },
    mondayPlan, mondayMeetings,
  };
}

/** Las líneas del resumen (public/hoy.js, las mismas que ve la tarjeta), sin guiones largos. */
export const weeklyLines = (review) => hoyWeeklyLines(review).map((l) => withoutDashes(l));

/** Una línea con el estado de la propuesta del lunes (public/hoy.js), sin guiones largos. */
export const proposalLine = (proposal) => withoutDashes(hoyProposalLine(proposal));

/** ¿Se llama? Con el corte del 95 % nunca. El modelo es el de weekly (lib/models.mjs effectiveModel: en modo ahorro opus baja a sonnet). */
export function weeklyCallPlan({ settings, sv }) {
  if (sv && sv.backgroundAllowed === false) return { call: false, model: null, reason: "corte" };
  return { call: true, model: effectiveModel(settings, "weekly", { saving: Boolean(sv && sv.on) }), reason: null };
}

export const WEEKLY_SCHEMA = {
  type: "object",
  required: ["summary", "items"],
  properties: {
    summary: { type: "string" },
    items: { type: "array", items: { type: "object", required: ["text"], properties: { time: { type: ["string", "null"] }, text: { type: "string" } } } },
  },
};

const day = (k) => `${dayShort(k)} ${shortDate(k)}`;

/** El pedido de la llamada: el repaso y qué proponer. Sin herramientas. */
export function weeklyPrompt(review) {
  const r = review;
  const list = (items, fmt, empty) => (items.length ? items.map((i) => `- ${fmt(i)}`) : [empty]);
  return withoutDashes([
    `Sos el asistente de ${P.user.name}. Hoy es ${longDate(r.date)} y cierra la semana (${P.locale.tzLabel}).`,
    "Repaso de la semana:",
    ...weeklyLines(r).map((l) => `- ${l}`),
    "Pendiente del plan de la semana:",
    ...list(r.plan.pending, (i) => `${day(i.date)}${i.time ? ` ${i.time}` : ""}: ${clip(i.text, TEXT_MAX)}`, "- nada"),
    "Hecho:",
    ...list(r.plan.done.slice(0, 20), (i) => clip(i.text, TEXT_MAX), "- nada"),
    "Lo que contaron las sesiones:",
    ...list(r.sessions, (s) => `${s.name}${s.project ? ` (${s.project})` : ""}: ${s.last.join(" / ")}`, "- nada"),
    ...(r.prs.prs.length ? ["PRs mergeados:", ...r.prs.prs.slice(0, 10).map((p) => `- ${clip(p.title, 120)} (${p.repo})`)] : []),
    `Reuniones del lunes ${r.monday}:`,
    ...list(r.mondayMeetings || [], (e) => `${e.time} ${e.subject}`, "- ninguna"),
    `Ya está en el plan del lunes:`,
    ...list(r.mondayPlan || [], (i) => `${i.time ? `${i.time} ` : ""}${clip(i.text, TEXT_MAX)}`, "- nada"),
    `Proponé el plan del lunes ${r.monday}: hasta ${WEEKLY_MAX_ITEMS} tareas concretas para ${USER}, primero lo pendiente que sigue vigente. No repitas lo que ya está en el plan del lunes y no inventes nada que no salga de este repaso.`,
    `Por tarea: time (HH:MM si tiene hora, si no null) y text (una oración corta en ${P.locale.language}). summary: una línea con el criterio. Sin guiones largos en ningún texto.`,
    "Devolvé con StructuredOutput { summary, items }. Si no hay nada para proponer, items vacía.",
  ].join("\n"));
}

const HHMM = /^([01]\d|2[0-3]):[0-5]\d$/;

/** Valida la propuesta: cada ítem como un plan.add en el lunes (validateAction), sin guiones largos, hasta WEEKLY_MAX_ITEMS. */
export function parseWeeklyProposal(structured, monday) {
  if (!isObj(structured) || !Array.isArray(structured.items)) return { ok: false, error: "La respuesta no trae items." };
  const items = [];
  let rejected = 0;
  for (const raw of structured.items) {
    if (items.length >= WEEKLY_MAX_ITEMS) break;
    const text = raw && typeof raw.text === "string" ? clip(withoutDashes(raw.text), TEXT_MAX) : "";
    const time = raw && str(raw.time) ? raw.time.trim() : null;
    const v = validateAction({ type: "plan.add", date: monday, time, text });
    if (!v.ok) { rejected++; continue; }
    items.push({ id: `w${items.length}`, time, text });
  }
  return { ok: true, summary: clip(withoutDashes(String(structured.summary ?? "")), 300), items, rejected };
}

/** Lo que aceptás (lo propuesto, editado): [{ time, text }] -> plan.add en el lunes. { ok, actions } o { ok: false, error }. */
export function weeklyActions(items, monday) {
  if (!Array.isArray(items) || !items.length) return { ok: false, error: "No quedó nada para aceptar." };
  if (items.length > WEEKLY_MAX_ITEMS * 2) return { ok: false, error: "Demasiados ítems." };
  const actions = [];
  for (const [i, raw] of items.entries()) {
    const time = raw && str(raw.time) ? raw.time.trim() : null;
    const text = raw && typeof raw.text === "string" ? clip(withoutDashes(raw.text), TEXT_MAX) : "";
    if (time !== null && !HHMM.test(time)) return { ok: false, error: `Ítem ${i + 1}: la hora es HH:MM.` };
    const v = validateAction({ type: "plan.add", date: monday, time, text });
    if (!v.ok) return { ok: false, error: `Ítem ${i + 1}: ${v.errors.join(" ")}` };
    actions.push(v.action);
  }
  return { ok: true, actions };
}

// ----- data/weekly/<fecha>.json y .md -----

const jsonName = (date) => path.join(WEEKLY_DIR, `${date}.json`);

/** El .md del repaso. Puro. */
export function weeklyMarkdown(rec) {
  const r = rec.review;
  const out = [`# Repaso de la semana: ${shortDate(r.start)} al ${shortDate(r.end)}`, "", `Armado el ${longDate(r.date)} a las ${localTime(new Date(r.builtAt))}.`, "", "## Resumen", ...weeklyLines(r).map((l) => `- ${l}`), ""];
  if (r.sessions.length) {
    out.push("## Sesiones");
    for (const s of r.sessions) out.push(`- ${s.name}${s.project ? ` (${s.project})` : ""}: ${plural(s.count, "mensaje", "mensajes")}.${s.last.length ? ` ${s.last.join(" / ")}` : ""}`);
    out.push("");
  }
  if (r.prs.prs.length) {
    out.push("## PRs mergeados", ...r.prs.prs.map((p) => `- PR ${p.number}: ${p.title}${p.repo ? ` (${p.repo})` : ""}`), "");
  }
  out.push("## Plan hecho", ...(r.plan.done.length ? r.plan.done.map((i) => `- ${day(i.date)}: ${i.text}`) : ["- Nada marcado como hecho."]), "");
  out.push("## Plan pendiente", ...(r.plan.pending.length ? r.plan.pending.map((i) => `- ${day(i.date)}${i.time ? ` ${i.time}` : ""}: ${i.text}`) : ["- Nada pendiente."]), "");
  const pr = rec.proposal || {};
  out.push(`## Plan del lunes ${shortDate(rec.monday)}`);
  if (pr.status === "ok" && pr.items.length) {
    if (pr.summary) out.push(pr.summary, "");
    out.push(...pr.items.map((i) => `- ${i.time ? `${i.time} ` : ""}${i.text}`));
  } else out.push(proposalLine(pr));
  out.push("", "## Decisión");
  const d = rec.decision;
  if (!d) out.push("Sin decidir todavía.");
  else if (d.status === "discarded") out.push(`Descartado el ${longDate(localDateKey(new Date(d.at)))}.`);
  else {
    const okActs = (d.actions || []).filter((a) => a.ok);
    out.push(`Aceptado: ${okActs.length} en el plan del lunes.`, ...(d.actions || []).map((a) => `- ${a.time ? `${a.time} ` : ""}${a.text}${a.ok ? "" : ` (no pude: ${a.error || "error"})`}`));
    if (d.undoneAt) out.push("", `Deshecho el ${longDate(localDateKey(new Date(d.undoneAt)))}.`);
  }
  return withoutDashes(out.join("\n")) + "\n";
}

async function writeText(name, text) {
  const p = dataPath(name);
  await mkdir(path.dirname(p), { recursive: true });
  const tmp = `${p}.${process.pid}.tmp`;
  await writeFile(tmp, text, "utf8");
  for (let i = 0; ; i++) {
    try { await rename(tmp, p); return; } catch (err) {
      if (i >= 20 || !["EPERM", "EBUSY", "EACCES"].includes(err.code)) throw err;
      await new Promise((r) => setTimeout(r, 25));
    }
  }
}

async function saveWeekly(rec) {
  await writeJsonAtomic(jsonName(rec.date), rec);
  await writeText(path.join(WEEKLY_DIR, `${rec.date}.md`), weeklyMarkdown(rec));
  return rec;
}

/** El repaso de esa fecha, o null. La fecha se valida (viene de la ruta). */
export async function readWeekly(date) {
  if (!DATE_KEY.test(String(date || ""))) return null;
  const rec = await readJson(jsonName(date));
  return isObj(rec) && rec.date === date && isObj(rec.review) ? rec : null;
}

/** El repaso más reciente, o null. */
export async function latestWeekly() {
  let names;
  try { names = await readdir(dataPath(WEEKLY_DIR)); } catch { return null; }
  const dates = names.map((n) => /^(\d{4}-\d{2}-\d{2})\.json$/.exec(n)).filter(Boolean).map((m) => m[1]).sort();
  for (let i = dates.length - 1; i >= 0; i--) {
    const rec = await readWeekly(dates[i]);
    if (rec) return rec;
  }
  return null;
}

const defaultRun = ({ prompt, model }) => runClaude({
  args: buildSyncArgs({ schema: WEEKLY_SCHEMA, tools: [], model, systemPrompt: `Sos el asistente del ${P.app.name}. Solo proponés tareas para el plan a partir del repaso; no mandás nada a nadie. Sin guiones largos.` }),
  prompt, cwd: P.workspace.cwd, timeoutMs: CALL_TIMEOUT_MS,
}).promise;

/**
 * Guarda el repaso local y, si el modo ahorro lo deja, hace la llamada del lunes. Devuelve el
 * registro. El repaso local se guarda antes de llamar (la tarjeta ya se ve mientras tanto).
 * run: el runner de claude (para tests).
 */
export async function runWeekly({ review, settings, sv, run = defaultRun, now = new Date() }) {
  const rec = { version: 1, date: review.date, monday: review.monday, builtAt: now.toISOString(), review, proposal: { status: "pending", summary: "", items: [] }, decision: null };
  const plan = weeklyCallPlan({ settings, sv });
  if (!plan.call) {
    rec.proposal = { status: plan.reason, summary: "", items: [] };
    return saveWeekly(rec);
  }
  await saveWeekly(rec);
  try {
    const s = structuredOf(await run({ prompt: weeklyPrompt(review), model: plan.model }));
    if (!s.ok) rec.proposal = { status: "error", summary: "", items: [], error: s.error };
    else {
      const p = parseWeeklyProposal(s.value, review.monday);
      rec.proposal = p.ok
        ? { status: "ok", summary: p.summary, items: p.items, rejected: p.rejected, model: plan.model, at: new Date().toISOString() }
        : { status: "error", summary: "", items: [], error: p.error };
    }
  } catch (e) {
    rec.proposal = { status: "error", summary: "", items: [], error: clip(e && e.message, 200) };
  }
  return saveWeekly(rec);
}

/** Aceptar: lo propuesto (editado) va al plan del lunes como plan.add, con su deshacer. Una sola decisión. */
export function acceptWeekly(date, items) {
  return runSerialized(async ({ apply }) => {
    const rec = await readWeekly(date);
    if (!rec) return { ok: false, status: 404, error: "No encontré ese repaso." };
    if (rec.decision) return { ok: false, status: 409, error: "Ese repaso ya está decidido." };
    const v = weeklyActions(items, rec.monday);
    if (!v.ok) return { ok: false, status: 400, error: v.error };
    const actions = [];
    for (const [i, a] of v.actions.entries()) {
      const r = await apply(a, { by: "usuario" });
      actions.push({ id: `a${i}`, type: a.type, time: a.time, text: a.text, ok: Boolean(r.ok), summary: r.summary || null, error: r.error || null, undo: r.undo || null, undone: false });
    }
    rec.decision = { status: "accepted", at: new Date().toISOString(), actions };
    await saveWeekly(rec);
    return { ok: true, weekly: rec };
  });
}

/** Descartar la propuesta: no toca el plan. Una sola decisión. */
export function discardWeekly(date) {
  return runSerialized(async () => {
    const rec = await readWeekly(date);
    if (!rec) return { ok: false, status: 404, error: "No encontré ese repaso." };
    if (rec.decision) return { ok: false, status: 409, error: "Ese repaso ya está decidido." };
    rec.decision = { status: "discarded", at: new Date().toISOString() };
    await saveWeekly(rec);
    return { ok: true, weekly: rec };
  });
}

/** Deshacer lo aceptado: el deshacer de cada plan.add, del último al primero. Una sola vez. */
export function undoWeekly(date) {
  return runSerialized(async ({ apply }) => {
    const rec = await readWeekly(date);
    if (!rec) return { ok: false, status: 404, error: "No encontré ese repaso." };
    const d = rec.decision;
    const pending = d && d.status === "accepted" ? (d.actions || []).filter((a) => a.ok && a.undo && !a.undone) : [];
    if (!pending.length) return { ok: false, status: 409, error: "No hay nada para deshacer." };
    const failed = [];
    for (const a of [...pending].reverse()) {
      const r = await apply(a.undo, { by: "usuario", internal: true });
      if (r.ok) a.undone = true;
      else failed.push(r.error || a.type);
    }
    d.undoneAt = new Date().toISOString();
    await saveWeekly(rec);
    const undone = pending.length - failed.length;
    const summary = undone === 1 ? "Deshice 1 cambio" : `Deshice ${undone} cambios`;
    return failed.length
      ? { ok: false, status: 500, undone, error: `${summary}; no pude con ${failed.length}: ${failed.join("; ")}`, weekly: rec }
      : { ok: true, undone, summary, weekly: rec };
  });
}
