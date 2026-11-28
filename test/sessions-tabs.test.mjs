import "./helpers/profile.mjs";
// A4, Sesiones con pestañas: la memoria del proyecto como lista (agregar y borrar un ítem, sin pisar
// lo que sumó el chat), la pestaña que queda elegida y qué hace un chip de receta. Lo del navegador
// vive en public/app.js, que no se puede importar en Node: se toma el texto de cada función y se evalúa sola.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, readFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { memoryItems, removeMemoryLine } from "../lib/memory.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const src = readFileSync(path.join(ROOT, "public", "app.js"), "utf8");
const JSON_HEADERS = { "Content-Type": "application/json" };

function pick(name) {
  const m = new RegExp(`(?:^|\\n)((?:async )?function ${name}\\(.*?\\r?\\n}|const ${name} = .*?;)(?=\\r?\\n)`, "s").exec(src);
  assert.ok(m, `public/app.js tiene ${name}`);
  return m[1];
}
function load(names, ret) {
  return new Function(`${names.map(pick).join("\n")}\nreturn ${ret};`)();
}

test("memoryItems: una fila por línea con texto, sin la viñeta; guarda la línea original", () => {
  assert.deepEqual(memoryItems("- El deploy es los martes\n\n* Acme es piloto\nSin viñeta\n"), [
    { text: "El deploy es los martes", line: "- El deploy es los martes" },
    { text: "Acme es piloto", line: "* Acme es piloto" },
    { text: "Sin viñeta", line: "Sin viñeta" },
  ]);
  assert.deepEqual(memoryItems(""), []);
  assert.deepEqual(memoryItems("   \n\n"), []);
});

test("removeMemoryLine: saca solo esa línea (la primera igual) y avisa si ya no estaba", () => {
  const text = "- uno\n- dos\n- uno\n";
  assert.deepEqual(removeMemoryLine(text, "- uno"), { text: "- dos\n- uno\n", removed: true });
  assert.deepEqual(removeMemoryLine("- uno\n", "- uno"), { text: "", removed: true });
  assert.deepEqual(removeMemoryLine(text, "- tres"), { text, removed: false });
  assert.deepEqual(removeMemoryLine(text, ""), { text, removed: false });
});

test("la pestaña elegida: solo las cuatro conocidas, Conversación por defecto, flechas con vuelta, Inicio y Fin", () => {
  const { sesTabValue, sesTabMove, SES_TABS } = load(["SES_TABS", "sesTabValue", "sesTabMove"], "{ SES_TABS, sesTabValue, sesTabMove }");
  assert.deepEqual(SES_TABS.map((t) => t.value), ["conversacion", "cambios", "memoria", "vista"]);
  assert.deepEqual(SES_TABS.map((t) => t.label), ["Conversación", "Cambios", "Memoria del proyecto", "Vista"]);
  assert.equal(sesTabValue("cambios"), "cambios");
  assert.equal(sesTabValue("mensajes"), "conversacion", "el valor viejo no rompe");
  assert.equal(sesTabValue(undefined), "conversacion");
  assert.equal(sesTabMove("conversacion", "ArrowRight"), "cambios");
  assert.equal(sesTabMove("vista", "ArrowRight"), "conversacion");
  assert.equal(sesTabMove("conversacion", "ArrowLeft"), "vista");
  assert.equal(sesTabMove("cambios", "Home"), "conversacion");
  assert.equal(sesTabMove("cambios", "End"), "vista");
  assert.equal(sesTabMove("cambios", "Enter"), null, "otra tecla no mueve");
});

test("chip de receta: sin huecos la manda, con huecos abre el diálogo con esa receta ya elegida", () => {
  const { recipeChipAction } = load(["recipeChipAction"], "{ recipeChipAction }");
  assert.deepEqual(recipeChipAction({ id: "tests", holes: [] }), { kind: "send", id: "tests" });
  assert.deepEqual(recipeChipAction({ id: "revisar-pr", holes: ["pr"] }), { kind: "dialog", id: "revisar-pr" });
  assert.deepEqual(recipeChipAction({ id: "x" }), { kind: "send", id: "x" }, "sin lista de huecos cuenta como sin huecos");
});

test("server: memoria del proyecto como ítems (GET con items, agregar, borrar, tope) sin pisar el archivo entero", { timeout: 40000 }, async () => {
  const port = 4685;
  const data = mkdtempSync(path.join(tmpdir(), "asis-memitems-"));
  writeFileSync(path.join(data, "settings.json"), JSON.stringify({ active: true, workdays: [0, 1, 2, 3, 4, 5, 6], liveChat: false }));
  const server = spawn(process.execPath, [path.join(ROOT, "server.mjs")], {
    env: { ...process.env, ASISTENTE_PORT: String(port), ASISTENTE_DATA: data, ASISTENTE_NO_DESKTOP: "1" }, stdio: "ignore", windowsHide: true,
  });
  try {
    const base = `http://127.0.0.1:${port}`;
    for (let i = 0; i < 40; i++) { try { if ((await fetch(`${base}/api/health`)).ok) break; } catch { /* arranca */ } await new Promise((r) => setTimeout(r, 150)); }
    const post = (p, body) => fetch(`${base}${p}`, { method: "POST", headers: JSON_HEADERS, body: JSON.stringify(body) });
    const file = path.join(data, "memory", "Peluqueria.md");

    let j = await (await fetch(`${base}/api/memory/Peluqueria`)).json();
    assert.deepEqual(j.items, []);

    const a = await post("/api/memory/Peluqueria/items", { text: "El deploy es los martes" });
    assert.equal(a.status, 200);
    j = await a.json();
    assert.deepEqual(j.items.map((i) => i.text), ["El deploy es los martes"]);
    await post("/api/memory/Peluqueria/items", { text: "Acme es piloto" });
    assert.equal(readFileSync(file, "utf8"), "- El deploy es los martes\n- Acme es piloto\n");

    assert.equal((await post("/api/memory/Peluqueria/items", { text: "   " })).status, 400);
    assert.equal((await post("/api/memory/Peluqueria/items", { text: "x".repeat(501) })).status, 400);
    assert.equal((await post("/api/memory/Peluqueria/items", {})).status, 400);

    // Alguien edita el archivo por fuera (el chat suma una línea): borrar una por una no pisa la otra.
    writeFileSync(file, "- El deploy es los martes\n- Acme es piloto\n- Sumada por el chat\n");
    const d = await post("/api/memory/Peluqueria/items/delete", { line: "- Acme es piloto" });
    assert.equal(d.status, 200);
    j = await d.json();
    assert.deepEqual(j.items.map((i) => i.text), ["El deploy es los martes", "Sumada por el chat"]);
    assert.equal((await post("/api/memory/Peluqueria/items/delete", { line: "- Acme es piloto" })).status, 404, "ya no estaba");
    assert.equal((await post("/api/memory/Peluqueria/items/delete", {})).status, 400);

    // Borrar el último deja el proyecto sin archivo; el PUT de siempre (el diálogo viejo) sigue andando.
    await post("/api/memory/Peluqueria/items/delete", { line: "- El deploy es los martes" });
    await post("/api/memory/Peluqueria/items/delete", { line: "- Sumada por el chat" });
    assert.equal(existsSync(file), false);
    const put = await fetch(`${base}/api/memory/Peluqueria`, { method: "PUT", headers: JSON_HEADERS, body: JSON.stringify({ text: "- Texto entero\n" }) });
    assert.equal(put.status, 200);
    assert.deepEqual((await put.json()).items.map((i) => i.text), ["Texto entero"]);

    // El tope de palabras se respeta: no se recorta, se avisa.
    writeFileSync(file, `- ${"palabra ".repeat(1499)}\n`);
    assert.equal((await post("/api/memory/Peluqueria/items", { text: "una dos tres" })).status, 400);
  } finally {
    server.kill();
  }
});
