import "./helpers/profile.mjs";
// 6.2 Vista a artifact: lo puro de lib/artifacts.mjs. El hash del HTML con sus recursos relativos,
// el pedido a la sesión dueña, el documento data/artifacts.json y el motor que decide cuándo
// publicar (bandera de cambios, tick de 2 minutos, pending con vencimiento, modo ahorro).
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import {
  artifactResources, artifactHash, artifactRequestText, validateArtifactsDoc, createArtifactSync,
  ARTIFACT_QUIET_MS, ARTIFACT_PENDING_TIMEOUT_MS, DEFAULT_SYNC_MODE,
} from "../lib/artifacts.mjs";

const URL1 = "https://claude.ai/artifact/abc123";

function tree() {
  const base = realpathSync.native(mkdtempSync(path.join(tmpdir(), "asis-art-")));
  const root = path.join(base, "root"), web = path.join(root, "web"), fuera = path.join(base, "fuera");
  mkdirSync(path.join(web, "img"), { recursive: true });
  mkdirSync(fuera);
  writeFileSync(path.join(web, "landing.html"), [
    "<!doctype html>",
    '<link rel="stylesheet" href="style.css?v=2">',
    '<link rel="stylesheet" href="https://cdn.example.com/x.css">',
    "<img src='img/logo.png' srcset=\"img/logo.png 1x, img/logo@2x.png 2x\">",
    '<img src="data:image/png;base64,AAAA">',
    '<script src="app.js"></script>',
    '<a href="otra.html">otra</a>',
    '<img src="../../fuera/secreto.png">',
    '<img src="/absoluta.png">',
    '<div style="background:url(img/fondo.png)"></div>',
    "<h1>Hola</h1>",
  ].join("\n"));
  writeFileSync(path.join(web, "style.css"), "h1 { color: green; background: url('img/tile.png'); }");
  writeFileSync(path.join(web, "app.js"), "console.log(1)");
  writeFileSync(path.join(web, "otra.html"), "<p>otra</p>");
  writeFileSync(path.join(web, "img", "logo.png"), "png1");
  writeFileSync(path.join(web, "img", "logo@2x.png"), "png2");
  writeFileSync(path.join(web, "img", "fondo.png"), "fondo");
  writeFileSync(path.join(web, "img", "tile.png"), "tile");
  writeFileSync(path.join(web, "notas.txt"), "no es recurso");
  writeFileSync(path.join(fuera, "secreto.png"), "secreto");
  return { base, root, web, fuera, landing: path.join(web, "landing.html") };
}

test("artifactResources: CSS, imágenes, scripts y url() relativos, también los del CSS; nada externo, absoluto ni fuera de la carpeta", () => {
  const t = tree();
  const r = artifactResources(t.landing, { roots: [t.root] });
  assert.deepEqual(r.resources.map((x) => x.rel), ["app.js", "img/fondo.png", "img/logo.png", "img/logo@2x.png", "img/tile.png", "style.css"]);
  for (const x of r.resources) assert.ok(path.isAbsolute(x.file));
  assert.equal(r.resources.find((x) => x.rel === "style.css").file.toLowerCase(), path.join(t.web, "style.css").toLowerCase());
  assert.ok(!r.resources.some((x) => /otra\.html|secreto|absoluta|cdn|data:/.test(x.rel)), "ni links a otras páginas ni externos ni de afuera");
});

test("artifactHash: cambia si cambia el CSS o una imagen, no si cambia un archivo que el HTML no usa", () => {
  const t = tree();
  const h1 = artifactHash(t.landing, { roots: [t.root] });
  assert.match(h1.hash, /^[0-9a-f]{64}$/);
  writeFileSync(path.join(t.web, "notas.txt"), "otra cosa");
  assert.equal(artifactHash(t.landing, { roots: [t.root] }).hash, h1.hash);
  writeFileSync(path.join(t.web, "style.css"), "h1 { color: red; }");
  const h2 = artifactHash(t.landing, { roots: [t.root] });
  assert.notEqual(h2.hash, h1.hash, "el CSS cambia el hash");
  writeFileSync(path.join(t.web, "img", "logo.png"), "png nueva");
  assert.notEqual(artifactHash(t.landing, { roots: [t.root] }).hash, h2.hash, "una imagen cambia el hash");
  assert.equal(artifactHash(path.join(t.web, "no-esta.html"), { roots: [t.root] }).hash, null);
});

test("artifactRequestText: ruta, recursos, url si existe, apagar el watch, nunca force, respuesta con artifact por el inbox", () => {
  const file = "C:\\ws\\demo\\web\\landing.html";
  const resources = [{ rel: "style.css", file: "C:\\ws\\demo\\web\\style.css" }, { rel: "img/logo.png", file: "C:\\ws\\demo\\web\\img\\logo.png" }];
  const first = artifactRequestText({ file, resources, url: null, convId: "c1" });
  assert.ok(first.includes(file));
  assert.ok(first.includes("style.css <- C:\\ws\\demo\\web\\style.css"));
  assert.ok(first.includes("img/logo.png <- C:\\ws\\demo\\web\\img\\logo.png"));
  assert.match(first, /sin url/);
  assert.match(first, /Artifact/);
  assert.match(first, /ArtifactComments/);
  assert.match(first, /"watch"/);
  assert.match(first, /on: false/);
  assert.match(first, /Nunca uses force/);
  assert.doesNotMatch(first, /force:\s*true/);
  assert.match(first, /"artifact"/);
  assert.match(first, /published/);
  assert.match(first, /conflict/);
  assert.match(first, /subagente implementer/i, "pide delegar la publicación en el subagente implementer");
  assert.match(first, /sonnet/i, "menciona el modelo del subagente implementer");
  assert.match(first, /publicala vos/i, "si no hay implementer con Artifact, que publique la sesión dueña");
  assert.match(first, /"inReplyTo": "c1"/);
  assert.match(first, /NO me contestes por SendMessage/, "el campo artifact solo llega por el inbox HTTP");
  assert.match(first, /files/);
  assert.doesNotMatch(first, /[\u2013\u2014]/);
  const again = artifactRequestText({ file, resources: [], url: URL1, convId: "c1" });
  assert.ok(again.includes(URL1));
  assert.doesNotMatch(again, /sin url/);
  assert.match(again, /ninguno/);
});

test("validateArtifactsDoc: descarta lo roto y completa los campos", () => {
  assert.deepEqual(validateArtifactsDoc(null), { version: 1, links: [] });
  assert.deepEqual(validateArtifactsDoc({ links: "x" }), { version: 1, links: [] });
  const d = validateArtifactsDoc({ links: [
    { path: "C:\\ws\\a.html", session: "demo-web" },
    { path: "relativa.html", session: "demo-web" },
    { path: "C:\\ws\\b.html" },
    { path: "C:\\ws\\c.html", session: "demo-web", url: "http://inseguro", mode: "raro", status: "x", pending: { at: "no" } },
    { path: "C:\\ws\\A.html", session: "repetida" },
  ] });
  assert.equal(d.links.length, 2);
  assert.equal(d.links[0].mode, DEFAULT_SYNC_MODE);
  assert.equal(d.links[0].dirty, false);
  assert.equal(d.links[0].pending, null);
  assert.equal(d.links[1].url, null);
  assert.equal(d.links[1].mode, DEFAULT_SYNC_MODE);
  assert.equal(d.links[1].status, null);
  assert.equal(d.links[1].pending, null);
});

/** El motor con todo inyectado: reloj, guardado, envío y sesión viva. */
async function harness({ alive = true } = {}) {
  const t = tree();
  const h = { t, clock: 1_000_000_000, saves: 0, sent: [], hashes: 0, alive, sendResult: { ok: true }, watchers: [], doc: null };
  h.sync = createArtifactSync({
    load: async () => h.doc,
    save: async (d) => { h.saves++; h.doc = JSON.parse(JSON.stringify(d)); },
    computeHash: (p) => { h.hashes++; return artifactHash(p, { roots: [t.root] }); },
    send: async ({ link, text }) => { h.sent.push({ path: link.path, session: link.session, text }); return h.sendResult; },
    ownerAlive: () => h.alive,
    now: () => h.clock,
    watch: (file, cb) => { const w = { file, cb, on: true }; h.watchers.push(w); return () => { w.on = false; }; },
  });
  await h.sync.init();
  h.link = () => h.sync.list().find((l) => l.path.toLowerCase() === t.landing.toLowerCase());
  h.fire = async () => { for (const w of h.watchers.filter((x) => x.on)) await w.cb(); };
  /** Primera publicación por el botón y respuesta "published" de la sesión. */
  h.published = async () => {
    const r = await h.sync.publish(t.landing, "demo-web");
    assert.equal(r.ok, true, r.reason);
    await r.sending;
    await h.sync.onReply({ from: "demo-web", text: "Publicado", artifact: { path: t.landing, url: URL1, status: "published", detail: null } });
    h.clock += 10 * 60 * 1000;
  };
  h.edit = async (css) => { writeFileSync(path.join(t.web, "style.css"), css); await h.fire(); };
  return h;
}

test("botón: la primera publicación manda el pedido a la sesión dueña y queda pending", async () => {
  const h = await harness();
  const r = await h.sync.publish(h.t.landing, "demo-web");
  assert.equal(r.ok, true);
  await r.sending;
  assert.equal(h.sent.length, 1);
  assert.equal(h.sent[0].session, "demo-web");
  assert.ok(h.sent[0].text.includes(h.t.landing));
  assert.match(h.sent[0].text, /sin url/);
  const l = h.link();
  assert.ok(l.pending && l.pending.hash);
  assert.equal(l.mode, DEFAULT_SYNC_MODE);
  assert.equal(h.doc.links.length, 1, "quedó guardado");
  assert.ok(h.watchers.some((w) => w.file.toLowerCase() === path.join(h.t.web, "style.css").toLowerCase()), "mira también el CSS");
  const again = await h.sync.publish(h.t.landing, "demo-web");
  assert.equal(again.ok, false);
  assert.equal(again.reason, "pending");
  assert.equal(h.sent.length, 1);
});

test("sin sesión dueña viva no se publica nada: estado sin sesión, y el botón reintenta", async () => {
  const h = await harness({ alive: false });
  const r = await h.sync.publish(h.t.landing, "demo-web");
  assert.equal(r.ok, false);
  assert.equal(r.reason, "no-session");
  assert.equal(h.sent.length, 0);
  assert.equal(h.link().status, "no-session");
  assert.equal(h.link().pending, null);
  h.alive = true;
  const again = await h.sync.publish(h.t.landing, "demo-web");
  assert.equal(again.ok, true);
  await again.sending;
  assert.equal(h.sent.length, 1);
});

test("respuesta published: guarda la url y el hash, limpia la bandera y el pending", async () => {
  const h = await harness();
  await h.published();
  const l = h.link();
  assert.equal(l.url, URL1);
  assert.equal(l.status, "published");
  assert.equal(l.pending, null);
  assert.equal(l.dirty, false);
  assert.equal(l.publishedHash, l.currentHash);
  assert.ok(l.lastPublishedAt);
  await h.edit("h1 { color: red; }");
  assert.equal(h.link().dirty, true);
  const r = await h.sync.syncNow(h.t.landing);
  await r.sending;
  await h.edit("h1 { color: blue; }");
  await h.sync.onReply({ from: "demo-web", text: "Publicado", artifact: { path: h.t.landing.toUpperCase(), url: URL1, status: "published" } });
  assert.equal(h.link().pending, null);
  assert.equal(h.link().dirty, true, "publicó lo de antes del último cambio: sigue sucio");
});

test("vigía: marca la bandera solo si cambió el hash", async () => {
  const h = await harness();
  await h.published();
  const saves = h.saves;
  await h.fire();
  assert.equal(h.link().dirty, false, "tocado sin cambiar el contenido");
  assert.equal(h.saves, saves, "sin cambio no escribe");
  await h.edit("h1 { color: red; }");
  assert.equal(h.link().dirty, true);
  assert.equal(h.link().lastChange, h.clock);
  await h.edit("h1 { color: green; background: url('img/tile.png'); }");
  assert.equal(h.link().dirty, false, "volvió a lo publicado");
});

test("inbox: files con una ruta enlazada marca la bandera; una ruta que no está enlazada no hace nada", async () => {
  const h = await harness();
  await h.published();
  writeFileSync(path.join(h.t.web, "style.css"), "h1 { color: blue; }");
  const saves = h.saves;
  await h.sync.onReply({ from: "demo-web", text: "Listo", files: [path.join(h.t.web, "otra.html")] });
  assert.equal(h.link().dirty, false);
  assert.equal(h.saves, saves);
  await h.sync.onReply({ from: "demo-web", text: "Listo", files: [h.t.landing.toLowerCase()] });
  assert.equal(h.link().dirty, true);
});

test("tick sin bandera no hace nada: ni hash, ni escritura, ni envío", async () => {
  const h = await harness();
  await h.published();
  const { saves, hashes } = h;
  const sent = h.sent.length;
  h.clock += 60 * 60 * 1000;
  const r = await h.sync.tick({ backgroundAllowed: true });
  assert.equal(h.saves, saves);
  assert.equal(h.hashes, hashes);
  assert.equal(h.sent.length, sent);
  assert.deepEqual(r.sent, []);
});

test("tick con bandera y cambio reciente espera; pasados 2 minutos sin cambios publica una vez y marca pending", async () => {
  const h = await harness();
  await h.published();
  await h.edit("h1 { color: red; }");
  h.clock += ARTIFACT_QUIET_MS - 1000;
  await h.sync.tick({ backgroundAllowed: true });
  assert.equal(h.sent.length, 1, "cambio reciente: espera");
  h.clock += 1000;
  const r = await h.sync.tick({ backgroundAllowed: true });
  await Promise.all(r.sending || []);
  assert.equal(h.sent.length, 2);
  assert.ok(h.sent[1].text.includes(URL1), "con la url guardada");
  assert.ok(h.link().pending);
  h.clock += ARTIFACT_QUIET_MS;
  await h.sync.tick({ backgroundAllowed: true });
  assert.equal(h.sent.length, 2, "con un pedido pendiente no manda otro");
});

test("conflicto: avisa y no reintenta solo; Sincronizar ahora sí manda", async () => {
  const h = await harness();
  await h.published();
  await h.edit("h1 { color: red; }");
  h.clock += ARTIFACT_QUIET_MS;
  await Promise.all((await h.sync.tick({ backgroundAllowed: true })).sending || []);
  assert.equal(h.sent.length, 2);
  await h.sync.onReply({ from: "demo-web", text: "Choca", artifact: { path: h.t.landing, url: URL1, status: "conflict", detail: "Hay una versión más nueva en claude.ai" } });
  assert.equal(h.link().status, "conflict");
  assert.equal(h.link().detail, "Hay una versión más nueva en claude.ai");
  assert.equal(h.link().pending, null);
  await h.edit("h1 { color: blue; }");
  h.clock += ARTIFACT_QUIET_MS * 3;
  await h.sync.tick({ backgroundAllowed: true });
  assert.equal(h.sent.length, 2, "no reintenta solo");
  const r = await h.sync.syncNow(h.t.landing);
  assert.equal(r.ok, true);
  await r.sending;
  assert.equal(h.sent.length, 3);
});

test("respuesta repetida (mismo texto que el inbox descarta): con onlyPending solo cierra un pedido en curso", async () => {
  const h = await harness();
  await h.published();
  await h.edit("h1 { color: red; }");
  const saves = h.saves;
  const reply = { from: "demo-web", text: "Publicado", artifact: { path: h.t.landing, url: URL1, status: "published" } };
  await h.sync.onReply(reply, { onlyPending: true });
  assert.equal(h.link().dirty, true, "sin pedido en curso no marca publicado lo que cambió después");
  assert.equal(h.saves, saves);
  const r = await h.sync.syncNow(h.t.landing);
  await r.sending;
  await h.sync.onReply(reply, { onlyPending: true });
  assert.equal(h.link().pending, null);
  assert.equal(h.link().dirty, false);
});

test("sesión dueña y texto del pedido pueden ser async (el server mira el registro de sesiones)", async () => {
  const t = tree();
  let doc = null;
  const sent = [];
  const sync = createArtifactSync({
    load: async () => doc, save: async (d) => { doc = d; },
    computeHash: (p) => artifactHash(p, { roots: [t.root] }),
    send: async ({ text }) => { sent.push(text); return { ok: true }; },
    ownerAlive: async (s) => s === "demo-web",
    requestText: async (link, resources) => `pedido ${link.path} ${resources.length}`,
  });
  await sync.init();
  assert.equal((await sync.publish(t.landing, "otra")).reason, "no-session");
  const r = await sync.publish(t.landing, "demo-web");
  await r.sending;
  assert.equal(sent.length, 1);
  assert.match(sent[0], /^pedido .*landing\.html 6$/);
});

test("error: muestra el detalle", async () => {
  const h = await harness();
  await h.published();
  await h.sync.onReply({ from: "demo-web", text: "Falló", artifact: { path: h.t.landing, status: "error", detail: "Sin permiso" } });
  assert.equal(h.link().status, "error");
  assert.equal(h.link().detail, "Sin permiso");
});

test("pending vence: pasa a error y deja volver a pedir", async () => {
  const h = await harness();
  const r = await h.sync.publish(h.t.landing, "demo-web");
  await r.sending;
  h.clock += ARTIFACT_PENDING_TIMEOUT_MS - 1;
  await h.sync.tick({ backgroundAllowed: true });
  assert.ok(h.link().pending, "todavía no venció");
  h.clock += 2;
  await h.sync.tick({ backgroundAllowed: true });
  assert.equal(h.link().pending, null);
  assert.equal(h.link().status, "error");
  assert.match(h.link().detail, /no contestó/);
  assert.equal(h.sent.length, 1, "vencer no manda otro");
  const again = await h.sync.syncNow(h.t.landing);
  assert.equal(again.ok, true);
});

test("manual: el tick no publica, el botón sí", async () => {
  const h = await harness();
  await h.published();
  await h.sync.setMode(h.t.landing, "manual");
  assert.equal(h.link().mode, "manual");
  await h.edit("h1 { color: red; }");
  h.clock += ARTIFACT_QUIET_MS * 2;
  await h.sync.tick({ backgroundAllowed: true });
  assert.equal(h.sent.length, 1);
  assert.equal(h.link().dirty, true);
  const r = await h.sync.syncNow(h.t.landing);
  await r.sending;
  assert.equal(h.sent.length, 2);
  assert.equal((await h.sync.setMode(h.t.landing, "raro")).ok, false);
});

test("modo ahorro: el tick automático no publica y la bandera queda; el botón sigue andando", async () => {
  const h = await harness();
  await h.published();
  await h.edit("h1 { color: red; }");
  h.clock += ARTIFACT_QUIET_MS * 2;
  const r = await h.sync.tick({ backgroundAllowed: false });
  assert.equal(h.sent.length, 1);
  assert.equal(h.link().dirty, true);
  assert.deepEqual(r.held.map((p) => p.toLowerCase()), [h.t.landing.toLowerCase()]);
  const m = await h.sync.syncNow(h.t.landing);
  await m.sending;
  assert.equal(h.sent.length, 2);
});

test("envío ocupado (chat con otra respuesta en curso): suelta el pending y el tick siguiente reintenta", async () => {
  const h = await harness();
  await h.published();
  await h.edit("h1 { color: red; }");
  h.clock += ARTIFACT_QUIET_MS;
  h.sendResult = { ok: false, busy: true, error: "Ya hay una respuesta en curso." };
  await Promise.all((await h.sync.tick({ backgroundAllowed: true })).sending || []);
  assert.equal(h.link().pending, null);
  assert.notEqual(h.link().status, "error");
  h.sendResult = { ok: true };
  await Promise.all((await h.sync.tick({ backgroundAllowed: true })).sending || []);
  assert.equal(h.sent.length, 3);
  assert.ok(h.link().pending);
});

test("envío fallido: estado error con el detalle", async () => {
  const h = await harness();
  h.sendResult = { ok: false, error: "No se pudo correr claude" };
  const r = await h.sync.publish(h.t.landing, "demo-web");
  await r.sending;
  assert.equal(h.link().pending, null);
  assert.equal(h.link().status, "error");
  assert.equal(h.link().detail, "No se pudo correr claude");
});
