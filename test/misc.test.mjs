import "./helpers/profile.mjs";
import { test } from "node:test";
import assert from "node:assert/strict";
import { renderMarkdown } from "../public/md.js";
import { parseSseLines, buildContextPrompt } from "../lib/openai.mjs";
import { toastScript } from "../lib/notify.mjs";

test("renderMarkdown escapa HTML y arma negrita, código, listas y links", () => {
  const html = renderMarkdown("**Hola** <script>x</script>\n\n- uno\n- `dos`\n\n[link](https://teams.microsoft.com/x)");
  assert.match(html, /<strong>Hola<\/strong>/);
  assert.doesNotMatch(html, /<script>/);
  assert.match(html, /&lt;script&gt;/);
  assert.match(html, /<ul><li>uno<\/li><li><code>dos<\/code><\/li><\/ul>/);
  assert.match(html, /<a href="https:\/\/teams\.microsoft\.com\/x" target="_blank" rel="noopener noreferrer">link<\/a>/);
});

test("renderMarkdown no deja pasar links javascript:", () => {
  assert.doesNotMatch(renderMarkdown("[x](javascript:alert(1))"), /href="javascript/);
});

test("renderMarkdown escapa la comilla simple, igual que el esc de la UI", () => {
  const html = renderMarkdown("O'Brien [x](https://acme.example.com/a'b)");
  assert.doesNotMatch(html, /'/);
  assert.match(html, /O&#39;Brien/);
  assert.match(html, /href="https:\/\/acme\.example\.com\/a&#39;b"/);
});

test("renderMarkdown: bloques de código, títulos y tablas simples", () => {
  const html = renderMarkdown("## Plan\n\n```\nlínea <1>\n```\n\n| a | b |\n|---|---|\n| 1 | 2 |");
  assert.match(html, /<h3>Plan<\/h3>/);
  assert.match(html, /<pre><code>línea &lt;1&gt;<\/code><\/pre>/);
  assert.match(html, /<table><thead><tr><th>a<\/th><th>b<\/th><\/tr><\/thead><tbody><tr><td>1<\/td><td>2<\/td><\/tr><\/tbody><\/table>/);
});

test("parseSseLines saca los deltas de un stream estilo OpenAI y guarda el resto", () => {
  const chunk = 'data: {"choices":[{"delta":{"content":"Ho"}}]}\n\ndata: {"choices":[{"delta":{"content":"la"}}]}\n\ndata: [DONE]\n\ndata: {"cho';
  const r = parseSseLines(chunk);
  assert.deepEqual(r.deltas, ["Ho", "la"]);
  assert.equal(r.done, true);
  assert.equal(r.rest, 'data: {"cho');
});

test("buildContextPrompt mete plan, reuniones de hoy e inbox en hora Argentina", () => {
  const p = buildContextPrompt({
    now: new Date("2026-11-18T12:00:00Z"),
    plan: { version: 1, days: { "2026-11-18": [{ id: "1", time: "08:00", text: "Deploy de service", done: true }] } },
    calendar: { version: 1, events: [{ id: "e", subject: "UX Meet Estudio", start: "2026-11-18T17:30:00Z", end: "2026-11-18T17:45:00Z" }] },
    inbox: { version: 1, items: [{ id: "i", from: "Juan Perez", text: "Scheduler de staging", status: "pendiente" }] },
  });
  assert.match(p, /\[hecho\] 08:00 Deploy de service/);
  assert.match(p, /14:30 a 14:45 UX Meet Estudio/);
  assert.match(p, /Juan Perez/);
  assert.doesNotMatch(p, /[\u2013\u2014]/);
});

test("toastScript arma un script de PowerShell sin módulos y escapa comillas", () => {
  const s = toastScript("Son las 18:00", "¿Cerramos todo? Ana's");
  assert.match(s, /Windows\.UI\.Notifications/);
  assert.doesNotMatch(s, /Import-Module|BurntToast/);
  assert.match(s, /Ana&apos;s/);
});

test("buildContextPrompt suma los eventos personales de hoy, marcados", () => {
  const p = buildContextPrompt({
    now: new Date("2026-11-18T12:00:00Z"),
    plan: { version: 1, days: {} }, calendar: { version: 1, events: [] }, inbox: { version: 1, items: [] },
    personal: { version: 1, events: [{ id: "pe1", title: "Gimnasio", start: "2026-11-18T22:00:00.000Z", end: "2026-11-18T23:00:00.000Z" }] },
  });
  assert.match(p, /19:00 a 20:00 Gimnasio \(personal, id pe1\)/);
});

test("codeBlocks extrae el texto exacto de cada bloque, sin la cerca ni el lenguaje", async () => {
  const { codeBlocks } = await import("../public/md.js");
  const md = "Te dejo el mensaje:\n\n```text\nJuan, te aviso por el scheduler.\n  ¿Lo hacemos mañana?\n```\n\nY otro:\n```\nlínea <1>\n```";
  assert.deepEqual(codeBlocks(md), ["Juan, te aviso por el scheduler.\n  ¿Lo hacemos mañana?", "línea <1>"]);
  assert.deepEqual(codeBlocks("sin bloques"), []);
});

test("renderMarkdown pone un botón Copiar accesible en cada bloque de código", () => {
  const html = renderMarkdown("```\nhola\n```\n\n```js\nx\n```");
  assert.match(html, /<button type="button" class="copy-code" data-copy-code="0" aria-label="Copiar el bloque 1">Copiar<\/button>/);
  assert.match(html, /data-copy-code="1"/);
});
