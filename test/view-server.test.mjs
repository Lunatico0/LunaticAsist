import "./helpers/profile.mjs";
// Vista (6.1) en el server: /api/view sirve archivos de las raíces con su tipo, CSP sandbox y Range,
// rechaza lo que sale de las raíces, la lista de hoy junta los "files" de las sesiones, el pedido de
// cambio valida la ruta y el vigía avisa cuando cambia el archivo.
import { TEST_PROFILE } from "./helpers/profile.mjs";
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, realpathSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import http from "node:http";
import path from "node:path";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

function tree() {
  const base = realpathSync.native(mkdtempSync(path.join(tmpdir(), "asis-vista-")));
  const root = path.join(base, "root"), web = path.join(root, "web"), fuera = path.join(base, "fuera");
  mkdirSync(web, { recursive: true });
  mkdirSync(fuera);
  writeFileSync(path.join(web, "landing.html"), '<!doctype html><link rel="stylesheet" href="style.css"><h1>Hola</h1>');
  writeFileSync(path.join(web, "style.css"), "h1 { color: green; }");
  writeFileSync(path.join(web, "logo.svg"), '<svg xmlns="http://www.w3.org/2000/svg"></svg>');
  writeFileSync(path.join(web, "notas.md"), "# Título\n\n<script>alert(1)</script>\n");
  writeFileSync(path.join(web, "doc.pdf"), "%PDF-1.4\n");
  writeFileSync(path.join(web, "clip.mp4"), Buffer.alloc(100, 7));
  writeFileSync(path.join(fuera, "secreto.html"), "<p>secreto</p>");
  let junction = true;
  try { symlinkSync(fuera, path.join(web, "link"), "junction"); } catch { junction = false; }
  const profile = JSON.parse(readFileSync(TEST_PROFILE, "utf8"));
  profile.workspace.roots = [root];
  const profileFile = path.join(base, "profile.json");
  writeFileSync(profileFile, JSON.stringify(profile));
  return { base, root, web, fuera, junction, profileFile };
}

async function withServer(port, fn) {
  const t = tree();
  const data = mkdtempSync(path.join(tmpdir(), "asis-vista-data-"));
  writeFileSync(path.join(data, "settings.json"), JSON.stringify({ active: true, workdays: [0, 1, 2, 3, 4, 5, 6] }));
  const server = spawn(process.execPath, [path.join(ROOT, "server.mjs")], {
    env: { ...process.env, ASISTENTE_PORT: String(port), ASISTENTE_DATA: data, ASISTENTE_NO_DESKTOP: "1", ASISTENTE_PROFILE: t.profileFile },
    stdio: ["ignore", "pipe", "pipe"], windowsHide: true,
  });
  let out = "";
  server.stdout.on("data", (c) => { out += c; });
  server.stderr.on("data", (c) => { out += c; });
  const base = `http://127.0.0.1:${port}`;
  try {
    for (let i = 0; i < 40; i++) { try { if ((await fetch(`${base}/api/health`)).ok) break; } catch { /* arranca */ } await new Promise((r) => setTimeout(r, 150)); }
    await fn({ base, port, t, log: () => out });
  } finally {
    server.kill();
  }
}

/** GET con la ruta tal cual (fetch y new URL() resolverían los '..' antes de mandarla). */
const rawGet = (port, p, headers = {}) => new Promise((resolve, reject) => {
  const req = http.request({ host: "127.0.0.1", port, path: p, method: "GET", headers }, (res) => {
    const chunks = [];
    res.on("data", (c) => chunks.push(c));
    res.on("end", () => resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks) }));
  });
  req.on("error", reject);
  req.end();
});
const post = (base, p, body, headers = {}) => fetch(`${base}${p}`, { method: "POST", headers: { "Content-Type": "application/json", ...headers }, body: JSON.stringify(body || {}) });

test("server: /api/view sirve el HTML con CSP sandbox y su CSS relativo carga; tipos, Range y sin CORS", { timeout: 40000 }, async () => {
  await withServer(4636, async ({ base, port }) => {
    const page = `${base}/api/view/0/web/landing.html`;
    let r = await fetch(page);
    assert.equal(r.status, 200);
    assert.match(r.headers.get("content-type"), /^text\/html/);
    assert.equal(r.headers.get("content-security-policy"), "sandbox allow-scripts");
    assert.equal(r.headers.get("x-content-type-options"), "nosniff");
    assert.equal(r.headers.get("access-control-allow-origin"), null, "sin CORS");
    assert.match(await r.text(), /<h1>Hola<\/h1>/);
    // El CSS relativo del HTML se resuelve contra la carpeta y carga.
    const css = new URL("style.css", page).href;
    assert.equal(css, `${base}/api/view/0/web/style.css`);
    r = await fetch(css);
    assert.equal(r.status, 200);
    assert.match(r.headers.get("content-type"), /^text\/css/);

    r = await fetch(`${base}/api/view/0/web/logo.svg`);
    assert.equal(r.headers.get("content-type"), "image/svg+xml");
    assert.equal(r.headers.get("content-security-policy"), "sandbox");
    r = await fetch(`${base}/api/view/0/web/notas.md`);
    assert.match(r.headers.get("content-type"), /^text\/html/);
    assert.equal(r.headers.get("content-security-policy"), "sandbox");
    const md = await r.text();
    assert.match(md, /<h2>Título<\/h2>/);
    assert.doesNotMatch(md, /<script>alert/);
    r = await fetch(`${base}/api/view/0/web/doc.pdf`);
    assert.equal(r.headers.get("content-type"), "application/pdf");
    assert.equal(r.headers.get("content-security-policy"), null, "el visor de PDF no anda con sandbox");
    r = await fetch(`${base}/api/view/0/web/landing.html?raw=1`);
    assert.match(r.headers.get("content-type"), /^text\/plain/);

    r = await fetch(`${base}/api/view/0/web/clip.mp4`);
    assert.equal(r.status, 200);
    assert.equal(r.headers.get("content-type"), "video/mp4");
    assert.equal(r.headers.get("accept-ranges"), "bytes");
    assert.equal((await r.arrayBuffer()).byteLength, 100);
    let v = await rawGet(port, "/api/view/0/web/clip.mp4", { Range: "bytes=10-19" });
    assert.equal(v.status, 206);
    assert.equal(v.headers["content-range"], "bytes 10-19/100");
    assert.equal(v.body.length, 10);
    v = await rawGet(port, "/api/view/0/web/clip.mp4", { Range: "bytes=200-" });
    assert.equal(v.status, 416);
    assert.equal(v.headers["content-range"], "bytes */100");
  });
});

test("server: /api/view da 403 a '..', rutas absolutas, barras invertidas y junctions que salen; 404 si no existe", { timeout: 40000 }, async () => {
  await withServer(4637, async ({ port, t }) => {
    for (const p of [
      "/api/view/0/../fuera/secreto.html",
      "/api/view/0/web/../../fuera/secreto.html",
      "/api/view/0/web/..%2F..%2Ffuera%2Fsecreto.html",
      "/api/view/0/%2e%2e/%2e%2e/fuera/secreto.html",
      "/api/view/0/C%3A%5CWindows%5Cwin.ini",
      "/api/view/0/%5C%5Cservidor%5Ccompartido%5Ca.html",
      "/api\\view\\0\\..\\..\\fuera\\secreto.html",
      "/api/view/0/web/CON",
    ]) {
      const r = await rawGet(port, p);
      assert.equal(r.status, 403, p);
      assert.doesNotMatch(r.body.toString(), /secreto/, p);
    }
    if (t.junction) assert.equal((await rawGet(port, "/api/view/0/web/link/secreto.html")).status, 403, "junction afuera");
    assert.equal((await rawGet(port, "/api/view/0/web/no-esta.html")).status, 404);
    assert.equal((await rawGet(port, "/api/view/5/web/landing.html")).status, 404);
  });
});

test("server: la lista de hoy junta los files de la respuesta, el pedido de cambio valida y el vigía avisa", { timeout: 40000 }, async () => {
  await withServer(4638, async ({ base, port, t }) => {
    const landing = path.join(t.web, "landing.html");
    let r = await post(base, "/api/agent-reply", { from: "demo-web", project: "Demo", text: "Listo el diseño", files: [landing, path.join(t.fuera, "secreto.html")] });
    assert.equal(r.status, 200, await r.clone().text());
    r = await fetch(`${base}/api/vista`);
    assert.equal(r.status, 200);
    const list = await r.json();
    assert.equal(list.count, 1);
    assert.equal(list.groups[0].session, "demo-web");
    assert.equal(list.groups[0].files[0].url, "/api/view/0/web/landing.html");
    assert.equal((await (await fetch(`${base}/api/vista?session=otra`)).json()).count, 0);

    r = await post(base, "/api/vista/ask", { session: "demo-web", path: path.join(t.fuera, "secreto.html"), text: "en verde" });
    assert.equal(r.status, 403);
    r = await post(base, "/api/vista/ask", { session: "demo-web", path: path.join(t.web, "no-esta.html"), text: "en verde" });
    assert.equal(r.status, 404);
    r = await post(base, "/api/vista/ask", { session: "demo-web", path: landing, text: "  " });
    assert.equal(r.status, 400);
    r = await post(base, "/api/vista/ask", { session: "demo-web", path: landing, text: "en verde" }, { Origin: "null" });
    assert.equal(r.status, 403, "un iframe con sandbox (origen null) no puede pedir");

    // Vigía: un cambio en el archivo llega como evento "change".
    const got = await new Promise((resolve, reject) => {
      const req = http.get({ host: "127.0.0.1", port, path: "/api/vista/watch/0/web/landing.html" }, (res) => {
        assert.equal(res.statusCode, 200);
        assert.match(res.headers["content-type"], /event-stream/);
        let buf = "";
        res.on("data", (c) => {
          buf += c;
          if (buf.includes('"hello"') && !buf.includes("escrito")) { buf += "escrito"; setTimeout(() => writeFileSync(landing, "<h1>Chau</h1>"), 100); }
          if (buf.includes('"change"')) { req.destroy(); resolve(true); }
        });
      });
      req.on("error", (e) => { if (e.code !== "ECONNRESET") reject(e); });
      setTimeout(() => { req.destroy(); resolve(false); }, 8000);
    });
    assert.equal(got, true, "llegó el aviso de cambio");
    assert.equal((await rawGet(port, "/api/vista/watch/0/../fuera/secreto.html")).status, 403);
  });
});
