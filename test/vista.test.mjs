// Vista (6.1) en el navegador: lo puro de public/vista.js (cómo se muestra cada tipo, qué es nuevo,
// las URLs de código y del vigía, el texto del pedido). El DOM lo arma app.js.
import { test } from "node:test";
import assert from "node:assert/strict";
import { frameFor, isNew, vistaCounts, rawUrl, watchUrl, canShowCode, askPlaceholder, sentToast, VIEW_HALF_WIDTH, VIEW_SIZES } from "../public/vista.js";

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
