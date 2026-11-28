// Detección de sesiones de Claude Code vivas. Claude Code deja un archivo por proceso en
// ~/.claude/sessions/<pid>.json; si el proceso crashea el archivo puede quedar, y Windows reusa los pid.
// Por eso una sesión está viva solo si su pid responde Y el procStart del archivo (hora de inicio del
// proceso, FILETIME) coincide con el del proceso que hoy tiene ese pid. Lógica pura más dos helpers de
// I/O (readLiveFiles, readProcStarts) con el run inyectable para los tests.
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { execFile } from "node:child_process";
import { keyOf } from "./sessions.mjs";

export const LIVENESS_GRACE_MS = 3 * 60 * 1000;

const isObj = (v) => v !== null && typeof v === "object" && !Array.isArray(v);
const text = (v) => (typeof v === "string" ? v : "");

/** Un archivo de sesión ya parseado a { pid, sessionId, name, cwd, procStart, status }, o null si es inválido. */
export function parseSessionFile(json) {
  if (!isObj(json)) return null;
  const pid = Number(json.pid);
  if (!Number.isInteger(pid) || pid <= 0) return null;
  const sessionId = text(json.sessionId), name = text(json.name);
  if (!keyOf(name) && !sessionId) return null;
  return { pid, sessionId, name, cwd: text(json.cwd), procStart: json.procStart == null ? "" : String(json.procStart), status: text(json.status) };
}

/**
 * Claves de las sesiones vivas (nombre normalizado y sessionId). procStarts: Map de pid a procStart
 * actual (string) del proceso que hoy tiene ese pid. Viva = el pid está en el Map y el procStart
 * coincide exacto. Si alguno de los dos lados no tiene procStart (null en el Map: fuera de Windows;
 * vacío en el archivo), alcanza con que el pid responda.
 */
export function liveSessions(files, procStarts) {
  const live = new Set();
  for (const f of files || []) {
    if (!f || !procStarts.has(f.pid)) continue;
    const now = procStarts.get(f.pid);
    if (now != null && f.procStart && String(now) !== f.procStart) continue;
    if (keyOf(f.name)) live.add(keyOf(f.name));
    if (f.sessionId) live.add(f.sessionId);
  }
  return live;
}

const lastMs = (e) => Math.max(...[e.lastInAt, e.lastOutAt].map((x) => (x ? Date.parse(x) : NaN)).filter((n) => !Number.isNaN(n)), -Infinity);

/**
 * Qué cerrar y qué reabrir. close: entradas no cerradas, sin clave viva y con última actividad (in, out
 * u open) de hace más de graceMs: el archivo de una sesión recién abierta tarda en aparecer. reopen:
 * cerradas por "auto" que vuelven a estar vivas. Una cerrada a mano ("usuario") nunca se reabre por acá.
 * seen (opcional): claves que alguna vez se vieron vivas en la carpeta. Si viene, solo se cierran esas:
 * una entrada que solo llega por agent-reply (nunca tuvo archivo) sigue con su estado de siempre.
 */
export function livenessActions(entries, liveKeys, now, { graceMs = LIVENESS_GRACE_MS, seen } = {}) {
  const close = [], reopen = [];
  for (const e of entries || []) {
    const alive = liveKeys.has(keyOf(e.name));
    if (e.closedAt) { if (e.closedBy === "auto" && alive) reopen.push(e.name); continue; }
    if (seen && !seen.has(keyOf(e.name))) continue;
    if (!alive && now - lastMs(e) > graceMs) close.push(e.name);
  }
  return { close, reopen };
}

/** Los *.json válidos de la carpeta. Tolera rotos o a medio escribir. Carpeta ilegible: null (ante la duda, no se cierra nada). */
export function readLiveFiles(dir) {
  let names;
  try { names = readdirSync(dir); } catch { return null; }
  const out = [];
  for (const n of names) {
    if (!n.endsWith(".json")) continue;
    try { const f = parseSessionFile(JSON.parse(readFileSync(path.join(dir, n), "utf8"))); if (f) out.push(f); } catch { /* roto o a medio escribir */ }
  }
  return out;
}

const defaultRun = (cmd, args) => new Promise((resolve, reject) => {
  execFile(cmd, args, { windowsHide: true, timeout: 15000, maxBuffer: 1024 * 1024 }, (err, stdout) => (err ? reject(err) : resolve(String(stdout))));
});

/**
 * Map de pid a procStart actual. En Windows, UNA llamada de PowerShell para todos los pid; un pid sin
 * proceso no aparece. Si PowerShell falla devuelve null (no se cierra nada). Fuera de Windows:
 * process.kill(pid, 0) y procStart null, así que vale como viva si el archivo existe y el pid responde.
 */
export async function readProcStarts(pids, { run = defaultRun, platform = process.platform } = {}) {
  const list = [...new Set((pids || []).filter((p) => Number.isInteger(p) && p > 0))];
  const out = new Map();
  if (!list.length) return out;
  if (platform !== "win32") {
    for (const pid of list) {
      try { process.kill(pid, 0); out.set(pid, null); } catch (e) { if (e && e.code === "EPERM") out.set(pid, null); }
    }
    return out;
  }
  const script = `Get-Process -Id ${list.join(",")} -ErrorAction SilentlyContinue | ForEach-Object { "$($_.Id) $($_.StartTime.ToFileTimeUtc())" }`;
  let stdout;
  try { stdout = await run("powershell", ["-NoProfile", "-NonInteractive", "-Command", script]); } catch { return null; }
  for (const line of String(stdout).split(/\r?\n/)) {
    const m = /^\s*(\d+)\s+(\d+)\s*$/.exec(line);
    if (m) out.set(Number(m[1]), m[2]);
  }
  return out;
}
