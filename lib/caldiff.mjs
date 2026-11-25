// Compara dos calendarios (antes y después de un sync) y arma novedades legibles:
// agendaron, movieron, cancelaron o cambiaron el nombre. Puro y en la zona del perfil.
import { localDateKey, localTime, dayShort } from "./time.mjs";

const when = (iso) => {
  const d = new Date(iso), k = localDateKey(d);
  return { day: `${dayShort(k)} ${+k.slice(8, 10)}`, time: localTime(d), key: k };
};

/**
 * prev, next: documentos de calendar.json. Devuelve [{ change, id, subject, text }].
 * Solo mira eventos que no terminaron y que están dentro del rango que conocían los dos
 * (si el rango nuevo suma una semana, lo de esa semana no es "nuevo").
 */
export function diffCalendars(prev, next, { now = new Date() } = {}) {
  if (!prev || !next || prev.source === "seed" || !Array.isArray(prev.events) || !Array.isArray(next.events)) return [];
  const t0 = Math.max(now.getTime(), Date.parse(prev.rangeStart || 0) || 0, Date.parse(next.rangeStart || 0) || 0);
  const t1 = Math.min(Date.parse(prev.rangeEnd || "") || Infinity, Date.parse(next.rangeEnd || "") || Infinity);
  const inWindow = (e) => e && !e.isAllDay && Date.parse(e.end) > now.getTime() && Date.parse(e.start) < t1 && Date.parse(e.end) > t0;
  const before = new Map(prev.events.map((e) => [e.id, e]));
  const after = new Map(next.events.map((e) => [e.id, e]));
  const out = [];
  for (const e of next.events) {
    const b = before.get(e.id);
    if (!b) {
      if (!e.isCancelled && inWindow(e)) {
        const w = when(e.start);
        out.push({ change: "added", id: e.id, subject: e.subject, text: `Te agendaron ${e.subject} el ${w.day} a las ${w.time}`, at: e.start });
      }
      continue;
    }
    if (!inWindow(e) && !inWindow(b)) continue;
    if (!b.isCancelled && e.isCancelled) {
      const w = when(b.start);
      out.push({ change: "cancelled", id: e.id, subject: e.subject, text: `Se canceló ${e.subject} (${w.day} ${w.time})`, at: b.start });
    } else if (b.start !== e.start || b.end !== e.end) {
      const x = when(b.start), y = when(e.start);
      const text = x.key === y.key
        ? `Movieron ${e.subject} de ${x.time} a ${y.time} (${y.day})`
        : `Movieron ${e.subject} del ${x.day} ${x.time} al ${y.day} ${y.time}`;
      out.push({ change: "moved", id: e.id, subject: e.subject, text, at: e.start });
    } else if (b.subject !== e.subject) {
      out.push({ change: "renamed", id: e.id, subject: e.subject, text: `Cambiaron el nombre de ${b.subject} a ${e.subject}`, at: e.start });
    }
  }
  for (const b of prev.events) {
    if (after.has(b.id) || b.isCancelled || !inWindow(b)) continue;
    const w = when(b.start);
    out.push({ change: "cancelled", id: b.id, subject: b.subject, text: `Se canceló ${b.subject} (${w.day} ${w.time})`, at: b.start });
  }
  return out.sort((a, c) => Date.parse(a.at) - Date.parse(c.at)).map(({ at, ...rest }) => rest);
}
