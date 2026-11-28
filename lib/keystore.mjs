// Almacén de claves de API de los proveedores de IA, cifradas con DPAPI del usuario actual de Windows.
// Archivo: data/secrets/keys.json = { version: 1, keys: { [providerId]: { blob, last4, savedAt } } }.
// La clave en texto plano NUNCA toca el disco, ni se loguea, ni sale en un error. Solo keys() la devuelve,
// y es para uso interno (resolveApiKey). Hoy hay un solo usuario y un solo archivo.
import { spawn } from "node:child_process";
import path from "node:path";
import { readJson, writeJsonAtomic, DATA_DIR } from "./store.mjs";

const ID_RE = /^[a-z0-9-]{1,40}$/;
const MIN_KEY = 8;
const MAX_KEY = 500;
const WIN_MSG = "El almacén de claves cifrado solo funciona en Windows (DPAPI).";

const validId = (id) => typeof id === "string" && ID_RE.test(id);

// ---------- DPAPI por PowerShell ----------

// Los scripts son fijos: la clave y el blob viajan por STDIN, nunca en los argumentos (se ven en la lista
// de procesos) ni en el entorno del hijo.
const PROTECT_SCRIPT = "$p = [Console]::In.ReadToEnd().Trim(); ConvertTo-SecureString -String $p -AsPlainText -Force | ConvertFrom-SecureString";
const UNPROTECT_SCRIPT = [
  "$b = [Console]::In.ReadToEnd().Trim()",
  "$s = ConvertTo-SecureString $b",
  "$r = [System.Runtime.InteropServices.Marshal]::SecureStringToBSTR($s)",
  "try { [System.Runtime.InteropServices.Marshal]::PtrToStringBSTR($r) } finally { [System.Runtime.InteropServices.Marshal]::ZeroFreeBSTR($r) }",
].join("; ");

/** Corre PowerShell con el script y el texto por stdin. Devuelve stdout. Los errores no traen stderr ni stdout. */
function runPowerShell(script, stdin) {
  return new Promise((resolve, reject) => {
    const child = spawn("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", script], {
      windowsHide: true,
      stdio: ["pipe", "pipe", "pipe"],
    });
    let out = "";
    child.stdout.on("data", (d) => { out += d; });
    child.stderr.on("data", () => {});
    child.on("error", () => reject(new Error("No se pudo correr PowerShell.")));
    child.on("close", (code) => (code === 0 ? resolve(out) : reject(new Error("PowerShell falló al procesar la clave."))));
    child.stdin.on("error", () => {});
    child.stdin.end(String(stdin));
  });
}

/** Cifrado con DPAPI del usuario actual (sin -Key). run y platform se inyectan para los tests. */
export function dpapiCrypto({ run = runPowerShell, platform = process.platform } = {}) {
  const guard = () => { if (platform !== "win32") throw new Error(WIN_MSG); };
  const exec = async (script, input, fail) => {
    let out;
    try { out = await run(script, input); } catch { throw new Error(fail); }
    const text = String(out == null ? "" : out).trim();
    if (!text) throw new Error(fail);
    return text;
  };
  return {
    async protect(plain) { guard(); return exec(PROTECT_SCRIPT, plain, "No se pudo cifrar la clave."); },
    async unprotect(blob) { guard(); return exec(UNPROTECT_SCRIPT, blob, "No se pudo descifrar la clave."); },
  };
}

// ---------- almacén ----------

/** Valida y trimea la clave. Tira Error (sin el valor en el mensaje). */
function cleanKey(key) {
  if (typeof key !== "string") throw new Error("La clave tiene que ser texto.");
  const k = key.trim();
  if (k.length < MIN_KEY || k.length > MAX_KEY) throw new Error(`La clave tiene que tener entre ${MIN_KEY} y ${MAX_KEY} caracteres.`);
  if (/\s/.test(k)) throw new Error("La clave no puede tener espacios ni saltos de línea.");
  return k;
}

export function createKeystore({ file = path.join(DATA_DIR, "secrets", "keys.json"), crypto = dpapiCrypto(), warn = (m) => console.warn(m) } = {}) {
  /** id -> { blob, last4, savedAt, key (en memoria, descifrada; null si el blob no se pudo descifrar) } */
  let entries = new Map();

  const persist = () => {
    const keys = {};
    for (const [id, e] of entries) keys[id] = { blob: e.blob, last4: e.last4, savedAt: e.savedAt };
    return writeJsonAtomic(file, { version: 1, keys });
  };

  return {
    /** Lee el archivo y descifra cada clave. Una entrada que no se descifra se ignora (aviso sin contenido). */
    async load() {
      const next = new Map();
      const raw = await readJson(file, null);
      const keys = raw && typeof raw === "object" && raw.keys && typeof raw.keys === "object" && !Array.isArray(raw.keys) ? raw.keys : {};
      for (const [id, e] of Object.entries(keys)) {
        if (!validId(id) || !e || typeof e !== "object" || typeof e.blob !== "string") continue;
        let key = null;
        try { key = cleanKey(await crypto.unprotect(e.blob)); } catch {
          warn(`Almacén de claves: no se pudo descifrar la clave de "${id}", se ignora.`);
        }
        next.set(id, { blob: e.blob, last4: typeof e.last4 === "string" ? e.last4 : "", savedAt: typeof e.savedAt === "string" ? e.savedAt : null, key });
      }
      entries = next;
    },

    /** Valida, cifra, guarda y actualiza la memoria. Devuelve { hasKey: true, last4 }. */
    async set(providerId, key) {
      if (!validId(providerId)) throw new Error("El id del proveedor no es válido.");
      const k = cleanKey(key);
      let blob;
      // Un cifrador ajeno podría meter la clave en su mensaje: se reemplaza por uno propio.
      try { blob = await crypto.protect(k); } catch (err) {
        throw new Error(err && err.message === WIN_MSG ? WIN_MSG : "No se pudo cifrar la clave.");
      }
      const prev = entries.get(providerId);
      const e = { blob, last4: k.slice(-4), savedAt: new Date().toISOString(), key: k };
      entries.set(providerId, e);
      try { await persist(); } catch (err) {
        if (prev) entries.set(providerId, prev); else entries.delete(providerId);
        throw new Error("No se pudo guardar el almacén de claves.");
      }
      return { hasKey: true, last4: e.last4 };
    },

    async remove(providerId) {
      if (!validId(providerId)) throw new Error("El id del proveedor no es válido.");
      if (!entries.has(providerId)) return;
      const prev = entries.get(providerId);
      entries.delete(providerId);
      try { await persist(); } catch {
        entries.set(providerId, prev);
        throw new Error("No se pudo guardar el almacén de claves.");
      }
    },

    /** { [providerId]: key } solo con las que se descifraron. USO INTERNO: es la clave en claro. */
    keys() {
      const out = {};
      for (const [id, e] of entries) if (e.key) out[id] = e.key;
      return out;
    },

    /** Nunca devuelve la clave. Una entrada que no se pudo descifrar cuenta como sin clave (invalid: true). */
    info(providerId) {
      const e = validId(providerId) ? entries.get(providerId) : null;
      if (!e) return { hasKey: false };
      if (!e.key) return { hasKey: false, invalid: true };
      return { hasKey: true, last4: e.last4, savedAt: e.savedAt };
    },
  };
}

// ---------- singleton ----------

let current = null;
const real = () => (current || (current = createKeystore()));

/** Cambia el almacén del singleton (para los tests). null vuelve al lazy con el DATA_DIR real. */
export function setKeystore(ks) { current = ks || null; }

/** Singleton lazy: delega siempre en el almacén vigente, así setKeystore lo cambia para todos. */
export const keystore = {
  load: () => real().load(),
  set: (id, key) => real().set(id, key),
  remove: (id) => real().remove(id),
  keys: () => real().keys(),
  info: (id) => real().info(id),
};
