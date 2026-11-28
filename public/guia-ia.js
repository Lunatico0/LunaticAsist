// Guía paso a paso para conectar una IA (Ajustes > Proveedores de IA). Se abre como diálogo desde
// "Agregar otra IA" y desde "¿Cómo consigo una clave?" de cada proveedor sin clave.
//
// No importa providers-ui.js: es providers-ui.js quien la monta y le pasa lo que necesita (deps), así no hay ciclo.
//   const G = mountGuia(deps);  G.open();            // empieza en "Elegir"
//                               G.open("groq");      // ya con Groq elegida, en el paso "Clave"
//
// Pasos: Elegir, Clave, Guardar, Probar, Respaldo. Si se elige "Otra" (personalizada) se suma "Lunatic" (los
// datos del servicio) ANTES de Guardar: la clave se guarda por proveedor y el proveedor tiene que existir.
// La clave pegada se lee del campo en el momento de guardar, va al server y se limpia: no queda en ningún
// estado, log ni localStorage, y no vuelve al DOM (solo "····" y los últimos 4, que manda el server).
//
// deps: { api, toast, btn, chip, esc, $, $$, openDialog, ajField, ajInput, localTime, probeResult, keyProblem,
//         known, list, settings, load, probe, addCustom, activate, setAutoFallback, onKeyChanged }
//   known                  los textos de los conocidos de providers-ui.js (nombre corto, costo, link)
//   list()                 la lista cargada de proveedores
//   probe(p)               POST /api/providers/:id/test; devuelve la respuesta cruda y la deja en la fila
//   addCustom(datos, id)   crea (o actualiza, si ya se creó) el proveedor propio; devuelve su id o null
//   activate(id)           lo deja prendido en la lista; true si se guardó
//   setAutoFallback(on)    PUT /api/settings { autoFallback }
//   onKeyChanged(id)       avisa que la clave cambió (la fila olvida su último Probar)

import { icon } from "./icons.js";

export const OTHER = "otra";
export const STEP_LABEL = { elegir: "Elegir", clave: "Clave", lunatic: "Lunatic", guardar: "Guardar", probar: "Probar", respaldo: "Respaldo" };

/** Pasos según lo elegido: el de datos solo existe para una IA propia, y va antes de guardar la clave. */
export function guideSteps(pick) {
  return pick === OTHER ? ["elegir", "clave", "lunatic", "guardar", "probar", "respaldo"] : ["elegir", "clave", "guardar", "probar", "respaldo"];
}

/** Estado inicial: con un proveedor ("¿Cómo consigo una clave?") salta a Clave; sin él empieza en Elegir. */
export function guideStart(providerId) {
  return providerId ? { pick: providerId, step: "clave" } : { pick: null, step: "elegir" };
}

/** Cuál recomendar según las respuestas; cae a la primera de la lista si la ideal no está. */
export function recommend({ work, priority }, ids) {
  const want = work === "yes" ? "groq" : priority === "long" ? "gemini" : priority === "easy" ? "openrouter" : "groq";
  return ids.includes(want) ? want : ids[0] || null;
}

export function recommendWhy({ work, priority }) {
  if (work === "yes") return "Le paso tus reuniones, mensajes y mails. Esta no entrena con tus datos por defecto. Si querés que nada salga de tu PC, elegí Otra y conectá una IA que corra en tu PC.";
  if (priority === "long") return "Le entra el día entero sin recortar. Ojo: en la capa gratis puede usar lo que mandás para entrenar.";
  if (priority === "easy") return "Una sola clave para muchas IA gratis, sin tarjeta.";
  return "Responde en menos de un segundo y su capa gratis alcanza de sobra para cubrir a Claude un rato.";
}

/** Textos de cada conocido. Nada técnico: ni URL, ni modelo, ni variable. train: true entrena, false no, null no se sabe. */
export const GUIDE_INFO = {
  groq: {
    short: "La más rápida", train: false, prefix: "gsk_", site: "console.groq.com/keys",
    pitch: "La más rápida para responder. Buena para cubrir a Claude cuando se queda sin uso.",
    free: "Plan gratis sin tarjeta, con límites por modelo por minuto y por día. Tus límites exactos están en la consola.",
    first: "Creá una cuenta en console.groq.com y generá una clave en API Keys.",
  },
  gemini: {
    short: "Contexto largo", train: true, prefix: "AIza", site: "aistudio.google.com",
    pitch: "Modelos Flash de Google con contexto largo: le entra el día entero sin recortar.",
    free: "Capa gratis con límites por minuto y por día que cambian según el modelo. Los ves en AI Studio, en la sección de límites.",
    first: "Entrá a aistudio.google.com con tu cuenta de Google y creá una API key.",
  },
  openrouter: {
    short: "Muchas IA gratis", train: true, prefix: "sk-or-", site: "openrouter.ai/keys",
    pitch: "Una sola clave para muchas IA. Las que terminan en :free no cuestan nada.",
    free: "Las gratis no piden tarjeta y tienen un tope de pedidos por minuto y por día. Se reinicia a medianoche UTC.",
    first: "Creá una cuenta en openrouter.ai y generá una clave en Keys.",
  },
  perplexity: {
    short: "Busca en internet", train: null, prefix: "pplx-", site: "perplexity.ai/settings/api",
    pitch: "Busca en internet y cita las fuentes. Sirve para pedidos que necesitan información de afuera.",
    free: "No tiene capa gratis: cobra por uso. Antes de probarla, cargá saldo en tu cuenta.",
    first: "Entrá a perplexity.ai con tu cuenta y creá una clave en la sección API.",
  },
};

const DATA_NOTE = {
  true: "Este proveedor puede usar lo que mandás para entrenar: no la uses con datos sensibles.",
  false: "No entrena con tus datos por defecto, pero tus mensajes sí salen de la PC.",
  null: "Tus mensajes salen de la PC. Revisá cómo trata tus datos antes de usarla con cosas del trabajo.",
};
export const dataNote = (train) => DATA_NOTE[train === true ? "true" : train === false ? "false" : "null"];

const TIPS = {
  nokey: "Volvé al paso Guardar y pegá la clave.",
  badkey: "Volvé al paso Guardar, borrá la clave y pegá una nueva. Fijate que esté entera.",
  nobalance: "Esta IA cobra por uso: cargá crédito en su página y probá de nuevo.",
  limit: "Llegaste al límite gratis. Esperá un rato o probá con otra IA.",
  error: "Revisá tu conexión. Si es una IA que corre en tu PC, fijate que esté prendida.",
};

/** Resultado de Probar para la guía: { text, tone, tip }. El texto es el de la fila (probeResult), salvo que la fila dice "arriba". */
export function testOutcome(r, name, localTime, probeResult) {
  const base = probeResult(r, name, localTime);
  const text = r.code === "nokey" ? "Falta la clave: volvé al paso Guardar y pegala." : base.text;
  return { text, tone: base.tone, tip: r.code === "ok" ? "" : TIPS[r.code] || TIPS.error };
}

export function mountGuia(deps) {
  const { api, toast, btn, chip, esc, $, openDialog, ajField, ajInput, localTime, probeResult, keyProblem } = deps;
  const known = deps.known || {};
  const list = () => (deps.list ? deps.list() : []);
  const settings = () => (deps.settings ? deps.settings() : null) || {};
  let S = null;   // estado de la guía abierta (nunca guarda la clave)

  const infoOf = (id) => GUIDE_INFO[id] || null;
  const candidates = () => list().map((p) => p.id);
  const recId = () => recommend({ work: S.work, priority: S.pr }, candidates());
  const pidOf = () => (S.pick === OTHER ? S.createdId : S.pick || recId());
  const cur = () => list().find((p) => p.id === pidOf()) || null;
  const nameOf = () => { const p = cur(); return p ? p.nombre : S.data.nombre.trim() || "tu IA"; };
  const steps = () => guideSteps(S.pick);
  const idxOf = () => Math.max(0, steps().indexOf(S.step));

  // ---------- pasos ----------
  function navHtml() {
    const ss = steps(), at = idxOf();
    return `<nav aria-label="Pasos de la guía"><ol class="gi-steps">${ss.map((id, n) => {
      const state = n === at ? "cur" : n < at ? "done" : "todo";
      return `<li><button type="button" class="gi-st" data-s="${state}" data-gi-go="${id}"${n === at ? ' aria-current="step"' : ""}${n > S.reached ? " disabled" : ""}><span class="gi-n" aria-hidden="true">${state === "done" ? icon("check", 12) : n + 1}</span>${esc(STEP_LABEL[id])}</button></li>`;
    }).join("")}</ol></nav>`;
  }

  const head = (title, help) => `<div><h3 class="gi-h" id="gi-title" tabindex="-1">${esc(title)}</h3>${help ? `<p class="help">${esc(help)}</p>` : ""}</div>`;
  const radio = (attr, value, on, label) => `<button type="button" class="gi-opt" role="radio" aria-checked="${on}" ${attr}="${value}">${esc(label)}</button>`;

  function elegirHtml() {
    const rec = recId(), sel = S.pick || rec;
    const ps = list();
    const recName = (ps.find((p) => p.id === rec) || {}).nombre || "";
    const cards = ps.map((p) => {
      const k = known[p.id], g = infoOf(p.id);
      return `<button type="button" class="gi-pc" aria-pressed="${sel === p.id}" data-gi-pick="${esc(p.id)}">
        ${p.id === rec ? '<span class="gi-badge">Recomendada</span>' : ""}
        <span class="strong">${esc(p.nombre)}</span>
        <span class="gi-chips">${k ? chip(k.cost[0], k.cost[1], { icon: "dot" }) : ""}${g && g.train === true ? chip("warning", "Entrena", { icon: "alert" }) : ""}</span>
        <span class="xs muted">${esc(g ? g.short : "La agregaste vos")}</span></button>`;
    }).join("");
    const other = `<button type="button" class="gi-pc" aria-pressed="${sel === OTHER}" data-gi-pick="${OTHER}">
        <span class="strong">Otra</span>
        <span class="gi-chips">${chip("neutral", "Personalizada", { icon: "dot" })}</span>
        <span class="xs muted">Una que no está en la lista, o una que corra en tu PC.</span></button>`;
    return `${head("¿Qué IA conviene para vos?", "Cuando Claude se queda sin uso, Lunatic sigue respondiendo con esta. No tiene herramientas: le paso tu día en el mensaje.")}
      <div class="gi-q"><span class="sm strong" id="gi-q1">¿La vas a usar con datos del trabajo?</span><div class="gi-seg" role="radiogroup" aria-labelledby="gi-q1">${radio("data-gi-work", "yes", S.work === "yes", "Sí")}${radio("data-gi-work", "no", S.work === "no", "No, solo pruebas")}</div></div>
      <div class="gi-q"><span class="sm strong" id="gi-q2">¿Qué te importa más?</span><div class="gi-seg" role="radiogroup" aria-labelledby="gi-q2">${radio("data-gi-pr", "fast", S.pr === "fast", "Que sea rápida")}${radio("data-gi-pr", "long", S.pr === "long", "Que entre todo mi día")}${radio("data-gi-pr", "easy", S.pr === "easy", "Lo más simple")}</div></div>
      ${recName ? `<div class="gi-rec" role="status">${icon("sparkle")}<div class="gi-rec-t"><span class="strong">Te recomiendo ${esc(recName)}</span><span class="sm muted">${esc(recommendWhy({ work: S.work, priority: S.pr }))}</span></div></div>` : ""}
      <div class="gi-grid" role="group" aria-label="IA disponibles">${cards}${other}</div>
      <p class="xs muted">Podés elegir otra aunque no sea la recomendada.</p>`;
  }

  function illustration(site, prefix) {
    return `<div class="gi-win" role="img" aria-label="Ilustración de la página de claves: 1, entrás a la sección de claves; 2, tocás Crear clave; 3, copiás la clave que aparece.">
      <div class="gi-win-bar" aria-hidden="true"><i></i><i></i><i></i><span class="gi-win-url">${esc(site)}</span></div>
      <div class="gi-win-body" aria-hidden="true">
        <span class="gi-callout" style="left:8px;top:8px">1</span>
        <div class="gi-win-title">API Keys</div>
        <div class="gi-fake-row"><span style="flex:1">Nombre</span><span style="width:110px">Clave</span><span style="width:52px">Creada</span></div>
        <div class="gi-fake-row gi-fake-new"><span style="flex:1">lunatic</span><span class="mono" style="width:110px">${esc(prefix)}••••3f9a</span><span style="width:52px">recién</span></div>
        <div class="gi-fake-act"><span class="gi-callout" style="right:-30px;top:5px">2</span><span class="gi-fake-btn">Crear clave<span class="gi-pulse"></span></span></div>
        <div class="gi-fake-note"><span class="gi-callout" style="right:-8px;top:-10px">3</span>Copiala ahora: después no se vuelve a mostrar entera.</div>
      </div></div>`;
  }

  function claveHtml() {
    const id = pidOf(), g = infoOf(id), k = known[id], name = nameOf();
    const generic = S.pick === OTHER || !g;
    const title = generic ? "Sacá tu clave en la página de tu proveedor" : `Sacá tu clave en ${name}`;
    const help = generic ? "Cada servicio tiene su página de claves. Si tu IA corre en tu PC, no hace falta clave: seguí al próximo paso." : g.pitch;
    const list3 = [generic ? "Entrá a la página de tu proveedor con tu cuenta." : g.first, "Buscá la sección de claves (API Keys) y tocá crear.", "Copiá la clave en el momento: después no se vuelve a ver entera."];
    const link = k && k.link ? `<a class="get" href="${esc(k.link)}" target="_blank" rel="noopener">Conseguir clave${icon("external", 14)}</a>` : "";
    return `${head(title, help)}
      <div class="gi-ill">${illustration(generic ? "tu-proveedor.com" : g.site, generic ? "" : g.prefix)}
        <div class="gi-col"><ol class="gi-olist">${list3.map((t) => `<li>${esc(t)}</li>`).join("")}</ol>${link}${g ? `<p class="xs muted">${esc(g.free)}</p>` : ""}</div></div>`;
  }

  function lunaticHtml() {
    const d = S.data;
    return `${head("Completá los datos en Lunatic", "Nombre, dirección del servicio y modelo. Los encontrás en la página de tu proveedor.")}
      <form id="gi-form" class="gi-form" novalidate>
        ${ajField("gi-nombre", "Nombre", ajInput("gi-nombre", d.nombre, { attrs: 'maxlength="60" required' }))}
        ${ajField("gi-base", "Dirección del servicio (base URL)", ajInput("gi-base", d.baseUrl, { mono: true, placeholder: "https://api.ejemplo.com/v1" }))}
        ${ajField("gi-model", "Modelo", ajInput("gi-model", d.model, { mono: true }))}
      </form>
      <p class="xs muted">Los ejemplos de modelo cambian: copiá el nombre de la lista de tu proveedor.</p>`;
  }

  function guardarHtml() {
    const p = cur();
    if (!p) return `${head("Pegala en Proveedores de IA", "")}<p class="sm">Primero elegí una IA.</p>`;
    const st = p.status || {};
    const id = esc(p.id), name = esc(p.nombre);
    const showInput = !st.keySaved || S.replace;
    const saved = st.keySaved ? `<div class="gi-saved"><span class="chk">${icon("check", 16)}</span><span>Clave guardada <span class="mono">····${esc(st.keyLast4 || "")}</span></span>${showInput ? "" : btn("Cambiar", { variant: "ghost", size: "sm", attrs: "data-gi-replace" })}</div>` : "";
    const box = showInput ? `<div class="gi-keybox"><label class="strong" for="gi-key">${st.keySaved ? `Clave nueva de ${name}` : `Clave de ${name}`}</label>
        <div class="gi-key-row"><input type="password" id="gi-key" class="aj-in mono" autocomplete="off" spellcheck="false" placeholder="Pegá la clave acá" aria-describedby="gi-key-e" data-gi-key="${id}">${btn("Guardar", { variant: "primary", size: "sm", attrs: "data-gi-keysave" })}</div>
        <p class="field-err" id="gi-key-e" role="alert" hidden></p></div>` : "";
    return `${head("Pegala en Proveedores de IA", "Pegá la clave acá: Lunatic la guarda solo en esta PC y no la vuelve a mostrar. Es la misma caja que ves en Ajustes.")}
      ${saved}${box}
      <p class="xs muted">Si tu IA corre en tu PC y no usa clave, seguí al próximo paso.</p>`;
  }

  function probarHtml() {
    const p = cur(), t = S.test;
    const res = t === "run" ? `<div class="gi-res" role="status" aria-busy="true"><span class="sm">Llamando a ${esc(nameOf())}…</span><span class="gi-bar"><i></i></span></div>`
      : t ? `<div class="gi-res" role="status" data-tone="${t.tone}"><span class="strong">${esc(t.text)}</span>${t.tip ? `<span class="sm">${esc(t.tip)}</span>` : ""}</div>` : "";
    const custom = S.pick === OTHER;
    return `${head("Probá que responda", "Le mando un mensaje corto y mido cuánto tarda. No usa Claude.")}
      <div>${btn(t === "run" ? "Probando…" : t ? "Probar de nuevo" : "Probar conexión", { variant: "primary", attrs: `data-gi-test${t === "run" || !p ? " disabled" : ""}` })}</div>
      ${res}
      <div class="gi-res"><span class="strong sm">Si falla</span><ul class="gi-olist gi-small">
        <li><strong>Falta la clave o no anda:</strong> volvé al paso Guardar y pegá una nueva.</li>
        ${custom ? "<li><strong>No encuentra el modelo:</strong> volvé al paso Lunatic y copiá el nombre desde la lista de tu proveedor.</li>" : ""}
        <li><strong>No conecta:</strong> si es una IA de tu PC, fijate que esté prendida.</li>
        <li><strong>Límite gratis:</strong> esperá un rato o probá con otra IA.</li></ul></div>`;
  }

  function respaldoHtml() {
    const p = cur(), g = p ? infoOf(p.id) : null, st = (p && p.status) || {};
    const name = nameOf();
    const key = st.keySaved ? `Clave guardada ····${esc(st.keyLast4 || "")}` : st.keySource === "env" ? "Clave lista" : "Sin clave";
    const noKey = p && !st.keySaved && st.keySource !== "env";
    return `${head("Dejala como respaldo", `Con esto, si Claude se queda sin uso en medio de una respuesta, Lunatic sigue con ${name} y te avisa.`)}
      <div class="setting gi-set"><div><span class="strong" id="l-gi-af">Pasar sola a la siguiente</span><p>Si la que está respondiendo se queda sin uso, sigo con la siguiente de la lista sin preguntarte. Apagado, te pregunto antes.</p></div><button type="button" class="switch" role="switch" aria-checked="${S.af}" aria-labelledby="l-gi-af" data-gi-af></button></div>
      <div class="gi-res"><span class="strong sm">Resumen</span><span class="sm">${esc(name)} queda prendida en la lista de Ajustes.</span><span class="sm">${key}</span>
        ${noKey ? `<span class="sm gi-warn">Todavía no le guardaste la clave: sin ella no puede responder.</span>` : ""}
        <span class="xs muted">${esc(dataNote(g ? g.train : null))}</span></div>`;
  }

  const PANES = { elegir: elegirHtml, clave: claveHtml, lunatic: lunaticHtml, guardar: guardarHtml, probar: probarHtml, respaldo: respaldoHtml };

  // ---------- pintado ----------
  function render(focusSel) {
    const el = S.el;
    $("#gi-body", el).innerHTML = `${navHtml()}<div class="gi-pane">${PANES[S.step]()}</div>`;
    const ss = steps(), at = idxOf(), last = at === ss.length - 1;
    const count = $("#gi-count", el), back = $("[data-gi-back]", el), next = $("[data-gi-next]", el);
    count.textContent = `Paso ${at + 1} de ${ss.length}`;
    back.disabled = at === 0 || S.busy;
    next.disabled = S.busy;
    $("span", next).textContent = last ? "Terminar" : "Siguiente";
    const dlg = $(".lg-dialog", el);
    if (dlg) dlg.scrollTop = 0;
    const target = (focusSel && $(focusSel, el)) || $("#gi-title", el);
    if (target) target.focus();
  }

  function readData() {
    if (S.step !== "lunatic") return;
    const v = (id) => { const i = $(id, S.el); return i ? i.value : null; };
    const n = v("#gi-nombre"), b = v("#gi-base"), m = v("#gi-model");
    if (n !== null) S.data = { nombre: n, baseUrl: b ?? "", model: m ?? "" };
  }

  function goTo(id) {
    const ss = steps(), n = ss.indexOf(id);
    if (n < 0 || n > S.reached) return;
    readData();
    S.step = id;
    render();
  }

  async function submitData() {
    const err = $("#gi-nombre-e", S.el), input = $("#gi-nombre", S.el);
    readData();
    const msg = !S.data.nombre.trim() ? "Poné un nombre." : "";
    if (err) { err.hidden = !msg; err.textContent = msg; }
    if (input) input.setAttribute("aria-invalid", String(Boolean(msg)));
    if (msg) { if (input) input.focus(); return false; }
    S.busy = true; render("#gi-nombre");
    const id = await deps.addCustom({ nombre: S.data.nombre.trim(), baseUrl: S.data.baseUrl.trim(), model: S.data.model.trim() }, S.createdId);
    if (!S) return false;
    S.busy = false;
    if (!id) { render("#gi-nombre"); return false; }
    S.createdId = id;
    return true;
  }

  async function next() {
    if (S.busy) return;
    const ss = steps(), at = idxOf();
    if (S.step === "elegir" && !S.pick) { S.pick = recId(); S.reached = 0; }
    if (S.step === "lunatic" && !(await submitData())) return;
    if (at === ss.length - 1) return finish();
    const to = guideSteps(S.pick)[at + 1];
    S.step = to;
    S.reached = Math.max(S.reached, at + 1);
    render();
  }

  function back() {
    if (S.busy) return;
    readData();
    const at = idxOf();
    if (at > 0) { S.step = steps()[at - 1]; render(); }
  }

  async function saveKey() {
    const p = cur(), input = $("[data-gi-key]", S.el);
    if (!p || !input || S.busy) return;
    const err = $("#gi-key-e", S.el);
    const bad = keyProblem(input.value, p.nombre);
    input.setAttribute("aria-invalid", String(Boolean(bad)));
    if (err) { err.hidden = !bad; err.textContent = bad; }
    if (bad) { input.focus(); return; }
    const save = $("[data-gi-keysave]", S.el);
    if (save) save.disabled = true;
    try {
      await api("PUT", `/api/providers/${encodeURIComponent(p.id)}/key`, { key: input.value.trim() });
    } catch (e) {
      toast(e.message, "danger");
      if (save) save.disabled = false;
      return;
    }
    input.value = "";
    if (deps.onKeyChanged) deps.onKeyChanged(p.id);
    toast(`Clave de ${p.nombre} guardada`);
    S.replace = false;
    await deps.load();
    if (S) render("[data-gi-next]");
  }

  async function runTest() {
    const p = cur();
    if (!p || S.test === "run") return;
    S.test = "run"; render("[data-gi-test]");
    const r = await deps.probe(p);
    if (!S) return;
    S.test = testOutcome(r, p.nombre, localTime, probeResult);
    render("[data-gi-test]");
    deps.load();
  }

  async function finish() {
    const p = cur();
    if (!p) { S.close(); return; }
    S.busy = true; render();
    const mine = S;
    try {
      if (!p.activo && !(await deps.activate(p.id))) { if (S === mine) { S.busy = false; render(); } return; }
      if (mine.af !== Boolean(settings().autoFallback)) await deps.setAutoFallback(mine.af);
    } catch (e) {
      toast(e.message, "danger");
      if (S === mine) { S.busy = false; render(); }
      return;
    }
    toast(`${p.nombre} quedó como respaldo`);
    mine.close();
  }

  function onClick(e) {
    const t = (sel) => e.target.closest(sel);
    const go = t("[data-gi-go]");
    if (go) { goTo(go.dataset.giGo); return; }
    if (t("[data-gi-next]")) { next(); return; }
    if (t("[data-gi-back]")) { back(); return; }
    const w = t("[data-gi-work]");
    if (w) { S.work = w.dataset.giWork; S.pick = null; S.reached = 0; render(`[data-gi-work="${S.work}"]`); return; }
    const pr = t("[data-gi-pr]");
    if (pr) { S.pr = pr.dataset.giPr; S.pick = null; S.reached = 0; render(`[data-gi-pr="${S.pr}"]`); return; }
    const pk = t("[data-gi-pick]");
    if (pk) { S.pick = pk.dataset.giPick; S.reached = 0; render(`[data-gi-pick="${CSS.escape(S.pick)}"]`); return; }
    if (t("[data-gi-keysave]")) { saveKey(); return; }
    if (t("[data-gi-replace]")) { S.replace = true; render("#gi-key"); return; }
    if (t("[data-gi-test]")) { runTest(); return; }
    if (t("[data-gi-af]")) { S.af = !S.af; render("[data-gi-af]"); }
  }

  function onKey(e) {
    if (e.key !== "Enter") return;
    if (e.target.closest && e.target.closest("[data-gi-key]")) { e.preventDefault(); saveKey(); return; }
    if (e.target.closest && e.target.closest("#gi-form")) { e.preventDefault(); next(); }
  }

  /** Abre la guía. Con un id de proveedor, arranca en Clave con ese proveedor elegido. */
  function open(providerId) {
    const start = guideStart(providerId);
    S = { ...start, work: "no", pr: "fast", reached: start.step === "clave" ? 1 : 0, createdId: null, data: { nombre: "", baseUrl: "", model: "" }, af: true, replace: false, test: null, busy: false, el: null, close: () => {} };
    const mine = S;
    const d = openDialog({
      title: "Conectar una IA", icon: "sparkle", wide: true,
      body: `<div id="gi-body" class="gi-body"></div>`,
      actions: `<span class="xs muted" id="gi-count" aria-live="polite"></span><span class="grow"></span>${btn("Anterior", { variant: "ghost", attrs: "data-gi-back" })}${btn("Siguiente", { variant: "primary", attrs: "data-gi-next" })}`,
      onClose: () => { if (S === mine) S = null; },
    });
    mine.el = d.el;
    mine.close = d.close;
    const dlg = $(".lg-dialog", d.el);
    if (dlg) dlg.setAttribute("data-guia", "");
    d.el.addEventListener("click", onClick);
    d.el.addEventListener("keydown", onKey);
    render();
    // openDialog manda el foco al primer botón a los 40 ms: el foco de la guía va al título del paso.
    setTimeout(() => { if (S === mine) { const t = $("#gi-title", d.el); if (t) t.focus(); } }, 80);
  }

  return { open };
}
