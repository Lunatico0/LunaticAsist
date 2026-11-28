import "./helpers/profile.mjs";
// Mensajes para mandar (blockquote): tarjeta con "Copiar para Teams" y copia con formato.
import { test } from "node:test";
import assert from "node:assert/strict";
import * as md from "../public/md.js";

const BRUNO = [
  "Mi señor, ya le saqué a kiosko el cambio del \"#0\": no toca nada de eso. Este es el mensaje para Bruno:",
  "",
  "> Bruno, ¿cómo va? Te cuento algo que vi en Kiosko con las órdenes online de pedidos web (source kiosko_web), para que lo veas vos y no pisarte el trabajo.",
  ">",
  "> **El problema:** las órdenes online abiertas en staging aparecen en Hold del POS. Como no traen deviceNumber, el mapper convierte el null en 0.",
  ">",
  "> **Lo que proponemos:**",
  "> 1. Que el mapper deje el device como nullable en vez de forzarlo a 0.",
  "> 2. Que la UI muestre \"Online\" cuando la orden no tiene device.",
  ">",
  "> Además, esas 11 son de prueba: ¿las podés cerrar desde el backend?",
].join("\n");

const ALAN_INNER = [
  "Bruno, ¿cómo va? Te cuento algo que vi en Kiosko con las órdenes online de pedidos web (source kiosko_web), para que lo veas vos y no pisarte el trabajo.",
  "",
  "**El problema:** las órdenes online abiertas en staging aparecen en Hold del POS. Como no traen deviceNumber, el mapper convierte el null en 0.",
  "",
  "**Lo que proponemos:**",
  "1. Que el mapper deje el device como nullable en vez de forzarlo a 0.",
  "2. Que la UI muestre \"Online\" cuando la orden no tiene device.",
  "",
  "Además, esas 11 son de prueba: ¿las podés cerrar desde el backend?",
].join("\n");

test("renderMarkdown arma el blockquote como tarjeta: sin '>' literales, negrita, lista y botón Copiar para Teams", () => {
  const html = md.renderMarkdown(BRUNO);
  assert.doesNotMatch(html, /&gt;/, "no quedan los > a la vista");
  assert.match(html, /<strong>El problema:<\/strong>/);
  assert.match(html, /<ol><li>Que el mapper deje el device como nullable en vez de forzarlo a 0\.<\/li><li>Que la UI muestre &quot;Online&quot; cuando la orden no tiene device\.<\/li><\/ol>/);
  assert.match(html, /<button type="button" class="copy-quote" data-copy-quote="0" aria-label="[^"]*Teams[^"]*">Copiar para Teams<\/button>/);
  assert.equal((html.match(/data-copy-quote=/g) || []).length, 1, "un solo bloque, un solo botón");
  assert.doesNotMatch(html, /<pre>/, "no es monoespaciado");
  assert.match(html, /^<p>Mi señor, ya le saqué/, "el texto de afuera queda como párrafo, fuera de la tarjeta");
});

test("blockquote: los '>' vacíos separan párrafos dentro de la tarjeta", () => {
  const html = md.renderMarkdown("> Hola Bruno.\n>\n> Segundo párrafo.\n> misma línea siguiente");
  assert.match(html, /<p>Hola Bruno\.<\/p><p>Segundo párrafo\.<br>misma línea siguiente<\/p>/);
  assert.match(html, /data-copy-quote="0"/);
});

test("quoteBlocks devuelve el markdown interno de cada blockquote, sin los '>', en orden", () => {
  assert.deepEqual(md.quoteBlocks(BRUNO), [ALAN_INNER]);
  assert.deepEqual(md.quoteBlocks(">uno\n>dos\n\ntexto\n\n> tres"), ["uno\ndos", "tres"]);
  assert.deepEqual(md.quoteBlocks("sin citas"), []);
  assert.deepEqual(md.quoteBlocks("```\n> dentro de código\n```"), [], "un > dentro de un bloque de código no es cita");
});

test("quoteClipboard arma HTML simple y autocontenido (sin clases, botones ni estilos) y el texto plano limpio", () => {
  const { html, text } = md.quoteClipboard(ALAN_INNER);
  assert.equal(text, ALAN_INNER);
  assert.doesNotMatch(text, /^>/m);
  assert.match(html, /<p>Bruno, ¿cómo va\?/);
  assert.match(html, /<strong>Lo que proponemos:<\/strong>/);
  assert.match(html, /<ol><li>Que el mapper/);
  assert.doesNotMatch(html, /class=|style=|<button|&gt;/);
  const withCode = md.quoteClipboard("Mirá:\n```\nx < 1\n```");
  assert.match(withCode.html, /<pre><code>x &lt; 1<\/code><\/pre>/);
  assert.doesNotMatch(withCode.html, /<button|class=/, "el código dentro de la cita no lleva botón");
});

test("mezcla de texto, blockquote y código: cada uno con su botón y su índice", () => {
  const src = "Te dejo dos cosas.\n> Mensaje para Juan:\n> **mañana** sin falta.\n\n```\nnpm test\n```\n\n> Otro para Jd";
  const html = md.renderMarkdown(src);
  assert.match(html, /<p>Te dejo dos cosas\.<\/p><div class="quote-card"/, "la cita corta el párrafo aunque no haya línea vacía");
  assert.match(html, /data-copy-quote="0"/);
  assert.match(html, /data-copy-quote="1"/);
  assert.match(html, /data-copy-code="0"/);
  assert.doesNotMatch(html, /data-copy-code="1"/);
  assert.match(html, /<strong>mañana<\/strong>/);
  assert.deepEqual(md.quoteBlocks(src), ["Mensaje para Juan:\n**mañana** sin falta.", "Otro para Jd"]);
  assert.deepEqual(md.codeBlocks(src), ["npm test"]);
});

test("el rol pide redactar los mensajes para mandar como blockquote, sin duplicar la regla", async () => {
  const { mkdtempSync } = await import("node:fs");
  const { tmpdir } = await import("node:os");
  const path = await import("node:path");
  process.env.ASISTENTE_DATA ||= mkdtempSync(path.join(tmpdir(), "asis-quote-"));
  const chat = await import("../lib/chat.mjs");
  assert.match(chat.ROLE, /blockquote/);
  assert.match(chat.ROLE, /"> "/);
  assert.equal(chat.ROLE.split("blockquote").length - 1, 1, "una sola mención");
  assert.doesNotMatch(chat.ROLE, /[\u2013\u2014]/);
});

// Logging off: bloque ```markdown con sub-bullets; se copia con formato y la lista queda anidada.
test("un bloque ```markdown lleva Copiar para Teams y sus sub-bullets quedan anidados", () => {
  const src = [
    "Mi señor, el Logging off:",
    "",
    "```markdown",
    "## Logging off",
    "",
    "#### Kiosko MiniPOS",
    "",
    "- Tips settings follow Acme's rules (pushed)",
    "  - The switch stays on and locked.",
    "  - Verified on the emulator.",
    "- Kiosko 1.41.0 is built for QA",
    "```",
    "",
    "```js",
    "const x = 1;",
    "```",
  ].join("\n");
  const html = md.renderMarkdown(src);
  assert.match(html, /data-copy-code="0" data-rich="1"[^>]*>Copiar para Teams</);
  assert.match(html, /data-copy-code="1" aria-label="Copiar el bloque 2">Copiar</);
  const clip = md.quoteClipboard(md.codeBlocks(src)[0]);
  assert.equal(
    clip.html,
    "<h3>Logging off</h3><h4>Kiosko MiniPOS</h4><ul><li>Tips settings follow Acme&#39;s rules (pushed)<ul><li>The switch stays on and locked.</li><li>Verified on the emulator.</li></ul></li><li>Kiosko 1.41.0 is built for QA</li></ul>",
  );
  assert.match(clip.text, /^## Logging off/);
});
