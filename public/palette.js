// 5.2 paleta (Ctrl+K): qué resultados salen para lo que escribís, sin gastar. Puro y sin imports:
// lo usa app.js en el navegador y los tests en Node. Cada resultado es { id, kind, label, hint, run };
// app.js corre run según kind, con las rutas de siempre (nada pasa por claude salvo "chat" y la receta).
//   screen   { route }                        ir a una pantalla
//   conv     { convId }                       abrir una conversación (lo que hacía el Ctrl+K de antes)
//   recipe   { session, recipeId }            abrir la receta elegida para esa sesión
//   event    { title, date, from, to }        crear el evento personal (o { dialog: true, ... } si falta la hora)
//   note     { text }                         anotar una mejora (note.add)
//   answered { inboxId }                      marcar respondido (inbox.setStatus)
//   sync     { kind }                         sincronizar calendar, inbox o mail
//   close    {}                               cerrar por hoy, con su confirmación
//   complete { complete }                     completa el campo con el comienzo del comando
//   chat     { text }                         mandarlo al chat como mensaje

/** Cuántos resultados como mucho (sin contar "Mandar al chat"). */
export const PALETTE_MAX = 8;
/** Con el campo vacío: las conversaciones más recientes que se muestran. */
export const EMPTY_CONVS = 5;
/** Un evento con hora de inicio y sin fin dura esto. */
export const EVENT_DEFAULT_MIN = 60;
/** "marcar respondido" solo aparece si la primera palabra empieza alguna de estas (3 letras como mínimo). */
export const ANSWERED_WORDS = ["respondido", "marcar"];
/** "nota: ..." y "mejora: ..." anotan una mejora (los dos puntos son opcionales). */
export const NOTE_WORDS = ["nota", "mejora"];

export const SCREENS = [
  { route: "hoy", label: "Ir a Hoy", keywords: "inicio chat dia" },
  { route: "sesiones", label: "Ir a Sesiones", keywords: "agentes terminales" },
  { route: "vista", label: "Ir a Vista", keywords: "visor archivos html diseño ver" },
  { route: "calendario", label: "Ir a Calendario", keywords: "agenda semana reuniones" },
  { route: "ajustes", label: "Ir a Ajustes", keywords: "configuracion opciones tema" },
];
export const SYNCS = [
  { kind: "calendar", label: "Sincronizar el calendario", keywords: "sync actualizar outlook reuniones" },
  { kind: "inbox", label: "Sincronizar menciones de Teams", keywords: "sync actualizar inbox responder" },
  { kind: "mail", label: "Sincronizar mails de Outlook", keywords: "sync actualizar mail correo" },
];
const CLOSE = { label: "Cerrar por hoy", keywords: "apagar terminar dia chau" };
const COMPLETIONS = [
  { id: "note", label: "Anotar una mejora", keywords: "nota mejora", complete: "nota: ", hint: "nota: el texto" },
  { id: "event", label: "Crear un evento personal", keywords: "evento agendar", complete: "evento ", hint: "evento mañana 18 gimnasio" },
  { id: "answered", label: "Marcar respondido", keywords: "respondido", complete: "respondido ", hint: "respondido y quién" },
  { id: "recipe", label: "Usar una receta con una sesión", keywords: "receta", complete: "receta ", hint: "receta y la sesión" },
];
// Desempate: primero lo que pediste con su palabra (evento, nota), después lo demás.
const KIND_RANK = ["event", "note", "answered", "screen", "sync", "close", "recipe", "conv", "complete"];

/** Minúsculas, sin tildes y solo letras y números separados por un espacio. */
export function normalize(s) {
  return String(s ?? "").normalize("NFD").replace(/\p{M}/gu, "").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
}

const words = (s) => normalize(s).split(" ").filter(Boolean);
const hasPrefix = (list, t) => list.some((w) => w.startsWith(t));

/** Puntaje si todas las palabras de la búsqueda empiezan alguna palabra del resultado; null si no. */
function score(tokens, label, keywords = "") {
  const lw = words(label), kw = words(keywords);
  let s = 0;
  for (const t of tokens) {
    if (hasPrefix(lw, t)) s += 2;
    else if (hasPrefix(kw, t)) s += 1;
    else return null;
  }
  if (normalize(label).startsWith(tokens.join(" "))) s += 3;
  return s;
}

// ---------- fechas (claves AAAA-MM-DD, sin zona: el día lo da ctx.today) ----------
const WEEKDAYS = ["domingo", "lunes", "martes", "miercoles", "jueves", "viernes", "sabado"];
const keyToUtc = (key) => { const [y, m, d] = key.split("-").map(Number); return Date.UTC(y, m - 1, d); };
const utcToKey = (ms) => new Date(ms).toISOString().slice(0, 10);
const addDays = (key, n) => utcToKey(keyToUtc(key) + n * 86400000);
const pad = (n) => String(n).padStart(2, "0");
const DAY_MAX = 23 * 60 + 59;
const hm = (min) => `${pad(Math.floor(min / 60))}:${pad(min % 60)}`;

/** "3/12" o "3/12/2027": la clave, del año que viene si ya pasó; null si no existe. */
function slashDate(tok, today) {
  const m = /^(\d{1,2})\/(\d{1,2})(?:\/(\d{4}))?$/.exec(tok);
  if (!m) return undefined;
  const d = Number(m[1]), mo = Number(m[2]);
  let y = m[3] ? Number(m[3]) : Number(today.slice(0, 4));
  const valid = (yy) => { const t = new Date(Date.UTC(yy, mo - 1, d)); return t.getUTCMonth() === mo - 1 && t.getUTCDate() === d; };
  if (!valid(y)) return null;
  let key = `${y}-${pad(mo)}-${pad(d)}`;
  if (!m[3] && key < today) { y += 1; if (!valid(y)) return null; key = `${y}-${pad(mo)}-${pad(d)}`; }
  return key;
}

const TIME_RE = /^(\d{1,2})(?::(\d{2}))?(?:h|hs)?$/;
/** "18", "18:30", "20hs": minutos del día, o null. */
function timeMin(tok) {
  const m = TIME_RE.exec(tok || "");
  if (!m) return null;
  const h = Number(m[1]), mi = Number(m[2] || 0);
  return h <= 23 && mi <= 59 ? h * 60 + mi : null;
}

/**
 * "evento [hoy|mañana|pasado mañana|lunes|3/12] [a las] [18 | 18:30 | 18-19 | 18 a 19] título".
 * Sin la fecha es hoy; un día de la semana es el próximo (hoy si coincide). Sin fin, dura
 * EVENT_DEFAULT_MIN (sin pasar de las 23:59). Devuelve { title, date, from, to } (date null si la
 * fecha no existe; from y to null sin hora) o null si no empieza con "evento".
 */
export function parseEvent(text, { today }) {
  const raw = String(text ?? "").trim().split(/\s+/).filter(Boolean);
  if (!raw.length || normalize(raw[0]) !== "evento") return null;
  const toks = raw.slice(1);
  const n = (i) => normalize(toks[i] || "");
  let i = 0, date = today;
  if (n(i) === "el") i++;
  if (n(i) === "hoy") { i++; }
  else if (n(i) === "manana") { i++; date = addDays(today, 1); }
  else if (n(i) === "pasado" && n(i + 1) === "manana") { i += 2; date = addDays(today, 2); }
  else if (WEEKDAYS.includes(n(i))) {
    const want = WEEKDAYS.indexOf(n(i)), now = new Date(keyToUtc(today)).getUTCDay();
    date = addDays(today, (want - now + 7) % 7);
    i++;
  } else if (slashDate(toks[i] || "", today) !== undefined) { date = slashDate(toks[i], today); i++; }
  if (n(i) === "a" && n(i + 1) === "las") i += 2;
  let from = null, to = null;
  const tok = (toks[i] || "").toLowerCase();
  const range = /^([^-]+)-([^-]+)$/.exec(tok);
  if (range && timeMin(range[1]) !== null && timeMin(range[2]) !== null) {
    from = timeMin(range[1]); to = timeMin(range[2]); i++;
  } else if (timeMin(tok) !== null) {
    from = timeMin(tok); i++;
    if ((n(i) === "a" || toks[i] === "-") && timeMin((toks[i + 1] || "").toLowerCase()) !== null) { to = timeMin(toks[i + 1].toLowerCase()); i += 2; }
  }
  if (from !== null && (to === null || to <= from)) to = Math.min(DAY_MAX, from + EVENT_DEFAULT_MIN);
  return { title: toks.slice(i).join(" "), date, from: from === null ? null : hm(from), to: to === null || from === null ? null : hm(to) };
}

/** "nota: texto" o "mejora texto": el texto, o null. */
function parseNote(text) {
  const m = /^\s*(\S+?)\s*(?::\s*|\s+)([\s\S]*)$/.exec(String(text ?? ""));
  if (!m || !NOTE_WORDS.includes(normalize(m[1]))) return null;
  const t = m[2].replace(/\s+/g, " ").trim();
  return t || null;
}

const clip = (s, n = 60) => { const t = String(s ?? "").replace(/\s+/g, " ").trim(); return t.length > n ? `${t.slice(0, n - 3).trimEnd()}...` : t; };

/**
 * Los resultados para query. ctx: { today: "AAAA-MM-DD", convs: [{ id, title, updatedAt }],
 * sessions: [{ name, project, state }], recipes: { [sesión]: [{ id, name, holes }] } (de
 * recipeForPalette), inbox: [{ id, from, text, status }] }. Con texto, "Mandar al chat" va siempre
 * al final; si nada coincide es lo único.
 */
export function paletteItems(query, ctx = {}) {
  const q = String(query ?? "").trim();
  const tokens = words(q);
  const convs = Array.isArray(ctx.convs) ? ctx.convs : [];
  const out = [];
  const add = (it, s) => out.push({ ...it, score: s, order: out.length });

  if (!tokens.length) {
    const recent = convs.slice().sort((a, b) => String(b.updatedAt || "").localeCompare(String(a.updatedAt || ""))).slice(0, EMPTY_CONVS);
    const items = [
      ...recent.map((c) => ({ id: `conv:${c.id}`, kind: "conv", label: c.title || "Sin título", hint: "Conversación", run: { convId: c.id } })),
      ...SCREENS.map((s) => ({ id: `screen:${s.route}`, kind: "screen", label: s.label, hint: "Pantalla", run: { route: s.route } })),
    ];
    return items;
  }

  // Lo que se pide con su palabra: evento y nota.
  const ev = ctx.today ? parseEvent(q, { today: ctx.today }) : null;
  if (ev && ev.title) {
    const date = ev.date || ctx.today;
    if (ev.date && ev.from) add({ id: "event", kind: "event", label: `Crear evento: ${clip(ev.title)}`, hint: `${date} de ${ev.from} a ${ev.to}`, run: { title: ev.title, date, from: ev.from, to: ev.to } }, 100);
    else add({ id: "event", kind: "event", label: `Nuevo evento: ${clip(ev.title)}`, hint: `${date}, falta la hora`, run: { dialog: true, title: ev.title, date, from: ev.from } }, 100);
  }
  const note = parseNote(q);
  if (note) add({ id: "note", kind: "note", label: `Anotar mejora: ${clip(note)}`, hint: "Nota de mejora", run: { text: note } }, 100);

  // Marcar respondido: solo con la palabra al principio; el resto filtra por quién o qué.
  if (tokens[0].length >= 3 && ANSWERED_WORDS.some((w) => w.startsWith(tokens[0]))) {
    const rest = tokens.slice(1).filter((t) => !ANSWERED_WORDS.some((w) => w.startsWith(t)));
    for (const it of Array.isArray(ctx.inbox) ? ctx.inbox : []) {
      if (it.status !== "pendiente") continue;
      const s = rest.length ? score(rest, it.from, it.text) : 0;
      if (s !== null) add({ id: `answered:${it.id}`, kind: "answered", label: `Marcar respondido: ${clip(it.from, 40)}`, hint: clip(it.text), run: { inboxId: it.id } }, s + 2);
    }
  }

  for (const s of SCREENS) { const sc = score(tokens, s.label, s.keywords); if (sc !== null) add({ id: `screen:${s.route}`, kind: "screen", label: s.label, hint: "Pantalla", run: { route: s.route } }, sc); }
  for (const s of SYNCS) { const sc = score(tokens, s.label, s.keywords); if (sc !== null) add({ id: `sync:${s.kind}`, kind: "sync", label: s.label, hint: "Sincronizar", run: { kind: s.kind } }, sc); }
  { const sc = score(tokens, CLOSE.label, CLOSE.keywords); if (sc !== null) add({ id: "close", kind: "close", label: CLOSE.label, hint: "Apaga el asistente hasta mañana", run: {} }, sc); }

  // Receta con sesión: cada receta de cada sesión activa.
  const recipes = ctx.recipes && typeof ctx.recipes === "object" ? ctx.recipes : {};
  for (const ses of Array.isArray(ctx.sessions) ? ctx.sessions : []) {
    if (ses.state === "inactiva") continue;
    for (const r of Array.isArray(recipes[ses.name]) ? recipes[ses.name] : []) {
      const label = `${r.name} · ${ses.name}`;
      const sc = score(tokens, label, `receta ${r.id} ${ses.project || ""}`);
      if (sc !== null) add({ id: `recipe:${ses.name}:${r.id}`, kind: "recipe", label, hint: "Receta", run: { session: ses.name, recipeId: r.id } }, sc);
    }
  }

  for (const c of convs) { const sc = score(tokens, c.title || ""); if (sc !== null) add({ id: `conv:${c.id}`, kind: "conv", label: c.title || "Sin título", hint: "Conversación", run: { convId: c.id } }, sc); }

  // Comandos a medias ("nota", "evento"): completan el campo. No si ya está el comando entero.
  if (!ev && !note) {
    for (const c of COMPLETIONS) { const sc = score(tokens, c.label, c.keywords); if (sc !== null) add({ id: `complete:${c.id}`, kind: "complete", label: c.label, hint: c.hint, run: { complete: c.complete } }, sc); }
  }

  const rank = (k) => KIND_RANK.indexOf(k);
  const items = out
    .sort((a, b) => b.score - a.score || rank(a.kind) - rank(b.kind) || a.order - b.order)
    .slice(0, PALETTE_MAX)
    .map(({ score: _s, order: _o, ...it }) => it);
  items.push({ id: "chat", kind: "chat", label: `Mandar al chat: ${clip(q)}`, hint: "Como mensaje", run: { text: q } });
  return items;
}
