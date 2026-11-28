// Sesiones trabadas (3.3): una sesión a la que le pediste algo hace más de 40 minutos, que no
// contestó, cuyo transcript no crece y cuya carpeta no cambia. Si lo último del transcript es un
// tool_use sin su tool_result, está esperando que apruebes un permiso en su terminal. Todo con el
// reloj local, cero tokens: lo corre el tick de los vigías (server.mjs). Lo puro arriba; lo que
// toca disco o procesos (stat, PowerShell) se inyecta, así los tests no tocan nada real.
import { execFile as nodeExecFile } from "node:child_process";
import { stat as fsStat } from "node:fs/promises";
import path from "node:path";
import { isTestServer } from "./claude.mjs";
import { localTime } from "./time.mjs";

export const STUCK_MINUTES = 40;
const MAX_HOURS = 24; // más que eso ya es una sesión inactiva (lib/sessions.mjs)
// Herramientas que corren solas un buen rato sin pedir permiso: no cuentan como permiso pendiente.
const LONG_TOOLS = new Set(["Agent", "Task"]);

const ms = (iso) => (iso ? Date.parse(iso) : NaN);
const keyOf = (name) => String(name || "").replace(/\s+/g, " ").trim().toLowerCase();

/** Barato, sin leer nada: ¿espera respuesta hace más de 40 minutos (y menos de 24 h)? */
export function stuckCandidate(entry, now = new Date(), { minutes = STUCK_MINUTES, maxHours = MAX_HOURS } = {}) {
  if (!entry || entry.closedAt) return false; // una cerrada a mano no se persigue
  const out = ms(entry.lastOutAt), inn = ms(entry.lastInAt);
  if (Number.isNaN(out)) return false;
  if (!Number.isNaN(inn) && inn >= out) return false;
  const age = now.getTime() - out;
  return age > minutes * 60000 && age < maxHours * 3600000;
}

/**
 * ¿Está trabada? transcriptMs: mtime del transcript de la sesión; folderMs: la última actividad
 * de su carpeta (folderActivityMs). Sin uno de los dos no se sabe, y no se marca (mejor callar
 * que avisar de más). pendingTool: { id, name, ts } del transcript (lib/transcripts.mjs) o null.
 * Devuelve { stuck, why, askedAt, pendingPermission, tool }.
 */
export function stuckCheck(entry, { now = new Date(), transcriptMs = null, folderMs = null, pendingTool = null, minutes = STUCK_MINUTES, maxHours = MAX_HOURS } = {}) {
  const askedAt = entry && entry.lastOutAt ? entry.lastOutAt : null;
  const tool = pendingTool && pendingTool.name && !LONG_TOOLS.has(pendingTool.name) ? String(pendingTool.name) : null;
  const res = (stuck, why) => ({ stuck, why, askedAt, pendingPermission: stuck && Boolean(tool), tool: stuck ? tool : null });
  if (!stuckCandidate(entry, now, { minutes, maxHours })) return res(false, "no espera respuesta hace más de 40 minutos");
  const limit = now.getTime() - minutes * 60000;
  if (!Number.isFinite(transcriptMs)) return res(false, "sin transcript");
  if (transcriptMs > limit) return res(false, "el transcript se mueve");
  if (!Number.isFinite(folderMs)) return res(false, "sin carpeta");
  if (folderMs > limit) return res(false, "la carpeta se mueve");
  return res(true, "trabada");
}

/** Entrada para normalizeQueueItem (kind "stuck"). Los botones los pone la UI por el kind. */
export function stuckCard(result, entry, now = new Date()) {
  const name = entry.name;
  const mins = Math.max(0, Math.round((now.getTime() - ms(result.askedAt)) / 60000));
  const asked = localTime(new Date(result.askedAt));
  const title = result.pendingPermission ? `${name} espera que apruebes un permiso` : `${name} no da señales hace ${mins} min`;
  const text = result.pendingPermission
    ? `Le pediste algo a las ${asked} y no contestó. Quedó esperando que apruebes ${result.tool} en su terminal: andá a la terminal y aprobalo o rechazalo.`
    : `Le pediste algo a las ${asked} y no contestó. Su transcript y su carpeta no cambian hace más de ${STUCK_MINUTES} minutos.`;
  return { from: name, project: entry.project || null, kind: "stuck", title, text };
}

/**
 * ¿Hace falta una tarjeta? No si ya hay una de esa sesión creada después del pedido, en el
 * estado que sea: Ignorar (descartarla) la deja callada hasta el próximo pedido.
 */
export function needsStuckCard(queue, name, askedAt) {
  const k = keyOf(name), t = ms(askedAt);
  const items = (queue && Array.isArray(queue.items)) ? queue.items : [];
  return !items.some((i) => i.kind === "stuck" && keyOf(i.from) === k && !(ms(i.createdAt) < t));
}

export const REMIND_TEXT = "¿Cómo vas con lo que te pedí? Si estás esperando que apruebe un permiso o te trabaste en algo, contame en qué estás y qué necesitás.";

/** Recordatorio por el canal que ya existe ("Pedile a <sesión>", ask inyectado). */
export async function remindStuck(item, { ask }) {
  if (!item || item.kind !== "stuck") throw new Error("Solo se le recuerda a una sesión trabada.");
  return ask(item.from, REMIND_TEXT);
}

/**
 * Última actividad de la carpeta (ms) o null si no existe: lo más nuevo entre la carpeta, el log
 * de HEAD de git (commits, checkouts) y los archivos sin commitear del último git status (3.2).
 * No mira .git/index: el propio git status lo reescribe.
 */
export async function folderActivityMs(dir, snap = null, { stat = fsStat } = {}) {
  if (!dir) return null;
  const at = async (p) => { try { return (await stat(p)).mtimeMs; } catch { return null; } };
  const base = await at(dir);
  if (base === null) return null;
  let max = base;
  const paths = [];
  if (snap && snap.repo) paths.push(path.join(dir, ".git", "logs", "HEAD"));
  for (const f of (snap && Array.isArray(snap.files) ? snap.files : [])) paths.push(path.join(dir, String(f).replace(/^"|"$/g, "")));
  for (const p of paths) { const t = await at(p); if (t !== null && t > max) max = t; }
  return max;
}

const psQuote = (s) => `'${String(s).replace(/'/g, "''")}'`;

/**
 * PowerShell que trae al frente la ventana cuyo título tiene el nombre de la sesión y, si no la
 * encuentra, la de Windows Terminal. Salida 0: la de la sesión; 3: solo Windows Terminal; 4: ninguna.
 */
export function focusScript(name) {
  return [
    "$ErrorActionPreference = 'SilentlyContinue'",
    `$pat = '*' + [System.Management.Automation.WildcardPattern]::Escape(${psQuote(name)}) + '*'`,
    "$sh = New-Object -ComObject WScript.Shell",
    "$p = Get-Process | Where-Object { $_.MainWindowHandle -ne 0 -and $_.MainWindowTitle -like $pat } | Select-Object -First 1",
    "if ($p -and $sh.AppActivate($p.Id)) { exit 0 }",
    "$t = Get-Process -Name WindowsTerminal | Where-Object { $_.MainWindowHandle -ne 0 } | Select-Object -First 1",
    "if ($t -and $sh.AppActivate($t.Id)) { exit 3 }",
    "exit 4",
  ].join("\n");
}

/**
 * "Traer su terminal": solo Windows. En el server de test no abre nada. PowerShell con el script
 * codificado (-EncodedCommand, sin shell ni strings armados). Nunca tira.
 * Devuelve { ok, found: "session"|"terminal"|null, skipped?, error? }.
 */
export function focusTerminal(name, { platform = process.platform, execFile = nodeExecFile, testServer = isTestServer() } = {}) {
  if (testServer) return Promise.resolve({ ok: true, skipped: true, found: null });
  if (platform !== "win32") return Promise.resolve({ ok: false, found: null, error: "Traer la terminal solo anda en Windows." });
  const encoded = Buffer.from(focusScript(name), "utf16le").toString("base64");
  return new Promise((resolve) => {
    try {
      execFile("powershell.exe", ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-EncodedCommand", encoded], { windowsHide: true, timeout: 10000 }, (err) => {
        const code = err ? err.code : 0;
        if (code === 0) return resolve({ ok: true, found: "session" });
        if (code === 3) return resolve({ ok: true, found: "terminal" });
        if (code === 4) return resolve({ ok: false, found: null, error: `No encontré la terminal de ${name}.` });
        resolve({ ok: false, found: null, error: `No pude traer la terminal: ${String((err && err.message) || err).slice(0, 200)}` });
      });
    } catch (e) {
      resolve({ ok: false, found: null, error: `No pude traer la terminal: ${String(e.message || e).slice(0, 200)}` });
    }
  });
}
