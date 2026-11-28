// Vista (6.1): lo puro del visor en el navegador. Cómo se muestra cada tipo, qué es nuevo, las URLs
// de "Ver código" y del vigía, y los textos. El DOM lo arma app.js.

// Media pantalla: el ancho del visor en "Media" (el diseño lo deja en 62%).
export const VIEW_HALF_WIDTH = "62%";
export const VIEW_SIZES = [
  { id: "escritorio", label: "Escritorio", width: "100%" },
  { id: "media", label: "Media", width: VIEW_HALF_WIDTH },
];
const VIEW_PREFIX = "/api/view/";
const WATCH_PREFIX = "/api/vista/watch/";

/**
 * Cómo se muestra cada tipo. El iframe nunca lleva allow-same-origin: la página queda con origen
 * opaco y no puede usar la API del asistente. HTML con scripts (para que ande); SVG y Markdown sin.
 * PDF sin sandbox: Chrome no muestra PDF en un iframe con sandbox, y el visor de PDF no corre código de la página.
 */
export function frameFor(kind) {
  if (kind === "html") return { tag: "iframe", sandbox: "allow-scripts" };
  if (kind === "svg" || kind === "md") return { tag: "iframe", sandbox: "" };
  if (kind === "pdf") return { tag: "iframe", sandbox: null };
  if (kind === "image") return { tag: "img", sandbox: null };
  if (kind === "video") return { tag: "video", sandbox: null };
  return null;
}

/** Nuevo: cambió después de "Marcar visto". Sin marca todavía, todo es nuevo. */
export function isNew(file, seenAt) {
  if (!seenAt) return true;
  const t = Date.parse(file && file.mtime);
  return Number.isFinite(t) && t > seenAt;
}
export function vistaCounts(groups, seenAt) {
  let count = 0, newCount = 0;
  for (const g of Array.isArray(groups) ? groups : []) {
    for (const f of g.files || []) { count++; if (isNew(f, seenAt)) newCount++; }
  }
  return { count, newCount };
}

export const rawUrl = (url) => `${url}?raw=1`;
export const watchUrl = (url) => (String(url || "").startsWith(VIEW_PREFIX) ? WATCH_PREFIX + url.slice(VIEW_PREFIX.length) : null);
export const canShowCode = (kind) => kind === "html" || kind === "svg" || kind === "md";

export const askPlaceholder = (session) => `Pedile un cambio a ${session} (ej. el botón en verde)`;
export const sentToast = (session) => `Mandado a ${session} con la ruta del archivo`;

// ---------- 6.2: el HTML como artifact de Claude ----------
/**
 * El chip del enlace. Lo en curso gana (Publicando); después lo que pide atención (Conflicto,
 * Sin sesión, Error) y al final Cambios sin publicar o Publicado. Sin enlace: Solo local.
 */
export function artifactChip(link) {
  if (!link) return { tone: "neutral", label: "Solo local", detail: null };
  const detail = link.detail || null;
  if (link.pending) return { tone: "info", label: "Publicando", detail: null };
  if (link.status === "conflict") return { tone: "warning", label: "Conflicto", detail: detail || "El artifact cambió en claude.ai: no se pisó. Revisalo y sincronizá a mano." };
  if (link.status === "no-session") return { tone: "warning", label: "Sin sesión", detail: detail || "La sesión que hizo el archivo no está activa: no se publicó nada." };
  if (link.status === "error") return { tone: "danger", label: "Error", detail: detail || "No se pudo publicar." };
  if (link.dirty) return { tone: "warning", label: "Cambios sin publicar", detail: link.mode === "manual" ? "La sincronización está en manual: usá Sincronizar ahora." : "Se publica sola en 2 min sin cambios." };
  if (link.url) return { tone: "success", label: "Publicado", detail: null };
  return { tone: "neutral", label: "Solo local", detail: null };
}

/** Por qué el automático no publica ahora. Solo importa en modo auto. */
export function autoHeldText(autoHeld, mode) {
  if (autoHeld !== "saving" || mode !== "auto") return null;
  return "Modo ahorro: el automático está en pausa. Sincronizar ahora sigue andando.";
}
