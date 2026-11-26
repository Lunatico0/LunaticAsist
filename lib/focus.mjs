// Modo foco (2.4): durante una reunión del calendario (data/calendar.json) el widget junta los
// avisos que no son urgentes y los muestra juntos al terminar ("Mientras estabas en UX Meet: 3
// avisos"). Todo con el reloj y los datos locales: cero tokens. Lo retenido vive en
// data/state.json (focusHeld) para sobrevivir a un reinicio del server.
import { getState, updateState } from "./store.mjs";
import { focusSummaryNotice } from "./widget.mjs";
import { toCalendarEvents } from "./personal.mjs";

// Pasan igual: la preparación de la próxima reunión, el cierre del día, la respuesta a lo que
// preguntaste en el chat, la prueba de Ajustes y el propio resumen. El directo de una persona
// importante viaja marcado urgent (effectsForNovedad en lib/widget.mjs). "debrief" (¿Cómo salió?) solo
// sale sin reunión en curso, y su resultado es la respuesta a lo que escribiste. "weekly" (repaso del
// viernes) sale a la hora del cierre, como el cierre del día.
const PASS_KINDS = new Set(["prep", "closing", "chat", "test", "focus", "debrief", "weekly"]);
const MAX_ITEMS = 20;

const clip = (s, n) => {
  const t = String(s || "").replace(/\s+/g, " ").trim();
  return t.length > n ? t.slice(0, n).trimEnd() + "…" : t;
};

export const focusEnabled = (settings) => !settings || settings.focusMode !== false;

/**
 * Lo que cuenta como foco (4.3): las reuniones de Outlook más los bloques del calendario personal
 * marcados focus: true. Los demás eventos personales (gimnasio, médico) no retienen avisos.
 */
export function focusEvents(calendarEvents, personalDoc) {
  const cal = Array.isArray(calendarEvents) ? calendarEvents : [];
  return [...cal, ...toCalendarEvents(personalDoc).filter((e) => e.focus === true)];
}

/**
 * La reunión en curso ({ id, subject, end }) o null. Sin las canceladas ni las de día completo; el
 * fin no cuenta. Si hay superpuestas, la que termina última (el foco dura hasta que terminan todas).
 */
export function currentFocus(events, now = new Date()) {
  const t = now.getTime();
  let best = null;
  for (const e of Array.isArray(events) ? events : []) {
    if (!e || e.isCancelled || e.isAllDay) continue;
    const s = Date.parse(e.start), f = Date.parse(e.end);
    if (!Number.isFinite(s) || !Number.isFinite(f) || t < s || t >= f) continue;
    if (!best || f > Date.parse(best.end)) best = e;
  }
  return best ? { id: best.id || `${best.subject}|${best.start}`, subject: best.subject || "la reunión", end: best.end } : null;
}

/** ¿Este aviso pasa aunque estés en foco? */
export function passesFocus(notice) {
  if (!notice) return true;
  return Boolean(notice.urgent) || PASS_KINDS.has(notice.kind);
}

/** Suma el aviso a lo retenido de la reunión. La lista se corta en MAX_ITEMS; count es el real. */
export function holdNotice(held, focus, notice, now = new Date()) {
  const base = held && held.eventId === focus.id ? held : { eventId: focus.id, subject: focus.subject, since: now.toISOString(), count: 0, items: [] };
  const item = { kind: notice.kind || null, title: clip(notice.title, 60), text: clip(notice.text, 80), at: now.toISOString() };
  const items = base.items.length < MAX_ITEMS ? [...base.items, item] : base.items;
  return { ...base, count: base.count + 1, items };
}

/** ¿Hay que mostrar el resumen? Hay algo retenido y terminó la reunión, empezó otra o se apagó el modo. */
export function focusEnded(held, focus, enabled = true) {
  if (!held) return false;
  return !enabled || !focus || focus.id !== held.eventId;
}

const withHeld = (st, held) => {
  const next = { ...st };
  if (held) next.focusHeld = held;
  else delete next.focusHeld;
  return next;
};

/**
 * Qué avisos salen ahora para este: [] si espera, [aviso] si pasa, [resumen, aviso] si además
 * terminó un foco con avisos retenidos. ctx: { settings, events (calendar.json), now }.
 * Sin foco y sin nada retenido no escribe nada (todo sale como antes).
 */
export async function gateNotice(notice, { settings, events, now = new Date() } = {}) {
  if (!notice) return [];
  const enabled = focusEnabled(settings);
  const focus = enabled ? currentFocus(events, now) : null;
  const pre = await getState();
  if (!pre.focusHeld && (!focus || passesFocus(notice))) return [notice];
  let out = [];
  await updateState((st) => {
    out = [];
    let held = st.focusHeld || null;
    if (focusEnded(held, focus, enabled)) {
      const sum = focusSummaryNotice(held);
      if (sum) out.push(sum);
      held = null;
    }
    if (focus && !passesFocus(notice)) held = holdNotice(held, focus, notice, now);
    else out.push(notice);
    return withHeld(st, held);
  });
  return out;
}

/** Al terminar el foco: el resumen (una sola vez) y borra lo retenido. null si no corresponde. */
export async function flushFocus({ settings, events, now = new Date() } = {}) {
  const enabled = focusEnabled(settings);
  const focus = enabled ? currentFocus(events, now) : null;
  if (!focusEnded((await getState()).focusHeld, focus, enabled)) return null;
  let sum = null;
  await updateState((st) => {
    sum = null;
    if (!focusEnded(st.focusHeld, focus, enabled)) return st;
    sum = focusSummaryNotice(st.focusHeld);
    return withHeld(st, null);
  });
  return sum;
}
