// UI del asistente en JS vanilla sobre Lunatic Glass. Sin build: módulos ES.
import { icon } from "/icons.js";
import { renderMarkdown, stripActionBlocks, codeBlocks, quoteBlocks, quoteClipboard } from "/md.js";
import { ghostFor, tabComplete, createDrafts } from "/suggest.js";
import * as T from "/lib/time.mjs";
import { computePrep, describePrep } from "/lib/prep.mjs";
import { usageView, usageSummary, savingState, savingText, staleText } from "/lib/usage.mjs";
import { MODEL_JOBS, RECOMMENDED_MODELS, modelFor } from "/lib/models.mjs";
import * as H from "/hoy.js";
import { paletteItems } from "/palette.js";
import * as V from "/vista.js";
import { mountProviders, fallbackNotice as fallbackText, claudeLimitUntil } from "/providers-ui.js";
// Import tolerante: con un server viejo (sin /lib/notes.mjs) la app sigue andando, solo sin el bloque de mejoras.
const NOTES = await import("/lib/notes.mjs").catch(() => null);

// ---------- utilidades ----------
const $ = (sel, root = document) => root.querySelector(sel);
const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];
const esc = (s) => String(s ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;");
const reduced = () => window.matchMedia("(prefers-reduced-motion: reduce)").matches;
const store = {
  get(k) { try { return localStorage.getItem(k); } catch { return null; } },
  set(k, v) { try { localStorage.setItem(k, v); } catch { /* sin storage */ } },
};

async function api(method, path, body) {
  const res = await fetch(path, { method, headers: body ? { "Content-Type": "application/json" } : {}, body: body ? JSON.stringify(body) : undefined });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || `Error ${res.status}`);
  return data;
}

const S = {
  status: null, plan: null, calendar: null, inbox: null, agents: null, settings: null,
  route: "hoy", cal: { view: window.innerWidth < 860 ? "day" : "workweek", date: null, keepScroll: false },
  personal: null, novedades: null, notes: null, queue: null, sessions: null,
  hoy: { open: undefined, dayOpen: false, asked: new Set(), qFilter: "now", full: new Set(), noteFull: new Set(), planOpen: null, planItem: null, sesOpen: store.get("lunatic.hoy.sesOpen") === "1", issue: null }, // qFilter: Ahora o Después (fuera de horario); full: citas desplegadas; sesOpen: barra de sesiones abierta; issue: chip de problema abierto; asked: mensajes que ya abriste o copiaste y esperan el "¿Lo mandaste?"; open: tarjeta abierta de Te necesitan (undefined: la primera; null: ninguna)
  chat: { convs: [], conv: null, streaming: false, att: [], fullResume: null }, // att: imágenes elegidas para el próximo mensaje (todavía sin subir)
  ag: { project: "all", q: "", showAll: new Set() },
  // Sesiones: hilo elegido (nombre de la sesión), filtros, pedidos mandados con "Pedir" por sesión
  // ({ at, text }), borradores por sesión y el popover "Abrir".
  ses: { sel: null, project: "all", q: "", pending: {}, drafts: {}, asking: null, open: false, openProject: "", openText: "", tab: "conversacion", changes: { name: null }, mem: { project: null }, recipes: {} },
  // Vista (6.1): lista de hoy (dataFor: la sesión con la que se pidió, null = todas), archivo elegido
  // (ruta), tamaño del visor, código o diseño, y el pedido de cambio.
  vista: { data: null, dataFor: undefined, session: null, sel: null, size: "escritorio", code: false, asking: false, draft: "", err: null, es: null, art: { links: [], autoHeld: null, error: null }, publishing: false,
    // Pestaña elegida en la pantalla Vista ("hoy" o "local") y lo de la pestaña Artifacts: los
    // artifacts de claude.ai publicados desde esta PC por cualquier sesión de Claude Code (lib/localartifacts.mjs).
    tab: "hoy", local: { items: [], scanning: false, scannedAt: null, error: null, q: "", loaded: false, sel: null } },
  off: false, closingOpen: false, closeMoved: 0,
  weekly: null, weeklyOpen: false, // repaso del viernes más reciente (GET /api/weekly) y su diálogo
  // Lo que la UI necesita del perfil (GET /api/profile). Hasta que llega, valores genéricos.
  profile: { appName: "Lunatic", displayName: "", tzLabel: "hora local", rootProject: "", htmlLang: "es" },
};
/** Inicial de la marca: la de la última palabra del nombre de la app ("Asistente Acme" -> "A"). */
const brandMark = () => (S.profile.appName.trim().split(/\s+/).pop() || "A").charAt(0).toUpperCase();
const drafts = createDrafts(); // lo que estás escribiendo en cada conversación

function relTime(iso) {
  if (!iso) return "nunca";
  const t = Date.parse(iso), diff = Date.now() - t;
  if (diff < 60000) return "recién";
  if (diff < 3600000) return `hace ${Math.floor(diff / 60000)} min`;
  const d = new Date(t), key = T.localDateKey(d), today = T.localDateKey();
  if (key === today) return `hoy ${T.localTime(d)}`;
  if (key === T.addDays(today, -1)) return `ayer ${T.localTime(d)}`;
  return `${T.dayShort(key)} ${T.shortDate(key)} ${T.localTime(d)}`;
}
const evRange = (e) => (e.isAllDay ? "Todo el día" : `${T.localTime(new Date(e.start))} a ${T.localTime(new Date(e.end))}`);

async function copy(text) {
  try { await navigator.clipboard.writeText(text); }
  catch {
    const ta = document.createElement("textarea");
    ta.value = text; ta.style.position = "fixed"; ta.style.opacity = "0";
    document.body.appendChild(ta); ta.select(); document.execCommand("copy"); ta.remove();
  }
}
/** Copia con formato (HTML que Teams pega con negritas y listas) y texto plano; sin ClipboardItem, solo el texto. */
async function copyRich({ html, text }) {
  try {
    if (typeof ClipboardItem === "undefined" || !navigator.clipboard || !navigator.clipboard.write) throw new Error("sin ClipboardItem");
    await navigator.clipboard.write([new ClipboardItem({ "text/html": new Blob([html], { type: "text/html" }), "text/plain": new Blob([text], { type: "text/plain" }) })]);
  } catch { await copy(text); }
}

// ---------- componentes (HTML de Lunatic Glass) ----------
const TONE_ICON = { success: "check", warning: "alert", danger: "x", info: "info", neutral: "dot", brand: "dot" };
const chip = (tone, text, opts = {}) => `<span class="lg-chip" data-tone="${tone}"${opts.live ? " data-live" : ""}>${icon(opts.icon || TONE_ICON[tone] || "dot")}${esc(text)}</span>`;
function btn(label, { variant = "glass", size, icon: ic, iconOnly, attrs = "", busy, solid } = {}) {
  return `<button type="button" class="lg-btn lg-btn-${variant}"${solid ? " data-solid" : ""}${size === "sm" ? ' data-size="sm"' : ""}${iconOnly ? ` data-icon-only aria-label="${esc(label)}" title="${esc(label)}"` : ""}${busy ? " data-busy aria-busy=\"true\"" : ""} ${attrs}>${ic ? icon(ic) : ""}${iconOnly ? "" : `<span>${esc(label)}</span>`}${busy ? '<span class="lg-spinner" aria-hidden="true"></span>' : ""}</button>`;
}
function panel({ title, subtitle, actions = "", body = "", glare = false, level = 1, cls = "", attrs = "" }) {
  const head = title || actions ? `<div class="lg-panel-head"><div>${title ? `<h2 class="lg-panel-title">${title}</h2>` : ""}${subtitle ? `<p class="lg-panel-sub">${subtitle}</p>` : ""}</div>${actions ? `<div class="lg-row-flex">${actions}</div>` : ""}</div>` : "";
  return `<section class="lg-glass lg-panel ${cls}" data-level="${level}"${glare ? " data-glare" : ""} ${attrs}>${head}${body}</section>`;
}
function pageHeader({ eyebrow, title, desc, actions = "" }) {
  let n = 0;
  const words = String(title).split(/(\s+)/).map((w) => (/^\s+$/.test(w) ? w : `<span class="lg-split" aria-hidden="true" style="--i:${n++}">${esc(w)}</span>`)).join("");
  return `<header class="lg-page-head"><div>${eyebrow ? `<span class="lg-eyebrow">${esc(eyebrow)}</span>` : ""}<h1 class="lg-page-title" aria-label="${esc(title)}">${words}</h1>${desc ? `<p class="lg-page-desc">${desc}</p>` : ""}</div>${actions ? `<div class="lg-page-actions">${actions}</div>` : ""}</header>`;
}
const empty = (ic, title, text = "", action = "") => `<div class="lg-empty"><span class="lg-empty-orb">${icon(ic)}</span><p class="lg-empty-title">${esc(title)}</p>${text ? `<p class="lg-empty-text">${text}</p>` : ""}${action}</div>`;
const skeleton = (lines = 3) => `<div class="lg-col" style="gap:10px">${Array.from({ length: lines }, (_, i) => `<span class="lg-skel" style="width:${90 - i * 15}%;height:14px"></span>`).join("")}</div>`;
// Segmented: el indicador se mide contra el botón elegido (mismo alto, ancho y posición),
// así llena el segmento entero. La primera vez se ubica sin animar.
function segmented(name, options, value, label, size = "md") {
  return `<div class="lg-seg app-seg" role="radiogroup" aria-label="${esc(label)}" data-seg="${name}" data-size="${size}" data-init><span class="lg-seg-thumb" aria-hidden="true"></span>${options.map((o) => `<button type="button" class="lg-seg-opt" role="radio" data-value="${o.value}" aria-checked="${o.value === value}" tabindex="${o.value === value ? 0 : -1}">${esc(o.label)}</button>`).join("")}</div>`;
}
function placeThumbs(root = document) {
  for (const seg of $$(".lg-seg", root)) {
    const on = $('[aria-checked="true"]', seg), th = $(".lg-seg-thumb", seg);
    if (!on || !th || !on.offsetWidth) continue;
    th.style.width = on.offsetWidth + "px";
    th.style.height = on.offsetHeight + "px";
    th.style.transform = `translate(${on.offsetLeft}px, ${on.offsetTop}px)`;
    th.style.opacity = "1";
    if (seg.hasAttribute("data-init")) requestAnimationFrame(() => seg.removeAttribute("data-init"));
  }
}
function bindSegmented(root, name, onChange) {
  const seg = $(`[data-seg="${name}"]`, root);
  if (!seg) return;
  const pick = (b) => {
    for (const x of $$(".lg-seg-opt", seg)) { x.setAttribute("aria-checked", String(x === b)); x.tabIndex = x === b ? 0 : -1; }
    placeThumbs(seg.parentElement); onChange(b.dataset.value);
  };
  seg.addEventListener("click", (e) => { const b = e.target.closest(".lg-seg-opt"); if (b) pick(b); });
  seg.addEventListener("keydown", (e) => {
    const opts = $$(".lg-seg-opt", seg), i = opts.findIndex((o) => o.getAttribute("aria-checked") === "true");
    const d = e.key === "ArrowRight" ? 1 : e.key === "ArrowLeft" ? -1 : 0;
    if (!d) return;
    e.preventDefault();
    const b = opts[(i + d + opts.length) % opts.length]; b.focus(); pick(b);
  });
}

// ---------- toasts ----------
function toast(text, tone = "success", action = null) {
  const box = $("#toasts");
  const el = document.createElement("div");
  el.className = "lg-glass lg-toast"; el.dataset.level = "3"; el.dataset.tone = tone; el.setAttribute("role", "status");
  el.innerHTML = `${icon({ success: "check", danger: "alert", info: "info" }[tone] || "info")}<span>${esc(text)}</span>${action ? btn(action.label, { variant: "ghost", size: "sm", icon: "refresh", attrs: "data-act" }) : ""}${btn("Cerrar aviso", { variant: "ghost", size: "sm", icon: "x", iconOnly: true, attrs: 'data-x' })}`;
  const close = () => { el.dataset.leaving = ""; setTimeout(() => el.remove(), reduced() ? 0 : 170); };
  $("[data-x]", el).addEventListener("click", close);
  if (action) $("[data-act]", el).addEventListener("click", () => { close(); action.onClick(); });
  box.appendChild(el);
  if (tone !== "danger") setTimeout(close, action ? action.ms || 8000 : 4000);
}

// ---------- dialog ----------
function openDialog({ title, description = "", icon: ic, body = "", actions = "", wide = false, onClose, dismissable = true }) {
  const root = $("#modal-root");
  const prev = document.activeElement;
  const scrim = document.createElement("div");
  scrim.className = "lg-scrim"; scrim.dataset.fixed = "";
  scrim.innerHTML = `<div class="lg-glass lg-dialog" data-level="3" role="dialog" aria-modal="true" aria-labelledby="dlg-t"${wide ? " data-wide" : ""}>
    <div class="lg-col" style="gap:var(--space-3)">${ic ? `<span class="lg-dialog-icon">${icon(ic)}</span>` : ""}<div><h2 id="dlg-t" class="lg-dialog-title">${esc(title)}</h2>${description ? `<p class="lg-dialog-text">${description}</p>` : ""}</div></div>
    ${body}${actions ? `<div class="lg-dialog-actions">${actions}</div>` : ""}</div>`;
  let closed = false;
  const close = () => {
    if (closed) return; closed = true;
    document.removeEventListener("keydown", onKey);
    scrim.dataset.leaving = "";
    setTimeout(() => { scrim.remove(); if (prev && prev.focus) prev.focus(); }, reduced() ? 0 : 170);
    if (onClose) onClose();
  };
  const onKey = (e) => {
    if (e.key === "Escape") close();
    if (e.key === "Tab") {
      const f = $$("button, a[href], input, textarea, select", scrim).filter((x) => !x.disabled);
      if (!f.length) return;
      if (e.shiftKey && document.activeElement === f[0]) { e.preventDefault(); f[f.length - 1].focus(); }
      else if (!e.shiftKey && document.activeElement === f[f.length - 1]) { e.preventDefault(); f[0].focus(); }
    }
  };
  document.addEventListener("keydown", onKey);
  if (dismissable) scrim.addEventListener("mousedown", (e) => { if (e.target === scrim) close(); });
  root.appendChild(scrim);
  setTimeout(() => { const f = $(".lg-dialog-actions button, .lg-dialog button, .lg-dialog a[href]", scrim); if (f) f.focus(); }, 40);
  return { el: scrim, close };
}

// ---------- efectos globales: onda, brillo ----------
document.addEventListener("pointerdown", (e) => {
  const b = e.target.closest(".lg-btn");
  if (!b || b.disabled || reduced()) return;
  const r = b.getBoundingClientRect(), d = Math.max(r.width, r.height) * 2.2, s = document.createElement("span");
  s.className = "lg-ripple"; s.style.width = s.style.height = d + "px";
  s.style.left = e.clientX - r.left - d / 2 + "px"; s.style.top = e.clientY - r.top - d / 2 + "px";
  b.appendChild(s); setTimeout(() => s.remove(), 600);
});
document.addEventListener("pointermove", (e) => {
  const p = e.target.closest("[data-glare]");
  if (!p) return;
  const r = p.getBoundingClientRect();
  p.style.setProperty("--mx", e.clientX - r.left + "px"); p.style.setProperty("--my", e.clientY - r.top + "px");
});

// ---------- tema ----------
function applyTheme(theme) {
  document.documentElement.dataset.theme = theme === "light" ? "light" : "dark";
  store.set("asistente-theme", document.documentElement.dataset.theme);
}

// ---------- barra superior ----------
// Pestañas de la barra. Una pantalla nueva (Sesiones, Calendario, Cierre) se suma acá y en VIEWS:
// { to: ruta, label, count?: () => número para el contador }. El resto de la barra no cambia.
const TABS = [
  { to: "hoy", label: "Hoy", count: () => queueSplit().now.length },
  { to: "sesiones", label: "Sesiones" },
  { to: "vista", label: "Vista" },
  { to: "calendario", label: "Calendario" },
];
// Título de la pestaña del navegador por ruta.
const TITLES = { hoy: "Hoy", sesiones: "Sesiones", agentes: "Sesiones", vista: "Vista", calendario: "Calendario", ajustes: "Ajustes" };
const isWide = () => H.layoutFor(window.innerWidth) === "wide";
let popOpen = null; // popover abierto de la barra: "meet", "usage" o null

function assistantChip() {
  const a = S.status && S.status.assistant;
  if (!a) return chip("neutral", "Cargando");
  if (a.on) return chip("success", "Activo", { live: true });
  const map = { inactivo: ["neutral", "Apagado"], vacaciones: ["info", "De vacaciones"], "no-habil": ["neutral", "Día libre"], "cerrado-hoy": ["neutral", "Cerrado por hoy"], personal: ["info", "Sin trabajo hoy"] };
  const [tone, txt] = map[a.reason] || ["neutral", "En pausa"];
  return chip(tone, txt, { icon: "power" });
}
// Medidor de uso de Claude (Ajustes y el popover de uso): barras con % y reinicio.
function usageMeter() {
  const v = usageView(S.usage, new Date());
  const rows = ["five_hour", "seven_day"].map((k) => v[k]);
  return `<div class="usage" role="group" aria-label="Uso de Claude">${rows.map((w) => `<div class="urow" data-level="${w.level}">
      <div class="uhead"><span>${w.label}</span><span class="mono">${w.pct === null ? "sin dato" : w.pct + " %"}</span></div>
      <div class="ubar" role="meter" aria-label="${w.label}" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${w.pct ?? 0}"${w.pct === null ? ' aria-valuetext="sin dato"' : ""}><i style="width:${w.pct ?? 0}%"></i></div>
      <p class="umeta">${w.levelText ? `<strong>${w.levelText}.</strong> ` : ""}${esc(w.reset)}</p></div>`).join("")}
    <p class="umeta">${esc(v.updated)}. Solo se actualiza cuando corre Claude.</p>${savingLine()}</div>`;
}
/**
 * Modo ahorro (lib/usage.mjs savingState), recalculado en el momento: así "uso de hace N h" sigue
 * la hora. prev es la última decisión que guardó el server (manda cuando el dato está viejo).
 */
function savingUI() {
  return savingState({ usage: S.usage, now: new Date(), setting: S.settings && S.settings.savingMode, prev: (S.saving && S.saving.decision) || null });
}
/** Chips del modo ahorro y del dato viejo, junto al medidor de uso. */
function savingChips() {
  const sv = savingUI();
  const st = staleText(sv);
  return `${st ? `<span title="Claude manda el uso solo cuando corre: el modo ahorro sigue con la última lectura">${chip("neutral", st, { icon: "clock" })}</span>` : ""}`;
}
function refreshUsage() {
  for (const el of document.querySelectorAll("[data-usage-slot]")) el.innerHTML = usageMeter();
  renderTopbar();
}
/** Próxima reunión (o la que está en curso) con su cuenta regresiva. */
function nextMeet() {
  const n = T.nextEvent((S.calendar && S.calendar.events) || [], new Date());
  if (!n) return null;
  const e = n.event, startKey = T.localDateKey(new Date(e.start)), today = T.localDateKey();
  const ms = n.ongoing ? Date.parse(e.end) - Date.now() : Date.parse(e.start) - Date.now();
  const day = startKey === today ? "hoy" : startKey === T.addDays(today, 1) ? "mañana" : `${T.dayShort(startKey)} ${T.shortDate(startKey)}`;
  return { e, ongoing: n.ongoing, ms, day, isToday: startKey === today };
}
function meetPill(wide) {
  const n = nextMeet();
  if (!n) return "";
  const when = n.ongoing ? "en curso" : n.isToday ? `en ${T.formatCountdown(n.ms)}` : n.day;
  return `<button type="button" class="pill" data-pop="meet" aria-expanded="${popOpen === "meet"}" aria-controls="pop-meet" aria-label="${esc(n.ongoing ? "Reunión en curso" : "Próxima reunión")}: ${esc(n.e.subject)}, ${esc(when)}. Ver detalle">
    <span class="pill-ic" aria-hidden="true">${icon("video", 16)}</span><span class="mono pill-num">${esc(T.localTime(new Date(n.e.start)))}</span>${wide ? `<span class="ellipsis pill-title">${esc(n.e.subject)}</span>` : ""}<span class="muted pill-when">${esc(when)}</span></button>`;
}
function meetPop() {
  const n = nextMeet();
  if (!n) return "";
  const e = n.e, today = T.localDateKey();
  const lead = (S.settings && S.settings.prepLeadMinutes) || 120;
  const evs = (S.calendar && S.calendar.events) || [];
  // Nota de preparación: solo si un ítem del plan de hoy está ligado a esta reunión.
  const prepIt = (((S.plan && S.plan.days) || {})[today] || []).find((it) => it.meetingRef && !it.done && (computePrep(it, evs, lead).meeting || {}).id === e.id);
  const prep = prepIt ? `<div class="note note-brand"><span class="ctime">${esc(describePrep(computePrep(prepIt, evs, lead)))}</span><span class="sm">${esc(prepIt.text)}</span></div>` : "";
  const org = e.organizer && e.organizer.name ? ` · ${esc(e.organizer.name)}` : "";
  return `<div class="lg-glass pop" data-level="3" role="dialog" aria-label="${n.ongoing ? "Reunión en curso" : "Próxima reunión"}" id="pop-meet" style="width:320px">
    <div class="row between"><span class="eyebrow brand">${n.ongoing ? "Reunión en curso" : "Próxima reunión"}</span>${chip("brand", n.day, { icon: "clock" })}</div>
    <div><p class="pop-big" data-countdown>${n.ongoing ? "Termina en " : "En "}${esc(T.formatCountdown(n.ms))}</p><p class="pop-what">${esc(e.subject)}</p><p class="sm muted pop-meta">${esc(evRange(e))}${org}</p></div>
    ${prep}
    <div class="actions">${e.teamsUrl ? `<a class="lg-btn lg-btn-glass" data-size="sm" href="${esc(e.teamsUrl)}" target="_blank" rel="noopener noreferrer">${icon("video")}<span>Unirme en Teams</span></a>` : ""}<a class="lg-btn lg-btn-ghost" data-size="sm" href="#/calendario"><span>Ver en el calendario</span></a></div>
  </div>`;
}
function dayPill() {
  if (S.route !== "hoy" || isWide()) return "";
  const items = (((S.plan && S.plan.days) || {})[T.localDateKey()]) || [];
  return `<button type="button" class="pill" data-day-toggle aria-expanded="${Boolean(S.hoy.dayOpen)}" aria-controls="hoy-day">
    <span class="pill-ic" aria-hidden="true">${icon("list", 16)}</span><span class="tb-txt">Mi día</span>${items.length ? `<span class="mono muted pill-sub">${items.filter((i) => i.done).length}/${items.length}</span>` : ""}</button>`;
}
/** Texto de la pastilla de uso: "37 % · 5 h · 44 % sem."; en modo ahorro la segunda parte es "ahorro". */
function usageLabel(fivePct, weekPct, saving) {
  const none = (v) => v === null || v === undefined;
  const five = none(fivePct) ? "sin dato" : `${fivePct} % · 5 h`;
  if (saving) return none(fivePct) ? "sin dato" : `${five} · ahorro`;
  return none(weekPct) ? five : `${five} · ${weekPct} % sem.`;
}
/** La pastilla "Buscar o pedir" abre la misma paleta que Ctrl+K. */
function searchPill() {
  return `<button type="button" class="pill pill-search" data-open-palette aria-label="Buscar o pedir. Atajo Control K"><span class="pill-ic" aria-hidden="true">${icon("search", 16)}</span><span class="pill-search-txt">Buscar o pedir</span><kbd class="kbd">Ctrl K</kbd></button>`;
}
function usagePill() {
  const v = usageView(S.usage, new Date());
  const w = v.five_hour;
  const a = S.status && S.status.assistant;
  const on = Boolean(a && a.on);
  const sv = savingUI();
  const label = usageLabel(w.pct, v.seven_day.pct, sv.on);
  return `<button type="button" class="pill pill-usage"${sv.on ? ` title="${esc(savingText(sv) + " El chat sigue con tu modelo; lo de fondo pasa a Haiku.")}"` : ""} data-pop="usage" aria-expanded="${popOpen === "usage"}" aria-controls="pop-usage" aria-label="Uso de Claude ${esc(label)}, asistente ${on ? "activo" : "en pausa"}. Ver detalle">
    <svg class="ring" viewBox="0 0 24 24" width="22" height="22" aria-hidden="true"><circle cx="12" cy="12" r="9" class="ring-bg"></circle><circle cx="12" cy="12" r="9" class="ring-fg" data-level="${w.level}" style="stroke-dasharray:${H.ringDash(w.pct)}"></circle></svg>
    <span class="pill-num pill-usage-num">${esc(label)}</span><span class="dot" data-tone="${on ? "success" : "muted"}"></span></button>`;
}
/** Conversación abierta en el chat: su metadato (costo, minutos de caliente) de GET /api/chat. */
const convMeta = () => (S.chat.conv && S.chat.convs.find((c) => c.id === S.chat.conv.id)) || null;
function liveState() {
  const meta = convMeta();
  return H.liveLine({ streaming: S.chat.streaming, hasConv: Boolean(S.chat.conv && S.chat.conv.messages.length), warmMin: meta ? meta.warmMin : undefined });
}
/** Línea del modo ahorro y del dato viejo para el popover y Ajustes; "" si no hay nada que decir. */
function savingLine() {
  const sv = savingUI();
  const parts = [savingText(sv), sv.stale ? `Dato de uso de hace ${sv.staleHours} h: no prende ni apaga el modo ahorro.` : ""].filter(Boolean);
  return parts.length ? `<p class="xs saving-line">${parts.map(esc).join(" ")}</p>` : "";
}
/** El dinero va chico y como equivalente: lo principal es el % del límite. */
function usageEquivLine(usd) {
  return `equivalente ${usd || "US$ 0,00"}`;
}
function usagePop() {
  const v = usageView(S.usage, new Date());
  const wk = H.wakesView(S.status && S.status.wakes);
  const ll = liveState();
  const convToday = H.formatUsd(H.costOn(S.chat.conv && S.chat.conv.messages, T.localDateKey(), (ts) => T.localDateKey(new Date(ts))));
  const ct = (S.status && S.status.costToday) || {};
  const tok = ct.inputTokens || ct.outputTokens ? `${H.formatTokens(ct.inputTokens || 0)} de entrada, ${H.formatTokens(ct.outputTokens || 0)} de salida` : "";
  const theme = document.documentElement.dataset.theme;
  const pOn = Boolean(S.status && S.status.personalToday), wOn = !(S.settings && S.settings.widget === false);
  const urow = (label, pct, level, meta, valText) => `<div class="urow" data-level="${level}"><div class="uhead"><span>${label}</span><span class="mono xs">${valText}</span></div><div class="ubar" role="meter" aria-label="${label}" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${pct ?? 0}"><i style="width:${pct ?? 0}%"></i></div><span class="xs muted">${meta}</span></div>`;
  return `<div class="lg-glass pop" data-level="3" role="dialog" aria-label="Uso y estado" id="pop-usage" style="width:320px">
    <div class="row between"><span class="sm">Asistente</span>${assistantChip()}</div>
    <div class="row between" style="gap:12px">
      <span class="row" style="gap:8px"><span class="sm" id="l-pop-personal">Sin trabajo hoy</span><button type="button" class="switch" role="switch" aria-checked="${pOn}" aria-labelledby="l-pop-personal" data-personal-mode="${pOn ? "off" : "on"}"></button></span>
      <span class="row" style="gap:8px"><span class="sm" id="l-pop-widget">Widget</span><button type="button" class="switch" role="switch" aria-checked="${wOn}" aria-labelledby="l-pop-widget" data-pop-widget></button></span>
    </div>
    ${["five_hour", "seven_day"].map((k) => { const w = v[k]; return urow(k === "five_hour" ? "Sesión de 5 h" : "Semanal", w.pct, w.level, `${w.levelText ? `<strong>${esc(w.levelText)}.</strong> ` : ""}${esc(w.reset)}`, w.pct === null ? "sin dato" : w.pct + " %"); }).join("")}
    ${savingLine()}
    ${urow("Despertares automáticos hoy", wk.pct, wk.pct >= 100 ? "danger" : "ok", wk.off ? "Apagados en Ajustes: lo que contestan las sesiones espera tu próximo mensaje" : "Pasado el tope, lo que contestan las sesiones espera tu próximo mensaje", esc(wk.text))}
    <hr class="divider">
    <div class="col" style="gap:6px">
      <span class="row sm"><span class="dot" data-tone="${ll.tone}"></span>${esc(ll.text)}</span>
      ${ll.tone === "success" ? `<span class="xs muted">Procesar una respuesta ahora sale barato. Después se enfría y la retomo en una sesión nueva con un resumen; si hace falta todo el contexto, tenés "Retomar completo".</span>` : ""}
      <span class="xs muted">Esta conversación hoy: <span class="mono ink">${esc(usageEquivLine(convToday))}</span></span>
      ${H.formatUsd(ct.usd) || tok ? `<span class="xs muted">Hoy en total: <span class="mono ink">${esc(usageEquivLine(H.formatUsd(ct.usd)))}</span>${tok ? ` · ${esc(tok)}` : ""}</span>` : ""}
    </div>
    <hr class="divider">
    <div class="row between"><span class="xs muted">${esc(v.updated)}</span><span class="row" style="gap:4px">${btn(theme === "light" ? "Pasar a Noche" : "Pasar a Niebla", { variant: "ghost", size: "sm", icon: theme === "light" ? "moon" : "sun", iconOnly: true, attrs: "data-theme-toggle" })}${btn("Cerrar por hoy", { variant: "ghost", size: "sm", icon: "power", attrs: "data-close-today" })}</span></div>
  </div>`;
}
function renderTopbar() {
  const bar = $("#topbar");
  if (!bar) return;
  // Si el foco estaba en la barra, vuelve al mismo control después de redibujar.
  const f = bar.contains(document.activeElement) ? document.activeElement : null;
  const key = f && (f.dataset.pop ? `[data-pop="${f.dataset.pop}"]` : f.hasAttribute("data-day-toggle") ? "[data-day-toggle]" : f.getAttribute("href") ? `[href="${f.getAttribute("href")}"]` : null);
  const wide = isWide();
  bar.innerHTML = `<span class="lg-brand-mark owl" aria-hidden="true"><img src="/icon.svg" alt=""></span>${wide ? `<span class="lg-brand-name brand-name">${esc(S.profile.appName)}</span>` : ""}
    <nav class="tabs" aria-label="Secciones">${TABS.map((t) => { const c = t.count ? t.count() : 0; return `<a href="#/${t.to}"${S.route === t.to ? ' aria-current="page"' : ""}>${esc(t.label)}${c ? `<span class="count" aria-label="${c} ${c === 1 ? "cosa te espera" : "cosas te esperan"}">${c}</span>` : ""}</a>`; }).join("")}</nav>
    ${searchPill()}
    <span class="grow"></span>
    ${meetPill(wide)}${dayPill()}${savingChips()}${usagePill()}
    <a class="icon-link" href="#/ajustes" aria-label="Ajustes" title="Ajustes"${S.route === "ajustes" ? ' aria-current="page"' : ""}>${icon("sliders")}</a>
    ${popOpen === "meet" ? meetPop() : popOpen === "usage" ? usagePop() : ""}`;
  placePop();
  if (key) { const el = $(key, bar); if (el) el.focus(); }
}
/** El popover queda debajo de su pastilla, alineado por la derecha. */
function placePop() {
  const bar = $("#topbar"), pop = bar && $(".pop", bar), pill = popOpen && bar && $(`[data-pop="${popOpen}"]`, bar);
  if (!pop) return;
  if (!pill) { popOpen = null; pop.remove(); return; }
  const br = bar.getBoundingClientRect(), pr = pill.getBoundingClientRect();
  pop.style.right = Math.max(0, br.right - pr.right) + "px";
}
function closePop(focusPill = false) {
  if (!popOpen) return;
  const was = popOpen;
  popOpen = null;
  renderTopbar();
  if (focusPill) { const b = $(`#topbar [data-pop="${was}"]`); if (b) b.focus(); }
}
async function topClick(e) {
  const p = e.target.closest("[data-pop]");
  if (p) {
    popOpen = popOpen === p.dataset.pop ? null : p.dataset.pop;
    renderTopbar();
    const b = $(`#topbar [data-pop="${p.dataset.pop}"]`);
    if (b) b.focus();
    return;
  }
  if (e.target.closest("[data-open-palette]")) { if (popOpen) closePop(); if (!S.off) openPalette(); return; }
  if (e.target.closest("[data-day-toggle]")) { popOpen = null; toggleDay(); return; }
  if (e.target.closest("[data-theme-toggle]")) {
    const next = document.documentElement.dataset.theme === "light" ? "dark" : "light";
    applyTheme(next); renderTopbar();
    try { S.settings = await api("PUT", "/api/settings", { theme: next }); } catch (err) { toast(err.message, "danger"); }
    if (S.route === "ajustes") render();
    return;
  }
  if (e.target.closest("[data-close-today]")) { closePop(); confirmCloseToday(); return; }
  const pm = e.target.closest("[data-personal-mode]");
  if (pm) { pm.disabled = true; return setPersonalMode(pm.dataset.personalMode === "on"); }
  const pw = e.target.closest("[data-pop-widget]");
  if (pw) {
    const on = pw.getAttribute("aria-checked") !== "true";
    pw.setAttribute("aria-checked", String(on));
    try { S.settings = await api("PUT", "/api/settings", { widget: on }); } catch (err) { toast(err.message, "danger"); }
    renderTopbar();
    return;
  }
  if (e.target.closest("a[href]")) popOpen = null; // el router redibuja la barra sin popover
}
// Clic afuera cierra el popover de la barra.
document.addEventListener("mousedown", (e) => {
  if (popOpen && !e.target.closest("#topbar .pop, #topbar [data-pop]")) closePop();
});
const renderSidebar = renderTopbar; // nombre viejo: Ajustes y otras vistas lo siguen llamando

// ---------- datos ----------
async function loadProfile() {
  try { S.profile = { ...S.profile, ...(await api("GET", "/api/profile")) }; } catch { /* server viejo: quedan los genéricos */ }
  document.documentElement.lang = S.profile.htmlLang || "es";
}
async function loadAll() {
  await loadProfile();
  const [status, plan, calendar, inbox, personal, novedades] = await Promise.all([api("GET", "/api/status"), api("GET", "/api/plan"), api("GET", "/api/calendar"), api("GET", "/api/inbox"), api("GET", "/api/personal"), api("GET", "/api/novedades")]);
  Object.assign(S, { status, plan, calendar, inbox, personal, novedades, settings: status.settings });
  await Promise.all([loadNotes(), loadQueue(), loadSessions(), loadWeekly()]);
  try { const u = await api("GET", "/api/usage"); S.usage = u.usage; S.saving = u.saving || null; } catch { S.usage = null; S.saving = null; }
  applyTheme(status.settings.theme);
  if (status.closing && status.closing.pending) openClosing();
}
async function loadNotes() {
  try { S.notes = await api("GET", "/api/notes"); } catch { S.notes = null; }
}
// Repaso del viernes (el más reciente): sin repaso o con un server viejo queda null.
async function loadWeekly() {
  try { S.weekly = (await api("GET", "/api/weekly")).weekly || null; } catch { S.weekly = null; }
}
// Cola "Te necesitan" y registro de sesiones: con un server viejo (sin esos endpoints) quedan vacíos.
async function loadQueue() {
  try { S.queue = (await api("GET", "/api/queue")).items || []; } catch { S.queue = S.queue || []; }
}
async function loadSessions() {
  try {
    const r = await api("GET", "/api/sessions");
    S.sessions = r.sessions || [];
    S.gh = r.gh || null;
  } catch { S.sessions = S.sessions || []; }
}
/** Barra de git de una sesión (rama, commits de hoy, sin commitear, PR y CI): "" si no hay datos. */
function gitBarHtml(s) {
  const parts = H.gitBar(s);
  if (!parts.length) return "";
  return `<span class="gitbar">${parts.map((p) => `<span class="gitbar-part${p.mono ? " mono" : ""}" data-tone="${p.tone}">${esc(p.text)}</span>`).join("")}</span>`;
}
/** Aviso de gh (sin instalar, sin sesión o con error): "" si anda. */
function ghStatusHtml() {
  const t = H.ghStatusText(S.gh);
  return t ? `<p class="xs gh-status" data-tone="warning">${icon("alert", 14)}<span>${esc(t)}</span></p>` : "";
}
async function loadAgents() {
  try { S.agents = await api("GET", "/api/agents"); } catch (e) { S.agents = { messages: [], sessions: [], projects: [], error: e.message }; }
}

// ---------- vista: Hoy ----------
// Tres partes que se repintan por separado: #hoy-left (Te necesitan y Sesiones), #chat-host (chat)
// y #hoy-day (Mi día: columna en ancho, panel en angosto). Así un aviso nuevo no tira el chat.
const SRC_LABEL = { teams: "Teams", outlook: "Outlook", asistente: "Asistente" };
function todayEvents() {
  const own = ((S.personal && S.personal.events) || []).map((e) => ({ id: e.id, subject: e.title, start: e.start, end: e.end, isAllDay: false, kind: "personal", notes: e.notes || "", focus: e.focus === true }));
  return T.groupEventsByDay([...((S.calendar && S.calendar.events) || []), ...own]).get(T.localDateKey()) || [];
}
function fullState(n) {
  const f = n.full;
  if (!f) return "";
  if (f.status === "leyendo") return `<p class="xs muted row"><span class="lg-spinner" aria-hidden="true"></span> Leyendo el mensaje completo en Teams</p>`;
  if (f.status === "cupo") return `<p class="xs muted">Hoy ya se usó el cupo para leer completos (Ajustes).</p>`;
  if (f.status === "no-encontrado") return `<p class="xs muted">No encontré el mensaje completo.</p>`;
  if (f.status === "error") return `<p class="xs muted">No pude leer el mensaje completo: ${esc(f.error || "")}</p>`;
  return "";
}
/** ¿El asistente mira trabajo ahora? Apagado por vacaciones, fuera de horario, "sin trabajo hoy" o cerrado por hoy. */
const workOn = () => !(S.status && S.status.assistant && S.status.assistant.on === false);
/** Próximo día de trabajo, para los rótulos de lo que espera. */
const nextWd = () => H.nextWorkday(T.localDateKey(), { workdays: (S.settings && S.settings.workdays) || undefined, vacationUntil: (S.settings && S.settings.vacationUntil) || null });
/** Estado de hoy (laboral o libre) que usan la tarjeta de estado y el panel Mi día. */
function todayStatus() {
  const st = S.status || {};
  const a = st.assistant || {};
  return H.dayStatus({ reason: a.reason || null, workToday: Boolean(st.workToday), todayKey: T.localDateKey(), closeTime: (S.settings && S.settings.closeTime) || "18:00", next: nextWd() });
}
/** Tarjeta de estado del día: cómo está hoy el asistente, el botón para cambiarlo y, en horario laboral, los problemas. */
function dayCardHtml() {
  const st = S.status;
  if (!st) return "";
  const d = todayStatus();
  const act = d.action === "cut" ? btn("Cortar por hoy", { variant: "glass", size: "sm", attrs: 'data-personal-mode="on"' })
    : d.action === "work" ? btn("Trabajar hoy", { variant: "glass", size: "sm", attrs: 'data-work-today="on"' })
    : d.action === "ajustes" ? `<a class="lg-btn lg-btn-glass" data-size="sm" href="#/ajustes"><span>Abrir Ajustes</span></a>` : "";
  const nv = S.novedades;
  const issues = [];
  const chipFor = (attr, id, label) => `<button type="button" class="issue" aria-expanded="${S.hoy.issue === id}" ${attr}>${icon("alert", 16)}<span>${label}</span></button>`;
  const more = {};
  if (d.mode === "laboral") {
    if (nv && nv.teamsRunning === false) {
      issues.push(chipFor('data-issue="teams"', "teams", "Teams cerrado"));
      more.teams = "Dejalo abierto (minimizado o en la bandeja) para que el asistente se entere de los mensajes.";
    }
    if (nv && nv.watcher && nv.watcher.available === false) {
      issues.push(chipFor('data-issue="watcher"', "watcher", "Sin notificaciones de Windows"));
      more.watcher = "No puedo leer las notificaciones de Windows." + (nv.watcher.error ? " " + esc(nv.watcher.error) : "");
    }
  }
  const openIssue = S.hoy.issue && more[S.hoy.issue] ? `<p class="issue-more" role="status">${more[S.hoy.issue]}</p>` : "";
  return `<section class="lg-glass now-card" data-level="1" data-mode="${d.mode}" aria-label="Cómo está tu día">
    <div class="now-top"><span class="now-ic" aria-hidden="true">${icon(d.mode === "libre" ? "moon" : "calendar", 20)}</span><div><p class="now-t">${esc(d.title)}</p><p class="now-s">${esc(d.sub)}</p></div>${act}</div>
    ${issues.length ? `<div class="issues">${issues.join("")}${openIssue}</div>` : ""}</section>`;
}
async function setWorkToday(on) {
  try {
    await api("POST", "/api/work-today", { on });
    S.status = await api("GET", "/api/status");
    renderTopbar(); paintLeft();
    toast(on ? "Listo: hoy trabajás" : "Hoy vuelve a ser día libre", "info");
  } catch (err) { toast(err.message, "danger"); }
}
async function setPersonalMode(on) {
  try {
    await api("POST", "/api/personal-mode", { on });
    S.status = await api("GET", "/api/status");
    renderTopbar(); paintLeft();
    if (S.route === "ajustes") paintAj();
    toast(on ? "Listo: sin trabajo hasta las 00:00" : "Sin trabajo hoy apagado", "info");
  } catch (err) { toast(err.message, "danger"); }
}
// ----- Te necesitan -----
/** Tarjetas de la cola: sesiones, mensajes para responder y novedades importantes sin ver. */
const hoyQueue = () => H.buildQueue({ queue: S.queue || [], inbox: (S.inbox && S.inbox.items) || [], novedades: (S.novedades && S.novedades.items) || [] });
/** La cola partida: lo que va ahora y, fuera de horario, lo de trabajo que espera al próximo día hábil. */
const queueSplit = () => H.splitQueue(hoyQueue(), workOn());
/** Las tarjetas que se ven: Ahora, o lo que espera cuando elegís el otro lado del selector. */
function shownQueue() {
  const { now, later } = queueSplit();
  return !workOn() && S.hoy.qFilter === "later" ? later : now;
}
function openCardId(cards) {
  const o = S.hoy.open;
  if (o === null) return null;
  return cards.some((c) => c.id === o) ? o : (cards[0] ? cards[0].id : null);
}
const fullLeft = () => H.fullReadsLeft({ max: S.settings && S.settings.fullReadDailyMax, fullReads: S.novedades && S.novedades.fullReads, today: T.localDateKey() });
function cardBody(c, em) {
  const p = (label, attrs, ic) => btn(label, { size: "sm", icon: ic, variant: em, attrs: `${attrs} data-primary` }); // la acción primaria de la tarjeta
  const qid = esc(c.id), qfull = S.hoy.full.has(c.id);
  const quote = c.quote ? `<p class="quote"${qfull ? "" : ' data-clamp="true"'}>${esc(c.quote)}</p>${H.isLongQuote(c.quote) ? `<button type="button" class="more" data-q-full="${qid}">${qfull ? "Ver menos" : "Ver completo"}</button>` : ""}` : "";
  if (c.src === "inbox") {
    const it = c.item, id = esc(it.id);
    const r = H.inboxReply(it);
    const orig = (label) => (r.link ? `<a class="lg-btn lg-btn-ghost" data-size="sm" href="${esc(r.link)}" target="_blank" rel="noopener noreferrer">${icon("external")}<span>${label}</span></a>` : "");
    const app = it.source === "outlook" ? "Outlook" : "Teams";
    const follow = btn("Avisame si no contesta", { variant: "glass", size: "sm", icon: "clock", attrs: `data-inbox-follow="${id}"` });
    if (r.mode === "none") return `${quote}<div class="actions">${p("Marcar respondido", `data-inbox="${id}"`, "check")}${follow}${orig(`Abrir en ${app}`)}</div>`;
    const draft = `<span class="xs muted row draft-label">${icon("sparkle", 14)}Borrador del asistente</span><p class="reply">${esc(r.copy || c.draft)}</p>`;
    if (S.hoy.asked.has(it.id)) {
      return `${quote}${draft}<p class="sm strong" role="status">¿Lo mandaste?</p>
      <div class="actions">${p("Sí, lo mandé", `data-inbox="${id}"`, "check")}${follow}${btn("Todavía no", { variant: "ghost", size: "sm", attrs: `data-reply-undo="${id}"` })}</div>`;
    }
    return `${quote}${draft}
      <div class="actions">${p(r.label, `data-reply="${id}"`, r.mode === "chat" || r.mode === "mail" ? "external" : "copy")}${btn("Marcar respondido", { variant: "glass", size: "sm", attrs: `data-inbox="${id}"` })}${r.mode === "chat" ? orig("Ver el mensaje original") : r.mode === "mail" ? orig("Ver el mail original") : ""}</div>`;
  }
  if (c.src === "nov") {
    const n = c.item, isCal = n.source === "calendario";
    const reading = n.full && n.full.status === "leyendo";
    const cut = c.cut && !reading && !(n.full && n.full.status === "cupo") ? `<span class="xs muted">El aviso de Windows vino recortado. Leerlo completo usa 1 de las ${fullLeft()} lecturas que te quedan hoy.</span>` : "";
    const canRead = c.cut && c.canFull && !reading && fullLeft() > 0;
    const ask = isCal ? `<a class="lg-btn lg-btn-${canRead ? "glass" : em}" data-size="sm" href="#/calendario"${canRead ? "" : " data-primary"}>${icon("calendar")}<span>Ver en el calendario</span></a>`
      : canRead ? btn("Preguntarle al asistente", { variant: "glass", size: "sm", attrs: `data-nov-ask="${esc(n.id)}"` }) : p("Preguntarle al asistente", `data-nov-ask="${esc(n.id)}"`, "chat");
    return `${quote}${cut}${fullState(n)}<div class="actions">${canRead ? p("Leer completo", `data-nov-full="${esc(n.id)}"`, "eye") : ""}${ask}${btn("Vista", { variant: "ghost", size: "sm", attrs: `data-nov-one="${esc(n.id)}"` })}</div>`;
  }
  const it = c.item;
  // 3.3: sesión trabada. El recordatorio va por "Pedile a" (cierra la tarjeta); traer la terminal no la cierra.
  if (c.kind === "stuck") {
    const id = esc(it.id);
    return `${quote}<div class="actions">${p("Mandarle un recordatorio", `data-q-remind="${id}"`, "send")}${btn("Traer su terminal", { variant: "glass", size: "sm", icon: "external", attrs: `data-q-focus="${id}"` })}${btn("Ignorar", { variant: "ghost", size: "sm", attrs: `data-q-discard="${id}"` })}</div>`;
  }
  if (c.kind === "cold") {
    // El costo va como % del límite de 5 h (lo usado de la ventana sobre lo gastado en ella); sin ese dato, en US$.
    const ratio = H.fiveHourRatio({ pct: usageView(S.usage, new Date()).five_hour.pct, usd: S.status && S.status.costToday && S.status.costToday.usdFiveHour });
    const pctLabel = H.costPctLabel(null, c.estimateUsd, ratio);
    const est = pctLabel ? `${pctLabel} de tu límite de 5 h` : H.formatUsd(c.estimateUsd);
    return `${quote}${c.note ? `<p class="xs muted">${esc(c.note)}</p>` : ""}<div class="note note-warning"><span class="xs strong">La conversación está fría</span><span class="xs">Procesarla ahora arranca una sesión nueva con un resumen${est ? ` (unos ${esc(est)})` : ""}. Si esperás, la leo junto con tu próximo mensaje, sin costo extra.</span></div>
      <div class="actions">${p("Leerla con mi próximo mensaje", `data-q-later="${esc(it.id)}"`)}${btn("Procesar ahora", { variant: "glass", size: "sm", attrs: `data-q-process="${esc(it.id)}"` })}</div>`;
  }
  const opts = c.options.map((o, i) => (i === 0 ? p(o.label, `data-q-opt="${esc(it.id)}|0"`) : btn(o.label, { variant: "glass", size: "sm", attrs: `data-q-opt="${esc(it.id)}|${i}"` }))).join("");
  const afterBtn = c.kind === "planner" ? btn("Después", { variant: "glass", size: "sm", attrs: `data-q-later="${esc(it.id)}"` }) : "";
  return `${quote}<div class="actions">${opts || p("Visto", `data-q-later="${esc(it.id)}"`, "check")}${afterBtn}${btn("Descartar", { variant: "ghost", size: "sm", attrs: `data-q-discard="${esc(it.id)}"` })}</div>`;
}
function cardHtml(c, open, em) {
  const meta = [c.where, c.at ? relTime(c.at) : ""].filter(Boolean).join(" · ");
  return `<article class="qcard" data-open="${open}" data-tone="${c.tone}">
    <button type="button" class="qhead" aria-expanded="${open}"${open ? ` aria-controls="qb-${esc(c.id)}"` : ""} data-q-toggle="${esc(c.id)}">
      <span class="qicon" data-tone="${c.tone}" aria-hidden="true">${icon(c.icon)}</span>
      <span class="grow col qtext"><span class="xs strong qkind">${esc(c.label)}</span><span class="qtitle">${esc(c.title)}</span>${meta ? `<span class="qmeta">${esc(meta)}</span>` : ""}</span>
      <span class="chev" aria-hidden="true">${icon("chevron-down", 16)}</span>
    </button>
    ${open ? `<div class="qbody" id="qb-${esc(c.id)}">${cardBody(c, em)}</div>` : ""}
  </article>`;
}
function queueHtml() {
  const on = workOn(), { later } = queueSplit(), next = nextWd();
  const showLater = !on && S.hoy.qFilter === "later";
  const cards = shownQueue(), open = openCardId(cards);
  const ta = $("#ta");
  const em = H.emphasis(Boolean(ta && ta.value.trim())).card;
  const unseenNov = cards.filter((c) => c.src === "nov").length;
  let body;
  if (!cards.length) {
    const n = nextMeet();
    const nx = n && n.isToday && !n.ongoing ? `Lo próximo es ${esc(n.e.subject)} a las ${esc(T.localTime(new Date(n.e.start)))}. ` : "";
    body = `<div class="lg-empty q-empty"><span class="lg-empty-orb">${icon("check")}</span><p class="lg-empty-title">Nada te espera</p><p class="lg-empty-text">${nx}Te aviso por el widget si llega algo.</p></div>`;
  } else body = cards.map((c) => cardHtml(c, c.id === open, em)).join("");
  const seg = on ? "" : `<div class="seg-sm" role="group" aria-label="Qué mostrar"><button type="button" data-q-filter="now" aria-pressed="${!showLater}">Ahora</button><button type="button" data-q-filter="later" aria-pressed="${showLater}">${esc(next.short)} · ${later.length}</button></div>`;
  const wait = !on && !showLater && later.length ? `<div class="q-wait">${icon("clock", 16)}<span class="grow">${later.length} de trabajo esperan ${esc(next.until)} (Teams, Outlook, Planner)</span><button type="button" class="more" data-q-filter="later">Ver</button></div>` : "";
  return `<section class="lg-glass panel q-panel" data-level="1" aria-labelledby="t-need">
    <div class="phead"><h2 class="ptitle" id="t-need" tabindex="-1">Te necesitan</h2>${cards.length ? `<span class="count">${cards.length}</span>` : ""}<span class="grow"></span>${seg}${unseenNov > 1 ? btn("Marcar todas vistas", { variant: "ghost", size: "sm", icon: "check", attrs: "data-nov-all" }) : ""}</div>
    <div class="qlist">${body}</div>${wait}</section>`;
}

// ----- Sesiones -----
function sessionsHtml() {
  // Las cerradas van al final; dentro de cada grupo, la actividad más reciente primero.
  const list = (S.sessions || []).slice().sort((a, b) => (a.state === "cerrada") - (b.state === "cerrada") || String(b.lastInAt || b.lastOutAt || "").localeCompare(String(a.lastInAt || a.lastOutAt || "")));
  const rowHtml = (s) => {
    const st = H.sessionStateMeta(s.state);
    const what = [s.project, s.lastSummary].filter(Boolean).join(" · ");
    return `<button type="button" class="srow" data-sess="${esc(s.name)}"><span class="dot" data-tone="${st.tone}" aria-hidden="true"></span><span class="handle ellipsis">${esc(s.name)}</span><span class="xs strong sstate" data-tone="${st.tone}">${esc(st.label)}</span>${what ? `<span class="what">${esc(what)}</span>` : ""}${gitBarHtml(s)}</button>`;
  };
  const rows = list.length ? "" : S.sessions ? `<p class="sm muted s-empty">No hay sesiones registradas.</p>` : skeleton(3);
  const sum = S.sessions ? H.sessionsSummary(S.sessions) : null;
  const dots = sum ? sum.dots.map((t) => `<span class="dot" data-tone="${t}"></span>`).join("") : "";
  const open = S.hoy.sesOpen;
  const rowsShown = list.length ? list.slice(0, 3).map((s) => rowHtml(s)).join("") : rows;
  return `<section class="lg-glass s-bar" data-level="1" aria-label="Sesiones">
    <button type="button" class="ses-h" aria-expanded="${open}" data-ses-toggle><span class="ses-title">Sesiones</span><span class="dots" aria-hidden="true">${dots}</span><span class="xs muted grow">${esc(sum ? sum.text : "Cargando…")}</span><span class="chev" aria-hidden="true">${icon("chevron-down", 16)}</span></button>
    ${open ? `<div class="ses-body">${rowsShown}${ghStatusHtml()}<div class="ses-foot"><a class="more" href="#/sesiones">Ver todas en Sesiones</a>${btn("Abrir", { variant: "ghost", size: "sm", icon: "plus", attrs: "data-sess-open" })}</div></div>` : ""}</section>`;
}
function openSessionDialog() {
  const d = openDialog({
    title: "Abrir una sesión", icon: "agents",
    description: "Abre un Claude Code aparte en el proyecto, con este primer pedido.",
    body: `<div class="lg-field"><label class="lg-field-label" for="ses-project">Proyecto</label><input id="ses-project" class="lg-input" type="text" autocomplete="off" placeholder="Acme"></div>
      <div class="lg-field"><label class="lg-field-label" for="ses-text">Qué tiene que hacer</label><textarea id="ses-text" class="lg-input lg-textarea" rows="3"></textarea></div>`,
    actions: `${btn("Cancelar", { variant: "ghost", attrs: "data-close" })}${btn("Abrir", { variant: "primary", icon: "plus", attrs: "data-save" })}`,
  });
  $("[data-close]", d.el).addEventListener("click", d.close);
  $("#ses-project", d.el).focus();
  $("[data-save]", d.el).addEventListener("click", async (e) => {
    const project = $("#ses-project", d.el).value.trim(), text = $("#ses-text", d.el).value.trim();
    if (!project || !text) { toast("Falta el proyecto o el pedido.", "danger"); return; }
    e.currentTarget.disabled = true;
    try {
      const r = await api("POST", "/api/sessions/open", { project, text });
      d.close();
      toast(r.summary || "Sesión abierta", "success");
      await loadSessions(); paintLeft();
    } catch (err) { e.currentTarget.disabled = false; toast(err.message, "danger"); }
  });
}

// ----- Mi día -----
function timelineHtml() {
  const now = new Date();
  const evs = todayEvents().map((e) => {
    const own = e.kind === "personal";
    return { id: e.id, kind: own ? "personal" : "outlook", allDay: Boolean(e.isAllDay), time: e.isAllDay ? "Día" : T.localTime(new Date(e.start)), startMs: Date.parse(e.start), endMs: Date.parse(e.end), title: e.subject, focus: H.isFocusEvent(e), meta: own ? e.notes || "Calendario personal" : (e.organizer && e.organizer.name) || "" };
  });
  const rows = H.timelineRows(evs, { nowMs: now.getTime(), nowHHMM: T.localTime(now) }); // sin closeTime: el cierre va en su fila aparte
  const st = (r) => (r.current ? "current" : r.next ? "next" : r.past ? "past" : "later");
  const html = rows.map((r) => {
    const meta = r.current ? `Ahora · hasta las ${T.localTime(new Date(r.endMs))}` : r.meta;
    const inner = `<span class="mono xs tl-time">${esc(r.time)}</span><span class="tl-rail" aria-hidden="true"><span class="tl-dot"></span></span><span class="tl-main"><span class="sm tl-title">${esc(r.title)}${r.focus ? ` ${chip("brand", "Foco", { icon: "moon" })}` : ""}${r.current ? ' <span class="sr-only">(ahora)</span>' : ""}</span>${meta ? `<span class="xs muted">${esc(meta)}</span>` : ""}</span>`;
    return `<button type="button" class="tl" data-state="${st(r)}" data-kind="${r.kind}" data-ev="${esc(r.id)}">${inner}</button>`;
  }).join("");
  const libre = todayStatus().mode === "libre", close = S.settings && S.settings.closeTime;
  const empty = !evs.length
    ? libre ? `<div class="day-empty">${icon("moon", 16)}<span class="grow">Sin reuniones ni eventos. Es día libre: hoy no hay cierre.</span></div>${btn("+ Evento personal", { variant: "ghost", size: "sm", attrs: "data-day-add-ev" })}`
      : `<div class="day-empty"><span class="grow">Sin reuniones hoy.</span></div>`
    : "";
  const closeRow = !libre && close ? `<div class="closerow">${icon("power", 16)}<span class="grow">${esc(close)} · Cierre del día</span><button type="button" class="more" data-closing-open>Ver</button></div>` : "";
  return `<section aria-labelledby="h-day-hoy"><p class="eyebrow" id="h-day-hoy">Hoy</p>${empty}${evs.length ? `<div class="tl-list">${html}</div>` : ""}${closeRow}</section>`;
}
function planHtml() {
  const days = (S.plan && S.plan.days) || {};
  const today = T.localDateKey();
  const key = days[today] && days[today].length ? today : Object.keys(days).filter((k) => k > today && days[k].length).sort()[0];
  if (!key) return `<div><p class="eyebrow">Plan de hoy</p><p class="xs muted">No hay plan cargado. Pedíselo al asistente en el chat.</p></div>`;
  const items = days[key];
  const label = key === today ? "Plan de hoy" : key === T.addDays(today, 1) ? "Plan de mañana" : `Plan del ${T.dayName(key)}`;
  const when = key === today ? "hoy" : key === T.addDays(today, 1) ? "mañana" : `el ${T.dayName(key)}`;
  const evs = (S.calendar && S.calendar.events) || [], lead = (S.settings && S.settings.prepLeadMinutes) || 120;
  const isOpen = S.hoy.planOpen ?? todayStatus().mode !== "libre";
  const done = items.filter((i) => i.done).length, pct = Math.round((done / items.length) * 100);
  const head = `<button type="button" class="plan-sh" data-plan-toggle aria-expanded="${isOpen}" aria-controls="plan-items"><span class="eyebrow grow">${label}</span><span class="mono xs brand-ink">${done}/${items.length}</span><span class="plan-chev muted" aria-hidden="true">${icon("chevron-down", 16)}</span></button><div class="plan-bar" aria-hidden="true"><i style="width:${pct}%"></i></div>`;
  if (!isOpen) return `<section>${head}<p class="xs muted plan-peek">${esc(H.planPeek(items, when))}</p></section>`;
  const rows = items.map((it) => {
    const v = H.planItemView(it), ik = `${esc(key)}|${esc(it.id)}`, on = S.hoy.planItem === it.id, isDone = Boolean(it.done);
    const time = it.meetingRef ? describePrep(computePrep(it, evs, lead)) : it.time || "";
    const inner = `<span class="plan-itt">${esc(v.title)}</span><span class="plan-tags">${time ? `<span class="ctime">${esc(time)}</span>` : ""}${v.project ? chip("neutral", v.project) : ""}${v.detail && !on ? `<span class="xs muted">Ver detalle</span>` : ""}</span>${v.detail && on ? `<span class="plan-itd">${esc(v.detail)}</span>` : ""}`;
    const body = v.detail ? `<button type="button" class="plan-itx" data-plan-open="${ik}" aria-expanded="${on}">${inner}</button>` : `<div class="plan-itx">${inner}</div>`;
    return `<div class="plan-it" data-done="${isDone}"><button type="button" class="plan-cb" role="checkbox" aria-checked="${isDone}" aria-label="${esc(v.title)}" data-plan="${ik}">${icon("check", 14)}</button>${body}${it.meetingRef ? btn("Anticipación", { variant: "ghost", size: "sm", icon: "clock", iconOnly: true, attrs: `data-lead="${ik}"` }) : ""}</div>`;
  }).join("");
  return `<section>${head}<div class="plan-items" id="plan-items">${rows}</div></section>`;
}
/** Mejoras para proponer: las notas abiertas (la más vieja primero) y las hechas hoy, tachadas. Sin notas, no se muestra. */
function notesHtml() {
  if (!NOTES || !S.notes) return "";
  const list = NOTES.visibleNotes(S.notes);
  if (!list.length) return "";
  const pending = list.filter((n) => !n.doneAt).length;
  return `<section class="col notes-col" aria-labelledby="h-day-mej"><div class="row"><p class="eyebrow grow" id="h-day-mej">Mejoras para proponer</p><span class="count" aria-label="${pending} ${pending === 1 ? "nota" : "notas"}">${pending}</span></div>${list.map((n) => {
    const live = !n.doneAt, long = H.isLongNote(n.text), open = live && S.hoy.noteFull.has(n.id), tid = `note-t-${esc(n.id)}`;
    // Toda nota abierta (no hecha) abre sus acciones con el botón, aunque sea corta; el corte a 2 líneas es solo de las largas cerradas.
    const more = live ? `<button type="button" class="more" data-note-full="${esc(n.id)}" aria-expanded="${open}" aria-controls="${tid}">${open ? "Menos" : "Ver más"}</button>` : "";
    const acts = open ? `<div class="row note-acts">${btn("Proponer", { variant: "glass", size: "sm", attrs: `data-note-propose="${esc(n.id)}"` })}${btn("Hecha", { variant: "ghost", size: "sm", attrs: `data-note-done="${esc(n.id)}"` })}</div>` : "";
    return `<div class="note"${n.doneAt ? " data-done" : ""}><span class="sm note-text" id="${tid}"${live && long && !open ? ' data-clamp="true"' : ""}>${n.doneAt ? '<span class="sr-only">Hecha hoy: </span>' : ""}${esc(n.text)}</span><div class="note-meta">${n.project ? chip("brand", n.project) : ""}<span class="xs muted grow">${n.doneAt ? "Hecha hoy" : esc(NOTES.noteAgeLabel(n))}</span>${more}</div>${acts}</div>`;
  }).join("")}</section>`;
}
/** Tarjeta del repaso del viernes: del viernes al lunes que propone, con su estado y el botón para verlo. */
function weeklyHtml() {
  const w = S.weekly;
  if (!H.weeklyCardVisible(w, T.localDateKey())) return "";
  const lines = H.weeklyLines(w.review);
  return `<div class="lg-glass close-card weekly-card" data-level="2"><p class="eyebrow brand">${esc(T.shortDate(w.review.start))} al ${esc(T.shortDate(w.review.end))} · Repaso de la semana</p>
    <ul class="weekly-lines sm">${lines.map((l) => `<li>${esc(l)}</li>`).join("")}</ul>
    <p class="sm">${esc(H.weeklyStatus(w))}</p>${btn("Ver el repaso", { variant: "glass", size: "sm", icon: "calendar", attrs: "data-weekly-open" })}</div>`;
}
/** Eventos del calendario (y los personales) normalizados para el encabezado de Mi día; sin cancelados. */
function dayHeaderEvents() {
  const today = T.localDateKey();
  const own = ((S.personal && S.personal.events) || []).map((e) => ({ subject: e.title, start: e.start, end: e.end, isAllDay: false, kind: "personal" }));
  return [...((S.calendar && S.calendar.events) || []), ...own].filter((e) => e && !e.isCancelled && !Number.isNaN(Date.parse(e.start))).map((e) => {
    const d = new Date(e.start), key = T.localDateKey(d);
    return { startMs: d.getTime(), endMs: Date.parse(e.end), title: e.subject, allDay: Boolean(e.isAllDay), kind: e.kind === "personal" ? "personal" : "outlook", dayLabel: `${T.dayName(key)} ${+key.slice(8, 10)}`, time: T.localTime(d), today: key === today };
  });
}
/** Encabezado de Mi día: título, chip del modo, Calendario (y Cerrar en el cajón) y la bajada. */
function dayHeadHtml(title, closeBtn = "") {
  const h = H.dayHeader({ mode: todayStatus().mode, nowMs: Date.now(), events: dayHeaderEvents() });
  return `<div class="day-head"><div class="row day-head-row"><h2 class="ptitle" id="t-day">${esc(title)}</h2>${chip(h.tone, h.chip)}<span class="grow"></span><a class="lg-btn lg-btn-ghost" data-size="sm" href="#/calendario">Calendario</a>${closeBtn}</div><p class="xs muted day-sub">${esc(h.sub)}</p></div>`;
}
function paintDay() {
  const slot = $("#hoy-day"), body = $(".hoy-body");
  if (!slot || !body) return;
  const wide = isWide();
  body.dataset.layout = wide ? "wide" : "narrow";
  const today = T.localDateKey(), dname = T.dayName(today);
  const title = `${dname.charAt(0).toUpperCase()}${dname.slice(1)} ${+today.slice(8, 10)}`;
  const prev = $(".day-scroll", slot), top = prev ? prev.scrollTop : 0;
  const f = slot.contains(document.activeElement) ? document.activeElement : null;
  const fk = f && [...f.attributes].find((a) => ["data-plan", "data-lead", "data-ev", "data-day-close", "data-closing-open", "data-weekly-open", "data-note-full", "data-note-propose", "data-note-done", "data-plan-toggle", "data-plan-open", "data-day-add-ev"].includes(a.name));
  const inner = `<div class="day-scroll">${timelineHtml()}${planHtml()}${notesHtml()}${weeklyHtml()}</div>`;
  if (wide) slot.innerHTML = `<aside class="lg-glass col-day" data-level="1" aria-labelledby="t-day">${dayHeadHtml(title)}${inner}</aside>`;
  else if (S.hoy.dayOpen) slot.innerHTML = `<div class="day-scrim" data-day-close></div><aside class="lg-glass day-drawer" data-level="3" id="day-drawer" role="dialog" aria-modal="false" aria-labelledby="t-day">${dayHeadHtml(title, btn("Cerrar", { variant: "ghost", size: "sm", icon: "x", iconOnly: true, attrs: "data-day-close" }))}${inner}</aside>`;
  else slot.innerHTML = "";
  trimNoteMore(slot);
  const sc = $(".day-scroll", slot);
  if (sc) sc.scrollTop = top;
  if (fk) { const el = $(`[${fk.name}="${CSS.escape(fk.value)}"]`, slot); if (el) el.focus(); }
}
/** Una nota cortada que en pantalla entra en 2 líneas pierde solo el corte: el botón se queda, abre las acciones. */
function trimNoteMore(root) {
  for (const t of root.querySelectorAll(".note-text[data-clamp]")) {
    if (t.scrollHeight > t.clientHeight + 1) continue;
    t.removeAttribute("data-clamp");
  }
}
/** Texto que Proponer deja en el cuadro del chat: reemplaza si está vacío; si no, va en una línea nueva al final. */
function noteProposeDraft(cur, text) {
  const line = `Proponé esta mejora: ${String(text).replace(/\s+/g, " ").trim()}`;
  const base = String(cur || "").replace(/\s+$/, "");
  return base ? `${base}\n${line}` : line;
}
/** Hecha: marca la nota por el mismo camino que la paleta (POST /api/actions) y ofrece Deshacer. */
function noteDone(id) {
  return (async () => {
    try {
      const res = await api("POST", "/api/actions", { action: { type: "note.done", id, done: true } });
      S.hoy.noteFull.delete(id);
      await palAfterNote();
      toast("Marcada como hecha", "success", palUndo(res.undoId, palAfterNote));
    } catch (err) { toast((err && err.message) || "No pude marcarla como hecha", "danger"); }
  })();
}
/** Abre o cierra el panel de Mi día (pantalla angosta). */
function toggleDay(open) {
  S.hoy.dayOpen = open === undefined ? !S.hoy.dayOpen : open;
  paintDay(); renderTopbar();
  if (S.hoy.dayOpen) { const b = $("#day-drawer [data-day-close]"); if (b) b.focus(); }
  else { const p = $("#topbar [data-day-toggle]"); if (p) p.focus(); }
}

// ----- columna izquierda -----
/** Repinta Te necesitan y Sesiones. focusOpen: después de sacar una tarjeta, el foco va a la que quedó abierta. */
function paintLeft(focusOpen = false) {
  const left = $("#hoy-left");
  if (!left) return;
  const f = left.contains(document.activeElement) ? document.activeElement : null;
  const fk = f && [...f.attributes].find((a) => a.name.startsWith("data-") && !["data-size", "data-icon-only", "data-primary", "data-variant"].includes(a.name));
  const ql = $(".qlist", left), qTop = ql ? ql.scrollTop : 0;
  left.innerHTML = dayCardHtml() + queueHtml() + sessionsHtml();
  const nq = $(".qlist", left);
  if (nq) nq.scrollTop = qTop;
  if (focusOpen) {
    const h = $('.qhead[aria-expanded="true"]', left) || $(".qhead", left) || $("#t-need", left);
    if (h) h.focus();
  } else if (fk) { const el = $(`[${fk.name}="${CSS.escape(fk.value)}"]`, left); if (el) el.focus(); }
  paintChatChips();
}
/** Saca una tarjeta y abre la siguiente (o la anterior). */
function dropCard(cardId, mutate) {
  const ids = shownQueue().map((c) => c.id);
  mutate();
  S.hoy.open = H.nextOpenId(ids, cardId);
  paintLeft(true); renderTopbar();
}
async function runEffect(effect) {
  const steps = H.effectSteps(effect);
  for (const st of steps) {
    if (st.do === "copy") await copy(st.text);
    else if (st.do === "open") window.open(st.url, "_blank", "noopener");
    else toast(st.text, st.tone);
  }
  if (!steps.some((s) => s.do === "toast")) toast("Listo", "success");
}
async function apiRaw(method, path, body) {
  const res = await fetch(path, { method, headers: body ? { "Content-Type": "application/json" } : {}, body: body ? JSON.stringify(body) : undefined });
  return { status: res.status, body: await res.json().catch(() => ({})) };
}

function renderHoy(main) {
  document.body.dataset.fit = "1";
  main.innerHTML = `<h1 class="sr-only">Hoy</h1><div class="hoy-body" data-layout="${H.layoutFor(window.innerWidth)}"><div class="col-left" id="hoy-left"></div><section class="lg-glass col-chat" data-level="1" id="chat-host" aria-label="Chat con el asistente"></section><div class="day-slot" id="hoy-day"></div></div>`;
  main.onclick = hoyClick;
  paintLeft(); paintDay();
  renderChat($("#chat-host"));
  if (!S.sessions) loadSessions().then(() => { if (onHoy()) paintLeft(); });
}
async function hoyClick(e) {
  if (e.target.closest("#chat-host")) return; // el chat tiene su propio manejador
  const wt = e.target.closest("[data-work-today]");
  if (wt) { wt.disabled = true; await setWorkToday(wt.dataset.workToday === "on"); return; }
  const pm = e.target.closest("[data-personal-mode]");
  if (pm) { pm.disabled = true; await setPersonalMode(pm.dataset.personalMode === "on"); return; }
  const qFilterBtn = e.target.closest("[data-q-filter]");
  if (qFilterBtn) { S.hoy.qFilter = qFilterBtn.dataset.qFilter === "later" ? "later" : "now"; paintLeft(); return; }
  const qFullBtn = e.target.closest("[data-q-full]");
  if (qFullBtn) { const id = qFullBtn.dataset.qFull; if (S.hoy.full.has(id)) S.hoy.full.delete(id); else S.hoy.full.add(id); paintLeft(); return; }
  const sesToggle = e.target.closest("[data-ses-toggle]");
  if (sesToggle) { S.hoy.sesOpen = !S.hoy.sesOpen; store.set("lunatic.hoy.sesOpen", S.hoy.sesOpen ? "1" : "0"); paintLeft(); return; }
  const issueBtn = e.target.closest("[data-issue]");
  if (issueBtn) { S.hoy.issue = S.hoy.issue === issueBtn.dataset.issue ? null : issueBtn.dataset.issue; paintLeft(); return; }
  const tg = e.target.closest("[data-q-toggle]");
  if (tg) {
    const cards = shownQueue(), id = tg.dataset.qToggle;
    S.hoy.open = openCardId(cards) === id ? null : id;
    paintLeft();
    return;
  }
  const dropQueued = (ref) => dropCard(`q-${ref}`, () => { S.queue = (S.queue || []).filter((x) => x.id !== ref); });
  // Ya estaba cerrado (otra pestaña, el widget, tu mensaje): cuenta como hecho, sale la tarjeta y avisa en info.
  const closedDone = (r, ref) => { const c = H.closedOutcome(r.status, r.body); if (c) { toast(c.text, c.tone); dropQueued(ref); } return Boolean(c); };
  const opt = e.target.closest("[data-q-opt]");
  if (opt) {
    const [ref, i] = opt.dataset.qOpt.split("|");
    opt.disabled = true;
    try {
      const r = await apiRaw("POST", `/api/queue/${encodeURIComponent(ref)}/resolve`, { option: Number(i) });
      if (closedDone(r, ref)) return;
      if (r.status !== 200) throw new Error(r.body.error || `Error ${r.status}`);
      await runEffect(r.body.effect);
      dropQueued(ref);
    } catch (err) { opt.disabled = false; toast(err.message, "danger"); }
    return;
  }
  const later = e.target.closest("[data-q-later]");
  if (later) {
    const ref = later.dataset.qLater;
    const o = H.laterOutcome((S.queue || []).find((x) => x.id === ref) || null);
    // La fría y la tarea de Planner con "Después" quedan abiertas: solo se colapsa la tarjeta.
    if (o.collapse) { S.hoy.open = null; paintLeft(); toast(o.text, o.tone); return; }
    later.disabled = true;
    try {
      const r = await apiRaw("POST", `/api/queue/${encodeURIComponent(ref)}/resolve`, {});
      if (closedDone(r, ref)) return;
      if (r.status !== 200) throw new Error(r.body.error || `Error ${r.status}`);
      toast(o.text, o.tone);
      dropQueued(ref);
    } catch (err) { later.disabled = false; toast(err.message, "danger"); }
    return;
  }
  const dis = e.target.closest("[data-q-discard]");
  if (dis) {
    const ref = dis.dataset.qDiscard;
    dis.disabled = true;
    try {
      const r = await apiRaw("POST", `/api/queue/${encodeURIComponent(ref)}/discard`);
      if (closedDone(r, ref)) return;
      if (r.status !== 200) throw new Error(r.body.error || `Error ${r.status}`);
      toast("Descartado", "info");
      dropQueued(ref);
    } catch (err) { dis.disabled = false; toast(err.message, "danger"); }
    return;
  }
  const rem = e.target.closest("[data-q-remind]");
  if (rem) {
    const ref = rem.dataset.qRemind;
    rem.disabled = true;
    try {
      const res = await fetch(`/api/queue/${encodeURIComponent(ref)}/remind`, { method: "POST" });
      if (!res.ok) {
        const body = await res.json().catch(() => ({}));
        if (closedDone({ status: res.status, body }, ref)) return;
        throw new Error(body.error || `Error ${res.status}`);
      }
      dropQueued(ref);
      await drainChatStream(res, () => toast("El asistente le manda el recordatorio", "success"));
    } catch (err) { rem.disabled = false; toast(err.message, "danger"); }
    await afterChatAsk();
    return;
  }
  const foc = e.target.closest("[data-q-focus]");
  if (foc) {
    foc.disabled = true;
    try {
      const r = await api("POST", `/api/queue/${encodeURIComponent(foc.dataset.qFocus)}/focus`);
      if (r.skipped) toast("En el server de prueba no se abre nada.", "info");
      else if (!r.ok) toast(r.error || "No pude traer la terminal.", "danger");
      else toast(r.found === "session" ? "Te traje su terminal" : "Te traje Windows Terminal: buscá su pestaña", r.found === "session" ? "success" : "info");
    } catch (err) { toast(err.message, "danger"); }
    foc.disabled = false;
    return;
  }
  const pr = e.target.closest("[data-q-process]");
  if (pr) {
    const ref = pr.dataset.qProcess;
    pr.disabled = true;
    try {
      const r = await apiRaw("POST", `/api/queue/${encodeURIComponent(ref)}/process`);
      const o = H.processOutcome(r.status, r.body);
      toast(o.text, o.tone);
      if (o.done) dropQueued(ref);
      else pr.disabled = false;
    } catch (err) { pr.disabled = false; toast(err.message, "danger"); }
    return;
  }
  const rp = e.target.closest("[data-reply]");
  if (rp) {
    // 2.1 y 2.2: nada se manda solo. Abre Teams (1:1 con mail) u Outlook (mail nuevo con el borrador,
    // que además se copia) o copia el borrador y abre el original; después la tarjeta pregunta "¿Lo mandaste?".
    const id = rp.dataset.reply;
    const it = S.inbox.items.find((x) => x.id === id);
    if (!it) return;
    const r = H.inboxReply(it);
    if (r.copy) await copy(r.copy);
    if (r.url) window.open(r.url, "_blank", "noopener");
    const app = it.source === "outlook" ? "Outlook" : "Teams";
    toast(r.mode === "chat" ? "Abrí Teams con el borrador: revisalo y mandalo vos"
      : r.mode === "mail" ? "Abrí Outlook con el borrador (también lo copié): revisalo y mandalo vos"
      : r.url ? `Borrador copiado: pegalo en ${app}` : "Borrador copiado");
    S.hoy.asked.add(id);
    paintLeft();
    return;
  }
  const ru = e.target.closest("[data-reply-undo]");
  if (ru) { S.hoy.asked.delete(ru.dataset.replyUndo); paintLeft(); return; }
  const fo = e.target.closest("[data-inbox-follow]");
  if (fo) {
    const id = fo.dataset.inboxFollow;
    try {
      const out = await api("PATCH", `/api/inbox/${encodeURIComponent(id)}`, { status: "respondido", followup: true });
      const who = (out.followup && out.followup.who) || "esa persona";
      toast(out.followup ? `Listo: te aviso si ${who} no contesta antes de las ${T.localTime(new Date(out.followup.until))}` : "Marcado como respondido");
      S.hoy.asked.delete(id);
      dropCard(`in-${id}`, () => { const it = S.inbox.items.find((x) => x.id === id); if (it) it.status = "respondido"; });
    } catch (err) { toast(err.message, "danger"); }
    return;
  }
  const ib = e.target.closest("[data-inbox]");
  if (ib) {
    const id = ib.dataset.inbox;
    try {
      await api("PATCH", `/api/inbox/${encodeURIComponent(id)}`, { status: "respondido" });
      toast("Marcado como respondido");
      S.hoy.asked.delete(id);
      dropCard(`in-${id}`, () => { const it = S.inbox.items.find((x) => x.id === id); if (it) it.status = "respondido"; });
    } catch (err) { toast(err.message, "danger"); }
    return;
  }
  const one = e.target.closest("[data-nov-one]");
  if (one) {
    const id = one.dataset.novOne;
    try { await api("POST", `/api/novedades/${encodeURIComponent(id)}/seen`); dropCard(`nov-${id}`, () => { const n = S.novedades.items.find((x) => x.id === id); if (n) n.seen = true; }); }
    catch (err) { toast(err.message, "danger"); }
    return;
  }
  if (e.target.closest("[data-nov-all]")) {
    try { await api("POST", "/api/novedades/seen"); S.novedades.items.forEach((n) => (n.seen = true)); S.hoy.open = undefined; paintLeft(true); renderTopbar(); }
    catch (err) { toast(err.message, "danger"); }
    return;
  }
  const fr = e.target.closest("[data-nov-full]");
  if (fr) {
    const id = fr.dataset.novFull;
    fr.disabled = true;
    try {
      const r = await apiRaw("POST", `/api/novedades/${encodeURIComponent(id)}/full`);
      const n = S.novedades.items.find((x) => x.id === id);
      if (r.status === 202) { if (n) n.full = { status: r.body.status || "leyendo" }; S.novedades.fullReads = { date: T.localDateKey(), count: (S.novedades.fullReads && S.novedades.fullReads.date === T.localDateKey() ? S.novedades.fullReads.count : 0) + 1 }; }
      else if (r.status === 200) { try { S.novedades = await api("GET", "/api/novedades"); } catch { /* llega por el evento */ } }
      else toast(r.body.error || `Error ${r.status}`, r.status === 429 || r.status === 409 ? "info" : "danger");
      paintLeft();
    } catch (err) { fr.disabled = false; toast(err.message, "danger"); }
    return;
  }
  const nr = e.target.closest("[data-nov-ask]");
  if (nr) {
    const n = S.novedades.items.find((x) => x.id === nr.dataset.novAsk);
    if (n) askInChat(n.full && n.full.status === "ok"
      ? `Me escribió ${n.sender || n.title}${n.chat ? " en " + n.chat : ""}: "${n.full.text}". Mirá el hilo si hace falta y decime qué me piden y si tengo que responder.`
      : `Me llegó esta notificación de ${SRC_LABEL[n.source] || n.source}: "${n.title}: ${n.body}". Buscala por MCP, leela completa (con el hilo si hace falta) y decime qué me piden y si tengo que responder.`);
    return;
  }
  if (e.target.closest("[data-sess-open]")) return openSessionDialog();
  const ss = e.target.closest("[data-sess]");
  if (ss) { S.ses.sel = ss.dataset.sess; S.ses.project = "all"; S.ses.q = ""; location.hash = "#/sesiones"; return; }
  if (e.target.closest("[data-day-close]")) return toggleDay(false);
  if (e.target.closest("[data-closing-open]")) return openClosing(false);
  if (e.target.closest("[data-weekly-open]")) return openWeekly();
  const nf = e.target.closest("[data-note-full]");
  if (nf) { const id = nf.dataset.noteFull; if (S.hoy.noteFull.has(id)) S.hoy.noteFull.delete(id); else S.hoy.noteFull.add(id); return paintDay(); }
  const np = e.target.closest("[data-note-propose]");
  if (np) {
    const n = ((S.notes && S.notes.notes) || []).find((x) => x.id === np.dataset.notePropose);
    const ta = $("#ta");
    if (!n || !ta || ta.disabled) return toast("El chat no está disponible ahora.", "info");
    if (S.hoy.dayOpen) toggleDay(false);
    ta.value = noteProposeDraft(ta.value, n.text);
    ta.dispatchEvent(new Event("input"));
    ta.focus();
    ta.setSelectionRange(ta.value.length, ta.value.length);
    return;
  }
  const nd = e.target.closest("[data-note-done]");
  if (nd) return noteDone(nd.dataset.noteDone);
  if (e.target.closest("[data-plan-toggle]")) { S.hoy.planOpen = !(S.hoy.planOpen ?? todayStatus().mode !== "libre"); return paintDay(); }
  const po = e.target.closest("[data-plan-open]");
  if (po) { const id = po.dataset.planOpen.split("|")[1]; S.hoy.planItem = S.hoy.planItem === id ? null : id; return paintDay(); }
  if (e.target.closest("[data-day-add-ev]")) {
    const m = T.localMinutes(new Date());
    return openPersonal({ date: T.localDateKey(), startMin: Math.min(23 * 60 + 45, (Math.floor(m / 15) + 1) * 15) });
  }
  const c = e.target.closest("[data-plan]");
  if (c) {
    const [date, id] = c.dataset.plan.split("|");
    const it = S.plan.days[date].find((x) => x.id === id);
    const done = c.getAttribute("aria-checked") !== "true";
    c.setAttribute("aria-checked", String(done));
    try { await api("PATCH", "/api/plan/item", { date, id, done }); it.done = done; paintDay(); renderTopbar(); }
    catch (err) { c.setAttribute("aria-checked", String(!done)); toast(err.message, "danger"); }
    return;
  }
  const ld = e.target.closest("[data-lead]");
  if (ld) {
    const [date, id] = ld.dataset.lead.split("|");
    const it = S.plan.days[date].find((x) => x.id === id);
    const def = (S.settings && S.settings.prepLeadMinutes) || 120;
    const d = openDialog({
      title: "Anticipación de la preparación", icon: "clock",
      description: `Cuántos minutos antes de ${esc((it.meetingRef && it.meetingRef.subject) || "la reunión")} te aviso. Vacío usa el de Ajustes (${def} min).`,
      body: `<div class="lg-field"><label class="lg-field-label" for="lead-in">Minutos antes</label><input id="lead-in" class="lg-input" type="number" min="0" max="1440" step="5" value="${it.leadMin ?? ""}" placeholder="${def}"></div>`,
      actions: `${btn("Cancelar", { variant: "ghost", attrs: "data-close" })}${btn("Guardar", { variant: "primary", icon: "check", attrs: "data-save" })}`,
    });
    $("[data-close]", d.el).addEventListener("click", d.close);
    $("[data-save]", d.el).addEventListener("click", async () => {
      const v = $("#lead-in", d.el).value.trim();
      try {
        await api("PATCH", "/api/plan/item", { date, id, leadMin: v === "" ? null : Number(v) });
        S.plan = await api("GET", "/api/plan"); d.close(); paintDay(); toast("Anticipación guardada");
      } catch (err) { toast(err.message, "danger"); }
    });
    return;
  }
  const ev = e.target.closest("[data-ev]");
  if (ev) return ev.dataset.kind === "personal" ? openPersonal({ id: ev.dataset.ev }) : openEvent(ev.dataset.ev);
}

// ---------- detalle de evento ----------
function openEvent(id) {
  const e = ((S.calendar && S.calendar.events) || []).find((x) => x.id === id);
  if (!e) return;
  const key = e.isAllDay ? e.start.slice(0, 10) : T.localDateKey(new Date(e.start));
  const people = (e.attendees || []).filter((a) => a && a.name);
  const body = `<div class="ev-detail"><dl>
    <dt>Cuándo</dt><dd>${esc(T.longDate(key))}, ${esc(evRange(e))} <span class="muted">(${esc(S.profile.tzLabel)})</span></dd>
    <dt>Organiza</dt><dd>${esc((e.organizer && e.organizer.name) || "Sin dato")}</dd>
    ${people.length ? `<dt>Asistentes</dt><dd><div class="people">${people.map((a) => chip(a.response === "declined" ? "danger" : a.response === "accepted" ? "success" : "neutral", a.name, { icon: "user" })).join("")}</div></dd>` : ""}
    ${e.location ? `<dt>Dónde</dt><dd>${esc(e.location)}</dd>` : ""}
    ${e.note ? `<dt>Nota</dt><dd>${esc(e.note)}</dd>` : ""}
    ${!e.teamsUrl ? `<dt>Teams</dt><dd class="muted">Sin link de Teams en el calendario.</dd>` : ""}
  </dl></div>`;
  const d = openDialog({
    title: e.subject, icon: "calendar", body, wide: true,
    actions: `${btn("Cerrar", { variant: "ghost", attrs: "data-close" })}${e.webLink ? `<a class="lg-btn lg-btn-glass" href="${esc(e.webLink)}" target="_blank" rel="noopener noreferrer">${icon("external")}<span>Abrir en Outlook</span></a>` : ""}${e.teamsUrl ? `<a class="lg-btn lg-btn-primary" href="${esc(e.teamsUrl)}" target="_blank" rel="noopener noreferrer">${icon("video")}<span>Unirme en Teams</span></a>` : ""}`,
  });
  $("[data-close]", d.el).addEventListener("click", d.close);
}

// ---------- vista: Calendario ----------
const CAL_VIEWS = [{ value: "workweek", label: "Semana laboral" }, { value: "day", label: "Día" }, { value: "week", label: "Semana" }, { value: "month", label: "Mes" }];
function layers() {
  try { return JSON.parse(store.get("asistente-layers")) || { outlook: true, personal: true }; } catch { return { outlook: true, personal: true }; }
}
function allEvents() {
  const L = layers();
  const out = L.outlook ? ((S.calendar && S.calendar.events) || []) : [];
  const own = L.personal ? ((S.personal && S.personal.events) || []).map((e) => ({ id: e.id, subject: e.title, start: e.start, end: e.end, isAllDay: false, kind: "personal", notes: e.notes || "", focus: e.focus === true })) : [];
  return [...out, ...own];
}
function layoutDay(evs) {
  const items = evs.filter((e) => !e.isAllDay).map((e) => ({ e, s: Date.parse(e.start), en: Date.parse(e.end) })).sort((a, b) => a.s - b.s || b.en - a.en);
  let cluster = [], clusterEnd = 0;
  const flush = () => { const cols = Math.max(...cluster.map((c) => c.col)) + 1; cluster.forEach((c) => (c.cols = cols)); cluster = []; };
  for (const it of items) {
    if (cluster.length && it.s >= clusterEnd) flush();
    const used = new Set(cluster.filter((c) => c.en > it.s).map((c) => c.col));
    let col = 0; while (used.has(col)) col++;
    it.col = col; cluster.push(it); clusterEnd = Math.max(clusterEnd, it.en);
  }
  if (cluster.length) flush();
  return items;
}
const minsOf = (iso) => T.localMinutes(new Date(iso));
function weekGrid(days) {
  const byDay = T.groupEventsByDay(allEvents());
  const today = T.localDateKey(), now = Date.now();
  const allDay = days.flatMap((k) => (byDay.get(k) || []).filter((e) => e.isAllDay).map((e) => ({ k, e })));
  let n = 0;
  const cols = days.map((k) => {
    const blocks = layoutDay(byDay.get(k) || []).map(({ e, col, cols: nc }) => {
      const sMin = T.localDateKey(new Date(e.start)) < k ? 0 : minsOf(e.start);
      const eMin = T.localDateKey(new Date(e.end)) > k ? 24 * 60 : minsOf(e.end);
      const w = 100 / nc, dur = eMin - sMin;
      const kind = e.kind === "personal" ? "personal" : "outlook";
      return `<button type="button" class="cal-ev" data-kind="${kind}" data-ev="${esc(e.id)}" aria-pressed="${e.id === S.cal.sel}" style="--s:${(sMin / 60).toFixed(4)};--d:${(dur / 60).toFixed(4)};left:calc(${col * w}% + 3px);width:calc(${w}% - 6px);--i:${n++}"${Date.parse(e.end) < now ? " data-past" : ""}${dur >= 50 ? " data-tall" : ""} ${H.isFocusEvent(e) ? " data-focus" : ""} title="${esc(e.subject)} (${esc(evRange(e))})${kind === "personal" ? " · personal" : ""}${H.isFocusEvent(e) ? " · foco" : ""}">
        <span class="t">${esc(dur >= 50 ? evRange(e) : T.localTime(new Date(e.start)))}</span><span class="s">${esc(e.subject)}</span></button>`;
    }).join("");
    const nowLine = k === today ? `<div class="cal-now" aria-hidden="true"><span class="cal-now-label">${T.localTime()}</span></div>` : "";
    return `<div class="cal-col" data-col="${k}"${k === today ? " data-today" : ""}>${blocks}${nowLine}</div>`;
  }).join("");
  return `<div class="cal-week" data-days="${days.length}" style="--days:${days.length};--now:${(T.localMinutes() / 60).toFixed(4)}">
    <div class="cal-corner"></div>${days.map((k) => `<button type="button" class="cal-head" data-day="${k}"${k === today ? " data-today" : ""}><span class="d">${esc(T.dayShort(k))}</span><span class="n">${+k.slice(8, 10)}</span></button>`).join("")}
    ${allDay.length ? `<div class="cal-allday">${allDay.map(({ k, e }) => `<button type="button" class="lg-chip" data-tone="brand" data-ev="${esc(e.id)}">${icon("calendar")}${esc(T.dayShort(k))} ${esc(e.subject)}</button>`).join("")}</div>` : ""}
    <div class="cal-hours">${Array.from({ length: 24 }, (_, h) => `<div class="cal-hour">${h ? String(h).padStart(2, "0") + ":00" : ""}</div>`).join("")}</div>${cols}
  </div>`;
}
function monthGrid(anchor) {
  const byDay = T.groupEventsByDay(allEvents());
  const days = T.monthGrid(anchor), month = anchor.slice(0, 7), today = T.localDateKey();
  const wd = ["lun", "mar", "mié", "jue", "vie", "sáb", "dom"];
  return `<div class="cal-month">${wd.map((d) => `<div class="wd">${d}</div>`).join("")}${days.map((k) => {
    const evs = byDay.get(k) || [];
    return `<button type="button" class="cal-cell" data-day="${k}"${k.slice(0, 7) !== month ? " data-out" : ""}${k === today ? " data-today" : ""} aria-label="${esc(T.longDate(k))}, ${evs.length} eventos">
      <span class="num">${+k.slice(8, 10)}</span>
      ${evs.slice(0, 3).map((e) => `<span class="cal-pill" data-kind="${e.kind === "personal" ? "personal" : "outlook"}"${H.isFocusEvent(e) ? " data-focus" : ""}><span class="mono">${e.isAllDay ? "día" : esc(T.localTime(new Date(e.start)))}</span>${esc(e.subject)}</span>`).join("")}
      ${evs.length > 3 ? `<span class="cal-more">+${evs.length - 3} más</span>` : ""}
      <span class="dots">${evs.slice(0, 6).map((e) => `<i data-kind="${e.kind === "personal" ? "personal" : "outlook"}"></i>`).join("")}</span></button>`;
  }).join("")}</div>`;
}
function calDays() {
  const { view, date } = S.cal;
  if (view === "day") return [date];
  const w = T.weekDays(date);
  return view === "workweek" ? w.slice(0, 5) : w;
}
function calRangeLabel() {
  const { view, date } = S.cal;
  if (view === "day") return T.longDate(date);
  if (view === "month") return `${T.monthName(date)} ${date.slice(0, 4)}`;
  const d = calDays();
  return `${T.shortDate(d[0])} al ${T.shortDate(d[d.length - 1])}`;
}
const CAL_NAV = { day: ["Día anterior", "Día siguiente"], month: ["Mes anterior", "Mes siguiente"] };
const calNavLabel = (d) => (CAL_NAV[S.cal.view] || ["Semana anterior", "Semana siguiente"])[d < 0 ? 0 : 1];
function renderCal(main) {
  document.body.dataset.fit = "1";
  if (!S.cal.date) S.cal.date = T.localDateKey();
  const { view } = S.cal;
  const cal = S.calendar || {};
  const job = S.status && S.status.jobs.calendar;
  const syncing = job && job.running;
  const L = layers();
  const src = cal.source === "seed" ? "Datos de ejemplo" : `Outlook sincronizado ${relTime(cal.syncedAt)}`;
  const err = job && job.lastResult && !job.lastResult.ok ? `<div class="lg-alert cal-alert" data-tone="danger" role="alert"><span class="lg-alert-icon">${icon("alert")}</span><div class="lg-alert-body"><p class="lg-alert-title">El último sync falló</p><p class="lg-alert-text">${esc(job.lastResult.error)} Se conservan los datos anteriores.</p></div></div>` : "";
  const body = view === "month" ? `<div class="cal-body" data-month>${monthGrid(S.cal.date)}</div>` : `<div class="cal-body" id="calbody">${weekGrid(calDays())}</div>`;
  const sync = `<button type="button" class="lg-btn lg-btn-glass" data-size="sm" data-sync="calendar"${syncing ? ' disabled aria-busy="true"' : ""}>${syncing ? '<span class="lg-spinner cal-spin" aria-hidden="true"></span>' : icon("refresh")}<span>${syncing ? "Sincronizando" : "Sincronizar"}</span></button>`;
  const keep = popFocusKey($("#ev-pop-host")) || popKeep;
  popKeep = null;
  main.innerHTML = `<section class="lg-glass cal" data-level="1" aria-labelledby="t-range">
    <div class="cal-bar">
      ${btn(calNavLabel(-1), { variant: "glass", size: "sm", icon: "chevronLeft", iconOnly: true, attrs: 'data-nav="-1"' })}${btn(calNavLabel(1), { variant: "glass", size: "sm", icon: "chevronRight", iconOnly: true, attrs: 'data-nav="1"' })}${btn("Hoy", { variant: "ghost", size: "sm", attrs: 'data-nav="0"' })}
      <h1 class="cal-range" id="t-range" aria-live="polite">${esc(calRangeLabel())}</h1>
      <span class="grow"></span>
      ${segmented("calview", CAL_VIEWS, view, "Vista", "sm")}
    </div>
    <div class="cal-bar cal-bar-sub">
      <div class="cal-layers" role="group" aria-label="Capas del calendario">
        <button type="button" class="layer" data-layer="outlook" aria-pressed="${L.outlook}"><span class="sw" aria-hidden="true"></span>Outlook</button>
        <button type="button" class="layer" data-layer="personal" aria-pressed="${L.personal}"><span class="sw" data-kind="personal" aria-hidden="true"></span>Personal</button>
      </div>
      <span class="grow"></span>
      <span class="xs muted cal-src">${esc(src)}</span>
      ${sync}${btn("Reservar foco", { variant: "glass", size: "sm", icon: "moon", attrs: "data-focus-open" })}${btn("Proponer horarios", { variant: "glass", size: "sm", icon: "user", attrs: "data-propose-open" })}${btn("Evento personal", { variant: "ghost", size: "sm", icon: "plus", attrs: "data-new-personal" })}
    </div>${err}${body}<div id="ev-pop-host"></div></section>`;
  requestAnimationFrame(() => { placeThumbs(main); fitCalendar(true); paintEvPop(false, keep); });
  bindSegmented(main, "calview", (v) => { S.cal.view = v; S.cal.keepScroll = false; S.cal.sel = null; renderCal(main); });
  main.onclick = calClick;
  main.oninput = (e) => { if (e.target.id === "lead-in") S.cal.leadDraft = e.target.value; };
  main.onkeydown = (e) => { if (e.key === "Enter" && e.target.id === "lead-in") { e.preventDefault(); saveLead(); } };
}
/** Alto de hora para que se vean 10 horas (09 a 19) y scroll inicial a las 09:00. */
function fitCalendar(first) {
  const body = $("#calbody"), wk = body && $(".cal-week", body);
  if (!body || !wk) return;
  const head = $(".cal-head", wk);
  const avail = body.clientHeight - (head ? head.offsetHeight : 48);
  const hour = Math.max(44, Math.floor(avail / 10));
  wk.style.setProperty("--hour", hour + "px");
  if (first) {
    // Al abrir se ve de 09:00 a 19:00; si hoy está en pantalla y ya es fuera de ese rango, se muestra la línea de ahora.
    const nowH = T.localMinutes() / 60;
    const showsToday = Boolean($(".cal-now", wk));
    const start = showsToday && (nowH < 9 || nowH > 19) ? Math.max(0, nowH - 7) : 9;
    body.scrollTop = S.cal.keepScroll != null && S.cal.keepScroll !== false ? S.cal.keepScroll : start * hour;
  }
  body.onscroll = () => { S.cal.keepScroll = body.scrollTop; placeEvPop(); };
}
/** La línea de ahora se mueve sola, sin volver a dibujar el calendario. */
function tickNowLine() {
  const wk = $(".cal-week");
  if (!wk) return;
  wk.style.setProperty("--now", (T.localMinutes() / 60).toFixed(4));
  const lbl = $(".cal-now-label", wk);
  if (lbl) lbl.textContent = T.localTime();
  const todayCol = $(`.cal-col[data-col="${T.localDateKey()}"]`, wk);
  if (todayCol && !$(".cal-now", todayCol)) render(); // cambió el día
}
async function startSync(kind) {
  try {
    await api("POST", `/api/sync/${kind}`);
    if (S.status) S.status.jobs[kind].running = true;
    const msg = { calendar: "Sincronizando el calendario. Tarda uno o dos minutos.", inbox: "Buscando menciones en Teams. Tarda unos minutos.", mail: "Buscando mails de Outlook. Tarda unos minutos." };
    toast(msg[kind] || "Sincronizando. Tarda unos minutos.", "info");
    render();
  } catch (err) { toast(err.message, "danger"); }
}

async function calClick(e) {
  if (e.target.closest(".ev-pop")) return evPopClick(e);
  // Con el detalle abierto, un clic afuera lo cierra; en la grilla, ese clic no hace nada más.
  if (S.cal.sel && !e.target.closest("[data-ev]")) {
    closeEvPop(false);
    if (e.target.closest(".cal-body")) return;
  }
  const nav = e.target.closest("[data-nav]");
  if (nav) {
    const d = +nav.dataset.nav, { view } = S.cal;
    if (!d) S.cal.date = T.localDateKey();
    else if (view === "day") S.cal.date = T.addDays(S.cal.date, d);
    else if (view === "week" || view === "workweek") S.cal.date = T.addDays(S.cal.date, 7 * d);
    else { const [y, m] = S.cal.date.split("-").map(Number); const nm = new Date(Date.UTC(y, m - 1 + d, 1)); S.cal.date = `${nm.getUTCFullYear()}-${String(nm.getUTCMonth() + 1).padStart(2, "0")}-01`; }
    return render();
  }
  const lay = e.target.closest("[data-layer]");
  if (lay) { const L = layers(); L[lay.dataset.layer] = !L[lay.dataset.layer]; store.set("asistente-layers", JSON.stringify(L)); return render(); }
  const day = e.target.closest("[data-day]");
  if (day) { S.cal.date = day.dataset.day; S.cal.view = "day"; S.cal.keepScroll = false; return render(); }
  const ev = e.target.closest("[data-ev]");
  if (ev) return openEvPop(ev.dataset.ev);
  if (e.target.closest("[data-new-personal]")) {
    const k = S.cal.view === "day" ? S.cal.date : T.localDateKey();
    const next = Math.min(23 * 60, Math.ceil((T.localMinutes() + 1) / 30) * 30);
    return openPersonal({ date: k, startMin: next });
  }
  const sy = e.target.closest("[data-sync]");
  if (sy) return startSync(sy.dataset.sync);
  if (e.target.closest("[data-focus-open]")) return openFocusDialog();
  if (e.target.closest("[data-propose-open]")) return openProposeDialog();
  // Click en un hueco: nuevo evento personal en esa media hora.
  const col = e.target.closest(".cal-col");
  if (col && e.target === col) {
    const wk = col.closest(".cal-week");
    const hour = parseFloat(getComputedStyle(wk).getPropertyValue("--hour")) || 64;
    const y = e.clientY - col.getBoundingClientRect().top;
    const startMin = Math.max(0, Math.min(23 * 60 + 30, Math.floor((y / hour) * 2) * 30));
    return openPersonal({ date: col.dataset.col, startMin });
  }
}

// ---------- Reservar foco (A3) ----------
// Los huecos los calcula el server con lo que ya sabe (Outlook y personal): GET /api/slots/focus, sin Claude.
const FOCUS_DESTS = [{ value: "outlook", label: "Outlook" }, { value: "personal", label: "Solo personal" }];
const FOCUS_WHERE = { outlook: "Abro Outlook con el evento cargado: lo ven los demás y vos apretás Guardar.", personal: "Lo guardo directo, solo en tu calendario personal." };
/** "Hoy, jueves 26", "Mañana, viernes 27" o "Lunes 30". */
function focusSlotDay(slot) {
  const key = T.localDateKey(new Date(slot.start)), today = T.localDateKey();
  const name = T.dayName(key), num = +key.slice(8, 10);
  if (key === today) return `Hoy, ${name} ${num}`;
  if (key === T.addDays(today, 1)) return `Mañana, ${name} ${num}`;
  return `${name.charAt(0).toUpperCase()}${name.slice(1)} ${num}`;
}
const focusSlotRange = (slot) => `${T.localTime(new Date(slot.start))} a ${T.localTime(new Date(slot.end))}`;
async function openFocusDialog() {
  const d = openDialog({
    title: "Reservar foco", description: "Huecos libres en tu calendario (Outlook y personal), de 90 min o más.", icon: "moon",
    body: `<div id="f-body">${skeleton(3)}</div>`,
    actions: `<span class="grow"></span>${btn("Cancelar", { variant: "ghost", attrs: "data-close" })}${btn("Abrir en Outlook", { variant: "primary", attrs: "data-save disabled" })}`,
  });
  const $d = (q) => $(q, d.el);
  $d("[data-close]").addEventListener("click", d.close);
  let slots = [], pick = 0, dest = "outlook", busy = false;
  const paintSlots = () => {
    $d("#f-slots").innerHTML = slots.map((sl, i) => `<button type="button" class="chip-btn" role="radio" aria-checked="${i === pick}" aria-pressed="${i === pick}" data-slot="${i}" style="width:100%;height:44px;border-radius:12px;display:flex;justify-content:space-between;align-items:center"><span>${esc(focusSlotDay(sl))}</span><span class="mono">${esc(focusSlotRange(sl))}</span></button>`).join("");
  };
  const paintDest = () => {
    $d("#f-help").textContent = FOCUS_WHERE[dest];
    const save = $d("[data-save]");
    $("span", save).textContent = dest === "outlook" ? "Abrir en Outlook" : "Guardar";
  };
  try {
    const r = await api("GET", "/api/slots/focus");
    if (!d.el.isConnected) return;
    slots = r.slots || [];
    if (!slots.length) { $d("#f-body").innerHTML = `<p class="sm muted">No encontré huecos libres de ${r.minutes || 90} min en los próximos días laborales.</p>`; return; }
    $d("#f-body").innerHTML = `<div class="lg-col" style="gap:6px" role="radiogroup" aria-label="Hueco" id="f-slots"></div>
      <div class="lg-field"><span class="lg-field-label">Dónde</span>${segmented("focusdest", FOCUS_DESTS, dest, "Dónde guardarlo", "sm")}<p class="help" id="f-help"></p></div>`;
    paintSlots(); paintDest();
    $d("[data-save]").disabled = false;
    placeThumbs(d.el);
    bindSegmented(d.el, "focusdest", (v) => { dest = v; paintDest(); });
  } catch (err) { if (d.el.isConnected) $d("#f-body").innerHTML = `<div class="lg-alert" data-tone="danger" role="alert"><span class="lg-alert-icon">${icon("alert")}</span><div class="lg-alert-body"><p class="lg-alert-title">${esc(err.message)}</p></div></div>`; return; }
  d.el.addEventListener("click", (e) => {
    const b = e.target.closest("[data-slot]");
    if (b) { pick = +b.dataset.slot; paintSlots(); }
  });
  $d("[data-save]").addEventListener("click", async () => {
    const sl = slots[pick];
    if (!sl || busy) return;
    if (dest === "outlook") {
      const url = H.outlookEventLink({ subject: H.FOCUS_SUBJECT, start: sl.start, end: sl.end, body: "Bloque de foco reservado desde el asistente." });
      if (!url) return toast("No pude armar el evento de Outlook.", "danger");
      window.open(url, "_blank", "noopener");
      d.close();
      return toast("Se abrió Outlook con el evento: guardalo ahí", "info");
    }
    busy = true;
    try {
      await api("POST", "/api/personal", { title: H.FOCUS_SUBJECT, start: sl.start, end: sl.end, notes: "Reservado desde el Calendario.", focus: true });
      S.personal = await api("GET", "/api/personal");
      d.close();
      toast("Foco guardado en tu calendario personal");
      render();
    } catch (err) { busy = false; toast(err.message, "danger"); }
  });
}

// ---------- Proponer horarios (A3) ----------
// Solo mis huecos libres (GET /api/slots/focus?minutes=30), sin Claude ni Microsoft 365: el mensaje se arma
// acá y se abre en Teams. La otra persona contesta por el chat.
const PROPOSE_MINUTES = 30;
const PROPOSE_TEAMS = "https://teams.microsoft.com/";
const proposeSlotLabel = (slot) => `${T.dayName(T.localDateKey(new Date(slot.start)))} ${T.shortDate(T.localDateKey(new Date(slot.start)))}, ${T.localTime(new Date(slot.start))} a ${T.localTime(new Date(slot.end))}`;
/** El mensaje para la otra persona (igual que el del chat): saludo con el nombre de pila y un horario por línea. */
function proposeMessageText(name, slots, minutes, tz) {
  const first = String(name || "").trim().split(/\s+/)[0] || "";
  const what = ["", "un horario", "dos horarios", "tres horarios"][slots.length] || `${slots.length} horarios`;
  const head = `Hola${first ? " " + first : ""}, te paso ${what} para una reunión de ${minutes} min (${tz}). ¿Te queda bien ${slots.length === 1 ? "ese" : "alguno"}?`;
  return [head, ...slots.map((s) => `- ${proposeSlotLabel(s)}`)].join("\n");
}
/** Cada hueco libre se propone como un horario puntual: su inicio más la duración de la reunión, hasta tres. */
function proposeSlots(free, minutes) {
  return (free || []).slice(0, 3).map((s) => ({ start: s.start, end: new Date(new Date(s.start).getTime() + minutes * 60000).toISOString() }));
}
/** Se puede abrir Teams solo con nombre y al menos un hueco tildado. */
function proposeReady(who, on) {
  return String(who || "").trim() !== "" && (on || []).some(Boolean);
}
/** Con un mail abre el chat con el texto cargado; con un nombre no hay a quién abrirle el chat: copia el texto y abre Teams. */
function proposePlan(who, text) {
  const url = H.teamsChatLink(who, text);
  return url ? { url, copy: false } : { url: PROPOSE_TEAMS, copy: true };
}
async function openProposeDialog() {
  const d = openDialog({
    title: "Proponer horarios", description: "Tus huecos libres de 30 min. Armo el mensaje y lo abrís en Teams.", icon: "user",
    body: `<div id="pr-body">${skeleton(3)}</div>`,
    actions: `<span class="grow"></span>${btn("Cancelar", { variant: "ghost", attrs: "data-close" })}${btn("Abrir en Teams con el mensaje", { variant: "primary", attrs: "data-send disabled" })}`,
  });
  const $d = (q) => $(q, d.el);
  $d("[data-close]").addEventListener("click", d.close);
  let slots = [], on = [];
  const picked = () => slots.filter((_, i) => on[i]);
  const whoNow = () => $d("#pr-who").value.trim();
  const messageNow = () => proposeMessageText(H.isMail(whoNow()) ? "" : whoNow(), picked(), PROPOSE_MINUTES, S.profile.tzLabel);
  const paint = () => {
    $d("#pr-slots").innerHTML = slots.map((sl, i) => `<button type="button" class="pcheck prop-check" role="checkbox" aria-checked="${Boolean(on[i])}" data-prop-slot="${i}"><span class="cbox">${icon("check", 14)}</span><span class="col pcheck-text"><span class="lbl">${esc(proposeSlotLabel(sl))}</span></span></button>`).join("");
    const msg = $d("#pr-msg");
    msg.textContent = picked().length ? messageNow() : "Tildá al menos un horario para armar el mensaje.";
    $d("[data-send]").disabled = !proposeReady(whoNow(), on);
    $d("#pr-help").textContent = H.isMail(whoNow()) ? "Abro el chat de Teams con el mensaje ya escrito." : "Copio el mensaje y abro Teams: lo pegás en el chat.";
  };
  try {
    const r = await api("GET", "/api/slots/focus?minutes=30");
    if (!d.el.isConnected) return;
    slots = proposeSlots(r.slots, PROPOSE_MINUTES);
    on = slots.map(() => true);
    if (!slots.length) { $d("#pr-body").innerHTML = `<p class="sm muted">No encontré huecos libres en los próximos días.</p>`; return; }
    $d("#pr-body").innerHTML = `<div class="lg-field"><label class="lg-field-label" for="pr-who">Con quién</label><input id="pr-who" class="lg-input" type="text" autocomplete="off" placeholder="Nombre, o su mail para abrir el chat directo"></div>
      <div class="lg-field"><span class="lg-field-label" id="pr-l">Tus huecos libres</span><div class="lg-col" style="gap:2px" role="group" aria-labelledby="pr-l" id="pr-slots"></div></div>
      <div class="lg-field"><span class="lg-field-label">Mensaje</span><p class="reply" id="pr-msg"></p><p class="help" id="pr-help"></p></div>`;
    paint();
    $d("#pr-who").focus();
    $d("#pr-who").addEventListener("input", paint);
  } catch (err) { if (d.el.isConnected) $d("#pr-body").innerHTML = `<div class="lg-alert" data-tone="danger" role="alert"><span class="lg-alert-icon">${icon("alert")}</span><div class="lg-alert-body"><p class="lg-alert-title">${esc(err.message)}</p></div></div>`; return; }
  d.el.addEventListener("click", (e) => {
    const b = e.target.closest("[data-prop-slot]");
    if (b) { const i = +b.dataset.propSlot; on[i] = !on[i]; paint(); }
  });
  $d("[data-send]").addEventListener("click", async () => {
    const who = $d("#pr-who").value.trim();
    if (!proposeReady(who, on)) return;
    const text = proposeMessageText(H.isMail(who) ? "" : who, picked(), PROPOSE_MINUTES, S.profile.tzLabel);
    const plan = proposePlan(who, text);
    if (plan.copy) {
      try { await navigator.clipboard.writeText(text); } catch { return toast("No pude copiar el mensaje.", "danger"); }
    }
    window.open(plan.url, "_blank", "noopener");
    d.close();
    toast(plan.copy ? "Mensaje copiado: pegalo en el chat de Teams" : "Se abrió Teams con el mensaje", plan.copy ? "success" : "info");
  });
}

// ---------- detalle de evento en el calendario (popover) ----------
const selEvent = () => (S.cal.sel ? allEvents().find((x) => x.id === S.cal.sel) || null : null);
const evDayKey = (e) => (e.isAllDay ? e.start.slice(0, 10) : T.localDateKey(new Date(e.start)));
function prepBlock(e) {
  const it = e.prep.enabled && e.prep.date ? (((S.plan && S.plan.days) || {})[e.prep.date] || []).find((i) => i.id === e.prep.itemId) : null;
  const v = H.prepView(e.prep, { timeOf: (iso) => T.localTime(new Date(iso)), text: it ? it.text : "" });
  const busy = S.cal.prepBusy === e.id;
  const head = `<div class="row prep-head"><span class="strong" id="prep-lbl">Preparación</span><span class="grow"></span>${busy ? '<span class="lg-spinner cal-spin" aria-hidden="true"></span>' : ""}<button type="button" class="switch" role="switch" aria-checked="${v.on}" aria-labelledby="prep-lbl" data-prep-toggle${busy ? ' aria-disabled="true" aria-busy="true"' : ""}></button></div>`;
  if (!v.on) return `<div class="note prep-note" data-off>${head}<span class="sm muted">Apagada. Si la prendés, te la sumo al plan ${esc(H.fmtLead(v.leadMin))} antes de la reunión.</span></div>`;
  let edit = "";
  if (!v.done && S.cal.leadEdit === e.id) {
    const def = (S.settings && S.settings.prepLeadMinutes) || 120;
    const val = S.cal.leadDraft ?? String((it && it.leadMin) ?? "");
    const errMsg = S.cal.leadErr;
    edit = `<div class="lg-field lead-field"${errMsg ? " data-invalid" : ""}><label class="lg-field-label" for="lead-in">Minutos antes</label>
      <div class="row lead-row"><input id="lead-in" class="lg-input" type="text" inputmode="numeric" autocomplete="off" value="${esc(val)}" placeholder="${def}" aria-describedby="lead-help"${errMsg ? ' aria-invalid="true"' : ""}>${btn("Guardar", { variant: "primary", size: "sm", attrs: "data-lead-save" })}${btn("Cancelar", { variant: "ghost", size: "sm", attrs: "data-lead-cancel" })}</div>
      <span class="lg-field-help" id="lead-help"${errMsg ? ' role="alert"' : ""}>${esc(errMsg || `Vacío usa el de Ajustes (${H.fmtLead(def)}).`)}</span></div>`;
  } else if (!v.done) edit = btn("Cambiar la anticipación", { variant: "ghost", size: "sm", icon: "clock", attrs: "data-lead-edit" });
  return `<div class="note prep-note">${head}<span class="ctime">${esc(v.line)}</span>${v.text ? `<span class="sm">${esc(v.text)}</span>` : ""}${v.done ? `<span>${chip("success", "Hecha", { icon: "check" })}</span>` : ""}${edit}</div>`;
}
/** El brief de la reunión (4.1, lib/brief.mjs): las líneas que arma el server, una por dato. */
function briefBlock(e) {
  const lines = (e.brief && e.brief.lines) || [];
  if (!lines.length) return "";
  return `<div class="note brief-note"><span class="strong">Brief</span><ul class="brief-lines">${lines.map((l) => `<li class="sm">${esc(l)}</li>`).join("")}</ul></div>`;
}
function evPopHtml(e) {
  const personal = e.kind === "personal";
  const when = `${T.longDate(evDayKey(e))} · ${evRange(e)}`;
  const n = (e.attendees || []).filter((a) => a && a.name).length;
  const org = e.organizer && e.organizer.name;
  const dl = !personal && (org || n || e.location) ? `<dl class="dl">${org ? `<dt>Organiza</dt><dd>${esc(org)}</dd>` : ""}${n ? `<dt>Invitados</dt><dd>${n === 1 ? "1 persona" : `${n} personas`}</dd>` : ""}${e.location ? `<dt>Dónde</dt><dd>${esc(e.location)}</dd>` : ""}</dl>` : "";
  const link = (href, variant, ic, label) => `<a class="lg-btn lg-btn-${variant}" data-size="sm" href="${esc(href)}" target="_blank" rel="noopener noreferrer">${icon(ic)}<span>${label}</span></a>`;
  const actions = personal
    ? `${btn("Editar", { variant: "glass", size: "sm", attrs: "data-pop-edit" })}${btn("Eliminar", { variant: "danger", size: "sm", attrs: "data-pop-del" })}`
    : `${e.teamsUrl ? link(e.teamsUrl, "primary", "video", "Unirme en Teams") : ""}${e.webLink ? link(e.webLink, "glass", "external", "Abrir en Outlook") : ""}`;
  return `<div class="lg-glass ev-pop" data-level="3" role="dialog" aria-labelledby="ev-pop-t" tabindex="-1">
    <div class="row ev-pop-head"><div class="col ev-pop-ttl">${personal ? `<span>${chip("info", "Personal", { icon: "user" })}</span>` : ""}${H.isFocusEvent(e) ? `<span>${chip("brand", "Foco", { icon: "moon" })}</span>` : ""}${e.isCancelled ? `<span>${chip("danger", "Cancelada")}</span>` : ""}<p class="ev-pop-title" id="ev-pop-t">${esc(e.subject)}</p><p class="sm muted">${esc(when)}</p></div>${btn("Cerrar", { variant: "ghost", size: "sm", icon: "x", iconOnly: true, attrs: "data-pop-close" })}</div>
    ${dl}${H.canPrep(e) ? prepBlock(e) : ""}${personal ? "" : briefBlock(e)}${personal && e.notes ? `<p class="sm ev-pop-notes">${esc(e.notes)}</p>` : ""}${personal ? '<p class="xs muted">Solo en tu calendario personal: nunca se sube a Outlook.</p>' : ""}
    <div class="actions">${actions}${btn("Preguntarle al asistente", { variant: "ghost", size: "sm", icon: "chat", attrs: "data-pop-ask" })}</div></div>`;
}
const evAnchor = (id) => { const sec = $(".cal"); return (sec && $$("[data-ev]", sec).find((b) => b.dataset.ev === id)) || null; };
/** Dibuja (o saca) el detalle del evento elegido, al lado del evento. */
let popKeep = null;
/** Qué control del pop tenía el foco (id o primer data- propio), para devolvérselo después de repintar. */
function popFocusKey(host) {
  const el = host && host.contains(document.activeElement) ? document.activeElement : null;
  if (!el) return null;
  if (el.id) return "#" + el.id;
  const n = [...el.attributes].map((a) => a.name).find((x) => x.startsWith("data-") && !["data-size", "data-icon-only", "data-busy", "data-solid"].includes(x));
  return n ? `[${n}]` : el.classList.contains("ev-pop") ? ".ev-pop" : null;
}
function paintEvPop(focus, keep) {
  const host = $("#ev-pop-host");
  if (!host) return;
  const e = selEvent(), anchor = e && evAnchor(e.id);
  for (const b of $$(".cal-ev[data-ev]", host.parentElement)) b.setAttribute("aria-pressed", String(b.dataset.ev === S.cal.sel));
  if (!e || !anchor) { if (S.cal.sel) S.cal.sel = null; host.innerHTML = ""; return; }
  const refocus = keep || popFocusKey(host);
  host.innerHTML = evPopHtml(e);
  placeEvPop();
  const pop = $(".ev-pop", host);
  if (focus) pop.focus();
  // Si el control ya no está (por ejemplo, Guardar después de guardar), el foco queda en el pop.
  else if (refocus) { const t = $(refocus, host); (t || pop).focus(); }
}
function placeEvPop() {
  const host = $("#ev-pop-host"), pop = host && $(".ev-pop", host), anchor = S.cal.sel && evAnchor(S.cal.sel);
  if (!pop || !anchor) return;
  const box = host.parentElement.getBoundingClientRect();
  const w = Math.min(320, box.width - 24);
  pop.style.width = w + "px";
  const p = H.popPlace(anchor.getBoundingClientRect(), box, { w, h: pop.offsetHeight });
  pop.style.left = p.left + "px";
  pop.style.top = p.top + "px";
}
function openEvPop(id) {
  if (S.cal.sel === id) return closeEvPop(true);
  Object.assign(S.cal, { sel: id, leadEdit: null, leadDraft: null, leadErr: null });
  paintEvPop(true);
}
function closeEvPop(focusBack) {
  const id = S.cal.sel;
  Object.assign(S.cal, { sel: null, leadEdit: null, leadDraft: null, leadErr: null });
  paintEvPop(false);
  if (focusBack && id) { const a = evAnchor(id); if (a) a.focus(); }
}
function evPopClick(e) {
  const ev = selEvent();
  if (!ev) return closeEvPop(false);
  if (e.target.closest("[data-pop-close]")) return closeEvPop(true);
  if (e.target.closest("[data-pop-edit]")) { closeEvPop(false); return openPersonal({ id: ev.id }); }
  if (e.target.closest("[data-pop-del]")) return delPersonal(ev);
  if (e.target.closest("[data-pop-ask]")) return askAboutEvent(ev);
  if (e.target.closest("[data-prep-toggle]")) return setPrep(ev, { enabled: !ev.prep.enabled });
  if (e.target.closest("[data-lead-edit]")) { Object.assign(S.cal, { leadEdit: ev.id, leadDraft: null, leadErr: null }); paintEvPop(false); const i = $("#lead-in"); if (i) i.focus(); return; }
  if (e.target.closest("[data-lead-cancel]")) { Object.assign(S.cal, { leadEdit: null, leadDraft: null, leadErr: null }); paintEvPop(false); const b = $("[data-lead-edit]"); if (b) b.focus(); return; }
  if (e.target.closest("[data-lead-save]")) return saveLead();
}
/** Prende, apaga o cambia la anticipación de la preparación de una reunión. */
async function setPrep(ev, req) {
  if (S.cal.prepBusy) return;
  S.cal.prepBusy = ev.id;
  const keep = popFocusKey($("#ev-pop-host"));
  paintEvPop(false);
  try {
    const r = await api("POST", `/api/calendar/${encodeURIComponent(ev.id)}/prep`, req);
    // Vacío = la de Ajustes: el aviso dice cuál quedó.
    const t = H.prepToast(req.leadMin === null ? { ...req, leadMin: r.prep && r.prep.leadMin } : req, r);
    [S.calendar, S.plan] = await Promise.all([api("GET", "/api/calendar"), api("GET", "/api/plan")]);
    Object.assign(S.cal, { leadEdit: null, leadDraft: null, leadErr: null });
    toast(t.text, t.tone);
  } catch (err) { toast(err.message, "danger"); }
  finally { S.cal.prepBusy = null; if (S.route === "calendario") paintEvPop(false, keep); }
}
function saveLead() {
  const ev = selEvent(), inp = $("#lead-in");
  if (!ev || !inp) return;
  const p = H.parseLead(inp.value);
  if (!p.ok) { Object.assign(S.cal, { leadErr: p.error, leadDraft: inp.value }); paintEvPop(false); const i = $("#lead-in"); if (i) i.focus(); return; }
  return setPrep(ev, { enabled: true, leadMin: p.value });
}
async function delPersonal(ev) {
  try {
    await api("DELETE", `/api/personal/${encodeURIComponent(ev.id)}`);
    S.personal = await api("GET", "/api/personal");
    S.cal.sel = null;
    toast("Evento personal eliminado");
    render();
  } catch (err) { toast(err.message, "danger"); }
}
/** Lleva al chat de Hoy con la pregunta empezada. No la manda: la terminás y la mandás vos. */
function askAboutEvent(ev) {
  S.chat.prefill = `Sobre ${ev.kind === "personal" ? "mi evento" : "la reunión"} "${ev.subject}" del ${T.longDate(evDayKey(ev))} (${evRange(ev)}): `;
  S.chat.focusTa = true;
  S.cal.sel = null;
  location.hash = "#/hoy";
}

// ---------- evento personal: crear y editar ----------
const hhmm = (m) => `${String(Math.floor(m / 60)).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}`;
function openPersonal({ id, date, startMin, title = "" }) {
  const ev = id ? ((S.personal && S.personal.events) || []).find((x) => x.id === id) : null;
  if (id && !ev) return;
  const dKey = ev ? T.localDateKey(new Date(ev.start)) : date;
  const from = ev ? T.localTime(new Date(ev.start)) : hhmm(startMin ?? 9 * 60);
  const to = ev ? T.localTime(new Date(ev.end)) : hhmm(Math.min(23 * 60 + 59, (startMin ?? 9 * 60) + 30));
  const field = (fid, label, value, type = "text", extra = "") => `<div class="lg-field"><label class="lg-field-label" for="${fid}">${label}</label><input id="${fid}" class="lg-input" type="${type}" value="${esc(value)}" ${extra}></div>`;
  const body = `<form class="form" id="pform" novalidate>
    ${field("p-title", "Título", ev ? ev.title : title, "text", 'required maxlength="200" placeholder="Gimnasio, médico, llamar a..."')}
    <div class="inline">${field("p-date", "Día", dKey, "date")}${field("p-from", "Desde", from, "time")}${field("p-to", "Hasta", to, "time")}</div>
    <div class="lg-field"><label class="lg-field-label" for="p-notes">Notas</label><textarea id="p-notes" class="lg-input lg-textarea" rows="3">${esc(ev ? ev.notes || "" : "")}</textarea></div>
    <p class="help">Solo en tu calendario personal: nunca se manda a Outlook ni a Teams.</p>
    <div id="p-msg" aria-live="polite"></div></form>`;
  const d = openDialog({
    title: ev ? "Editar evento personal" : "Nuevo evento personal", icon: "calendar", body, wide: true,
    actions: `${ev ? btn("Borrar", { variant: "danger", icon: "trash", attrs: "data-del" }) : ""}<span class="grow"></span>${btn("Cancelar", { variant: "ghost", attrs: "data-close" })}${btn(ev ? "Guardar" : "Crear", { variant: "primary", icon: "check", attrs: "data-save" })}`,
  });
  const $d = (s) => $(s, d.el);
  setTimeout(() => $d("#p-title").focus(), 60);
  $d("[data-close]").addEventListener("click", d.close);
  const save = async () => {
    const payload = { title: $d("#p-title").value, start: `${$d("#p-date").value}T${$d("#p-from").value}`, end: `${$d("#p-date").value}T${$d("#p-to").value}`, notes: $d("#p-notes").value };
    try {
      const r = await api(ev ? "PUT" : "POST", ev ? `/api/personal/${ev.id}` : "/api/personal", payload);
      S.personal = await api("GET", "/api/personal");
      d.close();
      toast(r.overlaps && r.overlaps.length ? `${ev ? "Guardado" : "Creado"}. Se superpone con: ${r.overlaps.map((o) => o.subject).join(", ")}` : ev ? "Evento guardado" : "Evento creado", r.overlaps && r.overlaps.length ? "info" : "success");
      render();
    } catch (err) {
      $d("#p-msg").innerHTML = `<div class="lg-alert" data-tone="danger" role="alert"><span class="lg-alert-icon">${icon("alert")}</span><div class="lg-alert-body"><p class="lg-alert-title">${esc(err.message)}</p></div></div>`;
    }
  };
  $d("[data-save]").addEventListener("click", save);
  $d("#pform").addEventListener("submit", (e) => { e.preventDefault(); save(); });
  const del = $d("[data-del]");
  if (del) del.addEventListener("click", async () => {
    try { await api("DELETE", `/api/personal/${ev.id}`); S.personal = await api("GET", "/api/personal"); d.close(); toast("Evento borrado"); render(); }
    catch (err) { toast(err.message, "danger"); }
  });
}

// ---------- autoscroll del chat ----------
const NEAR_BOTTOM = 160; // px: si estás a menos de esto del fondo, el chat te sigue (redibujo y streaming)
const isNearBottom = (el) => el.scrollHeight - el.scrollTop - el.clientHeight < NEAR_BOTTOM;
let chatPrev = null; // cómo estaba el chat justo antes del último render(): {top, near, convId, count} o null
/**
 * Qué hace un redibujo del chat con el scroll. Al fondo si se pidió (mandar, abrir o cambiar de
 * conversación), si no había chat antes, si cambió la conversación o si estabas cerca del fondo.
 * Si no, se queda donde estabas y suma los mensajes nuevos al contador del botón.
 */
function chatScrollPlan(prev, { convId, count, force }) {
  if (force || !prev || prev.convId !== convId || prev.near) return { bottom: true, top: 0, added: 0 };
  return { bottom: false, top: prev.top, added: Math.max(0, count - prev.count) };
}
/** Muestra u oculta "Ir a lo último" con el contador de mensajes nuevos. */
function setJump(show) {
  const b = $("#jump-last");
  if (!b) return;
  if (!show) S.chat.unseen = 0;
  const n = S.chat.unseen || 0;
  b.hidden = !show;
  $(".jump-count", b).textContent = n ? String(n) : "";
  b.setAttribute("aria-label", n ? `Ir a lo último, ${n === 1 ? "1 mensaje nuevo" : `${n} mensajes nuevos`}` : "Ir a lo último");
}
function jumpToLast() {
  const msgs = $("#msgs");
  if (msgs) msgs.scrollTo({ top: msgs.scrollHeight, behavior: reduced() ? "auto" : "smooth" });
  setJump(false);
}

// ---------- chat (columna central de Hoy) ----------
const PROVIDERS = [{ value: "claude", label: "Claude Code" }, { value: "openai", label: "Alternativo" }];
// Pedidos rápidos fijos del chat. Seguimiento no manda nada: deja la frase empezada en el cuadro (el chat ya la entiende, followup.add).
const CHAT_CHIPS = [
  { id: "followup", label: "Seguimiento" },
  { id: "propose", label: "Proponer horarios" },
  { id: "focus", label: "Reservar foco" },
];
// Fuera de horario de trabajo los pedidos rápidos cambian: lo tuyo, no Teams ni reuniones.
function chatChipList() {
  if (workOn()) return CHAT_CHIPS;
  return [{ id: "idea", label: "Anotar una idea" }, { id: "personal", label: "Evento personal" }, { id: "remind", label: `Recordame ${nextWd().label}` }];
}
/** Los botones de pedido rápido del chat, según el momento. */
function chatChipsHtml() {
  return chatChipList().map((c) => `<button type="button" class="chip-btn" data-chat-chip="${c.id}"${S.chat.streaming && c.id === "followup" ? " disabled" : ""}>${esc(c.label)}</button>`).join("");
}
/** Repinta solo los chips (cambió el momento) sin tocar el chat ni el borrador. */
function paintChatChips() {
  const el = $(".chat-chips");
  if (!el) return;
  const html = chatChipsHtml();
  if (el.innerHTML !== html) el.innerHTML = html;
}
const FOLLOWUP_DRAFT = "Avisame si  no contesta en 2 h";
/** Ayuda de debajo del cuadro: lo que cuesta mandar lo que hay escrito (ver H.composerHint). */
function composerHintText(draft) {
  const meta = convMeta();
  const ratio = H.fiveHourRatio({ pct: usageView(S.usage, new Date()).five_hour.pct, usd: S.status && S.status.costToday && S.status.costToday.usdFiveHour });
  return H.composerHint({
    draft, tab: !S.chat.sugOff && !S.chat.streaming && currentSuggestions().length > 0,
    cold: Boolean(meta && meta.resumeMode === "liviana") && !S.chat.streaming,
    full: Boolean(S.chat.conv) && S.chat.fullResume === S.chat.conv.id,
    est: (S.status && S.status.resumeEstimate) || null, ratio,
  });
}
function paintHint() {
  const el = $("#ta-hint"), ta = $("#ta");
  if (el && ta) el.textContent = composerHintText(ta.value);
}
/** Chip de pedido rápido: Seguimiento escribe en el cuadro; los otros abren su diálogo. */
function chatChipRun(id) {
  if (id === "propose") return openProposeDialog();
  if (id === "focus") return openFocusDialog();
  if (id === "personal") return openPersonal({ date: T.localDateKey(), startMin: Math.min(23 * 60, Math.ceil((T.localMinutes() + 1) / 30) * 30) });
  const ta = $("#ta");
  if (!ta || ta.disabled) return;
  const draft = id === "idea" ? "Anotá esta idea: " : id === "remind" ? `Recordame ${nextWd().label}: ` : FOLLOWUP_DRAFT;
  ta.value = draft;
  ta.dispatchEvent(new Event("input"));
  ta.focus();
  const at = id === "followup" ? FOLLOWUP_DRAFT.indexOf("  ") + 1 : draft.length;
  ta.setSelectionRange(at, at);
}
/** ¿El chat está en pantalla? Vive en Hoy, en #chat-host. */
const isChatShown = () => S.route === "hoy" && Boolean($("#chat-host"));
/** Redibuja el chat midiendo antes el scroll, así el autoscroll sabe dónde estabas. */
function rerenderChat() {
  const host = $("#chat-host");
  if (!host || S.route !== "hoy") return;
  const m = $("#msgs", host);
  chatPrev = m ? { top: m.scrollTop, near: isNearBottom(m), convId: m.dataset.convId, count: +m.dataset.count || 0 } : null;
  return renderChat(host);
}
/** Metadatos de las conversaciones (costo, minutos de caliente) frescos del server. */
async function refreshConvMeta() {
  try { S.chat.convs = (await api("GET", "/api/chat")).conversations; } catch { return; }
  paintLive();
  renderTopbar();
}
function liveHtml() {
  const ll = liveState();
  const spent = H.formatUsd(H.costOn(S.chat.conv && S.chat.conv.messages, T.localDateKey(), (ts) => T.localDateKey(new Date(ts))));
  const fr = H.fullResumeOffer({ meta: convMeta(), streaming: S.chat.streaming, armed: Boolean(S.chat.conv) && S.chat.fullResume === S.chat.conv.id });
  const full = fr.show ? btn(fr.label, { variant: fr.pressed ? "primary" : "ghost", size: "sm", attrs: `data-full-resume aria-pressed="${fr.pressed}" title="El próximo mensaje retoma la sesión con todo el contexto (cuesta más)"` }) : "";
  return `<span class="dot" data-tone="${ll.tone}" aria-hidden="true"></span><span class="grow">${esc(ll.text)}</span>${full}${spent ? `<span class="mono">${esc(spent)} hoy</span>` : ""}`;
}
function paintLive() {
  const el = $("#live");
  if (el) el.innerHTML = liveHtml();
  paintHint();
}
let dragDepth = 0; // arrastre de imágenes sobre el chat
async function renderChat(host) {
  if (!S.chat.convs.length && !S.chat.loaded) {
    host.innerHTML = `<div class="chat-loading">${skeleton(5)}</div>`;
    const r = await api("GET", "/api/chat");
    S.chat.convs = r.conversations; S.chat.loaded = true;
    if (!S.chat.convs.length) { const c = await api("POST", "/api/chat/new"); S.chat.convs = [{ id: c.id, title: c.title, updatedAt: c.createdAt, count: 0 }]; }
  }
  if (!S.chat.conv) {
    const last = store.get("asistente-conv");
    const id = S.chat.convs.find((c) => c.id === last) ? last : S.chat.convs[0].id;
    S.chat.conv = await api("GET", `/api/chat/${id}`);
    setActiveConv(id);
  }
  if (!host.isConnected || S.route !== "hoy") return;
  // "Preguntarle al asistente" desde otra vista: deja la pregunta empezada, sin mandarla.
  if (S.chat.prefill) { drafts.set(S.chat.conv.id, S.chat.prefill); S.chat.prefill = null; }
  const conv = S.chat.conv, prov = (S.settings && S.settings.provider) || "claude";
  // Si estabas escribiendo, el redibujo no te mueve el cursor (el texto lo guarda drafts).
  const prevTa = $("#ta", host), hadFocus = Boolean(prevTa && document.activeElement === prevTa);
  const caret = hadFocus ? [prevTa.selectionStart, prevTa.selectionEnd] : null;
  const sugs = currentSuggestions();
  const chips = chatChipsHtml();
  const draft = drafts.get(conv.id);
  host.innerHTML = `<div class="conv-scrim" data-close-drawer hidden></div>
    <div class="conv-drawer lg-glass" data-level="3" id="conv-drawer" role="dialog" aria-modal="false" aria-labelledby="conv-drawer-ttl" hidden>
      <div class="row between"><span class="strong" id="conv-drawer-ttl">Conversaciones</span>${btn("Nueva", { variant: "glass", size: "sm", icon: "plus", attrs: "data-new" })}</div>
      <div class="conv-scroll">${S.chat.convs.map((c) => { const cost = H.formatUsd(c.cost); return `<div class="conv-row"><button type="button" class="conv" data-conv="${esc(c.id)}" aria-current="${c.id === conv.id}"><span class="ttl">${esc(c.title)}</span><span class="when">${esc(relTime(c.updatedAt))} · ${c.count} mensajes${cost ? ` · ${esc(cost)}` : ""}</span></button>${btn("Eliminar conversación", { variant: "ghost", size: "sm", icon: "trash", iconOnly: true, attrs: `data-del-conv="${esc(c.id)}"` })}</div>`; }).join("")}</div>
      <p class="xs muted drawer-foot">Esc cierra. Ctrl+K abre la paleta, que también las busca.</p>
    </div>
    <div class="chead"><h2 class="chat-h"><button type="button" class="conv-switch" data-open-drawer aria-haspopup="dialog" aria-expanded="false" aria-controls="conv-drawer" title="Conversaciones">${icon("list", 18)}<span class="ttl ellipsis">${esc(conv.title)}</span>${icon("chevron-down", 14)}</button></h2>
      <span class="grow"></span>${segmented("provider", PROVIDERS, prov, "Proveedor del chat", "sm")}${btn("Eliminar conversación", { variant: "ghost", size: "sm", icon: "trash", iconOnly: true, attrs: `data-del-conv="${esc(conv.id)}"` })}${btn("Nueva conversación", { variant: "ghost", size: "sm", icon: "plus", iconOnly: true, attrs: "data-new" })}</div>
    <div class="live" id="live" role="status">${liveHtml()}</div>
    <div class="msgs-wrap"><div class="msgs" id="msgs" aria-live="polite" data-conv-id="${esc(conv.id)}" data-count="${conv.messages.length}">${conv.messages.length ? conv.messages.map(msgHtml).join("") : chatEmpty()}</div>
      <button type="button" class="jump-last" id="jump-last" aria-label="Ir a lo último" hidden>${icon("chevron-down", 16)}<span>Ir a lo último</span><span class="jump-count"></span></button></div>
    <div class="att-tray" id="att-tray" role="list" aria-label="Imágenes para mandar"${S.chat.att.length ? "" : " hidden"}>${trayHtml()}</div>
    <div class="chat-foot">
      <div class="chat-chips" role="group" aria-label="Pedidos rápidos">${chips}</div>
      <form class="composer" id="composer"><label class="sr-only" for="ta">Mensaje para el asistente</label>
        <input type="file" id="att-input" accept="${ATT_TYPES.join(",")}" multiple hidden>
        ${btn("Adjuntar imagen", { variant: "ghost", icon: "clip", iconOnly: true, attrs: `data-attach${S.chat.streaming ? " disabled" : ""}` })}
        <div class="ta-wrap"><div class="ghost" aria-hidden="true"><span class="ghost-typed"></span><span class="ghost-rest"></span></div>
        <textarea id="ta" rows="1" aria-describedby="ta-hint" placeholder="${sugs.length ? "" : "Escribile al asistente"}" ${S.chat.streaming ? "disabled" : ""}></textarea></div>
        ${S.chat.streaming ? btn("Detener", { variant: "danger", icon: "stop", attrs: "data-stop" }) : `<button type="submit" class="lg-btn lg-btn-${H.emphasis(Boolean(draft.trim())).send}" data-icon-only="true" data-send aria-haspopup="menu" aria-expanded="false" aria-controls="send-menu" aria-label="Enviar" title="Enviar. Clic derecho, Shift+F10 o mantener apretado: Pensar más (Opus)">${icon("send")}</button>
        <div class="lg-glass send-menu" id="send-menu" role="menu" aria-label="Otras formas de enviar" hidden><button type="button" class="send-mi" role="menuitem" data-think aria-disabled="${thinkMoreDisabled(draft, S.chat.streaming)}" aria-label="Pensar más: manda este mensaje con Opus" title="Pensar más: manda este mensaje con Opus">${icon("sparkle", 16)}<span>Pensar más (Opus)</span></button></div>`}
      </form>
      <p id="ta-hint" class="xs muted ta-hint">${esc(composerHintText(draft))}</p>
    </div>`;
  requestAnimationFrame(() => placeThumbs(host));
  bindSegmented(host, "provider", async (v) => {
    try { S.settings = await api("PUT", "/api/settings", { provider: v }); S.status.settings = S.settings; toast(v === "claude" ? "Proveedor: Claude Code" : "Proveedor: alternativo", "info"); }
    catch (err) { toast(err.message, "danger"); }
  });
  const msgs = $("#msgs", host);
  const plan = chatScrollPlan(chatPrev, { convId: conv.id, count: conv.messages.length, force: S.chat.forceBottom });
  S.chat.forceBottom = false; chatPrev = null;
  if (plan.bottom) { msgs.scrollTop = msgs.scrollHeight; setJump(false); }
  else { msgs.scrollTop = plan.top; S.chat.unseen = (S.chat.unseen || 0) + plan.added; setJump(true); }
  msgs.addEventListener("scroll", () => { if (!$("#jump-last").hidden && isNearBottom(msgs)) setJump(false); }, { passive: true });
  $("#jump-last", host).addEventListener("click", jumpToLast);
  bindSendMenu(host);
  const ta = $("#ta", host);
  const grow = () => { ta.style.height = "auto"; ta.style.height = Math.min(220, ta.scrollHeight) + "px"; };
  ta.value = draft;
  if (ta.value) grow();
  const paintGhost = () => {
    const rest = S.chat.sugOff || S.chat.streaming ? "" : ghostFor(ta.value, currentSuggestions()[0]);
    $(".ghost-typed", host).textContent = rest ? ta.value : "";
    $(".ghost-rest", host).textContent = rest;
    paintHint();
  };
  // Una sola acción primaria a la vista: con borrador, Enviar; si no, la de la tarjeta abierta.
  const syncEmphasis = () => {
    const em = H.emphasis(Boolean(ta.value.trim()));
    const send = $("[data-send]", host);
    if (send) send.className = `lg-btn lg-btn-${em.send}`;
    const think = $("[data-think]", host);
    if (think) think.setAttribute("aria-disabled", String(thinkMoreDisabled(ta.value, S.chat.streaming)));
    for (const b of $$("#hoy-left [data-primary]")) b.className = `lg-btn lg-btn-${em.card}`;
  };
  ta.addEventListener("input", () => { drafts.set(conv.id, ta.value); grow(); paintGhost(); syncEmphasis(); });
  ta.addEventListener("keydown", (e) => {
    if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); $("#composer", host).requestSubmit(); return; }
    if (e.key === "Tab" && !e.shiftKey && !S.chat.sugOff) {
      const r = tabComplete(ta.value, currentSuggestions());
      if (r) { e.preventDefault(); ta.value = r.value; drafts.set(conv.id, ta.value); grow(); paintGhost(); syncEmphasis(); }
      return;
    }
    if (e.key === "Escape" && currentSuggestions().length && !S.chat.sugOff) { e.stopPropagation(); S.chat.sugOff = true; paintGhost(); }
  });
  paintGhost();
  syncEmphasis();
  $("#composer", host).addEventListener("submit", (e) => { e.preventDefault(); submitComposer(ta); });
  // Imágenes: pegar (Ctrl+V), arrastrar sobre el chat o el clip.
  ta.addEventListener("paste", (e) => {
    const cd = e.clipboardData;
    // Si también trae texto (Excel, Word) se pega el texto: la imagen ahí es una vista previa, no lo que se quiere mandar.
    if (!cd || !cd.files.length || cd.getData("text/plain")) return;
    e.preventDefault();
    addAttachments(cd.files);
  });
  $("#att-input", host).addEventListener("change", (e) => { addAttachments(e.target.files); e.target.value = ""; });
  if (!host.dataset.dnd) {
    // El host sobrevive a los redibujos del chat: los listeners de arrastre se ponen una sola vez.
    host.dataset.dnd = "1";
    const hasFiles = (e) => e.dataTransfer && [...e.dataTransfer.types].includes("Files");
    host.addEventListener("dragenter", (e) => { if (!hasFiles(e) || S.chat.streaming) return; e.preventDefault(); dragDepth++; host.dataset.drop = ""; });
    host.addEventListener("dragover", (e) => { if (!hasFiles(e) || S.chat.streaming) return; e.preventDefault(); e.dataTransfer.dropEffect = "copy"; });
    host.addEventListener("dragleave", () => { if (dragDepth && --dragDepth === 0) delete host.dataset.drop; });
    host.addEventListener("drop", (e) => {
      if (!hasFiles(e)) return;
      e.preventDefault(); dragDepth = 0; delete host.dataset.drop;
      if (!S.chat.streaming) addAttachments(e.dataTransfer.files);
    });
  }
  host.onclick = (e) => {
    if (e.target.closest("[data-open-drawer]")) return toggleDrawer(true);
    if (e.target.closest("[data-close-drawer]")) return toggleDrawer(false);
    return chatClick(e);
  };
  if (!S.chat.streaming && (hadFocus || S.chat.focusTa)) {
    S.chat.focusTa = false;
    ta.focus();
    const end = ta.value.length;
    ta.setSelectionRange(caret ? Math.min(caret[0], end) : end, caret ? Math.min(caret[1], end) : end);
  }
  if (S.chat.pending) { const t = S.chat.pending; S.chat.pending = null; sendMsg(t); }
}
// ----- imágenes en el chat (v6) -----
// El server vuelve a validar todo (magic bytes, tamaño, cantidad): acá es para avisar rápido.
const ATT_TYPES = ["image/png", "image/jpeg", "image/gif", "image/webp"];
const ATT_MAX_BYTES = 10 * 1024 * 1024, ATT_MAX = 5;
const attUrl = (convId, name) => `/api/chat/${encodeURIComponent(convId)}/attachments/${encodeURIComponent(name)}`;
function trayHtml() {
  return S.chat.att.map((a, i) => `<div class="att-thumb" role="listitem"><img src="${a.url}" alt="${esc(a.file.name || "Imagen")}">${btn(`Quitar ${a.file.name || "imagen"}`, { variant: "glass", size: "sm", icon: "x", iconOnly: true, attrs: `data-att-remove="${i}"` })}</div>`).join("");
}
function paintTray() {
  const tray = $("#att-tray");
  if (!tray) return;
  tray.innerHTML = trayHtml();
  tray.hidden = !S.chat.att.length;
}
function addAttachments(list) {
  const errs = [];
  for (const f of list) {
    const label = f.name || "La imagen";
    if (!ATT_TYPES.includes(f.type)) { errs.push(`${label}: solo png, jpg, gif o webp.`); continue; }
    if (f.size > ATT_MAX_BYTES) { errs.push(`${label}: pasa los 10 MB.`); continue; }
    if (S.chat.att.length >= ATT_MAX) { errs.push(`Máximo ${ATT_MAX} imágenes por mensaje.`); break; }
    S.chat.att.push({ file: f, url: URL.createObjectURL(f) });
  }
  if (errs.length) toast(errs.join(" "), "danger");
  paintTray();
}
function removeAttachment(i) {
  const [a] = S.chat.att.splice(i, 1);
  if (a) URL.revokeObjectURL(a.url);
  paintTray();
  const ta = $("#ta");
  if (ta) ta.focus();
}
/** Sube las imágenes elegidas (una por una) y devuelve sus descriptores; si una falla, no manda nada. */
async function uploadAttachments(convId) {
  const out = [];
  for (const a of S.chat.att) {
    const res = await fetch(`/api/chat/${encodeURIComponent(convId)}/attachments`, { method: "POST", headers: { "Content-Type": a.file.type }, body: a.file });
    const j = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(`${a.file.name || "Una imagen"}: ${j.error || `error ${res.status}`}`);
    out.push(j);
  }
  return out;
}
/** "Pensar más" no sirve con el borrador vacío, con el chat respondiendo ni con "nota:" o "plan:" (esas no usan Claude). */
function thinkMoreDisabled(draft, streaming) {
  const t = String(draft || "").trim();
  return !t || Boolean(streaming) || /^(nota|plan)\s*:/i.test(t);
}
/** Tecla de menú o Shift+F10: abren el menú contextual del botón con foco. */
function isMenuKey(e) {
  return e.key === "ContextMenu" || (e.shiftKey && e.key === "F10");
}
/** Clic derecho, tecla de menú, Shift+F10 o mantener apretado (touch) sobre Enviar abren "Pensar más (Opus)". */
function bindSendMenu(host) {
  const send = $("[data-send]", host), menu = $("#send-menu", host);
  if (!send || !menu) return;
  const item = $("[data-think]", menu);
  let timer = 0, held = false;
  const outside = (e) => { if (!menu.isConnected || (!menu.contains(e.target) && !send.contains(e.target))) close(false); };
  const close = (refocus) => {
    document.removeEventListener("pointerdown", outside, true);
    if (menu.hidden) return;
    menu.hidden = true; send.setAttribute("aria-expanded", "false");
    if (refocus) send.focus();
  };
  const open = () => {
    const ta = $("#ta", host);
    item.setAttribute("aria-disabled", String(thinkMoreDisabled(ta ? ta.value : "", S.chat.streaming)));
    menu.hidden = false; send.setAttribute("aria-expanded", "true");
    document.addEventListener("pointerdown", outside, true);
    item.focus();
  };
  const cancel = () => { clearTimeout(timer); timer = 0; };
  send.addEventListener("contextmenu", (e) => { e.preventDefault(); cancel(); open(); });
  send.addEventListener("keydown", (e) => { if (isMenuKey(e)) { e.preventDefault(); open(); } });
  send.addEventListener("pointerdown", (e) => { if (e.pointerType !== "touch") return; held = false; cancel(); timer = setTimeout(() => { timer = 0; held = true; open(); }, 500); });
  for (const ev of ["pointerup", "pointercancel", "pointerleave"]) send.addEventListener(ev, cancel);
  // Soltar después de mantener apretado no tiene que mandar el mensaje.
  send.addEventListener("click", (e) => { if (held) { held = false; e.preventDefault(); e.stopPropagation(); } }, true);
  menu.addEventListener("keydown", (e) => {
    if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); close(true); }
    else if (e.key === "Tab") close(false);
  });
  item.addEventListener("click", () => close(false));
}
/** Suma think: true al cuerpo del POST del chat cuando el turno va con "Pensar más". */
function withThink(body, think) {
  return think ? { ...body, think: true } : body;
}
async function submitComposer(ta, { think = false } = {}) {
  const t = ta.value.trim();
  if ((!t && !S.chat.att.length) || S.chat.streaming || S.chat.uploading) return;
  let atts = [];
  if (S.chat.att.length) {
    S.chat.uploading = true;
    const tray = $("#att-tray");
    if (tray) tray.setAttribute("aria-busy", "true");
    try { atts = await uploadAttachments(S.chat.conv.id); }
    catch (err) { toast(err.message, "danger"); return; }
    finally { S.chat.uploading = false; if (tray) tray.removeAttribute("aria-busy"); }
    for (const a of S.chat.att) URL.revokeObjectURL(a.url);
    S.chat.att = [];
  }
  drafts.clear(S.chat.conv.id);
  sendMsg(t, atts, { think });
}
function msgAttachments(m) {
  if (!m.attachments || !m.attachments.length || !S.chat.conv) return "";
  return `<div class="msg-atts">${m.attachments.map((a, i) => {
    const url = attUrl(S.chat.conv.id, a.name);
    return `<a class="msg-att" href="${url}" target="_blank" rel="noopener" title="Abrir la imagen en otra pestaña"><img src="${url}" alt="Imagen adjunta ${i + 1}" loading="lazy"></a>`;
  }).join("")}</div>`;
}
/** La conversación que el usuario tiene abierta es la activa: el proceso vivo del chat la sigue. */
function setActiveConv(id) {
  store.set("asistente-conv", id);
  api("POST", `/api/chat/${id}/activate`).catch(() => {});
}
/** Cajón de conversaciones: se abre desde el título; se cierra al elegir una, con Esc o tocando afuera. Ctrl+K es la paleta (5.2). */
function toggleDrawer(open) {
  const d = $("#conv-drawer"), sc = $(".conv-scrim"), b = $("[data-open-drawer]");
  if (!d) return;
  const next = open === undefined ? d.hidden : open;
  d.hidden = !next; sc.hidden = !next; b.setAttribute("aria-expanded", String(next));
  if (next) { const cur = $('.conv[aria-current="true"]', d) || $(".conv", d); if (cur) cur.focus(); }
  else b.focus();
}
/** Sugerencias de la última respuesta del asistente (si la última es suya). */
function currentSuggestions() {
  const msgs = (S.chat.conv && S.chat.conv.messages) || [];
  const last = msgs[msgs.length - 1];
  return last && last.role === "assistant" && Array.isArray(last.suggestions) ? last.suggestions : [];
}
function chatEmpty() {
  const s = ["¿Qué tengo hoy?", "¿Qué me falta responder?", "Armame el plan de mañana", "Preguntale a las sesiones cómo vienen"];
  return `<div class="chat-empty">${empty("sparkle", "¿En qué te ayudo?", "Puedo leer tu calendario y tus menciones, marcar lo que ya respondiste, armarte el plan, anotarte cosas en tu calendario personal y consultar a las sesiones de cada proyecto.", `<div class="suggest">${s.map((x) => btn(x, { variant: "glass", size: "sm", attrs: `data-suggest="${esc(x)}"` })).join("")}</div>`)}</div>`;
}
function provLabel(m) { return m.providerName || (m.provider === "local" ? "Respuesta local" : m.provider === "imagen" ? "Imagen generada" : m.provider === "openai" ? (m.fallback ? "Alternativo (fallback)" : "Alternativo") : "Claude Code"); }
/** Aviso en línea cuando el chat cambia de proveedor. from "claude" es el caso normal (se quedó sin uso). */
function fallbackNotice(ev) {
  const prev = PV.providers().find((p) => p.id === ev.from) || null;
  return fallbackText(ev, { prevName: prev ? prev.nombre : "", localTime: (d) => T.localTime(d) });
}
/** Fuentes de una búsqueda web: lista numerada de links, debajo del texto. */
function msgSources(m) {
  const list = (m.sources || []).filter((s) => s && /^https?:\/\//i.test(s.url || ""));
  if (!list.length) return "";
  return `<div class="msg-sources"><p class="xs strong" id="src-${esc(m.id)}">Fuentes</p><ol aria-labelledby="src-${esc(m.id)}">${list.map((s) => `<li><a href="${esc(s.url)}" target="_blank" rel="noopener">${esc(s.title || s.url)}</a></li>`).join("")}</ol></div>`;
}
/** Imágenes que generó un proveedor: abren en otra pestaña (la app no tiene visor propio). */
function msgImages(m) {
  const list = (m.images || []).filter((a) => a && a.name);
  if (!list.length) return "";
  return `<div class="msg-gens">${list.map((a) => {
    const url = `/api/generated-images/${encodeURIComponent(a.name)}`;
    return `<a class="msg-gen" href="${url}" target="_blank" rel="noopener" title="Abrir la imagen en otra pestaña"><img src="${url}" alt="Imagen generada" loading="lazy"></a>`;
  }).join("")}</div>`;
}
function actionChips(m) {
  if (!m.actions || !m.actions.length) return "";
  return `<div class="act-row">${m.actions.map((a) => {
    const tone = !a.ok ? "danger" : a.undone ? "neutral" : "success";
    const txt = !a.ok ? `No se pudo: ${a.error}` : a.undone ? `Deshecho: ${a.summary}` : a.summary;
    const undo = a.ok && a.undo && !a.undone ? btn("Deshacer", { variant: "ghost", size: "sm", icon: "refresh", attrs: `data-undo="${esc(m.id)}|${esc(a.id)}"` }) : "";
    return `<span class="act">${chip(tone, txt, { icon: !a.ok ? "alert" : a.undone ? "refresh" : "check" })}${undo}</span>`;
  }).join("")}</div>`;
}
function msgHtml(m) {
  if (m.role === "agent") return `<div class="msg" data-role="agent" data-id="${esc(m.id)}"><div class="agent-head">${icon("agents", 16)}<span>Respuesta de <strong class="mono">${esc(m.from)}</strong>${m.project ? ` · ${esc(m.project)}` : ""}</span></div><div class="bubble md">${renderMarkdown(m.content)}</div><div class="meta">${esc(relTime(m.ts))} · ${m.source === "transcript" ? "rescatada de los transcripts" : m.source === "vivo" ? "llegó por SendMessage al proceso vivo" : "llegó al inbox"}${m.source === "vivo" ? " · el asistente la procesó solo" : m.delivered ? " · el asistente ya la vio" : " · el asistente la ve en tu próximo mensaje"}</div></div>`;
  if (m.role === "user") return `<div class="msg" data-role="user">${msgAttachments(m)}${m.content ? `<div class="bubble">${esc(m.content)}</div>` : ""}<div class="meta">${esc(relTime(m.ts))}</div></div>`;
  const alert = m.status === "error" || m.status === "limit"
    ? `<div class="lg-alert" data-tone="${m.status === "limit" ? "warning" : "danger"}" role="alert"><span class="lg-alert-icon">${icon("alert")}</span><div class="lg-alert-body"><p class="lg-alert-title">${m.status === "limit" ? "Claude se quedó sin uso" : "No pude responder"}</p><p class="lg-alert-text">${esc(m.error || "")}${m.status === "limit" && m.resetsAt ? ` Vuelve ${esc(relTime(m.resetsAt))}.` : ""}${m.status === "limit" ? " Podés pasar al proveedor alternativo arriba o activar el fallback automático en Ajustes." : ""}</p></div></div>` : "";
  return `<div class="msg" data-role="assistant" data-id="${esc(m.id)}"><div class="bubble md">${m.content ? renderMarkdown(stripActionBlocks(m.content)) : ""}</div>${msgImages(m)}${msgSources(m)}${actionChips(m)}${alert}<div class="meta">${icon("sparkle", 14)}${esc(provLabel(m))}${m.quick ? ' <span class="msg-tag">consulta rápida</span>' : ""} · ${esc(relTime(m.ts))}${H.formatUsd(m.cost) ? ` <span class="mono">· ${esc(H.formatUsd(m.cost))}</span>` : ""}${m.status === "cancelled" ? " · detenido" : ""}${m.content ? `<button type="button" class="copy-msg" data-copy-msg="${esc(m.id)}" aria-label="Copiar la respuesta completa">${icon("copy", 14)}<span>Copiar respuesta</span></button>` : ""}</div></div>`;
}
async function chatClick(e) {
  if (e.target.closest("[data-full-resume]")) {
    // Un solo uso y por conversación: el próximo mensaje retoma la sesión original con todo el contexto.
    const id = S.chat.conv && S.chat.conv.id;
    S.chat.fullResume = id && S.chat.fullResume !== id ? id : null;
    paintLive();
    if (S.chat.fullResume) toast("El próximo mensaje retoma la conversación completa. Cuesta más que el resumen.", "info");
    return;
  }
  const cb = e.target.closest("[data-copy-code]");
  if (cb) {
    const msgEl = cb.closest("[data-id]");
    const m = msgEl && S.chat.conv.messages.find((x) => x.id === msgEl.dataset.id);
    const text = m ? codeBlocks(m.content)[+cb.dataset.copyCode] : cb.parentElement.querySelector("code").textContent;
    // Bloque ```markdown (el Logging off): con formato, así Teams lo pega con títulos y listas.
    if (cb.dataset.rich) { await copyRich(quoteClipboard(text ?? "")); flashCopied(cb, "Copiar para Teams"); return; }
    await copy(text ?? "");
    flashCopied(cb, "Copiar");
    return;
  }
  // Cita (mensaje para mandar): el markdown sale del mensaje guardado, igual que se renderizó;
  // mientras se escribe (sin id todavía) sale de lo que se ve.
  const qb = e.target.closest("[data-copy-quote]");
  if (qb) {
    const msgEl = qb.closest("[data-id]");
    const m = msgEl && S.chat.conv.messages.find((x) => x.id === msgEl.dataset.id);
    const src = m ? (m.role === "assistant" ? stripActionBlocks(m.content) : m.content) : null;
    const md = src != null ? quoteBlocks(src)[+qb.dataset.copyQuote] : undefined;
    const body = qb.parentElement.querySelector(".quote-body");
    await copyRich(md !== undefined ? quoteClipboard(md) : { html: body.innerHTML, text: body.innerText });
    flashCopied(qb, "Copiar para Teams");
    return;
  }
  const cm2 = e.target.closest("[data-copy-msg]");
  if (cm2) {
    const m = S.chat.conv.messages.find((x) => x.id === cm2.dataset.copyMsg);
    if (m) { await copy(m.content); flashCopied(cm2.querySelector("span"), "Copiar respuesta"); }
    return;
  }
  const del = e.target.closest("[data-del-conv]");
  if (del) return confirmDeleteConv(del.dataset.delConv);
  if (e.target.closest("[data-attach]")) return $("#att-input").click();
  const rmAtt = e.target.closest("[data-att-remove]");
  if (rmAtt) return removeAttachment(+rmAtt.dataset.attRemove);
  const nw = e.target.closest("[data-new]");
  if (nw) {
    if (S.chat.streaming) return;
    const c = await api("POST", "/api/chat/new");
    S.chat.conv = c; setActiveConv(c.id); S.chat.forceBottom = true;
    S.chat.convs.unshift({ id: c.id, title: c.title, updatedAt: c.createdAt, count: 0 });
    S.chat.focusTa = true;
    return rerenderChat();
  }
  const cv = e.target.closest("[data-conv]");
  if (cv) {
    if (S.chat.streaming) return;
    S.chat.conv = await api("GET", `/api/chat/${cv.dataset.conv}`); setActiveConv(cv.dataset.conv); S.chat.forceBottom = true; S.chat.focusTa = true;
    return rerenderChat();
  }
  const un = e.target.closest("[data-undo]");
  if (un) {
    const [mid, aid] = un.dataset.undo.split("|");
    try {
      const r = await api("POST", `/api/chat/${S.chat.conv.id}/actions/${aid}/undo`);
      const msg = S.chat.conv.messages.find((x) => x.id === mid);
      const i = msg.actions.findIndex((x) => x.id === aid);
      msg.actions[i] = r.action;
      toast(`Deshecho: ${r.action.summary}`, "info");
      await loadAll().catch(() => {});
      rerenderChat(); renderTopbar();
      if (isChatShown()) { paintLeft(); paintDay(); }
    } catch (err) { toast(err.message, "danger"); }
    return;
  }
  const cc = e.target.closest("[data-chat-chip]");
  if (cc) return chatChipRun(cc.dataset.chatChip);
  if (e.target.closest("[data-think]")) {
    const ta = $("#ta");
    if (ta && !thinkMoreDisabled(ta.value, S.chat.streaming)) submitComposer(ta, { think: true });
    return;
  }
  const sg = e.target.closest("[data-suggest]");
  if (sg) return sendMsg(sg.dataset.suggest);
  if (e.target.closest("[data-stop]")) { try { await api("POST", "/api/chat/stop"); } catch (err) { toast(err.message, "danger"); } }
}
/** Eliminar una conversación: confirma, la manda a la papelera y deja deshacer unos segundos. */
function confirmDeleteConv(id) {
  const meta = S.chat.convs.find((c) => c.id === id);
  if (!meta) return;
  if (S.chat.streaming && S.chat.conv && S.chat.conv.id === id) return toast("Esa conversación está respondiendo: detenela primero.", "danger");
  const d = openDialog({
    title: "¿Eliminar esta conversación?", icon: "trash",
    description: `"${esc(meta.title)}" y su historial se borran. El asistente deja de usar su sesión de Claude. Podés deshacerlo unos segundos.`,
    actions: `${btn("Cancelar", { variant: "ghost", attrs: "data-close" })}${btn("Eliminar", { variant: "danger", solid: true, icon: "trash", attrs: "data-yes" })}`,
  });
  $("[data-close]", d.el).addEventListener("click", d.close);
  $("[data-yes]", d.el).addEventListener("click", async () => {
    try {
      await api("DELETE", `/api/chat/${id}`);
      d.close();
      S.chat.convs = S.chat.convs.filter((c) => c.id !== id);
      if (S.chat.conv && S.chat.conv.id === id) {
        S.chat.conv = null;
        if (!S.chat.convs.length) { const c = await api("POST", "/api/chat/new"); S.chat.convs = [{ id: c.id, title: c.title, updatedAt: c.createdAt, count: 0 }]; }
      }
      rerenderChat();
      toast(`Conversación eliminada`, "success", { label: "Deshacer", ms: 8000, onClick: async () => {
        try {
          await api("POST", `/api/chat/${id}/restore`);
          S.chat.convs.unshift(meta);
          S.chat.conv = await api("GET", `/api/chat/${id}`); setActiveConv(id); S.chat.forceBottom = true;
          rerenderChat(); toast("Conversación recuperada", "info");
        } catch (err) { toast(err.message, "danger"); }
      } });
    } catch (err) { toast(err.message, "danger"); }
  });
}
/** Feedback "Copiado" por 2 s (también para lectores de pantalla). */
function flashCopied(el, label) {
  el.textContent = "Copiado";
  el.closest("button")?.setAttribute("data-copied", "");
  setTimeout(() => { el.textContent = label; el.closest("button")?.removeAttribute("data-copied"); }, 2000);
}
/** Le pide algo al asistente en el chat de Hoy (lo usan las novedades de Te necesitan). */
function askInChat(text) {
  S.chat.pending = text;
  if (isChatShown()) rerenderChat(); else location.hash = "#/hoy";
}
async function sendMsg(text, atts = [], { think = false } = {}) {
  const conv = S.chat.conv;
  const full = S.chat.fullResume === conv.id; // Retomar completo: vale para este mensaje y se apaga
  S.chat.fullResume = null;
  S.chat.streaming = true;
  const tmpUser = { role: "user", content: text, ts: new Date().toISOString() };
  if (atts.length) tmpUser.attachments = atts.map((a) => ({ name: a.name, path: a.path, mime: a.mime, size: a.size }));
  conv.messages.push(tmpUser);
  S.chat.forceBottom = true; // lo que mandás vos siempre te lleva al fondo
  await rerenderChat();
  const msgs = $("#msgs") || document.createElement("div"); // fuera de Hoy el chat no está en pantalla
  const live = document.createElement("div");
  live.className = "msg"; live.dataset.role = "assistant";
  live.innerHTML = `<div class="bubble md"></div><div class="thinking"><span class="lg-spinner" aria-hidden="true"></span><span class="shimmer">Pensando</span></div>`;
  msgs.appendChild(live); msgs.scrollTop = msgs.scrollHeight;
  const bubble = $(".bubble", live), thinking = $(".thinking", live);
  let text2 = "", raf = 0;
  const paint = () => { raf = 0; bubble.innerHTML = renderMarkdown(stripActionBlocks(text2)) + '<span class="caret" aria-hidden="true"></span>'; if (isNearBottom(msgs)) msgs.scrollTop = msgs.scrollHeight; else if (msgs.isConnected) setJump(true); };
  const setThinking = (t) => { thinking.style.display = ""; $(".shimmer", thinking).textContent = t; };
  // Avisos en línea (cambio de proveedor, búsqueda fallida): quedan sobre el texto mientras dura este turno.
  const addNote = (t) => { const n = document.createElement("p"); n.className = "msg-note"; n.setAttribute("role", "status"); n.innerHTML = `${icon("info", 14)}<span>${esc(t)}</span>`; live.insertBefore(n, bubble); };
  let final = null;
  try {
    const res = await fetch(`/api/chat/${conv.id}/send`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(withThink(H.chatSendBody({ text, attachments: atts.map((a) => a.name), full }), think)) });
    if (!res.ok) { const j = await res.json().catch(() => ({})); throw new Error(j.error || `Error ${res.status}`); }
    const reader = res.body.getReader(), dec = new TextDecoder();
    let buf = "";
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      buf += dec.decode(value, { stream: true });
      let i;
      while ((i = buf.indexOf("\n\n")) >= 0) {
        const chunk = buf.slice(0, i); buf = buf.slice(i + 2);
        const line = chunk.split("\n").find((l) => l.startsWith("data:"));
        if (!line) continue;
        const ev = JSON.parse(line.slice(5));
        if (ev.type === "start") { tmpUser.id = ev.userMessage.id; setThinking(ev.provider === "claude" ? "Pensando con Claude Code" : ev.provider === "local" ? "Resolviendo acá, sin Claude" : "Pensando con el proveedor alternativo"); }
        else if (ev.type === "delta") { text2 += ev.text; thinking.style.display = "none"; if (!raf) raf = requestAnimationFrame(paint); }
        else if (ev.type === "tool") setThinking(`Usando ${ev.name}`);
        else if (ev.type === "actions") setThinking("Aplicando lo que pediste");
        else if (ev.type === "fallback") { const t = fallbackNotice(ev); setThinking(`Sigo con ${ev.toName}`); addNote(t); text2 = ""; }
        else if (ev.type === "search") setThinking(`Buscando en la web con ${ev.provider}…`);
        else if (ev.type === "search-done") setThinking("Pensando");
        else if (ev.type === "search-failed") { setThinking("Pensando"); addNote(`No pude buscar en la web: ${ev.error}`); }
        else if (ev.type === "image") setThinking(`Generando la imagen con ${ev.provider}…`);
        else if (ev.type === "done") { final = ev.message; conv.title = ev.title; }
        else if (ev.type === "error") throw new Error(ev.error);
      }
    }
  } catch (err) {
    final = { id: "x" + Date.now(), role: "assistant", content: text2, status: "error", error: err.message, ts: new Date().toISOString(), provider: S.settings.provider };
  }
  if (raf) cancelAnimationFrame(raf);
  if (final) conv.messages.push(final);
  S.chat.streaming = false;
  S.chat.sugOff = false;
  const meta = S.chat.convs.find((c) => c.id === conv.id);
  if (meta) { meta.title = conv.title; meta.count = conv.messages.length; meta.updatedAt = new Date().toISOString(); }
  if (final && final.actions && final.actions.length) { await loadAll().catch(() => {}); renderTopbar(); if (isChatShown()) { paintLeft(); paintDay(); } }
  S.chat.focusTa = true;
  if (isChatShown()) rerenderChat();
  refreshConvMeta();
}

// ---------- vista: Agentes ----------
function primaryProject(c) {
  const ps = [...new Set(c.msgs.flatMap((m) => [m.fromProject, m.toProject]))];
  // El proyecto raíz (donde corre el asistente) no cuenta si hay otro.
  const non = ps.filter((p) => p !== S.profile.rootProject);
  return non.length ? non.sort()[0] : ps[0] || "Otros";
}
function highlight(text, q) {
  const safe = esc(text);
  if (!q) return safe;
  const re = new RegExp(esc(q).replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "gi");
  return safe.replace(re, (m) => `<mark>${m}</mark>`);
}
function renderAgentes(main) {
  const a = S.agents;
  const header = pageHeader({ eyebrow: "Sesiones de Claude", title: "Agentes", desc: "Lo que el asistente y las sesiones de cada proyecto se dicen entre ellas, últimos 7 días.", actions: btn("Actualizar", { variant: "glass", icon: "refresh", attrs: "data-reload" }) });
  if (!a) { main.innerHTML = header + panel({ body: skeleton(6) }); loadAgents().then(() => S.route === "agentes" && render()); return; }
  const q = S.ag.q.trim().toLowerCase(), proj = S.ag.project;
  const filtered = a.messages.filter((m) => (proj === "all" || m.fromProject === proj || m.toProject === proj)
    && (!q || [m.from, m.to, m.body, m.summary].some((x) => String(x).toLowerCase().includes(q))));
  const convs = new Map();
  for (const m of filtered) { if (!convs.has(m.conversation)) convs.set(m.conversation, { key: m.conversation, label: m.conversationLabel, msgs: [] }); convs.get(m.conversation).msgs.push(m); }
  const list = [...convs.values()].sort((x, y) => Date.parse(y.msgs[y.msgs.length - 1].ts) - Date.parse(x.msgs[x.msgs.length - 1].ts));
  const groups = new Map();
  for (const c of list) { const p = proj !== "all" ? proj : primaryProject(c); if (!groups.has(p)) groups.set(p, []); groups.get(p).push(c); }
  const convPanel = (c) => {
    const all = S.ag.showAll.has(c.key), shown = all ? c.msgs : c.msgs.slice(-6);
    const ps = [...new Set(c.msgs.flatMap((m) => [m.fromProject, m.toProject]))];
    return panel({
      title: `<span class="mono" style="font-size:17px">${esc(c.label)}</span>`, subtitle: `${c.msgs.length} mensajes · el último ${esc(relTime(c.msgs[c.msgs.length - 1].ts))}`,
      actions: ps.map((p) => chip("brand", p)).join(""),
      body: `${c.msgs.length > shown.length ? btn(`Ver los ${c.msgs.length - shown.length} anteriores`, { variant: "ghost", size: "sm", attrs: `data-all="${esc(c.key)}"` }) : ""}<ol class="thread">${shown.map((m, i) => `<li class="tmsg" style="--i:${Math.min(i, 8)}">
        <span class="time" title="${esc(m.ts)}">${esc(T.shortDate(T.localDateKey(new Date(m.ts))))} ${esc(T.localTime(new Date(m.ts)))}</span>
        <div><div class="who"><b>${highlight(m.from, q)}</b>${icon("arrowRight", 14)}<b>${highlight(m.to, q)}</b>${m.delivered ? "" : `<span class="muted">(sin confirmar entrega)</span>`}</div>
        ${m.summary ? `<p class="sum">${highlight(m.summary, q)}</p>` : ""}
        <p class="body" data-body>${highlight(m.body, q)}</p>${m.body.length > 280 ? btn("Ver completo", { variant: "ghost", size: "sm", attrs: "data-expand" }) : ""}</div></li>`).join("")}</ol>`,
    });
  };
  const lv = a.live;
  const liveLine = lv ? `<p class="help live-line">${lv.running
    ? `${icon("dot", 12)} Proceso vivo del asistente: <strong class="mono">${esc(lv.name)}</strong>${lv.busy ? ", respondiendo" : ", esperando"}. Las sesiones le contestan por SendMessage a ese nombre.`
    : `Proceso vivo apagado${lv.enabled ? (lv.wakesToday >= lv.wakeMax ? " por hoy (llegó al tope de despertares)" : "") : " en Ajustes"}: las sesiones contestan al inbox HTTP.`} Despertares automáticos hoy: ${lv.wakesToday} de ${lv.wakeMax}.</p>` : "";
  main.innerHTML = header + liveLine + `<div class="stack enter">
    ${panel({ body: `<div class="filters"><div class="lg-field"><label class="sr-only" for="agq">Buscar</label><div class="lg-input-wrap" data-has-adorn><span class="lg-input-adorn">${icon("search")}</span><input id="agq" class="lg-input" type="search" placeholder="Buscar por sesión o texto" value="${esc(S.ag.q)}"></div></div>
      <div class="chips" role="group" aria-label="Filtrar por proyecto">${["all", ...a.projects].map((p) => `<button type="button" class="chip-btn" data-proj="${esc(p)}" aria-pressed="${p === proj}">${p === "all" ? "Todos" : esc(p)}</button>`).join("")}</div></div>
      <p class="help">${filtered.length} mensajes en ${list.length} conversaciones. Se lee de los transcripts de Claude Code; ${a.stats ? `última lectura en ${a.stats.lastScanMs} ms` : ""}.</p>` })}
    ${list.length ? [...groups.entries()].map(([p, cs]) => `<h2 class="proj-title">${esc(p)}</h2>${cs.map(convPanel).join("")}`).join("") : panel({ body: empty("agents", "No hay mensajes con ese filtro", q ? "Probá con otra búsqueda." : "") })}
  </div>`;
  const inp = $("#agq", main);
  let tmr;
  inp.addEventListener("input", () => { clearTimeout(tmr); tmr = setTimeout(() => { S.ag.q = inp.value; const pos = inp.selectionStart; renderAgentes(main); const n = $("#agq", main); n.focus(); n.setSelectionRange(pos, pos); }, 220); });
  main.onclick = agClick;
}
function agClick(e) {
  const p = e.target.closest("[data-proj]");
  if (p) { S.ag.project = p.dataset.proj; return render(); }
  const all = e.target.closest("[data-all]");
  if (all) { S.ag.showAll.add(all.dataset.all); return render(); }
  const ex = e.target.closest("[data-expand]");
  if (ex) { const b = ex.parentElement.querySelector("[data-body]"); const open = b.toggleAttribute("data-open"); ex.querySelector("span").textContent = open ? "Ver menos" : "Ver completo"; return; }
  if (e.target.closest("[data-reload]")) { S.agents = null; render(); }
}

// ---------- vista: Sesiones ----------
// Lista de hilos (asistente y cada sesión de Claude Code) a la izquierda y el hilo elegido a la
// derecha. "Pedir" no le escribe a la sesión: le deja el pedido al asistente en su chat, y nada
// vuelve solo a una sesión. Se repinta por partes para no perder la búsqueda ni el borrador.
const sesMe = () => (S.agents && S.agents.live && S.agents.live.name) || "";
/** Hilos con los pedidos de "Pedir" encima; el que ya tuvo respuesta se olvida. */
function sesThreads() {
  const a = S.agents || { messages: [] };
  const me = sesMe();
  return H.sessionThreads(a.messages, { me, rootProject: S.profile.rootProject, sessions: S.sessions || [] }).map((t) => {
    const p = S.ses.pending[t.name];
    if (!p) return t;
    const x = H.applyPending(t, p, me);
    if (x.answered && S.ses.asking !== t.name) delete S.ses.pending[t.name];
    return x;
  });
}
/** Hilo a mostrar: el elegido; una sesión del registro sin mensajes todavía; o el primero visible. */
function sesCurrent(all, visible) {
  // El nombre elegido puede venir del registro (otras mayúsculas que el hilo): misma clave que lib/sessions.
  const sel = S.ses.sel ? H.sessionKey(S.ses.sel) : "";
  let t = sel ? all.find((x) => H.sessionKey(x.name) === sel) : null;
  if (!t && sel) {
    const s = (S.sessions || []).find((x) => H.sessionKey(x.name) === sel);
    if (s) {
      t = { key: `reg:${s.name}`, name: s.name, msgs: [], count: 0, projects: s.project ? [s.project] : [], project: s.project || "Otros", last: null, lastFromMe: false, waiting: s.state === "trabajando", session: s, preview: "" };
      if (S.ses.pending[s.name]) t = H.applyPending(t, S.ses.pending[s.name], sesMe());
    }
  }
  return t || visible[0] || all[0] || null;
}
const sesWhen = (ts) => relTime(ts).replace(/^hoy /, "");
function renderSesiones(main) {
  document.body.dataset.fit = "1";
  if (!S.agents) {
    main.innerHTML = `<div class="ses-body"><section class="lg-glass panel list-pane" data-level="1">${skeleton(5)}</section><section class="lg-glass panel thread-pane" data-level="1">${skeleton(6)}</section></div>`;
    loadAgents().then(() => S.route === "sesiones" && render());
    return;
  }
  main.innerHTML = `<div class="ses-body" id="ses-body">
    <section class="lg-glass panel list-pane" data-level="1" aria-labelledby="t-list">
      <div class="phead ses-phead"><h1 class="ptitle" id="t-list">Sesiones</h1><span class="xs muted">últimos 7 días</span><span class="grow"></span>${btn("Abrir", { variant: "glass", size: "sm", icon: "plus", attrs: `data-ses-open aria-expanded="${S.ses.open}" aria-haspopup="dialog"` })}</div>
      <div class="ses-filters">
        <div class="search">${icon("search", 16)}<label for="ses-q" class="sr-only">Buscar</label><input id="ses-q" type="search" autocomplete="off" placeholder="Buscar por sesión o texto" value="${esc(S.ses.q)}"></div>
        <div class="ses-chips" id="ses-chips" role="group" aria-label="Filtrar por proyecto"></div>
      </div>
      <div class="ses-rows" id="ses-rows"></div>
    </section>
    <section class="lg-glass panel thread-pane" data-level="1" aria-labelledby="t-thread" id="ses-thread"></section>
    <div id="ses-pop"></div>
  </div>`;
  paintSes(true);
  paintOpenPop();
  const q = $("#ses-q", main);
  let tmr;
  q.addEventListener("input", () => { clearTimeout(tmr); tmr = setTimeout(() => { S.ses.q = q.value; paintSesList(); }, 180); });
  main.onclick = sesClick;
  main.oninput = (e) => {
    if (e.target.id === "ses-ask") S.ses.drafts[e.target.dataset.name] = e.target.value;
    if (e.target.id === "op-ta") S.ses.openText = e.target.value;
    if (e.target.id === "op-proj") { S.ses.openProject = e.target.value; paintOpenChips(); }
  };
  main.onkeydown = (e) => {
    if (e.target.id === "ses-ask" && e.key === "Enter" && !e.shiftKey && !e.isComposing) { e.preventDefault(); sesAsk(); }
    if (e.key === "Escape" && S.ses.open) { e.preventDefault(); e.stopPropagation(); toggleOpenPop(false); }
  };
}
/** Repinta la lista y el hilo. full: también el pie con el campo de "Pedir" (cambió el hilo elegido). */
function paintSes(full) {
  paintSesList();
  paintSesThread(full);
}
function paintSesList() {
  const host = $("#ses-rows"), chipsHost = $("#ses-chips");
  if (!host) return;
  const all = sesThreads();
  const projects = [...new Set(all.map((t) => t.project))];
  if (S.ses.project !== "all" && !projects.includes(S.ses.project)) projects.push(S.ses.project);
  chipsHost.innerHTML = ["all", ...projects].map((p) => `<button type="button" class="chip-btn" data-ses-proj="${esc(p)}" aria-pressed="${p === S.ses.project}">${p === "all" ? "Todos" : esc(p)}</button>`).join("");
  const visible = H.filterThreads(all, { project: S.ses.project, q: S.ses.q });
  const cur = sesCurrent(all, visible);
  const rows = H.groupThreads(visible).map((g) => `<p class="proj">${esc(g.name)}</p>${g.threads.map((t) => `<button type="button" class="trow" data-ses-sel="${esc(t.name)}" aria-current="${Boolean(cur && cur.name === t.name)}">
      <span class="row trow-top"><span class="dot" data-tone="${t.tone}" aria-hidden="true"></span><span class="sr-only">${esc(t.stateLabel)}: </span><span class="handle ellipsis grow">${esc(t.name)}</span><span class="xs muted">${esc(sesWhen(t.last.ts))}</span></span>
      <span class="xs muted clamp2 trow-sub">${esc(t.preview)}</span>
      ${t.waiting ? `<span class="xs strong trow-sub trow-wait">Trabajando en tu pedido</span>` : ""}</button>`).join("")}`).join("");
  const err = S.agents && S.agents.error ? `<p class="xs muted trow-sub">No pude leer los mensajes: ${esc(S.agents.error)}</p>` : "";
  host.innerHTML = err + (rows || (all.length
    ? empty("search", "Nada con ese filtro", "Probá con otra búsqueda o con Todos.")
    : empty("agents", "Todavía no hay mensajes", "Cuando el asistente y una sesión se escriban, aparece acá.")));
}
function sesLiveHtml() {
  const lv = S.agents && S.agents.live;
  if (!lv) return "";
  const w = H.wakesView({ today: lv.wakesToday, max: lv.wakeMax });
  const text = lv.running
    ? `Proceso vivo <span class="mono">${esc(lv.name)}</span> ${lv.busy ? "respondiendo" : "esperando"}. Las sesiones le contestan por SendMessage.`
    : `Proceso vivo apagado${lv.enabled === false ? " en Ajustes" : ""}: las sesiones le contestan al buzón del asistente.`;
  return `<div class="live"><span class="dot" data-tone="${lv.running ? "success" : "muted"}" aria-hidden="true"></span><span class="grow">${text}</span><span>Despertares hoy <span class="mono">${esc(w.text)}</span></span></div>`;
}
/** Git y GitHub de la sesión abierta (del registro), con el aviso de gh si no anda. */
function sesGitHtml(name) {
  const key = String(name || "").toLowerCase();
  const s = (S.sessions || []).find((x) => String(x.name).toLowerCase() === key);
  const bar = s ? gitBarHtml(s) : "";
  const gh = ghStatusHtml();
  return bar || gh ? `<div class="ses-git">${bar}${gh}</div>` : "";
}
/** "Cerrar sesión" o "Reabrir" según el estado en el registro; sin entrada en el registro, nada. */
function sesCloseBtn(name) {
  const s = (S.sessions || []).find((x) => H.sessionKey(x.name) === H.sessionKey(name));
  if (!s) return "";
  const closed = s.state === "cerrada";
  return btn(closed ? "Reabrir" : "Cerrar sesión", { variant: "ghost", size: "sm", icon: closed ? "refresh" : "check", attrs: `data-ses-close="${esc(s.name)}" data-closed="${closed}"` });
}
async function sesToggleClosed(name, wasClosed) {
  try {
    const r = await api("POST", `/api/sessions/${encodeURIComponent(name)}/${wasClosed ? "reopen" : "close"}`);
    toast(wasClosed ? `${name} reabierta` : r.discarded ? `${name} cerrada, ${r.discarded} ${r.discarded === 1 ? "ítem descartado" : "ítems descartados"}` : `${name} cerrada`, "success");
    await Promise.all([loadSessions(), loadQueue()]);
    renderTopbar();
    paintSes(true);
  } catch (err) { toast(err.message, "danger"); }
}
// A4, Sesiones en pestañas: Conversación, Cambios, Memoria del proyecto y Vista (la de 6.1, que se queda como cuarta).
const SES_TABS = [
  { value: "conversacion", label: "Conversación" },
  { value: "cambios", label: "Cambios" },
  { value: "memoria", label: "Memoria del proyecto" },
  { value: "vista", label: "Vista" },
];
/** La pestaña a mostrar: solo las conocidas; el valor viejo "mensajes" o cualquier otro cae en Conversación. */
function sesTabValue(v) {
  return SES_TABS.some((t) => t.value === v) ? v : "conversacion";
}
/** A qué pestaña va una tecla desde la actual (flechas con vuelta, Inicio, Fin); null si no mueve. */
function sesTabMove(cur, key) {
  const n = SES_TABS.length, i = Math.max(0, SES_TABS.findIndex((t) => t.value === cur));
  if (key === "Home") return SES_TABS[0].value;
  if (key === "End") return SES_TABS[n - 1].value;
  const d = key === "ArrowRight" ? 1 : key === "ArrowLeft" ? -1 : 0;
  return d ? SES_TABS[(i + d + n) % n].value : null;
}
/** Qué hace un chip de receta: sin huecos la manda; con huecos abre el diálogo con esa receta elegida. */
function recipeChipAction(r) {
  return r.holes && r.holes.length ? { kind: "dialog", id: r.id } : { kind: "send", id: r.id };
}
function sesTabsHtml(cur) {
  const on = sesTabValue(S.ses.tab), project = cur.projects[0];
  const tabs = SES_TABS.map((t) => {
    const label = t.value === "memoria" && project ? `Memoria de ${project}` : t.label;
    return `<button type="button" class="ses-tab" role="tab" id="sestab-${t.value}" data-sestab="${t.value}" aria-selected="${t.value === on}" aria-controls="sespanel" tabindex="${t.value === on ? 0 : -1}">${esc(label)}</button>`;
  }).join("");
  return `<div class="ses-tabs" role="tablist" aria-label="Qué ver de esta sesión">${tabs}</div>`;
}
function sesSelectTab(v, focus) {
  v = sesTabValue(v);
  if (v !== sesTabValue(S.ses.tab)) {
    S.ses.tab = v;
    if (v !== "vista") vistaWatchStop();
    S.ses.changes = { name: null };
    S.ses.mem = { project: null };
    paintSesThread(true);
  }
  if (focus) { const t = $(`#sestab-${v}`); if (t) t.focus(); }
}
const clockOf = (iso) => { const d = new Date(iso); return Number.isNaN(d.getTime()) ? "" : d.toLocaleTimeString("es-AR", { hour: "2-digit", minute: "2-digit", hour12: false }); };
// Cambios: commits de hoy, archivos tocados y CI de la rama de la sesión. Lo arma el server con git y gh, sin Claude.
const CI_TONE = { success: "success", failure: "danger", running: "info", other: "neutral" };
const CI_LABEL = { success: "Pasó", failure: "Falló", running: "Corriendo", other: "Sin resultado" };
const CI_EMPTY = {
  "sin-remote": "Esta carpeta no tiene un remoto de GitHub.",
  "sin-gh": "No encontré gh (GitHub CLI) en esta PC.",
  "sin-auth": "gh no tiene sesión iniciada. Corré gh auth login.",
  error: "No pude leer el CI ahora.",
};
function sesChangesBody(st) {
  if (st.loading || (!st.data && !st.err)) return skeleton(4);
  if (st.err) return empty("info", "No pude leer los cambios", esc(st.err));
  const d = st.data;
  if (!d.repo) return empty("info", d.noFolder ? "Esta sesión no tiene carpeta" : "No hay cambios para mostrar", d.noFolder ? "Sin carpeta no hay de dónde leer git." : d.error ? "No pude leer git en esta carpeta." : "Esta carpeta no es un repositorio de git.");
  const commits = d.commits.length
    ? `<ul class="ses-rows">${d.commits.map((c) => `<li class="ses-row"><span class="mono xs">${esc(c.hash)}</span><span class="grow ses-row-text">${esc(c.subject)}</span><span class="xs muted">${esc(clockOf(c.at))}</span></li>`).join("")}</ul>`
    : `<p class="sm muted">Sin commits hoy.</p>`;
  const files = d.files.length
    ? `<ul class="ses-rows">${d.files.map((f) => `<li class="ses-row"><span class="mono xs grow ses-row-text">${esc(f.path)}</span><span class="mono xs ses-add">+${f.add}</span><span class="mono xs ses-del">−${f.del}</span></li>`).join("")}</ul>`
    : `<p class="sm muted">La carpeta no cambió hoy.</p>`;
  const ci = d.ci || {};
  const runs = ci.status === "ok"
    ? (ci.runs.length
      ? `<ul class="ses-rows">${ci.runs.map((r) => `<li class="ses-row"><span class="xs muted">${esc(clockOf(r.at))}</span><span class="grow ses-row-text">${esc(r.title || r.workflow)}</span>${chip(CI_TONE[r.result] || "neutral", CI_LABEL[r.result] || CI_LABEL.other)}</li>`).join("")}</ul>`
      : `<p class="sm muted">Sin corridas de CI en esta rama.</p>`)
    : `<p class="sm muted">${esc(CI_EMPTY[ci.status] || CI_EMPTY.error)}</p>`;
  return `<section class="ses-sec"><h3 class="eyebrow">Commits de hoy</h3>${commits}</section><section class="ses-sec"><h3 class="eyebrow">Archivos tocados</h3>${files}</section><section class="ses-sec"><h3 class="eyebrow">CI</h3>${runs}</section>`;
}
function sesChangesPanel() {
  return `<div class="ses-panel ses-changes" role="tabpanel" id="sespanel" aria-labelledby="sestab-cambios" data-tab="cambios"><div class="ses-panel-scroll" id="ses-chg-body">${sesChangesBody(S.ses.changes)}</div></div>`;
}
async function sesLoadChanges(name) {
  if (S.ses.changes.name === name) return;
  S.ses.changes = { name, data: null, err: null, loading: true };
  const body = () => { const el = $("#ses-chg-body"); if (el && S.ses.changes.name === name) el.innerHTML = sesChangesBody(S.ses.changes); };
  body();
  try {
    const data = await api("GET", `/api/sessions/${encodeURIComponent(name)}/changes`);
    if (S.ses.changes.name === name) S.ses.changes = { name, data, err: null, loading: false };
  } catch (err) {
    if (S.ses.changes.name === name) S.ses.changes = { name, data: null, err: err.message, loading: false };
  }
  body();
}
// Memoria del proyecto: la lista de recuerdos de data/memory/<proyecto>.md, con agregar y borrar de a uno.
function sesMemBody(st) {
  if (st.err) return `<p class="sm muted">${esc(st.err)}</p>`;
  if (st.loading || !st.items) return skeleton(3);
  const n = st.items.length;
  const list = n
    ? `<ul class="ses-rows ses-mem-list">${st.items.map((it, i) => `<li class="ses-row"><span class="grow ses-row-text">${esc(it.text)}</span><button type="button" class="ses-mem-del" data-mem-del="${i}" aria-label="Borrar este recuerdo" title="Borrar este recuerdo">${icon("trash", 16)}</button></li>`).join("")}</ul>`
    : `<p class="sm muted">Todavía no hay recuerdos.</p>`;
  const max = (st.max || 1500).toLocaleString("es-AR");
  return `${list}<p class="xs muted ses-mem-count" aria-live="polite">${n} ${n === 1 ? "recuerdo" : "recuerdos"} · tope de ${max} palabras por proyecto</p>`;
}
function sesMemoryPanel(project) {
  if (!project) return `<div class="ses-panel" role="tabpanel" id="sespanel" aria-labelledby="sestab-memoria" data-tab="memoria">${empty("info", "Esta sesión no tiene proyecto", "La memoria es por proyecto: sin uno no hay dónde guardarla.")}</div>`;
  return `<div class="ses-panel ses-memory" role="tabpanel" id="sespanel" aria-labelledby="sestab-memoria" data-tab="memoria"><div class="ses-panel-scroll">
    <p class="sm muted ses-mem-intro">Lo que el asistente y las sesiones saben de ${esc(project)} sin recargar conversaciones viejas. Lo sumás vos o el asistente; todo se puede editar.</p>
    <div id="ses-mem-body">${sesMemBody(S.ses.mem)}</div></div>
    <div class="composer ses-composer ses-mem-add"><div class="ta-wrap"><label for="ses-mem-in" class="sr-only">Nuevo recuerdo de ${esc(project)}</label><input id="ses-mem-in" type="text" autocomplete="off" maxlength="500" placeholder="Por ejemplo: el deploy es los martes"></div>${btn("Agregar", { variant: "primary", icon: "check", attrs: "data-mem-add" })}</div></div>`;
}
function sesMemApply(project, r) {
  S.ses.mem = { project, items: r.items || [], words: r.words, max: r.max, loading: false, err: null };
  const el = $("#ses-mem-body");
  if (el) el.innerHTML = sesMemBody(S.ses.mem);
}
async function sesLoadMemory(project, quiet = false) {
  if (!quiet && S.ses.mem.project === project) return;
  if (!quiet) { S.ses.mem = { project, items: null, loading: true, err: null }; const el = $("#ses-mem-body"); if (el) el.innerHTML = sesMemBody(S.ses.mem); }
  try {
    const r = await api("GET", `/api/memory/${encodeURIComponent(project)}`);
    if (S.ses.mem.project === project || quiet) sesMemApply(project, r);
  } catch (err) {
    if (S.ses.mem.project === project) { S.ses.mem = { project, items: null, loading: false, err: err.message }; const el = $("#ses-mem-body"); if (el) el.innerHTML = sesMemBody(S.ses.mem); }
  }
}
async function sesMemAdd() {
  const inp = $("#ses-mem-in"), project = S.ses.mem.project;
  if (!inp || !project) return;
  const text = inp.value.trim();
  if (!text) { inp.focus(); return; }
  try {
    const r = await api("POST", `/api/memory/${encodeURIComponent(project)}/items`, { text });
    sesMemApply(project, r);
    inp.value = "";
    toast(`Guardado en la memoria de ${project}`, "success");
  } catch (err) { toast(err.message, "danger"); }
  inp.focus();
}
async function sesMemDel(i) {
  const project = S.ses.mem.project, it = S.ses.mem.items && S.ses.mem.items[i];
  if (!project || !it) return;
  try {
    const r = await api("POST", `/api/memory/${encodeURIComponent(project)}/items/delete`, { line: it.line });
    sesMemApply(project, r);
    toast("Recuerdo borrado", "success");
  } catch (err) { toast(err.message, "danger"); sesLoadMemory(project, true); }
  const inp = $("#ses-mem-in");
  if (inp) inp.focus();
}
// Recetas como chips arriba del campo: un clic la manda (sin huecos) o abre el diálogo (con huecos).
function sesRecipeChips(name, asking) {
  const list = S.ses.recipes[name];
  if (!list || !list.length) return "";
  return list.map((r) => `<button type="button" class="chip-btn" data-ses-chip="${esc(r.id)}"${asking ? " disabled" : ""}>${esc(r.name)}</button>`).join("");
}
async function sesLoadRecipes(name) {
  if (S.ses.recipes[name]) return;
  S.ses.recipes[name] = [];
  try {
    const data = await api("GET", `/api/recipes?session=${encodeURIComponent(name)}`);
    S.ses.recipes[name] = data.recipes || [];
  } catch { delete S.ses.recipes[name]; return; }
  const el = $("#ses-recipe-chips");
  if (el && el.dataset.name === name) { el.innerHTML = sesRecipeChips(name, S.ses.asking === name); el.parentElement.hidden = !S.ses.recipes[name].length; }
}
function sesRecipeChip(id) {
  const name = (($("#ses-ask") || {}).dataset || {}).name;
  const r = name && (S.ses.recipes[name] || []).find((x) => x.id === id);
  if (!r || S.ses.asking) return;
  const a = recipeChipAction(r);
  if (a.kind === "dialog") return openRecipeDialog(name, a.id);
  return sesSend(name, `/api/sessions/${encodeURIComponent(name)}/recipe`, { id: r.id, values: {} }, `Receta: ${r.name}`);
}
function paintSesThread(full) {
  const host = $("#ses-thread");
  if (!host) return;
  const all = sesThreads();
  const cur = sesCurrent(all, H.filterThreads(all, { project: S.ses.project, q: S.ses.q }));
  if (!cur) {
    host.innerHTML = `<div class="ses-none">${empty("agents", "Ninguna sesión para mostrar", "Abrí una sesión o esperá a que alguna le escriba al asistente.")}</div>`;
    host.dataset.name = "";
    return;
  }
  const me = sesMe(), mark = brandMark();
  const changed = host.dataset.name !== cur.name;
  if (changed) full = true;
  const list = $("#ses-msgs", host);
  const keep = !full && list ? { top: list.scrollTop, near: isNearBottom(list) } : null;
  const msgs = cur.msgs.map((m, i) => {
    const mine = m.from === me || m.from === "asistente (inbox)";
    return `<li class="smsg" style="--i:${Math.min(i, 8)}"><span class="avatar" data-mine="${mine}" aria-hidden="true">${esc(H.initials(m.from, { me, mark }))}</span>
      <div class="col smsg-body"><div class="row xs smsg-who"><span class="handle">${esc(m.from)}</span>${icon("arrowRight", 14)}<span class="sr-only">a</span><span class="handle muted">${esc(m.to)}</span><span class="muted">· ${esc(m.pending ? "recién" : relTime(m.ts))}</span>${m.pending || m.delivered === false ? `<span class="lg-chip smsg-chip" data-tone="neutral">Sin confirmar entrega</span>` : ""}</div>
      ${m.summary ? `<p class="smsg-sum">${esc(m.summary)}</p>` : ""}<p class="sm smsg-text">${esc(m.body)}</p></div></li>`;
  }).join("");
  const wait = cur.waiting ? `<li class="row xs muted smsg-wait"><span class="lg-spinner" aria-hidden="true"></span>${esc(cur.name)} todavía no contestó. Cuando lo haga, te aparece en Hoy.</li>` : "";
  const none = cur.msgs.length ? "" : `<li class="xs muted smsg-wait">Todavía no hay mensajes con ${esc(cur.name)}.</li>`;
  const last = cur.msgs[cur.msgs.length - 1];
  const tab = sesTabValue(S.ses.tab);
  if (host.dataset.tab !== tab) full = true;
  const head = `<div class="chead ses-chead"><div class="grow col ses-title"><h2 id="t-thread" class="handle">${esc(cur.name)}</h2><span class="xs muted">${cur.count} ${cur.count === 1 ? "mensaje" : "mensajes"}${last ? ` · el último ${esc(last.pending ? "recién" : relTime(last.ts))}` : ""}</span></div>${cur.projects.map((p) => chip("brand", p)).join("")}${sesCloseBtn(cur.name)}</div>${sesTabsHtml(cur)}${sesGitHtml(cur.name)}${sesLiveHtml()}`;
  const bindTabs = () => {
    const tl = $(".ses-tabs", host);
    if (!tl) return;
    tl.addEventListener("click", (e) => { const b = e.target.closest("[data-sestab]"); if (b) sesSelectTab(b.dataset.sestab, false); });
    tl.addEventListener("keydown", (e) => {
      const v = sesTabMove(sesTabValue(S.ses.tab), e.key);
      if (!v) return;
      e.preventDefault();
      sesSelectTab(v, true);
    });
  };
  // El foco no se pierde si el head se repinta por un refresco de fondo estando en una pestaña.
  const af = document.activeElement && String(document.activeElement.id || "").startsWith("sestab-") ? document.activeElement.id : "";
  const restoreFocus = () => { if (af) { const t = document.getElementById(af); if (t) t.focus(); } };
  // Pestaña Vista (6.1): lo que hizo hoy esta sesión, en el mismo visor que la pantalla Vista.
  if (tab === "vista") {
    if (full || !$("#vista-root", host)) {
      host.innerHTML = `<div id="ses-head">${head}</div><div class="vista-body" id="vista-root" data-mode="session" role="tabpanel" aria-labelledby="sestab-vista"></div>`;
      mountVista($("#vista-root", host), cur.name);
    } else $("#ses-head", host).innerHTML = head;
    host.dataset.name = cur.name;
    host.dataset.tab = tab;
    bindTabs();
    restoreFocus();
    return;
  }
  if (tab === "cambios" || tab === "memoria") {
    const project = cur.projects[0] || "";
    if (full || !$("#sespanel", host)) host.innerHTML = `<div id="ses-head">${head}</div>${tab === "cambios" ? sesChangesPanel() : sesMemoryPanel(project)}`;
    else $("#ses-head", host).innerHTML = head;
    host.dataset.name = cur.name;
    host.dataset.tab = tab;
    bindTabs();
    restoreFocus();
    if (tab === "cambios") sesLoadChanges(cur.name);
    else if (project) {
      const inp = $("#ses-mem-in", host);
      if (inp && !inp.dataset.bound) {
        inp.dataset.bound = "1";
        inp.addEventListener("keydown", (e) => { if (e.key === "Enter") { e.preventDefault(); sesMemAdd(); } });
      }
      sesLoadMemory(project, S.ses.mem.project === project && !full);
    }
    return;
  }
  if (full || !list) {
    const asking = S.ses.asking === cur.name;
    const chips = sesRecipeChips(cur.name, asking), project = cur.projects[0];
    host.innerHTML = `<div id="ses-head">${head}</div><div class="ses-panel" role="tabpanel" id="sespanel" aria-labelledby="sestab-conversacion" data-tab="conversacion"><ol class="msgs ses-msgs" id="ses-msgs" aria-label="Mensajes con ${esc(cur.name)}">${msgs}${wait}${none}</ol>
      <div class="ses-foot"><div class="ses-recipes"${chips ? "" : " hidden"}><span class="eyebrow" id="ses-rec-l">Recetas</span><div class="ses-chips" id="ses-recipe-chips" role="group" aria-labelledby="ses-rec-l" data-name="${esc(cur.name)}">${chips}</div></div>
      <div class="composer ses-composer"><div class="ta-wrap"><label for="ses-ask" class="sr-only">Pedirle algo a esta sesión</label><input id="ses-ask" data-name="${esc(cur.name)}" type="text" autocomplete="off" placeholder="Pedile algo a ${esc(cur.name)} (lo manda el asistente)" value="${esc(S.ses.drafts[cur.name] || "")}"${asking ? " disabled" : ""}></div>
      ${btn("Receta", { variant: "glass", icon: "list", attrs: `data-ses-recipe="${esc(cur.name)}"${asking ? " disabled" : ""}` })}${cur.projects.length ? btn("Memoria", { variant: "glass", icon: "info", attrs: `data-ses-memory="${esc(cur.projects[0])}"` }) : ""}${btn(asking ? "Pidiendo" : "Pedir", { variant: "primary", icon: "send", busy: asking, attrs: `data-ses-ask${asking ? " disabled" : ""}` })}</div>
      <p class="xs muted ses-note">${project ? `Cada receta suma la memoria de ${esc(project)} y le pide que te conteste a vos. ` : ""}Se lee de los transcripts de Claude Code y del buzón del asistente. Mandar un pedido no gasta del asistente; procesar la respuesta, sí.</p></div></div>`;
    host.dataset.name = cur.name;
    host.dataset.tab = tab;
  } else {
    $("#ses-head", host).innerHTML = head;
    list.innerHTML = msgs + wait + none;
  }
  bindTabs();
  restoreFocus();
  sesLoadRecipes(cur.name);
  const ol = $("#ses-msgs", host);
  if (keep && !keep.near) ol.scrollTop = keep.top; else ol.scrollTop = ol.scrollHeight;
}
/** Chips de proyecto del popover "Abrir": los de los hilos y los del registro de sesiones. */
function openProjects() {
  const fromThreads = sesThreads().map((t) => t.project).filter((p) => p && p !== "Otros");
  const fromReg = (S.sessions || []).map((s) => s.project).filter(Boolean);
  return [...new Set([...fromThreads, ...fromReg])];
}
function paintOpenChips() {
  const host = $("#op-chips");
  if (!host) return;
  host.innerHTML = openProjects().map((p) => `<button type="button" class="chip-btn" data-op-proj="${esc(p)}" aria-pressed="${p === S.ses.openProject}">${esc(p)}</button>`).join("");
}
function paintOpenPop() {
  const host = $("#ses-pop");
  if (!host) return;
  if (!S.ses.open) { host.innerHTML = ""; return; }
  host.innerHTML = `<div class="lg-glass open-pop" data-level="3" role="dialog" aria-labelledby="op-t">
    <p class="strong" id="op-t">Abrir una sesión de Claude Code</p>
    <p class="xs muted">Se abre en Windows Terminal, en la carpeta del proyecto, con tu pedido como primer mensaje. Le pido que me conteste a mí.</p>
    <div class="field"><label for="op-proj">Proyecto</label><div class="ses-chips wrap" id="op-chips" role="group" aria-label="Proyectos conocidos"></div><input id="op-proj" class="ses-in" type="text" autocomplete="off" placeholder="O escribí el nombre de la carpeta" value="${esc(S.ses.openProject)}"></div>
    <div class="field"><label for="op-ta">Qué tiene que hacer</label><textarea id="op-ta" class="ses-ta" placeholder="Por ejemplo: revisá el PR 214 y decime si se puede mergear">${esc(S.ses.openText)}</textarea></div>
    <div class="actions ses-pop-actions">${btn("Cancelar", { variant: "ghost", size: "sm", attrs: "data-op-cancel" })}${btn("Abrir sesión", { variant: "primary", size: "sm", icon: "external", attrs: "data-op-go" })}</div></div>`;
  paintOpenChips();
}
function toggleOpenPop(on) {
  S.ses.open = on;
  paintOpenPop();
  const b = $("[data-ses-open]");
  if (b) b.setAttribute("aria-expanded", String(on));
  if (on) setTimeout(() => { const f = $(S.ses.openProject ? "#op-ta" : "#op-proj"); if (f) f.focus(); }, 30);
  else if (b) b.focus();
}
async function sesOpenGo(button) {
  const project = S.ses.openProject.trim(), text = S.ses.openText.trim();
  if (!project || !text) { toast(!project ? "Elegí o escribí el proyecto." : "Escribí qué tiene que hacer.", "danger"); return; }
  button.disabled = true;
  try {
    const r = await api("POST", "/api/sessions/open", { project, text });
    S.ses.openText = ""; S.ses.open = false;
    toast(r.summary || `Sesión abierta en ${project}: aparece acá cuando conteste`, "success");
    paintOpenPop();
    const b = $("[data-ses-open]");
    if (b) { b.setAttribute("aria-expanded", "false"); b.focus(); }
    await loadSessions();
    if (r.session && r.session.name) S.ses.sel = r.session.name;
    paintSes(true);
  } catch (err) { button.disabled = false; toast(err.message, "danger"); }
}
/**
 * "Pedir": POST /api/sessions/:name/ask deja "Pedile a <sesión>: ..." en el chat del asistente
 * (conversación activa) y devuelve su respuesta en streaming, que se consume hasta el final.
 */
/** Consume hasta el final el streaming de un pedido al chat (SSE). onStart con el primer start; un error tira. */
async function drainChatStream(res, onStart) {
  if (!res.ok) { const j = await res.json().catch(() => ({})); throw new Error(j.error || `Error ${res.status}`); }
  const reader = res.body.getReader(), dec = new TextDecoder();
  let buf = "", started = false;
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    buf += dec.decode(value, { stream: true });
    let i;
    while ((i = buf.indexOf("\n\n")) >= 0) {
      const chunk = buf.slice(0, i); buf = buf.slice(i + 2);
      const line = chunk.split("\n").find((l) => l.startsWith("data:"));
      if (!line) continue;
      const ev = JSON.parse(line.slice(5));
      if (ev.type === "start" && !started) { started = true; if (onStart) onStart(); }
      else if (ev.type === "error") throw new Error(ev.error);
    }
  }
}
/** El chat del asistente cambió (el pedido y su respuesta): se vuelve a leer, y las sesiones también. */
async function afterChatAsk() {
  if (S.chat.conv && !S.chat.streaming) {
    try { S.chat.conv = await api("GET", `/api/chat/${S.chat.conv.id}`); } catch { /* sin cambios */ }
    if (isChatShown()) rerenderChat();
  }
  refreshConvMeta();
  await Promise.all([loadAgents(), loadSessions()]);
}
/** Pedir y Receta: lo manda el asistente por "Pedile a"; mientras, el hilo muestra el pedido como pendiente. */
async function sesSend(name, url, body, text, { draft = false } = {}) {
  S.ses.asking = name;
  S.ses.pending[name] = { at: new Date().toISOString(), text };
  if (draft) S.ses.drafts[name] = "";
  paintSes(true);
  let failed = null;
  try {
    const res = await fetch(url, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
    await drainChatStream(res, () => toast(`El asistente se lo pide a ${name}`, "success"));
  } catch (err) { failed = err; }
  S.ses.asking = null;
  if (failed) {
    delete S.ses.pending[name];
    if (draft) S.ses.drafts[name] = text; // el pedido no salió: vuelve al campo
    toast(failed.message, "danger");
  }
  await afterChatAsk();
  if (S.route === "sesiones") { paintSes(true); const f = $("#ses-ask"); if (f) f.focus(); }
}
async function sesAsk() {
  const inp = $("#ses-ask");
  if (!inp || S.ses.asking) return;
  const name = inp.dataset.name, text = inp.value.trim();
  if (!text) { inp.focus(); return; }
  return sesSend(name, `/api/sessions/${encodeURIComponent(name)}/ask`, { text }, text, { draft: true });
}
const HOLE_LABEL = { pr: "Número de PR", rama: "Rama" };
/**
 * 3.4, Receta: elegís una de data/recipes.json, completás sus huecos (la rama y el PR vienen de la
 * sesión) y la manda el asistente, igual que Pedir. Las recetas se suman o cambian editando ese archivo.
 */
async function openRecipeDialog(name, recipeId = null) {
  if (S.ses.asking) return;
  let data;
  try { data = await api("GET", `/api/recipes?session=${encodeURIComponent(name)}`); } catch (err) { toast(err.message, "danger"); return; }
  const list = data.recipes || [];
  if (!list.length) { toast("No hay recetas para esta sesión. Se suman editando data/recipes.json.", "info"); return; }
  const vals = { ...(data.defaults || {}) };
  // recipeId: la que ya elegiste en la paleta (5.2).
  let cur = list.find((r) => r.id === recipeId) || list[0];
  const d = openDialog({
    title: `Receta para ${name}`, icon: "list",
    description: "Un pedido guardado. Lo manda el asistente, igual que Pedir. Para sumar o cambiar recetas, editá data/recipes.json.",
    body: `<div class="lg-field"><span class="lg-field-label" id="rec-l">Receta</span><div class="ses-chips wrap" role="group" aria-labelledby="rec-l">${list.map((r) => `<button type="button" class="chip-btn" data-rec="${esc(r.id)}" aria-pressed="${r.id === cur.id}">${esc(r.name)}</button>`).join("")}</div></div><div id="rec-holes"></div>`,
    actions: `${btn("Cancelar", { variant: "ghost", attrs: "data-close" })}${btn("Mandar", { variant: "primary", icon: "send", attrs: "data-save" })}`,
  });
  const keep = () => $$("[data-hole]", d.el).forEach((i) => { vals[i.dataset.hole] = i.value; });
  const label = (h) => HOLE_LABEL[h] || h;
  const paint = () => {
    $("#rec-holes", d.el).innerHTML = cur.holes.length
      ? cur.holes.map((h) => `<div class="lg-field"><label class="lg-field-label" for="rec-h-${esc(h)}">${esc(label(h))}</label><input id="rec-h-${esc(h)}" class="lg-input" type="text" autocomplete="off" data-hole="${esc(h)}" value="${esc(vals[h] || "")}"></div>`).join("")
      : `<p class="xs muted">No tiene nada para completar.</p>`;
  };
  paint();
  $("[data-close]", d.el).addEventListener("click", d.close);
  d.el.addEventListener("click", (e) => {
    const b = e.target.closest("[data-rec]");
    if (!b) return;
    keep();
    cur = list.find((r) => r.id === b.dataset.rec) || cur;
    $$("[data-rec]", d.el).forEach((x) => x.setAttribute("aria-pressed", String(x === b)));
    paint();
  });
  $("[data-save]", d.el).addEventListener("click", async () => {
    keep();
    const values = Object.fromEntries(cur.holes.map((h) => [h, String(vals[h] || "").trim()]));
    const miss = cur.holes.filter((h) => !values[h]);
    if (miss.length) { toast(`Completá: ${miss.map(label).join(", ")}.`, "danger"); const f = $(`[data-hole="${miss[0]}"]`, d.el); if (f) f.focus(); return; }
    d.close();
    await sesSend(name, `/api/sessions/${encodeURIComponent(name)}/recipe`, { id: cur.id, values }, `Receta: ${cur.name}`);
  });
  const first = $("[data-hole]", d.el) || $("[data-rec]", d.el);
  if (first) first.focus();
}
function sesClick(e) {
  const sel = e.target.closest("[data-ses-sel]");
  if (sel) { S.ses.sel = sel.dataset.sesSel; paintSes(true); return; }
  const pr = e.target.closest("[data-ses-proj]");
  if (pr) { S.ses.project = pr.dataset.sesProj; paintSesList(); return; }
  if (e.target.closest("[data-ses-ask]")) return sesAsk();
  const cl = e.target.closest("[data-ses-close]");
  if (cl) return sesToggleClosed(cl.dataset.sesClose, cl.dataset.closed === "true");
  const rc = e.target.closest("[data-ses-recipe]");
  if (rc) return openRecipeDialog(rc.dataset.sesRecipe);
  const mm = e.target.closest("[data-ses-memory]");
  if (mm) return sesSelectTab("memoria", false);
  const chp = e.target.closest("[data-ses-chip]");
  if (chp) return sesRecipeChip(chp.dataset.sesChip);
  const md = e.target.closest("[data-mem-del]");
  if (md) return sesMemDel(Number(md.dataset.memDel));
  if (e.target.closest("[data-mem-add]")) return sesMemAdd();
  if (e.target.closest("[data-ses-open]")) return toggleOpenPop(!S.ses.open);
  if (e.target.closest("[data-op-cancel]")) return toggleOpenPop(false);
  const op = e.target.closest("[data-op-proj]");
  if (op) { S.ses.openProject = op.dataset.opProj; const inp = $("#op-proj"); if (inp) inp.value = S.ses.openProject; paintOpenChips(); $("#op-ta").focus(); return; }
  const go = e.target.closest("[data-op-go]");
  if (go) return sesOpenGo(go);
}
/** Refresco (SSE "sessions" o el reloj): recarga y repinta sin tirar la búsqueda ni el borrador. */
async function refreshSesiones() {
  await Promise.all([loadAgents(), loadSessions()]);
  if (S.route === "sesiones" && $("#ses-body")) paintSes(false);
}

// ---------- vista: Vista (6.1) ----------
// Lo que hicieron hoy las sesiones: los "files" de sus respuestas y lo nuevo de git de cada proyecto.
// Se ve en un iframe con sandbox sin allow-same-origin (origen opaco: no llega a la API del asistente),
// se recarga solo cuando cambia el archivo o su carpeta, y "Pedir cambio" se lo manda a la sesión que lo hizo.
// Lo mismo arma la pantalla Vista y la pestaña Vista de Sesiones (ahí, filtrada por esa sesión).
const VISTA_SEEN_KEY = "asistente-vista-seen";
const vistaSeenAt = () => { const n = Number(store.get(VISTA_SEEN_KEY)); return Number.isFinite(n) && n > 0 ? n : null; };
let vistaLoading = null;
async function loadVista() {
  const session = S.vista.session;
  try {
    const data = await api("GET", `/api/vista${session ? `?session=${encodeURIComponent(session)}` : ""}`);
    if (S.vista.session !== session) return; // se cambió de sesión mientras cargaba
    S.vista.data = data; S.vista.dataFor = session; S.vista.err = null;
  } catch (err) { S.vista.err = err.message; S.vista.data = S.vista.data || { groups: [], count: 0 }; S.vista.dataFor = session; }
}
/** Los enlaces a artifacts (6.2) y si el modo ahorro frena el automático. Leerlos no usa Claude. */
async function loadArtifacts() {
  try { S.vista.art = await api("GET", "/api/vista/artifacts"); } catch (err) { S.vista.art = { ...S.vista.art, error: err.message }; }
}
const vistaLink = (f) => (f ? (S.vista.art.links || []).find((l) => l.path.toLowerCase() === f.path.toLowerCase()) || null : null);
const vistaFiles = () => ((S.vista.data && S.vista.data.groups) || []).flatMap((g) => g.files.map((f) => ({ ...f, session: g.session })));
function vistaCurrent() {
  const all = vistaFiles();
  return all.find((f) => f.path === S.vista.sel) || all[0] || null;
}
/** El elegido en la pestaña Artifacts, por url (no hay path cuando el HTML ya no está en la PC). */
function vistaLocalCurrent() {
  const all = S.vista.local.items || [];
  return all.find((it) => it.url === S.vista.local.sel) || null;
}
function renderVista(main) {
  document.body.dataset.fit = "1";
  main.innerHTML = `<div class="vista-body" id="vista-root" data-mode="screen"></div>`;
  mountVista($("#vista-root", main), null);
}
/** Arma Vista en root. session: la de la pestaña de Sesiones (filtra) o null (la pantalla, todas). */
function mountVista(root, session) {
  vistaWatchStop();
  clearVistaLocalTimer();
  if (S.vista.session !== session) { S.vista.session = session; S.vista.data = null; S.vista.dataFor = undefined; S.vista.sel = null; S.vista.code = false; S.vista.draft = ""; }
  const showTabs = session === null;
  const tab = showTabs ? (S.vista.tab || "hoy") : "hoy";
  root.dataset.vtab = tab;
  const glass = root.dataset.mode === "screen" ? ` lg-glass panel" data-level="1"` : `"`;
  const tabsHtml = showTabs ? `<div class="vista-tabs">${segmented("vtab", [{ value: "hoy", label: "Hoy" }, { value: "local", label: "Artifacts" }], tab, "Qué mostrar", "sm")}</div>` : "";
  const searchHtml = tab === "local" ? `<div class="vista-search"><label for="vista-local-q" class="sr-only">Buscar artifacts por título o proyecto</label><div class="ta-wrap"><input id="vista-local-q" type="text" autocomplete="off" placeholder="Buscar por título o proyecto" value="${esc(S.vista.local.q)}"></div></div>` : "";
  const note = tab === "local"
    ? "Salen de las sesiones de Claude Code de esta PC. Verlos no usa Claude."
    : "Salen de lo que las sesiones te mandan y de los archivos nuevos de cada proyecto. Verlos no usa Claude.";
  root.innerHTML = `<section class="vista-list-pane${glass} aria-labelledby="vista-t">
      <div class="phead vista-phead"><h1 class="ptitle" id="vista-t">${tab === "local" ? "Artifacts de esta PC" : "Lo que hicieron hoy"}</h1><span class="grow"></span>${tab === "local" ? "" : btn("Marcar visto", { variant: "ghost", size: "sm", icon: "check", attrs: "data-v-seen" })}</div>
      ${tabsHtml}${searchHtml}
      <p class="xs muted vista-count" id="vista-count" aria-live="polite"></p>
      <div class="vista-list" id="vista-list"></div>
      <p class="xs muted vista-note">${note}</p>
    </section>
    <section class="vista-viewer${root.dataset.mode === "screen" ? ` lg-glass panel" data-level="1"` : `"`} id="vista-viewer" aria-label="Visor"></section>`;
  root.addEventListener("click", vistaClick);
  root.addEventListener("input", (e) => {
    if (e.target.id === "vista-ask") S.vista.draft = e.target.value;
    if (e.target.id === "vista-local-q") { S.vista.local.q = e.target.value; paintVistaLocalList(); }
  });
  root.addEventListener("keydown", (e) => {
    if (e.target.id === "vista-ask" && e.key === "Enter" && !e.shiftKey && !e.isComposing) { e.preventDefault(); e.stopPropagation(); vistaAsk(); }
  });
  if (showTabs) { bindSegmented(root, "vtab", (v) => { S.vista.tab = v; mountVista(root, session); }); requestAnimationFrame(() => placeThumbs(root)); }
  // Mutuamente excluyente: la pestaña Artifacts pinta su propia lista y su propio visor, nunca los de Hoy.
  if (tab === "local") {
    paintVistaLocalList();
    refreshVistaLocal();
  } else if (S.vista.data && S.vista.dataFor === session) {
    paintVistaList(); paintVistaViewer();
  } else {
    $("#vista-list", root).innerHTML = skeleton(4); $("#vista-viewer", root).innerHTML = skeleton(6);
  }
  refreshVista();
}
/** Recarga la lista (SSE, reloj o al entrar) y repinta; el visor solo si cambió el archivo elegido. */
async function refreshVista() {
  if (!$("#vista-root")) return;
  if (!vistaLoading) vistaLoading = Promise.all([loadVista(), loadArtifacts()]).finally(() => { vistaLoading = null; });
  await vistaLoading;
  const root = $("#vista-root");
  if (!root) return;
  if (root.dataset.vtab === "local") return; // la pestaña Artifacts se actualiza con refreshVistaLocal, no acá
  const before = $("#vista-viewer") && $("#vista-viewer").dataset.path;
  paintVistaList();
  const cur = vistaCurrent();
  if (!$("#vista-viewer").dataset.painted || (cur ? cur.path : "") !== (before || "")) paintVistaViewer();
  else paintVistaSync();
}
function paintVistaList() {
  const root = $("#vista-root");
  if (root && root.dataset.vtab === "local") return; // la pestaña Artifacts pinta aparte, esto no la pisa
  const host = $("#vista-list"), countEl = $("#vista-count");
  if (!host) return;
  const groups = (S.vista.data && S.vista.data.groups) || [];
  const seen = vistaSeenAt(), cur = vistaCurrent();
  const { count, newCount } = V.vistaCounts(groups, seen);
  countEl.textContent = count ? `${count} para ver · ${newCount} ${newCount === 1 ? "nuevo" : "nuevos"}` : "";
  const err = S.vista.err ? `<p class="xs muted">No pude leer la lista: ${esc(S.vista.err)}</p>` : "";
  const rows = groups.map((g) => `<p class="proj">${esc(g.session)}</p>${g.files.map((f) => {
    const fresh = V.isNew(f, seen);
    return `<button type="button" class="trow vrow" data-v-sel="${esc(f.path)}" aria-current="${Boolean(cur && cur.path === f.path)}">
      <span class="row trow-top">${fresh ? `<span class="dot" data-tone="brand" aria-hidden="true"></span><span class="sr-only">Nuevo: </span>` : ""}<span class="handle ellipsis grow">${esc(f.name)}</span><span class="xs muted">${esc(f.ext)}</span></span>
      <span class="xs muted trow-sub ellipsis">${esc(g.session)} · ${esc(relTime(f.mtime))}</span></button>`;
  }).join("")}`).join("");
  host.innerHTML = err + (rows || empty("eye", "Nada para ver hoy", S.vista.session
    ? `Cuando ${esc(S.vista.session)} haga o cambie un html, svg, imagen, pdf, md o video, aparece acá.`
    : "Cuando una sesión haga o cambie un html, svg, imagen, pdf, md o video, aparece acá."));
}

// ---------- vista: pestaña Artifacts (los de claude.ai publicados desde esta PC) ----------
// Se encuentran solos leyendo los transcripts de Claude Code (lib/localartifacts.mjs); no hace
// falta que nadie los registre a mano. Cada fila abre el artifact en una pestaña nueva.
let vistaLocalTimer = null;
function clearVistaLocalTimer() { if (vistaLocalTimer) { clearTimeout(vistaLocalTimer); vistaLocalTimer = null; } }
const normText = (s) => String(s || "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();
async function loadLocalArtifacts() {
  try {
    const data = await api("GET", "/api/vista/local-artifacts");
    S.vista.local.items = data.items || [];
    S.vista.local.scanning = Boolean(data.scanning);
    S.vista.local.scannedAt = data.scannedAt || null;
    S.vista.local.error = data.error || null;
  } catch (err) { S.vista.local.error = err.message; }
  S.vista.local.loaded = true;
}
/** Carga y pinta la pestaña Artifacts; mientras busca y no encontró nada, reintenta cada 3s. */
async function refreshVistaLocal() {
  await loadLocalArtifacts();
  const root = $("#vista-root");
  if (!root || root.dataset.vtab !== "local") return;
  paintVistaLocalList();
  clearVistaLocalTimer();
  if (S.vista.local.scanning && !S.vista.local.items.length) {
    vistaLocalTimer = setTimeout(() => {
      const r = $("#vista-root");
      if (r && r.dataset.vtab === "local") refreshVistaLocal();
    }, 3000);
  }
}
function paintVistaLocalList() {
  const host = $("#vista-list"), countEl = $("#vista-count");
  if (!host) return;
  if (countEl) countEl.textContent = "";
  const err = S.vista.local.error ? `<p class="xs muted">No pude leer los artifacts: ${esc(S.vista.local.error)}</p>` : "";
  const all = S.vista.local.items || [];
  if (!all.length) {
    if (!S.vista.local.loaded || S.vista.local.scanning) { host.innerHTML = err + empty("eye", "Buscando artifacts en la PC…"); }
    else host.innerHTML = err + empty("eye", "No hay artifacts publicados desde esta PC");
    paintVistaLocalViewer();
    return;
  }
  // Al entrar sin nada elegido, el primero que todavía tenga el HTML en la PC.
  if (!S.vista.local.sel) {
    const first = all.find((it) => it.exists);
    if (first) S.vista.local.sel = first.url;
  }
  const q = normText(S.vista.local.q);
  const items = q ? all.filter((it) => normText(it.title).includes(q) || normText(it.project).includes(q)) : all;
  const rows = items.map((it) => `<button type="button" class="trow vrow" data-v-local="${esc(it.url)}" aria-current="${Boolean(S.vista.local.sel === it.url)}">
      <span class="row trow-top"><span class="handle ellipsis grow">${esc(it.title)}</span></span>
      <span class="xs muted trow-sub ellipsis">${esc(it.project || "")}${it.project ? " · " : ""}${esc(relTime(it.lastAt))}${it.versions > 1 ? ` · ${it.versions} versiones` : ""}${it.exists ? "" : " · solo en claude.ai"}</span>
    </button>`).join("");
  host.innerHTML = err + (rows || empty("eye", "No hay artifacts publicados desde esta PC"));
  paintVistaLocalViewer();
}
/** El visor de un artifact local: el mismo visor de Hoy (barra, tamaños, código, ventana aparte y
 * recarga en vivo), sin lo que depende de una sesión (el pedido de cambio y la fila de publicación 6.2). */
function paintVistaLocalViewer() {
  const host = $("#vista-viewer");
  if (!host) return;
  host.dataset.painted = "1";
  host.dataset.path = "";
  const it = vistaLocalCurrent();
  vistaWatchStop();
  if (!it || !it.exists) {
    host.dataset.localSel = "";
    const link = it ? `<p class="xs"><a href="${esc(it.url)}" target="_blank" rel="noopener">Abrir en claude.ai</a></p>` : "";
    const [title, sub] = !it ? ["Elegí un artifact", "El visor lo muestra acá."]
      : it.dataOnly ? ["Se ve solo en claude.ai", "Es un diseño o una presentación de claude.ai: en la PC solo quedan sus datos."]
      : ["Ya no está en esta PC", "El HTML ya no está en esta PC. En claude.ai sigue."];
    host.innerHTML = `<div class="vista-none">${empty("eye", title, sub)}${link}</div>`;
    return;
  }
  host.dataset.localSel = it.url;
  const code = S.vista.code;
  host.innerHTML = `<div class="vbar">
      <div class="grow col vbar-title"><h2 class="handle ellipsis" id="vista-name">${esc(it.title)}</h2><span class="xs muted ellipsis">${esc(it.project || "")}${it.project ? " · " : ""}se recarga solo</span></div>
      <div class="row vbar-actions">${segmented("vsize", V.VIEW_SIZES.map((s) => ({ value: s.id, label: s.label })), S.vista.size, "Tamaño del visor", "sm")}
      ${btn(code ? "Ver diseño" : "Ver código", { variant: "glass", size: "sm", icon: code ? "eye" : "list", attrs: `data-v-local-code aria-pressed="${code}"` })}
      ${btn("Ventana aparte", { variant: "glass", size: "sm", icon: "external", attrs: "data-v-local-window" })}
      <a class="lg-btn lg-btn-ghost" data-size="sm" href="${esc(it.url)}" target="_blank" rel="noopener">${icon("external")}<span>Abrir en claude.ai</span></a>
      ${btn("Borrar de esta PC", { variant: "ghost", size: "sm", icon: "trash", attrs: "data-v-local-delete" })}</div>
    </div>
    <div class="vstage" id="vista-stage"><div class="vframe" style="width:${(V.VIEW_SIZES.find((s) => s.id === S.vista.size) || V.VIEW_SIZES[0]).width}">${code ? `<pre class="vcode" id="vista-code" tabindex="0" aria-label="Código de ${esc(it.title)}">Cargando...</pre>` : vistaFrameHtml({ kind: "html", name: it.title }, it.view)}</div></div>`;
  bindSegmented(host, "vsize", (v) => { S.vista.size = v; const fr = $(".vframe", host); if (fr) fr.style.width = (V.VIEW_SIZES.find((s) => s.id === v) || V.VIEW_SIZES[0]).width; });
  requestAnimationFrame(() => placeThumbs(host));
  if (code) vistaLocalLoadCode(it);
  vistaLocalWatchStart(it);
}
/** "Borrar de esta PC": confirma y borra solo la copia local (nunca el artifact de claude.ai). */
function confirmDeleteLocalCopy(it) {
  const id = String(it.url || "").replace(/\/+$/, "").split("/").pop();
  const d = openDialog({
    title: "¿Borrar de esta PC?", icon: "trash",
    description: "Se borra solo la copia de esta PC. En claude.ai sigue.",
    actions: `${btn("Cancelar", { variant: "ghost", attrs: "data-close" })}${btn("Borrar", { variant: "danger", solid: true, icon: "trash", attrs: "data-yes" })}`,
  });
  $("[data-close]", d.el).addEventListener("click", d.close);
  $("[data-yes]", d.el).addEventListener("click", async () => {
    try {
      await api("DELETE", `/api/vista/local-artifacts/${encodeURIComponent(id)}`);
      d.close();
      toast("Copia borrada de esta PC", "info");
      await refreshVistaLocal();
    } catch (err) { toast(err.message, "danger"); }
  });
}
async function vistaLocalLoadCode(it) {
  try {
    const res = await fetch(V.rawUrl(it.view), { cache: "no-store" });
    if (!res.ok) throw new Error(`Error ${res.status}`);
    const text = await res.text();
    const pre = $("#vista-code");
    if (pre && $("#vista-viewer").dataset.localSel === it.url) pre.textContent = text;
  } catch (err) { const pre = $("#vista-code"); if (pre) pre.textContent = `No pude leer el código: ${err.message}`; }
}
/** Recarga en vivo de un artifact local: watch ya viene armado del server, no hace falta derivarlo. */
function vistaLocalWatchStart(it) {
  if (!it.watch || typeof EventSource === "undefined") return;
  const es = new EventSource(it.watch);
  S.vista.es = es;
  es.onmessage = (m) => {
    let ev; try { ev = JSON.parse(m.data); } catch { return; }
    if (ev.type !== "change") return;
    const stage = $("#vista-stage");
    if (!stage || $("#vista-viewer").dataset.localSel !== it.url) { vistaWatchStop(); return; }
    if (S.vista.code) { vistaLocalLoadCode(it); return; }
    const el = $("iframe, img, video", stage);
    if (el) el.src = `${it.view}?v=${Date.now()}`;
  };
}
/** El visor del archivo elegido: barra, estado de publicación (6.2 va en el hueco), escenario y pedido de cambio. */
function paintVistaViewer() {
  const host = $("#vista-viewer");
  if (!host) return;
  host.dataset.painted = "1";
  const f = vistaCurrent();
  vistaWatchStop();
  if (!f) { host.dataset.path = ""; host.innerHTML = `<div class="vista-none">${empty("eye", "Elegí un archivo", "El visor lo muestra acá y lo recarga cuando la sesión lo cambia.")}</div>`; return; }
  host.dataset.path = f.path;
  const codeOk = V.canShowCode(f.kind), code = codeOk && S.vista.code;
  const asking = S.vista.asking;
  host.innerHTML = `<div class="vbar">
      <div class="grow col vbar-title"><h2 class="handle ellipsis" id="vista-name">${esc(f.name)}</h2><span class="xs muted ellipsis" title="${esc(f.path)}">${esc(f.session)} · ${esc(f.rel || f.path)} · se recarga solo</span></div>
      <div class="row vbar-actions">${segmented("vsize", V.VIEW_SIZES.map((s) => ({ value: s.id, label: s.label })), S.vista.size, "Tamaño del visor", "sm")}
      ${codeOk ? btn(code ? "Ver diseño" : "Ver código", { variant: "glass", size: "sm", icon: code ? "eye" : "list", attrs: `data-v-code aria-pressed="${code}"` }) : ""}
      ${btn("Ventana aparte", { variant: "glass", size: "sm", icon: "external", attrs: "data-v-open" })}</div>
    </div>
    <div class="row xs vsync" id="vista-sync" aria-live="polite"></div>
    <div class="vstage" id="vista-stage"><div class="vframe" style="width:${(V.VIEW_SIZES.find((s) => s.id === S.vista.size) || V.VIEW_SIZES[0]).width}">${code ? `<pre class="vcode" id="vista-code" tabindex="0" aria-label="Código de ${esc(f.name)}">Cargando...</pre>` : vistaFrameHtml(f, f.url)}</div></div>
    <div class="composer vask"><label for="vista-ask" class="vask-pre mono">en ${esc(f.name)},</label><div class="ta-wrap"><input id="vista-ask" type="text" autocomplete="off" placeholder="${esc(V.askPlaceholder(f.session))}" value="${esc(S.vista.draft)}"${asking ? " disabled" : ""}></div>
    ${btn(asking ? "Pidiendo" : "Pedir cambio", { variant: "primary", icon: "send", busy: asking, attrs: `data-v-ask${asking ? " disabled" : ""}` })}</div>`;
  bindSegmented(host, "vsize", (v) => { S.vista.size = v; const fr = $(".vframe", host); if (fr) fr.style.width = (V.VIEW_SIZES.find((s) => s.id === v) || V.VIEW_SIZES[0]).width; });
  paintVistaSync();
  requestAnimationFrame(() => placeThumbs(host));
  if (code) vistaLoadCode(f);
  vistaWatchStart(f);
}
/**
 * La fila de publicación (6.2): solo esa fila se repinta, el iframe no se recarga. Un HTML sin enlace
 * ofrece "Publicar como artifact"; enlazado, el chip de estado, el link, auto o manual y "Sincronizar ahora".
 */
function paintVistaSync() {
  const row = $("#vista-sync"), f = vistaCurrent();
  if (!row || !f) return;
  const link = vistaLink(f), c = V.artifactChip(link);
  const busy = S.vista.publishing || Boolean(link && link.pending);
  const detail = c.detail ? `<span class="muted vsync-detail">${esc(c.detail)}</span>` : "";
  const err = S.vista.art.error ? `<span class="muted vsync-detail">No pude leer los artifacts: ${esc(S.vista.art.error)}</span>` : "";
  let actions = "";
  if (f.kind === "html" && (!link || !link.url)) {
    // Primera publicación, o reintento si no hubo sesión o falló antes de tener url.
    actions = btn(busy ? "Publicando" : "Publicar como artifact", { variant: "glass", size: "sm", icon: "send", busy, attrs: `data-v-publish${busy ? " disabled" : ""}` });
  }
  if (link && link.url) {
    const held = V.autoHeldText(S.vista.art.autoHeld, link.mode);
    actions = `<a class="lg-btn lg-btn-ghost" data-size="sm" href="${esc(link.url)}" target="_blank" rel="noopener noreferrer">${icon("external")}<span>Abrir artifact</span></a>
      ${segmented("vamode", [{ value: "auto", label: "Auto" }, { value: "manual", label: "Manual" }], link.mode, "Cómo se publica", "sm")}
      ${btn(busy ? "Publicando" : "Sincronizar ahora", { variant: "glass", size: "sm", icon: "refresh", busy, attrs: `data-v-sync${busy ? " disabled" : ""}` })}
      ${held ? `<span class="muted vsync-detail">${esc(held)}</span>` : ""}`;
  }
  const html = `${chip(c.tone, c.label, { live: Boolean(link && link.pending) })}${detail}${actions ? `<span class="row vsync-actions">${actions}</span>` : ""}${err}`;
  if (row.vsyncHtml === html) return; // igual: no repetir el aviso del lector de pantalla
  row.vsyncHtml = html;
  row.innerHTML = html;
  bindSegmented(row, "vamode", (v) => vistaArtifact("/api/vista/artifact/mode", { path: f.path, mode: v }));
  requestAnimationFrame(() => placeThumbs(row));
}
/** Publicar, sincronizar o cambiar el modo. El server contesta apenas queda el pedido; el resto llega por SSE. */
async function vistaArtifact(url, body, okText) {
  const f = vistaCurrent();
  if (!f || S.vista.publishing) return;
  S.vista.publishing = true; paintVistaSync();
  try {
    await api("POST", url, body);
    if (okText) toast(okText, "success");
  } catch (err) { toast(err.message, "danger"); }
  S.vista.publishing = false;
  await loadArtifacts();
  paintVistaSync();
}
function vistaFrameHtml(f, src) {
  const fr = V.frameFor(f.kind);
  if (!fr) return `<p class="xs muted">No se puede mostrar este tipo.</p>`;
  if (fr.tag === "img") return `<img class="vmedia" src="${esc(src)}" alt="${esc(f.name)}">`;
  if (fr.tag === "video") return `<video class="vmedia" src="${esc(src)}" controls preload="metadata"></video>`;
  const sb = fr.sandbox === null ? "" : ` sandbox="${esc(fr.sandbox)}"`;
  return `<iframe class="vdoc" src="${esc(src)}" title="Vista de ${esc(f.name)}"${sb} referrerpolicy="no-referrer"></iframe>`;
}
async function vistaLoadCode(f) {
  try {
    const res = await fetch(V.rawUrl(f.url), { cache: "no-store" });
    if (!res.ok) throw new Error(`Error ${res.status}`);
    const text = await res.text();
    const pre = $("#vista-code");
    if (pre && $("#vista-viewer").dataset.path === f.path) pre.textContent = text; // textContent: texto plano escapado
  } catch (err) { const pre = $("#vista-code"); if (pre) pre.textContent = `No pude leer el código: ${err.message}`; }
}
/** Recarga en vivo: el server avisa por SSE; se cierra al cambiar de archivo, de pantalla o de pestaña. */
function vistaWatchStart(f) {
  const url = V.watchUrl(f.url);
  if (!url || typeof EventSource === "undefined") return;
  const es = new EventSource(url);
  S.vista.es = es;
  es.onmessage = (m) => {
    let ev; try { ev = JSON.parse(m.data); } catch { return; }
    if (ev.type !== "change") return;
    const stage = $("#vista-stage");
    if (!stage || $("#vista-viewer").dataset.path !== f.path) { vistaWatchStop(); return; }
    if (S.vista.code) { vistaLoadCode(f); return; }
    const el = $("iframe, img, video", stage);
    if (el) el.src = `${f.url}?v=${Date.now()}`;
  };
}
function vistaWatchStop() {
  if (S.vista.es) { S.vista.es.close(); S.vista.es = null; }
}
async function vistaAsk() {
  const f = vistaCurrent(), inp = $("#vista-ask");
  if (!f || !inp || S.vista.asking) return;
  const text = inp.value.trim();
  if (!text) { inp.focus(); return; }
  S.vista.asking = true; S.vista.draft = "";
  paintVistaViewer();
  let failed = null;
  try {
    const res = await fetch("/api/vista/ask", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ session: f.session, path: f.path, text }) });
    await drainChatStream(res, () => toast(V.sentToast(f.session), "success"));
  } catch (err) { failed = err; }
  S.vista.asking = false;
  if (failed) { S.vista.draft = text; toast(failed.message, "danger"); } // no salió: vuelve al campo
  if ($("#vista-viewer")) { paintVistaViewer(); const n = $("#vista-ask"); if (n) n.focus(); }
  await afterChatAsk();
}
function vistaClick(e) {
  const sel = e.target.closest("[data-v-sel]");
  if (sel) {
    if (S.vista.sel !== sel.dataset.vSel) { S.vista.sel = sel.dataset.vSel; S.vista.code = false; }
    $$("[data-v-sel]").forEach((b) => b.setAttribute("aria-current", String(b === sel)));
    paintVistaViewer();
    return;
  }
  if (e.target.closest("[data-v-seen]")) { store.set(VISTA_SEEN_KEY, String(Date.now())); paintVistaList(); return; }
  if (e.target.closest("[data-v-code]")) { S.vista.code = !S.vista.code; paintVistaViewer(); return; }
  if (e.target.closest("[data-v-open]")) { const f = vistaCurrent(); if (f) window.open(f.url, "_blank", "noopener"); return; }
  if (e.target.closest("[data-v-ask]")) { vistaAsk(); return; }
  const vloc = e.target.closest("[data-v-local]");
  if (vloc) {
    S.vista.local.sel = vloc.dataset.vLocal;
    $$("[data-v-local]").forEach((b) => b.setAttribute("aria-current", String(b === vloc)));
    paintVistaLocalViewer();
    return;
  }
  if (e.target.closest("[data-v-local-code]")) { S.vista.code = !S.vista.code; paintVistaLocalViewer(); return; }
  if (e.target.closest("[data-v-local-window]")) { const it = vistaLocalCurrent(); if (it && it.view) window.open(it.view, "_blank", "noopener"); return; }
  if (e.target.closest("[data-v-local-delete]")) { const it = vistaLocalCurrent(); if (it) confirmDeleteLocalCopy(it); return; }
  const f = vistaCurrent();
  if (f && e.target.closest("[data-v-publish]")) { vistaArtifact("/api/vista/artifact", { path: f.path, session: f.session }, `Le pedí a ${f.session} que lo publique como artifact`); return; }
  if (f && e.target.closest("[data-v-sync]")) vistaArtifact("/api/vista/artifact/sync", { path: f.path }, `Le pedí a ${f.session} que sincronice el artifact`);
}

// ---------- vista: Ajustes ----------
// Una sección a la vez: la nav lateral elige cuál. Los cambios se guardan solos (PUT /api/settings).
const WD = [["L", 1, "lunes"], ["M", 2, "martes"], ["X", 3, "miércoles"], ["J", 4, "jueves"], ["V", 5, "viernes"], ["S", 6, "sábado"], ["D", 0, "domingo"]];
const AJ_SECS = [
  { id: "asistente", label: "Asistente", icon: "power" },
  { id: "chat", label: "Chat", icon: "chat" },
  { id: "proveedores", label: "Proveedores de IA", icon: "sparkle" },
  { id: "uso", label: "Uso y costo", icon: "clock" },
  { id: "avisos", label: "Avisos", icon: "alert" },
  { id: "github", label: "GitHub", icon: "agents" },
  { id: "atajos", label: "Atajos", icon: "sliders" },
  { id: "sync", label: "Sincronización", icon: "refresh" },
  { id: "apariencia", label: "Apariencia", icon: "moon" },
  { id: "acerca", label: "Acerca de", icon: "info" },
];
let ajSec = "asistente";
// Campos numéricos: rango que valida el server (lib/store.mjs) y la clave que guardan.
const AJ_NUM = {
  prep: { key: "prepLeadMinutes", min: 0, max: 1440 },
  briefMax: { key: "briefDailyMax", min: 0, max: 50 },
  wakeMax: { key: "autoWakeDailyMax", min: 0, max: 200 },
  fullMax: { key: "fullReadDailyMax", min: 0, max: 200 },
  alertPct: { key: "usageAlertPct", min: 50, max: 100 },
  dailyPct: { key: "dailyUsagePct", min: 1, max: 100, empty: true },
};

/** Etiquetas en criollo para cada trabajo de lib/models.mjs MODEL_JOBS, en el orden de la tabla de Ajustes. */
const MODEL_LABEL = { chat: "Chat", wake: "Despertar sesión", sync: "Lectura de Teams/Outlook", brief: "Brief de reunión", debrief: "¿Cómo salió?", weekly: "Repaso del viernes" };
const MODEL_OPTIONS = ["opus", "sonnet", "haiku"];

const ajSwitch = (key, on, label, help) => `<div class="setting"><div><span class="strong" id="l-${key}">${label}</span><p>${help}</p></div><button type="button" class="switch" role="switch" aria-checked="${Boolean(on)}" aria-labelledby="l-${key}" data-switch="${key}"></button></div>`;
const ajInput = (id, value, { type = "text", mono = false, num = false, placeholder = "", attrs = "" } = {}) => `<input id="${id}" class="aj-in${mono ? " mono" : ""}${num ? " num" : ""}" type="${type}" value="${esc(value ?? "")}" placeholder="${esc(placeholder)}" aria-describedby="${id}-h ${id}-e" ${attrs}>`;
const ajSelect = (id, value, options) => `<select id="${id}" class="aj-in mono">${options.map((o) => `<option value="${esc(o)}"${o === value ? " selected" : ""}>${esc(o)}</option>`).join("")}</select>`;
const ajField = (id, label, control, help = "", cls = "") => `<div class="field${cls ? " " + cls : ""}"><label for="${id}">${label}</label>${control}${help ? `<p class="help" id="${id}-h">${help}</p>` : ""}<p class="field-err" id="${id}-e" role="alert" hidden></p></div>`;
const ajNumber = (id, value, suffix, attrs = "", placeholder = "") => `<div class="row">${ajInput(id, value, { type: "number", mono: true, num: true, placeholder, attrs: `inputmode="numeric" ${attrs}` })}${suffix ? `<span class="sm muted">${suffix}</span>` : ""}</div>`;
const ajHead = (title, help = "") => `<div><h1 class="sec-h" id="sec-h" tabindex="-1">${title}</h1>${help ? `<p class="help">${help}</p>` : ""}</div>`;
const segField = (label, seg, help = "") => `<div class="field"><span class="lbl-t">${label}</span><div>${seg}</div>${help ? `<p class="help">${help}</p>` : ""}</div>`;

// Proveedores de IA (Ajustes > Proveedores de IA): toda la sección vive en /providers-ui.js. Acá solo el montaje y 3 llamadas:
// PV.html() en AJ_BODY.proveedores, PV.load() en paintAj y PV.click(e) en ajClick.
const PV = mountProviders({ api, toast, btn, chip, esc, $, $$, openDialog, skeleton, ajField, ajInput, localTime: (d) => T.localTime(d), setSettings: (s) => { S.settings = s; }, settings: () => S.settings, claudeState: () => ({ on: S.settings.provider !== "openai", until: claudeLimitUntil(S.usage, new Date()) }), setClaude: async (on) => { S.settings = await api("PUT", "/api/settings", { provider: on ? "claude" : "openai" }); } });

// Ajustes > GitHub (solo lectura): GET /api/github/status trae los repos que se vigilan, cada cuánto y el estado de gh.
// El server nunca manda la salida de gh, solo { state, user }.
let ajGh = { st: "load", data: null, error: "" };
/** Estado de gh en palabras simples y su tono. */
function ghStateText(gh) {
  if (gh && gh.state === "ok") return { tone: "success", text: gh.user ? `Conectado como ${gh.user}` : "Conectado" };
  if (gh && gh.state === "no-auth") return { tone: "warning", text: "No conectado: corré gh auth login" };
  if (gh && gh.state === "missing") return { tone: "warning", text: "gh no está instalado" };
  return { tone: "danger", text: "No pude mirar gh" };
}
async function loadGithub() {
  try { ajGh = { st: "ok", data: await api("GET", "/api/github/status"), error: "" }; } catch (e) { ajGh = { st: "error", data: null, error: e.message }; }
  const form = $("#aj-scroll .aj-form");
  if (form && ajSec === "github") form.innerHTML = AJ_BODY.github();
}

const AJ_BODY = {
  asistente(s) {
    return `${ajHead("Asistente", "Cuándo trabaja solo y cuándo se queda quieto.")}
      ${ajSwitch("active", s.active, "Asistente activo", "Apagado, la app sale del flujo de trabajo: no mira Outlook, Teams ni Planner, no hay arranque del día, cierre ni repaso, y pausa los vigías de commits, PRs y artifacts. El chat y lo personal siguen andando.")}
      <hr class="divider">
      <div class="field"><span class="lbl-t" id="l-days">Días hábiles</span><div class="days" role="group" aria-labelledby="l-days">${WD.map(([l, n, name]) => `<button type="button" class="chip-btn" data-wd="${n}" aria-pressed="${s.workdays.includes(n)}" aria-label="${name}">${l}</button>`).join("")}</div></div>
      <div class="aj-row">
        ${ajField("vac", "De vacaciones hasta", ajInput("vac", s.vacationUntil || "", { type: "date" }) + (s.vacationUntil ? btn("Quitar fecha", { variant: "ghost", size: "sm", icon: "x", attrs: "data-clear-vac" }) : ""), "Inclusive. Hasta esa fecha la app queda fuera del flujo de trabajo.")}
        ${ajField("close", "Hora de cierre", ajInput("close", s.closeTime, { type: "time", mono: true }), "Te pregunto si cerramos todo.", "fixed")}
      </div>
      ${ajField("prep", "Anticipación de la preparación", ajNumber("prep", s.prepLeadMinutes, "minutos", 'min="0" max="1440" step="5"'), "Los items del plan ligados a una reunión te avisan esto antes. Cada uno puede tener la suya.")}
      <div class="aj-card"><div class="row between"><span class="strong">Probar el aviso de cierre</span>${btn("Probar", { variant: "glass", size: "sm", attrs: "data-test-closing" })}</div><p class="help">Te muestra la pregunta de las ${esc(s.closeTime)} sin cerrar nada.</p></div>
      <hr class="divider">
      ${(() => {
        const on = Boolean(S.status && S.status.personalToday);
        return `<div class="setting"><div><span class="strong" id="l-personal">Sin trabajo hoy (hasta las 00:00)</span><p>No miro Outlook, Teams ni Planner, no hay arranque del día, cierre ni repaso, y los vigías de commits, PRs y artifacts están en pausa. El chat, tu plan, el calendario, las notas, las sesiones y el widget siguen andando.</p></div><button type="button" class="switch" role="switch" aria-checked="${on}" aria-labelledby="l-personal" data-personal-mode="${on ? "off" : "on"}"></button></div>`;
      })()}`;
  },
  chat(s) {
    return `${ajHead("Chat", "Con qué IA hablás y qué pasa si se queda sin uso.")}
      <div class="aj-card"><div class="row between"><div><span class="strong">Proveedores de IA</span><p class="help">Claude, Gemini, Groq y las demás: el orden, las claves y qué pasa cuando una se queda sin uso.</p></div>${btn("Proveedores de IA", { variant: "glass", size: "sm", attrs: 'data-aj-sec="proveedores"' })}</div></div>`;
  },
  proveedores() {
    return `${ajHead("Proveedores de IA", "Lunatic le pregunta a la primera de la lista que esté prendida y lista. Si se queda sin uso o sin saldo, pasa sola a la siguiente y te avisa en el chat.")}
      ${PV.html()}`;
  },
  uso(s) {
    const st = S.status || {};
    const wakes = (st.wakes && st.wakes.today) || 0;
    const reads = S.novedades && S.novedades.fullReads && S.novedades.fullReads.date === T.localDateKey() ? S.novedades.fullReads.count : 0;
    const dv = H.dailyPctView(s);
    const used = st.usage && typeof st.usage.usedTodayPct === "number" ? st.usage.usedTodayPct : null;
    const alertPct = s.usageAlertPct ?? 80;
    const nDays = (s.workdays || []).length;
    const dailyHelp = dv.auto
      ? `Automático: ${dv.autoValue} % por día (100 dividido ${nDays === 1 ? "tu día hábil" : `tus ${nDays} días hábiles`}). Escribí un valor para fijarlo.`
      : `Fijado a mano. En automático sería ${dv.autoValue} %.`;
    return `${ajHead("Uso y costo", "Lo que gasta Claude el asistente y cómo cuidarlo.")}
      <div class="aj-card"><div data-usage-slot="full">${usageMeter()}</div><p class="help">Del último aviso de uso que mandó Claude Code. Te aviso desde el ${esc(alertPct)} %.</p></div>
      <div class="aj-row">
        ${ajField("alertPct", "Avisarme desde", ajNumber("alertPct", alertPct, "% de la semanal", 'min="50" max="100" step="1"'), "De 50 a 100. Llega una novedad y la burbuja del widget.")}
        ${ajField("dailyPct", "Presupuesto por día", ajNumber("dailyPct", dv.auto ? "" : dv.value, used === null ? "% de la semanal" : `% de la semanal · hoy van ${used} %`, 'min="1" max="100" step="1"', String(dv.autoValue)) + (dv.auto ? "" : btn("Volver a automático", { variant: "ghost", size: "sm", attrs: "data-daily-auto" })), dailyHelp)}
      </div>
      ${ajSwitch("liveChat", s.liveChat !== false, "Proceso vivo del chat", "La conversación activa queda abierta en Claude: las sesiones le contestan por SendMessage y el asistente las procesa solo, aunque no le escribas.")}
      ${ajField("wakeMax", "Tope de despertares automáticos por día", ajNumber("wakeMax", s.autoWakeDailyMax ?? 15, `hoy van ${wakes}`, 'min="0" max="200" step="1"'), "Pasado el tope, lo que contestan las sesiones espera tu próximo mensaje, sin gastar. 0 lo apaga.")}
      <div class="aj-card"><span class="strong">Modo ahorro</span>
        <p class="help">Automático: se prende si vas más de 15 puntos adelantado en la semanal o la ventana de 5 h pasa el 80 %, y se apaga solo cuando volvés al ritmo. Prendido, lo de fondo (syncs, lecturas, turnos de sesión) usa Haiku y corre la mitad de veces; tu chat sigue con tu modelo. Con la semanal en 95 % no corro nada de fondo, lo manual sigue andando. Nunca: también saca ese corte.</p>
        <div>${segmented("savingMode", [{ value: "auto", label: "Automático" }, { value: "always", label: "Siempre" }, { value: "never", label: "Nunca" }], s.savingMode || "auto", "Modo ahorro")}</div>
      </div>
      <div class="aj-card" data-tone="warning"><span class="strong">Conversación fría: qué hago con las respuestas</span>
        <p class="help">Después de 30 min sin hablar, la retomo en una sesión nueva con un resumen y los últimos mensajes, en vez de recargar todo el contexto. Preguntarme: te dejo en Te necesitan el costo estimado y vos decidís. Esperar siempre: la respuesta espera tu próximo mensaje, sin gastar.</p>
        <div>${segmented("coldPolicy", [{ value: "preguntar", label: "Preguntarme" }, { value: "esperar", label: "Esperar siempre" }], s.coldPolicy || "esperar", "Respuestas con la conversación fría")}</div>
      </div>
      ${ajField("fullMax", "Tope diario de lecturas completas", ajNumber("fullMax", s.fullReadDailyMax, `hoy van ${reads}`, 'min="0" max="200" step="1"'), "Cuando un aviso importante viene recortado, hago una lectura en Teams. 0 las apaga.")}
      <div class="aj-card"><div class="row between"><span class="strong">Modelo por tipo de trabajo</span>${btn("Volver a lo recomendado", { variant: "ghost", size: "sm", attrs: "data-models-reset" })}</div>
        <p class="help">Qué modelo de Claude usa cada cosa. En modo ahorro, Lectura de Teams/Outlook, Despertar sesión y Brief de reunión bajan a Haiku; Chat, ¿Cómo salió? y Repaso del viernes no cambian.</p>
        ${MODEL_JOBS.map((job) => `<div class="row between" data-model-row="${job}"><label class="sm" for="model-${job}">${esc(MODEL_LABEL[job])}</label>${ajSelect(`model-${job}`, modelFor(s, job), MODEL_OPTIONS)}</div>`).join("")}
      </div>`;
  },
  avisos(s) {
    const people = s.importantPeople || [], groups = s.importantGroups || [];
    return `${ajHead("Avisos", "Directos, menciones y cambios de reuniones avisan siempre. Además, estas personas y estos grupos.")}
      <div class="field"><span class="lbl-t" id="l-people">Personas importantes</span><p class="help">Un mensaje suyo avisa en cualquier grupo. Coincide por nombre, sin mayúsculas ni tildes.</p>
        <div class="tags" role="list" aria-labelledby="l-people">${people.map((p) => `<span class="tag" role="listitem">${esc(p)}<button type="button" data-person-del="${esc(p)}" aria-label="Quitar ${esc(p)}">${icon("x", 14)}</button></span>`).join("") || '<span class="help">Sin personas.</span>'}</div>
        <form class="tag-add" id="person-form"><label for="person-new" class="sr-only">Agregar persona</label><input id="person-new" class="aj-in" type="text" maxlength="120" placeholder="Nombre como aparece en Teams">${btn("Agregar", { variant: "glass", attrs: "data-person-add" })}</form>
      </div>
      <hr class="divider">
      <div class="field"><span class="lbl-t" id="l-groups">Grupos importantes</span><p class="help">Avisan aunque no te mencionen. Tocá "exacta" o "contiene" para cambiar cómo coincide el nombre.</p>
        <div class="tags" role="list" aria-labelledby="l-groups">${groups.map((g) => `<span class="tag" role="listitem">${esc(g.name)}<button type="button" class="mode" data-group-mode="${esc(g.name)}" title="Cambiar a ${g.match === "contiene" ? "exacta" : "contiene"}">${g.match === "contiene" ? "contiene" : "exacta"}</button><button type="button" data-group-del="${esc(g.name)}" aria-label="Quitar ${esc(g.name)}">${icon("x", 14)}</button></span>`).join("") || '<span class="help">Sin grupos.</span>'}</div>
        <form class="tag-add" id="grp-form"><label for="grp-new" class="sr-only">Agregar grupo</label><input id="grp-new" class="aj-in" type="text" maxlength="120" placeholder="Nombre del chat">${btn("Agregar", { variant: "glass", attrs: "data-group-add" })}</form>
      </div>
      <hr class="divider">
      ${ajSwitch("widget", s.widget, "Widget de escritorio", "Ícono siempre al frente que te avisa y te deja responderle al asistente sin abrir la app.")}
      ${ajSwitch("widgetSound", s.widgetSound !== false, "Sonido del widget", "Fuerte para el agente, Teams importante y el cierre; suave para reuniones. Si no lo abrís, se repite a los 5 min (máximo 2 veces). Clic derecho en el ícono: \"Silenciar 1 h\".")}
      ${ajSwitch("focusMode", s.focusMode !== false, "Modo foco", "Durante una reunión del calendario te junto los avisos que no son urgentes y te los muestro todos al terminar. Pasan igual un directo de una persona importante, la preparación de la próxima reunión y el cierre del día.")}
      ${ajSwitch("debriefPrompt", s.debriefPrompt !== false, "¿Cómo salió?", "Al terminar una reunión de Outlook te pregunto cómo salió y reparto lo que me cuentes en el plan, seguimientos, notas y borradores para Teams. Deshacer todo lo revierte de un clic.")}
      ${ajField("briefMax", "Tope diario de briefs con Teams", ajNumber("briefMax", s.briefDailyMax ?? 6, "por día", 'min="0" max="50" step="1"'), "Con la preparación de cada reunión te armo un brief: quiénes van, lo último que hablaron en Teams, cómo vienen las sesiones y el plan. Leer Teams es una llamada corta por reunión; pasado el tope (o en el corte del 95 %) el brief sale solo con lo local. 0 nunca lee Teams.")}
      ${segField("Burbuja para avisos de Teams", segmented("teamsBubble", [{ value: "importantes", label: "Solo importantes" }, { value: "ninguno", label: "Ninguno" }], s.teamsBubble || "importantes", "Burbuja para avisos de Teams"), "Lo que no es importante queda plegado en Novedades: sin burbuja, sin punto en el ícono y sin gastar Claude.")}`;
  },
  sync(s) {
    const st = S.status || {};
    const jobRow = (k, label, when) => {
      const j = (st.jobs && st.jobs[k]) || {}, r = j.lastResult;
      const last = j.running ? "Sincronizando ahora" : r ? (r.ok ? `Bien ${relTime(r.at)}${r.count != null ? `, ${r.count} ${({ calendar: ["evento", "eventos"], mail: ["mail", "mails"] }[k] || ["mención", "menciones"])[r.count === 1 ? 0 : 1]}` : ""}` : `Falló ${relTime(r.at)}: ${esc(r.error)}`) : "Nunca";
      return `<div class="sync"><div><p class="strong">${label}</p><p class="help">${last}. ${when}</p></div>${btn(j.running ? "Sincronizando" : "Sincronizar", { variant: "glass", size: "sm", icon: "refresh", busy: j.running, attrs: `data-sync="${k}"` })}</div>`;
    };
    const w = (S.novedades && S.novedades.watcher) || {};
    const watch = w.available ? `Vigilando desde ${esc(relTime(w.startedAt))}: ${w.checks} chequeos locales, ${w.found} avisos nuevos. Cero tokens mientras no llega nada.` : `No disponible${w.error ? ": " + esc(w.error) : ""}.`;
    return `${ajHead("Sincronización", "Outlook y Teams, leídos por Claude Code con los MCP de Microsoft 365. Si algo no valida, se queda el archivo anterior.")}
      <div class="col">
        ${jobRow("calendar", "Calendario", "Una vez por día y cuando llega un aviso de una reunión.")}
        ${jobRow("inbox", "Menciones en Teams", "Una vez por día, desde las 08:00.")}
        ${jobRow("mail", "Mails de Outlook", "A la mañana y cada 2 horas hasta el cierre (cada 4 en modo ahorro).")}
        <div class="sync"><div><p class="strong">Vigía de notificaciones</p><p class="help">${watch}</p></div>${w.available ? chip("success", "Activo", { live: true }) : chip("neutral", "Apagado")}</div>
      </div>
      <hr class="divider">
      ${ajSwitch("plannerTasks", s.plannerTasks !== false, "Tareas de Planner", "Los mails que manda Planner cuando te asignan una tarea o cambia una tuya se vuelven tarjetas en Te necesitan, con fecha y link. Viajan en el sync de mail: no gastan más. Apagado no armo tarjetas; las tareas quedan guardadas y aparecen si lo prendés de nuevo. Necesita las notificaciones por mail de Planner prendidas.")}`;
  },
  github() {
    const g = ajGh;
    const head = ajHead("GitHub", "Lo que miro con gh y git en tu PC. No gasta Claude y no se puede cambiar desde acá.");
    if (g.st === "load") return `${head}<div aria-busy="true">${skeleton(3)}</div>`;
    if (g.st === "error") return `${head}<p class="help" role="alert">No pude traer el estado de GitHub: ${esc(g.error)}</p>`;
    const d = g.data || {}, gh = ghStateText(d.gh), repos = d.repos || [];
    return `${head}
      <div class="aj-card"><div class="row between"><span class="row strong"><span class="dot" data-tone="${gh.tone}"></span>${esc(gh.text)}</span></div>
        <p class="help">Cada ${esc(d.everyMin)} minutos mientras haya sesiones activas.</p></div>
      <div class="field"><span class="lbl-t">Repos que se vigilan</span>
        ${repos.length ? repos.map((r) => `<div class="sync"><div><p class="strong">${esc(r.project)}</p><p class="help mono">${esc(r.slug)}${r.branches && r.branches.length ? " · " + esc(r.branches.join(", ")) : ""}</p></div></div>`).join("") : '<p class="help">Ninguna sesión activa tiene repo de GitHub.</p>'}
      </div>`;
  },
  atajos() {
    const row = (title, help, keys) => `<div class="sync"><div><p class="strong">${title}</p><p class="help">${help}</p></div><span class="col xs mono" style="gap:var(--space-1);text-align:right">${keys}</span></div>`;
    return `${ajHead("Atajos", "Para manejar Lunatic sin mouse y sin abrir la ventana. Por ahora no se pueden cambiar.")}
      ${row("Paleta y búsqueda", "Ir a una pantalla, usar una receta, buscar o pedir algo.", '<span class="kbd">Ctrl + K</span>')}
      ${row("Abrir la burbuja del widget", "Desde cualquier app, con el campo listo para escribirle al asistente. Anda con el widget prendido.", '<span class="kbd">Ctrl + Alt + L</span>')}
      ${row("Captura rápida", "En el chat y en la paleta, sin pasar por Claude.", "<span>nota: texto → nota de mejora</span><span>plan: texto → plan de hoy</span>")}`;
  },
  apariencia(s) {
    return `${ajHead("Apariencia")}${segField("Tema", segmented("theme", [{ value: "dark", label: "Noche" }, { value: "light", label: "Niebla" }], s.theme, "Tema"), "Noche es el principal. Niebla, para trabajar de día.")}`;
  },
  acerca() {
    const st = S.status || {};
    return `${ajHead("Acerca de")}<dl class="dl aj-dl">
      <dt>Versión</dt><dd class="mono">${esc(st.version || "")}</dd>
      <dt>Server</dt><dd class="mono">${esc(location.host)}</dd>
      <dt>Encendido</dt><dd>${esc(relTime(st.startedAt))}</dd>
      <dt>Claude Code</dt><dd>${st.claudeBin ? "encontrado" : "<strong>no encontrado</strong>"}</dd>
      <dt>Datos</dt><dd class="mono">${esc(st.dataDir || "asistente/data")}</dd>
    </dl>`;
  },
};

function renderAjustes(main) {
  document.body.dataset.fit = "1";
  const prev = $("#aj-scroll"), top = prev ? prev.scrollTop : 0;
  const f = main.contains(document.activeElement) ? document.activeElement : null;
  const fk = f && (f.id ? { name: "id", value: f.id } : [...f.attributes].find((a) => a.name.startsWith("data-") && !["data-size", "data-icon-only", "data-variant"].includes(a.name)));
  main.innerHTML = `<div class="aj-body">
    <nav class="lg-glass set-nav" data-level="1" aria-label="Secciones de ajustes"><p class="eyebrow">Ajustes</p>
      ${AJ_SECS.map((x) => `<button type="button" class="set-link" data-aj-sec="${x.id}" aria-current="${x.id === ajSec ? "page" : "false"}">${icon(x.icon, 18)}<span>${x.label}</span></button>`).join("")}
      <span class="grow"></span><p class="xs muted set-foot">Los cambios se guardan solos.</p></nav>
    <section class="lg-glass aj-panel" data-level="1" aria-labelledby="sec-h"><div class="aj-scroll" id="aj-scroll"></div></section></div>`;
  main.onclick = ajClick;
  paintAj();
  $("#aj-scroll").scrollTop = top;
  if (fk) { const el = fk.name === "id" ? document.getElementById(fk.value) : $(`[${fk.name}="${CSS.escape(fk.value)}"]`, main); if (el) el.focus(); }
}
function paintAj() {
  const sc = $("#aj-scroll");
  if (!sc) return;
  sc.innerHTML = `<div class="aj-form">${AJ_BODY[ajSec](S.settings)}</div>`;
  requestAnimationFrame(() => placeThumbs(sc));
  bindSegmented(sc, "prov", (v) => save({ provider: v }));
  bindSegmented(sc, "teamsBubble", (v) => save({ teamsBubble: v }));
  bindSegmented(sc, "coldPolicy", (v) => save({ coldPolicy: v }));
  bindSegmented(sc, "savingMode", (v) => save({ savingMode: v }, true));
  bindSegmented(sc, "theme", (v) => { applyTheme(v); renderSidebar(); save({ theme: v }); });
  const on = (id, fn) => { const el = $("#" + id, sc); if (el) el.addEventListener("change", () => fn(el.value, el)); };
  on("vac", (v) => save({ vacationUntil: v || null }, true));
  on("close", (v) => v && save({ closeTime: v }));
  if (ajSec === "proveedores") PV.load();
  if (ajSec === "github") loadGithub();
  for (const job of MODEL_JOBS) on(`model-${job}`, (v) => save({ models: { [job]: v } }));
  for (const [id, r] of Object.entries(AJ_NUM)) on(id, (v, el) => {
    const p = H.parseIntIn(v, r.min, r.max, { empty: r.empty });
    const err = $(`#${id}-e`, sc);
    el.setAttribute("aria-invalid", String(!p.ok));
    if (err) { err.hidden = p.ok; err.textContent = p.ok ? "" : p.error; }
    if (p.ok) save({ [r.key]: p.value }, r.key === "dailyUsagePct" || r.key === "usageAlertPct");
  });
  const gf = $("#grp-form", sc);
  if (gf) gf.addEventListener("submit", (e) => { e.preventDefault(); const v = $("#grp-new", sc).value.trim(); if (v) save({ importantGroups: [...(S.settings.importantGroups || []), { name: v, match: "exacta" }] }, true); });
  const pf = $("#person-form", sc);
  if (pf) pf.addEventListener("submit", (e) => { e.preventDefault(); const v = $("#person-new", sc).value.trim(); if (v) save({ importantPeople: [...(S.settings.importantPeople || []), v] }, true); });
}
async function save(patch, rerender = false) {
  try {
    S.settings = await api("PUT", "/api/settings", patch);
    S.status = await api("GET", "/api/status");
    toast("Ajustes guardados");
    renderSidebar();
    if (rerender) render();
  } catch (e) { toast(e.message, "danger"); render(); }
}
async function ajClick(e) {
  const sec = e.target.closest("[data-aj-sec]");
  if (sec) {
    ajSec = sec.dataset.ajSec;
    for (const l of $$("[data-aj-sec]")) l.setAttribute("aria-current", l === sec ? "page" : "false");
    paintAj();
    $("#aj-scroll").scrollTop = 0;
    return;
  }
  if (PV.click(e)) return;
  const sw = e.target.closest("[data-switch]");
  if (sw) { const on = sw.getAttribute("aria-checked") !== "true"; sw.setAttribute("aria-checked", String(on)); return save({ [sw.dataset.switch]: on }); }
  const pm = e.target.closest("[data-personal-mode]");
  if (pm) { pm.disabled = true; return setPersonalMode(pm.dataset.personalMode === "on"); }
  const wd = e.target.closest("[data-wd]");
  if (wd) {
    const n = +wd.dataset.wd, set = new Set(S.settings.workdays);
    if (set.has(n)) set.delete(n); else set.add(n);
    wd.setAttribute("aria-pressed", String(set.has(n)));
    return save({ workdays: [...set] });
  }
  if (e.target.closest("[data-clear-vac]")) return save({ vacationUntil: null }, true);
  if (e.target.closest("[data-daily-auto]")) return save({ dailyUsagePct: null }, true);
  if (e.target.closest("[data-models-reset]")) return save({ models: { ...RECOMMENDED_MODELS } }, true);
  const gd = e.target.closest("[data-group-del]");
  if (gd) return save({ importantGroups: (S.settings.importantGroups || []).filter((g) => g.name !== gd.dataset.groupDel) }, true);
  const gm = e.target.closest("[data-group-mode]");
  if (gm) return save({ importantGroups: (S.settings.importantGroups || []).map((g) => (g.name === gm.dataset.groupMode ? { ...g, match: g.match === "contiene" ? "exacta" : "contiene" } : g)) }, true);
  const pd = e.target.closest("[data-person-del]");
  if (pd) return save({ importantPeople: (S.settings.importantPeople || []).filter((p) => p !== pd.dataset.personDel) }, true);
  if (e.target.closest("[data-person-add]")) { e.preventDefault(); const pf = $("#person-form"); if (pf) pf.requestSubmit(); return; }
  if (e.target.closest("[data-group-add]")) { e.preventDefault(); const gf = $("#grp-form"); if (gf) gf.requestSubmit(); return; }
  const sy = e.target.closest("[data-sync]");
  if (sy) return startSync(sy.dataset.sync);
  if (e.target.closest("[data-test-closing]")) { try { await api("POST", "/api/closing/test"); } catch (err) { toast(err.message, "danger"); } }
}

// ---------- cierre del día ----------
// Diálogo en tres estados: review (resumen, pendientes con su decisión, costo, mejoras), back (después
// de Hoy trabajo tarde o Seguir 30 min) y load/error mientras trae GET /api/closing/summary.
// Cerrar todo manda una decisión por pendiente (move o discard) y el server se apaga. No hay Reabrir.
function closingDlgHtml(st) {
  if (st.mode === "back") {
    return `<div class="col close-back" style="gap:var(--space-3)"><span class="lg-empty-orb">${icon("check")}</span><h2 id="dlg-t" class="lg-dialog-title" tabindex="-1">${esc(st.back.title)}</h2>
      <p class="lg-dialog-text">${esc(st.back.text)}${st.test ? " Era una prueba: no cambié nada." : ""}</p>
      <div class="lg-dialog-actions">${btn("Volver a Hoy", { variant: "glass", attrs: 'data-a="hoy"' })}${btn("Ver el cierre otra vez", { variant: "ghost", attrs: 'data-a="again"' })}</div></div>`;
  }
  const head = `<div class="close-head"><span class="lg-dialog-icon">${icon("clock")}</span><div class="grow"><h2 id="dlg-t" class="lg-dialog-title" tabindex="-1">Son las ${esc(T.localTime())}. ¿Cerramos todo?</h2>
    <p class="lg-dialog-text">Repasá el día, decidí qué pasa a mañana y cerrá. Cerrar apaga lo automático y el server hasta mañana; no cierra otras sesiones de Claude ni otras apps.</p>
    ${st.test ? `<p class="lg-dialog-text"><strong>Es una prueba.</strong> Hoy trabajo tarde y Seguir 30 min no cambian nada; el botón de cerrar cierra de verdad.</p>` : ""}</div></div>`;
  if (st.mode === "load") return `${head}<div aria-busy="true">${skeleton(4)}</div>`;
  if (st.mode === "error") return `${head}<p class="help" role="alert">No pude traer el resumen del día: ${esc(st.error)}</p><div class="lg-dialog-actions">${btn("Cancelar", { variant: "ghost", attrs: 'data-a="cancel"' })}${btn("Reintentar", { variant: "glass", icon: "refresh", attrs: 'data-a="retry"' })}</div>`;
  const sum = st.summary || {};
  const pending = H.closingPending(sum);
  const dec = H.closingDecisions(pending, st.choices);
  const ct = (S.status && S.status.costToday) || {};
  const cost = H.closingCost({ usd: sum.costToday, wakes: sum.wakes && sum.wakes.count, fivePct: usageView(S.usage, new Date()).five_hour.pct, ...(ct.inputTokens || ct.outputTokens ? { inputTokens: ct.inputTokens, outputTokens: ct.outputTokens } : {}) });
  const notes = H.notesLine(sum.notes);
  const sessions = sum.sessions || [];
  const done = sessions.length
    ? sessions.map((x) => `<div class="done-row">${icon("check")}<span><span class="handle">${esc(x.name)}</span> ${esc(x.summary || "")}</span></div>`).join("")
    : `<p class="sm muted">Hoy ninguna sesión le contó nada al asistente.</p>`;
  const pend = pending.length
    ? pending.map((p) => { const tg = H.pendingTag(dec[p.id]); return `<button type="button" class="tomorrow" aria-pressed="${tg.move}" data-cl-toggle="${esc(p.id)}"><span class="col"><span class="sm">${esc(p.text)}</span><span class="xs muted">${esc(p.from)}</span></span><span class="tg">${tg.label}</span></button>`; }).join("")
    : `<p class="sm muted">No quedó nada pendiente.</p>`;
  return `${head}
    <div class="step"><p class="eyebrow">Lo que hicieron las sesiones hoy</p>${done}
      <p class="xs muted">El asistente gastó hoy <span class="mono ink">${esc(cost.usd)}</span> ${esc(cost.wakes)}.${cost.usage ? ` ${esc(cost.usage)}` : ""}${cost.tokens ? ` Detalle: ${esc(cost.tokens)}.` : ""}</p></div>
    <div class="step"><div class="row between"><p class="eyebrow">Quedó pendiente</p>${pending.length ? '<span class="xs muted">Tocá para cambiar</span>' : ""}</div>${pend}</div>
    ${notes ? `<div class="step"><p class="eyebrow">Mejoras para proponer</p><p class="sm">${esc(notes.lead)} <span class="muted">${esc(notes.list)}</span></p></div>` : ""}
    <hr class="divider">
    <div class="lg-dialog-actions">${btn("Hoy trabajo tarde", { variant: "ghost", attrs: `data-a="late"${st.busy ? " disabled" : ""}` })}${btn("Seguir 30 min", { variant: "glass", attrs: `data-a="snooze"${st.busy ? " disabled" : ""}` })}${btn(H.closeLabel(dec), { variant: "primary", icon: "power", busy: st.busy, attrs: `data-a="close"${st.busy || !H.canClose(pending, dec) ? " disabled" : ""}` })}</div>`;
}
function openClosing(test = false) {
  if (S.closingOpen || S.off) return;
  S.closingOpen = true;
  const st = { test, mode: "load", summary: null, choices: {}, back: null, busy: false, error: null };
  const d = openDialog({ title: "Cierre del día", icon: "clock", onClose: () => { S.closingOpen = false; } });
  const box = $(".lg-dialog", d.el);
  box.dataset.close = "";
  const paint = (focus) => {
    const top = box.scrollTop;
    box.innerHTML = closingDlgHtml(st);
    box.scrollTop = top;
    const el = focus && $(focus, box);
    if (el) el.focus();
  };
  const load = async () => {
    st.mode = "load"; st.busy = false; paint();
    try {
      const [summary, status] = await Promise.all([api("GET", "/api/closing/summary"), api("GET", "/api/status").catch(() => null)]);
      if (status) S.status = status;
      st.summary = summary; st.mode = "review";
      paint("#dlg-t");
    } catch (err) { st.error = err.message; st.mode = "error"; paint('[data-a="retry"]'); }
  };
  load();
  box.addEventListener("click", async (e) => {
    const tg = e.target.closest("[data-cl-toggle]");
    if (tg) { st.choices = H.toggleDecision(st.choices, tg.dataset.clToggle); paint(`[data-cl-toggle="${CSS.escape(tg.dataset.clToggle)}"]`); return; }
    const b = e.target.closest("[data-a]");
    if (!b || b.disabled) return;
    const a = b.dataset.a;
    if (a === "cancel") { d.close(); return; }
    if (a === "retry" || a === "again") { load(); return; }
    if (a === "hoy") { d.close(); if (S.route !== "hoy") location.hash = "#/hoy"; return; }
    if (a === "late" || a === "snooze") {
      if (st.test) { st.back = H.closingBack(a, a === "snooze" ? T.localTime(new Date(Date.now() + 30 * 60000)) : null); st.mode = "back"; paint('[data-a="hoy"]'); return; }
      st.busy = true; paint();
      try {
        const r = await api("POST", "/api/closing", { answer: a });
        const until = r && r.closing && r.closing.snoozeUntil;
        st.back = H.closingBack(a, until ? T.localTime(new Date(until)) : null);
        st.mode = "back"; st.busy = false; paint('[data-a="hoy"]');
      } catch (err) { st.busy = false; paint(); toast(err.message, "danger"); }
      return;
    }
    if (a === "close") {
      const pending = H.closingPending(st.summary);
      const decisions = H.closingDecisions(pending, st.choices);
      if (!H.canClose(pending, decisions)) return;
      st.busy = true; paint();
      // El evento shutdown del server suele llegar antes que la respuesta: showOff lee la cuenta de acá.
      S.closeMoved = Object.values(decisions).filter((x) => x === "move").length;
      try {
        await api("POST", "/api/closing", { answer: "close", decisions });
        d.close();
        showOff();
      } catch (err) {
        S.closeMoved = 0;
        // Lo más probable: apareció un pendiente nuevo después del resumen. Se vuelve a traer.
        toast(err.message, "danger");
        load();
      }
    }
  });
}
// ---------- repaso del viernes ----------
function weeklyDlgHtml(st) {
  const w = st.rec, r = w.review;
  const day = (k) => `${T.dayShort(k)} ${T.shortDate(k)}`;
  const head = `<div class="close-head"><span class="lg-dialog-icon">${icon("calendar")}</span><div class="grow"><h2 id="dlg-t" class="lg-dialog-title" tabindex="-1">Repaso de la semana: ${esc(T.shortDate(r.start))} al ${esc(T.shortDate(r.end))}</h2>
    <p class="lg-dialog-text">Lo armé con lo local: sesiones, PRs, reuniones y plan. Queda guardado en data/weekly/${esc(w.date)}.md.</p></div></div>`;
  const resumen = `<div class="step"><p class="eyebrow">Resumen</p><ul class="weekly-lines sm">${H.weeklyLines(r).map((l) => `<li>${esc(l)}</li>`).join("")}</ul></div>`;
  const sessions = r.sessions.length ? `<div class="step"><p class="eyebrow">Lo que hicieron las sesiones</p>${r.sessions.map((s) => `<div class="done-row">${icon("check")}<span><span class="handle">${esc(s.name)}</span> <span class="xs muted">${s.count === 1 ? "1 mensaje" : `${s.count} mensajes`}</span>${s.last.length ? `<span class="col xs muted">${s.last.map((t) => `<span>${esc(t)}</span>`).join("")}</span>` : ""}</span></div>`).join("")}</div>` : "";
  const prs = r.prs.prs.length ? `<div class="step"><p class="eyebrow">PRs mergeados</p><ul class="weekly-lines sm">${r.prs.prs.map((p) => `<li><a href="${esc(p.url)}" target="_blank" rel="noopener">PR ${p.number}</a>: ${esc(p.title)}${p.repo ? ` <span class="muted">(${esc(p.repo)})</span>` : ""}</li>`).join("")}</ul></div>` : "";
  const pend = r.plan.pending.length ? `<div class="step"><p class="eyebrow">Plan pendiente</p><ul class="weekly-lines sm">${r.plan.pending.map((i) => `<li><span class="muted">${esc(day(i.date))}${i.time ? ` ${esc(i.time)}` : ""}:</span> ${esc(i.text)}</li>`).join("")}</ul></div>` : "";
  const dis = st.busy ? " disabled" : "";
  let monday;
  if (st.edits.length) {
    monday = `<p class="xs muted">Cambiá la hora o el texto, o quitá lo que no va. Aceptar lo suma al plan del lunes ${esc(T.shortDate(w.monday))}.</p>${st.edits.map((e, i) => `<div class="weekly-item"${e.removed ? " data-removed" : ""}>
      <input class="lg-input mono" type="text" inputmode="numeric" autocomplete="off" placeholder="HH:MM" aria-label="Hora del ítem ${i + 1}" data-w-time="${i}" value="${esc(e.time)}"${e.removed ? " disabled" : ""}>
      <input class="lg-input" type="text" autocomplete="off" aria-label="Texto del ítem ${i + 1}" data-w-text="${i}" value="${esc(e.text)}"${e.removed ? " disabled" : ""}>
      ${btn(e.removed ? "Volver a sumar" : "Quitar", { variant: "ghost", size: "sm", icon: e.removed ? "plus" : "trash", iconOnly: true, attrs: `data-w-remove="${i}" aria-pressed="${e.removed}"` })}</div>`).join("")}`;
  } else {
    const d = w.decision;
    const acts = d && d.status === "accepted" ? `<ul class="weekly-lines sm">${(d.actions || []).map((a) => `<li${a.undone ? ' class="muted"' : ""}>${a.time ? `<span class="mono">${esc(a.time)}</span> ` : ""}${esc(a.text)}${a.ok ? "" : ` <span class="muted">(no pude: ${esc(a.error || "error")})</span>`}</li>`).join("")}</ul>` : "";
    monday = `<p class="sm">${esc(H.weeklyStatus(w))}</p>${acts}`;
  }
  const summary = w.proposal && w.proposal.summary && st.edits.length ? `<p class="sm">${esc(w.proposal.summary)}</p>` : "";
  const n = H.weeklyAcceptItems(st.edits).length;
  const buttons = st.edits.length
    ? `${btn("Descartar", { variant: "ghost", attrs: `data-a="discard"${dis}` })}<span class="grow"></span>${btn(n ? `Sumar ${n} al lunes` : "Nada para sumar", { variant: "primary", icon: "check", busy: st.busy, attrs: `data-a="accept"${st.busy || !n ? " disabled" : ""}` })}`
    : `${H.weeklyCanUndo(w) ? btn("Deshacer", { variant: "ghost", icon: "refresh", attrs: `data-a="undo"${dis}` }) : ""}<span class="grow"></span>${btn("Cerrar", { variant: "glass", attrs: 'data-a="cancel"' })}`;
  return `${head}${resumen}${sessions}${prs}${pend}
    <div class="step"><p class="eyebrow">Plan del lunes ${esc(T.shortDate(w.monday))}</p>${summary}${monday}</div>
    <hr class="divider"><div class="lg-dialog-actions">${buttons}</div>`;
}
function openWeekly() {
  if (!S.weekly || S.weeklyOpen) return;
  S.weeklyOpen = true;
  const st = { rec: S.weekly, edits: H.weeklyEdits(S.weekly), busy: false };
  const d = openDialog({ title: "Repaso de la semana", icon: "calendar", onClose: () => { S.weeklyOpen = false; } });
  const box = $(".lg-dialog", d.el);
  box.dataset.close = "";
  const paint = (focus) => {
    const top = box.scrollTop;
    box.innerHTML = weeklyDlgHtml(st);
    box.scrollTop = top;
    const el = $(focus || "#dlg-t", box);
    if (el) el.focus();
  };
  paint();
  const done = (rec) => {
    S.weekly = rec; st.rec = rec; st.edits = H.weeklyEdits(rec); st.busy = false;
    paint('[data-a="undo"], [data-a="cancel"]');
    paintDay();
  };
  box.addEventListener("input", (e) => {
    const t = e.target.closest("[data-w-time], [data-w-text]");
    if (!t) return;
    const i = Number(t.dataset.wTime ?? t.dataset.wText);
    if (!st.edits[i]) return;
    st.edits[i][t.dataset.wTime !== undefined ? "time" : "text"] = t.value;
    const acc = $('[data-a="accept"]', box);
    if (acc) { const n = H.weeklyAcceptItems(st.edits).length; acc.disabled = !n; const l = $("span", acc) || acc; l.textContent = n ? `Sumar ${n} al lunes` : "Nada para sumar"; }
  });
  box.addEventListener("click", async (e) => {
    const rm = e.target.closest("[data-w-remove]");
    if (rm) { const i = Number(rm.dataset.wRemove); st.edits[i].removed = !st.edits[i].removed; paint(`[data-w-remove="${i}"]`); return; }
    const b = e.target.closest("[data-a]");
    if (!b || b.disabled) return;
    const a = b.dataset.a;
    if (a === "cancel") { d.close(); return; }
    const date = encodeURIComponent(st.rec.date);
    st.busy = true; paint(`[data-a="${a}"]`);
    try {
      if (a === "accept") {
        const r = await api("POST", `/api/weekly/${date}/accept`, { items: H.weeklyAcceptItems(st.edits) });
        done(r.weekly);
        toast(H.weeklyStatus(r.weekly), "success");
      } else if (a === "discard") {
        const r = await api("POST", `/api/weekly/${date}/discard`);
        done(r.weekly);
        toast("Descarté la propuesta del lunes.");
      } else if (a === "undo") {
        const r = await api("POST", `/api/weekly/${date}/undo`);
        done(r.weekly);
        toast(`${r.summary}.`, "success");
      }
    } catch (err) {
      st.busy = false; paint();
      toast(err.message, "danger");
      loadWeekly().then(() => { if (S.weekly && S.weekly.date === st.rec.date) { st.rec = S.weekly; st.edits = st.edits.length && !S.weekly.decision ? st.edits : H.weeklyEdits(S.weekly); paint(); } paintDay(); });
    }
  });
}
// Cerrar antes de la hora (por ejemplo, a mitad de un "Seguir 30 min"): misma respuesta que "Cerrar todo".
function confirmCloseToday() {
  const d = openDialog({
    title: "¿Cerrar el asistente por hoy?", icon: "power",
    description: "Corta los trabajos automáticos y apaga el server hasta mañana. <strong>No cierra</strong> otras sesiones de Claude ni otras apps.",
    actions: `${btn("Cancelar", { variant: "ghost", attrs: 'data-a="cancel"' })}${btn("Cerrar por hoy", { variant: "primary", icon: "power", attrs: 'data-a="close"' })}`,
  });
  d.el.addEventListener("click", async (e) => {
    const b = e.target.closest("[data-a]");
    if (!b) return;
    if (b.dataset.a === "cancel") { d.close(); return; }
    try { await api("POST", "/api/closing", { answer: "close" }); d.close(); showOff(); } catch (err) { toast(err.message, "danger"); }
  });
}
/** Pantalla de apagado. moved: cuántos pendientes pasaron a mañana (S.closeMoved si viene del Cierre). Sin Reabrir: el server ya no está. */
function showOff(moved = S.closeMoved || 0) {
  if (S.off) return;
  S.off = true;
  const app = esc(S.profile.appName);
  const lead = moved ? `${moved === 1 ? "1 pendiente pasó" : `${moved} pendientes pasaron`} a mañana. ` : "";
  const el = document.createElement("div");
  el.className = "off";
  el.innerHTML = panel({ level: 3, body: empty("moon", `${S.profile.appName} cerró por hoy`, `${lead}Apagué lo automático y el server; tus otras sesiones de Claude y tus apps siguen como estaban. Con la tarea de arranque, el próximo día hábil a las 08:00 arranca solo. Para abrirlo antes, usá el acceso directo ${app}.`) });
  document.body.appendChild(el);
}

// ---------- paleta (Ctrl+K, 5.2) ----------
// Qué sale para lo que escribís lo decide /palette.js (puro, con tests); acá la UI y lo que hace cada
// resultado, con las rutas de siempre. Nada llama a claude salvo "Mandar al chat" y la receta (que se
// confirma en su diálogo). Anotar mejora y marcar respondido van por POST /api/actions, con Deshacer.
const PAL_ICON = { plan: "list", screen: "sidebar", conv: "chat", recipe: "list", event: "calendar", note: "sparkle", answered: "check", sync: "refresh", close: "power", complete: "plus", chat: "send" };
const PAL_SCREEN_ICON = { hoy: "sun", sesiones: "agents", vista: "eye", calendario: "calendar", ajustes: "sliders" };
// Grupos de la paleta, en este orden; cada tipo de resultado cae en uno (lo desconocido, en Acciones).
const PAL_GROUPS = [{ key: "acciones", title: "Acciones", kinds: ["event", "note", "plan", "answered", "sync", "close", "complete"] }, { key: "recetas", title: "Recetas", kinds: ["recipe"] }, { key: "ira", title: "Ir a", kinds: ["screen", "conv"] }, { key: "asistente", title: "Asistente", kinds: ["chat"] }];
// Tipos que llaman a Claude: el chat, las recetas (corren un prompt), las sincronizaciones y el cierre (leen Teams y Outlook o arman el resumen).
const PAL_CLAUDE_KINDS = ["chat", "recipe", "sync", "close"];
/** true si el resultado gasta Claude. Ante la duda (tipo desconocido), sí. */
function paletteNeedsClaude(item) {
  const known = PAL_GROUPS.some((g) => g.kinds.includes(item.kind));
  return !known || PAL_CLAUDE_KINDS.includes(item.kind);
}
/** [{ key, title, items }] en el orden de PAL_GROUPS, sin los grupos vacíos; el orden dentro de cada uno se mantiene. */
function paletteGroups(items) {
  const groupOf = (it) => PAL_GROUPS.find((g) => g.kinds.includes(it.kind)) || PAL_GROUPS[0];
  return PAL_GROUPS.map((g) => ({ key: g.key, title: g.title, items: items.filter((it) => groupOf(it) === g) })).filter((g) => g.items.length);
}
/** "plan: texto" o "nota: texto": un solo ítem de captura (lo mismo que ya hacen el chat y la paleta); null si no es captura. */
function paletteCapture(text) {
  const m = /^\s*(plan|nota)\s*:\s*([\s\S]*\S)\s*$/i.exec(String(text ?? ""));
  if (!m) return null;
  const t = m[2].replace(/\s+/g, " ");
  const plan = m[1].toLowerCase() === "plan";
  return { id: plan ? "capture:plan" : "capture:note", kind: plan ? "plan" : "note", label: `${plan ? "Sumar al plan" : "Sumar a notas"}: ${t.length > 60 ? t.slice(0, 57).trimEnd() + "..." : t}`, hint: plan ? "Plan de hoy" : "Nota", run: { text: t } };
}
/** Pie de la paleta: la cantidad de resultados. */
function paletteFoot(n) {
  return `${n} ${n === 1 ? "resultado" : "resultados"}`;
}
// openDialog devuelve el foco al cerrar a los 170 ms: un diálogo que sigue a la paleta abre después.
const PAL_NEXT_DIALOG_MS = 200;
// Las recetas por sesión se piden al abrir la paleta, como mucho una vez por minuto.
const PAL_RECIPES_TTL = 60000;
let palRecipes = { at: 0, bySession: {} };
async function paletteRecipes() {
  if (Date.now() - palRecipes.at < PAL_RECIPES_TTL) return palRecipes.bySession;
  const active = (S.sessions || []).filter((s) => s.state !== "inactiva");
  // Una consulta por proyecto: las recetas dependen del proyecto, no de la sesión.
  const byProject = new Map();
  for (const s of active) if (!byProject.has(s.project || s.name)) byProject.set(s.project || s.name, s.name);
  const got = new Map(await Promise.all([...byProject].map(async ([key, name]) => {
    try { return [key, (await api("GET", `/api/recipes?session=${encodeURIComponent(name)}`)).recipes || []]; } catch { return [key, []]; }
  })));
  palRecipes = { at: Date.now(), bySession: Object.fromEntries(active.map((s) => [s.name, got.get(s.project || s.name) || []])) };
  return palRecipes.bySession;
}
const palDay = (key) => (key === T.localDateKey() ? "hoy" : key === T.addDays(T.localDateKey(), 1) ? "mañana" : `${T.dayShort(key)} ${T.shortDate(key)}`);
const palMin = (t) => { const [h, m] = String(t).split(":").map(Number); return h * 60 + m; };
/** Deshacer de una acción de la paleta (el server guarda la inversa por id). */
const palUndo = (undoId, after) => (undoId ? { label: "Deshacer", ms: 8000, onClick: async () => {
  try { const u = await api("POST", `/api/actions/${undoId}/undo`); toast(u.summary || "Deshecho"); await after(); } catch (err) { toast(err.message, "danger"); }
} } : null);
const palAfterNote = async () => { await loadNotes(); if (onHoy()) paintDay(); };
const palAfterInbox = async () => { try { S.inbox = await api("GET", "/api/inbox"); } catch { /* sin cambios */ } render(); };

function openPalette() {
  if ($("#modal-root .lg-scrim")) return;
  const body = `<div class="pal">
    <input id="pal-q" class="lg-input pal-input" type="text" role="combobox" aria-expanded="true" aria-controls="pal-list" aria-autocomplete="list" aria-label="Buscar o escribir un comando" autocomplete="off" spellcheck="false" placeholder="Ir a, receta, evento mañana 18 gimnasio, nota: ...">
    <ul id="pal-list" class="pal-list" role="listbox" aria-label="Resultados"></ul>
    <p class="pal-foot"><span>↑↓ elegir</span><span>Enter hacer</span><span>Esc cierra</span><span class="grow"></span><span id="pal-count"></span></p>
    <p class="sr-only" id="pal-live" aria-live="polite"></p></div>`;
  const d = openDialog({ title: "Paleta", body });
  const dlg = $(".lg-dialog", d.el);
  dlg.dataset.palette = "";
  const input = $("#pal-q", d.el), list = $("#pal-list", d.el), live = $("#pal-live", d.el);
  let items = [], sel = 0, recipes = palRecipes.bySession, busy = false;
  const ctx = () => ({ today: T.localDateKey(), convs: S.chat.convs, sessions: S.sessions || [], recipes, inbox: (S.inbox && S.inbox.items) || [] });
  const paint = () => {
    const cap = paletteCapture(input.value);
    const groups = paletteGroups(cap ? [cap] : paletteItems(input.value, ctx()));
    items = groups.flatMap((g) => g.items);
    sel = Math.min(sel, items.length - 1);
    let n = 0;
    list.innerHTML = groups.map((g) => `<li role="presentation" class="pal-group"><span class="pal-group-t" id="pal-g-${g.key}">${esc(g.title)}</span><ul role="group" aria-labelledby="pal-g-${g.key}" class="pal-sub">${g.items.map((it) => { const i = n++; const cl = paletteNeedsClaude(it); return `<li role="option" id="pal-o-${i}" class="pal-opt" data-i="${i}" aria-selected="${i === sel}">
      <span class="pal-ic" aria-hidden="true">${icon(it.kind === "screen" ? PAL_SCREEN_ICON[it.run.route] || PAL_ICON.screen : PAL_ICON[it.kind] || "dot", 16)}</span>
      <span class="pal-txt"><span class="pal-label">${esc(it.label)}</span>${it.hint ? `<span class="pal-hint">${esc(it.hint)}</span>` : ""}</span>
      <span class="pal-tag" data-claude="${cl}">${cl ? "Usa Claude" : "Sin Claude"}</span></li>`; }).join("")}</ul></li>`).join("");
    const cnt = $("#pal-count", d.el);
    if (cnt) cnt.textContent = paletteFoot(items.length);
    input.setAttribute("aria-activedescendant", items.length ? `pal-o-${sel}` : "");
    live.textContent = items.length === 1 && items[0].kind === "chat" ? "Sin coincidencias: Enter lo manda al chat." : `${paletteFoot(items.length)}.`;
  };
  const move = (to) => {
    if (!items.length) return;
    sel = (to + items.length) % items.length;
    $$(".pal-opt", list).forEach((o, i) => o.setAttribute("aria-selected", String(i === sel)));
    input.setAttribute("aria-activedescendant", `pal-o-${sel}`);
    const o = $(`#pal-o-${sel}`, list);
    if (o) o.scrollIntoView({ block: "nearest" });
  };
  const then = (fn) => setTimeout(fn, reduced() ? 0 : PAL_NEXT_DIALOG_MS);
  const run = async (it) => {
    if (!it || busy) return;
    const r = it.run;
    if (it.kind === "complete") { input.value = r.complete; sel = 0; paint(); input.focus(); return; }
    busy = true;
    d.close();
    try {
      if (it.kind === "screen") { location.hash = `#/${r.route}`; return; }
      if (it.kind === "conv") {
        if (S.chat.streaming) { toast("Esperá a que termine la respuesta para cambiar de conversación.", "info"); return; }
        S.chat.conv = await api("GET", `/api/chat/${r.convId}`); setActiveConv(r.convId); S.chat.forceBottom = true; S.chat.focusTa = true;
        if (isChatShown()) rerenderChat(); else location.hash = "#/hoy";
        return;
      }
      if (it.kind === "recipe") { then(() => openRecipeDialog(r.session, r.recipeId)); return; }
      if (it.kind === "event" && r.dialog) { then(() => openPersonal({ date: r.date, startMin: r.from ? palMin(r.from) : undefined, title: r.title })); return; }
      if (it.kind === "event") {
        const res = await api("POST", "/api/personal", { title: r.title, start: `${r.date}T${r.from}`, end: `${r.date}T${r.to}`, notes: "" });
        S.personal = await api("GET", "/api/personal"); render();
        const over = res.overlaps && res.overlaps.length ? `. Se superpone con: ${res.overlaps.map((o) => o.subject).join(", ")}` : "";
        const id = res.event && res.event.id;
        toast(`Evento creado: ${r.title}, ${palDay(r.date)} de ${r.from} a ${r.to}${over}`, over ? "info" : "success", id ? { label: "Deshacer", ms: 8000, onClick: async () => {
          try { await api("DELETE", `/api/personal/${id}`); S.personal = await api("GET", "/api/personal"); render(); toast("Evento borrado"); } catch (err) { toast(err.message, "danger"); }
        } } : null);
        return;
      }
      if (it.kind === "note") {
        const res = await api("POST", "/api/actions", { action: { type: "note.add", text: r.text } });
        await palAfterNote();
        toast(res.summary, "success", palUndo(res.undoId, palAfterNote));
        return;
      }
      if (it.kind === "answered") {
        const res = await api("POST", "/api/actions", { action: { type: "inbox.setStatus", id: r.inboxId, status: "respondido" } });
        S.hoy.asked.delete(r.inboxId);
        await palAfterInbox();
        toast(`Marcado como respondido (${res.summary})`, "success", palUndo(res.undoId, palAfterInbox));
        return;
      }
      if (it.kind === "sync") { await startSync(r.kind); return; }
      if (it.kind === "close") { then(confirmCloseToday); return; }
      if (it.kind === "plan") { askInChat(`plan: ${r.text}`); return; }
      if (it.kind === "chat") askInChat(r.text);
    } catch (err) { toast(err.message, "danger"); }
  };
  input.addEventListener("input", () => { sel = 0; paint(); });
  input.addEventListener("keydown", (e) => {
    if (e.key === "ArrowDown") { e.preventDefault(); move(sel + 1); }
    else if (e.key === "ArrowUp") { e.preventDefault(); move(sel - 1); }
    else if (e.key === "Home" && e.ctrlKey) { e.preventDefault(); move(0); }
    else if (e.key === "End" && e.ctrlKey) { e.preventDefault(); move(items.length - 1); }
    else if (e.key === "Enter" && !e.isComposing) { e.preventDefault(); run(items[sel]); }
  });
  // El clic no saca el foco del campo: la paleta sigue manejándose con el teclado.
  list.addEventListener("mousedown", (e) => e.preventDefault());
  list.addEventListener("mousemove", (e) => { const o = e.target.closest(".pal-opt"); if (o && +o.dataset.i !== sel) move(+o.dataset.i); });
  list.addEventListener("click", (e) => { const o = e.target.closest(".pal-opt"); if (o) run(items[+o.dataset.i]); });
  paint();
  setTimeout(() => input.focus(), 40);
  // Lo que falta se trae en segundo plano y la lista se repinta sin perder lo escrito.
  const refresh = () => { if (!busy && input.isConnected) paint(); };
  if (!S.chat.convs.length) api("GET", "/api/chat").then((r) => { S.chat.convs = r.conversations || []; refresh(); }).catch(() => {});
  paletteRecipes().then((r) => { recipes = r; refresh(); }).catch(() => {});
}

// ---------- eventos del server ----------
const onHoy =() => S.route === "hoy" && Boolean($("#chat-host"));
function connectEvents() {
  const es = new EventSource("/api/events");
  es.onmessage = async (m) => {
    const ev = JSON.parse(m.data);
    if (ev.type === "closing") openClosing(Boolean(ev.test));
    else if (ev.type === "shutdown") { es.close(); if (!S.off) showOff(); }
    else if (ev.type === "usage") { S.usage = ev.usage; if (ev.saving) S.saving = ev.saving; refreshUsage(); paintLive(); }
    else if (ev.type === "saving") { S.saving = ev.saving; refreshUsage(); paintLive(); }
    else if (ev.type === "settings") {
      S.settings = ev.settings;
      if (S.status) S.status.settings = ev.settings;
      applyTheme(ev.settings.theme); renderTopbar();
      if (onHoy()) { paintDay(); paintLeft(); }
    }
    else if (ev.type === "work-today") {
      // Lo marcó otra pestaña o el acceso directo "trabajo hoy".
      try { S.status = await api("GET", "/api/status"); } catch { /* sin cambios */ }
      renderTopbar();
      if (onHoy()) paintLeft();
    }
    else if (ev.type === "personal-mode") {
      // Lo marcó otra pestaña.
      try { S.status = await api("GET", "/api/status"); } catch { /* sin cambios */ }
      renderTopbar();
      if (onHoy()) paintLeft();
      if (S.route === "ajustes") paintAj();
    }
    else if (ev.type === "queue") { await loadQueue(); renderTopbar(); if (onHoy()) paintLeft(); }
    else if (ev.type === "sessions") {
      if (S.route === "sesiones") await refreshSesiones();
      else { await loadSessions(); if (onHoy()) paintLeft(); }
      if ($("#vista-list")) await refreshVista();
    }
    else if (ev.type === "agent-reply") {
      // Una sesión contestó, quizás con "files" para ver (6.1).
      if ($("#vista-list")) await refreshVista();
    }
    else if (ev.type === "artifacts") {
      // 6.2: cambió el estado de un enlace (pedido, respuesta, cambios). Solo se repinta la fila.
      if ($("#vista-viewer")) { await loadArtifacts(); paintVistaSync(); }
    }
    else if (ev.type === "novedad") {
      S.novedades = S.novedades || { items: [] };
      if (!S.novedades.items.some((n) => n.id === ev.item.id)) S.novedades.items.unshift(ev.item);
      // Toast solo para lo importante.
      if (ev.item.important) toast(ev.item.kind === "calendar-change" ? ev.item.title : `${SRC_LABEL[ev.item.source] || "Aviso"}: ${ev.item.sender || ev.item.title}${ev.item.text || ev.item.body ? ": " + (ev.item.text || ev.item.body).slice(0, 80) : ""}`, "info");
      renderTopbar();
      if (onHoy()) paintLeft();
    }
    else if (ev.type === "novedad-update" || ev.type === "novedades-seen") {
      try { S.novedades = await api("GET", "/api/novedades"); } catch { /* sin cambios */ }
      renderTopbar();
      if (onHoy()) paintLeft();
    }
    else if (ev.type === "chat-updated") {
      // Algo que se mandó desde el widget o una sesión: se recarga la conversación que se está viendo.
      if ((ev.from === "widget" || ev.from === "agent") && !S.chat.streaming && S.chat.conv && S.chat.conv.id === ev.convId) {
        try { S.chat.conv = await api("GET", `/api/chat/${ev.convId}`); } catch { /* sin cambios */ }
        if (isChatShown()) rerenderChat();
      }
      refreshConvMeta();
    }
    else if (ev.type === "teams") {
      if (S.novedades) S.novedades.teamsRunning = ev.running;
      if (onHoy()) paintLeft();
    }
    else if (ev.type === "notes") {
      // Una nota de mejora nueva, cambiada o hecha (chat o deshacer, desde esta pestaña u otra).
      await loadNotes();
      if (onHoy()) paintDay();
    }
    else if (ev.type === "personal" || ev.type === "data-changed") {
      await loadAll().catch(() => {});
      renderTopbar();
      if (onHoy()) { paintLeft(); paintDay(); }
      else if (S.route === "calendario" && !S.chat.streaming) render();
    }
    else if (ev.type === "sync" && (ev.phase === "done" || ev.phase === "error" || ev.phase === "start")) {
      if (ev.phase === "done") toast(ev.kind === "calendar" ? `Calendario sincronizado: ${ev.result.count} eventos` : `Menciones sincronizadas: ${ev.result.count}`);
      if (ev.phase === "error") toast(`${ev.kind === "calendar" ? "Calendario" : "Menciones"}: ${ev.result.error}`, "danger");
      await loadAll().catch(() => {});
      renderTopbar();
      if (onHoy()) { paintLeft(); paintDay(); }
      else if (!S.chat.streaming && ["calendario", "ajustes"].includes(S.route)) render();
    }
  };
}

// ---------- router ----------
// Una pantalla nueva se suma acá y en TABS (barra). "chat" es la ruta vieja: ahora el chat vive en Hoy.
// "agentes" es la vista vieja de mensajes entre sesiones: sigue andando, pero la pestaña ya lleva a "sesiones".
const VIEWS = { hoy: renderHoy, sesiones: renderSesiones, vista: renderVista, calendario: renderCal, agentes: renderAgentes, ajustes: renderAjustes };
const ALIASES = { chat: "hoy" };
function render() {
  // En Hoy ya armado, se repintan las partes sin tirar el chat (foco, borrador y scroll quedan).
  if (onHoy()) {
    paintLeft(); paintDay();
    if (!S.chat.streaming) rerenderChat();
    return;
  }
  const old = $("#main");
  // El chat se mide antes de reemplazarlo: después ya no está en la página.
  const m = $("#msgs", old);
  chatPrev = m ? { top: m.scrollTop, near: isNearBottom(m), convId: m.dataset.convId, count: +m.dataset.count || 0 } : null;
  // El pop de un evento se repinta igual: guardo qué control tenía el foco antes de tirar la vista.
  popKeep = S.route === "calendario" ? popFocusKey($("#ev-pop-host", old)) : null;
  const main = old.cloneNode(false); // sin listeners viejos
  old.replaceWith(main);
  document.title = `${TITLES[S.route] || "Hoy"} · ${S.profile.appName}`;
  delete document.body.dataset.fit; // Hoy y Calendario lo vuelven a poner: ocupan el alto de la ventana
  VIEWS[S.route](main);
}
function route() {
  let r = (location.hash.replace(/^#\/?/, "") || "hoy").split("?")[0];
  r = ALIASES[r] || r;
  const prev = S.route;
  S.route = VIEWS[r] ? r : "hoy";
  popOpen = null;
  if (prev !== S.route) { S.cal.sel = null; vistaWatchStop(); }
  renderTopbar();
  if (prev !== S.route) { const o = $("#main"); if (o) o.innerHTML = ""; } // fuerza el armado completo de la vista nueva
  render();
  if (prev !== S.route) { window.scrollTo({ top: 0 }); $("#main").focus({ preventScroll: true }); }
}
window.addEventListener("hashchange", route);
// Atajos: Ctrl+K abre la paleta (5.2; con otro diálogo abierto no hace nada); Esc cierra el popover, el cajón de conversaciones o el de Mi día.
document.addEventListener("keydown", (e) => {
  const k = e.key.toLowerCase();
  if ((e.ctrlKey || e.metaKey) && !e.altKey && !e.shiftKey && k === "k") {
    e.preventDefault();
    if (!S.off) openPalette();
    return;
  }
  if (e.key !== "Escape" || $("#modal-root .lg-scrim")) return;
  if (popOpen) { e.preventDefault(); closePop(true); return; }
  if (S.route === "calendario" && S.cal.sel) { e.preventDefault(); closeEvPop(true); return; }
  const d = document.getElementById("conv-drawer");
  if (d && !d.hidden) { e.preventDefault(); toggleDrawer(false); return; }
  if (S.route === "hoy" && S.hoy.dayOpen && !isWide()) { e.preventDefault(); toggleDay(false); }
});
// "actualizado hace X min" del medidor de uso.
setInterval(() => { if (!document.hidden) refreshUsage(); }, 60000);
let lastLayout = H.layoutFor(window.innerWidth);
window.addEventListener("resize", () => {
  renderTopbar(); placeThumbs();
  if (S.route === "calendario") fitCalendar(false);
  const l = H.layoutFor(window.innerWidth);
  if (l !== lastLayout) {
    lastLayout = l;
    if (l === "wide") S.hoy.dayOpen = false;
    if (onHoy()) paintDay();
  }
});

// Reloj: la línea del día y las sesiones se refrescan solas.
setInterval(async () => {
  if (S.off || document.hidden || !onHoy()) return;
  paintDay();
  await loadSessions();
  if (onHoy()) paintLeft();
}, 60000);
// La línea de la hora actual del calendario se mueve sola, como en Teams.
setInterval(() => { if (S.route === "calendario" && !document.hidden) tickNowLine(); }, 30000);
setInterval(async () => {
  if (S.off || document.hidden || !["agentes", "sesiones", "vista"].includes(S.route)) return;
  if (S.route === "vista") { await refreshVista(); return; }
  if (S.route === "sesiones") { if (!S.ses.asking) await refreshSesiones(); if ($("#vista-root")) await refreshVista(); return; }
  await loadAgents();
  if (S.route === "agentes") { const y = window.scrollY; render(); window.scrollTo({ top: y }); }
}, 45000);

(async function boot() {
  $("#topbar").addEventListener("click", topClick);
  try {
    await loadAll();
  } catch (e) {
    renderTopbar();
    $("#main").innerHTML = panel({ body: empty("alert", "No me pude conectar con el server", esc(e.message) + `. Abrí el acceso directo ${esc(S.profile.appName)} para levantarlo.`) });
    return;
  }
  route();
  connectEvents();
})();
