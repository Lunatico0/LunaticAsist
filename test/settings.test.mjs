import "./helpers/profile.mjs";
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

process.env.ASISTENTE_DATA = mkdtempSync(path.join(tmpdir(), "asis-set-"));
const { saveSettings, getSettings } = await import("../lib/store.mjs");

test("saveSettings guarda la lista de grupos importantes limpia", async () => {
  const r = await saveSettings({ importantGroups: [" Kiosko ", "kiosko", "QA Acme"] });
  assert.equal(r.ok, true, r.errors.join(" "));
  assert.deepEqual((await getSettings()).importantGroups, [{ name: "Kiosko", match: "exacta" }, { name: "QA Acme", match: "exacta" }]);
  assert.equal((await saveSettings({ importantGroups: [{ name: "QA", match: "contiene" }] })).ok, true);
  assert.deepEqual((await getSettings()).importantGroups, [{ name: "QA", match: "contiene" }]);
  assert.equal((await saveSettings({ importantGroups: "Kiosko" })).ok, false);
});

test("saveSettings valida el tope diario (0 a 200, entero)", async () => {
  assert.equal((await saveSettings({ fullReadDailyMax: 5 })).ok, true);
  assert.equal((await getSettings()).fullReadDailyMax, 5);
  assert.equal((await saveSettings({ fullReadDailyMax: 0 })).ok, true, "0 apaga los pedidos");
  assert.equal((await saveSettings({ fullReadDailyMax: -1 })).ok, false);
  assert.equal((await saveSettings({ fullReadDailyMax: 500 })).ok, false);
  assert.equal((await saveSettings({ fullReadDailyMax: "x" })).ok, false);
});

test("saveSettings guarda las personas importantes", async () => {
  assert.equal((await saveSettings({ importantPeople: ["JD Kim", " jd kim ", "Sofia Ruiz"] })).ok, true);
  assert.deepEqual((await getSettings()).importantPeople, ["JD Kim", "Sofia Ruiz"]);
  assert.equal((await saveSettings({ importantPeople: "JD" })).ok, false);
});

test("getSettings migra los ajustes viejos (JD de grupos a personas)", async () => {
  const { writeJsonAtomic } = await import("../lib/store.mjs");
  await writeJsonAtomic("settings.json", { importantGroups: ["Kiosko Testing", "Kiosko", "JD"] });
  const s = await getSettings();
  assert.deepEqual(s.importantGroups, [{ name: "Kiosko Testing", match: "exacta" }, { name: "Kiosko", match: "exacta" }]);
  assert.deepEqual(s.importantPeople, ["JD Kim", "JD"]);
});

test("saveSettings: anticipación de preparación (0 a 1440) y switch del widget", async () => {
  assert.equal((await saveSettings({ prepLeadMinutes: 90, widget: false })).ok, true);
  const s = await getSettings();
  assert.equal(s.prepLeadMinutes, 90);
  assert.equal(s.widget, false);
  assert.equal((await saveSettings({ prepLeadMinutes: -1 })).ok, false);
  assert.equal((await saveSettings({ prepLeadMinutes: 2000 })).ok, false);
});

test("widgetSound: prendido por defecto y se guarda como switch", async () => {
  assert.equal((await getSettings()).widgetSound, true);
  assert.equal((await saveSettings({ widgetSound: false })).ok, true);
  assert.equal((await getSettings()).widgetSound, false);
  assert.equal((await saveSettings({ widgetSound: true })).ok, true);
  assert.equal((await getSettings()).widgetSound, true);
});
