import "./helpers/profile.mjs";
// 2.2 y 2.5 al guardar: el sync de mail escribe sus mails en inbox.json (sin tocar Teams), las
// tareas de Planner en planner.json sin repetir, y los mails nuevos en people.json. Data temporal.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, readFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

const DATA = mkdtempSync(path.join(tmpdir(), "asis-mailserial-"));
process.env.ASISTENTE_DATA = DATA; // antes de importar store.mjs: fija DATA_DIR
const { saveSyncDoc } = await import("../lib/sync.mjs");

const read = (name) => (existsSync(path.join(DATA, name)) ? JSON.parse(readFileSync(path.join(DATA, name), "utf8")) : null);
const at = "2026-11-18T13:00:00.000Z";
const mail = (id, o = {}) => ({ id, from: "Beto Ruiz", email: "beto@acme.example", subject: "Demo", date: at, text: "¿Venís a la demo?", link: null, draft: "Sí, voy", direct: true, asksReply: true, replied: false, ...o });
const plannerMail = (id) => mail(id, {
  from: "Microsoft Planner", email: "noreply@planner.office365.com", subject: "Te asignaron una tarea", direct: false, asksReply: false, planner: true,
  task: { title: "Armar la demo", plan: "Lanzamiento", due: "2026-11-20", link: "https://planner.cloud.microsoft/webui/plan/abc/view/board/task/TaskAAA111" },
});

test("saveSyncDoc mail: importantes al inbox, descartados afuera, Planner a planner.json sin repetir", async () => {
  writeFileSync(path.join(DATA, "settings.json"), JSON.stringify({ importantPeople: ["Ana Torres"] }));
  writeFileSync(path.join(DATA, "inbox.json"), JSON.stringify({ version: 1, items: [
    { id: "teams-1", from: "Ana", where: "Acme", date: at, text: "hola", status: "pendiente", source: "teams" },
  ] }));
  const r = await saveSyncDoc("mail", { mails: [
    mail("m1"),
    mail("m2", { from: "Ana Torres", email: "ana@acme.example", direct: false, asksReply: false }),
    mail("m3", { from: "Boletín Acme", email: "news@acme.example", direct: false, asksReply: false }),
    plannerMail("p1"),
    plannerMail("p2"),
  ] }, new Date("2026-11-18T15:00:00Z"));
  assert.deepEqual(r, { ok: true, count: 2 });
  const ids = read("inbox.json").items.map((i) => i.id).sort();
  assert.deepEqual(ids, ["mail-m1", "mail-m2", "teams-1"], "el boletín y Planner no van al inbox; Teams queda");
  const planner = read("planner.json");
  assert.equal(planner.items.length, 1, "la misma tarea en dos mails: una sola");
  assert.equal(planner.items[0].key, "task:TaskAAA111");
  assert.equal(planner.items[0].queueId, null);
  assert.equal(read("people.json").people["ana torres"], "ana@acme.example");

  // Otra corrida con la misma tarea: sigue siendo una.
  const again = await saveSyncDoc("mail", { mails: [plannerMail("p3")] }, new Date("2026-11-18T17:00:00Z"));
  assert.equal(again.ok, true);
  assert.equal(read("planner.json").items.length, 1);
  assert.deepEqual(read("inbox.json").items.map((i) => i.id), ["teams-1"], "los mails que ya no vienen se van; Teams queda");
});

test("saveSyncDoc mail: datos inválidos no tocan el inbox", async () => {
  writeFileSync(path.join(DATA, "inbox.json"), JSON.stringify({ version: 1, items: [] }));
  const before = readFileSync(path.join(DATA, "inbox.json"), "utf8");
  const r = await saveSyncDoc("mail", { mails: [mail("m1", { text: "", subject: "" })] }, new Date("2026-11-18T15:00:00Z"));
  assert.equal(r.ok, false);
  assert.equal(readFileSync(path.join(DATA, "inbox.json"), "utf8"), before);
});
