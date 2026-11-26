// Lee los transcripts de Claude Code (~/.claude/projects/<carpeta>/<sesion>.jsonl)
// y arma la línea de tiempo de mensajes entre sesiones.
//
// Formato real (CLI 2.1.280):
// - Saliente: línea "assistant" con tool_use name "SendMessage", input { to, message, summary }.
//   Su tool_result (línea "user") trae JSON con msg_id.
// - Entrante: línea "user" (content string, isMeta) o "attachment" queued_command, ambas con
//   origin { kind: "peer", msg_id, name, body }. Las "queue-operation" repiten el texto: se ignoran.
// - El nombre propio de una sesión solo aparece en un resultado de ListAgents:
//   "This session is acme-54 [fa74bd]". Si no está, se deduce por msg_id: el msg_id del
//   saliente es el mismo que el del entrante en la otra sesión.
import { createReadStream } from "node:fs";
import { readdir, stat } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { getProfile } from "./profile.mjs";

const PROFILE = getProfile();
// Nombre lindo por carpeta de repo (claves en minúsculas), del perfil (projects.names).
const PROJECT_NAMES = PROFILE.projects.names;
// Carpeta de transcripts del workspace: Claude Code cambia todo lo que no es letra o número por "-"
// ("C:\ws\acme" -> "C--ws-acme").
const WORKSPACE_FOLDER = PROFILE.workspace.cwd.replace(/[^a-zA-Z0-9]/g, "-").toLowerCase();
const WORKSPACE_KEY = path.basename(PROFILE.workspace.cwd).toLowerCase();
const escRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
// Carpetas que agrupan repos dentro del workspace (projects.groupFolders): se sacan del nombre.
const GROUP_RE = PROFILE.projects.groupFolders.length ? new RegExp(`^(${PROFILE.projects.groupFolders.map(escRe).join("|")})-`, "i") : null;
// Fuera del workspace: se saca la unidad y la carpeta madre del workspace ("C--ws-personal-blog" -> "personal-blog").
const PARENT = path.basename(path.dirname(PROFILE.workspace.cwd)).replace(/[^a-zA-Z0-9]/g, "-");
const PARENT_RE = PARENT ? new RegExp(`^${escRe(PARENT)}-`, "i") : /(?!)/;

/** "c--ws-acme-Kiosko-kiosko-minipos" -> { key: "kiosko-minipos", name: "Kiosko MiniPOS" } */
export function projectFromFolder(folder) {
  const raw = String(folder);
  const low = raw.toLowerCase();
  if (low === WORKSPACE_FOLDER) return { key: WORKSPACE_KEY, name: PROFILE.projects.root };
  if (low.startsWith(`${WORKSPACE_FOLDER}-`)) {
    let s = raw.slice(WORKSPACE_FOLDER.length + 1);
    if (GROUP_RE) s = s.replace(GROUP_RE, "");
    const key = s.toLowerCase();
    return { key, name: PROJECT_NAMES[key] || s };
  }
  const s = raw.replace(/^[a-zA-Z]--/, "").replace(PARENT_RE, "");
  const key = s.toLowerCase();
  const i = s.indexOf("-");
  return { key, name: i > 0 ? `${s.slice(0, i)} ${s.slice(i + 1)}` : s };
}

/** "kiosko-minipos-e5" -> "Kiosko MiniPOS" (para sesiones cuyo transcript no tenemos). */
export function projectFromSessionName(name) {
  const key = String(name).replace(/-[0-9a-f]{2,8}$/i, "").toLowerCase();
  return PROJECT_NAMES[key] || key;
}

/** Destinos que son subagentes del mismo proceso, no otras sesiones. */
export function isSubagentTarget(to) {
  return to === "main" || /^a[0-9a-f]{15,}$/.test(String(to));
}

function resultText(c) {
  if (typeof c === "string") return c;
  if (Array.isArray(c)) return c.map((b) => (b && typeof b.text === "string" ? b.text : "")).join("\n");
  return "";
}

const SELF_RE = /This session is ([\w.-]+) \[/;

/** Extractor con estado: el tool_result con el msg_id puede llegar en otra lectura. */
export class Extractor {
  constructor() {
    this.records = [];
    this.pending = new Map(); // tool_use_id -> record saliente
    this.seenIn = new Set();
    this.self = null;
    this.cwd = null; // carpeta de la sesión (campo cwd de cada línea): para git por proyecto (3.2)
    this.agentName = null; // nombre de claude --name (registro "agent-name"): para sesiones trabadas (3.3)
    this.openTools = new Map(); // tool_use_id -> { name, ts } sin su tool_result todavía (3.3)
  }

  /** El último tool_use sin su tool_result ({ id, name, ts }) o null: un permiso pendiente (3.3). */
  pendingTool() {
    let last = null;
    for (const [id, t] of this.openTools) last = { id, name: t.name, ts: t.ts };
    return last;
  }

  /** Cierra herramientas por su tool_use_id (sus tool_result), sin parsear la línea entera. */
  closeTools(ids) {
    for (const id of ids) this.openTools.delete(id);
  }

  feed(o) {
    if (!o || typeof o !== "object") return;
    if (typeof o.cwd === "string" && o.cwd) this.cwd = o.cwd;
    const ts = o.timestamp || null;
    if (o.type === "agent-name") {
      if (typeof o.agentName === "string" && o.agentName.trim()) this.agentName = o.agentName.trim();
      return;
    }
    if (o.type === "assistant" && o.message && Array.isArray(o.message.content)) {
      for (const b of o.message.content) {
        if (b && b.type === "tool_use" && b.id) this.openTools.set(b.id, { name: String(b.name || ""), ts });
        if (!b || b.type !== "tool_use" || b.name !== "SendMessage" || !b.input) continue;
        const to = String(b.input.to || "");
        if (!to || isSubagentTarget(to)) continue;
        const r = { kind: "out", toolId: b.id, to, body: String(b.input.message ?? ""), summary: String(b.input.summary ?? ""), msgId: null, ts };
        this.records.push(r);
        if (b.id) this.pending.set(b.id, r);
      }
      return;
    }
    if (o.type === "user") {
      if (o.origin && o.origin.kind === "peer") return this.inbound(o.origin, ts);
      const c = o.message && o.message.content;
      if (!Array.isArray(c)) return;
      for (const b of c) {
        if (!b || b.type !== "tool_result") continue;
        if (b.tool_use_id) this.openTools.delete(b.tool_use_id);
        const text = resultText(b.content);
        const r = this.pending.get(b.tool_use_id);
        if (r) {
          this.pending.delete(b.tool_use_id);
          try { r.msgId = JSON.parse(text).msg_id || null; } catch { /* sin msg_id */ }
        }
        const m = SELF_RE.exec(text);
        if (m && this.self !== m[1]) {
          this.self = m[1];
          this.records.push({ kind: "self", name: m[1] });
        }
      }
      return;
    }
    if (o.type === "attachment" && o.attachment && o.attachment.type === "queued_command" && o.attachment.origin && o.attachment.origin.kind === "peer") {
      this.inbound(o.attachment.origin, ts);
    }
  }

  inbound(origin, ts) {
    // Un subagente que entrega su informe también llega como "peer": no es otra sesión.
    if (origin.senderTaskId || isSubagentTarget(origin.from) || /^\[Subagent hand-back\]/.test(String(origin.body || ""))) return;
    const msgId = origin.msg_id || null;
    if (msgId && this.seenIn.has(msgId)) return;
    if (msgId) this.seenIn.add(msgId);
    const rec = { kind: "in", from: String(origin.name || "desconocida"), body: String(origin.body ?? ""), msgId, ts };
    if (typeof origin.from === "string" && origin.from.startsWith("uds:")) rec.fromAddr = origin.from;
    this.records.push(rec);
  }
}

export function extractRecords(objs) {
  const ex = new Extractor();
  for (const o of objs) ex.feed(o);
  return ex.records;
}

/**
 * files: [{ file, sessionId, project: {key,name}, records }]
 * Devuelve { messages, sessions, projects }.
 */
export function buildTimeline(files, { since = new Date(0) } = {}) {
  const nameOf = new Map(); // file -> nombre de sesión
  const projectOfFile = new Map(files.map((f) => [f.file, f.project.name]));
  for (const f of files) {
    const self = f.records.find((r) => r.kind === "self");
    if (self) nameOf.set(f.file, self.name);
  }
  // Una sesión puede responder a la dirección "uds:..." del que le escribió en vez de a su nombre.
  const addrName = new Map();
  for (const f of files) for (const r of f.records) if (r.kind === "in" && r.fromAddr) addrName.set(r.fromAddr.toLowerCase(), r.from);
  const resolveTo = (to) => {
    if (!String(to).startsWith("uds:")) return to;
    const n = addrName.get(String(to).toLowerCase());
    if (n) return n;
    const m = /cc-msg-([0-9a-f]+)$/i.exec(to);
    return `sesión sin nombre (${m ? m[1].slice(-6) : "?"})`;
  };
  const outs = new Map(), ins = new Map();
  for (const f of files) {
    for (const r of f.records) {
      if (!r.msgId) continue;
      if (r.kind === "out") outs.set(r.msgId, { f, r });
      if (r.kind === "in") ins.set(r.msgId, { f, r });
    }
  }
  for (const [id, o] of outs) {
    const i = ins.get(id);
    if (!i) continue;
    const to = resolveTo(o.r.to);
    if (!nameOf.has(i.f.file) && !to.startsWith("sesión sin nombre")) nameOf.set(i.f.file, to);
    if (!nameOf.has(o.f.file)) nameOf.set(o.f.file, i.r.from);
  }
  const fileName = (f) => nameOf.get(f.file) || `${f.project.key} (${String(f.sessionId).slice(0, 8)})`;
  const projectOfName = new Map();
  for (const f of files) projectOfName.set(fileName(f), f.project.name);
  const projectFor = (name) => projectOfName.get(name) || projectFromSessionName(name);

  const msgs = new Map();
  const add = (key, m) => { if (!msgs.has(key)) msgs.set(key, m); };
  for (const f of files) {
    for (const r of f.records) {
      if (r.kind === "out") {
        const key = r.msgId || `${f.file}#${r.toolId}`;
        const twin = r.msgId ? ins.get(r.msgId) : null;
        add(key, {
          msgId: r.msgId, ts: r.ts, from: fileName(f), to: resolveTo(r.to), body: r.body, summary: r.summary,
          fromProject: f.project.name, toProject: twin ? twin.f.project.name : projectFor(resolveTo(r.to)),
          delivered: Boolean(twin),
        });
      } else if (r.kind === "in") {
        const key = r.msgId || `${f.file}#in#${r.ts}`;
        if (r.msgId && outs.has(r.msgId)) continue; // ya entra por el saliente
        add(key, {
          msgId: r.msgId, ts: r.ts, from: r.from, to: fileName(f), body: r.body, summary: "",
          fromProject: projectFor(r.from), toProject: f.project.name, delivered: true,
        });
      }
    }
  }
  const t0 = since.getTime();
  const messages = [...msgs.values()]
    .filter((m) => m.ts && Date.parse(m.ts) >= t0)
    .sort((a, b) => Date.parse(a.ts) - Date.parse(b.ts));
  for (const m of messages) {
    const pair = [m.from, m.to].sort();
    m.conversation = pair.join("|");
    m.conversationLabel = `${pair[0]} ↔ ${pair[1]}`;
  }
  const sess = new Map();
  const touch = (name) => {
    if (!sess.has(name)) sess.set(name, { name, project: projectFor(name), lastSaid: null, lastHeard: null, sent: 0, received: 0 });
    return sess.get(name);
  };
  for (const m of messages) {
    const a = touch(m.from), b = touch(m.to);
    a.sent++; a.lastSaid = { ts: m.ts, body: m.body, summary: m.summary, to: m.to };
    b.received++; b.lastHeard = { ts: m.ts, body: m.body, from: m.from };
  }
  const sessions = [...sess.values()].sort((a, b) => {
    const ta = Math.max(Date.parse(a.lastSaid?.ts || 0), Date.parse(a.lastHeard?.ts || 0));
    const tb = Math.max(Date.parse(b.lastSaid?.ts || 0), Date.parse(b.lastHeard?.ts || 0));
    return tb - ta;
  });
  const projects = [...new Set(messages.flatMap((m) => [m.fromProject, m.toProject]))].sort();
  const sessionNames = Object.fromEntries(files.map((f) => [f.sessionId, fileName(f)]));
  // Carpeta de cada sesión (nombre -> cwd), para correr git en ella (lib/gitwatch.mjs).
  const sessionCwds = Object.fromEntries(files.filter((f) => typeof f.cwd === "string" && f.cwd).map((f) => [fileName(f), f.cwd]));
  // Actividad de cada sesión (nombre en minúsculas, también el de claude --name): el mtime de su
  // transcript más nuevo y la herramienta que quedó sin resultado. Para las trabadas (3.3).
  const activity = new Map();
  for (const f of files) {
    if (!Number.isFinite(f.mtimeMs)) continue;
    const val = { mtimeMs: f.mtimeMs, pendingTool: f.pendingTool || null };
    for (const n of new Set([fileName(f), f.agentName].filter(Boolean).map((x) => String(x).trim().toLowerCase()))) {
      const prev = activity.get(n);
      if (!prev || val.mtimeMs > prev.mtimeMs) activity.set(n, val);
    }
  }
  const sessionActivity = Object.fromEntries(activity);
  return { messages, sessions, projects, sessionNames, sessionCwds, sessionActivity };
}

const INTERESTING = ["SendMessage", '"origin"', "This session is", "msg_id"];
// 3.3: herramientas abiertas y el nombre de la sesión. Un tool_result (muchas veces largo) no se
// parsea: alcanza con sus tool_use_id para cerrar la herramienta.
const ACTIVITY = ['"tool_use"', '"agent-name"'];
const RESULT_ID_RE = /"tool_use_id":"([^"\\]+)"/g;

/** Lectura incremental: cachea offset por archivo y solo lee lo nuevo, por streaming. */
export class TranscriptScanner {
  constructor({ root = path.join(os.homedir(), ".claude", "projects"), days = 7 } = {}) {
    this.root = root;
    this.days = days;
    this.cache = new Map(); // ruta -> { offset, mtimeMs, carry, ex, sessionId, project }
    this.stats = { filesRead: 0, bytesRead: 0, linesParsed: 0, lastScanMs: 0 };
    this.running = null;
  }

  scan() {
    if (!this.running) this.running = this._scan().finally(() => { this.running = null; });
    return this.running;
  }

  async _scan() {
    const t = Date.now();
    const since = new Date(t - this.days * 86400000);
    let dirs = [];
    try { dirs = await readdir(this.root, { withFileTypes: true }); } catch { dirs = []; }
    const files = [];
    for (const d of dirs) {
      if (!d.isDirectory()) continue;
      const dir = path.join(this.root, d.name);
      let entries = [];
      try { entries = await readdir(dir, { withFileTypes: true }); } catch { continue; }
      const project = projectFromFolder(d.name);
      for (const e of entries) {
        if (!e.isFile() || !e.name.endsWith(".jsonl")) continue;
        const file = path.join(dir, e.name);
        let st;
        try { st = await stat(file); } catch { continue; }
        if (st.mtimeMs < since.getTime()) continue;
        let c = this.cache.get(file);
        if (!c || st.size < c.offset) {
          c = { offset: 0, mtimeMs: 0, carry: Buffer.alloc(0), ex: new Extractor(), sessionId: e.name.replace(/\.jsonl$/, ""), project };
          this.cache.set(file, c);
        }
        if (st.size > c.offset) await this._readNew(file, c, st.size);
        c.mtimeMs = st.mtimeMs;
        files.push({ file, sessionId: c.sessionId, project: c.project, records: c.ex.records, cwd: c.ex.cwd, mtimeMs: c.mtimeMs, pendingTool: c.ex.pendingTool(), agentName: c.ex.agentName });
      }
    }
    this.stats.lastScanMs = Date.now() - t;
    return buildTimeline(files, { since });
  }

  async _readNew(file, c, size) {
    this.stats.filesRead++;
    const stream = createReadStream(file, { start: c.offset, end: size - 1 });
    let carry = c.carry;
    for await (const chunk of stream) {
      this.stats.bytesRead += chunk.length;
      const buf = carry.length ? Buffer.concat([carry, chunk]) : chunk;
      const nl = buf.lastIndexOf(10);
      if (nl < 0) { carry = buf; continue; }
      const text = buf.subarray(0, nl).toString("utf8");
      carry = Buffer.from(buf.subarray(nl + 1));
      for (const line of text.split("\n")) {
        if (!line) continue;
        if (!INTERESTING.some((k) => line.includes(k))) {
          if (line.includes('"tool_result"')) { c.ex.closeTools([...line.matchAll(RESULT_ID_RE)].map((m) => m[1])); continue; }
          if (!ACTIVITY.some((k) => line.includes(k))) continue;
        }
        let o;
        try { o = JSON.parse(line); } catch { continue; }
        this.stats.linesParsed++;
        c.ex.feed(o);
      }
    }
    c.carry = carry;
    c.offset = size;
  }
}
