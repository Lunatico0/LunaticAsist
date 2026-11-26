// Aplica acciones validadas sobre los archivos de data/. Lo usan el chat (acciones
// que pide el asistente) y la API del calendario personal (lo que hace el usuario en la UI).
import { randomUUID } from "node:crypto";
import { readJson, writeJsonAtomic } from "./store.mjs";
import { validateAction, applyInbox, applyPlan, applyPersonal, applyNotes, applyFollowups } from "./actions.mjs";
import { validateInbox, validatePlan } from "./validate.mjs";
import { validatePersonal } from "./personal.mjs";
import { validateNotes } from "./notes.mjs";
import { readFollowups, writeFollowups } from "./followups.mjs";
import { recomputePlanTimes } from "./prep.mjs";
import { getSettings } from "./store.mjs";
import { openSession } from "./opensession.mjs";

/** Recalcula la hora de los items ligados a reuniones y guarda si cambió algo. Ya dentro de la cadena. */
async function syncPlanTimesNow() {
  const [plan, cal, settings] = await Promise.all([readJson("plan.json"), readJson("calendar.json"), getSettings()]);
  if (!plan) return { changes: [] };
  const r = recomputePlanTimes(plan, (cal && cal.events) || [], settings.prepLeadMinutes);
  if (JSON.stringify(r.plan) !== JSON.stringify(plan)) await writeJsonAtomic("plan.json", r.plan);
  return r;
}

const shortId = () => randomUUID().slice(0, 8);
let chain = Promise.resolve();
// Una acción a la vez: dos escrituras al mismo archivo no se pisan.
const serial = (fn) => { const run = chain.catch(() => {}).then(fn); chain = run; return run; };

/**
 * Corre fn en la misma cadena que las acciones: para leer-modificar-guardar plan.json, inbox.json,
 * personal.json o notes.json desde afuera (rutas de la UI) sin pisarse con applyAction.
 * fn no puede llamar a applyAction ni a syncPlanTimes (esperarían a fn: se trabaría la cadena).
 * Para aplicar acciones adentro, fn recibe { apply }: misma firma que applyAction, sin volver a encolarse.
 */
export const runSerialized = (fn) => serial(() => fn({ apply: applyInChain }));

/** syncPlanTimes en la cadena (desde afuera: sync del calendario, arranque, rutas). */
export const syncPlanTimes = () => serial(syncPlanTimesNow);

export async function readPersonal() {
  return (await readJson("personal.json")) || { version: 1, events: [] };
}

export async function readNotes() {
  return (await readJson("notes.json")) || { version: 1, notes: [] };
}

let sessionOpenListener = null;
/** El server se entera de cada session.open que salió bien (registro de sesiones). */
export function onSessionOpened(fn) {
  sessionOpenListener = typeof fn === "function" ? fn : null;
}

/**
 * Aplica una acción. ctx.startSync(kind, reason) para los syncs. ctx.convId: la conversación
 * que la pidió (session.open la usa para que la sesión nueva le conteste a esa conversación).
 * Devuelve { ok, type, summary, undo, error, event? }. Una acción que falla queda en ctx.log (server.log).
 */
export function applyAction(action, opts) {
  const p = prepareAction(action, opts);
  return p.run ? serial(p.run) : Promise.resolve(p.result);
}

/** applyAction ya dentro de la cadena (runSerialized): corre en el momento. */
function applyInChain(action, opts) {
  const p = prepareAction(action, opts);
  return p.run ? p.run() : Promise.resolve(p.result);
}

/** Valida la acción: { result } si no pasa, o { run } que la aplica (sin encolar). */
function prepareAction(action, { startSync, by = "asistente", internal = false, convId = null, log = (m) => console.error(m) } = {}) {
  const failed = (r) => { if (!r.ok) log(`acción ${r.type || "?"} falló (${by}): ${r.error}`); return r; };
  const v = validateAction(action, { internal });
  if (!v.ok) return { result: failed({ ok: false, type: action && action.type, error: v.errors.join(" ") }) };
  return { run: async () => {
    const a = v.action;
    try {
      if (a.type === "sync.calendar" || a.type === "sync.inbox") {
        const kind = a.type.slice(5);
        if (!startSync) throw new Error("No hay sync disponible.");
        startSync(kind, by === "asistente" ? "chat" : "manual");
        return { ok: true, type: a.type, summary: kind === "calendar" ? "Sincronizando el calendario" : "Buscando menciones en Teams", undo: null };
      }
      if (a.type === "inbox.setStatus") {
        const doc = (await readJson("inbox.json")) || { version: 1, items: [] };
        const r = applyInbox(doc, a);
        const ok = validateInbox(r.doc);
        if (!ok.ok) throw new Error(ok.errors.join("; "));
        await writeJsonAtomic("inbox.json", r.doc);
        return { ok: true, type: a.type, summary: r.summary, undo: r.undo };
      }
      if (a.type.startsWith("plan.")) {
        const doc = (await readJson("plan.json")) || { version: 1, days: {} };
        const r = applyPlan(doc, a, { newId: `p-${shortId()}` });
        const ok = validatePlan(r.doc);
        if (!ok.ok) throw new Error(ok.errors.join("; "));
        await writeJsonAtomic("plan.json", r.doc);
        if (a.type === "plan.add" && a.meeting) {
          const after = await syncPlanTimesNow();
          const it = ((after.plan && after.plan.days[a.date]) || []).find((x) => x.meetingRef && x.text === String(a.text).trim());
          if (it && it.time) r.summary += ` a las ${it.time}`;
          else if (it && it.meetingMissing) r.summary += " (no encontré esa reunión en el calendario)";
        }
        // Un item ligado que vuelve con el deshacer trae la hora de cuando se borró: se recalcula.
        if (a.type === "plan.restore" && a.item.meetingRef) await syncPlanTimesNow();
        return { ok: true, type: a.type, summary: r.summary, undo: r.undo };
      }
      if (a.type.startsWith("personal.")) {
        const doc = await readPersonal();
        const r = applyPersonal(doc, a, { newId: `pe-${shortId()}`, now: new Date(), by });
        const ok = validatePersonal(r.doc);
        if (!ok.ok) throw new Error(ok.errors.join("; "));
        await writeJsonAtomic("personal.json", r.doc);
        return { ok: true, type: a.type, summary: r.summary, undo: r.undo, event: r.event };
      }
      if (a.type.startsWith("note.")) {
        const doc = await readNotes();
        const r = applyNotes(doc, a, { newId: `n-${shortId()}`, now: new Date() });
        const ok = validateNotes(r.doc);
        if (!ok.ok) throw new Error(ok.errors.join("; "));
        await writeJsonAtomic("notes.json", r.doc);
        return { ok: true, type: a.type, summary: r.summary, undo: r.undo };
      }
      if (a.type.startsWith("followup.")) {
        const r = applyFollowups(await readFollowups(), a, { newId: `f-${shortId()}`, now: new Date() });
        await writeFollowups(r.doc);
        return { ok: true, type: a.type, summary: r.summary, undo: r.undo, followup: r.followup };
      }
      if (a.type === "session.open") {
        // Abrir una terminal no se deshace: sin undo.
        const r = openSession(a, { convId, log: (m) => console.error(m) });
        // El registro de sesiones nunca frena la acción.
        if (sessionOpenListener) { try { sessionOpenListener({ name: r.name, dir: r.dir, project: a.project || null, by }); } catch { /* nada */ } }
        return { ok: true, type: a.type, summary: r.summary, undo: null, session: { name: r.name, dir: r.dir } };
      }
      throw new Error(`Acción sin implementar: ${a.type}`);
    } catch (e) {
      return failed({ ok: false, type: a.type, error: String(e.message || e) });
    }
  } };
}
