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
        out.push({ key, id: it.id, text: `${p.time}: ${String(it.text).replace(/[.\s]+$/, "")}. Es para ${p.meeting.subject} a las ${localTime(new Date(p.meeting.start))}.`, meeting: p.meeting.subject });
      }
    }
  }
  return out;
}
