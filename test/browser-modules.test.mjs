// Lo que importa el navegador tiene que servirlo el server: cada módulo de public/ está en STATIC,
// cada /lib/x.mjs tiene su ruta, y un lib servido solo importa otros libs servidos (nada de node:). Un import() dinámico de un lib es a propósito: time.mjs carga el perfil solo en Node.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const server = readFileSync(path.join(ROOT, "server.mjs"), "utf8");
const staticPaths = new Set([...server.matchAll(/^\s+"(\/[\w.-]+)": \[/gm)].map((m) => m[1]));
const servedLibs = new Set([...server.matchAll(/pathname === "\/lib\/([\w-]+\.mjs)"/g)].map((m) => m[1]));
const staticImportsOf = (src) => [...src.matchAll(/(?:^|\n)\s*import\s[^;]*?from\s+"([^"]+)"/g)].map((m) => m[1]);
const importsOf = (src) => [...src.matchAll(/(?:^|\n)\s*import\s[^;]*?from\s+"([^"]+)"|import\(\s*"([^"]+)"\s*\)/g)].map((m) => m[1] || m[2]);

test("public/: cada import del navegador lo sirve el server", () => {
  for (const f of readdirSync(path.join(ROOT, "public")).filter((n) => n.endsWith(".js"))) {
    for (const spec of importsOf(readFileSync(path.join(ROOT, "public", f), "utf8"))) {
      if (spec.startsWith("/lib/")) assert.ok(servedLibs.has(spec.slice(5)), `${f} importa ${spec} y no tiene ruta`);
      else assert.ok(staticPaths.has("/" + spec.replace(/^\.?\//, "")), `${f} importa ${spec} y no está en STATIC`);
    }
  }
});

test("lib servido al navegador: solo importa otros libs servidos", () => {
  for (const lib of servedLibs) {
    for (const spec of staticImportsOf(readFileSync(path.join(ROOT, "lib", lib), "utf8"))) {
      assert.ok(spec.startsWith("./") && servedLibs.has(spec.slice(2)), `lib/${lib} importa ${spec}: el navegador no lo puede cargar`);
    }
  }
});
