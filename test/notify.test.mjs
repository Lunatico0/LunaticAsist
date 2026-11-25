import "./helpers/profile.mjs";
// Los servers de los tests (ASISTENTE_NO_DESKTOP=1, datos temporales) arrancan sin estado de
// cierre y a la hora de cierre disparaban un toast real de Windows en cada corrida.
import { test } from "node:test";
import assert from "node:assert/strict";
import { showToast } from "../lib/notify.mjs";

test("showToast no lanza PowerShell sin escritorio (ASISTENTE_NO_DESKTOP=1)", async () => {
  let calls = 0;
  const exec = (_bin, _args, _opts, cb) => { calls++; cb(null, "", ""); };
  const r = await showToast("Son las 18:00. ¿Cerramos todo?", "x", "", { env: { ASISTENTE_NO_DESKTOP: "1" }, exec, platform: "win32" });
  assert.equal(calls, 0);
  assert.equal(r.ok, false);
  assert.equal(r.skipped, true);
});

test("showToast con escritorio sí lanza PowerShell", async () => {
  let calls = 0;
  const exec = (_bin, _args, _opts, cb) => { calls++; cb(null, "", ""); };
  const r = await showToast("t", "b", "", { env: {}, exec, platform: "win32" });
  assert.equal(calls, 1);
  assert.equal(r.ok, true);
});
