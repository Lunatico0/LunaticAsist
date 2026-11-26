// Inbox durable para las respuestas de las sesiones de proyecto.
// El chat del asistente es "claude -p --resume": cada turno es un proceso corto que muere
// después de hacer SendMessage, así que las respuestas por SendMessage se pierden (o caen
// en otra sesión del workspace). Por eso el asistente les pide que contesten por HTTP a
// este server, que las guarda y las suma a la conversación que hizo el pedido.
import { createHash } from "node:crypto";
import { getProfile } from "./profile.mjs";
import { validateAction } from "./actions.mjs";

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
    `Si hiciste o cambiaste algo para ver (html, svg, imagen, pdf, md o video), sumá "files": hasta ${FILES_MAX} rutas absolutas, y el usuario lo abre en Vista.`,
    `Si cambiás un archivo que está enlazado a un artifact (uno que te pedí publicar como artifact), sumalo también en "files": así se vuelve a publicar.`,
    ...queueLines(convId),
  ];
}
/** Campos opcionales de la cola "Te necesitan": salen de validateQueueFields y validateOptionAction. */
function queueLines(convId) {
  const example = {
    from: "<tu nombre de sesión>", project: "<tu proyecto>", inReplyTo: convId,
    kind: "decision", title: "¿Mergeo el PR de hoy?", text: "Los tests pasan. Falta tu OK para mergear.",
    options: [
      { label: "Abrir el PR", action: { type: "open", url: "https://github.com/acme/kiosko/pull/12" } },
      { label: "Copiar el OK", action: { type: "copy", text: "OK, mergealo." } },
    ],
  };
  return [
    `Si necesitás algo del usuario, sumá campos opcionales y tu respuesta aparece como tarjeta en "Te necesitan" del ${P.app.name}:`,
    `- "kind": uno de ${REPLY_KINDS.join(", ")}. question, decision y teams crean tarjeta; info solo informa (salvo que traiga options).`,
    `- "title" (hasta ${TITLE_MAX} caracteres) y "detail" (hasta ${DETAIL_MAX}): resumen y contexto de la tarjeta.`,
    `- "options": hasta ${OPTIONS_MAX} botones, cada uno {"label": "<hasta ${LABEL_MAX} caracteres>", "action": {...}}. "action" lleva "type" y sus campos:`,
    `  plan.add {date AAAA-MM-DD, text, time? HH:MM}, plan.move {date, id, toDate}, plan.remove {date, id o text}, note.add {text, project?}, note.done {id, done true|false};`,
    `  copy {text} copia el texto; open {url} abre el link; teams-reply {text, url} copia el texto y abre el chat (nunca escribe en Teams). url solo https: o msteams:.`,
    `Ejemplo con opciones: ${JSON.stringify(example)}`,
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
  const q = validateQueueFields(body);
  errors.push(...q.errors);
  const fv = validateFiles(body.files);
  errors.push(...fv.errors);
  const av = validateArtifact(body.artifact);
  errors.push(...av.errors);
  if (errors.length) return { ok: false, errors };
  return { ok: true, errors: [], reply: { from, project: project || null, inReplyTo: inReplyTo || null, text, ...q.fields, ...(fv.files ? { files: fv.files } : {}), ...(av.artifact ? { artifact: av.artifact } : {}) } };
}

// ---------- files: lo que la sesión quiere que el usuario vea en Vista (6.1) ----------
// Acá solo la forma; que el archivo exista, esté en las raíces y sea de un tipo visible lo
// decide Vista al listarlo (lib/view.mjs), así una ruta mala no tumba la respuesta.
export const FILES_MAX = 10;
const FILE_PATH_MAX = 500;
function validateFiles(files) {
  if (files === undefined || files === null) return { errors: [], files: null };
  if (!Array.isArray(files)) return { errors: ["files es una lista de rutas absolutas."], files: null };
  if (files.length > FILES_MAX) return { errors: [`files: a lo sumo ${FILES_MAX}.`], files: null };
  const errors = [], out = [], seen = new Set();
  files.forEach((f, i) => {
    const w = `files[${i}]`;
    if (typeof f !== "string" || !f.trim()) { errors.push(`${w}: falta la ruta.`); return; }
    const p = f.trim();
    if (p.length > FILE_PATH_MAX) { errors.push(`${w}: ruta demasiado larga (máximo ${FILE_PATH_MAX}).`); return; }
    if (/[\x00-\x1f]/.test(p)) { errors.push(`${w}: la ruta tiene caracteres de control.`); return; }
    if (/^[\\/]{2}/.test(p)) { errors.push(`${w}: rutas de red (UNC) no.`); return; }
    if (!/^[a-zA-Z]:[\\/]/.test(p)) { errors.push(`${w}: tiene que ser una ruta absoluta (C:\\...).`); return; }
    const k = p.toLowerCase();
    if (!seen.has(k)) { seen.add(k); out.push(p); }
  });
  return { errors, files: errors.length ? null : out };
}

// ---------- artifact: la respuesta a un pedido de publicar (6.2, lib/artifacts.mjs) ----------
export const ARTIFACT_REPLY_STATUSES = ["published", "conflict", "error"];
function validateArtifact(a) {
  if (a === undefined || a === null) return { errors: [], artifact: null };
  if (!isObj(a)) return { errors: ["artifact es un objeto {path, url, status, detail}."], artifact: null };
  const errors = [];
  const p = typeof a.path === "string" ? a.path.trim() : "";
  if (!p || p.length > FILE_PATH_MAX || /[\x00-\x1f]/.test(p) || /^[\\/]{2}/.test(p) || !/^[a-zA-Z]:[\\/]/.test(p)) errors.push("artifact.path tiene que ser la ruta absoluta del archivo (C:\\...).");
  const hasUrl = typeof a.url === "string" && a.url.trim() !== "";
  let url = null;
  if (hasUrl) {
    try { if (a.url.trim().length <= URL_MAX && new URL(a.url.trim()).protocol === "https:") url = a.url.trim(); } catch { url = null; }
    if (!url) errors.push("artifact.url tiene que ser https.");
  } else if (a.url !== undefined && a.url !== null && a.url !== "") errors.push("artifact.url tiene que ser https.");
  if (!ARTIFACT_REPLY_STATUSES.includes(a.status)) errors.push(`artifact.status inválido: ${a.status} (va uno de ${ARTIFACT_REPLY_STATUSES.join(", ")}).`);
  else if (a.status === "published" && !hasUrl) errors.push("artifact.url: falta la url del artifact publicado.");
  let detail = null;
  if (a.detail !== undefined && a.detail !== null) {
    if (typeof a.detail !== "string") errors.push("artifact.detail es texto.");
    else if (a.detail.trim().length > DETAIL_MAX) errors.push(`artifact.detail es demasiado largo (máximo ${DETAIL_MAX}).`);
    else detail = a.detail.trim() || null;
  }
  return { errors, artifact: errors.length ? null : { path: p, url, status: a.status, detail } };
}

// ---------- campos de la cola "Te necesitan" (opcionales en agent-reply) ----------
// kind "cold" no viene de las sesiones: lo crea el server cuando la conversación está fría.
export const REPLY_KINDS = ["question", "decision", "info", "teams"];
// Acciones locales que puede llevar una opción: las del chat, mismo formato que applyAction.
export const LOCAL_OPTION_TYPES = ["plan.add", "plan.move", "plan.remove", "note.add", "note.done"];
// Acciones de UI: las hace el cliente. teams-reply copia el texto y abre el link, nunca escribe en Teams.
export const UI_OPTION_TYPES = ["copy", "open", "teams-reply"];
export const OPTIONS_MAX = 4;
export const TITLE_MAX = 200;
export const DETAIL_MAX = 4000;
const LABEL_MAX = 60;
const URL_MAX = 2000;
const isObj = (v) => v !== null && typeof v === "object" && !Array.isArray(v);
const hasText = (v) => typeof v === "string" && v.trim().length > 0;

/** Solo https: o msteams: (links de Teams); nada de http, file, javascript, etc. */
function safeUrl(u) {
  if (!hasText(u) || u.length > URL_MAX) return false;
  try { return ["https:", "msteams:"].includes(new URL(u.trim()).protocol); } catch { return false; }
}

// Campos propios de cada acción local (más "type"): lo demás que mande el agente no se guarda.
const LOCAL_ACTION_FIELDS = {
  "plan.add": ["date", "time", "text", "meeting", "leadMin"],
  "plan.move": ["date", "id", "toDate", "time"],
  "plan.remove": ["date", "id", "text"],
  "note.add": ["text", "project"],
  "note.done": ["id", "done"],
};

/** Errores de la acción de una opción (w: prefijo del mensaje). Devuelve { errors, action } con la acción limpia. */
export function validateOptionAction(a, w = "La opción") {
  if (!isObj(a)) return { errors: [`${w}: falta action (un objeto con type).`], action: null };
  if (LOCAL_OPTION_TYPES.includes(a.type)) {
    const v = validateAction(a);
    const action = { type: a.type };
    for (const k of LOCAL_ACTION_FIELDS[a.type] || []) if (k in a) action[k] = a[k];
    return { errors: v.errors.map((e) => `${w}: ${e}`), action };
  }
  if (!UI_OPTION_TYPES.includes(a.type)) return { errors: [`${w}: la acción ${a.type} no se permite en la cola.`], action: null };
  const errors = [];
  const needText = a.type === "copy" || a.type === "teams-reply";
  const needUrl = a.type === "open" || a.type === "teams-reply";
  if (needText && !hasText(a.text)) errors.push(`${w}: ${a.type} necesita text.`);
  else if (needText && a.text.length > 20000) errors.push(`${w}: ${a.type}: text demasiado largo (máximo 20000).`);
  if (needUrl && !safeUrl(a.url)) errors.push(`${w}: ${a.type}: url tiene que ser https o msteams:.`);
  const action = { type: a.type };
  if (needText) action.text = a.text;
  if (needUrl) action.url = typeof a.url === "string" ? a.url.trim() : a.url;
  return { errors, action };
}

/**
 * kind, title, detail y options de un agent-reply (todos opcionales). kinds: los permitidos
 * (la cola suma "cold"). fields lleva solo los que vinieron, así un body viejo queda igual.
 */
export function validateQueueFields(body, kinds = REPLY_KINDS) {
  const errors = [], fields = {};
  if (body.kind !== undefined && body.kind !== null) {
    if (!kinds.includes(body.kind)) errors.push(`kind inválido: ${body.kind} (va uno de ${kinds.join(", ")}).`);
    else fields.kind = body.kind;
  }
  for (const [k, max] of [["title", TITLE_MAX], ["detail", DETAIL_MAX]]) {
    const v = body[k];
    if (v === undefined || v === null) continue;
    if (typeof v !== "string") errors.push(`${k} es texto.`);
    else if (v.trim().length > max) errors.push(`${k} es demasiado largo (máximo ${max}).`);
    else if (v.trim()) fields[k] = v.trim();
  }
  if (body.options !== undefined && body.options !== null) {
    if (!Array.isArray(body.options)) errors.push("options es una lista de {label, action}.");
    else if (body.options.length > OPTIONS_MAX) errors.push(`options: a lo sumo ${OPTIONS_MAX}.`);
    else {
      fields.options = body.options.map((o, i) => {
        const w = `Opción ${i + 1}`;
        if (!isObj(o)) { errors.push(`${w}: no es un objeto {label, action}.`); return null; }
        if (!hasText(o.label)) errors.push(`${w}: falta label.`);
        else if (o.label.trim().length > LABEL_MAX) errors.push(`${w}: label demasiado largo (máximo ${LABEL_MAX}).`);
        const v = validateOptionAction(o.action, w);
        errors.push(...v.errors);
        return { label: hasText(o.label) ? o.label.trim() : "", action: v.action };
      });
    }
  }
  return { errors, fields };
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
