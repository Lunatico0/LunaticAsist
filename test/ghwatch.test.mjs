import "./helpers/profile.mjs";
// 3.1: vigía de GitHub y CI. Todo con un runner falso: ningún test corre gh contra GitHub.
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  parseReviews, rollupState, parsePrs, parseRuns, ghFetch, ghChanges, nextGhDoc, ghForSession,
  ghStatusOf, validateGh, EMPTY_GH,
} from "../lib/ghwatch.mjs";
import { normalizeQueueItem, addQueueItem, QUEUE_KINDS } from "../lib/queue.mjs";
import { queueNotice } from "../lib/widget.mjs";

const ok = (v) => ({ ok: true, code: 0, stdout: typeof v === "string" ? v : JSON.stringify(v), stderr: "" });
const fail = (stderr, code = 1) => ({ ok: false, code, stdout: "", stderr });

const SEARCH = [
  { number: 214, title: "feat: login nuevo", url: "https://github.com/demo-org/demo-api/pull/214", repository: { name: "demo-api", nameWithOwner: "demo-org/demo-api" }, author: { login: "otra-persona" }, updatedAt: "2026-11-26T12:00:00Z" },
];
const green = [{ __typename: "CheckRun", name: "test", status: "COMPLETED", conclusion: "SUCCESS" }, { __typename: "StatusContext", context: "ci/lint", state: "SUCCESS" }];
const PRS = [
  { number: 12, title: "fix: totales", url: "https://github.com/demo-org/demo-api/pull/12", headRefName: "fix/totales", headRefOid: "aaa111", isDraft: false, author: { login: "yo" }, statusCheckRollup: green },
  { number: 13, title: "feat: sesión", url: "https://github.com/demo-org/demo-api/pull/13", headRefName: "feat/sesion", headRefOid: "bbb222", isDraft: false, author: { login: "bot-de-ci" }, statusCheckRollup: [{ __typename: "CheckRun", status: "IN_PROGRESS", conclusion: "" }] },
  { number: 14, title: "chore: ajeno", url: "https://github.com/demo-org/demo-api/pull/14", headRefName: "otra/rama", headRefOid: "ccc333", isDraft: false, author: { login: "otra-persona" }, statusCheckRollup: green },
  { number: 15, title: "wip: borrador", url: "https://github.com/demo-org/demo-api/pull/15", headRefName: "wip", headRefOid: "ddd444", isDraft: true, author: { login: "yo" }, statusCheckRollup: green },
];
const RUNS = [
  { databaseId: 903, workflowName: "CI", headBranch: "feat/sesion", status: "completed", conclusion: "failure", url: "https://github.com/demo-org/demo-api/actions/runs/903", createdAt: "2026-11-26T14:00:00Z" },
  { databaseId: 902, workflowName: "CI", headBranch: "fix/totales", status: "completed", conclusion: "success", url: "https://github.com/demo-org/demo-api/actions/runs/902", createdAt: "2026-11-26T13:00:00Z" },
  { databaseId: 901, workflowName: "CI", headBranch: "fix/totales", status: "completed", conclusion: "failure", url: "https://github.com/demo-org/demo-api/actions/runs/901", createdAt: "2026-11-26T12:00:00Z" },
  { databaseId: 900, workflowName: "CI", headBranch: "otra/rama", status: "completed", conclusion: "failure", url: "https://github.com/demo-org/demo-api/actions/runs/900", createdAt: "2026-11-26T11:00:00Z" },
];
const REPOS = [{ slug: "demo-org/demo-api", project: "demo-api", branches: ["feat/sesion"] }];

test("parseReviews: número, título, link y repo de cada PR que te pide revisión", () => {
  assert.deepEqual(parseReviews(JSON.stringify(SEARCH)), [{ repo: "demo-org/demo-api", repoName: "demo-api", number: 214, title: "feat: login nuevo", url: "https://github.com/demo-org/demo-api/pull/214", author: "otra-persona" }]);
  assert.deepEqual(parseReviews("no es json"), []);
  assert.deepEqual(parseReviews("[]"), []);
});

test("rollupState: verde, rojo, en curso y sin checks", () => {
  assert.equal(rollupState(green), "green");
  assert.equal(rollupState([{ __typename: "CheckRun", status: "COMPLETED", conclusion: "SKIPPED" }, { __typename: "CheckRun", status: "COMPLETED", conclusion: "NEUTRAL" }]), "green");
  assert.equal(rollupState([...green, { __typename: "CheckRun", status: "COMPLETED", conclusion: "FAILURE" }]), "red");
  assert.equal(rollupState([{ __typename: "StatusContext", state: "ERROR" }]), "red");
  assert.equal(rollupState([...green, { __typename: "CheckRun", status: "QUEUED", conclusion: "" }]), "pending");
  assert.equal(rollupState([{ __typename: "StatusContext", state: "PENDING" }]), "pending");
  assert.equal(rollupState([]), "none");
  assert.equal(rollupState(null), "none");
});

test("parsePrs: los tuyos y los de las ramas de tus sesiones; los ajenos no", () => {
  const prs = parsePrs(JSON.stringify(PRS), { login: "yo", branches: ["feat/sesion"] });
  assert.deepEqual(prs.map((p) => [p.number, p.mine, p.checks, p.branch]), [[12, true, "green", "fix/totales"], [13, false, "pending", "feat/sesion"], [15, true, "green", "wip"]]);
  assert.equal(prs[0].sha, "aaa111");
  assert.equal(prs[2].draft, true);
  assert.deepEqual(parsePrs("roto", { login: "yo", branches: [] }), []);
});

test("parseRuns: id, rama, workflow, estado y link", () => {
  const runs = parseRuns(JSON.stringify(RUNS));
  assert.equal(runs.length, 4);
  assert.deepEqual(runs[0], { id: 903, workflow: "CI", branch: "feat/sesion", status: "completed", conclusion: "failure", url: "https://github.com/demo-org/demo-api/actions/runs/903", at: "2026-11-26T14:00:00Z" });
  assert.deepEqual(parseRuns(""), []);
});

test("ghStatusOf: gh que no está, sin sesión y otro error", () => {
  assert.equal(ghStatusOf({ ok: false, missing: true }), "sin-gh");
  assert.equal(ghStatusOf(fail("To get started with GitHub CLI, please run:  gh auth login")), "sin-auth");
  assert.equal(ghStatusOf(fail("HTTP 401: Bad credentials (https://api.github.com/user)")), "sin-auth");
  assert.equal(ghStatusOf(fail("error connecting to api.github.com")), "error");
  assert.equal(ghStatusOf(ok("yo")), "ok");
});

/** Runner falso de gh: responde por los dos primeros argumentos y anota cada llamada. */
function fakeGh(answers) {
  const calls = [];
  const run = async (cmd, args, opts) => {
    calls.push({ cmd, args, opts });
    const a = answers[`${args[0]} ${args[1]}`];
    return typeof a === "function" ? a(args) : a || fail("sin respuesta");
  };
  return { run, calls };
}

test("ghFetch: login, PRs que te piden revisión y, por repo, PRs con checks y últimos runs; args en lista y timeout", async () => {
  const { run, calls } = fakeGh({ "api user": ok("yo\n"), "search prs": ok(SEARCH), "pr list": ok(PRS), "run list": ok(RUNS) });
  const f = await ghFetch({ run, repos: REPOS, timeout: 4321 });
  assert.equal(f.status, "ok");
  assert.equal(f.login, "yo");
  assert.equal(f.reviews.length, 1);
  assert.deepEqual(f.repos["demo-org/demo-api"].prs.map((p) => p.number), [12, 13, 15]);
  assert.equal(f.repos["demo-org/demo-api"].runs.length, 4);
  assert.equal(f.repos["demo-org/demo-api"].project, "demo-api");
  assert.ok(calls.every((c) => c.cmd === "gh" && Array.isArray(c.args) && c.opts.timeout === 4321));
  const argv = calls.map((c) => c.args.join(" "));
  assert.equal(argv[0], "api user --jq .login");
  assert.match(argv[1], /^search prs --review-requested=@me --state=open --json number,title,url,repository,author,updatedAt/);
  assert.match(argv[2], /^pr list --repo demo-org\/demo-api --state open --json .*statusCheckRollup/);
  assert.match(argv[3], /^run list --repo demo-org\/demo-api --limit 5 --json /);
});

test("ghFetch: sin gh instalado no rompe, no sigue llamando y queda el estado", async () => {
  const { run, calls } = fakeGh({ "api user": { ok: false, code: null, missing: true, stdout: "", stderr: "" } });
  const f = await ghFetch({ run, repos: REPOS });
  assert.equal(f.status, "sin-gh");
  assert.equal(calls.length, 1);
  assert.deepEqual(f.reviews, []);
  assert.deepEqual(f.repos, {});
});

test("ghFetch: gh sin sesión queda sin-auth, sin pedir credenciales", async () => {
  const { run, calls } = fakeGh({ "api user": fail("To get started with GitHub CLI, please run:  gh auth login") });
  const f = await ghFetch({ run, repos: REPOS });
  assert.equal(f.status, "sin-auth");
  assert.equal(calls.length, 1);
  assert.ok(!calls.some((c) => c.args.includes("login")), "nunca corre gh auth login");
});

test("ghFetch: un repo que falla no frena a los otros", async () => {
  const { run } = fakeGh({
    "api user": ok("yo"), "search prs": ok([]),
    "pr list": (args) => (args.includes("demo-org/privado") ? fail("GraphQL: Could not resolve to a Repository") : ok(PRS)),
    "run list": (args) => (args.includes("demo-org/privado") ? fail("HTTP 404") : ok(RUNS)),
  });
  const f = await ghFetch({ run, repos: [{ slug: "demo-org/privado", project: "privado", branches: [] }, ...REPOS] });
  assert.equal(f.status, "ok");
  assert.match(f.repos["demo-org/privado"].error, /Repository|404/);
  assert.equal(f.repos["demo-org/demo-api"].prs.length, 3);
});

const fetched = async () => ghFetch({ run: fakeGh({ "api user": ok("yo"), "search prs": ok(SEARCH), "pr list": ok(PRS), "run list": ok(RUNS) }).run, repos: REPOS });

test("ghChanges: PR que te pide revisión, CI rojo en la rama de una sesión y tu PR en verde; nada más", async () => {
  const ch = ghChanges(await fetched(), []);
  assert.deepEqual(ch.map((c) => c.key), ["review:demo-org/demo-api#214", "ci:demo-org/demo-api:903", "green:demo-org/demo-api#12@aaa111"]);
  const [review, ci, ok12] = ch.map((c) => c.card);
  assert.equal(review.title, "El PR 214 te pide revisión");
  assert.equal(ci.title, "Falló el CI en la rama de demo-api");
  assert.equal(ok12.title, "El PR de demo-api tiene los checks en verde y espera tu OK");
  for (const c of [review, ci, ok12]) {
    assert.equal(c.kind, "github");
    assert.equal(c.options[0].action.type, "open");
    assert.match(c.options[0].action.url, /^https:\/\/github\.com\//);
  }
  assert.equal(ci.options[0].action.url, "https://github.com/demo-org/demo-api/actions/runs/903");
});

test("ghChanges: CI que ya volvió a verde, borrador, checks en curso y ramas ajenas no son tarjeta", async () => {
  const f = await fetched();
  const keys = ghChanges(f, []).map((c) => c.key);
  assert.ok(!keys.includes("ci:demo-org/demo-api:901"), "el último run de fix/totales es verde");
  assert.ok(!keys.includes("ci:demo-org/demo-api:900"), "otra/rama no es de una sesión");
  assert.ok(!keys.some((k) => k.includes("#15")), "borrador");
  assert.ok(!keys.some((k) => k.includes("#13")), "checks en curso");
  assert.ok(!keys.some((k) => k.includes("#14")), "PR ajeno");
});

test("ghChanges: sin gh o sin sesión no hay tarjetas", () => {
  assert.deepEqual(ghChanges({ status: "sin-auth", reviews: [], repos: {} }, []), []);
});

test("dedupe entre corridas: lo ya avisado no vuelve; un commit nuevo en verde sí", async () => {
  const f = await fetched();
  const first = ghChanges(f, []);
  const now = new Date("2026-11-26T15:00:00Z");
  const doc = nextGhDoc(EMPTY_GH, f, first.map((c, i) => ({ key: c.key, queueId: `q-${i}` })), now);
  assert.equal(validateGh(doc).ok, true, validateGh(doc).errors.join("; "));
  assert.deepEqual(ghChanges(f, doc.seen), []);
  const again = nextGhDoc(doc, f, [], new Date("2026-11-26T15:05:00Z"));
  assert.equal(again.seen.length, 3, "el visto se conserva");
  const pushed = { ...f, repos: { ...f.repos, "demo-org/demo-api": { ...f.repos["demo-org/demo-api"], prs: f.repos["demo-org/demo-api"].prs.map((p) => (p.number === 12 ? { ...p, sha: "eee555" } : p)) } } };
  assert.deepEqual(ghChanges(pushed, again.seen).map((c) => c.key), ["green:demo-org/demo-api#12@eee555"]);
});

test("nextGhDoc: guarda estado, login, revisiones y repos; el visto se corta en 500", async () => {
  const f = await fetched();
  const many = Array.from({ length: 520 }, (_, i) => ({ key: `k${i}`, queueId: `q${i}` }));
  const doc = nextGhDoc(EMPTY_GH, f, many, new Date("2026-11-26T15:00:00Z"));
  assert.equal(doc.status, "ok");
  assert.equal(doc.login, "yo");
  assert.equal(doc.checkedAt, "2026-11-26T15:00:00.000Z");
  assert.equal(doc.seen.length, 500);
  assert.equal(doc.seen.at(-1).key, "k519");
  const off = nextGhDoc(doc, { status: "sin-auth", error: "gh auth login", login: null, reviews: [], repos: {} }, [], new Date());
  assert.equal(off.status, "sin-auth");
  assert.equal(off.seen.length, 500, "sin gh no se pierde lo ya avisado");
});

test("ghForSession: PR y CI de la rama de la sesión", async () => {
  const doc = nextGhDoc(EMPTY_GH, await fetched(), [], new Date());
  const v = ghForSession(doc, { repoSlug: "demo-org/demo-api", branch: "feat/sesion" });
  assert.deepEqual(v.pr, { number: 13, url: "https://github.com/demo-org/demo-api/pull/13", checks: "pending", draft: false });
  assert.deepEqual(v.ci, { conclusion: "failure", status: "completed", url: "https://github.com/demo-org/demo-api/actions/runs/903" });
  assert.equal(ghForSession(doc, { repoSlug: "demo-org/otro", branch: "main" }), null);
  assert.equal(ghForSession(doc, null), null);
});

test("la tarjeta entra a la cola como kind github y el widget la rotula", async () => {
  assert.ok(QUEUE_KINDS.includes("github"));
  const now = new Date("2026-11-26T15:00:00Z");
  const [c] = ghChanges(await fetched(), []);
  const item = normalizeQueueItem(c.card, { id: "q-1", now });
  assert.equal(item.kind, "github");
  const r = addQueueItem({ version: 1, items: [] }, item, now);
  assert.equal(r.duplicate, false);
  assert.equal(queueNotice(item).view.label, "GitHub");
});
