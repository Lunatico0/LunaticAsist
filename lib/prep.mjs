// Preparación antes de una reunión: un item del plan puede estar ligado a una reunión
// del calendario (meetingRef: { id?, subject, date }) con una anticipación (leadMin,
// null = la de Ajustes). La hora del item sale de la reunión y se recalcula en cada sync.
import { localDateKey, localTime } from "./time.mjs";

const norm = (s) => String(s ?? "").normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase().replace(/\s+/g, " ").trim();
const usable = (e) => e && !e.isCancelled && !e.isAllDay;

/** La reunión a la que apunta la referencia: por id; si no, por título (exacto, después incluido) y fecha local. */
export function resolveMeeting(ref, events) {
  if (!ref) return null;
  const list = (events || []).filter(usable);
  if (ref.id) {
    const byId = list.find((e) => e.id === ref.id);
    if (byId) return byId;
  }
  if (!ref.subject) return null;
  const q = norm(ref.subject);
  const sameDay = list.filter((e) => !ref.date || localDateKey(new Date(e.start)) === ref.date);
  return sameDay.find((e) => norm(e.subject) === q) || sameDay.find((e) => norm(e.subject).includes(q)) || null;
}

/** { at, time, leadMin, meeting, missing } para un item ligado a una reunión. */
export function computePrep(item, events, defaultLead = 120) {
  const leadMin = Number.isInteger(item.leadMin) && item.leadMin >= 0 ? item.leadMin : defaultLead;
  const meeting = resolveMeeting(item.meetingRef, events);
  if (!meeting) return { at: item.prepAt || null, time: item.time || null, leadMin, meeting: null, missing: true, subject: item.meetingRef && item.meetingRef.subject };
  const at = new Date(Date.parse(meeting.start) - leadMin * 60000);
  return { at: at.toISOString(), time: localTime(at), leadMin, meeting, missing: false, subject: meeting.subject };
}

const fmtLead = (m) => {
  if (m < 60) return `${m} min`;
  const h = Math.floor(m / 60), r = m % 60;
  return r ? `${h} h ${r} min` : `${h} h`;
};

/** "12:30, 2 h antes de UX Meet Estudio" */
export function describePrep(p) {
  if (p.missing) return `${p.time || "sin hora"}, la reunión ${p.subject || ""} ya no está en el calendario`.replace(/\s+/g, " ");
  return `${p.time}, ${fmtLead(p.leadMin)} antes de ${p.meeting.subject}`;
}

/** Recalcula la hora de todos los items ligados. Devuelve { plan, changes }. */
export function recomputePlanTimes(plan, events, defaultLead = 120) {
  const days = {};
  const changes = [];
  for (const [date, list] of Object.entries((plan && plan.days) || {})) {
    days[date] = list.map((it) => {
      if (!it.meetingRef) return it;
      const p = computePrep(it, events, defaultLead);
      if (p.missing) return { ...it, meetingMissing: true };
      const next = { ...it, time: p.time, prepAt: p.at };
      delete next.meetingMissing;
      if (it.meetingRef && p.meeting.id && it.meetingRef.id !== p.meeting.id) next.meetingRef = { ...it.meetingRef, id: p.meeting.id };
      if (it.time && it.time !== p.time) changes.push({ date, id: it.id, from: it.time, to: p.time, text: it.text });
      return next;
    });
  }
  return { plan: { ...(plan || { version: 1 }), days }, changes };
}

/** Items cuya hora de preparación llegó y la reunión no empezó. key: para no avisar dos veces. */
export function dueReminders(plan, events, now, sentKeys = new Set(), defaultLead = 120) {
  const out = [];
  const t = now.getTime();
  for (const list of Object.values((plan && plan.days) || {})) {
    for (const it of list) {
      if (!it.meetingRef || it.done) continue;
      const p = computePrep(it, events, defaultLead);
      if (p.missing || !p.at) continue;
      const key = `${it.id}@${p.at}`;
      if (sentKeys.has(key)) continue;
      if (t >= Date.parse(p.at) && t < Date.parse(p.meeting.start)) {
        out.push({ key, id: it.id, text: `${p.time}: ${String(it.text).replace(/[.\s]+$/, "")}. Es para ${p.meeting.subject} a las ${localTime(new Date(p.meeting.start))}.`, meeting: p.meeting.subject, event: p.meeting });
      }
    }
  }
  return out;
}

// ----- preparación configurable por reunión (desde el Calendario) -----
// Una reunión "tiene preparación" si hay un item del plan ligado a ella. Para saber a qué
// reunión apunta un item se usa la misma regla que computePrep (resolveMeeting sobre la
// lista completa del calendario): con dos reuniones del mismo título el mismo día, una ref
// solo por título es de la primera de la lista, nunca de las dos. Una ref con el id de la
// reunión siempre es suya (también si la cancelaron, para poder apagarla).

const sameEvent = (a, b) => Boolean(a && b && (a === b || (a.id && a.id === b.id) || (!a.id && !b.id && a.subject === b.subject && a.start === b.start)));
const withEvent = (event, events) => {
  const list = Array.isArray(events) && events.length ? events : [];
  return list.some((e) => sameEvent(e, event)) ? list : [...list, event];
};
const linkedTo = (it, event, evs) => Boolean(it.meetingRef && ((it.meetingRef.id && it.meetingRef.id === event.id) || sameEvent(resolveMeeting(it.meetingRef, evs), event)));

/** Items del plan ligados a la reunión, con su fecha. El principal es el primero pendiente. */
function linkedItems(plan, event, evs) {
  const out = [];
  for (const [date, list] of Object.entries((plan && plan.days) || {})) {
    for (const it of list) if (linkedTo(it, event, evs)) out.push({ date, it });
  }
  return out;
}
/** Items del plan ligados a la reunión (para el brief): { date, id, text, time, done }. */
export function meetingItems(plan, event, events) {
  if (!event) return [];
  return linkedItems(plan, event, withEvent(event, events)).map(({ date, it }) => ({ date, id: it.id, text: it.text, time: it.time || null, done: Boolean(it.done) }));
}
const primary = (links) => links.find((l) => !l.it.done) || links[0] || null;
const validLead = (v) => v === undefined || v === null || (Number.isInteger(v) && v >= 0 && v <= 1440);

/** { enabled, leadMin, itemId, date, at, done } de la preparación de una reunión, para el calendario. */
export function meetingPrepState(plan, event, defaultLead = 120, events) {
  const evs = withEvent(event, events);
  const main = primary(linkedItems(plan, event, evs));
  if (!main) return { enabled: false, leadMin: defaultLead, itemId: null, date: null, at: null, done: false };
  const p = computePrep(main.it, evs, defaultLead);
  return { enabled: true, leadMin: p.leadMin, itemId: main.it.id, date: main.date, at: p.at, done: Boolean(main.it.done) };
}

/**
 * Prende, ajusta o apaga la preparación de una reunión. Puro: devuelve { plan, changed, item,
 * removed, keptDone, reason }. leadMin null o ausente al crear = la anticipación de Ajustes.
 * events: el calendario completo (para la regla de computePrep); newId: id del item nuevo.
 * applyPlan: el de lib/actions.mjs, inyectado (este módulo lo carga el navegador y actions.mjs no).
 */
export function setMeetingPrep(plan, event, { enabled, leadMin, text } = {}, { defaultLead = 120, now = new Date(), events, newId, applyPlan } = {}) {
  if (typeof enabled !== "boolean") throw new Error("setMeetingPrep: enabled es true o false.");
  if (!validLead(leadMin)) throw new Error("setMeetingPrep: leadMin son minutos (0 a 1440) o null.");
  if (!event || !event.start || !event.subject) throw new Error("setMeetingPrep: falta la reunión.");
  if (typeof applyPlan !== "function") throw new Error("setMeetingPrep: falta applyPlan.");
  const base = plan && plan.days ? plan : { version: 1, days: {} };
  const evs = withEvent(event, events);
  const links = linkedItems(base, event, evs);
  const same = { plan: base, changed: false, removed: [], keptDone: [] };

  if (!enabled) {
    const removed = links.filter((l) => !l.it.done);
    const keptDone = links.filter((l) => l.it.done).map((l) => l.it);
    const reason = keptDone.length ? "La preparación ya está hecha: no la saco." : undefined;
    if (!removed.length) return { ...same, item: keptDone[0] || null, keptDone, reason };
    const gone = new Set(removed.map((l) => l.it));
    const days = { ...base.days };
    for (const date of new Set(removed.map((l) => l.date))) days[date] = days[date].filter((i) => !gone.has(i));
    return { plan: { ...base, days }, changed: true, item: keptDone[0] || null, removed: removed.map((l) => l.it), keptDone, reason };
  }

  if (!usable(event)) throw new Error("No se puede preparar una reunión cancelada o de día completo.");
  const main = primary(links);
  if (main) {
    if (leadMin === undefined || leadMin === main.it.leadMin) return { ...same, item: main.it };
    const next = { ...main.it, leadMin };
    const p = computePrep(next, evs, defaultLead);
    if (!p.missing) { next.time = p.time; next.prepAt = p.at; }
    const days = { ...base.days, [main.date]: base.days[main.date].map((i) => (i === main.it ? next : i)) };
    return { plan: { ...base, days }, changed: true, item: next, removed: [], keptDone: [] };
  }

  // Nueva: la arma plan.add (meetingRef y orden del día) y se le suma el id de la reunión.
  const date = localDateKey(new Date(event.start));
  const lead = Number.isInteger(leadMin) ? leadMin : null;
  const ref = { id: event.id, subject: event.subject, date };
  const p = computePrep({ meetingRef: ref, leadMin: lead }, evs, defaultLead);
  const id = newId || `p-${now.getTime().toString(36)}`;
  const body = typeof text === "string" && text.trim() ? text.trim() : `Preparar ${event.subject}`;
  const r = applyPlan(base, { type: "plan.add", date, time: p.time, text: body, meeting: event.subject, leadMin: lead }, { newId: id });
  let item = null;
  const list = r.doc.days[date].map((i) => {
    if (i.id !== id) return i;
    item = { ...i, meetingRef: event.id ? { ...i.meetingRef, id: event.id } : i.meetingRef, prepAt: p.at };
    return item;
  });
  return { plan: { ...r.doc, days: { ...r.doc.days, [date]: list } }, changed: true, item, removed: [], keptDone: [] };
}

// ----- "Avisame en 10 min" del widget -----
// Un aviso ya enviado queda en state.prepSent (por key) y no se repite. Posponerlo guarda
// { key, until } en state.prepSnoozed; cuando llega until, la key sale del set de enviados
// solo para ese tick y dueReminders decide si el aviso sigue vigente (no hecho, reunión sin empezar).

/** Pospone un aviso de preparación ya enviado. Devuelve la lista nueva (una entrada por key). */
export function snoozePrep(snoozes, key, minutes, now = new Date()) {
  if (typeof key !== "string" || !key.trim()) throw new Error("snoozePrep: falta la key del aviso.");
  if (!Number.isInteger(minutes) || minutes < 1 || minutes > 1440) throw new Error("snoozePrep: los minutos son un entero de 1 a 1440.");
  const until = new Date(now.getTime() + minutes * 60000).toISOString();
  return [...(snoozes || []).filter((s) => s && s.key !== key), { key, until }];
}

/**
 * Avisos de preparación de este tick: los nuevos de dueReminders y los pospuestos cuya hora
 * llegó, si siguen vigentes (snoozed: true). Devuelve { due, snoozes }: snoozes son los que
 * todavía esperan; un pospuesto vencido que ya no vale se descarta.
 */
export function prepRemindersDue(plan, events, now, sentKeys = new Set(), snoozes = [], defaultLead = 120) {
  const list = (snoozes || []).filter((s) => s && s.key);
  const ripe = new Set(list.filter((s) => !(Date.parse(s.until) > now.getTime())).map((s) => s.key));
  const sent = new Set([...sentKeys].filter((k) => !ripe.has(k)));
  const due = dueReminders(plan, events, now, sent, defaultLead).map((d) => ({ ...d, snoozed: ripe.has(d.key) }));
  return { due, snoozes: list.filter((s) => !ripe.has(s.key)) };
}
