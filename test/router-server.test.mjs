import "./helpers/profile.mjs";
// /estado, una despedida y un comando de terminal se contestan en el server: nunca llaman a
// claude, no tocan el proceso vivo y no abren ventanas (server de test). Un mensaje común sí
// intenta claude: es el control de que la detección por el log funciona.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

async function sendSse(base, convId, text) {
  const res = await fetch(`${base}/api/chat/${convId}/send`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ text, from: "app" }) });
  assert.equal(res.status, 200, await res.clone().text());
  const events = (await res.text()).split("\n\n").filter((b) => b.startsWith("data: ")).map((b) => JSON.parse(b.slice(6)));
  return events;
}

test("server: /estado, despedida y /login no llaman a claude ni cierran el vivo", { timeout: 40000 }, async () => {
  const port = 4592;
  const data = mkdtempSync(path.join(tmpdir(), "asis-router-"));
  writeFileSync(path.join(data, "settings.json"), JSON.stringify({ active: true, workdays: [0, 1, 2, 3, 4, 5, 6], autoWakeDailyMax: 7 }));
  const server = spawn(process.execPath, [path.join(ROOT, "server.mjs")], {
    env: { ...process.env, ASISTENTE_PORT: String(port), ASISTENTE_DATA: data, ASISTENTE_NO_DESKTOP: "1" }, stdio: ["ignore", "pipe", "pipe"], windowsHide: true,
  });
  let out = "";
  server.stdout.on("data", (c) => { out += c; });
  server.stderr.on("data", (c) => { out += c; });
  try {
    const base = `http://127.0.0.1:${port}`;
    for (let i = 0; i < 40; i++) { try { if ((await fetch(`${base}/api/health`)).ok) break; } catch { /* arranca */ } await new Promise((r) => setTimeout(r, 150)); }
    const conv = await (await fetch(`${base}/api/chat/new`, { method: "POST" })).json();

    const est = await sendSse(base, conv.id, "/estado");
    const estDone = est.find((e) => e.type === "done");
    assert.ok(estDone, JSON.stringify(est));
    assert.equal(est.find((e) => e.type === "start").provider, "local");
    assert.equal(estDone.message.local, true);
    assert.match(estDone.message.content, /0 de 7/);

    const bye = (await sendSse(base, conv.id, "Chau!")).find((e) => e.type === "done");
    assert.equal(bye.message.local, true);
    assert.ok(bye.message.content.length > 0);

    const term = (await sendSse(base, conv.id, "/login")).find((e) => e.type === "done");
    assert.equal(term.message.content, "Abrí una terminal con `/login`. Lo que cambies ahí (login, permisos) lo toma el chat cuando se reinicia el vivo.");

    const saved = await (await fetch(`${base}/api/chat/${conv.id}`)).json();
    const msgs = (saved.conversation || saved).messages;
    assert.deepEqual(msgs.map((m) => [m.role, m.content.slice(0, 7)]).slice(0, 2), [["user", "/estado"], ["assistant", estDone.message.content.slice(0, 7)]]);
    assert.equal(msgs.length, 6);

    await new Promise((r) => setTimeout(r, 300));
    assert.doesNotMatch(out, /claude: bloqueado/, out);
    assert.doesNotMatch(out, /vivo: cerrado/, out);
    assert.match(out, /terminal: server de test/, "no abrió ventana");

    // Control: un mensaje común sí intenta claude (bloqueado en el server de test).
    await sendSse(base, conv.id, "hola");
    await new Promise((r) => setTimeout(r, 300));
    assert.match(out, /claude: bloqueado/, out);
  } finally {
    server.kill();
  }
});
