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
