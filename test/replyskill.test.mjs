import "./helpers/profile.mjs";
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, writeFile, mkdir, rm } from "node:fs/promises";
import { readFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { REPLY_ENDPOINT, validateReply, REPLY_KINDS, LOCAL_OPTION_TYPES, UI_OPTION_TYPES, OPTIONS_MAX, TITLE_MAX, DETAIL_MAX, FILES_MAX, LABEL_MAX } from "../lib/agentinbox.mjs";
import { buildReplySkill, replyExample, replySkillFile, syncReplySkill, REPLY_SKILL_NAME, INREPLYTO_PLACEHOLDER } from "../lib/replyskill.mjs";
import { getProfile, EXAMPLE_FILE } from "../lib/profile.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

test("buildReplySkill: frontmatter con name y description con los triggers", () => {
  const t = buildReplySkill();
  assert.equal(REPLY_SKILL_NAME, "asistente-reply");
  const fm = t.match(/^---\n([\s\S]*?)\n---\n/);
  assert.ok(fm, "frontmatter al principio");
  assert.match(fm[1], /^name: asistente-reply$/m);
  const desc = fm[1].split("\n").find((l) => l.startsWith("description: "));
  assert.ok(desc, "description en una línea");
  for (const trig of ["Cómo contestarme", "asistente-reply", "inReplyTo", "agent-reply"]) assert.ok(desc.includes(trig), trig);
  assert.match(desc, /^description: ".*"$/, "entre comillas, así los dos puntos no rompen el YAML");
  assert.equal(desc.slice(14, -1).includes('"'), false, "sin comillas dobles adentro");
});

test("buildReplySkill: todo el texto fijo con los topes reales, sin id ni sesión fijos", () => {
  const t = buildReplySkill();
  assert.ok(t.includes(REPLY_ENDPOINT));
  assert.ok(t.includes(getProfile().app.name), "el nombre de la app del perfil");
  for (const s of ["curl -s -X POST", "Invoke-RestMethod", "respuesta.json", "UTF-8", "Vista", "enlazado", "artifact", "Te necesitan", "msteams:", "https"]) assert.ok(t.includes(s), s);
  for (const f of ["from", "project", "inReplyTo", "text", "files", "kind", "title", "detail", "options", "label", "action"]) assert.match(t, new RegExp(`"${f}"`), f);
  assert.ok(t.includes(`hasta ${FILES_MAX} rutas`), "tope de files");
  assert.ok(t.includes(`hasta ${TITLE_MAX} caracteres`), "tope de title");
  assert.ok(t.includes(`hasta ${DETAIL_MAX}`), "tope de detail");
  assert.ok(t.includes(`hasta ${OPTIONS_MAX} botones`), "tope de options");
  assert.ok(t.includes(`hasta ${LABEL_MAX} caracteres`), "tope de label");
  for (const k of REPLY_KINDS) assert.ok(t.includes(k), `kind ${k}`);
  assert.doesNotMatch(t, /"cold"/);
  for (const a of [...LOCAL_OPTION_TYPES, ...UI_OPTION_TYPES]) assert.ok(t.includes(a), `acción ${a}`);
  // El id y el nombre de la sesión viva vienen en el pie de cada mensaje.
  assert.ok(t.includes(INREPLYTO_PLACEHOLDER));
  assert.match(t, /pie/);
  assert.doesNotMatch(t, /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/, "sin uuid fijo");
  assert.doesNotMatch(t, /asistente-[0-9a-f]{4}\b/, "sin nombre de sesión viva fijo");
  assert.doesNotMatch(t, /[\u2013\u2014]/);
});

test("buildReplySkill: el ejemplo con opciones está en la skill y pasa validateReply", () => {
  const ex = replyExample();
  const v = validateReply(ex);
  assert.equal(v.ok, true, v.errors.join(" "));
  assert.ok(v.reply.kind && v.reply.title && v.reply.options.length >= 2);
  assert.equal(ex.inReplyTo, INREPLYTO_PLACEHOLDER);
  const t = buildReplySkill();
  const line = t.split("\n").find((l) => l.startsWith('{"from"') && l.includes('"options"'));
  assert.ok(line, "el ejemplo está en la skill");
  assert.deepEqual(JSON.parse(line), ex);
  // También el JSON mínimo de la skill es válido.
  const min = t.split("\n").find((l) => l.startsWith('{"from"') && !l.includes('"options"'));
  assert.ok(min, "el JSON mínimo está en la skill");
  assert.equal(validateReply(JSON.parse(min)).ok, true);
});

test("buildReplySkill: usa el nombre de la app y el endpoint que le pasan", () => {
  const t = buildReplySkill({ appName: "Otra App", endpoint: "http://127.0.0.1:9999/api/agent-reply" });
  assert.ok(t.includes("Otra App"));
  assert.ok(t.includes("http://127.0.0.1:9999/api/agent-reply"));
  assert.ok(!t.includes(REPLY_ENDPOINT));
});

test("la copia del repo (skills/asistente-reply/SKILL.md) es la generada con el perfil de ejemplo", () => {
  const example = JSON.parse(readFileSync(EXAMPLE_FILE, "utf8"));
  const want = buildReplySkill({ appName: example.app.name, endpoint: "http://127.0.0.1:4521/api/agent-reply" });
  const have = readFileSync(path.join(ROOT, "skills", "asistente-reply", "SKILL.md"), "utf8").replace(/\r\n/g, "\n");
  assert.equal(have, want, "regenerala con: node scripts/generar-skill-reply.mjs");
});

test("replySkillFile: CLAUDE_CONFIG_DIR o ~/.claude, en skills/asistente-reply/SKILL.md", () => {
  assert.equal(replySkillFile({}, "/home/u"), path.join("/home/u", ".claude", "skills", "asistente-reply", "SKILL.md"));
  assert.equal(replySkillFile({ CLAUDE_CONFIG_DIR: "/cfg" }, "/home/u"), path.join("/cfg", "skills", "asistente-reply", "SKILL.md"));
});

test("syncReplySkill: crea, no reescribe si no cambió, actualiza si cambió, y no rompe si falla", async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "replyskill-"));
  try {
    const file = path.join(dir, "skills", "asistente-reply", "SKILL.md");
    const logs = [];
    const log = (m) => logs.push(m);
    const a = await syncReplySkill({ file, content: "uno\n", log });
    assert.deepEqual({ ok: a.ok, changed: a.changed }, { ok: true, changed: true });
    assert.equal(await readFile(file, "utf8"), "uno\n");
    assert.match(logs.at(-1), /creada/);
    const b = await syncReplySkill({ file, content: "uno\n", log });
    assert.deepEqual({ ok: b.ok, changed: b.changed }, { ok: true, changed: false });
    assert.equal(logs.length, 1, "sin cambios no loguea");
    const c = await syncReplySkill({ file, content: "dos\n", log });
    assert.deepEqual({ ok: c.ok, changed: c.changed }, { ok: true, changed: true });
    assert.equal(await readFile(file, "utf8"), "dos\n");
    assert.match(logs.at(-1), /actualizada/);
    // Falla: la carpeta destino es un archivo.
    const blocker = path.join(dir, "bloqueo");
    await writeFile(blocker, "x");
    const d = await syncReplySkill({ file: path.join(blocker, "SKILL.md"), content: "tres\n", log });
    assert.equal(d.ok, false);
    assert.equal(d.changed, false);
    assert.match(logs.at(-1), /no se pudo/);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("syncReplySkill: por defecto escribe buildReplySkill() en replySkillFile()", async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "replyskill-"));
  const prev = process.env.CLAUDE_CONFIG_DIR;
  try {
    process.env.CLAUDE_CONFIG_DIR = dir;
    const r = await syncReplySkill();
    assert.equal(r.ok, true);
    assert.equal(r.file, path.join(dir, "skills", "asistente-reply", "SKILL.md"));
    assert.equal(await readFile(r.file, "utf8"), buildReplySkill());
  } finally {
    if (prev === undefined) delete process.env.CLAUDE_CONFIG_DIR; else process.env.CLAUDE_CONFIG_DIR = prev;
    await rm(dir, { recursive: true, force: true });
  }
});
