import "./helpers/profile.mjs";
// B4: una opción teams-reply puede traer el mail de la persona para abrir Teams con el borrador.
import { test } from "node:test";
import assert from "node:assert/strict";
import { validateOptionAction } from "../lib/agentinbox.mjs";

const base = { type: "teams-reply", text: "Hola", url: "https://teams.microsoft.com/l/chat/0/0" };

test("teams-reply conserva un mail válido", () => {
  const r = validateOptionAction({ ...base, email: " ana@acme.example " });
  assert.deepEqual(r.errors, []);
  assert.equal(r.action.email, "ana@acme.example");
});

test("teams-reply descarta un mail inválido sin error, y otros tipos no llevan mail", () => {
  const bad = validateOptionAction({ ...base, email: "no es mail" });
  assert.deepEqual(bad.errors, []);
  assert.equal("email" in bad.action, false);
  const copy = validateOptionAction({ type: "copy", text: "x", email: "ana@acme.example" });
  assert.equal("email" in copy.action, false);
});
