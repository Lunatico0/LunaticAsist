// Arranque: levanta el server oculto si no corre y abre el navegador.
//   node launcher.mjs            abre (y levanta si hace falta)
//   node launcher.mjs --morning  primero chequea activo, vacaciones y día hábil; si no corresponde, no hace nada
//   node launcher.mjs --no-browser
//   node launcher.mjs --work-today  marca "Trabajo hoy" (gana sobre vacaciones y día no hábil hasta las 00:00) y abre normal
import { spawn } from "node:child_process";
import { openSync, appendFileSync, mkdirSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { getSettings, getState, updateState, DATA_DIR } from "./lib/store.mjs";
import { morningShouldStart, assistantStatus, applyWorkToday } from "./lib/schedule.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PORT = Number(process.env.ASISTENTE_PORT || 4521);
const URL_BASE = `http://127.0.0.1:${PORT}`;
const LOG = path.join(DATA_DIR, "launcher.log");
const log = (msg) => { const line = `${new Date().toISOString()} ${msg}\n`; process.stdout.write(line); try { appendFileSync(LOG, line); } catch { /* sin log */ } };

async function healthy() {
  try {
    const r = await fetch(`${URL_BASE}/api/health`, { signal: AbortSignal.timeout(1500) });
    return r.ok;
  } catch { return false; }
}

/** Argumentos de start.bat / launcher.mjs. */
export function parseLauncherArgs(argv) {
  const a = new Set(argv || []);
  return { morning: a.has("--morning"), noBrowser: a.has("--no-browser"), workToday: a.has("--work-today") };
}

/**
 * Marca "Trabajo hoy". Con el server prendido se la pide a él: es el único que escribe state.json
 * (updateState serializa dentro de su proceso; escribir desde acá pisaría lo que él escribe a la vez).
 * Con el server apagado no hay otro escritor y se escribe igual que él, con updateState.
 * Si el server responde error (por ejemplo, uno viejo sin el endpoint) no se escribe por las dudas.
 */
export async function markWorkToday({ isUp = healthy, fetchImpl = fetch, base = URL_BASE, now = new Date() } = {}) {
  if (await isUp()) {
    try {
      const r = await fetchImpl(`${base}/api/work-today`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ on: true }), signal: AbortSignal.timeout(5000) });
      return r.ok ? { ok: true, via: "server" } : { ok: false, via: "server", error: `el server respondió HTTP ${r.status}` };
    } catch (e) {
      return { ok: false, via: "server", error: e.message };
    }
  }
  const st = await updateState((s) => applyWorkToday(s, true, now));
  return { ok: true, via: "local", workToday: st.workToday };
}

function openBrowser() {
  spawn("cmd.exe", ["/c", "start", "", URL_BASE], { detached: true, stdio: "ignore", windowsHide: true }).unref();
}

async function main() {
  mkdirSync(DATA_DIR, { recursive: true });
  const args = parseLauncherArgs(process.argv.slice(2));
  if (args.workToday) {
    const r = await markWorkToday();
    if (r.ok) log(`--work-today: marcado hoy como día de trabajo (${r.via === "server" ? "por el server" : "en state.json"}).`);
    else { log(`--work-today: no se pudo marcar (${r.error}). Si el server es de antes de "Trabajo hoy", reinicialo.`); process.exitCode = 1; }
  }
  if (args.morning) {
    const [settings, state] = await Promise.all([getSettings(), getState()]);
    if (!morningShouldStart(new Date(), settings, state)) {
      log(`--morning: no corresponde arrancar (${assistantStatus(new Date(), settings, state).reason}).`);
      return;
    }
  }
  const already = await healthy();
  if (!already) {
    const out = openSync(path.join(DATA_DIR, "server.log"), "a");
    const child = spawn(process.execPath, [path.join(__dirname, "server.mjs")], { cwd: __dirname, detached: true, windowsHide: true, stdio: ["ignore", out, out] });
    child.unref();
    log(`server lanzado (pid ${child.pid}).`);
    let ok = false;
    for (let i = 0; i < 40 && !ok; i++) { await new Promise((r) => setTimeout(r, 250)); ok = await healthy(); }
    if (!ok) { log("el server no respondió a tiempo: mirá data/server.log."); process.exitCode = 1; return; }
  } else {
    log("el server ya estaba corriendo.");
  }
  // En el arranque automático, si ya estaba abierto no se abre otra pestaña.
  if (args.noBrowser || (args.morning && already)) return;
  openBrowser();
}

// Solo como punto de entrada: importarlo (los tests) no levanta el server ni abre el navegador.
if (import.meta.main) main().catch((e) => { log(`error: ${e.message}`); process.exitCode = 1; });
