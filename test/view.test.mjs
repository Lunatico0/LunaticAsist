import "./helpers/profile.mjs";
// 6.1 Vista: lo puro de lib/view.mjs. Resolver la ruta pedida contra las raíces (con realpath),
// tipos por extensión, Range, la lista de hoy agrupada por sesión, el pedido de cambio y el vigía.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, realpathSync, rmSync, watch as fsWatch } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import {
  resolveView, viewUrl, viewKind, contentTypeOf, cspFor, parseRange, vistaToday, changeRequestText,
  createWatchHub, scanViewable, markdownPage, resolveAbsolute, VIEW_RELOAD_DEBOUNCE_MS, withHiddenFix,
} from "../lib/view.mjs";
import { replyInstruction } from "../lib/agentinbox.mjs";

const win = path.win32;
function tree() {
  const base = realpathSync.native(mkdtempSync(path.join(tmpdir(), "asis-view-")));
  const root = path.join(base, "root"), out = path.join(base, "fuera");
  mkdirSync(path.join(root, "web"), { recursive: true });
  mkdirSync(out);
  writeFileSync(path.join(root, "web", "landing.html"), "<link rel=stylesheet href=style.css><h1>Hola</h1>");
  writeFileSync(path.join(root, "web", "style.css"), "h1{color:red}");
  writeFileSync(path.join(out, "secreto.html"), "no");
  return { base, root, out };
}

test("resolveView: sirve un archivo dentro de la raíz, con la ruta real", () => {
  const { root } = tree();
  const r = resolveView("/api/view/0/web/landing.html", { roots: [root] });
  assert.equal(r.status, 200);
  assert.equal(r.file.toLowerCase(), path.join(root, "web", "landing.html").toLowerCase());
  const enc = resolveView("/api/view/0/web/" + encodeURIComponent("landing.html"), { roots: [root] });
  assert.equal(enc.status, 200);
});

test("resolveView: 403 para '..', '.', barras codificadas, unidad, UNC y dispositivos", () => {
  const { root } = tree();
  const bad = [
    "/api/view/0/../fuera/secreto.html",
    "/api/view/0/web/../../fuera/secreto.html",
    "/api/view/0/%2e%2e/fuera/secreto.html",
    "/api/view/0/web/.%2E/x.html",
    "/api/view/0/./web/landing.html",
    "/api/view/0/..%2Ffuera%2Fsecreto.html",
    "/api/view/0/..%5Cfuera%5Csecreto.html",
    "/api/view/0/C%3A%5CWindows%5Cwin.ini",
    "/api/view/0/%5C%5Cservidor%5Ccompartido%5Ca.html",
    "/api/view/0/web//landing.html",
    "/api/view/0/web/CON",
    "/api/view/0/web/nul.html",
    "/api/view/0/web/landing.html%00.png",
    "/api/view/0/web/landing.html::$DATA",
    "/api/view/0/web/landing.html.",
  ];
  for (const p of bad) assert.equal(resolveView(p, { roots: [root] }).status, 403, p);
});

test("resolveView: 403 si la ruta real (symlink o junction) sale de la raíz", () => {
  const { root, out } = tree();
  // realpath inyectado: el enlace web/link apunta afuera de la raíz.
  const realpath = (p) => {
    const link = path.join(root, "web", "link");
    if (p.toLowerCase().startsWith(link.toLowerCase())) return path.join(out, p.slice(link.length));
    return realpathSync.native(p);
  };
  assert.equal(resolveView("/api/view/0/web/link/secreto.html", { roots: [root], realpath }).status, 403);
});

test("resolveView: 404 para lo que no existe, una carpeta o una raíz desconocida", () => {
  const { root } = tree();
  assert.equal(resolveView("/api/view/0/web/nada.html", { roots: [root] }).status, 404);
  assert.equal(resolveView("/api/view/0/web", { roots: [root] }).status, 404);
  assert.equal(resolveView("/api/view/3/web/landing.html", { roots: [root] }).status, 404);
  assert.equal(resolveView("/api/view/x/web/landing.html", { roots: [root] }).status, 404);
});

test("resolveView: un tipo que Vista no sirve es 403", () => {
  const { root } = tree();
  writeFileSync(path.join(root, "web", "clave.env"), "X=1");
  assert.equal(resolveView("/api/view/0/web/clave.env", { roots: [root] }).status, 403);
});

test("resolveView: otro prefijo (el vigía) usa la misma regla", () => {
  const { root } = tree();
  assert.equal(resolveView("/api/vista/watch/0/web/landing.html", { roots: [root], prefix: "/api/vista/watch/" }).status, 200);
  assert.equal(resolveView("/api/vista/watch/0/../x", { roots: [root], prefix: "/api/vista/watch/" }).status, 403);
});

test("resolveAbsolute: una ruta absoluta dentro de las raíces; afuera 403, sin archivo 404", () => {
  const { root, out } = tree();
  assert.equal(resolveAbsolute(path.join(root, "web", "landing.html"), { roots: [root] }).status, 200);
  assert.equal(resolveAbsolute(path.join(out, "secreto.html"), { roots: [root] }).status, 403);
  assert.equal(resolveAbsolute(path.join(root, "web", "nada.html"), { roots: [root] }).status, 404);
  assert.equal(resolveAbsolute("web/landing.html", { roots: [root] }).status, 403, "relativa");
  assert.equal(resolveAbsolute("\\\\srv\\share\\a.html", { roots: [root] }).status, 403, "UNC");
});

test("viewUrl: la carpeta queda en la ruta (los relativos cargan) y cada tramo va codificado", () => {
  const root = win.resolve("C:/ws/acme");
  assert.equal(viewUrl("C:/ws/acme/web/landing.html", [root]), "/api/view/0/web/landing.html");
  assert.equal(viewUrl("C:\\ws\\acme\\mi web\\a#b.html", [root]), "/api/view/0/mi%20web/a%23b.html");
  assert.equal(viewUrl("C:/ws/personal/x.html", [root, win.resolve("C:/ws/personal")]), "/api/view/1/x.html");
  assert.equal(viewUrl("C:/otro/x.html", [root]), null);
  // Un CSS relativo del HTML resuelve dentro de la misma carpeta servida.
  assert.equal(new URL("style.css", "http://127.0.0.1" + viewUrl("C:/ws/acme/web/landing.html", [root])).pathname, "/api/view/0/web/style.css");
});

test("viewKind y contentTypeOf: por extensión, sin importar mayúsculas", () => {
  const cases = {
    "a.html": ["html", "text/html; charset=utf-8"], "a.HTM": ["html", "text/html; charset=utf-8"],
    "a.svg": ["svg", "image/svg+xml"], "a.png": ["image", "image/png"], "a.JPG": ["image", "image/jpeg"],
    "a.jpeg": ["image", "image/jpeg"], "a.gif": ["image", "image/gif"], "a.pdf": ["pdf", "application/pdf"],
    "a.md": ["md", "text/html; charset=utf-8"], "a.mp4": ["video", "video/mp4"], "a.webm": ["video", "video/webm"],
  };
  for (const [f, [kind, type]] of Object.entries(cases)) {
    assert.equal(viewKind(f), kind, f);
    assert.equal(contentTypeOf(f), type, f);
  }
  // Recursos de un HTML: se sirven pero no se listan.
  assert.equal(contentTypeOf("a.css"), "text/css; charset=utf-8");
  assert.equal(contentTypeOf("a.js"), "text/javascript; charset=utf-8");
  assert.equal(viewKind("a.css"), null);
  assert.equal(contentTypeOf("a.exe"), null);
  assert.equal(contentTypeOf("a.md", { raw: true }), "text/plain; charset=utf-8");
  assert.equal(contentTypeOf("a.html", { raw: true }), "text/plain; charset=utf-8");
});

test("cspFor: sandbox en HTML (con scripts), SVG y Markdown; nada en imágenes, PDF y video", () => {
  assert.equal(cspFor("a.html"), "sandbox allow-scripts");
  assert.equal(cspFor("a.svg"), "sandbox");
  assert.equal(cspFor("a.md"), "sandbox");
  assert.equal(cspFor("a.png"), null);
  assert.equal(cspFor("a.mp4"), null);
  assert.doesNotMatch(cspFor("a.html"), /allow-same-origin/);
});

test("parseRange: bytes=a-b, abierto, sufijo e inválido", () => {
  assert.equal(parseRange(undefined, 100), null);
  assert.deepEqual(parseRange("bytes=0-9", 100), { start: 0, end: 9 });
  assert.deepEqual(parseRange("bytes=90-", 100), { start: 90, end: 99 });
  assert.deepEqual(parseRange("bytes=-10", 100), { start: 90, end: 99 });
  assert.deepEqual(parseRange("bytes=50-500", 100), { start: 50, end: 99 });
  assert.equal(parseRange("bytes=100-", 100), "invalid");
  assert.equal(parseRange("bytes=9-3", 100), "invalid");
  assert.equal(parseRange("items=0-1", 100), "invalid");
  assert.equal(parseRange("bytes=0-1,4-5", 100), "invalid");
});

test("vistaToday: los de hoy agrupados por sesión, lo más nuevo primero, sin repetir ni salir de las raíces", () => {
  const root = win.resolve("C:/ws/acme");
  const T0 = Date.parse("2026-11-26T15:00:00Z");
  const mt = {
    "c:\\ws\\acme\\web\\landing.html": T0 + 60000,
    "c:\\ws\\acme\\web\\logo.svg": Date.parse("2026-11-25T10:00:00Z"),
    "c:\\ws\\acme\\api\\informe.md": T0 + 120000,
    "c:\\ws\\acme\\api\\viejo.html": Date.parse("2026-11-20T15:00:00Z"),
    "c:\\ws\\acme\\api\\ayer.png": Date.parse("2026-11-25T15:00:00Z"),
  };
  const stat = (p) => (p.toLowerCase() in mt ? { mtimeMs: mt[p.toLowerCase()], isFile: () => true } : null);
  const dayKey = (d) => new Date(d).toISOString().slice(0, 10);
  const inbox = [
    { from: "demo-web", project: "web", at: "2026-11-26T14:00:00Z", files: ["C:/ws/acme/web/landing.html", "C:/ws/acme/web/logo.svg", "C:/otro/x.html"] },
    { from: "demo-api", project: "api", at: "2026-11-25T14:00:00Z", files: ["C:/ws/acme/api/ayer.png"] },
    { from: "demo-api", project: "api", at: "2026-11-26T10:00:00Z", text: "sin archivos" },
  ];
  const sessions = [
    { name: "demo-web", project: "web", viewFiles: ["C:\\ws\\acme\\web\\landing.html"] },
    { name: "demo-api", project: "api", viewFiles: ["C:\\ws\\acme\\api\\informe.md", "C:\\ws\\acme\\api\\viejo.html", "C:\\ws\\acme\\api\\borrado.html"] },
  ];
  const r = vistaToday({ inbox, sessions, today: "2026-11-26", dayKey, stat, roots: [root] });
  assert.deepEqual(r.groups.map((g) => g.session), ["demo-api", "demo-web"]);
  assert.deepEqual(r.groups[0].files.map((f) => f.name), ["informe.md"]);
  assert.deepEqual(r.groups[1].files.map((f) => f.name), ["landing.html", "logo.svg"], "logo es de un pedido de hoy aunque no cambió hoy");
  const landing = r.groups[1].files[0];
  assert.equal(landing.url, "/api/view/0/web/landing.html");
  assert.equal(landing.kind, "html");
  assert.deepEqual(landing.sources.sort(), ["git", "inbox"]);
  assert.equal(landing.mtime, new Date(T0 + 60000).toISOString());
  assert.equal(r.count, 3);
  const one = vistaToday({ inbox, sessions, today: "2026-11-26", dayKey, stat, roots: [root], session: "Demo-Web" });
  assert.deepEqual(one.groups.map((g) => g.session), ["demo-web"]);
});

test("changeRequestText: 'en <archivo>, <pedido>', la ruta completa y cómo contestar", () => {
  const t = changeRequestText({ file: "C:\\ws\\acme\\web\\landing.html", text: "el botón en verde", convId: "c-1", liveName: "asistente-vivo" });
  assert.ok(t.startsWith("en landing.html, el botón en verde"), t);
  assert.match(t, /C:\\ws\\acme\\web\\landing\.html/);
  assert.ok(t.endsWith(replyInstruction("c-1", "asistente-vivo")));
  const bare = changeRequestText({ file: "C:/ws/acme/a.md", text: "  más corto  ", convId: "c-2" });
  assert.ok(bare.startsWith("en a.md, más corto\n"), bare);
  assert.ok(bare.endsWith(replyInstruction("c-2", null)));
});

test("markdownPage: HTML escapado, sin scripts del markdown", () => {
  const html = markdownPage("# Título\n\n<script>alert(1)</script> **ok**", "notas.md");
  assert.match(html, /<h2>Título<\/h2>/);
  assert.match(html, /&lt;script&gt;/);
  assert.doesNotMatch(html, /<script>alert/);
  assert.match(html, /<title>notas\.md<\/title>/);
});

test("scanViewable: los visibles de una carpeta nueva, con tope de profundidad", () => {
  const { root } = tree();
  mkdirSync(path.join(root, "web", "a", "b", "c", "d"), { recursive: true });
  writeFileSync(path.join(root, "web", "a", "x.png"), "");
  writeFileSync(path.join(root, "web", "a", "b", "c", "d", "hondo.html"), "");
  const got = scanViewable(path.join(root, "web")).map((p) => path.relative(root, p).replace(/\\/g, "/")).sort();
  assert.deepEqual(got, ["web/a/x.png", "web/landing.html"]);
});

test("createWatchHub: avisa un cambio del archivo (con debounce) y cierra el vigía sin nadie mirando", async () => {
  const { root } = tree();
  const file = path.join(root, "web", "landing.html");
  let opened = 0, closed = 0;
  const watch = (dir, opts, cb) => {
    opened++;
    const { watch: real } = process.getBuiltinModule("node:fs");
    const w = real(dir, opts, cb);
    const close = w.close.bind(w);
    w.close = () => { closed++; close(); };
    return w;
  };
  const hub = createWatchHub({ watch, debounceMs: 80 });
  let hits = 0;
  const changed = new Promise((resolve) => {
    const off = hub.subscribe(file, () => { hits++; resolve(off); });
    const off2 = hub.subscribe(file, () => {});
    assert.equal(opened, 1, "una carpeta, un vigía");
    off2();
    setTimeout(() => { writeFileSync(file, "<h1>Chau</h1>"); writeFileSync(file, "<h1>Chau!</h1>"); }, 100);
  });
  const off = await changed;
  await new Promise((r) => setTimeout(r, 200));
  assert.equal(hits, 1, "dos escrituras seguidas, un aviso");
  assert.equal(hub.size(), 1);
  off();
  assert.equal(hub.size(), 0);
  assert.equal(closed, 1);
  assert.ok(VIEW_RELOAD_DEBOUNCE_MS > 0);
  rmSync(root, { recursive: true, force: true });
});

// Un artifact con ".lb{display:grid}" pisa el atributo hidden y su visor queda abierto sin poder cerrarse.
test("withHiddenFix: hace que hidden siempre esconda, dentro del head", () => {
  const out = withHiddenFix('<!doctype html><html><head><meta charset="utf-8"><title>x</title></head><body><div hidden></div></body></html>');
  assert.match(out, /^<!doctype html><html><head><style>\[hidden\]\{display:none!important\}<\/style><meta/);
});
test("withHiddenFix: sin head va después de <html>, sin html después del doctype, y si no al principio", () => {
  assert.match(withHiddenFix('<html lang="es"><body></body></html>'), /^<html lang="es"><style>\[hidden\]/);
  assert.match(withHiddenFix("<!DOCTYPE html>\n<p>hola</p>"), /^<!DOCTYPE html><style>\[hidden\]/);
  assert.match(withHiddenFix("<p>hola</p>"), /^<style>\[hidden\][^<]*<\/style><p>hola<\/p>$/);
});
test("withHiddenFix: no confunde <header> con <head>", () => {
  assert.match(withHiddenFix("<html><header>t</header></html>"), /^<html><style>\[hidden\]/);
});
