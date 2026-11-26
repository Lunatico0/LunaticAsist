import "./helpers/profile.mjs";
// 6.2 Vista a artifact en el server: el botón "Publicar como artifact" (solo HTML, dentro de las
// raíces, con la sesión dueña activa), la respuesta "artifact" por el inbox, el modo y el vigía.
import { TEST_PROFILE } from "./helpers/profile.mjs";
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, realpathSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const URL1 = "https://claude.ai/artifact/abc123";

function tree() {
  const base = realpathSync.native(mkdtempSync(path.join(tmpdir(), "asis-artsrv-")));
  const root = path.join(base, "root"), web = path.join(root, "web"), fuera = path.join(base, "fuera");
  mkdirSync(web, { recursive: true });
  mkdirSync(fuera);
  writeFileSync(path.join(web, "landing.html"), '<!doctype html><link rel="stylesheet" href="style.css"><h1>Hola</h1>');
  writeFileSync(path.join(web, "style.css"), "h1 { color: green; }");
  writeFileSync(path.join(web, "logo.svg"), '<svg xmlns="http://www.w3.org/2000/svg"></svg>');
  writeFileSync(path.join(web, "otra.html"), "<p>otra</p>");
  writeFileSync(path.join(fuera, "secreto.html"), "<p>secreto</p>");
  const profile = JSON.parse(readFileSync(TEST_PROFILE, "utf8"));
  profile.workspace.roots = [root];
  const profileFile = path.join(base, "profile.json");
  writeFileSync(profileFile, JSON.stringify(profile));
  return { base, root, web, fuera, profileFile, landing: path.join(web, "landing.html") };
}

async function withServer(port, fn) {
  const t = tree();
  const data = mkdtempSync(path.join(tmpdir(), "asis-artsrv-data-"));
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
    await fn({ base, t, data, log: () => out });
  } finally {
    server.kill();
  }
}

const post = (base, p, body, headers = {}) => fetch(`${base}${p}`, { method: "POST", headers: { "Content-Type": "application/json", ...headers }, body: JSON.stringify(body || {}) });
const links = async (base) => (await (await fetch(`${base}/api/vista/artifacts`)).json());
const linkOf = async (base, file) => (await links(base)).links.find((l) => l.path.toLowerCase() === file.toLowerCase());
async function until(fn, ms = 6000) {
  const end = Date.now() + ms;
  while (Date.now() < end) { const v = await fn(); if (v) return v; await new Promise((r) => setTimeout(r, 100)); }
  return fn();
}

test("server: publicar como artifact pide sesión viva, solo HTML de las raíces; la respuesta artifact guarda la url; modo y vigía", { timeout: 60000 }, async () => {
  await withServer(4639, async ({ base, t, data, log }) => {
    let r = await fetch(`${base}/api/vista/artifacts`);
    assert.equal(r.status, 200, log());
    const empty = await r.json();
    assert.deepEqual(empty.links, []);
    assert.ok("autoHeld" in empty);

    // Sin la sesión dueña en el registro: no se publica, queda "sin sesión".
    r = await post(base, "/api/vista/artifact", { path: t.landing, session: "demo-web" });
    assert.equal(r.status, 409);
    assert.equal((await r.json()).reason, "no-session");
    assert.equal((await linkOf(base, t.landing)).status, "no-session");

    r = await post(base, "/api/vista/artifact", { path: path.join(t.web, "logo.svg"), session: "demo-web" });
    assert.equal(r.status, 400, "solo HTML");
    r = await post(base, "/api/vista/artifact", { path: path.join(t.fuera, "secreto.html"), session: "demo-web" });
    assert.equal(r.status, 403);
    r = await post(base, "/api/vista/artifact", { path: t.landing, session: "" });
    assert.equal(r.status, 400);
    r = await post(base, "/api/vista/artifact", { path: t.landing, session: "demo-web" }, { Origin: "null" });
    assert.equal(r.status, 403, "un iframe con sandbox no puede publicar");

    // La sesión contesta algo: queda en el registro y activa. Ahora sí se manda el pedido.
    r = await post(base, "/api/agent-reply", { from: "demo-web", project: "Demo", text: "Hola" });
    assert.equal(r.status, 200);
    r = await post(base, "/api/vista/artifact", { path: t.landing, session: "demo-web" });
    assert.equal(r.status, 200, await r.clone().text());
    const sent = await r.json();
    assert.equal(sent.ok, true);
    assert.equal(sent.link.pending, true);

    r = await post(base, "/api/agent-reply", { from: "demo-web", project: "Demo", text: "Publicado", artifact: { path: t.landing, url: URL1, status: "published" } });
    assert.equal(r.status, 200, await r.clone().text());
    let l = await linkOf(base, t.landing);
    assert.equal(l.url, URL1);
    assert.equal(l.status, "published");
    assert.equal(l.pending, false);
    assert.equal(l.dirty, false);
    assert.equal(l.mode, "auto");
    assert.ok(existsSync(path.join(data, "artifacts.json")), "quedó en data/artifacts.json");
    const saved = JSON.parse(readFileSync(path.join(data, "artifacts.json"), "utf8"));
    assert.equal(saved.links[0].url, URL1);
    assert.match(saved.links[0].publishedHash, /^[0-9a-f]{64}$/);

    r = await post(base, "/api/vista/artifact/mode", { path: t.landing, mode: "manual" });
    assert.equal(r.status, 200);
    assert.equal((await linkOf(base, t.landing)).mode, "manual");
    r = await post(base, "/api/vista/artifact/mode", { path: t.landing, mode: "raro" });
    assert.equal(r.status, 400);
    r = await post(base, "/api/vista/artifact/sync", { path: path.join(t.web, "otra.html") });
    assert.equal(r.status, 404, "sincronizar algo que no está enlazado");

    // El vigía: cambiar el CSS prende la bandera.
    writeFileSync(path.join(t.web, "style.css"), "h1 { color: red; }");
    l = await until(async () => { const x = await linkOf(base, t.landing); return x && x.dirty ? x : null; });
    assert.ok(l && l.dirty, "el cambio del CSS marcó cambios sin publicar");

    // Sincronizar ahora en manual: manda (la sesión sigue activa).
    r = await post(base, "/api/vista/artifact/sync", { path: t.landing });
    assert.equal(r.status, 200, await r.clone().text());
    assert.equal((await r.json()).link.pending, true);
  });
});
