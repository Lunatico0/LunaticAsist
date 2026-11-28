// Skill asistente-reply: el texto fijo de "Cómo contestarme" que antes iba entero al final de
// cada mensaje del asistente a una sesión de proyecto. Se genera de las mismas constantes que
// valida el agent-reply (lib/agentinbox.mjs), así nunca se desfasa de los topes reales, y el server
// la escribe al arrancar en ~/.claude/skills/asistente-reply/SKILL.md (solo si cambió).
// Lo que cambia por mensaje (inReplyTo y la sesión viva) va en el pie corto de replyInstruction.
import { readFile, writeFile, mkdir, rename } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { getProfile } from "./profile.mjs";
import { REPLY_ENDPOINT, REPLY_KINDS, FILES_MAX, TITLE_MAX, DETAIL_MAX, OPTIONS_MAX, LABEL_MAX } from "./agentinbox.mjs";

export const REPLY_SKILL_NAME = "asistente-reply";
export const INREPLYTO_PLACEHOLDER = "<inReplyTo del pie>";

/** Ejemplo con opciones de la skill: pasa validateReply tal cual. */
export function replyExample(inReplyTo = INREPLYTO_PLACEHOLDER) {
  return {
    from: "<tu nombre de sesión>", project: "<tu proyecto>", inReplyTo,
    kind: "decision", title: "¿Mergeo el PR de hoy?", text: "Los tests pasan. Falta tu OK para mergear.",
    options: [
      { label: "Abrir el PR", action: { type: "open", url: "https://github.com/acme/kiosko/pull/12" } },
      { label: "Copiar el OK", action: { type: "copy", text: "OK, mergealo." } },
    ],
  };
}

/** El SKILL.md entero. appName y endpoint salen del perfil y del puerto, salvo que los pasen. */
export function buildReplySkill({ appName = getProfile().app.name, endpoint = REPLY_ENDPOINT } = {}) {
  const minimal = { from: "<tu nombre de sesión>", project: "<tu proyecto>", inReplyTo: INREPLYTO_PLACEHOLDER, text: "<tu respuesta>" };
  const description = `Cómo contestarle al ${appName} (el asistente) cuando te pide algo. Trigger: un mensaje que termina con 'Cómo contestarme: usá la skill asistente-reply', que trae inReplyTo, o que nombra asistente-reply o agent-reply.`;
  return [
    "---",
    `name: ${REPLY_SKILL_NAME}`,
    `description: "${description}"`,
    "---",
    "",
    `# Cómo contestarle al ${appName}`,
    "",
    `<!-- La genera el ${appName} al arrancar (lib/replyskill.mjs). No la edites a mano: se pisa. -->`,
    "",
    "## Lo que viene en el pie del mensaje",
    "",
    "- `inReplyTo: <id>`: el id de la conversación que te hizo el pedido. Copialo tal cual en el JSON.",
    "- `Primero SendMessage a <nombre>`: contestá con SendMessage a ese nombre. Si SendMessage falla o dice que no está alcanzable, mandá la respuesta por HTTP (abajo): no se pierde.",
    "- Si el pie no nombra a nadie para SendMessage: NO contestes por SendMessage, se pierde. Solo HTTP.",
    "",
    "## Por HTTP",
    "",
    `Contestame por HTTP a ${endpoint} con un JSON así:`,
    "",
    "```json",
    JSON.stringify(minimal),
    "```",
    "",
    "Lo más seguro con tildes: escribí ese JSON en un archivo temporal (por ejemplo respuesta.json, en UTF-8) y mandalo con:",
    "",
    "```",
    `curl -s -X POST ${endpoint} -H "Content-Type: application/json; charset=utf-8" --data-binary @respuesta.json`,
    "```",
    "",
    "o en PowerShell:",
    "",
    "```",
    `Invoke-RestMethod -Method Post -Uri ${endpoint} -ContentType "application/json; charset=utf-8" -InFile respuesta.json`,
    "```",
    "",
    "## Archivos y artifacts",
    "",
    `- Si hiciste o cambiaste algo para ver (html, svg, imagen, pdf, md o video), sumá "files": hasta ${FILES_MAX} rutas absolutas, y el usuario lo abre en Vista.`,
    `- Si cambiás un archivo que está enlazado a un artifact (uno que te pedí publicar como artifact), sumalo también en "files": así se vuelve a publicar.`,
    "",
    "## Si necesitás algo del usuario",
    "",
    `Sumá campos opcionales y tu respuesta aparece como tarjeta en "Te necesitan" del ${appName}:`,
    "",
    `- "kind": uno de ${REPLY_KINDS.join(", ")}. question, decision y teams crean tarjeta; info solo informa (salvo que traiga options).`,
    `- "title" (hasta ${TITLE_MAX} caracteres) y "detail" (hasta ${DETAIL_MAX}): resumen y contexto de la tarjeta.`,
    `- "options": hasta ${OPTIONS_MAX} botones, cada uno {"label": "<hasta ${LABEL_MAX} caracteres>", "action": {...}}. "action" lleva "type" y sus campos:`,
    "  - plan.add {date AAAA-MM-DD, text, time? HH:MM}, plan.move {date, id, toDate}, plan.remove {date, id o text}, note.add {text, project?}, note.done {id, done true|false};",
    "  - copy {text} copia el texto; open {url} abre el link; teams-reply {text, url} copia el texto y abre el chat (nunca escribe en Teams). url solo https: o msteams:.",
    "",
    "Ejemplo con opciones:",
    "",
    "```json",
    JSON.stringify(replyExample()),
    "```",
    "",
  ].join("\n");
}

/** Dónde va la skill: CLAUDE_CONFIG_DIR (si está) o ~/.claude, más skills/asistente-reply/SKILL.md. */
export function replySkillFile(env = process.env, home = os.homedir()) {
  const base = (env && env.CLAUDE_CONFIG_DIR) || path.join(home, ".claude");
  return path.join(base, "skills", REPLY_SKILL_NAME, "SKILL.md");
}

/** Escribe la skill solo si cambió. Nunca tira: un error vuelve como { ok: false } y se loguea. */
export async function syncReplySkill({ file = replySkillFile(), content = buildReplySkill(), log = () => {} } = {}) {
  try {
    let prev = null;
    try { prev = await readFile(file, "utf8"); } catch { prev = null; }
    if (prev === content) return { ok: true, changed: false, file };
    await mkdir(path.dirname(file), { recursive: true });
    const tmp = `${file}.tmp`;
    await writeFile(tmp, content, "utf8");
    await rename(tmp, file);
    log(`skill ${REPLY_SKILL_NAME}: ${prev === null ? "creada" : "actualizada"} en ${file}`);
    return { ok: true, changed: true, file };
  } catch (e) {
    log(`skill ${REPLY_SKILL_NAME}: no se pudo escribir en ${file} (${e.message})`);
    return { ok: false, changed: false, file, error: e.message };
  }
}
