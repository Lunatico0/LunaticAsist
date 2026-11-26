// Proceso vivo del chat: UN claude -p de larga vida por la conversación activa, con
// --input-format stream-json. El usuario le escribe por stdin y, mientras vive, la sesión
// tiene inbox: un SendMessage de otra sesión la despierta sola (spike 18/11: probado).
// Los despertares automáticos tienen tope diario; pasado el tope se cierra y las sesiones
// caen al buzón HTTP (lib/agentinbox.mjs), que no gasta.
import { spawn } from "node:child_process";
import { open, stat } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { CHAT_PERMISSIONS, CHAT_DENY, LEAN_SETTINGS, mapStreamEvent, killTree, resolveClaudeBin, emitRateLimit, cleanClaudeEnv, assistantName, isTestServer } from "./claude.mjs";
import { detectUsageLimit } from "./limits.mjs";
import { nextBackoff } from "./uiawatch.mjs";

// Un nombre por conversación (ver claude.mjs): las sesiones le contestan al de SU conversación.
export { assistantName };

export function buildLiveArgs({ convId, sessionId, resume, systemPrompt, model }) {
  const a = ["-p", "--input-format", "stream-json", "--output-format", "stream-json", "--verbose", "--include-partial-messages",
    ...CHAT_PERMISSIONS,
    "--disallowedTools", CHAT_DENY.join(","),
    "--append-system-prompt", systemPrompt, "--system-prompt-snapshot", "off", "--name", assistantName(convId),
    "--settings", JSON.stringify(LEAN_SETTINGS)];
  if (resume) a.push("--resume", sessionId); else a.push("--session-id", sessionId);
  if (model) a.push("--model", model);
  return a;
}

export const userLine = (text) => JSON.stringify({ type: "user", message: { role: "user", content: String(text) } }) + "\n";

export function wakeAllowed(counter, today, max) {
  if (!(max > 0)) return false;
  return !counter || counter.date !== today || counter.count < max;
}
export function countWake(counter, today) {
  return { date: today, count: counter && counter.date === today ? counter.count + 1 : 1 };
}

/** El costo de un despertar (ya es delta) suma al total de la conversación. Muta conv. */
export function applyWakeCost(conv, cost) {
  if (typeof cost === "number" && Number.isFinite(cost)) conv.claudeCostTotal = (conv.claudeCostTotal || 0) + cost;
  return conv;
}

/**
 * Qué hacer con el proceso vivo ante un pedido: "stop" | "keep" | "start".
 * Un vivo que ya corre se queda en su conversación aunque se pida otra: reiniciarlo
 * cuesta todo el contexto de nuevo; el turno de la otra va por --resume.
 */
export function liveDecision({ ok, conv, alive, liveConvId, busy }) {
  if (!ok || !conv) return alive ? "stop" : "keep";
  if (alive) return "keep";
  if (busy) return "keep"; // no se corta un turno en curso
  return "start";
}

/** Último mensaje de otra sesión en el texto de un transcript (líneas JSON). */
export function lastPeerMessage(text) {
  const lines = String(text || "").split("\n");
  for (let i = lines.length - 1; i >= 0; i--) {
    const l = lines[i];
    if (!l.includes('"peer"')) continue;
    let o; try { o = JSON.parse(l); } catch { continue; }
    const origin = (o.origin && o.origin.kind === "peer" && o.origin)
      || (o.type === "attachment" && o.attachment && o.attachment.origin && o.attachment.origin.kind === "peer" && o.attachment.origin);
    if (origin) return { from: String(origin.name || "otra sesión"), text: String(origin.body ?? ""), msgId: origin.msg_id || null };
  }
  return null;
}

/** Carpeta de transcripts de Claude Code para un cwd ("C:\\ws\\acme" -> "C--ws-acme"). */
export function transcriptPath(cwd, sessionId) {
  const folder = path.resolve(cwd).replace(/[^A-Za-z0-9]/g, "-");
  return path.join(os.homedir(), ".claude", "projects", folder, `${sessionId}.jsonl`);
}
async function readTail(file, bytes = 256 * 1024) {
  try {
    const st = await stat(file);
    const fh = await open(file, "r");
    try {
      const len = Math.min(bytes, st.size);
      const buf = Buffer.alloc(len);
      await fh.read(buf, 0, len, st.size - len);
      return buf.toString("utf8");
    } finally { await fh.close(); }
  } catch { return ""; }
}

/**
 * Un proceso vivo. onWake({ text, from, cost, usage }) cuando terminó un turno que NO pidió
 * el usuario (lo despertó otra sesión). onExit(reason) cuando se cerró solo.
 */
export class LiveChat {
  constructor({ cwd, onWake = () => {}, onExit = () => {}, log = () => {}, spawnFn = spawn }) {
    this.cwd = cwd; this.onWake = onWake; this.onExit = onExit; this.log = log; this.spawnFn = spawnFn;
    this.child = null; this.convId = null; this.sessionId = null; this.turn = null; this.wake = null;
    this.costTotal = 0; this.primed = false; this.sessionExists = false; this.restarts = 0; this.startedAt = null; this.stopping = false; this.lastError = null; this.buf = "";
  }
  get alive() { return Boolean(this.child && this.child.exitCode === null && !this.child.killed); }
  get busy() { return Boolean(this.turn || this.wake); }
  get stats() {
    return { running: this.alive, name: assistantName(this.convId), convId: this.convId, pid: this.child ? this.child.pid : null, startedAt: this.startedAt, restarts: this.restarts, busy: this.busy, error: this.lastError };
  }

  // costBase: acumulado de la sesión ya registrado. El total_cost_usd de claude es acumulado
  // y vuelve con --resume, así que el delta del primer turno se mide contra esa base.
  // primed: el systemPrompt ya trae el contexto de la sesión liviana (chat.liveSystemPrompt).
  start({ convId, sessionId, resume, systemPrompt, model, costBase, primed = false }) {
    // Misma conversación pero otra sesión (la reanudación liviana la rotó): se reinicia en la nueva.
    if (this.alive && this.convId === convId && this.sessionId === sessionId) return true;
    this.stop(this.alive && this.convId === convId ? "sesión nueva liviana" : "otra conversación");
    const bin = resolveClaudeBin();
    if (!bin) {
      if (isTestServer()) console.error(`claude: bloqueado en server de test (vivo, pid ${process.pid})`);
      this.lastError = "No encontré claude.exe."; return false;
    }
    this.convId = convId; this.sessionId = sessionId; this.stopping = false; this.buf = "";
    this.costTotal = resume && typeof costBase === "number" && Number.isFinite(costBase) ? costBase : 0;
    this.primed = Boolean(primed);
    // ¿La sesión ya existe en Claude? Retomada sí; una nueva (--session-id) recién después de su primer result.
    this.sessionExists = Boolean(resume);
    this.spec = { convId, sessionId, resume, systemPrompt, model, primed: this.primed };
    const child = this.spawnFn(bin, buildLiveArgs({ convId, sessionId, resume, systemPrompt, model }), { cwd: this.cwd, windowsHide: true, stdio: ["pipe", "pipe", "pipe"], env: cleanClaudeEnv() });
    this.child = child; this.startedAt = new Date().toISOString(); this.lastError = null;
    let stderr = "";
    child.stdout.setEncoding("utf8");
    child.stdout.on("data", (chunk) => {
      this.buf += chunk;
      let i;
      while ((i = this.buf.indexOf("\n")) >= 0) {
        const line = this.buf.slice(0, i).trim();
        this.buf = this.buf.slice(i + 1);
        if (!line) continue;
        let ev; try { ev = JSON.parse(line); } catch { continue; }
        this.onEvent(ev);
      }
    });
    child.stderr.setEncoding("utf8");
    child.stderr.on("data", (c) => { stderr = (stderr + c).slice(-8000); });
    child.stdin.on("error", () => {});
    child.on("error", (e) => { this.lastError = String(e.message || e); });
    child.on("close", (code) => {
      if (this.child !== child) return;
      this.child = null;
      const t = this.turn; this.turn = null; this.wake = null;
      if (t) t.resolve({ code, limited: t.limited || detectUsageLimit(stderr).limited, resetsAt: t.resetsAt, stderr, result: null, timedOut: false, cancelled: t.cancelled, live: true });
      if (!this.stopping) {
        this.lastError = `Se cerró solo (código ${code}). ${stderr.slice(-300)}`.trim();
        this.log(`vivo: ${this.lastError}`);
        this.onExit("murió");
      }
    });
    this.log(`vivo: arrancó ${assistantName(convId)} para ${convId} (${resume ? "retoma" : "sesión nueva"})`);
    return true;
  }

  /**
   * Reinicia con la misma conversación, con espera creciente. --resume solo si la sesión ya existe:
   * una sesión liviana recién rotada que murió antes de su primer turno no tiene qué retomar y
   * --resume fallaría; vuelve con --session-id, el mismo systemPrompt y el mismo primed.
   */
  restartLater() {
    if (!this.spec || this.stopping) return;
    const wait = nextBackoff(this.restarts++);
    setTimeout(() => {
      if (this.alive || this.stopping || !this.spec) return;
      const resume = Boolean(this.sessionExists);
      this.start({ ...this.spec, resume, ...(resume ? { costBase: this.costTotal } : {}) });
    }, wait);
  }

  stop(reason = "") {
    this.stopping = true;
    this.spec = null;
    if (this.child) {
      const c = this.child;
      try { c.stdin.end(); } catch { /* ya cerrado */ }
      setTimeout(() => { if (c.exitCode === null) killTree(c); }, 3000);
      this.log(`vivo: cerrado${reason ? " (" + reason + ")" : ""}`);
    }
  }

  onEvent(ev) {
    emitRateLimit(ev);
    const mapped = mapStreamEvent(ev);
    // Eventos sueltos sin turno (init, hooks, lifecycle) no abren un despertar: solo lo que trae contenido.
    if (!this.turn && !this.wake && !mapped.length) return;
    const target = this.turn || this.wake || (this.wake = { text: "", sawDelta: false, startedAt: Date.now() });
    for (const m of mapped) {
      if (m.kind === "limit") { target.limited = true; target.resetsAt = m.resetsAt || target.resetsAt; }
      if (target === this.turn) { this.turn.onEvent(m); }
      else {
        if (m.kind === "delta") { target.sawDelta = true; target.text += m.text; }
        else if (m.kind === "text" && !target.sawDelta) target.text += m.text;
        else if (m.kind === "turn" && target.text && !target.text.endsWith("\n\n")) { target.text += "\n\n"; target.sawDelta = false; }
      }
      if (m.kind === "result") {
        this.sessionExists = true; // un turno completo (del usuario o un despertar) ya escribió la sesión
        const delta = typeof m.cost === "number" ? Math.max(0, m.cost - this.costTotal) : undefined;
        if (typeof m.cost === "number") this.costTotal = m.cost;
        const result = { ...m, cost: delta };
        if (target === this.turn) {
          const t = this.turn; this.turn = null;
          t.resolve({ code: 0, limited: Boolean(t.limited), resetsAt: t.resetsAt || null, stderr: "", result, timedOut: false, cancelled: false, live: true });
        } else {
          const w = this.wake; this.wake = null;
          this.handleWake(w, result).catch((e) => this.log(`vivo: despertar: ${e.message}`));
        }
      }
    }
  }

  async handleWake(w, result) {
    const peer = lastPeerMessage(await readTail(transcriptPath(this.cwd, this.sessionId)));
    this.onWake({ convId: this.convId, text: (w.text || String(result.text || "")).trim(), from: peer ? peer.from : null, peerText: peer ? peer.text : null, cost: result.cost, usage: result.usage, ok: result.ok, limited: Boolean(w.limited) });
  }

  /** Un turno del usuario. Misma forma que runClaude: { promise, cancel }. */
  run({ prompt, onEvent = () => {}, timeoutMs = 6 * 60 * 1000 }) {
    if (!this.alive) return null;
    if (this.turn) return null;
    let resolve;
    const promise = new Promise((r) => { resolve = r; });
    const turn = { onEvent, resolve: null, limited: false, resetsAt: null, cancelled: false };
    const timer = setTimeout(() => { turn.cancelled = true; this.lastError = "Turno demasiado largo: reinicio el proceso vivo."; killTree(this.child); }, timeoutMs);
    turn.resolve = (v) => { clearTimeout(timer); resolve(v); };
    this.turn = turn;
    this.child.stdin.write(userLine(prompt), "utf8");
    return {
      promise,
      cancel: () => { turn.cancelled = true; if (this.child) killTree(this.child); },
    };
  }
}
