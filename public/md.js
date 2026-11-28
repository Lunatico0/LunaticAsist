// Markdown básico para el chat: escapa todo el HTML y después arma títulos,
// listas, tablas, bloques de código, citas (mensajes para mandar), negrita,
// cursiva, código y links seguros.
// Módulo compartido: lo usa la UI y lo prueban los tests de node.

const esc = (s) => String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;");

function inline(text) {
  const codes = [];
  let s = esc(text).replace(/`([^`]+)`/g, (_, c) => { codes.push(c); return `\u0000${codes.length - 1}\u0000`; });
  s = s.replace(/\[([^\]]+)\]\(([^)\s]+)\)/g, (m, label, url) => {
    // Deshace esc (lo que ya escapó el texto) para volver a escapar una sola vez en el href.
    const u = url.replace(/&#39;/g, "'").replace(/&quot;/g, '"').replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&");
    if (!/^(https?:|mailto:)/i.test(u)) return label;
    return `<a href="${esc(u)}" target="_blank" rel="noopener noreferrer">${label}</a>`;
  });
  s = s.replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>");
  s = s.replace(/(^|[^*])\*([^*\s][^*]*)\*/g, "$1<em>$2</em>");
  s = s.replace(/(^|[\s(])(https?:\/\/[^\s<]+)/g, (m, pre, url) => `${pre}<a href="${url}" target="_blank" rel="noopener noreferrer">${url}</a>`);
  return s.replace(/\u0000(\d+)\u0000/g, (_, i) => `<code>${codes[+i]}</code>`);
}

// Cita (blockquote): líneas que empiezan con ">", con o sin espacio; ">" sola separa párrafos.
const QUOTE = /^ {0,3}>/;
const unquote = (line) => line.replace(/^ {0,3}> ?/, "");

const cells = (line) => line.trim().replace(/^\|/, "").replace(/\|$/, "").split("|").map((c) => c.trim());

/** Texto exacto de cada bloque ``` (sin la cerca ni el lenguaje), en orden. Es lo que copia "Copiar". */
export function codeBlocks(src) {
  const lines = String(src || "").replace(/\r\n?/g, "\n").split("\n");
  const out = [];
  for (let i = 0; i < lines.length; i++) {
    if (!/^```/.test(lines[i])) continue;
    const body = [];
    i++;
    while (i < lines.length && !/^```/.test(lines[i])) body.push(lines[i++]);
    out.push(body.join("\n"));
  }
  return out;
}

/**
 * Markdown interno de cada cita (blockquote), sin los ">", en orden. Es lo que copia
 * "Copiar para Teams". Un ">" dentro de un bloque de código no cuenta.
 */
export function quoteBlocks(src) {
  const lines = String(src || "").replace(/\r\n?/g, "\n").split("\n");
  const out = [];
  for (let i = 0; i < lines.length; i++) {
    if (/^```/.test(lines[i])) {
      i++;
      while (i < lines.length && !/^```/.test(lines[i])) i++;
      continue;
    }
    if (!QUOTE.test(lines[i])) continue;
    const body = [];
    while (i < lines.length && QUOTE.test(lines[i])) body.push(unquote(lines[i++]));
    i--;
    out.push(body.join("\n"));
  }
  return out;
}

/**
 * Lo que va al portapapeles al copiar una cita: HTML simple y autocontenido (sin clases,
 * estilos ni botones), que Teams pega con formato, y el markdown limpio como texto plano.
 */
export function quoteClipboard(md) {
  const text = String(md || "");
  return { html: render(text, true), text };
}

export function renderMarkdown(src) {
  return render(src, false);
}

// Lista con viñetas: los ítems más sangrados que el primero van como sublista del anterior.
function bulletList(items, from, to) {
  const base = items[from].ind;
  let html = "<ul>", j = from;
  while (j < to) {
    let k = j + 1;
    while (k < to && items[k].ind > base) k++;
    html += `<li>${inline(items[j].text)}${k > j + 1 ? bulletList(items, j + 1, k) : ""}</li>`;
    j = k;
  }
  return `${html}</ul>`;
}

// Bloque ```markdown (o md): se copia con formato para Teams, como una cita.
const RICH_FENCE = /^```\s*(markdown|md)\s*$/i;

// plain: sin botones ni clases (el contenido de una cita y el HTML que se copia).
function render(src, plain) {
  const lines = String(src || "").replace(/\r\n?/g, "\n").split("\n");
  const out = [];
  let i = 0, nBlock = 0, nQuote = 0;
  while (i < lines.length) {
    const line = lines[i];
    if (/^```/.test(line)) {
      const rich = RICH_FENCE.test(line);
      const body = [];
      i++;
      while (i < lines.length && !/^```/.test(lines[i])) body.push(lines[i++]);
      i++;
      if (plain) { out.push(`<pre><code>${esc(body.join("\n"))}</code></pre>`); continue; }
      const button = rich
        ? `<button type="button" class="copy-code" data-copy-code="${nBlock}" data-rich="1" aria-label="Copiar el bloque ${nBlock + 1} para pegarlo en Teams con formato">Copiar para Teams</button>`
        : `<button type="button" class="copy-code" data-copy-code="${nBlock}" aria-label="Copiar el bloque ${nBlock + 1}">Copiar</button>`;
      out.push(`<div class="code-wrap">${button}<pre><code>${esc(body.join("\n"))}</code></pre></div>`);
      nBlock++;
      continue;
    }
    if (QUOTE.test(line)) {
      const body = [];
      while (i < lines.length && QUOTE.test(lines[i])) body.push(unquote(lines[i++]));
      const inner = render(body.join("\n"), true);
      if (plain) { out.push(`<blockquote>${inner}</blockquote>`); continue; }
      out.push(`<div class="quote-card"><button type="button" class="copy-quote" data-copy-quote="${nQuote}" aria-label="Copiar el mensaje ${nQuote + 1} para pegarlo en Teams con formato">Copiar para Teams</button><div class="quote-body">${inner}</div></div>`);
      nQuote++;
      continue;
    }
    const h = /^(#{1,4})\s+(.*)$/.exec(line);
    if (h) { const lv = Math.min(h[1].length + 1, 4); out.push(`<h${lv}>${inline(h[2])}</h${lv}>`); i++; continue; }
    if (/^\s*\|.*\|\s*$/.test(line) && i + 1 < lines.length && /^\s*\|?\s*:?-{2,}/.test(lines[i + 1])) {
      const head = cells(line);
      i += 2;
      const rows = [];
      while (i < lines.length && /^\s*\|.*\|\s*$/.test(lines[i])) rows.push(cells(lines[i++]));
      out.push(`<table><thead><tr>${head.map((c) => `<th>${inline(c)}</th>`).join("")}</tr></thead><tbody>${rows.map((r) => `<tr>${r.map((c) => `<td>${inline(c)}</td>`).join("")}</tr>`).join("")}</tbody></table>`);
      continue;
    }
    if (/^\s*[-*]\s+/.test(line)) {
      // Sangría = anidado (los sub-bullets del Logging off salen como lista dentro del ítem).
      const items = [];
      while (i < lines.length && /^\s*[-*]\s+/.test(lines[i])) {
        const m = /^(\s*)[-*]\s+(.*)$/.exec(lines[i++]);
        items.push({ ind: m[1].replace(/\t/g, "    ").length, text: m[2] });
      }
      out.push(bulletList(items, 0, items.length));
      continue;
    }
    if (/^\s*\d+[.)]\s+/.test(line)) {
      const items = [];
      while (i < lines.length && /^\s*\d+[.)]\s+/.test(lines[i])) items.push(lines[i++].replace(/^\s*\d+[.)]\s+/, ""));
      out.push(`<ol>${items.map((t) => `<li>${inline(t)}</li>`).join("")}</ol>`);
      continue;
    }
    if (!line.trim()) { i++; continue; }
    const para = [];
    while (i < lines.length && lines[i].trim() && !/^(```|#{1,4}\s|\s*[-*]\s+|\s*\d+[.)]\s+|\s*\|| {0,3}>)/.test(lines[i])) para.push(lines[i++]);
    if (!para.length) para.push(lines[i++]);
    out.push(`<p>${para.map(inline).join("<br>")}</p>`);
  }
  return out.join("");
}

/** Saca los bloques ```asistente-action (completos o a medio escribir) del texto visible. */
export function stripActionBlocks(text) {
  return String(text || "")
    .replace(/```asistente-action[\s\S]*?```\n?/g, "")
    .replace(/```asistente-?a?c?t?i?o?n?[\s\S]*$/, "")
    .replace(/```a?s?i?s?t?e?n?t?e?$/, (m) => (m.length > 3 ? "" : m));
}
