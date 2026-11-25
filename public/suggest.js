// Respuesta sugerida: el asistente manda UNA, la que recomienda, en la misma respuesta
// (bloque ```asistente-suggest```, costo extra cero). Si manda más, se usa la primera.
// Se muestra solo como texto fantasma en el campo: Tab la completa, Escape la descarta. Módulo compartido: lo usan el server
// (para sacar el bloque y guardarlas), la UI y los tests.

const BLOCK_RE = /```asistente-suggest[ \t]*\r?\n([\s\S]*?)```/g;

export function extractSuggestions(text) {
  const found = [];
  const clean = String(text ?? "").replace(BLOCK_RE, (_, body) => {
    const b = body.trim();
    let list = null;
    try { const v = JSON.parse(b); if (Array.isArray(v)) list = v; else if (typeof v === "string") list = [v]; } catch { /* una por línea */ }
    if (!list) list = b.split(/\r?\n/).map((l) => l.replace(/^\s*(?:[-*]|\d+[.)])\s+/, ""));
    found.push(...list);
    return "";
  }).replace(/\n{3,}/g, "\n\n").trim();
  const suggestions = [];
  for (const raw of found) {
    const sug = String(raw ?? "").replace(/\s+/g, " ").trim().slice(0, 200);
    if (sug) { suggestions.push(sug); break; }
  }
  return { clean, suggestions };
}

/** Lo que falta para completar la sugerencia, si empieza con lo escrito. */
export function ghostFor(value, suggestion) {
  if (!suggestion) return "";
  const v = String(value ?? "");
  if (suggestion.length <= v.length) return "";
  return suggestion.toLowerCase().startsWith(v.toLowerCase()) ? suggestion.slice(v.length) : "";
}

/**
 * Tab: completa la sugerencia (la primera, la única que se usa). Ya completa, o con otro
 * texto escrito, no hace nada: no hay ciclo. Devuelve { value, index: 0 } o null.
 */
export function tabComplete(value, suggestions) {
  const sug = suggestions && suggestions[0];
  if (!sug) return null;
  const v = String(value ?? "");
  if (!v || ghostFor(v, sug)) return { value: sug, index: 0 };
  return null;
}

/**
 * Borrador del campo de texto, por conversación. El chat se redibuja entero cuando llega
 * un mensaje (de una sesión, del proceso vivo, de otra pestaña): sin esto, lo que estabas
 * escribiendo se perdía. Vive solo en memoria de la pestaña.
 */
export function createDrafts() {
  const m = new Map();
  return {
    get: (id) => m.get(id) || "",
    set: (id, v) => { if (v) m.set(id, v); else m.delete(id); },
    clear: (id) => m.delete(id),
  };
}
