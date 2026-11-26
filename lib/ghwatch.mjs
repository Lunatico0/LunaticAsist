// Vigía de GitHub y CI (3.1): cada 5 minutos, mientras haya sesiones activas, consulta gh (local,
// cero tokens) y compara con lo último que vio (data/gh.json). Cada cambio relevante es UNA tarjeta
// en Te necesitan, sin repetirse entre corridas: un PR nuevo que te pide revisión, el CI que se
// pone rojo en la rama de una sesión y tu PR con los checks en verde esperando tu OK.
// Sin gh o sin sesión no rompe nada: queda el estado para Sesiones y nunca pide credenciales.
// Lo puro arriba; el runner (execFile, args en lista) se inyecta: los tests nunca llaman a GitHub.
import { readJson, writeJsonAtomic } from "./store.mjs";

export const GH_TIMEOUT_MS = 20000;
export const GH_STATUSES = ["ok", "sin-gh", "sin-auth", "error"];
export const SEEN_MAX = 500;
export const EMPTY_GH = Object.freeze({ version: 1, status: null, error: null, login: null, checkedAt: null, reviews: Object.freeze([]), repos: Object.freeze({}), seen: Object.freeze([]) });

const isObj = (v) => v !== null && typeof v === "object" && !Array.isArray(v);
const str = (v) => (typeof v === "string" ? v.trim() : "");
const clip = (s, n) => { const t = String(s || "").replace(/\s+/g, " ").trim(); return t.length > n ? t.slice(0, n - 3).trimEnd() + "..." : t; };
const parseList = (out) => { try { const v = JSON.parse(String(out || "")); return Array.isArray(v) ? v : []; } catch { return []; } };
const AUTH_RE = /gh auth login|not logged in|authentication|HTTP 401|bad credentials/i;
const RED = new Set(["FAILURE", "TIMED_OUT", "CANCELLED", "ACTION_REQUIRED", "STARTUP_FAILURE", "ERROR"]);
const GREEN = new Set(["SUCCESS", "NEUTRAL", "SKIPPED"]);
const RUN_RED = new Set(["failure", "timed_out", "startup_failure"]);

/** Estado de gh según la respuesta de un comando: ok, sin-gh (no está), sin-auth o error. */
export function ghStatusOf(res) {
  if (res && res.ok) return "ok";
  if (res && res.missing) return "sin-gh";
  return AUTH_RE.test(String((res && res.stderr) || "")) ? "sin-auth" : "error";
}

/** `gh search prs --review-requested=@me`: los PRs que te piden revisión. */
export function parseReviews(out) {
  return parseList(out).filter((p) => isObj(p) && Number.isInteger(p.number) && str(p.url)).map((p) => ({
    repo: str(p.repository && p.repository.nameWithOwner), repoName: str(p.repository && p.repository.name),
    number: p.number, title: str(p.title), url: str(p.url), author: str(p.author && p.author.login),
  }));
}

/** Checks de un PR (statusCheckRollup): green, red, pending o none (sin checks). */
export function rollupState(rollup) {
  const items = Array.isArray(rollup) ? rollup.filter(isObj) : [];
  if (!items.length) return "none";
  const states = items.map((c) => {
    if (c.__typename === "StatusContext" || (c.state && !c.status)) {
      const s = String(c.state || "").toUpperCase();
      return s === "SUCCESS" ? "green" : RED.has(s) ? "red" : "pending";
    }
    const conc = String(c.conclusion || "").toUpperCase();
    if (String(c.status || "").toUpperCase() !== "COMPLETED") return "pending";
    return GREEN.has(conc) ? "green" : RED.has(conc) ? "red" : "pending";
  });
  if (states.includes("red")) return "red";
  if (states.includes("pending")) return "pending";
  return "green";
}

/** `gh pr list --repo`: solo los tuyos (login) y los de las ramas de tus sesiones, con sus checks. */
export function parsePrs(out, { login, branches = [] } = {}) {
  const br = new Set(branches);
  return parseList(out).filter((p) => isObj(p) && Number.isInteger(p.number)).map((p) => ({
    number: p.number, title: str(p.title), url: str(p.url), branch: str(p.headRefName), sha: str(p.headRefOid),
    draft: Boolean(p.isDraft), mine: Boolean(login) && str(p.author && p.author.login) === login, checks: rollupState(p.statusCheckRollup),
  })).filter((p) => p.mine || br.has(p.branch));
}

/** `gh run list --repo`: los últimos runs de CI. */
export function parseRuns(out) {
  return parseList(out).filter((r) => isObj(r) && r.databaseId !== undefined).map((r) => ({
    id: r.databaseId, workflow: str(r.workflowName), branch: str(r.headBranch), status: str(r.status),
    conclusion: str(r.conclusion), url: str(r.url), at: str(r.createdAt) || null,
  }));
}

const PR_FIELDS = "number,title,url,headRefName,headRefOid,isDraft,author,statusCheckRollup";
const RUN_FIELDS = "databaseId,workflowName,headBranch,status,conclusion,url,createdAt";

/**
 * Lo que ve gh ahora. repos: [{ slug "owner/nombre", project, branches: [ramas de sus sesiones] }].
 * Primero `gh api user` (login, y de paso si gh está y tiene sesión): si no, corta ahí. Un repo
 * que falla queda con su error y sigue con los otros. Nunca tira.
 */
export async function ghFetch({ run, repos = [], timeout = GH_TIMEOUT_MS } = {}) {
  const opts = { timeout };
  const off = (status, error = null) => ({ status, error, login: null, reviews: [], repos: {} });
  let me;
  try { me = await run("gh", ["api", "user", "--jq", ".login"], opts); } catch (e) { return off("error", clip(e && e.message, 200)); }
  const status = ghStatusOf(me);
  if (status !== "ok") return off(status, status === "error" ? clip(me.stderr, 200) : null);
  const login = str(me.stdout) || null;
  const out = { status: "ok", error: null, login, reviews: [], repos: {} };
  const sr = await run("gh", ["search", "prs", "--review-requested=@me", "--state=open", "--json", "number,title,url,repository,author,updatedAt", "--limit", "30"], opts).catch(() => null);
  if (sr && sr.ok) out.reviews = parseReviews(sr.stdout);
  else out.error = clip(sr && sr.stderr, 200) || "No pude buscar los PRs que te piden revisión";
  for (const r of repos) {
    if (!r || !str(r.slug) || out.repos[r.slug]) continue;
    const branches = [...new Set((r.branches || []).filter(Boolean))];
    const entry = { project: str(r.project) || r.slug.split("/")[1], branches, prs: [], runs: [], error: null };
    const errors = [];
    const pl = await run("gh", ["pr", "list", "--repo", r.slug, "--state", "open", "--json", PR_FIELDS, "--limit", "30"], opts).catch(() => null);
    if (pl && pl.ok) entry.prs = parsePrs(pl.stdout, { login, branches });
    else errors.push(clip(pl && pl.stderr, 200) || "gh pr list falló");
    const rl = await run("gh", ["run", "list", "--repo", r.slug, "--limit", "5", "--json", RUN_FIELDS], opts).catch(() => null);
    if (rl && rl.ok) entry.runs = parseRuns(rl.stdout);
    else errors.push(clip(rl && rl.stderr, 200) || "gh run list falló");
    if (errors.length) entry.error = errors.join(" | ");
    out.repos[r.slug] = entry;
  }
  return out;
}

const openOption = (label, url) => [{ label, action: { type: "open", url } }];

/** El último run de cada workflow en cada rama (gh los da del más nuevo al más viejo). */
function latestRuns(runs) {
  const seen = new Set(), out = [];
  const sorted = runs.slice().sort((a, b) => String(b.at || "").localeCompare(String(a.at || "")));
  for (const r of sorted) {
    const k = `${r.workflow}|${r.branch}`;
    if (seen.has(k)) continue;
    seen.add(k);
    out.push(r);
  }
  return out;
}

/**
 * Cambios relevantes que todavía no tienen tarjeta: [{ key, card }]. seen: lo ya avisado
 * ([{ key }], de gh.json). card es la entrada de normalizeQueueItem (kind github, abrir en GitHub).
 */
export function ghChanges(fresh, seen = []) {
  if (!fresh || fresh.status !== "ok") return [];
  const known = new Set((seen || []).map((s) => s && s.key));
  const out = [];
  const push = (key, card) => { if (!known.has(key)) { known.add(key); out.push({ key, card }); } };
  const repos = isObj(fresh.repos) ? fresh.repos : {};
  for (const p of fresh.reviews || []) {
    const project = (repos[p.repo] && repos[p.repo].project) || p.repoName || p.repo;
    push(`review:${p.repo}#${p.number}`, {
      kind: "github", from: "GitHub", project, title: `El PR ${p.number} te pide revisión`,
      detail: clip(`${p.title} (${p.repo}${p.author ? `, de ${p.author}` : ""})`, 300), text: `${p.title}\n${p.url}`,
      options: openOption("Abrir el PR", p.url),
    });
  }
  for (const [slug, r] of Object.entries(repos)) {
    const branches = new Set(r.branches || []);
    for (const run of latestRuns(r.runs || [])) {
      if (!branches.has(run.branch) || run.status !== "completed" || !RUN_RED.has(run.conclusion) || !run.url) continue;
      push(`ci:${slug}:${run.id}`, {
        kind: "github", from: "GitHub", project: r.project, title: `Falló el CI en la rama de ${r.project}`,
        detail: clip(`${run.workflow || "CI"} en ${run.branch}`, 300), text: `${run.workflow || "CI"} falló en ${run.branch} (${slug})\n${run.url}`,
        options: openOption("Ver el CI", run.url),
      });
    }
    for (const p of r.prs || []) {
      if (p.draft || p.checks !== "green" || !p.url) continue;
      push(`green:${slug}#${p.number}@${p.sha}`, {
        kind: "github", from: "GitHub", project: r.project, title: `El PR de ${r.project} tiene los checks en verde y espera tu OK`,
        detail: clip(`PR ${p.number}: ${p.title}`, 300), text: `PR ${p.number}: ${p.title} (${p.branch})\n${p.url}`,
        options: openOption("Abrir el PR", p.url),
      });
    }
  }
  return out;
}

/** gh.json nuevo: lo que se vio ahora y lo ya avisado (added: [{ key, queueId }]), cortado en SEEN_MAX. */
export function nextGhDoc(prev, fresh, added = [], now = new Date()) {
  const base = prev && Array.isArray(prev.seen) ? prev : EMPTY_GH;
  const at = now.toISOString();
  const seen = [...base.seen, ...added.map((a) => ({ key: a.key, queueId: a.queueId || "duplicado", at }))].slice(-SEEN_MAX);
  return {
    version: 1, status: fresh.status, error: fresh.error || null, login: fresh.login || null, checkedAt: at,
    reviews: fresh.reviews || [], repos: fresh.repos || {}, seen,
  };
}

/** PR y CI de la rama de una sesión (para su barra en Sesiones), o null. git: el resumen de lib/gitwatch. */
export function ghForSession(doc, git) {
  if (!doc || !git || !git.repoSlug || !isObj(doc.repos)) return null;
  const r = doc.repos[git.repoSlug];
  if (!r) return null;
  const pr = (r.prs || []).find((p) => p.branch === git.branch) || null;
  const run = latestRuns((r.runs || []).filter((x) => x.branch === git.branch))[0] || null;
  return {
    pr: pr ? { number: pr.number, url: pr.url, checks: pr.checks, draft: pr.draft } : null,
    ci: run ? { conclusion: run.conclusion, status: run.status, url: run.url } : null,
  };
}

export function validateGh(doc) {
  const errors = [];
  if (!isObj(doc)) return { ok: false, errors: ["gh.json no es un objeto."] };
  if (doc.version !== 1) errors.push("version debe ser 1");
  if (doc.status !== null && !GH_STATUSES.includes(doc.status)) errors.push(`status inválido: ${doc.status}`);
  if (!Array.isArray(doc.reviews)) errors.push("reviews debe ser una lista");
  if (!isObj(doc.repos)) errors.push("repos debe ser un objeto");
  if (!Array.isArray(doc.seen)) errors.push("seen debe ser una lista");
  else doc.seen.forEach((s, i) => { if (!isObj(s) || !str(s.key) || !str(s.queueId)) errors.push(`seen[${i}]: key y queueId`); });
  return { ok: errors.length === 0, errors };
}

export async function readGh() {
  const doc = await readJson("gh.json");
  return doc && validateGh(doc).ok ? doc : { ...EMPTY_GH, reviews: [], repos: {}, seen: [] };
}

export async function writeGh(doc) {
  const ok = validateGh(doc);
  if (!ok.ok) throw new Error(ok.errors.join("; "));
  await writeJsonAtomic("gh.json", doc);
}
