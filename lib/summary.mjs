// Línea RESUMEN: cada respuesta del asistente empieza con "RESUMEN: <texto>" (lo pide el rol,
// SUMMARY_HELP en lib/chat.mjs). El widget muestra solo eso, para entender de un vistazo en una
// reunión; la web muestra el resto. Sin llamada extra a Claude: lo escribe el mismo turno.
// Lógica pura: separar el resumen del cuerpo, el resumen de respaldo y el filtro del stream.
import { getProfile } from "./profile.mjs";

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
