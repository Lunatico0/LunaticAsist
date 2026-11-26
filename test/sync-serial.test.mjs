import "./helpers/profile.mjs";
// El sync guarda inbox.json y calendar.json en la misma cadena que las acciones: una escritura
// de la UI que está en curso no pisa lo que trajo el sync (ni al revés). Data temporal propia.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

const DATA = mkdtempSync(path.join(tmpdir(), "asis-syncserial-"));
process.env.ASISTENTE_DATA = DATA; // antes de importar store.mjs: fija DATA_DIR
const { saveSyncDoc } = await import("../lib/sync.mjs");
const { runSerialized } = await import("../lib/actions-io.mjs");
const { readJson, writeJsonAtomic } = await import("../lib/store.mjs");

const readInbox = () => JSON.parse(readFileSync(path.join(DATA, "inbox.json"), "utf8"));
const teams = (id, status = "pendiente") => ({ id, from: "Ana Gomez", where: "Acme", date: "2026-11-18T12:00:00.000Z", text: `Mensaje ${id}`, status, link: null, draft: "" });

test("saveSyncDoc espera a la escritura en curso y mergea sobre lo que quedó guardado", async () => {
  writeFileSync(path.join(DATA, "inbox.json"), JSON.stringify({
    version: 1, syncedAt: "2026-11-18T10:00:00.000Z", source: "teams",
    items: [{ ...teams("teams-1"), source: "teams" }],
  }));
  let release;
  const gate = new Promise((r) => { release = r; });
  // Una ruta de la UI marca teams-1 como respondido: lee, tarda, guarda.
  const ui = runSerialized(async () => {
    const doc = await readJson("inbox.json");
    await gate;
    doc.items = doc.items.map((i) => (i.id === "teams-1" ? { ...i, status: "respondido" } : i));
    await writeJsonAtomic("inbox.json", doc);
  });
  const sync = saveSyncDoc("inbox", { items: [teams("1"), teams("2")] }, new Date("2026-11-18T15:00:00Z"));
  await new Promise((r) => setTimeout(r, 30));
  release();
  const [, r] = await Promise.all([ui, sync]);
  assert.deepEqual(r, { ok: true, count: 2 });
  const items = readInbox().items.map((i) => [i.id, i.status]);
  assert.deepEqual(items, [["teams-1", "respondido"], ["teams-2", "pendiente"]], "ni el sync pisa lo de la UI ni la UI pisa lo del sync");
});

test("saveSyncDoc con datos inválidos no toca el archivo", async () => {
  writeFileSync(path.join(DATA, "inbox.json"), JSON.stringify({ version: 1, items: [] }));
  const before = readFileSync(path.join(DATA, "inbox.json"), "utf8");
  const r = await saveSyncDoc("inbox", { items: [{ ...teams("3"), text: "" }] }, new Date("2026-11-18T15:00:00Z"));
  assert.equal(r.ok, false);
  assert.ok(r.errors.length > 0);
  assert.equal(readFileSync(path.join(DATA, "inbox.json"), "utf8"), before);
});
