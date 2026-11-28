// Regenera la copia del repo de la skill asistente-reply (skills/asistente-reply/SKILL.md) con el
// perfil de ejemplo y el puerto por defecto. La copia instalada en ~/.claude/skills la escribe el
// server al arrancar, con el perfil real. Uso: node scripts/generar-skill-reply.mjs
import { readFileSync } from "node:fs";
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { EXAMPLE_FILE } from "../lib/profile.mjs";
import { buildReplySkill, REPLY_SKILL_NAME } from "../lib/replyskill.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const example = JSON.parse(readFileSync(EXAMPLE_FILE, "utf8"));
const file = path.join(ROOT, "skills", REPLY_SKILL_NAME, "SKILL.md");
await mkdir(path.dirname(file), { recursive: true });
await writeFile(file, buildReplySkill({ appName: example.app.name, endpoint: "http://127.0.0.1:4521/api/agent-reply" }), "utf8");
console.log(`skill escrita en ${file}`);
