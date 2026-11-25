// Detecta que Claude Code se quedó sin uso (límite de 5 h, semanal, o sin
// crédito). Acepta un evento de stream-json, un texto (stderr) o null.

const LIMIT_TEXT = [
  /usage limit reached/i,
  /hit your (session |weekly |usage )?limit/i,
  /\b(5-hour|five[- ]hour|weekly|session) limit\b/i,
  /limit reached\s*[∙·|-]?\s*resets/i,
  /credit balance is too low/i,
  /out of (extra )?usage/i,
  /rate_limit_error/i,
];

const textHits = (t) => typeof t === "string" && LIMIT_TEXT.some((r) => r.test(t));

function resetsIso(v) {
  const n = Number(v);
  if (!Number.isFinite(n) || n <= 0) return null;
  return new Date(n < 1e12 ? n * 1000 : n).toISOString();
}

function blockText(msg) {
  const c = msg && msg.content;
  if (typeof c === "string") return c;
  if (Array.isArray(c)) return c.filter((b) => b && b.type === "text").map((b) => b.text).join("\n");
  return "";
}

/** @returns {{limited: boolean, resetsAt: string|null}} */
export function detectUsageLimit(input) {
  const no = { limited: false, resetsAt: null };
  if (input === null || input === undefined) return no;
  if (typeof input === "string") return textHits(input) ? { limited: true, resetsAt: null } : no;
  if (typeof input !== "object") return no;

  if (input.type === "rate_limit_event") {
    const info = input.rate_limit_info || {};
    return info.status === "rejected" ? { limited: true, resetsAt: resetsIso(info.resetsAt) } : no;
  }
  if (input.type === "result") {
    if (!input.is_error) return no;
    if (input.api_error_status === 429) return { limited: true, resetsAt: null };
    if (textHits(input.result)) {
      const m = /\|(\d{9,13})/.exec(String(input.result));
      return { limited: true, resetsAt: m ? resetsIso(m[1]) : null };
    }
    return no;
  }
  if (input.type === "assistant") {
    if (input.error === "rate_limit") return { limited: true, resetsAt: null };
    const t = blockText(input.message);
    // Solo un mensaje corto de error cuenta: una respuesta normal puede hablar de límites.
    if (input.error && textHits(t)) return { limited: true, resetsAt: null };
    if (t.length < 200 && /^(Claude AI usage limit reached|You've hit your)/i.test(t.trim())) return { limited: true, resetsAt: null };
  }
  return no;
}
