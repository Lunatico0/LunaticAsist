// Vista (6.1) en el navegador: lo puro de public/vista.js (cómo se muestra cada tipo, qué es nuevo,
// las URLs de código y del vigía, el texto del pedido). El DOM lo arma app.js.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { frameFor, isNew, vistaCounts, rawUrl, watchUrl, canShowCode, askPlaceholder, sentToast, artifactChip, autoHeldText, VIEW_HALF_WIDTH, VIEW_SIZES } from "../public/vista.js";
import { resolveLocalArtifact } from "../lib/view.mjs";

test("frameFor: HTML con scripts en sandbox, SVG y Markdown sin scripts, PDF sin sandbox; nunca allow-same-origin", () => {
  assert.deepEqual(frameFor("html"), { tag: "iframe", sandbox: "allow-scripts" });
  assert.deepEqual(frameFor("svg"), { tag: "iframe", sandbox: "" });
  assert.deepEqual(frameFor("md"), { tag: "iframe", sandbox: "" });
  assert.deepEqual(frameFor("image"), { tag: "img", sandbox: null });
  assert.deepEqual(frameFor("video"), { tag: "video", sandbox: null });
  // Chrome no muestra PDF dentro de un iframe con sandbox: el PDF no ejecuta código de la página.
  assert.deepEqual(frameFor("pdf"), { tag: "iframe", sandbox: null });
  assert.equal(frameFor("exe"), null);
  for (const k of ["html", "svg", "md", "image", "video", "pdf"]) assert.doesNotMatch(String(frameFor(k).sandbox), /allow-same-origin/);
});

test("isNew y vistaCounts: nuevo es lo cambiado después de 'Marcar visto'; sin marca, todo es nuevo", () => {
  const groups = [
    { session: "demo-web", files: [{ mtime: "2026-11-26T12:00:00.000Z" }, { mtime: "2026-11-26T09:00:00.000Z" }] },
    { session: "demo-api", files: [{ mtime: "2026-11-26T11:00:00.000Z" }] },
  ];
  const seen = Date.parse("2026-11-26T10:00:00.000Z");
  assert.equal(isNew(groups[0].files[0], seen), true);
  assert.equal(isNew(groups[0].files[1], seen), false);
  assert.equal(isNew(groups[0].files[1], null), true);
  assert.deepEqual(vistaCounts(groups, seen), { count: 3, newCount: 2 });
  assert.deepEqual(vistaCounts([], seen), { count: 0, newCount: 0 });
});

test("rawUrl, watchUrl y canShowCode", () => {
  assert.equal(rawUrl("/api/view/0/web/landing.html"), "/api/view/0/web/landing.html?raw=1");
  assert.equal(watchUrl("/api/view/0/web/landing.html"), "/api/vista/watch/0/web/landing.html");
  assert.equal(watchUrl("/otra/cosa"), null);
  assert.equal(canShowCode("html"), true);
  assert.equal(canShowCode("svg"), true);
  assert.equal(canShowCode("md"), true);
  assert.equal(canShowCode("image"), false);
  assert.equal(canShowCode("pdf"), false);
});

test("textos del pedido de cambio y tamaños del visor", () => {
  assert.equal(askPlaceholder("demo-web"), "Pedile un cambio a demo-web (ej. el botón en verde)");
  assert.equal(sentToast("demo-web"), "Mandado a demo-web con la ruta del archivo");
  assert.equal(VIEW_HALF_WIDTH, "62%");
  assert.deepEqual(VIEW_SIZES.map((s) => s.id), ["escritorio", "media"]);
  assert.doesNotMatch(askPlaceholder("x") + sentToast("x"), /[\u2013\u2014]/);
});

test("artifactChip (6.2): el estado del enlace en un chip; lo en curso gana, después conflicto, sin sesión, error y cambios", () => {
  const base = { url: "https://claude.ai/artifact/x", status: "published", dirty: false, pending: false, detail: null };
  assert.deepEqual(artifactChip(null), { tone: "neutral", label: "Solo local", detail: null });
  assert.deepEqual(artifactChip(base), { tone: "success", label: "Publicado", detail: null });
  assert.equal(artifactChip({ ...base, dirty: true }).label, "Cambios sin publicar");
  assert.equal(artifactChip({ ...base, dirty: true, pending: true }).label, "Publicando");
  assert.equal(artifactChip({ ...base, status: "conflict", detail: "Lo cambiaron en claude.ai" }).label, "Conflicto");
  assert.equal(artifactChip({ ...base, status: "conflict", detail: "Lo cambiaron en claude.ai" }).detail, "Lo cambiaron en claude.ai");
  assert.equal(artifactChip({ ...base, url: null, status: "no-session" }).label, "Sin sesión");
  const err = artifactChip({ ...base, status: "error", detail: "Falló la subida" });
  assert.deepEqual(err, { tone: "danger", label: "Error", detail: "Falló la subida" });
  // Un error sin url ni detalle no queda mudo.
  assert.ok(artifactChip({ ...base, url: null, status: "error", detail: null }).detail);
  for (const l of [null, base, { ...base, dirty: true }, { ...base, status: "conflict" }, { ...base, status: "no-session" }]) {
    assert.doesNotMatch(JSON.stringify(artifactChip(l)), /[\u2013\u2014]/);
  }
});

test("autoHeldText (6.2): el modo ahorro frena el automático y Vista lo dice; en manual no hay nada que decir", () => {
  assert.match(autoHeldText("saving", "auto"), /ahorro/i);
  assert.match(autoHeldText("saving", "auto"), /Sincronizar ahora/);
  assert.equal(autoHeldText("saving", "manual"), null);
  assert.equal(autoHeldText(null, "auto"), null);
});

// ---------- resolveLocalArtifact: el HTML de un artifact local, solo dentro de su propia carpeta ----------
const PREFIX = "/api/vista/local/";

function localTree() {
  const base = realpathSync.native(mkdtempSync(path.join(tmpdir(), "asis-locview-")));
  const carpeta = path.join(base, "scratchpad"), sub = path.join(carpeta, "img"), fuera = path.join(base, "fuera");
  mkdirSync(sub, { recursive: true });
  mkdirSync(fuera, { recursive: true });
  writeFileSync(path.join(carpeta, "landing.html"), "<h1>Hola</h1>");
  writeFileSync(path.join(carpeta, "style.css"), "h1 { color: green; }");
  writeFileSync(path.join(sub, "logo.png"), "png");
  writeFileSync(path.join(fuera, "secreto.png"), "secreto");
  return { base, carpeta, fuera, html: path.join(carpeta, "landing.html") };
}

test("resolveLocalArtifact: sirve el HTML del artifact y un CSS o imagen de su misma carpeta", () => {
  const t = localTree();
  const findItem = (id) => (id === "abc123" ? { url: "https://claude.ai/artifact/abc123", path: t.html } : null);
  const r1 = resolveLocalArtifact(`${PREFIX}abc123/landing.html`, findItem, { prefix: PREFIX });
  assert.equal(r1.status, 200);
  assert.equal(r1.file.toLowerCase(), t.html.toLowerCase());
  const r2 = resolveLocalArtifact(`${PREFIX}abc123/style.css`, findItem, { prefix: PREFIX });
  assert.equal(r2.status, 200);
  const r3 = resolveLocalArtifact(`${PREFIX}abc123/img/logo.png`, findItem, { prefix: PREFIX });
  assert.equal(r3.status, 200);
});

test("resolveLocalArtifact: rechaza .., % mal formado, id desconocido, artifact sin path y archivo de otra carpeta", () => {
  const t = localTree();
  const findItem = (id) => {
    if (id === "abc123") return { url: "https://claude.ai/artifact/abc123", path: t.html };
    if (id === "sinpath") return { url: "https://claude.ai/artifact/sinpath", path: null };
    return null;
  };
  assert.equal(resolveLocalArtifact(`${PREFIX}abc123/../../fuera/secreto.png`, findItem, { prefix: PREFIX }).status, 403);
  assert.equal(resolveLocalArtifact(`${PREFIX}abc123/%E0%A4%A`, findItem, { prefix: PREFIX }).status, 400);
  assert.equal(resolveLocalArtifact(`${PREFIX}noexiste/landing.html`, findItem, { prefix: PREFIX }).status, 404);
  assert.equal(resolveLocalArtifact(`${PREFIX}sinpath/landing.html`, findItem, { prefix: PREFIX }).status, 404);
  // Pide un archivo real pero fuera de la carpeta del artifact, armando los tramos como si fuera relativo.
  const relOut = path.relative(path.dirname(t.html), path.join(t.fuera, "secreto.png")).split(/[\\/]/).map(encodeURIComponent).join("/");
  assert.equal(resolveLocalArtifact(`${PREFIX}abc123/${relOut}`, findItem, { prefix: PREFIX }).status, 403);
});

test("artifactChip (B5): Cambios sin publicar dice cuándo se publica (auto: sola en 2 min; manual: a mano)", () => {
  const base = { url: "https://claude.ai/artifact/x", status: "published", dirty: true, pending: false, detail: null };
  assert.deepEqual(artifactChip({ ...base, mode: "auto" }), { tone: "warning", label: "Cambios sin publicar", detail: "Se publica sola en 2 min sin cambios." });
  assert.deepEqual(artifactChip({ ...base, mode: "manual" }), { tone: "warning", label: "Cambios sin publicar", detail: "La sincronización está en manual: usá Sincronizar ahora." });
});
