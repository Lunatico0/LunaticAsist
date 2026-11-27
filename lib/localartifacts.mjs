// Artifacts de claude.ai publicados desde esta PC, encontrados solos leyendo los transcripts de
// Claude Code (no hace falta configurar nada ni guardar nada a mano). Cada sesion interactiva
// escribe su propio archivo "<carpeta>/<sessionId>.jsonl"; sus subagentes escriben aparte en
// "<carpeta>/<sessionId>/subagents/*.jsonl". Un publish exitoso de la herramienta Artifact deja una
// linea con "toolUseResult": { url, title, path, icon, ... }; un borrado deja
// "toolUseResult": { artifact_delete: { url, deleted: true } }. Son 4+ GB en una PC con uso real,
// asi que la lectura es por streaming e incremental (offset por archivo, releido solo lo nuevo).
import { createReadStream } from "node:fs";
import { readdir, stat, readFile, writeFile, rename, mkdir, copyFile, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";

/** Un nombre de archivo que se puede mostrar en el visor: HTML, SVG o Markdown. Un json de datos no. */
const COPYABLE_RE = /\.(html?|svg|md)$/i;

const ARTIFACT_URL_RE = /^https:\/\/claude\.ai\/(code\/)?artifact\/[A-Za-z0-9-]+$/;
// Filtro barato antes de parsear JSON: si la linea no tiene estas dos cosas, no puede ser un
// publish ni un delete de artifact.
const CHEAP_KEYS = ['"toolUseResult":{', "claude.ai/"];

/** La carpeta de transcripts de Claude Code: CLAUDE_CONFIG_DIR (si esta seteada) o ~/.claude, mas "projects". */
export function claudeProjectsRoot(env = process.env, home = os.homedir()) {
  const base = (env && env.CLAUDE_CONFIG_DIR) || path.join(home, ".claude");
  return path.join(base, "projects");
}

function baseNameNoExt(p) {
  const s = String(p || "").replace(/[\\/]+$/, "");
  const i = Math.max(s.lastIndexOf("/"), s.lastIndexOf("\\"));
  const name = i >= 0 ? s.slice(i + 1) : s;
  return name.replace(/\.[^./\\]+$/, "");
}
export function lastUrlSegment(u) {
  const s = String(u || "").replace(/\/+$/, "");
  const i = s.lastIndexOf("/");
  return i >= 0 ? s.slice(i + 1) : s;
}

// Prefijos para ver el HTML local de un artifact (Vista, pestaña Artifacts) sin exponer el resto
// del disco: el id es el ultimo tramo de la url de claude.ai, la raiz permitida es la carpeta de ESE
// artifact. Ver resolveLocalArtifact en lib/view.mjs.
export const LOCAL_VIEW_PREFIX = "/api/vista/local/";
export const LOCAL_WATCH_PREFIX = "/api/vista/local-watch/";

/** item + exists/view/watch: view y watch son null si el HTML ya no esta en la PC. */
export function localArtifactLink(item, exists) {
  const id = lastUrlSegment(item.url);
  const name = item.path ? path.basename(item.path) : null;
  // Un artifact de tipo (diseño, presentación) deja en la PC un json de datos, no una página: no se muestra.
  const dataOnly = Boolean(exists && name && !COPYABLE_RE.test(name));
  const link = exists && name && !dataOnly ? `${encodeURIComponent(id)}/${encodeURIComponent(name)}` : null;
  return {
    ...item,
    exists: Boolean(exists) && !dataOnly,
    dataOnly,
    view: link ? `${LOCAL_VIEW_PREFIX}${link}` : null,
    watch: link ? `${LOCAL_WATCH_PREFIX}${link}` : null,
  };
}
/**
 * ¿Se borro la copia local con "Borrar de esta PC" y todavia no llego un publish nuevo? Mientras
 * valga, el item no se repone ni se sirve el original: localDeletedAt guarda el lastAt de cuando
 * se borro, y deja de aplicar en cuanto lastAt cambia (un publish nuevo).
 */
export function isLocalCopyDeleted(item) {
  return Boolean(item && item.localDeletedAt && item.lastAt && item.localDeletedAt === item.lastAt);
}

/**
 * Los archivos candidatos para mostrar un artifact local, la copia de esta PC primero y el
 * original despues; vacio si esta borrado localmente (ver isLocalCopyDeleted).
 */
export function localArtifactCandidates(item) {
  if (isLocalCopyDeleted(item)) return [];
  const out = [];
  if (item && item.copy && item.copy.path) out.push(item.copy.path);
  if (item && item.path) out.push(item.path);
  return out;
}

/** Nombre del proyecto: la ultima carpeta del cwd de la sesion, o "" si no hay cwd. */
function projectOfCwd(cwd) {
  const s = String(cwd || "").replace(/[\\/]+$/, "");
  if (!s) return "";
  const i = Math.max(s.lastIndexOf("/"), s.lastIndexOf("\\"));
  return i >= 0 ? s.slice(i + 1) : s;
}

/**
 * Una linea de transcript ya parseada (JSON.parse de una linea del .jsonl).
 * Devuelve { kind: "publish", url, title, path, icon, at, cwd, sessionId, seq } o
 * { kind: "delete", url, at }, o null si no es un publish ni un delete de artifact de primer nivel
 * (un toolUseResult con url anidada, como unwatch o quickstart, no cuenta).
 */
export function artifactFromLine(obj) {
  if (!obj || typeof obj !== "object") return null;
  const r = obj.toolUseResult;
  if (!r || typeof r !== "object") return null;
  const at = typeof obj.timestamp === "string" ? obj.timestamp : null;
  const del = r.artifact_delete;
  if (del && typeof del === "object" && del.deleted === true) {
    const url = del.url;
    return typeof url === "string" && ARTIFACT_URL_RE.test(url) ? { kind: "delete", url, at } : null;
  }
  const url = r.url;
  if (typeof url !== "string" || !ARTIFACT_URL_RE.test(url)) return null;
  if (!r.title && !r.artifact_id) return null;
  const file = typeof r.path === "string" && r.path ? r.path : null;
  const title = (typeof r.title === "string" && r.title.trim()) || (file ? baseNameNoExt(file) : "") || lastUrlSegment(url);
  return {
    kind: "publish", url, title, path: file,
    icon: typeof r.icon === "string" ? r.icon : null,
    at, cwd: typeof obj.cwd === "string" ? obj.cwd : null,
    sessionId: typeof obj.sessionId === "string" ? obj.sessionId : null,
    seq: typeof r.seq === "number" ? r.seq : null,
  };
}

/** Lectura incremental de todos los transcripts: cachea offset por archivo y solo lee lo nuevo. */
export class LocalArtifactIndex {
  constructor({ root, cacheFile, copiesDir }) {
    this.root = root;
    this.cacheFile = cacheFile;
    this.copiesDir = copiesDir || null;
    this.files = new Map(); // ruta -> { offset, size, carry }
    this.items = new Map(); // url -> { url, firstAt, lastAt, title, path, icon, project, versions, deleted }
    this.stats = { filesRead: 0, bytesRead: 0 };
    this.scannedAt = null;
    this.running = null;
    this._loaded = false;
  }

  state() {
    return { scanning: Boolean(this.running), scannedAt: this.scannedAt };
  }

  /** Los artifacts no borrados, mas nuevos primero. */
  list() {
    return [...this.items.values()]
      .filter((it) => !it.deleted)
      .map((it) => ({ ...it }))
      .sort((a, b) => (b.lastAt || "").localeCompare(a.lastAt || ""));
  }

  /** Carga el cache si existe (una sola vez); uno roto o ilegible se ignora, no tira error. */
  async load() {
    if (this._loaded) return;
    this._loaded = true;
    let raw;
    try { raw = await readFile(this.cacheFile, "utf8"); } catch { return; }
    let data;
    try { data = JSON.parse(raw); } catch { return; }
    if (!data || typeof data !== "object") return;
    if (Array.isArray(data.files)) {
      for (const f of data.files) {
        if (!f || typeof f.path !== "string") continue;
        this.files.set(f.path, { offset: Number(f.offset) || 0, size: Number(f.size) || 0, carry: typeof f.carry === "string" ? f.carry : "" });
      }
    }
    if (Array.isArray(data.items)) {
      for (const it of data.items) if (it && typeof it.url === "string") this.items.set(it.url, { ...it });
    }
    this.scannedAt = typeof data.scannedAt === "number" ? data.scannedAt : null;
  }

  /** Un solo scan corriendo a la vez; si llaman de nuevo mientras corre, devuelve el mismo en curso. */
  scan() {
    if (!this.running) this.running = this._scan().finally(() => { this.running = null; });
    return this.running;
  }

  async _scan() {
    await this.load();
    let dirs = [];
    try { dirs = await readdir(this.root, { withFileTypes: true }); } catch { dirs = []; }
    for (const d of dirs) {
      if (!d.isDirectory()) continue;
      const dir = path.join(this.root, d.name);
      await this._scanDir(dir);
      let entries = [];
      try { entries = await readdir(dir, { withFileTypes: true }); } catch { entries = []; }
      for (const e of entries) {
        if (!e.isDirectory()) continue;
        await this._scanDir(path.join(dir, e.name, "subagents"));
      }
    }
    this.scannedAt = Date.now();
    if (this.copiesDir) await this._syncCopies();
    await this._persist();
  }

  /**
   * Guarda la copia propia de cada artifact apenas se lo ve: 63 de 70 pierden su HTML cuando se
   * limpia la carpeta temporal, asi que esta copia es la que sobrevive. Copia si todavia no hay
   * copia, o si el original cambio (tamano o mtime); un artifact de tipo (json de datos) nunca se
   * copia, y uno borrado localmente ("Borrar de esta PC") tampoco se repone solo.
   */
  async _syncCopies() {
    for (const it of this.items.values()) {
      if (it.deleted) continue;
      if (isLocalCopyDeleted(it)) continue;
      if (!it.path) continue;
      const name = path.basename(it.path);
      if (!COPYABLE_RE.test(name)) continue;
      let st;
      try { st = await stat(it.path); } catch { continue; }
      const needsCopy = !it.copy || it.copy.size !== st.size || it.copy.mtimeMs !== st.mtimeMs;
      if (!needsCopy) continue;
      const id = lastUrlSegment(it.url);
      const dir = path.join(this.copiesDir, id);
      const dest = path.join(dir, name);
      try {
        await mkdir(dir, { recursive: true });
        await copyFile(it.path, dest);
        it.copy = { path: dest, size: st.size, mtimeMs: st.mtimeMs };
      } catch { /* si falla la copia, se reintenta en el proximo scan */ }
    }
  }

  /**
   * "Borrar de esta PC": borra solo la copia (nunca el original). Rechaza un id con "/", "\" o
   * ".." para no poder escapar de copiesDir. Mientras no llegue un publish nuevo (lastAt no
   * cambia), localDeletedAt impide que _syncCopies la reponga.
   */
  async deleteCopy(id) {
    if (typeof id !== "string" || !id || id.includes("/") || id.includes("\\") || id.includes("..")) {
      return { ok: false, reason: "bad-id" };
    }
    const it = [...this.items.values()].find((x) => lastUrlSegment(x.url) === id);
    if (!it) return { ok: false, reason: "not-found" };
    if (it.copy && it.copy.path) {
      try { await rm(path.dirname(it.copy.path), { recursive: true, force: true }); } catch { /* ya no esta */ }
    }
    it.copy = null;
    it.localDeletedAt = it.lastAt;
    await this._persist();
    return { ok: true };
  }

  async _scanDir(dir) {
    let entries = [];
    try { entries = await readdir(dir, { withFileTypes: true }); } catch { return; }
    for (const e of entries) {
      if (!e.isFile() || !e.name.endsWith(".jsonl")) continue;
      const file = path.join(dir, e.name);
      let st;
      try { st = await stat(file); } catch { continue; }
      let c = this.files.get(file);
      if (!c || st.size < c.offset) { c = { offset: 0, size: 0, carry: "" }; this.files.set(file, c); }
      if (st.size > c.offset) await this._readNew(file, c, st.size);
      c.size = st.size;
    }
  }

  async _readNew(file, c, size) {
    this.stats.filesRead++;
    const stream = createReadStream(file, { start: c.offset, end: size - 1, encoding: "utf8" });
    let carry = c.carry;
    for await (const chunk of stream) {
      this.stats.bytesRead += Buffer.byteLength(chunk, "utf8");
      const buf = carry + chunk;
      const nl = buf.lastIndexOf("\n");
      if (nl < 0) { carry = buf; continue; }
      const text = buf.slice(0, nl);
      carry = buf.slice(nl + 1);
      for (const rawLine of text.split("\n")) {
        if (!rawLine) continue;
        if (!CHEAP_KEYS.every((k) => rawLine.includes(k))) continue;
        let o;
        try { o = JSON.parse(rawLine); } catch { continue; }
        const ev = artifactFromLine(o);
        if (ev) this._apply(ev);
      }
    }
    c.carry = carry;
    c.offset = size;
  }

  _apply(ev) {
    if (ev.kind === "delete") {
      const cur = this.items.get(ev.url);
      if (cur) cur.deleted = true;
      else this.items.set(ev.url, { url: ev.url, firstAt: ev.at, lastAt: ev.at, title: "", path: null, icon: null, project: "", versions: 0, deleted: true });
      return;
    }
    const project = projectOfCwd(ev.cwd);
    const cur = this.items.get(ev.url);
    if (!cur) {
      this.items.set(ev.url, { url: ev.url, firstAt: ev.at, lastAt: ev.at, title: ev.title, path: ev.path, icon: ev.icon, project, versions: 1, deleted: false, copy: null });
      return;
    }
    cur.versions++;
    if (!cur.firstAt || (ev.at && ev.at < cur.firstAt)) cur.firstAt = ev.at || cur.firstAt;
    if (!cur.lastAt || (ev.at && ev.at >= cur.lastAt)) {
      cur.lastAt = ev.at;
      cur.title = ev.title;
      cur.path = ev.path;
      cur.icon = ev.icon;
      cur.project = project;
    }
  }

  async _persist() {
    const data = {
      scannedAt: this.scannedAt,
      files: [...this.files.entries()].map(([p, c]) => ({ path: p, offset: c.offset, size: c.size, carry: c.carry })),
      items: [...this.items.values()],
    };
    try {
      await mkdir(path.dirname(this.cacheFile), { recursive: true });
      const tmp = `${this.cacheFile}.${process.pid}.tmp`;
      await writeFile(tmp, JSON.stringify(data), "utf8");
      await rename(tmp, this.cacheFile);
    } catch { /* el cache es solo para no releer: si falla, el proximo scan igual funciona */ }
  }
}
