// Inbox durable para las respuestas de las sesiones de proyecto.
// El chat del asistente es "claude -p --resume": cada turno es un proceso corto que muere
// después de hacer SendMessage, así que las respuestas por SendMessage se pierden (o caen
// en otra sesión del workspace). Por eso el asistente les pide que contesten por HTTP a
// este server, que las guarda y las suma a la conversación que hizo el pedido.
import { createHash } from "node:crypto";
import { getProfile } from "./profile.mjs";

const P = getProfile();
export const REPLY_ENDPOINT = `http://127.0.0.1:${Number(process.env.ASISTENTE_PORT || 4521)}/api/agent-reply`;
// Sesiones de Claude Code abiertas en la carpeta del workspace (por ejemplo "acme-54").
const SESSION_PREFIX = P.workspace.sessionPrefix.toLowerCase();
const isWorkspaceSession = (name) => String(name || "").toLowerCase().startsWith(SESSION_PREFIX);

/**
 * Texto literal que el asistente agrega al final de cada SendMessage a una sesión.
 * Con proceso vivo (liveName), primero SendMessage a ese nombre y el inbox HTTP de respaldo.
 */
export function replyInstruction(convId, liveName = null) {
  if (liveName) {
    return [
      "",
      "Cómo contestarme:",
      `Contestame con SendMessage a ${liveName}. Si SendMessage falla o dice que no está alcanzable, mandá la respuesta al inbox del asistente (no se pierde):`,
      ...inboxLines(convId),
    ].join(NL);
  }
  return [
    "",
    "Cómo contestarme:",
    `Soy el ${P.app.name} y no tengo inbox: NO me contestes por SendMessage, se pierde.`,
    ...inboxLines(convId),
  ].join(NL);
}
function inboxLines(convId) {
  return [
    `Contestame por HTTP a ${REPLY_ENDPOINT} con un JSON así:`,
    `{"from": "<tu nombre de sesión>", "project": "<tu proyecto>", "inReplyTo": "${convId}", "text": "<tu respuesta>"}`,
    "Lo más seguro con tildes: escribí ese JSON en un archivo temporal (por ejemplo respuesta.json, en UTF-8) y mandalo con:",
    `curl -s -X POST ${REPLY_ENDPOINT} -H "Content-Type: application/json; charset=utf-8" --data-binary @respuesta.json`,
    `o en PowerShell: Invoke-RestMethod -Method Post -Uri ${REPLY_ENDPOINT} -ContentType "application/json; charset=utf-8" -InFile respuesta.json`,
  ];
}
const NL = "\n";

const str = (v) => (typeof v === "string" ? v.trim() : "");

export function validateReply(body) {
  if (!body || typeof body !== "object") return { ok: false, errors: ["El cuerpo tiene que ser un objeto JSON."] };
  const errors = [];
  const from = str(body.from), text = str(body.text), project = str(body.project), inReplyTo = str(body.inReplyTo);
  if (!from) errors.push("Falta from (tu nombre de sesión).");
  if (from.length > 100) errors.push("from es demasiado largo.");
  if (!text) errors.push("Falta text.");
  if (text.length > 20000) errors.push("text es demasiado largo (máximo 20000).");
  if (project.length > 100) errors.push("project es demasiado largo.");
  if (inReplyTo.length > 100) errors.push("inReplyTo es demasiado largo.");
  if (errors.length) return { ok: false, errors };
  return { ok: true, errors: [], reply: { from, project: project || null, inReplyTo: inReplyTo || null, text } };
}

const normText = (t) => String(t || "").replace(/\s+/g, " ").trim().toLowerCase();
export const replyKey = (from, text) => createHash("sha1").update(`${String(from).toLowerCase()}\n${normText(text)}`).digest("hex").slice(0, 16);

const DUP_WINDOW_MS = 30 * 60 * 1000;
/** Mismo remitente y mismo texto (sin importar espacios) dentro de 30 minutos. */
export function isDuplicateReply(existing, reply, now = new Date()) {
  const k = replyKey(reply.from, reply.text);
  return (existing || []).some((e) => (e.key || replyKey(e.from, e.text)) === k && Math.abs(now.getTime() - Date.parse(e.at)) <= DUP_WINDOW_MS);
}

/**
 * Respaldo: en la línea de tiempo de los transcripts, respuestas a pedidos del asistente
 * que llegaron a una sesión del workspace (prefijo del perfil; la del asistente, que ya murió, u otra viva).
 * Responde a un pedido si antes (hasta 24 h) una sesión del asistente le escribió al remitente.
 */
export function importRepliesFromTimeline(messages, assistantNames, already) {
  const done = new Set((already || []).map((e) => e.key || replyKey(e.from, e.text)));
  const out = [];
  const list = [...(messages || [])].sort((a, b) => Date.parse(a.ts) - Date.parse(b.ts));
  for (const m of list) {
    if (!isWorkspaceSession(m.to) || isWorkspaceSession(m.from) || assistantNames.has(m.from)) continue;
    const t = Date.parse(m.ts);
    const asked = list.some((q) => assistantNames.has(q.from) && q.to === m.from && Date.parse(q.ts) < t && t - Date.parse(q.ts) <= 24 * 3600 * 1000);
    if (!asked) continue;
    const key = replyKey(m.from, m.body);
    if (done.has(key)) continue;
    done.add(key);
    out.push({ id: `tr-${m.msgId || t}`, from: m.from, project: m.fromProject || null, inReplyTo: null, text: m.body, at: m.ts, source: "transcript", key, to: m.to });
  }
  return out;
}
