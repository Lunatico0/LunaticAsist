// Git por proyecto (3.2): para cada sesión activa, en su carpeta, la rama, los commits de hoy, lo
// que quedó sin commitear y el repo de GitHub (origin). Comandos locales, cero tokens: corre cada
// 5 minutos mientras haya sesiones activas y cuando una sesión contesta. Nunca dos git a la vez y
// cada comando con su timeout. Lo puro arriba; el runner (execFile, args en lista, sin shell) se
// inyecta, así los tests no corren git contra repos reales.
import path from "node:path";
import { viewKind } from "./view.mjs";

export const GIT_TIMEOUT_MS = 10000;
const LIST_MAX = 20;
const lines = (s) => String(s || "").split(/\r?\n/).filter((l) => l.trim());

/**
 * Runner de comandos: run(cmd, args, { cwd, timeout }) -> { ok, code, stdout, stderr, missing? }.
 * Nunca tira. execFile con los args en lista (nunca un shell con strings concatenados).
 * fakeGh (solo tests): ruta de un script de node que hace de gh.
 */
export function makeRunner({ execFile, fakeGh = null } = {}) {
  return (cmd, args, { cwd, timeout = GIT_TIMEOUT_MS } = {}) => new Promise((resolve) => {
    let file = cmd, argv = Array.isArray(args) ? args : [];
    if (cmd === "gh" && fakeGh) { file = process.execPath; argv = [fakeGh, ...argv]; }
    try {
      execFile(file, argv, { cwd, timeout, windowsHide: true, maxBuffer: 4 * 1024 * 1024, encoding: "utf8" }, (err, stdout, stderr) => {
        if (!err) return resolve({ ok: true, code: 0, stdout: String(stdout || ""), stderr: String(stderr || "") });
        resolve({
          ok: false, code: typeof err.code === "number" ? err.code : null, missing: err.code === "ENOENT", timedOut: Boolean(err.killed),
          stdout: String(stdout || ""), stderr: String(stderr || "") || String(err.message || ""),
        });
      });
    } catch (e) {
      resolve({ ok: false, code: null, missing: false, stdout: "", stderr: String(e.message || e) });
    }
  });
}

/** `git status --porcelain --branch`: rama, upstream, adelante y atrás, y los archivos sin commitear. */
export function parseStatus(out) {
  const all = lines(out);
  const head = all[0] && all[0].startsWith("## ") ? all[0].slice(3) : null;
  let branch = null, upstream = null, ahead = 0, behind = 0, detached = false;
  if (head) {
    const fresh = /^(?:No commits yet on|Initial commit on) (.+)$/.exec(head);
    if (fresh) branch = fresh[1].trim();
    else if (/^HEAD \(no branch\)/.test(head)) detached = true;
    else {
      const m = /^(.+?)(?:\.\.\.(\S+))?(?: \[(.+)\])?$/.exec(head);
      if (m) {
        branch = m[1];
        upstream = m[2] || null;
        const a = /ahead (\d+)/.exec(m[3] || ""), b = /behind (\d+)/.exec(m[3] || "");
        ahead = a ? Number(a[1]) : 0;
        behind = b ? Number(b[1]) : 0;
      }
    }
  }
  const files = (head ? all.slice(1) : all).map((l) => {
    const p = l.slice(3);
    const arrow = p.indexOf(" -> ");
    return arrow >= 0 ? p.slice(arrow + 4) : p;
  }).filter(Boolean);
  return { branch, upstream, ahead, behind, detached, files };
}

/** `git log --since=midnight --oneline`: hash y asunto de cada commit de hoy. */
export function parseLog(out) {
  return lines(out).map((l) => {
    const i = l.indexOf(" ");
    return i < 0 ? { hash: l.trim(), subject: "" } : { hash: l.slice(0, i), subject: l.slice(i + 1).trim() };
  });
}

/** `git diff --stat`: archivos tocados (sin stagear) y totales de líneas. */
export function parseDiffStat(out) {
  const all = lines(out);
  let insertions = 0, deletions = 0;
  const files = [];
  for (const l of all) {
    if (/\d+ files? changed/.test(l)) {
      const i = /(\d+) insertions?\(\+\)/.exec(l), d = /(\d+) deletions?\(-\)/.exec(l);
      insertions = i ? Number(i[1]) : 0;
      deletions = d ? Number(d[1]) : 0;
    } else if (l.includes("|")) files.push(l.slice(0, l.lastIndexOf("|")).trim());
  }
  return { files, insertions, deletions };
}

/** owner/nombre del remote de GitHub (https, ssh o scp); otro host o vacío: null. */
export function parseRemote(url) {
  const u = String(url || "").trim();
  const m = /^(?:https:\/\/(?:[^@/]+@)?github\.com\/|ssh:\/\/git@github\.com\/|git@github\.com:)([\w.-]+)\/([\w.-]+?)(?:\.git)?\/?$/i.exec(u);
  return m ? `${m[1]}/${m[2]}` : null;
}

const NOT_REPO_RE = /not a git repository/i;
// Tope de archivos visibles por carpeta para Vista (6.1).
const VIEW_MAX = 50;

/**
 * Vista (6.1): de los archivos de git status, los que se pueden ver (html, svg, imágenes, pdf,
 * md, video) como rutas absolutas, y aparte las carpetas sin seguir ("docs/"): git status las
 * muestra enteras y Vista las recorre con tope (scanViewable). Saca las comillas de git.
 */
export function viewableChanges(files, dir) {
  const out = { files: [], dirs: [] };
  for (const raw of Array.isArray(files) ? files : []) {
    let f = String(raw || "").trim();
    if (f.length > 1 && f.startsWith("\"") && f.endsWith("\"")) f = f.slice(1, -1);
    if (!f) continue;
    if (f.endsWith("/")) { if (out.dirs.length < VIEW_MAX) out.dirs.push(path.win32.join(dir, f.slice(0, -1))); continue; }
    if (viewKind(f) && out.files.length < VIEW_MAX) out.files.push(path.win32.join(dir, f));
  }
  return out;
}

/**
 * Resumen de git de una carpeta. Carpeta sin repo: { repo: false, error: null }; git que no está o
 * falla: { repo: false, error }. Nunca tira. Un repo sin commits o sin origin sigue andando.
 */
export async function gitSnapshot(dir, { run, timeout = GIT_TIMEOUT_MS, now = new Date() } = {}) {
  const base = { dir, at: now.toISOString() };
  const opts = { cwd: dir, timeout };
  try {
    const st = await run("git", ["status", "--porcelain", "--branch"], opts);
    if (!st.ok) {
      if (NOT_REPO_RE.test(st.stderr)) return { ...base, repo: false, error: null };
      return { ...base, repo: false, error: st.missing ? "No encontré git o la carpeta" : st.timedOut ? "git tardó demasiado" : String(st.stderr || "git falló").trim().slice(0, 200) };
    }
    const status = parseStatus(st.stdout);
    const lg = await run("git", ["log", "--since=midnight", "--oneline"], opts);
    const commits = lg.ok ? parseLog(lg.stdout) : [];
    const df = await run("git", ["diff", "--stat"], opts);
    const diff = df.ok ? parseDiffStat(df.stdout) : { files: [], insertions: 0, deletions: 0 };
    const rm = await run("git", ["remote", "get-url", "origin"], opts);
    return {
      ...base, repo: true, error: null,
      branch: status.branch, upstream: status.upstream, ahead: status.ahead, behind: status.behind, detached: status.detached,
      commitsToday: commits.length, commits: commits.slice(0, LIST_MAX),
      uncommitted: status.files.length, files: status.files.slice(0, LIST_MAX),
      diffFiles: diff.files.slice(0, LIST_MAX), insertions: diff.insertions, deletions: diff.deletions,
      repoSlug: rm.ok ? parseRemote(rm.stdout) : null,
      ...(({ files, dirs }) => ({ viewFiles: files, viewDirs: dirs }))(viewableChanges(status.files, dir)),
    };
  } catch (e) {
    return { ...base, repo: false, error: String((e && e.message) || e).slice(0, 200) };
  }
}

const dirKey = (dir) => (dir ? path.resolve(String(dir)).toLowerCase() : "");

/** Cada cuántos minutos miran git y gh mientras haya sesiones activas (server.mjs lo usa para su reloj). */
export const WATCH_EVERY_MIN = 5;

/**
 * Repos de GitHub de las sesiones dadas, sacados del último resumen de git de cada carpeta
 * (get(cwd)): [{ slug, project, branches }], una vez por repo y en el orden en que aparecen.
 */
export function watchedRepos(sessions, get) {
  const repos = new Map();
  for (const s of Array.isArray(sessions) ? sessions : []) {
    const g = s && s.cwd ? get(s.cwd) : null;
    if (!g || !g.repo || !g.repoSlug) continue;
    const r = repos.get(g.repoSlug) || { slug: g.repoSlug, project: s.project || g.repoSlug.split("/")[1], branches: [] };
    if (g.branch && !r.branches.includes(g.branch)) r.branches.push(g.branch);
    repos.set(g.repoSlug, r);
  }
  return [...repos.values()];
}

/**
 * Usuario de GitHub que saca `gh auth status` (formato nuevo "account X" o viejo "as X"). Con varias
 * cuentas, la activa. Solo devuelve el usuario: el resto de la salida (puede traer un token parcial) se descarta.
 */
export function parseGhUser(text) {
  const found = [];
  for (const raw of String(text || "").split(/\r?\n/)) {
    const m = /Logged in to \S+ (?:account|as) ([A-Za-z0-9][\w.-]*)/.exec(raw);
    if (m) { found.push({ user: m[1], active: null }); continue; }
    const a = /Active account:\s*(true|false)/i.exec(raw);
    if (a && found.length) found[found.length - 1].active = a[1].toLowerCase() === "true";
  }
  const pick = found.find((f) => f.active === true) || found.find((f) => f.active === null) || found[0];
  return pick ? pick.user : null;
}

/** Resultado del runner de `gh auth status` a { state: ok | no-auth | missing | error, user }. Nunca trae la salida cruda. */
export function ghAuthState(res) {
  if (!res) return { state: "error", user: null };
  if (res.missing) return { state: "missing", user: null };
  const out = `${res.stdout || ""}\n${res.stderr || ""}`;
  const user = parseGhUser(out);
  if (res.ok || user) return { state: "ok", user };
  if (res.timedOut) return { state: "error", user: null };
  return { state: AUTH_RE.test(out) ? "no-auth" : "error", user: null };
}

/** Carpetas de las sesiones activas (no "inactiva", con carpeta), una vez cada una, en orden. */
export function activeDirs(sessions) {
  const seen = new Set(), out = [];
  for (const s of Array.isArray(sessions) ? sessions : []) {
    if (!s || s.state === "inactiva" || typeof s.cwd !== "string" || !s.cwd.trim()) continue;
    const k = dirKey(s.cwd);
    if (seen.has(k)) continue;
    seen.add(k);
    out.push(s.cwd);
  }
  return out;
}

/**
 * Vigía de git con el último resumen por carpeta (en memoria). refresh(sesiones) corre las
 * carpetas activas; refreshDir(dir), una sola (cuando la sesión contesta). Todo en serie.
 */
export function createGitWatch({ run, timeout = GIT_TIMEOUT_MS } = {}) {
  const snaps = new Map();
  let chain = Promise.resolve();
  const serial = (fn) => { const p = chain.catch(() => {}).then(fn); chain = p; return p; };
  const one = async (dir) => {
    const s = await gitSnapshot(dir, { run, timeout, now: new Date() });
    snaps.set(dirKey(dir), s);
    return s;
  };
  return {
    get: (dir) => (dir ? snaps.get(dirKey(dir)) || null : null),
    refresh: (sessions) => {
      const dirs = activeDirs(sessions);
      if (!dirs.length) return Promise.resolve([]);
      return serial(async () => { const out = []; for (const d of dirs) out.push(await one(d)); return out; });
    },
    refreshDir: (dir) => (dir ? serial(() => one(dir)) : Promise.resolve(null)),
  };
}

// ---------- A4: pestaña Cambios de Sesiones ----------
// Commits de hoy, archivos del día con +/- y corridas de CI de la rama de una sesión. Todo local (git y
// gh con execFile y args en lista, cada uno con su timeout): no usa Claude. El runner se inyecta.
const EMPTY_TREE = "4b825dc642cb6eb9a060e54bf8d69288fbc4ee904";
const RUNS_MAX = 5;
const FILES_MAX = 50;
const COMMITS_MAX = 30;
const AUTH_RE = /gh auth login|not logged in|authentication|HTTP 401|bad credentials/i;

/** `git diff --numstat`: { path, add, del } por archivo. Los binarios ("-") cuentan 0; un renombre, a su nombre nuevo. */
export function parseNumstat(out) {
  const res = [];
  for (const l of String(out || "").split(/\r?\n/)) {
    const m = /^(\d+|-)\t(\d+|-)\t(.+)$/.exec(l);
    if (!m) continue;
    let p = m[3].trim();
    const brace = /^(.*)\{.* => (.*)\}(.*)$/.exec(p);
    if (brace) p = `${brace[1]}${brace[2]}${brace[3]}`.replace(/\/\//g, "/");
    else if (p.includes(" => ")) p = p.slice(p.lastIndexOf(" => ") + 4);
    res.push({ path: p, add: m[1] === "-" ? 0 : Number(m[1]), del: m[2] === "-" ? 0 : Number(m[2]) });
  }
  return res;
}

/** `git log --format=%h%x09%aI%x09%s`: hash corto, hora ISO y asunto. */
export function parseLogToday(out) {
  const res = [];
  for (const l of lines(out)) {
    const a = l.indexOf("\t");
    const b = a < 0 ? -1 : l.indexOf("\t", a + 1);
    if (a < 0 || b < 0) continue;
    res.push({ hash: l.slice(0, a).trim(), at: l.slice(a + 1, b).trim(), subject: l.slice(b + 1).trim() });
  }
  return res;
}

/** `gh run list --json ...`: corridas de CI con el resultado normalizado (success, failure, running, other). */
export function parseRuns(out) {
  let v;
  try { v = JSON.parse(String(out || "")); } catch { return []; }
  if (!Array.isArray(v)) return [];
  return v.filter((r) => r && typeof r === "object").map((r) => {
    const status = String(r.status || "").toLowerCase(), conc = String(r.conclusion || "").toLowerCase();
    const result = status && status !== "completed" ? "running" : conc === "success" ? "success" : ["failure", "timed_out", "startup_failure", "cancelled", "action_required"].includes(conc) ? "failure" : "other";
    return { id: r.databaseId ?? null, title: String(r.displayTitle || "").trim(), workflow: String(r.workflowName || r.name || "").trim(), status, conclusion: conc, result, at: String(r.createdAt || ""), branch: String(r.headBranch || ""), url: String(r.url || "") };
  });
}

/**
 * Cambios de una carpeta para la pestaña Cambios: { repo: false, error } sin repo o con git roto, o
 * { repo: true, branch, commits (hoy), files (del día contra el working tree), ci: { status, slug, runs } }.
 * ci.status: ok, sin-remote (no hay origin en GitHub), sin-gh, sin-auth o error. Nunca tira.
 */
export async function sessionChanges(dir, { run, timeout = GIT_TIMEOUT_MS } = {}) {
  const opts = { cwd: dir, timeout };
  try {
    const st = await run("git", ["status", "--porcelain", "--branch"], opts);
    if (!st.ok) {
      if (NOT_REPO_RE.test(st.stderr)) return { repo: false, error: null };
      return { repo: false, error: st.missing ? "No encontré git o la carpeta" : st.timedOut ? "git tardó demasiado" : String(st.stderr || "git falló").trim().slice(0, 200) };
    }
    const branch = parseStatus(st.stdout).branch;
    const lg = await run("git", ["log", "--since=midnight", "--format=%h%x09%aI%x09%s"], opts);
    const commits = lg.ok ? parseLogToday(lg.stdout).slice(0, COMMITS_MAX) : [];
    // El día: contra el último commit anterior a hoy (o el árbol vacío si todo es de hoy); sin commits, nada.
    let files = [];
    const base = await run("git", ["rev-list", "-1", "--before=midnight", "HEAD"], opts);
    if (base.ok) {
      const df = await run("git", ["diff", "--numstat", base.stdout.trim() || EMPTY_TREE], opts);
      if (df.ok) files = parseNumstat(df.stdout).slice(0, FILES_MAX);
    }
    const rm = await run("git", ["remote", "get-url", "origin"], opts);
    const slug = rm.ok ? parseRemote(rm.stdout) : null;
    let ci = { status: "sin-remote", slug: null, runs: [] };
    if (slug) {
      const args = ["run", "list", "--repo", slug, "--limit", String(RUNS_MAX), "--json", "databaseId,displayTitle,workflowName,status,conclusion,createdAt,headBranch,url"];
      if (branch) args.splice(4, 0, "--branch", branch);
      const gr = await run("gh", args, { cwd: dir, timeout: 20000 });
      ci = gr.ok ? { status: "ok", slug, runs: parseRuns(gr.stdout).slice(0, RUNS_MAX) }
        : { status: gr.missing ? "sin-gh" : AUTH_RE.test(String(gr.stderr || "")) ? "sin-auth" : "error", slug, runs: [] };
    }
    return { repo: true, error: null, branch, commits, files, ci };
  } catch (e) {
    return { repo: false, error: String((e && e.message) || e).slice(0, 200) };
  }
}

/** Cache corta por clave: una sola carga dentro del tiempo y una sola en vuelo aunque lleguen varias a la vez. */
export function createTtlCache(ttlMs, clock = () => Date.now()) {
  const map = new Map();
  return {
    get(key, load) {
      const hit = map.get(key);
      if (hit && (hit.pending || clock() - hit.at < ttlMs)) return hit.pending || Promise.resolve(hit.value);
      const entry = { at: clock(), value: undefined, pending: null };
      entry.pending = Promise.resolve().then(load).then((v) => { entry.value = v; entry.at = clock(); entry.pending = null; return v; }, (e) => { map.delete(key); throw e; });
      map.set(key, entry);
      return entry.pending;
    },
  };
}
