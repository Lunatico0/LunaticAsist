import "./helpers/profile.mjs";
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, readFileSync, writeFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { createKeystore, dpapiCrypto, setKeystore, keystore } from "../lib/keystore.mjs";

// Cifrado falso: reversible y distinto del texto plano (no es seguridad, es para los tests).
const fakeCrypto = {
  protect: async (plain) => `x:${Buffer.from(String(plain)).toString("base64").split("").reverse().join("")}`,
  unprotect: async (blob) => {
    if (!String(blob).startsWith("x:")) throw new Error("blob invalido");
    return Buffer.from(String(blob).slice(2).split("").reverse().join(""), "base64").toString("utf8");
  },
};

function tmpFile() {
  const dir = mkdtempSync(path.join(tmpdir(), "keystore-"));
  return { dir, file: path.join(dir, "secrets", "keys.json"), done: () => rmSync(dir, { recursive: true, force: true }) };
}

const KEY = "AIzaSyD-ejemplo-de-clave-1234";

test("set, info, keys y remove", async () => {
  const t = tmpFile();
  try {
    const ks = createKeystore({ file: t.file, crypto: fakeCrypto });
    await ks.load();
    assert.deepEqual(ks.info("gemini-texto"), { hasKey: false });
    assert.deepEqual(ks.keys(), {});
    const r = await ks.set("gemini-texto", `  ${KEY}  `);
    assert.deepEqual(r, { hasKey: true, last4: KEY.slice(-4) });
    const i = ks.info("gemini-texto");
    assert.equal(i.hasKey, true);
    assert.equal(i.last4, KEY.slice(-4));
    assert.ok(Number.isFinite(Date.parse(i.savedAt)));
    assert.deepEqual(ks.keys(), { "gemini-texto": KEY });
    await ks.remove("gemini-texto");
    assert.deepEqual(ks.info("gemini-texto"), { hasKey: false });
    assert.deepEqual(ks.keys(), {});
    assert.deepEqual(JSON.parse(readFileSync(t.file, "utf8")).keys, {});
    await ks.remove("no-existe");
  } finally { t.done(); }
});

test("el archivo en disco no contiene la clave en claro y tiene el formato esperado", async () => {
  const t = tmpFile();
  try {
    const ks = createKeystore({ file: t.file, crypto: fakeCrypto });
    await ks.load();
    await ks.set("groq", KEY);
    const raw = readFileSync(t.file, "utf8");
    assert.ok(!raw.includes(KEY), "la clave en claro no puede estar en el archivo");
    assert.ok(!raw.includes(Buffer.from(KEY).toString("base64")), "ni en base64 directo");
    const j = JSON.parse(raw);
    assert.equal(j.version, 1);
    assert.deepEqual(Object.keys(j.keys.groq).sort(), ["blob", "last4", "savedAt"]);
    assert.equal(j.keys.groq.last4, KEY.slice(-4));
    assert.ok(j.keys.groq.blob.startsWith("x:"));
  } finally { t.done(); }
});

test("una instancia nueva carga lo guardado", async () => {
  const t = tmpFile();
  try {
    const a = createKeystore({ file: t.file, crypto: fakeCrypto });
    await a.load();
    await a.set("groq", KEY);
    const b = createKeystore({ file: t.file, crypto: fakeCrypto });
    await b.load();
    assert.deepEqual(b.keys(), { groq: KEY });
    assert.equal(b.info("groq").last4, KEY.slice(-4));
  } finally { t.done(); }
});

test("validacion del largo, de los espacios y del providerId", async () => {
  const t = tmpFile();
  try {
    const ks = createKeystore({ file: t.file, crypto: fakeCrypto });
    await ks.load();
    for (const bad of ["", "corta12", "a".repeat(501), "con espacio 12345", "salto\nde linea1", "tab\taqui12345", null, undefined, 12345678]) {
      await assert.rejects(() => ks.set("groq", bad), Error, JSON.stringify(bad));
    }
    for (const id of ["", "Mayus", "con espacio", "a".repeat(41), "../x", null, undefined]) {
      await assert.rejects(() => ks.set(id, KEY), Error, String(id));
      await assert.rejects(() => ks.remove(id), Error, String(id));
      assert.deepEqual(ks.info(id), { hasKey: false });
    }
    await ks.set("groq", "a".repeat(8));
    await ks.set("openrouter", "b".repeat(500));
    assert.equal(existsSync(t.file), true);
    assert.deepEqual(Object.keys(ks.keys()).sort(), ["groq", "openrouter"]);
  } finally { t.done(); }
});

test("los errores de validacion nunca incluyen la clave", async () => {
  const t = tmpFile();
  try {
    const ks = createKeystore({ file: t.file, crypto: fakeCrypto });
    await ks.load();
    const secreta = "con espacio SECRETA123";
    await assert.rejects(() => ks.set("groq", secreta), (e) => !String(e.message).includes("SECRETA123"));
  } finally { t.done(); }
});

test("un blob corrupto se ignora sin tirar y no tira abajo a los demas", async () => {
  const t = tmpFile();
  try {
    const a = createKeystore({ file: t.file, crypto: fakeCrypto });
    await a.load();
    await a.set("groq", KEY);
    await a.set("openrouter", "sk-or-otra-clave-9999");
    const j = JSON.parse(readFileSync(t.file, "utf8"));
    j.keys.groq.blob = "BASURA";
    writeFileSync(t.file, JSON.stringify(j));
    const avisos = [];
    const b = createKeystore({ file: t.file, crypto: fakeCrypto, warn: (m) => avisos.push(String(m)) });
    await b.load();
    assert.deepEqual(b.keys(), { openrouter: "sk-or-otra-clave-9999" });
    assert.equal(b.info("groq").hasKey, false);
    assert.equal(avisos.length, 1);
    assert.ok(avisos[0].includes("groq"));
    assert.ok(!avisos[0].includes("BASURA") && !avisos[0].includes(KEY));
  } finally { t.done(); }
});

test("archivo ausente, vacio o roto: load no tira", async () => {
  const t = tmpFile();
  try {
    const ks = createKeystore({ file: t.file, crypto: fakeCrypto });
    await ks.load();
    assert.deepEqual(ks.keys(), {});
    const { mkdirSync } = await import("node:fs");
    mkdirSync(path.dirname(t.file), { recursive: true });
    writeFileSync(t.file, "{no es json");
    await ks.load();
    assert.deepEqual(ks.keys(), {});
    writeFileSync(t.file, JSON.stringify({ version: 1, keys: "raro" }));
    await ks.load();
    assert.deepEqual(ks.keys(), {});
  } finally { t.done(); }
});

test("info nunca trae la clave y keys devuelve una copia", async () => {
  const t = tmpFile();
  try {
    const ks = createKeystore({ file: t.file, crypto: fakeCrypto });
    await ks.load();
    await ks.set("groq", KEY);
    assert.ok(!JSON.stringify(ks.info("groq")).includes(KEY));
    assert.ok(!JSON.stringify(await ks.set("groq", KEY)).includes(KEY));
    const k = ks.keys();
    k.groq = "mutada";
    assert.equal(ks.keys().groq, KEY);
  } finally { t.done(); }
});

test("si el cifrado falla, set tira un error sin la clave y no guarda nada", async () => {
  const t = tmpFile();
  try {
    const rota = { protect: async (p) => { throw new Error(`fallo con ${p}`); }, unprotect: fakeCrypto.unprotect };
    const ks = createKeystore({ file: t.file, crypto: rota });
    await ks.load();
    await assert.rejects(() => ks.set("groq", KEY), (e) => !String(e.message).includes(KEY));
    assert.deepEqual(ks.keys(), {});
    assert.equal(existsSync(t.file), false);
  } finally { t.done(); }
});

test("dpapiCrypto: la clave va por stdin y nunca en el script ni en los argumentos", async () => {
  const llamadas = [];
  const run = async (script, stdin) => { llamadas.push({ script, stdin }); return "BLOBCIFRADO\r\n"; };
  const c = dpapiCrypto({ run, platform: "win32" });
  const blob = await c.protect(KEY);
  assert.equal(blob, "BLOBCIFRADO");
  assert.equal(llamadas[0].stdin, KEY);
  assert.ok(!llamadas[0].script.includes(KEY));
  assert.match(llamadas[0].script, /ConvertFrom-SecureString/);
  assert.match(llamadas[0].script, /ReadToEnd/);
  assert.doesNotMatch(llamadas[0].script, /-Key\b/);

  const run2 = async (script, stdin) => { llamadas.push({ script, stdin }); return `${KEY}\r\n`; };
  const c2 = dpapiCrypto({ run: run2, platform: "win32" });
  assert.equal(await c2.unprotect("BLOBCIFRADO"), KEY);
  const u = llamadas.at(-1);
  assert.equal(u.stdin, "BLOBCIFRADO");
  assert.match(u.script, /ConvertTo-SecureString/);
  assert.match(u.script, /SecureStringToBSTR/);
  assert.match(u.script, /ZeroFreeBSTR/);
});

test("dpapiCrypto: fuera de Windows tira el error y no hay respaldo en texto plano", async () => {
  let corrio = false;
  const c = dpapiCrypto({ run: async () => { corrio = true; return ""; }, platform: "linux" });
  const MSG = "El almacén de claves cifrado solo funciona en Windows (DPAPI).";
  await assert.rejects(() => c.protect(KEY), { message: MSG });
  await assert.rejects(() => c.unprotect("x"), { message: MSG });
  assert.equal(corrio, false);
});

test("dpapiCrypto: si PowerShell falla, el error no trae la clave ni la salida", async () => {
  const run = async () => { throw new Error(`salida con ${KEY} y BLOB`); };
  const c = dpapiCrypto({ run, platform: "win32" });
  await assert.rejects(() => c.protect(KEY), (e) => !e.message.includes(KEY) && !e.message.includes("BLOB"));
  await assert.rejects(() => c.unprotect("BLOB"), (e) => !e.message.includes(KEY) && !e.message.includes("BLOB"));
  const vacio = dpapiCrypto({ run: async () => "  \r\n", platform: "win32" });
  await assert.rejects(() => vacio.protect(KEY), Error);
  await assert.rejects(() => vacio.unprotect("x"), Error);
});

test("singleton: setKeystore lo reemplaza", () => {
  const original = keystore;
  const falso = createKeystore({ file: "x", crypto: fakeCrypto });
  setKeystore(falso);
  setKeystore(original);
  assert.ok(original && typeof original.keys === "function");
});

test("ida y vuelta real con DPAPI (solo Windows)", { skip: process.platform !== "win32" }, async () => {
  const c = dpapiCrypto();
  const blob = await c.protect(KEY);
  assert.ok(!blob.includes(KEY));
  assert.ok(blob.length > 40);
  assert.equal(await c.unprotect(blob), KEY);
});
