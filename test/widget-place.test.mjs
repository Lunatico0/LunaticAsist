import "./helpers/profile.mjs";
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { placeBubble, restoreIcon, toDips, ICON_SIZE } from "../lib/widget.mjs";

// Todo en DIPs (píxeles lógicos de WPF). Pantalla 1920x1080 al 100% con barra de tareas de 48.
const WA = { left: 0, top: 0, right: 1920, bottom: 1032 };
const B = { w: 340, h: 270 };
const icon = (right, bottom) => ({ x: right - ICON_SIZE, y: bottom - ICON_SIZE, w: ICON_SIZE, h: ICON_SIZE });
const inside = (r, wa) => r.x >= wa.left && r.y >= wa.top && r.x + B.w <= wa.right && r.y + B.h <= wa.bottom;

test("placeBubble: por defecto a la izquierda del ícono, alineada abajo (crece hacia arriba)", () => {
  const p = placeBubble(icon(1896, 632), B, WA);
  assert.deepEqual(p, { x: 1896 - 60 - 10 - 340, y: 632 - 270, dir: "izquierda-arriba" });
});

test("placeBubble: ícono pegado a la esquina de abajo a la derecha: la burbuja queda PEGADA al ícono (izquierda, alineada abajo), al 100, 125 y 150%", () => {
  for (const scale of [1, 1.25, 1.5]) {
    const wa = toDips({ left: 0, top: 0, right: 1920, bottom: 1032 }, scale);
    const ic = icon(wa.right, wa.bottom);
    const p = placeBubble(ic, B, wa);
    assert.equal(p.dir, "izquierda-arriba", `escala ${scale}`);
    assert.equal(p.x + B.w, ic.x - 10, `pegada a la izquierda del ícono, escala ${scale}`);
    assert.equal(p.y + B.h, ic.y + ic.h, `alineada con el borde de abajo del ícono, escala ${scale}`);
    assert.ok(inside(p, wa));
  }
});

test("placeBubble: esquina de arriba a la izquierda: a la derecha y hacia abajo", () => {
  const p = placeBubble(icon(60, 60), B, WA);
  assert.deepEqual(p, { x: 70, y: 0, dir: "derecha-abajo" });
});

test("placeBubble: esquina de arriba a la derecha: a la izquierda y hacia abajo", () => {
  const p = placeBubble(icon(1920, 60), B, WA);
  assert.deepEqual(p, { x: 1920 - 60 - 10 - 340, y: 0, dir: "izquierda-abajo" });
});

test("placeBubble: esquina de abajo a la izquierda: a la derecha y hacia arriba, sin pisar la barra de tareas", () => {
  const p = placeBubble(icon(60, 1032), B, WA);
  assert.deepEqual(p, { x: 70, y: 1032 - 270, dir: "derecha-arriba" });
});

test("placeBubble: monitor chico donde no entra ni a la izquierda ni a la derecha: queda dentro del área igual", () => {
  const small = { left: 0, top: 0, right: 380, bottom: 300 };
  const p = placeBubble(icon(250, 200), B, small);
  assert.ok(inside(p, small), JSON.stringify(p));
});

test("placeBubble: segundo monitor a la izquierda (coordenadas negativas)", () => {
  const second = { left: -1280, top: 0, right: 0, bottom: 984 };
  const p = placeBubble(icon(-24, 600), B, second);
  assert.equal(p.dir, "izquierda-arriba");
  assert.ok(inside(p, second));
});

test("toDips + placeBubble: con escalado de 150% la burbuja queda dentro del área real", () => {
  const wa = toDips({ left: 0, top: 0, right: 1920, bottom: 1032 }, 1.5);
  assert.deepEqual(wa, { left: 0, top: 0, right: 1280, bottom: 688 });
  const p = placeBubble(icon(1280 - 24, 688 - 24), B, wa);
  assert.ok(inside(p, wa));
  const wa125 = toDips({ left: 0, top: 0, right: 1920, bottom: 1032 }, 1.25);
  assert.deepEqual(wa125, { left: 0, top: 0, right: 1536, bottom: 825.6 });
  assert.ok(inside(placeBubble(icon(1536, 825.6), B, wa125), wa125));
});

test("restoreIcon: posición guardada válida se respeta; medio afuera se mete adentro; fuera de todo monitor vuelve al default", () => {
  const was = [WA];
  assert.deepEqual(restoreIcon({ x: 1500, y: 500 }, was), { x: 1500, y: 500 });
  assert.deepEqual(restoreIcon({ x: 1950, y: 500 }, was), { x: 1920, y: 500 }, "medio afuera: se mete adentro");
  assert.deepEqual(restoreIcon({ x: 1992, y: 1031 }, was), { x: 1896, y: 632 }, "el bug de hoy: el ícono quedó afuera de la pantalla");
  assert.deepEqual(restoreIcon({ x: 3500, y: 400 }, was), { x: 1896, y: 632 }, "monitor desconectado");
  assert.deepEqual(restoreIcon(null, was), { x: 1896, y: 632 });
  assert.deepEqual(restoreIcon({ x: -100, y: 500 }, [WA, { left: -1280, top: 0, right: 0, bottom: 984 }]), { x: -100, y: 500 }, "en el segundo monitor");
});

test("el port en C# del widget da lo mismo que el de JS", { skip: process.platform !== "win32", timeout: 60000 }, () => {
  const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
  const cases = [
    [icon(1896, 632), B, WA], [icon(1920, 1032), B, WA], [icon(60, 60), B, WA], [icon(1920, 60), B, WA],
    [icon(60, 1032), B, WA], [icon(250, 200), B, { left: 0, top: 0, right: 380, bottom: 300 }],
    [icon(-24, 600), B, { left: -1280, top: 0, right: 0, bottom: 984 }], [icon(1256, 664), B, { left: 0, top: 0, right: 1280, bottom: 688 }],
  ];
  const restores = [[{ x: 1500, y: 500 }], [{ x: 1992, y: 1031 }], [{ x: 3500, y: 400 }]];
  const ps = [
    `Add-Type -Path '${path.join(ROOT, "lib", "widget-place.cs")}'`,
    ...cases.map(([i, b, w]) => `$r = [WidgetPlace]::Bubble(${i.x}, ${i.y}, ${i.w}, ${i.h}, ${b.w}, ${b.h}, ${w.left}, ${w.top}, ${w.right}, ${w.bottom}); '' + $r[0] + ' ' + $r[1] + ' ' + [WidgetPlace]::LastDir`),
    ...restores.map(([s]) => `$r = [WidgetPlace]::Restore(${s.x}, ${s.y}, [double[][]]@(,[double[]]@(0, 0, 1920, 1032))); '' + $r[0] + ' ' + $r[1]`),
  ].join("; ");
  const out = spawnSync("powershell", ["-NoProfile", "-NonInteractive", "-Command", `[Threading.Thread]::CurrentThread.CurrentCulture = 'en-US'; ${ps}`], { encoding: "utf8" });
  assert.equal(out.status, 0, out.stderr);
  const lines = out.stdout.trim().split(/\r?\n/);
  const expected = [
    ...cases.map(([i, b, w]) => { const p = placeBubble(i, b, w); return `${p.x} ${p.y} ${p.dir}`; }),
    ...restores.map(([s]) => { const p = restoreIcon(s, [WA]); return `${p.x} ${p.y}`; }),
  ];
  assert.deepEqual(lines, expected);
});

test("el port en C# de la sugerencia (WidgetSuggest) da lo mismo que public/suggest.js: una sola, sin ciclo", { skip: process.platform !== "win32", timeout: 60000 }, async () => {
  const { ghostFor, tabComplete } = await import("../public/suggest.js");
  const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
  const cases = [["", "Gracias"], ["gra", "Gracias"], ["Gracias", "Gracias"], ["Hola che", "Gracias"], ["", ""]];
  const q = (s) => "'" + s.replace(/'/g, "''") + "'";
  const ps = [`Add-Type -Path '${path.join(ROOT, "lib", "widget-place.cs")}'`,
    ...cases.map(([v, s]) => `$t = [WidgetSuggest]::TabComplete(${q(v)}, ${q(s)}); if ($t -eq $null) { $t = '<null>' }; [WidgetSuggest]::GhostFor(${q(v)}, ${q(s)}) + '|' + $t`)].join("; ");
  const out = spawnSync("powershell", ["-NoProfile", "-NonInteractive", "-Command", ps], { encoding: "utf8" });
  assert.equal(out.status, 0, out.stderr);
  const expected = cases.map(([v, s]) => { const t = tabComplete(v, s ? [s] : []); return `${ghostFor(v, s)}|${t ? t.value : "<null>"}`; });
  assert.deepEqual(out.stdout.trim().split(/\r?\n/), expected);
});
