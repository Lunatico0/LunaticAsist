// Sonido del widget de escritorio. El server decide si un aviso suena y con qué nivel;
// el widget (lib/widget.ps1) solo reproduce sounds/<nivel>.wav. Lógica pura, sin IO.
// Los .wav son propios (scripts/generar-sonidos.mjs), distintos de los de Teams y Windows.

/**
 * Nivel por tipo de aviso. Lo que no está acá no suena. Teams es un caso aparte (ver
 * soundLevel): solo el chat 1:1 (privado) suena, grupo o canal no.
 */
const LEVEL_BY_KIND = Object.freeze({
  agent: "fuerte", // respuestas de las sesiones
  closing: "fuerte", // aviso de la hora de cierre
  calendar: "suave", // cambios de reuniones
  // Sin sonido: usage (uso de Claude), chat (respuesta a un mensaje que mandaste desde la web),
  // test (aviso de prueba), prep (preparación de reunión) y outlook (decisión 2026-11-23: nunca suena).
});

/** Repetición mientras el aviso no se abre (badge visible): cada 5 min, máximo 2 veces. */
export const SOUND_REPEAT = Object.freeze({ everyMs: 5 * 60 * 1000, max: 2 });

const mutedNow = (state, now) => {
  const until = state && Date.parse(state.soundMutedUntil);
  return Number.isFinite(until) && now.getTime() < until;
};

/**
 * "fuerte", "suave" o null (no suena). Respeta el switch widgetSound de Ajustes (prendido por
 * defecto) y "Silenciar 1 h" del widget (state.soundMutedUntil).
 */
export function soundLevel(notice, settings, state, now = new Date()) {
  if (!notice) return null;
  if (settings && settings.widgetSound === false) return null;
  if (mutedNow(state, now)) return null;
  // Teams: 1:1 (chat null) suena fuerte; grupo o canal (chat con nombre) no suena.
  if (notice.kind === "teams") return notice.chat ? null : "fuerte";
  return LEVEL_BY_KIND[notice.kind] || null;
}

/** Cómo repite el widget un aviso que no se abrió. null si no suena. */
export function soundRepeat(level) {
  return level ? { ...SOUND_REPEAT } : null;
}

/** "Silenciar N minutos" desde ahora; 0 lo levanta. No toca el resto del estado. */
export function applyMute(state, minutes, now = new Date()) {
  const next = { ...(state || {}) };
  if (minutes > 0) next.soundMutedUntil = new Date(now.getTime() + minutes * 60 * 1000).toISOString();
  else delete next.soundMutedUntil;
  return next;
}
