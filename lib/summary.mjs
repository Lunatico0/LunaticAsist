// Línea RESUMEN: cada respuesta del asistente empieza con "RESUMEN: <texto>" (lo pide el rol,
// SUMMARY_HELP en lib/chat.mjs). El widget muestra solo eso, para entender de un vistazo en una
// reunión; la web muestra el resto. Sin llamada extra a Claude: lo escribe el mismo turno.
// Lógica pura: separar el resumen del cuerpo, el resumen de respaldo y el filtro del stream.
import { getProfile } from "./profile.mjs";
import { localDateKey, localTime } from "./time.mjs";

const escRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const HONORIFIC = getProfile().user.honorific;
// El saludo del rol (user.honorific del perfil) al principio de la línea; null si no hay saludo.
const HONORIFIC_RE = HONORIFIC ? new RegExp(`^${escRe(HONORIFIC).replace(/\s+/g, "\\s+")}\\s*[,:]?\\s*`, "iu") : null;

const LINE = /^[\s*_]*resumen[\s*_]*:[\s*_]*(.*)$/i;
const MAX = 160;
const FALLBACK_MAX = 120;

const clip = (s, n) => (s.length > n ? s.slice(0, n).trimEnd() + "…" : s);

/** Markdown a texto plano de una línea (lo mínimo para un aviso). */
export function plainText(md) {
  return String(md || "")
    .replace(/```[\s\S]*?```/g, " ")
    .replace(/`([^`]*)`/g, "$1")
    .replace(/\*\*([^*]+)\*\*/g, "$1").replace(/__([^_]+)__/g, "$1")
    .replace(/\*([^*]+)\*/g, "$1")
    .replace(/^\s*(?:[-*]|\d+[.)]|#{1,6})\s+/gm, "")
    .replace(/\[([^\]]+)\]\([^)]+\)/g, "$1");
}

const oneLine = (s) => String(s || "").replace(/\s+/g, " ").trim();

/** Respaldo cuando el modelo no escribió RESUMEN: la primera oración del cuerpo, sin markdown, ~120. */
function fallbackSummary(body) {
  let line = plainText(body).split(/\r?\n/).map(oneLine).find(Boolean) || "";
  // Sin el saludo del rol (user.honorific): en el widget cada palabra cuenta.
  const bare = HONORIFIC_RE ? line.replace(HONORIFIC_RE, "") : line;
  if (bare) line = bare.charAt(0).toUpperCase() + bare.slice(1);
  const m = line.match(/^(.+?[.!?])(?=\s|$)/);
  return clip(m ? m[1] : line, FALLBACK_MAX);
}

/**
 * Separa la línea RESUMEN del resto. Solo cuenta si es la primera línea no vacía (tolera
 * mayúsculas, espacios y negrita). { summary, body, explicit }: explicit dice si la escribió el modelo.
 */
export function splitSummary(text) {
  const t = String(text || "");
  const lines = t.split(/\r?\n/);
  const i = lines.findIndex((l) => l.trim());
  if (i < 0) return { summary: "", body: "", explicit: false };
  const m = lines[i].match(LINE);
  const summary = m ? clip(oneLine(plainText(m[1])), MAX) : "";
  if (m && summary) return { summary, body: lines.slice(i + 1).join("\n").trim(), explicit: true };
  const body = m ? lines.slice(i + 1).join("\n").trim() : t.trim();
  return { summary: fallbackSummary(body), body, explicit: false };
}

/**
 * Campos a guardar en un mensaje del asistente. content es el cuerpo (lo que ya leen la web, copiar
 * y el historial); summary solo si el modelo lo escribió (el respaldo se calcula al usarlo).
 */
export function summaryFields(text) {
  const s = splitSummary(text);
  if (s.explicit && !s.body) return { content: s.summary, summary: undefined };
  return { content: s.body, summary: s.explicit ? s.summary : undefined };
}

/** Resumen para mostrar de un mensaje guardado: el del modelo o, si no hay, el derivado del contenido. */
export const summaryOf = (msg) => (msg && msg.summary) || splitSummary(msg && msg.content).summary;

/**
 * Envuelve send() del stream: retiene el comienzo hasta saber si la primera línea es RESUMEN.
 * Si lo es, manda { type: "summary", text } una vez y nunca la línea cruda; si no, deja pasar
 * todo igual. flush() al terminar (respuesta de una sola línea). Un "fallback" lo reinicia.
 */
export function summaryFilter(send) {
  let head = "", decided = false, skipBlank = false;
  const couldBe = (s) => {
    const c = s.replace(/[\s*_]/g, "").toLowerCase();
    return c.length <= 8 ? "resumen:".startsWith(c) : c.startsWith("resumen:");
  };
  const resolve = (final) => {
    const start = head.search(/\S/);
    if (start < 0) { if (final) head = ""; return; }
    const nl = head.indexOf("\n", start);
    if (nl < 0 && !final) {
      if (!couldBe(head)) { decided = true; send({ type: "delta", text: head }); head = ""; }
      return;
    }
    decided = true;
    const m = (nl < 0 ? head : head.slice(0, nl)).match(LINE);
    if (!m) { send({ type: "delta", text: head }); head = ""; return; }
    const summary = clip(oneLine(plainText(m[1])), MAX);
    if (summary) send({ type: "summary", text: summary });
    const rest = (nl < 0 ? "" : head.slice(nl + 1)).replace(/^\s+/, "");
    head = "";
    if (rest) send({ type: "delta", text: rest });
    else skipBlank = true;
  };
  const f = (ev) => {
    if (ev && ev.type === "fallback") { head = ""; decided = false; skipBlank = false; send(ev); return; }
    if (!ev || ev.type !== "delta") { send(ev); return; }
    if (!decided) { head += ev.text; resolve(false); return; }
    let t = ev.text;
    if (skipBlank) { t = t.replace(/^\s+/, ""); if (!t) return; skipBlank = false; }
    send({ ...ev, text: t });
  };
  f.flush = () => { if (!decided) resolve(true); head = ""; };
  return f;
}

// ---------- Resumen vivo de la conversación (campo digest) ----------
// Lo que ya devuelve cada turno (la línea RESUMEN y las acciones aplicadas) se junta en
// conv.digest, sin otra llamada a Claude. Lo usa la reanudación liviana (lib/chat.mjs): una
// conversación fría arranca una sesión nueva con este resumen en vez de recargar todo.
// Forma: { updatedAt, lines: [{ d: "AAAA-MM-DD", t: "HH:MM" | null, text }], pending: [texto] }.
// t null es una línea compactada (un día entero en una línea).

export const DIGEST_MAX_LINES = 40;
const DIGEST_LINE_MAX = 240;
const DIGEST_DAY_MAX = 400;
const PENDING_MAX = 5;
const UNANSWERED = "Quedó sin responder: ";
const FAILED = "No se pudo: ";
const UNSUMMARIZED = "Sin resumir: respuesta de ";

const emptyDigest = () => ({ updatedAt: null, lines: [], pending: [] });
const digestOf = (d) => (d && Array.isArray(d.lines) ? { updatedAt: d.updatedAt || null, lines: d.lines.slice(), pending: Array.isArray(d.pending) ? d.pending.slice() : [] } : emptyDigest());

/** Línea del digest de una respuesta del asistente: su RESUMEN y lo que hizo. null si falló o no dice nada. */
export function digestLine(msg) {
  if (!msg || msg.role !== "assistant" || msg.status !== "ok") return null;
  let text = oneLine(summaryOf(msg));
  if (msg.wake && text) text = `Sesión ${msg.from || "sin nombre"}: ${text}`;
  const done = (msg.actions || []).filter((a) => a && a.ok && !a.undone).map((a) => oneLine(a.summary || a.type)).filter(Boolean);
  if (done.length) text = `${text ? text + " " : ""}Hecho: ${done.join("; ")}.`;
  return text ? clip(text, DIGEST_LINE_MAX) : null;
}

/**
 * Compacta a max líneas: primero junta en una línea por día el día más viejo con varias (nunca el
 * último día); si todos los viejos ya están en una, saca el más viejo; si todo es del mismo día,
 * junta las dos primeras.
 */
export function compactDigestLines(lines, max = DIGEST_MAX_LINES) {
  let out = lines.slice();
  while (out.length > max) {
    const last = out[out.length - 1].d;
    const count = (d) => out.filter((l) => l.d === d).length;
    const day = (out.find((l) => l.d !== last && count(l.d) > 1) || {}).d;
    if (day) {
      const i = out.findIndex((l) => l.d === day);
      const merged = { d: day, t: null, text: clip(out.filter((l) => l.d === day).map((l) => l.text).join("; "), DIGEST_DAY_MAX) };
      out = out.filter((l) => l.d !== day);
      out.splice(i, 0, merged);
    } else if (out[0].d !== last) out.shift();
    else out.splice(0, 2, { d: out[0].d, t: out[0].t, text: clip(`${out[0].text}; ${out[1].text}`, DIGEST_DAY_MAX) });
  }
  return out;
}

/**
 * Suma un turno al digest (no muta). msg: la respuesta del asistente (o el despertar). userMsg: el
 * mensaje del usuario que la pidió (null en un turno de sesión). Pendientes: un turno del usuario
 * reemplaza los suyos (sin responder, acciones que fallaron) y, si llegó al modelo, saca las
 * respuestas de sesiones sin resumir; un turno de sesión suma o saca la suya.
 */
export function updateDigest(digest, { msg, userMsg = null, now = new Date() }) {
  const d = digestOf(digest);
  const at = new Date(msg && msg.ts ? msg.ts : now);
  const line = digestLine(msg);
  if (line) d.lines.push({ d: localDateKey(at), t: localTime(at), text: line });
  const ok = msg && msg.status === "ok";
  if (msg && msg.wake) {
    const tag = `${UNSUMMARIZED}${msg.from || "una sesión"}`;
    d.pending = d.pending.filter((p) => p !== tag);
    if (!ok) d.pending.push(tag);
  } else if (msg) {
    const reached = ok || msg.status === "cancelled";
    d.pending = d.pending.filter((p) => !p.startsWith(UNANSWERED) && !p.startsWith(FAILED) && !(reached && p.startsWith(UNSUMMARIZED)));
    if (!ok && userMsg && oneLine(userMsg.content)) d.pending.push(`${UNANSWERED}"${clip(oneLine(userMsg.content), 120)}"`);
    for (const a of msg.actions || []) if (a && !a.ok) d.pending.push(clip(`${FAILED}${oneLine(a.error || a.type || "una acción")}`, 160));
  }
  d.pending = d.pending.slice(-PENDING_MAX);
  d.lines = compactDigestLines(d.lines);
  d.updatedAt = at.toISOString();
  return d;
}

/** El usuario deshizo una acción: queda una línea (no muta). */
export function digestUndo(digest, summary, now = new Date()) {
  const d = digestOf(digest);
  d.lines.push({ d: localDateKey(now), t: localTime(now), text: clip(`Deshecho: ${oneLine(summary) || "una acción"}`, DIGEST_LINE_MAX) });
  d.lines = compactDigestLines(d.lines);
  d.updatedAt = new Date(now).toISOString();
  return d;
}

/** Digest de una conversación que todavía no lo tiene, armado con sus mensajes guardados. */
export function buildDigest(messages) {
  let d = emptyDigest(), lastUser = null;
  for (const m of messages || []) {
    if (!m) continue;
    if (m.role === "user") lastUser = m;
    else if (m.role === "assistant") { d = updateDigest(d, { msg: m, userMsg: m.wake ? null : lastUser, now: m.ts ? new Date(m.ts) : new Date() }); if (!m.wake) lastUser = null; }
  }
  return d;
}

/** El digest de conv, o el armado con sus mensajes si es de antes de que existiera. */
export const digestFor = (conv) => (conv && conv.digest && Array.isArray(conv.digest.lines) ? conv.digest : buildDigest(conv && conv.messages));

/** Texto del digest para el prompt. "" si no hay nada. */
export function digestText(digest) {
  const d = digestOf(digest);
  if (!d.lines.length && !d.pending.length) return "";
  const out = d.lines.map((l) => `- ${l.d}${l.t ? " " + l.t : ""}: ${l.text}`);
  if (d.pending.length) out.push("Pendiente:", ...d.pending.map((p) => `- ${p}`));
  return out.join("\n");
}
