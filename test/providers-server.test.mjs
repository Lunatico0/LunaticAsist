import "./helpers/profile.mjs";
// Proveedores de IA en el server: GET /api/providers (estado sin claves), POST /api/providers/:id/test,
// PUT /api/settings con proveedores inválidos y GET /api/generated-images/:name.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const JSON_HEADERS = { "Content-Type": "application/json" };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const SECRET = "secreto-de-prueba-0123456789-no-debe-salir";

test("server: guardar y borrar la clave de un proveedor (nunca en claro, ni en respuestas, ni en settings ni en el archivo)", { timeout: 40000 }, async () => {
  const port = 4691;
  const data = mkdtempSync(path.join(tmpdir(), "asis-provkey-"));
  writeFileSync(path.join(data, "settings.json"), JSON.stringify({ active: true }));
  const KEY = "gsk_clave-de-prueba-ABCDEF123456";
  const server = spawn(process.execPath, [path.join(ROOT, "server.mjs")], {
    env: { ...process.env, ASISTENTE_PORT: String(port), ASISTENTE_DATA: data, ASISTENTE_NO_DESKTOP: "1", GEMINI_API_KEY: "", GROQ_API_KEY: "", OPENROUTER_API_KEY: "", PERPLEXITY_API_KEY: "" },
    stdio: "ignore", windowsHide: true,
  });
  try {
    const base = `http://127.0.0.1:${port}`;
    for (let i = 0; i < 40; i++) { try { if ((await fetch(`${base}/api/health`)).ok) break; } catch { /* arranca */ } await sleep(150); }
    const putKey = (id, key) => fetch(`${base}/api/providers/${id}/key`, { method: "PUT", headers: JSON_HEADERS, body: JSON.stringify({ key }) });
    const statusOf = async (id) => (await (await fetch(`${base}/api/providers`)).json()).providers.find((p) => p.id === id).status;

    // Antes: sin clave de ningún lado.
    const before = await statusOf("groq");
    assert.equal(before.keySaved, false);
    assert.equal(before.keySource, null);

    // PUT: 200 con los últimos 4, sin la clave en la respuesta.
    const r = await putKey("groq", KEY);
    assert.equal(r.status, 200);
    const rt = await r.text();
    assert.ok(!rt.includes(KEY), "la respuesta no trae la clave");
    assert.deepEqual(JSON.parse(rt), { ok: true, keySaved: true, keyLast4: "3456" });

    // GET: keySaved, keySource "guardada", y la clave no sale.
    const gt = await (await fetch(`${base}/api/providers`)).text();
    assert.ok(!gt.includes(KEY), "GET /api/providers no trae la clave");
    const st = await statusOf("groq");
    assert.equal(st.keySaved, true);
    assert.equal(st.keySource, "guardada");
    assert.equal(st.keyLast4, "3456");
    assert.equal(st.usable, true);

    // Ni en settings.json ni en texto plano en el archivo de secretos.
    assert.ok(!readFileSync(path.join(data, "settings.json"), "utf8").includes(KEY));
    const secrets = readFileSync(path.join(data, "secrets", "keys.json"), "utf8");
    assert.ok(!secrets.includes(KEY), "el archivo de secretos no tiene la clave en texto plano");
    assert.ok(secrets.includes("groq"));

    // Clave corta: 400 sin eco de la clave. Id inexistente: 404.
    const short = await putKey("groq", "corta");
    assert.equal(short.status, 400);
    assert.ok(!(await short.text()).includes("corta"));
    assert.equal((await putKey("no-existe", KEY)).status, 404);
    assert.equal((await fetch(`${base}/api/providers/no-existe/key`, { method: "DELETE" })).status, 404);
    assert.equal((await statusOf("groq")).keySaved, true, "la clave corta no pisó la buena");

    // POST test con la clave guardada y sin variable: ya no dice "Falta la clave"; falla por red.
    const ok = { id: "groq", nombre: "Groq", tipo: "openai-compatible", baseUrl: "https://no-existe.invalid/v1", model: "m", apiKeyEnv: "GROQ_API_KEY", capacidades: ["chat"], activo: true };
    const put = await fetch(`${base}/api/settings`, { method: "PUT", headers: JSON_HEADERS, body: JSON.stringify({ providers: [ok] }) });
    assert.equal(put.status, 200);
    const t = await (await fetch(`${base}/api/providers/groq/test`, { method: "POST" })).json();
    assert.equal(t.ok, false);
    assert.equal(t.code, "error", "falla por red: code error");
    assert.equal(typeof t.ms, "number");
    assert.doesNotMatch(t.message, /Falta la clave|Falta la variable/);
    assert.ok(!t.message.includes(KEY));

    // DELETE: keySaved vuelve a false y el test vuelve a pedir la clave.
    const d = await fetch(`${base}/api/providers/groq/key`, { method: "DELETE" });
    assert.equal(d.status, 200);
    assert.deepEqual(await d.json(), { ok: true, keySaved: false });
    const after = await statusOf("groq");
    assert.equal(after.keySaved, false);
    assert.equal(after.keySource, null);
    assert.ok(!readFileSync(path.join(data, "secrets", "keys.json"), "utf8").includes("3456"));
    const t2 = await (await fetch(`${base}/api/providers/groq/test`, { method: "POST" })).json();
    assert.match(t2.message, /Falta la clave/);
    assert.equal(t2.code, "nokey");

    // Borrar el proveedor de la lista borra su clave guardada.
    assert.equal((await putKey("groq", KEY)).status, 200);
    const other = { ...ok, id: "otro", nombre: "Otro" };
    assert.equal((await fetch(`${base}/api/settings`, { method: "PUT", headers: JSON_HEADERS, body: JSON.stringify({ providers: [other] }) })).status, 200);
    const left = JSON.parse(readFileSync(path.join(data, "secrets", "keys.json"), "utf8")).keys || {};
    assert.ok(!("groq" in left), "la clave del proveedor borrado ya no está guardada");
  } finally {
    server.kill();
  }
});

const UI = () => import("../public/providers-ui.js");
const lt = (d) => "23:40";
const P = (o = {}) => ({ id: "groq", nombre: "Groq", tipo: "openai-compatible", baseUrl: "https://x.test", model: "m", apiKeyEnv: "GROQ_API_KEY", capacidades: ["chat"], activo: true, status: { usable: true, keySaved: true, keyLast4: "3456", keySource: "guardada" }, ...o });

test("providers-ui: estado de cada fila (Lista, Falta clave, Sin saldo, Sin uso, Apagada)", async () => {
  const { rowStatus } = await UI();
  const s = (p, test) => rowStatus(p, { localTime: lt, test });
  assert.deepEqual(s(P()), { label: "Lista", tone: "success" });
  assert.deepEqual(s(P({ activo: false })), { label: "Apagada", tone: "neutral" });
  assert.deepEqual(s(P({ status: { keySaved: false, keySource: null } })), { label: "Falta clave", tone: "warning" });
  assert.equal(s(P({ status: { keySaved: false, keySource: "env", usable: true } })).label, "Lista", "con variable de entorno no falta la clave");
  assert.deepEqual(s(P({ status: { keySaved: true, reason: "agotado", exhaustedReason: "billing", exhaustedUntil: "2026-11-27T23:40:00Z" } })), { label: "Sin saldo", tone: "danger" });
  assert.deepEqual(s(P({ status: { keySaved: true, reason: "agotado", exhaustedReason: "cuota", exhaustedUntil: "2026-11-27T23:40:00Z" } })), { label: "Sin uso hasta 23:40", tone: "warning" });
  assert.equal(s(P(), { code: "nobalance" }).label, "Sin saldo");
  assert.equal(s(P(), { code: "limit", resetsAt: "2026-11-27T23:40:00Z" }).label, "Sin uso hasta 23:40");
  assert.equal(s(P(), { code: "ok" }).label, "Lista");
});

test("providers-ui: Ahora responde y su porque", async () => {
  const { nowAnswer } = await UI();
  const ok = { label: "Lista", tone: "success" };
  assert.deepEqual(nowAnswer([{ name: "Claude", status: ok }, { name: "Groq", status: ok }]), { name: "Claude", why: "Es la primera de la lista." });
  assert.deepEqual(nowAnswer([{ name: "Claude", status: { label: "Sin uso hasta 23:40", tone: "warning" } }, { name: "Gemini", status: ok }]), { name: "Gemini", why: "Claude está sin uso hasta 23:40, así que contesta la siguiente lista." });
  assert.deepEqual(nowAnswer([{ name: "Groq", status: { label: "Falta clave", tone: "warning" } }]), { name: null, why: "Ninguna está lista: prendé una y guardale la clave." });
  assert.equal(nowAnswer([]).name, null);
});

test("providers-ui: resultado de Probar en palabras simples", async () => {
  const { probeResult } = await UI();
  assert.deepEqual(probeResult({ ok: true, code: "ok", ms: 900 }, "Groq", lt), { text: "✓ Anda: contestó en 0,9 s", tone: "success" });
  assert.equal(probeResult({ ok: false, code: "nokey" }, "Groq", lt).text, "Falta la clave: pegala arriba.");
  assert.equal(probeResult({ ok: false, code: "badkey" }, "Groq", lt).text, "La clave no anda: borrala y pegá una nueva.");
  const nb = probeResult({ ok: false, code: "nobalance" }, "Groq", lt);
  assert.deepEqual(nb, { text: "Sin saldo: cargá crédito en Groq o dejala apagada.", tone: "danger" });
  assert.equal(probeResult({ ok: false, code: "limit", resetsAt: "2026-11-27T23:40:00Z" }, "Groq", lt).text, "Sin uso hasta 23:40.");
  assert.equal(probeResult({ ok: false, code: "limit" }, "Groq", lt).text, "Sin uso por ahora.");
  assert.equal(probeResult({ ok: false, code: "error", message: "no respondió" }, "Groq", lt).tone, "danger");
});

test("providers-ui: validacion de la clave pegada (20 caracteres, sin espacios)", async () => {
  const { keyProblem } = await UI();
  assert.equal(keyProblem("corta", "Groq"), "Esa clave parece incompleta. Copiala entera desde la página de Groq.");
  assert.equal(keyProblem("a".repeat(10) + " " + "b".repeat(15), "Groq"), "Esa clave parece incompleta. Copiala entera desde la página de Groq.");
  assert.equal(keyProblem("a".repeat(20), "Groq"), "");
  assert.equal(keyProblem("  " + "a".repeat(24) + "  ", "Groq"), "", "los espacios de los bordes se recortan");
});

test("providers-ui: limite de Claude desde el uso y aviso de fallback", async () => {
  const { claudeLimitUntil, fallbackNotice } = await UI();
  const now = new Date("2026-11-27T20:00:00Z");
  assert.equal(claudeLimitUntil(null, now), null);
  assert.equal(claudeLimitUntil({ status: "allowed", windows: { five_hour: { pct: 40, resetsAt: "2026-11-27T23:00:00Z" } } }, now), null);
  assert.equal(claudeLimitUntil({ status: "rejected", windows: { five_hour: { pct: 100, resetsAt: "2026-11-27T23:00:00Z" } } }, now).toISOString(), "2026-11-27T23:00:00.000Z");
  assert.equal(claudeLimitUntil({ status: "allowed", windows: { five_hour: { pct: 100, resetsAt: "2026-11-27T19:00:00Z" } } }, now), null, "ya pasó");
  assert.equal(fallbackNotice({ from: "claude", toName: "Gemini", reason: "limite", resetsAt: "2026-11-27T23:40:00Z" }, { localTime: lt }), "Contestó Gemini: Claude sin uso hasta las 23:40.");
  assert.equal(fallbackNotice({ from: "claude", toName: "Gemini", reason: "limite" }, { localTime: lt }), "Contestó Gemini: Claude sin uso por ahora.");
  assert.equal(fallbackNotice({ from: "groq", toName: "Gemini", reason: "billing" }, { prevName: "Groq", localTime: lt }), "Contestó Gemini: Groq sin saldo.");
  assert.equal(fallbackNotice({ from: "groq", toName: "Gemini", reason: "caido" }, { prevName: "Groq", localTime: lt }), "Contestó Gemini: Groq no respondió.");
});

test("providers-ui: el montaje pinta la fila nueva y la clave nunca aparece", async () => {
  const { mountProviders } = await UI();
  const esc = (s) => String(s ?? "");
  const deps = { api: async () => ({}), toast() {}, btn: (l, o = {}) => `<button ${o.attrs || ""}>${l}</button>`, chip: (t, x) => x, esc, $: () => null, $$: () => [], openDialog() {}, skeleton: () => "", ajField: () => "", ajInput: () => "", localTime: lt, setSettings() {}, claudeState: () => ({ on: true, until: null }), setClaude() {} };
  const box = { innerHTML: "", dataset: {}, addEventListener() {} };
  const prev = globalThis.document;
  globalThis.document = { activeElement: null };
  try {
    for (const [status, want, notWant] of [
      [{ usable: true, keySaved: true, keyLast4: "3456", keySource: "guardada" }, /Clave guardada <span class="mono">····3456<\/span>[\s\S]*Borrar/, /type="password"/],
      [{ keySaved: false, keySource: null }, /type="password"[^>]*autocomplete="off"[^>]*aria-label="Clave de Groq"[\s\S]*Guardar/, /Clave guardada/],
      [{ keySaved: false, keySource: "env", usable: true }, /Lista/, /Usando la variable|Falta clave/],
    ]) {
      const pv = mountProviders({ ...deps, api: async () => ({ providers: [P({ status })] }), $: (sel) => (sel === "#prov-list" ? box : null) });
      await pv.load();
      assert.match(box.innerHTML, want);
      assert.doesNotMatch(box.innerHTML, notWant);
      assert.doesNotMatch(box.innerHTML, /GROQ_API_KEY|https:\/\/x\.test|>m</, "nada tecnico en pantalla");
      assert.match(box.innerHTML, /Usa tu cuenta de Claude\. No necesita clave\./);
      assert.match(box.innerHTML, /Ahora responde/);
      assert.deepEqual(pv.providers().map((p) => p.id), ["groq"]);
    }
  } finally { globalThis.document = prev; }
});

test("server: proveedores de IA (estado sin claves, prueba, validación y imágenes generadas)", { timeout: 40000 }, async () => {
  const port = 4690;
  const data = mkdtempSync(path.join(tmpdir(), "asis-prov-"));
  writeFileSync(path.join(data, "settings.json"), JSON.stringify({ active: true }));
  mkdirSync(path.join(data, "generated-images"));
  const png = Buffer.from("89504e470d0a1a0a", "hex");
  writeFileSync(path.join(data, "generated-images", "20260101-101010-gato.png"), png);
  writeFileSync(path.join(data, "generated-images", "x.exe"), "MZ");
  const server = spawn(process.execPath, [path.join(ROOT, "server.mjs")], {
    env: { ...process.env, ASISTENTE_PORT: String(port), ASISTENTE_DATA: data, ASISTENTE_NO_DESKTOP: "1", GEMINI_API_KEY: SECRET, GROQ_API_KEY: "", OPENROUTER_API_KEY: "", PERPLEXITY_API_KEY: "" },
    stdio: "ignore", windowsHide: true,
  });
  try {
    const base = `http://127.0.0.1:${port}`;
    for (let i = 0; i < 40; i++) { try { if ((await fetch(`${base}/api/health`)).ok) break; } catch { /* arranca */ } await sleep(150); }

    // GET /api/providers: estado de cada uno, nunca el valor de la clave.
    const r = await fetch(`${base}/api/providers`);
    assert.equal(r.status, 200);
    const text = await r.text();
    assert.ok(!text.includes(SECRET), "el valor de la clave no puede salir en el JSON");
    const body = JSON.parse(text);
    assert.ok(Array.isArray(body.providers) && body.providers.length === 4);
    assert.equal("autoFallback" in body, true);
    assert.equal("provider" in body, true);
    const by = Object.fromEntries(body.providers.map((p) => [p.id, p]));
    assert.equal(by.gemini.status.keyDefined, true);
    assert.equal(by.gemini.status.keySource, "guardada", "la variable se migro a clave guardada al arrancar");
    assert.equal(by.gemini.status.keySaved, true);
    assert.equal(by.gemini.status.keyLast4, SECRET.slice(-4));
    assert.equal(by.groq.status.keyDefined, false);
    assert.equal(by.groq.status.reason, "sin-clave");

    // POST test: sin la variable, ok false; id inexistente, 404.
    const t1 = await fetch(`${base}/api/providers/groq/test`, { method: "POST" });
    assert.equal(t1.status, 200);
    const tb = await t1.json();
    assert.equal(tb.ok, false);
    assert.equal(tb.message, "Falta la clave: pegala en Ajustes > Proveedores de IA.");
    assert.equal(tb.code, "nokey");
    assert.equal((await fetch(`${base}/api/providers/no-existe/test`, { method: "POST" })).status, 404);

    // PUT con proveedores inválidos: 400 y no guarda.
    const put = (providers) => fetch(`${base}/api/settings`, { method: "PUT", headers: JSON_HEADERS, body: JSON.stringify({ providers }) });
    const ok = { id: "mio", nombre: "Mío", tipo: "openai-compatible", baseUrl: "https://api.example.com/v1", model: "m", apiKeyEnv: "MIO_API_KEY", capacidades: ["chat"], activo: true };
    const local = await put([{ ...ok, baseUrl: "http://localhost:11434/v1" }]);
    assert.equal(local.status, 400);
    const pegada = await put([{ ...ok, apiKeyEnv: "sk-abcdefghijklmnopqrstuvwxyz0123456789" }]);
    assert.equal(pegada.status, 400);
    assert.ok(!(await pegada.text()).includes("sk-abcdefghijklmnopqrstuvwxyz0123456789"), "la clave pegada no se devuelve");
    const after = await (await fetch(`${base}/api/providers`)).json();
    assert.equal(after.providers.some((p) => p.id === "mio"), false, "lo inválido no se guardó");
    const raw = readFileSync(path.join(data, "settings.json"), "utf8");
    assert.ok(!raw.includes("sk-abcdefgh") && !raw.includes("localhost:11434"));
    // Y uno válido sí se guarda.
    assert.equal((await put([ok])).status, 200);
    assert.deepEqual((await (await fetch(`${base}/api/providers`)).json()).providers.map((p) => p.id), ["mio"]);

    // Imágenes generadas: un archivo válido con su content-type; el resto, 404.
    const img = await fetch(`${base}/api/generated-images/20260101-101010-gato.png`);
    assert.equal(img.status, 200);
    assert.equal(img.headers.get("content-type"), "image/png");
    assert.deepEqual(Buffer.from(await img.arrayBuffer()), png);
    assert.equal((await fetch(`${base}/api/generated-images/..%2Fsettings.json`)).status, 404);
    assert.equal((await fetch(`${base}/api/generated-images/..%2F..%2Fsettings.png`)).status, 404);
    assert.equal((await fetch(`${base}/api/generated-images/x.exe`)).status, 404);
    assert.equal((await fetch(`${base}/api/generated-images/no-esta.png`)).status, 404);
  } finally {
    server.kill();
  }
});

test("server: al arrancar, la clave de una variable de entorno se guarda cifrada y la de un id viejo de Gemini pasa a 'gemini'", { timeout: 40000 }, async () => {
  const port = 4692;
  const data = mkdtempSync(path.join(tmpdir(), "asis-provmig-"));
  writeFileSync(path.join(data, "settings.json"), JSON.stringify({ active: true }));
  const OLDKEY = "AIzaViejaClaveDeGemini-98765432";
  mkdirSync(path.join(data, "secrets"));
  writeFileSync(path.join(data, "secrets", "keys.json"), JSON.stringify({ version: 1, keys: { "gemini-texto": { blob: "fake:" + Buffer.from(OLDKEY).toString("base64"), last4: OLDKEY.slice(-4), savedAt: "2026-11-26T00:00:00.000Z" } } }));
  const server = spawn(process.execPath, [path.join(ROOT, "server.mjs")], {
    env: { ...process.env, ASISTENTE_PORT: String(port), ASISTENTE_DATA: data, ASISTENTE_NO_DESKTOP: "1", GEMINI_API_KEY: "", GROQ_API_KEY: SECRET, OPENROUTER_API_KEY: "", PERPLEXITY_API_KEY: "" },
    stdio: "ignore", windowsHide: true,
  });
  try {
    const base = `http://127.0.0.1:${port}`;
    for (let i = 0; i < 40; i++) { try { if ((await fetch(`${base}/api/health`)).ok) break; } catch { /* arranca */ } await sleep(150); }
    const text = await (await fetch(`${base}/api/providers`)).text();
    assert.ok(!text.includes(SECRET) && !text.includes(OLDKEY), "ninguna clave sale en la API");
    const by = Object.fromEntries(JSON.parse(text).providers.map((p) => [p.id, p]));
    assert.equal(by.groq.status.keySaved, true);
    assert.equal(by.groq.status.keySource, "guardada");
    assert.equal(by.groq.status.keyLast4, SECRET.slice(-4));
    assert.equal(by.gemini.status.keySaved, true);
    assert.equal(by.gemini.status.keyLast4, OLDKEY.slice(-4));
    assert.equal(by.openrouter.status.keySaved, false, "sin variable no se inventa nada");
    const secrets = readFileSync(path.join(data, "secrets", "keys.json"), "utf8");
    assert.ok(!secrets.includes(SECRET) && !secrets.includes(OLDKEY));
    assert.ok(!secrets.includes("gemini-texto"), "el id viejo ya no esta");
    assert.ok(!readFileSync(path.join(data, "settings.json"), "utf8").includes(SECRET));
  } finally {
    server.kill();
  }
});
