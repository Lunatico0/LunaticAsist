// UI del asistente en JS vanilla sobre Lunatic Glass. Sin build: módulos ES.
import { icon } from "/icons.js";
import { renderMarkdown, stripActionBlocks, codeBlocks, quoteBlocks, quoteClipboard } from "/md.js";
import { ghostFor, tabComplete, createDrafts } from "/suggest.js";
import * as T from "/lib/time.mjs";
import { computePrep, describePrep } from "/lib/prep.mjs";
import { usageView, usageSummary } from "/lib/usage.mjs";
// Import tolerante: con un server viejo (sin /lib/notes.mjs) la app sigue andando, solo sin el bloque de mejoras.
const NOTES = await import("/lib/notes.mjs").catch(() => null);

// ---------- utilidades ----------
const $ = (sel, root = document) => root.querySelector(sel);
const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];
const esc = (s) => String(s ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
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
  route: "chat", cal: { view: window.innerWidth < 860 ? "day" : "workweek", date: null, keepScroll: false },
  personal: null, novedades: null, notes: null,
  chat: { convs: [], conv: null, streaming: false, att: [] }, // att: imágenes elegidas para el próximo mensaje (todavía sin subir)
  ag: { project: "all", q: "", showAll: new Set() },
  off: false, closingOpen: false,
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

// ---------- sidebar ----------
const NAV = [
  { to: "chat", label: "Chat", icon: "chat" },
  { to: "hoy", label: "Hoy", icon: "sun" },
  { to: "calendario", label: "Calendario", icon: "calendar" },
  { to: "agentes", label: "Agentes", icon: "agents" },
  { to: "ajustes", label: "Ajustes", icon: "sliders" },
];
function assistantChip() {
  const a = S.status && S.status.assistant;
  if (!a) return chip("neutral", "Cargando");
  if (a.on) return chip("success", "Activo", { live: true });
  const map = { inactivo: ["neutral", "Apagado"], vacaciones: ["info", "De vacaciones"], "no-habil": ["neutral", "Día libre"], "cerrado-hoy": ["neutral", "Cerrado por hoy"] };
  const [tone, txt] = map[a.reason] || ["neutral", "En pausa"];
  return chip(tone, txt, { icon: "power" });
}
// Sidebar plegable a un riel de íconos. Se recuerda; sin elección, por debajo de 1400 px arranca plegado.
function sideMode() {
  const v = store.get("asistente-side");
  return v === "rail" || v === "full" ? v : (window.innerWidth < 1400 ? "rail" : "full");
}
function toggleSide() {
  store.set("asistente-side", sideMode() === "rail" ? "full" : "rail");
  renderSidebar();
  requestAnimationFrame(() => { const b = $("[data-side-toggle]"); if (b) b.focus(); });
}
// Medidor de uso de Claude: barras con % y reinicio; compacto en el riel (barras verticales con tooltip).
function usageMeter(compact) {
  const v = usageView(S.usage, new Date());
  const tip = usageSummary(S.usage, new Date());
  const rows = ["five_hour", "seven_day"].map((k) => v[k]);
  if (compact) {
    return `<div class="usage usage-rail" role="img" aria-label="${esc(tip.replace(/\n/g, ". "))}" title="${esc(tip)}">${rows.map((w) => `<span class="ubar-v" data-level="${w.level}"><i style="height:${w.pct ?? 0}%"></i></span>`).join("")}</div>`;
  }
  return `<div class="usage" role="group" aria-label="Uso de Claude">${rows.map((w) => `<div class="urow" data-level="${w.level}">
      <div class="uhead"><span>${w.label}</span><span class="mono">${w.pct === null ? "sin dato" : w.pct + " %"}</span></div>
      <div class="ubar" role="meter" aria-label="${w.label}" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${w.pct ?? 0}"${w.pct === null ? ' aria-valuetext="sin dato"' : ""}><i style="width:${w.pct ?? 0}%"></i></div>
      <p class="umeta">${w.levelText ? `<strong>${w.levelText}.</strong> ` : ""}${esc(w.reset)}</p></div>`).join("")}
    <p class="umeta">${esc(v.updated)}. Solo se actualiza cuando corre Claude.</p></div>`;
}
function refreshUsage() {
  for (const el of document.querySelectorAll("[data-usage-slot]")) el.innerHTML = usageMeter(el.dataset.usageSlot === "rail");
}
function renderSidebar() {
  const pending = ((S.inbox && S.inbox.items) || []).filter((i) => i.status === "pendiente").length
    + ((S.novedades && S.novedades.items) || []).filter((n) => !n.seen && n.important !== false).length;
  const theme = document.documentElement.dataset.theme;
  const rail = sideMode() === "rail";
  document.body.dataset.side = rail ? "rail" : "full";
  const a = S.status && S.status.assistant;
  const closedToday = Boolean(a && a.reason === "cerrado-hoy");
  const toggle = `<button type="button" class="side-toggle" data-side-toggle aria-expanded="${!rail}" aria-controls="sidebar" aria-keyshortcuts="Control+B" aria-label="${rail ? "Desplegar el menú" : "Plegar el menú"}" title="${rail ? "Desplegar" : "Plegar"} el menú (Ctrl+B)">${icon("sidebar", 18)}</button>`;
  $("#sidebar").innerHTML = `
    <div class="lg-brand"><span class="lg-brand-mark" aria-hidden="true">${esc(brandMark())}</span><span class="lg-brand-name">${esc(S.profile.appName)}</span>${toggle}</div>
    <nav class="lg-nav" aria-label="Secciones"><span class="lg-nav-pill" aria-hidden="true"></span>
      ${NAV.map((n) => { const badge = n.to === "hoy" && pending ? pending : 0; return `<a href="#/${n.to}" class="lg-nav-item"${S.route === n.to ? ' aria-current="page"' : ""}${rail ? ` title="${n.label}${badge ? ` (${badge} pendientes)` : ""}" aria-label="${n.label}${badge ? `, ${badge} pendientes y novedades` : ""}"` : ""}>${icon(n.icon)}<span class="nav-label">${n.label}</span>${badge ? `<span class="lg-nav-badge" aria-label="${badge} pendientes y novedades">${badge}</span>` : ""}</a>`; }).join("")}
    </nav>
    <div class="side-status">
      <div data-usage-slot="${rail ? "rail" : "full"}">${usageMeter(rail)}</div>
      ${rail
        ? `<span class="rail-dot" data-on="${Boolean(a && a.on)}" role="img" aria-label="Asistente ${a && a.on ? "activo" : "en pausa"}" title="Asistente ${a && a.on ? "activo" : "en pausa"}"></span>`
        : `<div class="row"><span class="small muted">Asistente</span>${assistantChip()}</div>`}
      <div class="row"><span class="small muted side-label">${closedToday ? "Reabrir" : "Cerrar por hoy"}</span>${btn(closedToday ? "Reabrir el asistente" : "Cerrar por hoy", { variant: "ghost", size: "sm", icon: "power", iconOnly: true, attrs: "data-close-today" })}</div>
      <div class="row"><span class="small muted side-label">Tema ${theme === "light" ? "Niebla" : "Noche"}</span>${btn(theme === "light" ? "Pasar a Noche" : "Pasar a Niebla", { variant: "ghost", size: "sm", icon: theme === "light" ? "moon" : "sun", iconOnly: true, attrs: "data-theme-toggle" })}</div>
    </div>`;
  movePill();
  $("[data-side-toggle]").addEventListener("click", toggleSide);
  $("[data-close-today]").addEventListener("click", closedToday ? reopenToday : confirmCloseToday);
  $("[data-theme-toggle]").addEventListener("click", async () => {
    const next = document.documentElement.dataset.theme === "light" ? "dark" : "light";
    applyTheme(next); renderSidebar();
    try { S.settings = await api("PUT", "/api/settings", { theme: next }); } catch (e) { toast(e.message, "danger"); }
    if (S.route === "ajustes") render();
  });
}
function movePill() {
  const nav = $("#sidebar .lg-nav"), on = $('[aria-current="page"]', nav), pill = $(".lg-nav-pill", nav);
  if (!on || !pill) { if (pill) pill.style.opacity = "0"; return; }
  pill.style.opacity = "1"; pill.style.transform = `translateY(${on.offsetTop}px)`;
}

// ---------- datos ----------
async function loadProfile() {
  try { S.profile = { ...S.profile, ...(await api("GET", "/api/profile")) }; } catch { /* server viejo: quedan los genéricos */ }
  document.documentElement.lang = S.profile.htmlLang || "es";
}
async function loadAll() {
  await loadProfile();
  const [status, plan, calendar, inbox, personal, novedades] = await Promise.all([api("GET", "/api/status"), api("GET", "/api/plan"), api("GET", "/api/calendar"), api("GET", "/api/inbox"), api("GET", "/api/personal"), api("GET", "/api/novedades")]);
  Object.assign(S, { status, plan, calendar, inbox, personal, novedades, settings: status.settings });
  await loadNotes();
  try { S.usage = (await api("GET", "/api/usage")).usage; } catch { S.usage = null; }
  applyTheme(status.settings.theme);
  if (status.closing && status.closing.pending) openClosing();
}
async function loadNotes() {
  try { S.notes = await api("GET", "/api/notes"); } catch { S.notes = null; }
}
async function loadAgents() {
  try { S.agents = await api("GET", "/api/agents"); } catch (e) { S.agents = { messages: [], sessions: [], projects: [], error: e.message }; }
}

// ---------- vista: Hoy ----------
function greeting() {
  const h = +T.localTime().slice(0, 2);
  const who = S.profile.displayName ? `, ${S.profile.displayName}` : "";
  return `${h < 12 ? "Buen día" : h < 20 ? "Buenas tardes" : "Buenas noches"}${who}`;
}
function statusLine() {
  const st = S.status;
  if (!st) return "";
  const a = st.assistant;
  if (!a.on) {
    const r = { inactivo: "El asistente está apagado: no corre nada automático.", vacaciones: `De vacaciones hasta el ${T.shortDate(st.settings.vacationUntil)}: no corre nada automático.`, "no-habil": "Hoy no es día hábil: no corre nada automático.", "cerrado-hoy": "Cerraste el día: no corre nada automático hasta mañana." };
    return r[a.reason] || "El asistente está en pausa.";
  }
  const cal = st.jobs.calendar;
  const synced = cal.running ? "sincronizándose ahora" : `sincronizado ${relTime(cal.lastResult && cal.lastResult.ok ? cal.lastResult.at : null)} (una vez por día; los cambios de reuniones llegan por las notificaciones)`;
  return `Asistente activo. Calendario ${synced}. Cierre a las ${st.settings.closeTime}.`;
}
function planBlock() {
  const days = (S.plan && S.plan.days) || {};
  const today = T.localDateKey();
  let key = days[today] && days[today].length ? today : Object.keys(days).filter((k) => k > today && days[k].length).sort()[0];
  if (!key) return panel({ title: "Plan del día", body: empty("list", "No hay plan cargado", "Pedíselo al asistente en el Chat y lo arma con tus reuniones y lo que hay para responder.") });
  const items = days[key];
  const done = items.filter((i) => i.done).length;
  const label = key === today ? "Plan de hoy" : key === T.addDays(today, 1) ? `Plan de mañana` : `Plan del ${T.dayName(key)}`;
  return panel({
    title: label, subtitle: `${T.longDate(key)} · ${done} de ${items.length} hechos`,
    actions: key !== today ? chip("info", "Próximo", { icon: "calendar" }) : "",
    body: `<ul class="list">${items.map((it, i) => `<li style="--i:${i}"><button type="button" class="check" role="checkbox" aria-checked="${it.done}" data-plan="${esc(key)}|${esc(it.id)}">
      <span class="check-box">${icon("check")}</span><span class="check-text">${it.meetingRef ? `<span class="check-time" data-prep>${esc(describePrep(computePrep(it, (S.calendar && S.calendar.events) || [], (S.settings && S.settings.prepLeadMinutes) || 120)))}</span>` : it.time ? `<span class="check-time">${esc(it.time)}</span>` : ""}<span class="check-label">${esc(it.text)}</span></span></button>${it.meetingRef ? btn("Anticipación", { variant: "ghost", size: "sm", icon: "clock", attrs: `data-lead="${esc(key)}|${esc(it.id)}"` }) : ""}</li>`).join("")}</ul>`,
  });
}
/** Mejoras para proponer: las notas abiertas (la más vieja primero) y las hechas hoy, tachadas. Sin notas, no se muestra. */
function notesBlock() {
  if (!NOTES || !S.notes) return "";
  const list = NOTES.visibleNotes(S.notes);
  if (!list.length) return "";
  const open = list.filter((n) => !n.doneAt).length;
  return panel({
    title: "Mejoras para proponer",
    subtitle: open ? (open === 1 ? "1 idea abierta" : `${open} ideas abiertas`) : "Todo hecho por hoy",
    cls: "notes",
    body: `<ul class="list notes-list">${list.map((n, i) => `<li style="--i:${i}"${n.doneAt ? " data-done" : ""}>
      <p class="note-text">${n.doneAt ? '<span class="sr-only">Hecha hoy: </span>' : ""}${esc(n.text)}</p>
      <p class="item-meta note-meta">${n.project ? chip("brand", n.project) : ""}<span>${n.doneAt ? "Hecha hoy" : esc(NOTES.noteAgeLabel(n))}</span></p></li>`).join("")}</ul>`,
  });
}
function todayEvents() {
  const own = ((S.personal && S.personal.events) || []).map((e) => ({ id: e.id, subject: e.title, start: e.start, end: e.end, isAllDay: false, kind: "personal", notes: e.notes || "" }));
  return T.groupEventsByDay([...((S.calendar && S.calendar.events) || []), ...own]).get(T.localDateKey()) || [];
}
const SRC_LABEL = { teams: "Teams", outlook: "Outlook", asistente: "Asistente" };
const REASON_LABEL = { directo: "Directo", "mención": "Te mencionan", calendario: "Calendario", grupo: "Grupo importante", persona: "Persona importante" };
function fullState(n) {
  const f = n.full;
  if (!f) return "";
  if (f.status === "leyendo") return `<p class="item-meta nov-full"><span class="lg-spinner" aria-hidden="true"></span> Leyendo el mensaje completo en Teams</p>`;
  if (f.status === "cupo") return `<p class="item-meta nov-full">El aviso vino recortado y hoy ya se usó el cupo para leer completos (Ajustes).</p>`;
  if (f.status === "no-encontrado") return `<p class="item-meta nov-full">El aviso vino recortado y no encontré el mensaje completo.</p>`;
  if (f.status === "error") return `<p class="item-meta nov-full">No pude leer el mensaje completo: ${esc(f.error || "")}</p>`;
  return "";
}
function novItem(n, i) {
  const full = n.full && n.full.status === "ok" ? n.full.text : null;
  const body = full || n.text || n.body;
  const isCal = n.kind === "calendar" || n.kind === "calendar-change";
  const srcChip = n.source === "calendario" ? chip("warning", "Calendario", { icon: "calendar" }) : chip(n.source === "teams" ? "brand" : "info", SRC_LABEL[n.source] || n.source, { icon: n.source === "teams" ? "chat" : "inbox" });
  const why = n.important ? (n.reason && n.reason !== "calendario" ? chip("neutral", REASON_LABEL[n.reason] || n.reason) : "") : chip("neutral", n.reason === "prueba" ? "Notificación de prueba" : "No importante");
  const title = n.kind === "calendar-change" ? n.title : (n.sender && n.chat ? `${n.sender} en ${n.chat}` : n.sender || n.title);
  return `<li style="--i:${i}"${n.seen ? "" : " data-unseen"}${n.important === false ? " data-minor" : ""}>
    <div class="item-head"><p class="item-title">${esc(title)}</p><span class="lg-row-flex" style="gap:6px">${srcChip}${n.kind === "calendar" ? chip("warning", "Reunión", { icon: "calendar" }) : ""}${why}${full ? chip("success", "Completo", { icon: "check" }) : ""}</span></div>
    <p class="item-meta">${esc(relTime(n.at))}</p>
    ${body && n.kind !== "calendar-change" ? `<p class="item-text nov-body">${esc(body)}</p>` : ""}
    ${fullState(n)}
    <div class="item-actions">${n.kind === "test" ? "" : isCal ? `<a class="lg-btn lg-btn-ghost" data-size="sm" href="#/calendario">${icon("calendar")}<span>Ver calendario</span></a>` : btn(full ? "Preguntarle al asistente" : "Leer completo", { variant: "ghost", size: "sm", icon: "chat", attrs: `data-nov-read="${esc(n.id)}"` })}</div></li>`;
}
function novedadesBlock() {
  const all = (S.novedades && S.novedades.items) || [];
  const important = all.filter((n) => n.important !== false).slice(0, 8);
  const minor = all.filter((n) => n.important === false).slice(0, 5);
  const unseen = all.filter((n) => !n.seen && n.important !== false).length;
  const w = S.novedades && S.novedades.watcher;
  const sub = w && w.available ? "Directos, menciones, reuniones y tus grupos importantes" : `Sin acceso a las notificaciones de Windows${w && w.error ? `: ${esc(w.error)}` : ""}`;
  const teamsOff = S.novedades && S.novedades.teamsRunning === false
    ? `<div class="lg-alert" data-tone="warning" role="status"><span class="lg-alert-icon">${icon("alert")}</span><div class="lg-alert-body"><p class="lg-alert-title">Teams está cerrado: no llegan avisos</p><p class="lg-alert-text">Dejalo abierto (minimizado o en la bandeja) para que el asistente se entere de los mensajes.</p></div></div>` : "";
  return panel({
    title: "Novedades", subtitle: sub,
    actions: unseen ? `${chip("info", `${unseen} nuevas`, { icon: "info" })}${btn("Marcar vistas", { variant: "ghost", size: "sm", icon: "check", attrs: "data-nov-seen" })}` : "",
    body: teamsOff + (important.length ? `<ul class="list">${important.map(novItem).join("")}</ul>`
      : empty("inbox", "Sin novedades importantes", "Cuando te escriban por privado, te mencionen, cambie una reunión o escriban en tus grupos importantes, aparece acá al instante. No gasta tokens mientras no llega nada."))
      + (minor.length ? `<details class="nov-minor"><summary class="lg-btn lg-btn-ghost" data-size="sm">${icon("list")}<span>${minor.length} ${minor.length === 1 ? "no importante" : "no importantes"}</span></summary><ul class="list">${minor.map(novItem).join("")}</ul></details>` : ""),
  });
}
function nextMeetBlock() {
  const n = T.nextEvent((S.calendar && S.calendar.events) || [], new Date());
  if (!n) return panel({ title: "Próxima reunión", body: empty("calendar", "No hay reuniones por delante", "Si esperabas alguna, sincronizá el calendario.") });
  const e = n.event, startKey = T.localDateKey(new Date(e.start));
  const ms = n.ongoing ? Date.parse(e.end) - Date.now() : Date.parse(e.start) - Date.now();
  const dayTxt = startKey === T.localDateKey() ? "hoy" : startKey === T.addDays(T.localDateKey(), 1) ? "mañana" : `el ${T.dayName(startKey)} ${T.shortDate(startKey)}`;
  return panel({
    title: n.ongoing ? "Reunión en curso" : "Próxima reunión", glare: true,
    actions: n.ongoing ? chip("success", "En curso", { live: true }) : chip("brand", `${dayTxt}`, { icon: "clock" }),
    body: `<div class="next-meet"><span class="when" data-countdown>${n.ongoing ? "Termina en " : "En "}${T.formatCountdown(ms)}</span>
      <p class="what">${esc(e.subject)}</p><p class="meta">${esc(evRange(e))}${e.organizer && e.organizer.name ? ` · ${esc(e.organizer.name)}` : ""}${e.note ? ` · ${esc(e.note)}` : ""}</p>
      <div class="item-actions">${e.teamsUrl ? `<a class="lg-btn lg-btn-primary" href="${esc(e.teamsUrl)}" target="_blank" rel="noopener noreferrer">${icon("video")}<span>Unirme en Teams</span></a>` : ""}${btn("Ver detalle", { variant: "glass", size: "sm", icon: "info", attrs: `data-ev="${esc(e.id)}"` })}</div></div>`,
  });
}
function meetingsBlock() {
  const evs = todayEvents(), now = Date.now();
  return panel({
    title: "Reuniones de hoy", subtitle: evs.length ? `${evs.length} en total, ${S.profile.tzLabel}` : "",
    body: evs.length ? `<ul class="list">${evs.map((e, i) => {
      const past = Date.parse(e.end) < now, cur = Date.parse(e.start) <= now && !past;
      const own = e.kind === "personal";
      return `<li style="--i:${i}"><button type="button" class="meet-row" data-ev="${esc(e.id)}" data-kind="${own ? "personal" : "outlook"}"${past ? " data-past" : ""}${cur ? " data-now" : ""}>
        <span class="meet-time">${esc(evRange(e))}</span><span class="meet-main"><span class="meet-line"><span class="item-title">${esc(e.subject)}</span>${cur ? chip("success", "Ahora", { live: true }) : ""}${own ? chip("info", "Personal", { icon: "user" }) : ""}</span><span class="item-meta">${esc(own ? e.notes || "Calendario personal" : (e.organizer && e.organizer.name) || "")}</span></span></button></li>`;
    }).join("")}</ul>` : empty("calendar", "Hoy no tenés reuniones"),
  });
}
const INBOX_TONE = { pendiente: "warning", decidido: "info", respondido: "success", descartado: "neutral" };
const INBOX_LABEL = { pendiente: "Pendiente", decidido: "Decidido", respondido: "Respondido", descartado: "Descartado" };
function inboxBlock() {
  const items = [...((S.inbox && S.inbox.items) || [])].sort((a, b) => (a.status === "pendiente" ? 0 : 1) - (b.status === "pendiente" ? 0 : 1) || String(b.date).localeCompare(String(a.date)));
  const pending = items.filter((i) => i.status === "pendiente").length;
  const synced = S.inbox && S.inbox.syncedAt ? `Menciones sincronizadas ${relTime(S.inbox.syncedAt)}` : "Todavía sin sincronizar con Teams";
  return panel({
    title: "Para responder", subtitle: synced,
    actions: pending ? chip("warning", `${pending} ${pending === 1 ? "pendiente" : "pendientes"}`) : chip("success", "Al día"),
    body: items.length ? `<ul class="list">${items.map((it, i) => `<li style="--i:${i}">
      <div class="item-head"><p class="item-title">${esc(it.from)}</p>${chip(INBOX_TONE[it.status] || "neutral", INBOX_LABEL[it.status] || it.status)}</div>
      <p class="item-meta">${esc(it.where || "")}${it.date ? ` · ${esc(relTime(it.date))}` : ""}</p>
      <p class="item-text">${esc(it.text)}</p>
      ${it.draft ? `<details class="dr"><summary class="lg-btn lg-btn-ghost" data-size="sm" style="display:inline-flex;margin-top:6px">${icon("eye")}<span>Ver borrador</span></summary><div class="draft">${esc(it.draft)}</div></details>` : ""}
      <div class="item-actions">
        ${it.draft ? btn("Copiar borrador", { variant: "glass", size: "sm", icon: "copy", attrs: `data-copy="${esc(it.id)}"` }) : ""}
        ${it.status !== "respondido" ? btn("Marcar respondido", { variant: "ghost", size: "sm", icon: "check", attrs: `data-inbox="${esc(it.id)}|respondido"` }) : btn("Volver a pendiente", { variant: "ghost", size: "sm", icon: "refresh", attrs: `data-inbox="${esc(it.id)}|pendiente"` })}
        ${it.link ? `<a class="lg-btn lg-btn-ghost" data-size="sm" href="${esc(it.link)}" target="_blank" rel="noopener noreferrer">${icon("external")}<span>Abrir en Teams</span></a>` : ""}
      </div></li>`).join("")}</ul>` : empty("inbox", "Nada para responder"),
  });
}
function sessionsBlock() {
  if (!S.agents) return panel({ title: "Sesiones de proyecto", body: skeleton(4) });
  const ss = (S.agents.sessions || []).filter((s) => s.lastSaid).slice(0, 6);
  return panel({
    title: "Sesiones de proyecto", subtitle: "Lo último que dijo cada sesión de Claude",
    actions: `<a class="lg-btn lg-btn-ghost" data-size="sm" href="#/agentes">${icon("arrowRight")}<span>Ver todo</span></a>`,
    body: ss.length ? `<ul class="list">${ss.map((s, i) => `<li style="--i:${i}"><button type="button" class="sess" data-sess="${esc(s.name)}">
      <span><span class="sess-name">${esc(s.name)}</span> <span class="item-meta" style="display:inline">· ${esc(s.project)}</span></span>
      <span class="item-meta">${esc(relTime(s.lastSaid.ts))}</span>
      <p class="sess-body">${esc(s.lastSaid.summary ? s.lastSaid.summary + ": " : "")}${esc(s.lastSaid.body.slice(0, 220))}</p></button></li>`).join("")}</ul>` : empty("agents", "Sin mensajes entre sesiones en los últimos 7 días"),
  });
}
// "Trabajo hoy": en un día no hábil o de vacaciones, un botón para trabajar igual (vale hasta las 00:00).
function workTodayBlock() {
  const st = S.status;
  if (!st) return "";
  const reason = st.assistant && st.assistant.reason;
  if (!st.workToday && reason !== "no-habil" && reason !== "vacaciones") return "";
  const alert = (tone, title, text, action) => `<div class="lg-alert hoy-alert" data-tone="${tone}" role="status"><span class="lg-alert-icon">${icon("calendar")}</span><div class="lg-alert-body"><p class="lg-alert-title">${title}</p><p class="lg-alert-text">${text}</p></div>${action}</div>`;
  if (st.workToday) return alert("success", "Hoy trabajás", "Hoy es un día normal: syncs, widget y aviso de cierre. Vuelve solo a la normalidad a las 00:00.", btn("Deshacer", { variant: "ghost", size: "sm", icon: "refresh", attrs: 'data-work-today="off"' }));
  const why = reason === "vacaciones" ? "Estás de vacaciones" : "Hoy no es día hábil";
  return alert("info", `${why}: no corre nada automático`, "Si hoy trabajás igual, prendelo solo por hoy. No cambia tus días hábiles ni tus vacaciones.", btn("Trabajo hoy", { variant: "primary", size: "sm", icon: "power", attrs: 'data-work-today="on"' }));
}
async function setWorkToday(on) {
  try {
    await api("POST", "/api/work-today", { on });
    S.status = await api("GET", "/api/status");
    renderSidebar(); render();
    toast(on ? "Listo: hoy trabajás" : "Hoy vuelve a ser día libre", "info");
  } catch (err) { toast(err.message, "danger"); }
}
function renderHoy(main) {
  const today = T.localDateKey();
  main.innerHTML = pageHeader({ eyebrow: T.longDate(today), title: greeting(), desc: esc(statusLine()) })
    + workTodayBlock()
    + `<div class="cols"><div class="stack enter">${nextMeetBlock()}${planBlock()}${notesBlock()}${meetingsBlock()}</div><div class="stack enter">${novedadesBlock()}${inboxBlock()}${sessionsBlock()}</div></div>`;
  bindHoy(main);
  if (!S.agents) loadAgents().then(() => { if (S.route === "hoy") render(); });
}
function bindHoy(main) {
  main.onclick = hoyClick;
}
async function hoyClick(e) {
  const wt = e.target.closest("[data-work-today]");
  if (wt) { wt.disabled = true; await setWorkToday(wt.dataset.workToday === "on"); return; }
  const c = e.target.closest("[data-plan]");
  if (c) {
    const [date, id] = c.dataset.plan.split("|");
    const done = c.getAttribute("aria-checked") !== "true";
    c.setAttribute("aria-checked", String(done));
    try {
      await api("PATCH", "/api/plan/item", { date, id, done });
      const it = S.plan.days[date].find((x) => x.id === id); it.done = done;
      const sub = c.closest(".lg-panel").querySelector(".lg-panel-sub");
      if (sub) sub.textContent = `${T.longDate(date)} · ${S.plan.days[date].filter((x) => x.done).length} de ${S.plan.days[date].length} hechos`;
    } catch (err) { c.setAttribute("aria-checked", String(!done)); toast(err.message, "danger"); }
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
        S.plan = await api("GET", "/api/plan"); d.close(); render(); toast("Anticipación guardada");
      } catch (err) { toast(err.message, "danger"); }
    });
    return;
  }
  const cp = e.target.closest("[data-copy]");
  if (cp) {
    const it = S.inbox.items.find((x) => x.id === cp.dataset.copy);
    await copy(it.draft); toast("Borrador copiado");
    return;
  }
  const ib = e.target.closest("[data-inbox]");
  if (ib) {
    const [id, status] = ib.dataset.inbox.split("|");
    try { await api("PATCH", `/api/inbox/${encodeURIComponent(id)}`, { status }); S.inbox.items.find((x) => x.id === id).status = status; toast(status === "respondido" ? "Marcado como respondido" : "Vuelve a pendiente"); render(); renderSidebar(); }
    catch (err) { toast(err.message, "danger"); }
    return;
  }
  const ev = e.target.closest("[data-ev]");
  if (ev) return ev.dataset.kind === "personal" ? openPersonal({ id: ev.dataset.ev }) : openEvent(ev.dataset.ev);
  if (e.target.closest("[data-nov-seen]")) {
    try { await api("POST", "/api/novedades/seen"); S.novedades.items.forEach((n) => (n.seen = true)); render(); renderSidebar(); } catch (err) { toast(err.message, "danger"); }
    return;
  }
  const nr = e.target.closest("[data-nov-read]");
  if (nr) {
    const n = S.novedades.items.find((x) => x.id === nr.dataset.novRead);
    if (n) askInChat(n.full && n.full.status === "ok"
      ? `Me escribió ${n.sender || n.title}${n.chat ? " en " + n.chat : ""}: "${n.full.text}". Mirá el hilo si hace falta y decime qué me piden y si tengo que responder.`
      : `Me llegó esta notificación de ${SRC_LABEL[n.source] || n.source}: "${n.title}: ${n.body}". Buscala por MCP, leela completa (con el hilo si hace falta) y decime qué me piden y si tengo que responder.`);
    return;
  }
  const ss = e.target.closest("[data-sess]");
  if (ss) { S.ag.q = ss.dataset.sess; S.ag.project = "all"; location.hash = "#/agentes"; }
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
  const own = L.personal ? ((S.personal && S.personal.events) || []).map((e) => ({ id: e.id, subject: e.title, start: e.start, end: e.end, isAllDay: false, kind: "personal", notes: e.notes || "" })) : [];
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
      return `<button type="button" class="cal-ev" data-kind="${kind}" data-ev="${esc(e.id)}" style="--s:${(sMin / 60).toFixed(4)};--d:${(dur / 60).toFixed(4)};left:calc(${col * w}% + 3px);width:calc(${w}% - 6px);--i:${n++}"${Date.parse(e.end) < now ? " data-past" : ""}${dur >= 50 ? " data-tall" : ""} title="${esc(e.subject)} (${esc(evRange(e))})${kind === "personal" ? " · personal" : ""}">
        <span class="t">${esc(T.localTime(new Date(e.start)))}</span><span class="s">${esc(e.subject)}</span></button>`;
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
      ${evs.slice(0, 3).map((e) => `<span class="cal-pill" data-kind="${e.kind === "personal" ? "personal" : "outlook"}"><span class="mono">${e.isAllDay ? "día" : esc(T.localTime(new Date(e.start)))}</span>${esc(e.subject)}</span>`).join("")}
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
function renderCal(main) {
  document.body.dataset.fit = "1";
  if (!S.cal.date) S.cal.date = T.localDateKey();
  const { view } = S.cal;
  const cal = S.calendar || {};
  const job = S.status && S.status.jobs.calendar;
  const syncing = job && job.running;
  const L = layers();
  const src = cal.source === "seed" ? "Datos de ejemplo" : `Outlook sincronizado ${relTime(cal.syncedAt)}`;
  const err = job && job.lastResult && !job.lastResult.ok ? `<div class="lg-alert" data-tone="danger" role="alert"><span class="lg-alert-icon">${icon("alert")}</span><div class="lg-alert-body"><p class="lg-alert-title">El último sync falló</p><p class="lg-alert-text">${esc(job.lastResult.error)} Se conservan los datos anteriores.</p></div></div>` : "";
  const body = view === "month" ? `<div class="cal-body" data-month>${monthGrid(S.cal.date)}</div>` : `<div class="cal-body" id="calbody">${weekGrid(calDays())}</div>`;
  main.innerHTML = `<section class="lg-glass lg-panel cal-panel" data-level="1">
    <div class="cal-toolbar">
      <div class="cal-nav">${btn("Anterior", { variant: "glass", size: "sm", icon: "chevronLeft", iconOnly: true, attrs: 'data-nav="-1"' })}${btn("Hoy", { variant: "glass", size: "sm", attrs: 'data-nav="0"' })}${btn("Siguiente", { variant: "glass", size: "sm", icon: "chevronRight", iconOnly: true, attrs: 'data-nav="1"' })}</div>
      <h1 class="cal-range" aria-live="polite">${esc(calRangeLabel())}</h1>
      <span class="cal-src">${esc(src)}</span>
      <span class="grow"></span>
      <div class="chips" role="group" aria-label="Capas del calendario">
        <button type="button" class="chip-btn layer" data-layer="outlook" aria-pressed="${L.outlook}"><i class="sw" data-kind="outlook"></i>Outlook</button>
        <button type="button" class="chip-btn layer" data-layer="personal" aria-pressed="${L.personal}"><i class="sw" data-kind="personal"></i>Personal</button>
      </div>
      ${segmented("calview", CAL_VIEWS, view, "Vista del calendario", "sm")}
      ${btn("Nuevo evento personal", { variant: "glass", size: "sm", icon: "plus", attrs: "data-new-personal" })}
      ${btn(syncing ? "Sincronizando" : "Sincronizar", { variant: "primary", size: "sm", icon: "refresh", busy: syncing, attrs: 'data-sync="calendar"' })}
    </div>${err}${body}</section>`;
  requestAnimationFrame(() => { placeThumbs(main); fitCalendar(true); });
  bindSegmented(main, "calview", (v) => { S.cal.view = v; S.cal.keepScroll = false; renderCal(main); });
  main.onclick = calClick;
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
  body.onscroll = () => { S.cal.keepScroll = body.scrollTop; };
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
async function calClick(e) {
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
  if (ev) return ev.dataset.kind === "personal" ? openPersonal({ id: ev.dataset.ev }) : openEvent(ev.dataset.ev);
  if (e.target.closest("[data-new-personal]")) {
    const k = S.cal.view === "day" ? S.cal.date : T.localDateKey();
    const next = Math.min(23 * 60, Math.ceil((T.localMinutes() + 1) / 30) * 30);
    return openPersonal({ date: k, startMin: next });
  }
  const sy = e.target.closest("[data-sync]");
  if (sy) return startSync(sy.dataset.sync);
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
async function startSync(kind) {
  try {
    await api("POST", `/api/sync/${kind}`);
    if (S.status) S.status.jobs[kind].running = true;
    toast(kind === "calendar" ? "Sincronizando el calendario. Tarda uno o dos minutos." : "Buscando menciones en Teams. Tarda unos minutos.", "info");
    render();
  } catch (err) { toast(err.message, "danger"); }
}

// ---------- evento personal: crear y editar ----------
const hhmm = (m) => `${String(Math.floor(m / 60)).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}`;
function openPersonal({ id, date, startMin }) {
  const ev = id ? ((S.personal && S.personal.events) || []).find((x) => x.id === id) : null;
  if (id && !ev) return;
  const dKey = ev ? T.localDateKey(new Date(ev.start)) : date;
  const from = ev ? T.localTime(new Date(ev.start)) : hhmm(startMin ?? 9 * 60);
  const to = ev ? T.localTime(new Date(ev.end)) : hhmm(Math.min(23 * 60 + 59, (startMin ?? 9 * 60) + 30));
  const field = (fid, label, value, type = "text", extra = "") => `<div class="lg-field"><label class="lg-field-label" for="${fid}">${label}</label><input id="${fid}" class="lg-input" type="${type}" value="${esc(value)}" ${extra}></div>`;
  const body = `<form class="form" id="pform" novalidate>
    ${field("p-title", "Título", ev ? ev.title : "", "text", 'required maxlength="200" placeholder="Gimnasio, médico, llamar a..."')}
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

// ---------- vista: Chat ----------
const PROVIDERS = [{ value: "claude", label: "Claude Code" }, { value: "openai", label: "Alternativo" }];
async function renderChat(main) {
  document.body.dataset.fit = "1";
  if (!S.chat.convs.length && !S.chat.loaded) {
    main.innerHTML = panel({ body: skeleton(5) });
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
  if (S.route !== "chat") return;
  const conv = S.chat.conv, prov = (S.settings && S.settings.provider) || "claude";
  // Si estabas escribiendo, el redibujo no te mueve el cursor (el texto lo guarda drafts).
  const prevTa = $("#ta", main), caret = prevTa && document.activeElement === prevTa ? [prevTa.selectionStart, prevTa.selectionEnd] : null;
  main.innerHTML = `<div class="chat">
    <section class="lg-glass lg-panel chat-main" data-level="1">
      <div class="conv-scrim" data-close-drawer hidden></div>
      <div class="conv-drawer lg-glass" data-level="2" id="conv-drawer" role="dialog" aria-modal="false" aria-labelledby="conv-drawer-ttl" hidden>
        <div class="drawer-head"><span class="item-title" id="conv-drawer-ttl">Conversaciones</span>${btn("Nueva conversación", { variant: "glass", size: "sm", icon: "plus", attrs: "data-new" })}</div>
        <div class="conv-scroll">${S.chat.convs.map((c) => `<div class="conv-row"><button type="button" class="conv" data-conv="${esc(c.id)}" aria-current="${c.id === conv.id}"><span class="ttl">${esc(c.title)}</span><span class="when">${esc(relTime(c.updatedAt))} · ${c.count} mensajes</span></button>${btn("Eliminar conversación", { variant: "ghost", size: "sm", icon: "trash", iconOnly: true, attrs: `data-del-conv="${esc(c.id)}"` })}</div>`).join("")}</div>
        <p class="help drawer-foot">Esc cierra. Ctrl+K la abre desde cualquier lado.</p>
      </div>
      <div class="chat-top"><h1 class="chat-h1"><button type="button" class="conv-switch" data-open-drawer aria-haspopup="dialog" aria-expanded="false" aria-controls="conv-drawer" aria-keyshortcuts="Control+K" title="Conversaciones (Ctrl+K)">${icon("list", 18)}<span class="ttl">${esc(conv.title)}</span>${icon("chevron-down", 16)}</button></h1>${segmented("provider", PROVIDERS, prov, "Proveedor del chat", "sm")}${btn("Eliminar conversación", { variant: "ghost", size: "sm", icon: "trash", iconOnly: true, attrs: `data-del-conv="${esc(conv.id)}"` })}${btn("Nueva conversación", { variant: "glass", size: "sm", icon: "plus", iconOnly: true, attrs: "data-new" })}</div>
      <div class="msgs-wrap"><div class="msgs" id="msgs" aria-live="polite" data-conv-id="${esc(conv.id)}" data-count="${conv.messages.length}">${conv.messages.length ? conv.messages.map(msgHtml).join("") : chatEmpty()}</div>
        <button type="button" class="jump-last" id="jump-last" aria-label="Ir a lo último" hidden>${icon("chevron-down", 16)}<span>Ir a lo último</span><span class="jump-count"></span></button></div>
      <div class="att-tray" id="att-tray" role="list" aria-label="Imágenes para mandar"${S.chat.att.length ? "" : " hidden"}>${trayHtml()}</div>
      <form class="composer" id="composer"><label class="sr-only" for="ta">Mensaje para el asistente</label>
        <input type="file" id="att-input" accept="${ATT_TYPES.join(",")}" multiple hidden>
        ${btn("Adjuntar imagen", { variant: "ghost", icon: "clip", iconOnly: true, attrs: `data-attach${S.chat.streaming ? " disabled" : ""}` })}
        <div class="ta-wrap"><div class="ghost" aria-hidden="true"><span class="ghost-typed"></span><span class="ghost-rest"></span></div>
        <textarea id="ta" rows="1" aria-describedby="ta-hint" placeholder="${currentSuggestions().length ? "" : "Escribile al asistente. Enter manda, Shift+Enter baja de línea."}" ${S.chat.streaming ? "disabled" : ""}></textarea></div>
        <span id="ta-hint" class="sr-only">${currentSuggestions().length ? "Tab completa la respuesta sugerida; Escape la descarta." : ""}</span>
        ${S.chat.streaming ? btn("Detener", { variant: "danger", icon: "stop", attrs: "data-stop" }) : `<button type="submit" class="lg-btn lg-btn-primary">${icon("send")}<span>Enviar</span></button>`}
      </form></section></div>`;
  requestAnimationFrame(() => placeThumbs(main));
  bindSegmented(main, "provider", async (v) => {
    try { S.settings = await api("PUT", "/api/settings", { provider: v }); S.status.settings = S.settings; toast(v === "claude" ? "Proveedor: Claude Code" : "Proveedor: alternativo", "info"); }
    catch (err) { toast(err.message, "danger"); }
  });
  const msgs = $("#msgs");
  const plan = chatScrollPlan(chatPrev, { convId: conv.id, count: conv.messages.length, force: S.chat.forceBottom });
  S.chat.forceBottom = false; chatPrev = null;
  if (plan.bottom) { msgs.scrollTop = msgs.scrollHeight; setJump(false); }
  else { msgs.scrollTop = plan.top; S.chat.unseen = (S.chat.unseen || 0) + plan.added; setJump(true); }
  msgs.addEventListener("scroll", () => { if (!$("#jump-last").hidden && isNearBottom(msgs)) setJump(false); }, { passive: true });
  $("#jump-last").addEventListener("click", jumpToLast);
  const ta = $("#ta");
  const grow = () => { ta.style.height = "auto"; ta.style.height = Math.min(220, ta.scrollHeight) + "px"; };
  ta.value = drafts.get(conv.id);
  if (ta.value) grow();
  const paintGhost = () => {
    const sugs = currentSuggestions();
    const rest = S.chat.sugOff || S.chat.streaming ? "" : ghostFor(ta.value, sugs[0]);
    $(".ghost-typed", main).textContent = rest ? ta.value : "";
    $(".ghost-rest", main).textContent = rest;
  };
  ta.addEventListener("input", () => { drafts.set(conv.id, ta.value); grow(); paintGhost(); });
  ta.addEventListener("keydown", (e) => {
    if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); $("#composer").requestSubmit(); return; }
    if (e.key === "Tab" && !e.shiftKey && !S.chat.sugOff) {
      const r = tabComplete(ta.value, currentSuggestions());
      if (r) { e.preventDefault(); ta.value = r.value; drafts.set(conv.id, ta.value); grow(); paintGhost(); }
      return;
    }
    if (e.key === "Escape" && currentSuggestions().length && !S.chat.sugOff) { S.chat.sugOff = true; paintGhost(); }
  });
  paintGhost();
  $("#composer").addEventListener("submit", (e) => { e.preventDefault(); submitComposer(ta); });
  // Imágenes: pegar (Ctrl+V), arrastrar sobre la conversación o el clip.
  ta.addEventListener("paste", (e) => {
    const cd = e.clipboardData;
    // Si también trae texto (Excel, Word) se pega el texto: la imagen ahí es una vista previa, no lo que se quiere mandar.
    if (!cd || !cd.files.length || cd.getData("text/plain")) return;
    e.preventDefault();
    addAttachments(cd.files);
  });
  $("#att-input").addEventListener("change", (e) => { addAttachments(e.target.files); e.target.value = ""; });
  const sec = $(".chat-main", main);
  let depth = 0;
  const hasFiles = (e) => e.dataTransfer && [...e.dataTransfer.types].includes("Files");
  sec.addEventListener("dragenter", (e) => { if (!hasFiles(e) || S.chat.streaming) return; e.preventDefault(); depth++; sec.dataset.drop = ""; });
  sec.addEventListener("dragover", (e) => { if (!hasFiles(e) || S.chat.streaming) return; e.preventDefault(); e.dataTransfer.dropEffect = "copy"; });
  sec.addEventListener("dragleave", () => { if (depth && --depth === 0) delete sec.dataset.drop; });
  sec.addEventListener("drop", (e) => {
    if (!hasFiles(e)) return;
    e.preventDefault(); depth = 0; delete sec.dataset.drop;
    if (!S.chat.streaming) addAttachments(e.dataTransfer.files);
  });
  main.onclick = (e) => {
    if (e.target.closest("[data-open-drawer]")) return toggleDrawer(true);
    if (e.target.closest("[data-close-drawer]")) return toggleDrawer(false);
    return chatClick(e);
  };
  if (!S.chat.streaming) {
    ta.focus();
    const end = ta.value.length;
    ta.setSelectionRange(caret ? Math.min(caret[0], end) : end, caret ? Math.min(caret[1], end) : end);
  }
  if (S.chat.openDrawer) { S.chat.openDrawer = false; toggleDrawer(true); }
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
async function submitComposer(ta) {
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
  sendMsg(t, atts);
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
/** Cajón de conversaciones: se abre desde el título o con Ctrl+K; se cierra al elegir una, con Esc o tocando afuera. */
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
function provLabel(m) { return m.provider === "local" ? "Respuesta local" : m.provider === "openai" ? (m.fallback ? "Alternativo (fallback)" : "Alternativo") : "Claude Code"; }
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
  return `<div class="msg" data-role="assistant" data-id="${esc(m.id)}"><div class="bubble md">${m.content ? renderMarkdown(stripActionBlocks(m.content)) : ""}</div>${actionChips(m)}${alert}<div class="meta">${icon("sparkle", 14)}${esc(provLabel(m))}${m.quick ? ' <span class="msg-tag">consulta rápida</span>' : ""} · ${esc(relTime(m.ts))}${m.status === "cancelled" ? " · detenido" : ""}${m.content ? `<button type="button" class="copy-msg" data-copy-msg="${esc(m.id)}" aria-label="Copiar la respuesta completa">${icon("copy", 14)}<span>Copiar respuesta</span></button>` : ""}</div></div>`;
}
async function chatClick(e) {
  const cb = e.target.closest("[data-copy-code]");
  if (cb) {
    const msgEl = cb.closest("[data-id]");
    const m = msgEl && S.chat.conv.messages.find((x) => x.id === msgEl.dataset.id);
    const text = m ? codeBlocks(m.content)[+cb.dataset.copyCode] : cb.parentElement.querySelector("code").textContent;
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
    return render();
  }
  const cv = e.target.closest("[data-conv]");
  if (cv) {
    if (S.chat.streaming) return;
    S.chat.conv = await api("GET", `/api/chat/${cv.dataset.conv}`); setActiveConv(cv.dataset.conv); S.chat.forceBottom = true;
    return render();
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
      render(); renderSidebar();
    } catch (err) { toast(err.message, "danger"); }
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
      render();
      toast(`Conversación eliminada`, "success", { label: "Deshacer", ms: 8000, onClick: async () => {
        try {
          await api("POST", `/api/chat/${id}/restore`);
          S.chat.convs.unshift(meta);
          S.chat.conv = await api("GET", `/api/chat/${id}`); setActiveConv(id); S.chat.forceBottom = true;
          render(); toast("Conversación recuperada", "info");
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
/** Abre el chat y le pide algo al asistente (lo usan las Novedades). */
function askInChat(text) {
  S.chat.pending = text;
  if (S.route === "chat") render(); else location.hash = "#/chat";
}
async function sendMsg(text, atts = []) {
  const conv = S.chat.conv;
  S.chat.streaming = true;
  const tmpUser = { role: "user", content: text, ts: new Date().toISOString() };
  if (atts.length) tmpUser.attachments = atts.map((a) => ({ name: a.name, path: a.path, mime: a.mime, size: a.size }));
  conv.messages.push(tmpUser);
  S.chat.forceBottom = true; // lo que mandás vos siempre te lleva al fondo
  render();
  const msgs = $("#msgs");
  const live = document.createElement("div");
  live.className = "msg"; live.dataset.role = "assistant";
  live.innerHTML = `<div class="bubble md"></div><div class="thinking"><span class="lg-spinner" aria-hidden="true"></span><span class="shimmer">Pensando</span></div>`;
  msgs.appendChild(live); msgs.scrollTop = msgs.scrollHeight;
  const bubble = $(".bubble", live), thinking = $(".thinking", live);
  let text2 = "", raf = 0;
  const paint = () => { raf = 0; bubble.innerHTML = renderMarkdown(stripActionBlocks(text2)) + '<span class="caret" aria-hidden="true"></span>'; if (isNearBottom(msgs)) msgs.scrollTop = msgs.scrollHeight; else if (msgs.isConnected) setJump(true); };
  const setThinking = (t) => { thinking.style.display = ""; $(".shimmer", thinking).textContent = t; };
  let final = null;
  try {
    const res = await fetch(`/api/chat/${conv.id}/send`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(atts.length ? { text, attachments: atts.map((a) => a.name) } : { text }) });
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
        else if (ev.type === "fallback") { setThinking("Claude se quedó sin uso: sigo con el proveedor alternativo"); toast("Claude se quedó sin uso. Sigo con el proveedor alternativo.", "info"); text2 = ""; }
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
  if (final && final.actions && final.actions.length) { await loadAll().catch(() => {}); renderSidebar(); }
  if (S.route === "chat") render();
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

// ---------- vista: Ajustes ----------
const WD = [["L", 1, "lunes"], ["M", 2, "martes"], ["X", 3, "miércoles"], ["J", 4, "jueves"], ["V", 5, "viernes"], ["S", 6, "sábado"], ["D", 0, "domingo"]];
function renderAjustes(main) {
  const s = S.settings, st = S.status;
  const sw = (key, on, label, help) => `<div class="setting"><div class="txt"><span class="ttl" id="lbl-${key}">${label}</span><p>${help}</p></div><button type="button" class="switch" role="switch" aria-checked="${on}" aria-labelledby="lbl-${key}" data-switch="${key}"></button></div>`;
  const field = (id, label, value, { type = "text", help = "", placeholder = "", mono = false, attrs = "" } = {}) => `<div class="lg-field"><label class="lg-field-label" for="${id}">${label}</label><input id="${id}" class="lg-input" type="${type}" value="${esc(value ?? "")}" placeholder="${esc(placeholder)}"${mono ? " data-mono" : ""} ${attrs}>${help ? `<div class="lg-field-help">${help}</div>` : ""}</div>`;
  const jobRow = (k, label) => {
    const j = st.jobs[k], r = j.lastResult;
    return `<div class="sync-row"><div><p class="item-title">${label}</p><p class="item-meta">${j.running ? "Sincronizando ahora" : r ? (r.ok ? `Bien ${relTime(r.at)}${r.count != null ? `, ${r.count} ${k === "calendar" ? (r.count === 1 ? "evento" : "eventos") : (r.count === 1 ? "mención" : "menciones")}` : ""}` : `Falló ${relTime(r.at)}: ${esc(r.error)}`) : "Nunca"}. Automático una vez por día: al arrancar o desde las 08:00${k === "calendar" ? ", y otra vez si llega un aviso de Teams u Outlook sobre una reunión" : ""}.</p></div>
      ${btn(j.running ? "Sincronizando" : "Sincronizar", { variant: "glass", size: "sm", icon: "refresh", busy: j.running, attrs: `data-sync="${k}"` })}</div>`;
  };
  main.innerHTML = pageHeader({ eyebrow: S.profile.appName, title: "Ajustes", desc: "Los cambios se guardan solos." }) + `<div class="cols"><div class="stack enter">
    ${panel({ title: "Asistente", body: `<div class="form">
      ${sw("active", s.active, "Asistente activo", "Apagalo para vacaciones o un día libre: no corre ningún sync, ni el arranque de las 8:00, ni la pregunta de cierre.")}
      <hr class="divider">
      <div class="inline">${field("vac", "De vacaciones hasta", s.vacationUntil || "", { type: "date", help: "Inclusive. Hasta esa fecha no corre nada automático." })}${s.vacationUntil ? btn("Quitar fecha", { variant: "ghost", size: "sm", icon: "x", attrs: "data-clear-vac" }) : ""}</div>
      <div class="lg-field"><span class="lg-field-label" id="lbl-days">Días hábiles</span><div class="days" role="group" aria-labelledby="lbl-days">${WD.map(([l, n, name]) => `<button type="button" class="chip-btn" data-wd="${n}" aria-pressed="${s.workdays.includes(n)}" aria-label="${name}">${l}</button>`).join("")}</div></div>
      ${field("close", "Hora de cierre", s.closeTime, { type: "time", help: "A esa hora te pregunta si cerramos todo." })}
      ${field("prepLead", "Anticipación de preparación (minutos)", s.prepLeadMinutes, { type: "number", help: "Los items del plan ligados a una reunión te avisan esto antes. Cada item puede tener la suya.", attrs: 'min="0" max="1440" step="5"' })}
      ${sw("widget", s.widget, "Widget de escritorio", "Ícono flotante siempre al frente que te avisa y te deja responderle al asistente sin abrir la app.")}
      ${sw("widgetSound", s.widgetSound !== false, "Sonido del widget", "Un sonido propio cuando llega un aviso: fuerte para el agente, Teams importante y el cierre; suave para reuniones. Si no lo abrís, se repite a los 5 min (máximo 2 veces). Clic derecho en el ícono: \"Silenciar 1 h\".")}
      ${sw("liveChat", s.liveChat !== false, "Proceso vivo del chat", "La conversación activa queda abierta en Claude: las sesiones le contestan por SendMessage y el asistente las procesa solo, aunque no le escribas.")}
      ${field("wakeMax", "Tope de despertares automáticos por día", s.autoWakeDailyMax ?? 15, { type: "number", help: "Cada respuesta de una sesión que el asistente procesa solo gasta Claude. Pasado el tope se cierra y las respuestas caen al buzón, sin gastar. 0 lo apaga.", attrs: 'min="0" max="200" step="1"' })}
      <div class="lg-field"><span class="lg-field-label">Burbuja para avisos de Teams</span>${segmented("teamsBubble", [{ value: "importantes", label: "Solo importantes" }, { value: "ninguno", label: "Ninguno" }], s.teamsBubble || "importantes", "Burbuja para avisos de Teams")}<div class="lg-field-help">Lo que no es importante queda plegado en Novedades: sin burbuja, sin punto en el ícono y sin gastar Claude.</div></div>
      <div class="item-actions">${btn("Probar el aviso de cierre", { variant: "glass", size: "sm", icon: "clock", attrs: "data-test-closing" })}</div>
    </div>` })}
    ${panel({ title: "Sincronización", subtitle: "Outlook y Teams, leídos por Claude Code con los MCP de Microsoft 365.", body: `<div class="form">${jobRow("calendar", "Calendario")}<hr class="divider">${jobRow("inbox", "Menciones en Teams")}<hr class="divider">
      ${field("syncModel", "Modelo para los syncs", s.syncModel, { mono: true, placeholder: "sonnet", help: "Vacío usa el modelo por defecto de Claude Code. Sonnet alcanza y gasta menos." })}</div>` })}
  </div><div class="stack enter">
    ${panel({ title: "Chat", body: `<div class="form">
      <div class="lg-field"><span class="lg-field-label">Proveedor</span>${segmented("prov", PROVIDERS, s.provider, "Proveedor del chat")}</div>
      ${sw("autoFallback", s.autoFallback, "Fallback automático", "Si Claude Code se queda sin uso, reintento la misma pregunta con el proveedor alternativo.")}
      ${field("claudeModel", "Modelo de Claude Code", s.claudeModel, { mono: true, placeholder: "por defecto", help: "Vacío usa el de tu configuración. Ejemplos: opus, sonnet." })}
      <hr class="divider"><p class="item-title" style="margin:0">Proveedor alternativo (API compatible con OpenAI)</p>
      ${field("baseUrl", "Base URL", s.openai.baseUrl, { mono: true, placeholder: "http://localhost:11434/v1" })}
      ${field("model", "Modelo", s.openai.model, { mono: true, placeholder: "llama3.1" })}
      ${field("apiKeyEnv", "Variable de entorno con la API key", s.openai.apiKeyEnv, { mono: true, placeholder: "OPENROUTER_API_KEY", help: "El nombre, no la clave. Vacío para Ollama. Ejemplos en el LEEME: Ollama, OpenRouter, OpenAI." })}
    </div>` })}
    ${panel({ title: "Uso de Claude", subtitle: "Del último aviso de uso que mandó Claude Code al correr el chat o un sync.", body: `<div data-usage-slot="full">${usageMeter(false)}</div>` })}
    ${panel({ title: "Apariencia", body: `<div class="form"><div class="lg-field"><span class="lg-field-label">Tema</span>${segmented("theme", [{ value: "dark", label: "Noche" }, { value: "light", label: "Niebla" }], s.theme, "Tema")}</div></div>` })}
    ${panel({ title: "Qué te avisa", subtitle: "Directos, menciones y reuniones avisan siempre. Además, estas personas y estos grupos.", body: `<div class="form">
      <div class="lg-field"><span class="lg-field-label" id="lbl-people">Personas importantes</span><p class="help">Un mensaje suyo avisa en cualquier grupo. Coincide por nombre, sin mayúsculas ni tildes.</p>
      <div class="chips" role="list" aria-labelledby="lbl-people">${(s.importantPeople || []).map((p) => `<span class="lg-chip grp" data-tone="brand" role="listitem">${icon("user", 14)}${esc(p)}<button type="button" class="grp-x" data-person-del="${esc(p)}" aria-label="Quitar ${esc(p)}">${icon("x", 14)}</button></span>`).join("") || '<span class="help">Sin personas.</span>'}</div></div>
      <form class="inline" id="person-form"><div class="lg-field"><label class="lg-field-label" for="person-new">Agregar persona</label><input id="person-new" class="lg-input" type="text" maxlength="120" placeholder="Nombre como aparece en Teams"></div>${btn("Agregar", { variant: "glass", icon: "plus", attrs: "data-person-add" })}</form>
      <hr class="divider">
      <div class="lg-field"><span class="lg-field-label" id="lbl-groups">Grupos importantes</span><p class="help">Avisan aunque no te mencionen. "Exacta": el nombre del chat igual (sin mayúsculas). "Contiene": cualquier chat que lo incluya.</p>
      <div class="chips" role="list" aria-labelledby="lbl-groups">${(s.importantGroups || []).map((g) => `<span class="lg-chip grp" data-tone="brand" role="listitem">${esc(g.name)}<button type="button" class="grp-mode" data-group-mode="${esc(g.name)}" title="Cambiar a ${g.match === "contiene" ? "exacta" : "contiene"}">${g.match === "contiene" ? "contiene" : "exacta"}</button><button type="button" class="grp-x" data-group-del="${esc(g.name)}" aria-label="Quitar ${esc(g.name)}">${icon("x", 14)}</button></span>`).join("") || '<span class="help">Sin grupos.</span>'}</div></div>
      <form class="inline" id="grp-form"><div class="lg-field"><label class="lg-field-label" for="grp-new">Agregar grupo</label><input id="grp-new" class="lg-input" type="text" maxlength="120" placeholder="Nombre del chat"></div>${btn("Agregar", { variant: "glass", icon: "plus", attrs: "data-group-add" })}</form>
      <hr class="divider">
      ${field("fullMax", "Tope diario para leer mensajes completos", s.fullReadDailyMax, { type: "number", help: "Cuando un aviso importante viene recortado, el asistente hace UNA lectura por Teams. 0 las apaga.", attrs: 'min="0" max="200" step="1"' })}
      <p class="help">Hoy: ${S.novedades && S.novedades.fullReads && S.novedades.fullReads.date === T.localDateKey() ? S.novedades.fullReads.count : 0} lecturas completas.</p>
    </div>` })}
    ${panel({ title: "Novedades", subtitle: "Notificaciones de Teams y Outlook que llegan a Windows", body: (() => {
      const w = (S.novedades && S.novedades.watcher) || {};
      return `<p class="help">${w.available ? `Vigilando desde ${esc(relTime(w.startedAt))}: ${w.checks} chequeos locales, ${w.found} notificaciones nuevas. Cero tokens mientras no llega nada.` : `No disponible${w.error ? ": " + esc(w.error) : ""}.`} Solo se guardan las de Teams y Outlook; un aviso de reunión dispara un sync del calendario.</p>`;
    })() })}
    ${panel({ title: "Acerca de", body: `<p class="help">Versión ${esc(st.version)}. Server en <code>http://127.0.0.1:4521</code>, encendido ${esc(relTime(st.startedAt))}. Claude Code ${st.claudeBin ? "encontrado" : "<strong>no encontrado</strong>"}. Datos en <code>asistente/data</code>.</p>` })}
  </div></div>`;
  requestAnimationFrame(() => placeThumbs(main));
  bindSegmented(main, "prov", (v) => save({ provider: v }));
  bindSegmented(main, "teamsBubble", (v) => save({ teamsBubble: v }));
  bindSegmented(main, "theme", (v) => { applyTheme(v); renderSidebar(); save({ theme: v }); });
  const onChange = (id, fn) => { const el = $("#" + id, main); el.addEventListener("change", () => fn(el.value)); };
  onChange("vac", (v) => save({ vacationUntil: v || null }, true));
  onChange("close", (v) => v && save({ closeTime: v }));
  onChange("syncModel", (v) => save({ syncModel: v }));
  onChange("claudeModel", (v) => save({ claudeModel: v }));
  onChange("baseUrl", (v) => save({ openai: { baseUrl: v } }));
  onChange("model", (v) => save({ openai: { model: v } }));
  onChange("apiKeyEnv", (v) => save({ openai: { apiKeyEnv: v } }));
  onChange("fullMax", (v) => v !== "" && save({ fullReadDailyMax: Number(v) }));
  onChange("prepLead", (v) => v !== "" && save({ prepLeadMinutes: Number(v) }));
  onChange("wakeMax", (v) => v !== "" && save({ autoWakeDailyMax: Number(v) }));
  const gf = $("#grp-form", main);
  if (gf) gf.addEventListener("submit", (e) => { e.preventDefault(); const v = $("#grp-new", main).value.trim(); if (v) save({ importantGroups: [...(S.settings.importantGroups || []), { name: v, match: "exacta" }] }, true); });
  const pf = $("#person-form", main);
  if (pf) pf.addEventListener("submit", (e) => { e.preventDefault(); const v = $("#person-new", main).value.trim(); if (v) save({ importantPeople: [...(S.settings.importantPeople || []), v] }, true); });
  main.onclick = ajClick;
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
  const sw = e.target.closest("[data-switch]");
  if (sw) { const on = sw.getAttribute("aria-checked") !== "true"; sw.setAttribute("aria-checked", String(on)); return save({ [sw.dataset.switch]: on }, true); }
  const wd = e.target.closest("[data-wd]");
  if (wd) {
    const n = +wd.dataset.wd, set = new Set(S.settings.workdays);
    if (set.has(n)) set.delete(n); else set.add(n);
    return save({ workdays: [...set] }, true);
  }
  if (e.target.closest("[data-clear-vac]")) return save({ vacationUntil: null }, true);
  const gd = e.target.closest("[data-group-del]");
  if (gd) return save({ importantGroups: (S.settings.importantGroups || []).filter((g) => g.name !== gd.dataset.groupDel) }, true);
  const gm = e.target.closest("[data-group-mode]");
  if (gm) return save({ importantGroups: (S.settings.importantGroups || []).map((g) => (g.name === gm.dataset.groupMode ? { ...g, match: g.match === "contiene" ? "exacta" : "contiene" } : g)) }, true);
  const pd = e.target.closest("[data-person-del]");
  if (pd) return save({ importantPeople: (S.settings.importantPeople || []).filter((p) => p !== pd.dataset.personDel) }, true);
  if (e.target.closest("[data-person-add]")) { const pf = $("#person-form"); if (pf) pf.requestSubmit(); return; }
  if (e.target.closest("[data-group-add]")) { const gf = $("#grp-form"); if (gf) gf.requestSubmit(); return; }
  const sy = e.target.closest("[data-sync]");
  if (sy) return startSync(sy.dataset.sync);
  if (e.target.closest("[data-test-closing]")) { try { await api("POST", "/api/closing/test"); } catch (err) { toast(err.message, "danger"); } }
}

// ---------- cierre del día ----------
function openClosing(test = false) {
  if (S.closingOpen || S.off) return;
  S.closingOpen = true;
  const t = (S.settings && S.settings.closeTime) || "18:00";
  const d = openDialog({
    title: `Son las ${t}. ¿Cerramos todo?`, icon: "clock", wide: true,
    description: "<strong>Cerrar todo</strong> apaga el asistente por hoy: corta los trabajos automáticos y apaga el server. <strong>No cierra</strong> otras sesiones de Claude ni otras apps." + (test ? "<br><br>Esto es una prueba: elegí cualquier opción menos Cerrar todo si querés que siga andando." : ""),
    actions: `${btn("Hoy trabajo tarde", { variant: "ghost", attrs: 'data-a="late"' })}${btn("Seguir 30 min", { variant: "glass", attrs: 'data-a="snooze"' })}${btn("Cerrar todo", { variant: "primary", icon: "power", attrs: 'data-a="close"' })}`,
    onClose: () => { S.closingOpen = false; },
  });
  d.el.addEventListener("click", async (e) => {
    const b = e.target.closest("[data-a]");
    if (!b) return;
    if (test && b.dataset.a !== "close") { d.close(); toast("Prueba hecha: no cambié nada.", "info"); return; }
    try {
      await api("POST", "/api/closing", { answer: b.dataset.a });
      d.close();
      if (b.dataset.a === "close") showOff();
      else toast(b.dataset.a === "snooze" ? "Te pregunto de nuevo en 30 min" : "Listo, hoy no te pregunto más", "info");
    } catch (err) { toast(err.message, "danger"); }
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
// El mismo botón, con el día cerrado: lo reabre (vuelven el widget y lo automático).
async function reopenToday() {
  try {
    await api("POST", "/api/closing", { answer: "reopen" });
    S.status = await api("GET", "/api/status");
    renderSidebar(); render();
    toast("Asistente reabierto", "info");
  } catch (err) { toast(err.message, "danger"); }
}
function showOff() {
  S.off = true;
  const el = document.createElement("div");
  el.className = "off";
  el.innerHTML = panel({ level: 3, body: empty("power", "Asistente apagado por hoy", `Corté los trabajos automáticos y apagué el server. Las otras sesiones de Claude y tus apps siguen como estaban. Para volver a abrirlo, usá el acceso directo ${esc(S.profile.appName)}.`) });
  document.body.appendChild(el);
}

// ---------- eventos del server ----------
function connectEvents() {
  const es = new EventSource("/api/events");
  es.onmessage = async (m) => {
    const ev = JSON.parse(m.data);
    if (ev.type === "closing") openClosing(Boolean(ev.test));
    else if (ev.type === "shutdown") { es.close(); if (!S.off) showOff(); }
    else if (ev.type === "usage") { S.usage = ev.usage; refreshUsage(); }
    else if (ev.type === "settings") { S.settings = ev.settings; applyTheme(ev.settings.theme); renderSidebar(); }
    else if (ev.type === "work-today") {
      // Lo marcó otra pestaña o el acceso directo "trabajo hoy".
      try { S.status = await api("GET", "/api/status"); } catch { /* sin cambios */ }
      renderSidebar();
      if (S.route === "hoy") render();
    }
    else if (ev.type === "novedad") {
      S.novedades = S.novedades || { items: [] };
      if (!S.novedades.items.some((n) => n.id === ev.item.id)) S.novedades.items.unshift(ev.item);
      // Toast y badge solo para lo importante.
      if (ev.item.important) toast(ev.item.kind === "calendar-change" ? ev.item.title : `${SRC_LABEL[ev.item.source] || "Aviso"}: ${ev.item.sender || ev.item.title}${ev.item.text || ev.item.body ? ": " + (ev.item.text || ev.item.body).slice(0, 80) : ""}`, "info");
      renderSidebar();
      if (S.route === "hoy") render();
    }
    else if (ev.type === "novedad-update") {
      try { S.novedades = await api("GET", "/api/novedades"); } catch { /* sin cambios */ }
      if (S.route === "hoy") render();
    }
    else if (ev.type === "chat-updated") {
      // Algo que se mandó desde el widget: se recarga la conversación que se está viendo.
      if ((ev.from === "widget" || ev.from === "agent") && !S.chat.streaming && S.chat.conv && S.chat.conv.id === ev.convId) {
        try { S.chat.conv = await api("GET", `/api/chat/${ev.convId}`); } catch { /* sin cambios */ }
        if (S.route === "chat") render();
      }
    }
    else if (ev.type === "teams") {
      if (S.novedades) S.novedades.teamsRunning = ev.running;
      if (S.route === "hoy") render();
    }
    else if (ev.type === "notes") {
      // Una nota de mejora nueva, cambiada o hecha (chat o deshacer, desde esta pestaña u otra).
      await loadNotes();
      if (!S.chat.streaming && S.route === "hoy") render();
    }
    else if (ev.type === "personal" || ev.type === "data-changed") {
      await loadAll().catch(() => {});
      renderSidebar();
      if (!S.chat.streaming && ["hoy", "calendario"].includes(S.route)) render();
    }
    else if (ev.type === "sync" && (ev.phase === "done" || ev.phase === "error" || ev.phase === "start")) {
      if (ev.phase === "done") toast(ev.kind === "calendar" ? `Calendario sincronizado: ${ev.result.count} eventos` : `Menciones sincronizadas: ${ev.result.count}`);
      if (ev.phase === "error") toast(`${ev.kind === "calendar" ? "Calendario" : "Menciones"}: ${ev.result.error}`, "danger");
      await loadAll().catch(() => {});
      if (!S.chat.streaming && ["hoy", "calendario", "ajustes"].includes(S.route)) render();
      renderSidebar();
    }
  };
}

// ---------- router ----------
const VIEWS = { hoy: renderHoy, calendario: renderCal, chat: renderChat, agentes: renderAgentes, ajustes: renderAjustes };
function render() {
  const old = $("#main");
  // El chat se mide antes de reemplazarlo: después ya no está en la página.
  const m = $("#msgs", old);
  chatPrev = m ? { top: m.scrollTop, near: isNearBottom(m), convId: m.dataset.convId, count: +m.dataset.count || 0 } : null;
  const main = old.cloneNode(false); // sin listeners viejos
  old.replaceWith(main);
  document.title = `${NAV.find((n) => n.to === S.route).label} · ${S.profile.appName}`;
  delete document.body.dataset.fit; // Chat y Calendario lo vuelven a poner: ocupan el alto de la ventana
  VIEWS[S.route](main);
}
function route() {
  const r = (location.hash.replace(/^#\/?/, "") || "chat").split("?")[0];
  const prev = S.route;
  S.route = VIEWS[r] ? r : "chat";
  renderSidebar();
  render();
  if (prev !== S.route) { window.scrollTo({ top: 0 }); $("#main").focus({ preventScroll: true }); }
}
window.addEventListener("hashchange", route);
// Atajos: Ctrl+B pliega o despliega el menú; Ctrl+K abre las conversaciones; Esc cierra el cajón.
document.addEventListener("keydown", (e) => {
  const k = e.key.toLowerCase();
  if ((e.ctrlKey || e.metaKey) && !e.altKey && !e.shiftKey && k === "b") { e.preventDefault(); toggleSide(); return; }
  if ((e.ctrlKey || e.metaKey) && !e.altKey && !e.shiftKey && k === "k") {
    e.preventDefault();
    if (S.route === "chat") toggleDrawer(true); else { S.chat.openDrawer = true; location.hash = "#/chat"; }
    return;
  }
  if (e.key === "Escape") { const d = document.getElementById("conv-drawer"); if (d && !d.hidden) { e.preventDefault(); toggleDrawer(false); } }
});
// "actualizado hace X min" del medidor de uso.
setInterval(() => { if (!document.hidden) refreshUsage(); }, 60000);
window.addEventListener("resize", () => { movePill(); placeThumbs(); if (S.route === "calendario") fitCalendar(false); });

// Reloj: la cuenta regresiva y la marca de ahora se refrescan solas.
setInterval(() => {
  if (S.off || S.chat.streaming || document.hidden) return;
  if (S.route === "hoy") { const y = window.scrollY; render(); window.scrollTo({ top: y }); }
}, 60000);
// La línea de la hora actual del calendario se mueve sola, como en Teams.
setInterval(() => { if (S.route === "calendario" && !document.hidden) tickNowLine(); }, 30000);
setInterval(async () => {
  if (S.off || document.hidden) return;
  if (S.route === "agentes" || S.route === "hoy") { await loadAgents(); if (S.route === "agentes") { const y = window.scrollY; render(); window.scrollTo({ top: y }); } }
}, 45000);

(async function boot() {
  try {
    await loadAll();
  } catch (e) {
    $("#main").innerHTML = panel({ body: empty("alert", "No me pude conectar con el server", esc(e.message) + `. Abrí el acceso directo ${esc(S.profile.appName)} para levantarlo.`) });
    return;
  }
  route();
  connectEvents();
})();
