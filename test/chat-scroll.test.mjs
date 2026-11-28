import "./helpers/profile.mjs";
// Autoscroll del chat: la decisión pura (chatScrollPlan) vive en public/app.js, que no se puede
// importar en Node (toca el DOM al cargar). Se toma el texto de la función y se evalúa sola.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const src = readFileSync(path.join(ROOT, "public", "app.js"), "utf8");

function load() {
  const start = src.indexOf("function chatScrollPlan(");
  assert.ok(start >= 0, "public/app.js tiene chatScrollPlan");
  // El checkout en Windows trae public/app.js con CRLF (core.autocrlf): el cierre puede ser \n}\n o \r\n}\r\n.
  const close = /\r?\n}\r?\n/g;
  close.lastIndex = start;
  const m = close.exec(src);
  assert.ok(m, "chatScrollPlan tiene su llave de cierre");
  return new Function(`${src.slice(start, m.index + m[0].length)}; return chatScrollPlan;`)();
}

test("chatScrollPlan: al fondo si estabas cerca, si se fuerza, si no había chat o si cambió la conversación", () => {
  const plan = load();
  const near = { top: 900, near: true, convId: "c1", count: 4 };
  assert.equal(plan(near, { convId: "c1", count: 5, force: false }).bottom, true, "cerca del fondo");
  const far = { top: 120, near: false, convId: "c1", count: 4 };
  assert.equal(plan(far, { convId: "c1", count: 5, force: true }).bottom, true, "mandaste vos o abriste la conversación");
  assert.equal(plan(null, { convId: "c1", count: 5, force: false }).bottom, true, "recién entrás al chat");
  assert.equal(plan(far, { convId: "c2", count: 1, force: false }).bottom, true, "cambiaste de conversación");
  for (const r of [plan(near, { convId: "c1", count: 5 }), plan(null, { convId: "c1", count: 5 })]) assert.equal(r.added, 0);
});

test("chatScrollPlan: si subiste a leer, te deja donde estabas y cuenta los mensajes nuevos", () => {
  const plan = load();
  const far = { top: 120, near: false, convId: "c1", count: 4 };
  assert.deepEqual(plan(far, { convId: "c1", count: 6, force: false }), { bottom: false, top: 120, added: 2 });
  assert.deepEqual(plan(far, { convId: "c1", count: 4, force: false }), { bottom: false, top: 120, added: 0 }, "redibujo sin mensajes nuevos");
  assert.equal(plan(far, { convId: "c1", count: 3, force: false }).added, 0, "nunca negativo");
});

test("el umbral de cerca del fondo es 160 px y lo usan el redibujo y el streaming", () => {
  assert.match(src, /const NEAR_BOTTOM = 160;/);
  assert.ok(!/scrollHeight - msgs\.scrollTop - msgs\.clientHeight < 160/.test(src), "el streaming usa isNearBottom, no su propia cuenta");
  assert.match(src, /if \(isNearBottom\(msgs\)\) msgs\.scrollTop = msgs\.scrollHeight/);
});
