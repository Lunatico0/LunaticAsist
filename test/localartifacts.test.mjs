// Artifacts de claude.ai publicados desde esta PC: lo puro de lib/localartifacts.mjs. La carpeta
// de transcripts, que cuenta como publish o delete en una linea, y el indice incremental que arma
// la lista agrupando por url.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, appendFileSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { claudeProjectsRoot, artifactFromLine, LocalArtifactIndex, lastUrlSegment, localArtifactLink, LOCAL_VIEW_PREFIX, LOCAL_WATCH_PREFIX } from "../lib/localartifacts.mjs";

function mkRoot() {
  return realpathSync.native(mkdtempSync(path.join(tmpdir(), "asis-locart-")));
}
const line = (obj) => JSON.stringify(obj) + "\n";

test("claudeProjectsRoot: CLAUDE_CONFIG_DIR si esta, si no ~/.claude, siempre con /projects", () => {
  const home = path.join("C:", "Users", "demo");
  assert.equal(claudeProjectsRoot({}, home), path.join(home, ".claude", "projects"));
  assert.equal(claudeProjectsRoot({ CLAUDE_CONFIG_DIR: path.join("D:", "otra", "config") }, home), path.join("D:", "otra", "config", "projects"));
});

test("artifactFromLine: publish, code/artifact, delete, y null para lo que no es un artifact de primer nivel", () => {
  const publish = {
    timestamp: "2026-11-20T10:00:00.000Z", cwd: "C:\\ws\\demo-app", sessionId: "s1",
    toolUseResult: {
      url: "https://claude.ai/artifact/GcSbBjGve3rM8Dc8NcVrT4",
      path: "C:\\ws\\demo-app\\scratchpad\\owner-h1.html",
      artifact_id: "7e6be1c2-aaaa", title: "Owner Platform H1", updated: false, icon: "checklist", seq: 1,
    },
  };
  assert.deepEqual(artifactFromLine(publish), {
    kind: "publish", url: "https://claude.ai/artifact/GcSbBjGve3rM8Dc8NcVrT4", title: "Owner Platform H1",
    path: "C:\\ws\\demo-app\\scratchpad\\owner-h1.html", icon: "checklist", at: "2026-11-20T10:00:00.000Z",
    cwd: "C:\\ws\\demo-app", sessionId: "s1", seq: 1,
  });

  const codeArtifact = { timestamp: "t2", toolUseResult: { url: "https://claude.ai/code/artifact/11111111-2222-3333-4444-555555555555", title: "Panel" } };
  const r2 = artifactFromLine(codeArtifact);
  assert.equal(r2.kind, "publish");
  assert.equal(r2.url, codeArtifact.toolUseResult.url);

  const noTitle = { timestamp: "t3", toolUseResult: { url: "https://claude.ai/artifact/abc999", path: "C:\\ws\\demo\\scratch\\plan-fase.html", artifact_id: "id1" } };
  assert.equal(artifactFromLine(noTitle).title, "plan-fase");

  const noTitleNoPath = { timestamp: "t4", toolUseResult: { url: "https://claude.ai/artifact/abc999", artifact_id: "id1" } };
  assert.equal(artifactFromLine(noTitleNoPath).title, "abc999");

  const del = { timestamp: "t5", toolUseResult: { artifact_delete: { url: "https://claude.ai/artifact/XH4fdead", deleted: true } } };
  assert.deepEqual(artifactFromLine(del), { kind: "delete", url: "https://claude.ai/artifact/XH4fdead", at: "t5" });

  assert.equal(artifactFromLine({ timestamp: "t6", toolUseResult: { unwatch: { url: "https://claude.ai/artifact/zzz" } } }), null);
  assert.equal(artifactFromLine({ timestamp: "t7", toolUseResult: { design_systems: [{ url: "https://claude.ai/artifact/zzz" }] } }), null);
  assert.equal(artifactFromLine({ type: "user", message: { content: "hola" } }), null);
  assert.equal(artifactFromLine(null), null);
  assert.equal(artifactFromLine({}), null);
});

test("index: dos sesiones y un subagente publican; republicar suma versiones y actualiza el titulo; un delete la saca; orden por lastAt", async () => {
  const root = mkRoot();
  const dir = path.join(root, "demo-app");
  mkdirSync(path.join(dir, "s1", "subagents"), { recursive: true });

  writeFileSync(path.join(dir, "s1.jsonl"), line({
    timestamp: "2026-11-20T10:00:00.000Z", cwd: dir, sessionId: "s1",
    toolUseResult: { url: "https://claude.ai/artifact/aaa", path: path.join(dir, "scratchpad", "panel.html"), title: "Panel", icon: "chart", seq: 1 },
  }));
  writeFileSync(path.join(dir, "s2.jsonl"), line({
    timestamp: "2026-11-20T11:00:00.000Z", cwd: dir, sessionId: "s2",
    toolUseResult: { url: "https://claude.ai/artifact/bbb", path: path.join(dir, "scratchpad", "report.html"), title: "Report", icon: "doc", seq: 1 },
  }));
  writeFileSync(path.join(dir, "s1", "subagents", "sub1.jsonl"), line({
    timestamp: "2026-11-20T12:00:00.000Z", cwd: dir, sessionId: "sub1",
    toolUseResult: { url: "https://claude.ai/artifact/ccc", path: path.join(dir, "scratchpad", "sub.html"), title: "Sub page", icon: "flag", seq: 1 },
  }));

  const idx = new LocalArtifactIndex({ root, cacheFile: path.join(root, "cache.json") });
  await idx.scan();
  assert.equal(idx.list().length, 3);

  appendFileSync(path.join(dir, "s1.jsonl"), line({
    timestamp: "2026-11-20T13:00:00.000Z", cwd: dir, sessionId: "s1",
    toolUseResult: { url: "https://claude.ai/artifact/aaa", path: path.join(dir, "scratchpad", "panel.html"), title: "Panel v2", icon: "chart", seq: 2 },
  }));
  appendFileSync(path.join(dir, "s2.jsonl"), line({
    timestamp: "2026-11-20T14:00:00.000Z",
    toolUseResult: { artifact_delete: { url: "https://claude.ai/artifact/bbb", deleted: true } },
  }));
  await idx.scan();

  const list = idx.list();
  assert.deepEqual(list.map((it) => it.url), ["https://claude.ai/artifact/aaa", "https://claude.ai/artifact/ccc"], "bbb quedo afuera, orden por lastAt descendente");
  assert.equal(list[0].versions, 2);
  assert.equal(list[0].title, "Panel v2", "toma el titulo del publish mas nuevo");
  assert.equal(list[0].project, "demo-app");
  assert.equal(list[1].versions, 1);
});

test("linea partida al final del archivo: recien se completa en el scan siguiente", async () => {
  const root = mkRoot();
  const dir = path.join(root, "demo-app");
  mkdirSync(dir, { recursive: true });
  const file = path.join(dir, "s1.jsonl");
  const ev = {
    timestamp: "2026-11-20T10:00:00.000Z", cwd: dir, sessionId: "s1",
    toolUseResult: { url: "https://claude.ai/artifact/partial", path: path.join(dir, "x.html"), title: "Partial", seq: 1 },
  };
  const full = JSON.stringify(ev);
  writeFileSync(file, full.slice(0, -1)); // sin el ultimo caracter ni el salto de linea: queda incompleta

  const idx = new LocalArtifactIndex({ root, cacheFile: path.join(root, "cache.json") });
  await idx.scan();
  assert.equal(idx.list().length, 0, "la linea todavia no cierra con un salto de linea");

  appendFileSync(file, full.slice(-1) + "\n");
  await idx.scan();
  assert.equal(idx.list().length, 1);
  assert.equal(idx.list()[0].title, "Partial");
});

test("scan incremental: sin cambios no relee ningun archivo; con una linea nueva solo relee ese archivo", async () => {
  const root = mkRoot();
  const dir = path.join(root, "demo-app");
  mkdirSync(dir, { recursive: true });
  const f1 = path.join(dir, "s1.jsonl"), f2 = path.join(dir, "s2.jsonl");
  writeFileSync(f1, line({ timestamp: "t1", cwd: dir, sessionId: "s1", toolUseResult: { url: "https://claude.ai/artifact/aaa", title: "Panel" } }));
  writeFileSync(f2, line({ timestamp: "t2", cwd: dir, sessionId: "s2", toolUseResult: { url: "https://claude.ai/artifact/bbb", title: "Report" } }));

  const idx = new LocalArtifactIndex({ root, cacheFile: path.join(root, "cache.json") });
  await idx.scan();
  const firstFilesRead = idx.stats.filesRead;
  assert.equal(firstFilesRead, 2);

  await idx.scan();
  assert.equal(idx.stats.filesRead, firstFilesRead, "nada cambio: ningun archivo se vuelve a leer");

  appendFileSync(f1, line({ timestamp: "t3", cwd: dir, sessionId: "s1", toolUseResult: { url: "https://claude.ai/artifact/ccc", title: "Nuevo" } }));
  await idx.scan();
  assert.equal(idx.stats.filesRead, firstFilesRead + 1, "solo el archivo que creció se vuelve a leer");
  assert.equal(idx.list().length, 3);
});

test("cache: persiste al terminar el scan y una instancia nueva lo carga sin releer nada", async () => {
  const root = mkRoot();
  const dir = path.join(root, "demo-app");
  mkdirSync(dir, { recursive: true });
  writeFileSync(path.join(dir, "s1.jsonl"), line({ timestamp: "t1", cwd: dir, sessionId: "s1", toolUseResult: { url: "https://claude.ai/artifact/aaa", title: "Panel" } }));
  const cacheFile = path.join(root, "cache.json");

  const a = new LocalArtifactIndex({ root, cacheFile });
  await a.scan();
  const listA = a.list();

  const b = new LocalArtifactIndex({ root, cacheFile });
  await b.load();
  assert.deepEqual(b.list(), listA, "la instancia nueva ve lo mismo con solo cargar el cache");
  assert.equal(b.stats.filesRead, 0, "cargar el cache no lee ningun transcript");

  await b.scan();
  assert.equal(b.stats.filesRead, 0, "un scan sobre el cache ya al dia tampoco relee nada");
  assert.deepEqual(b.list(), listA);
});

test("cache corrupto: se ignora y el indice rescanea desde cero", async () => {
  const root = mkRoot();
  const dir = path.join(root, "demo-app");
  mkdirSync(dir, { recursive: true });
  writeFileSync(path.join(dir, "s1.jsonl"), line({ timestamp: "t1", cwd: dir, sessionId: "s1", toolUseResult: { url: "https://claude.ai/artifact/aaa", title: "Panel" } }));
  const cacheFile = path.join(root, "cache.json");
  writeFileSync(cacheFile, "{ esto no es json valido");

  const idx = new LocalArtifactIndex({ root, cacheFile });
  await idx.scan();
  assert.equal(idx.list().length, 1);
  assert.equal(idx.list()[0].title, "Panel");
});

test("state(): scanning y scannedAt", async () => {
  const root = mkRoot();
  mkdirSync(path.join(root, "demo-app"), { recursive: true });
  const idx = new LocalArtifactIndex({ root, cacheFile: path.join(root, "cache.json") });
  assert.deepEqual(idx.state(), { scanning: false, scannedAt: null });
  const p = idx.scan();
  assert.equal(idx.state().scanning, true);
  await p;
  assert.equal(idx.state().scanning, false);
  assert.ok(typeof idx.state().scannedAt === "number");
});

test("sin cwd: project queda vacio", async () => {
  const root = mkRoot();
  const dir = path.join(root, "demo-app");
  mkdirSync(dir, { recursive: true });
  writeFileSync(path.join(dir, "s1.jsonl"), line({ timestamp: "t1", sessionId: "s1", toolUseResult: { url: "https://claude.ai/artifact/aaa", title: "Panel" } }));
  const idx = new LocalArtifactIndex({ root, cacheFile: path.join(root, "cache.json") });
  await idx.scan();
  assert.equal(idx.list()[0].project, "");
});

test("lastUrlSegment: el ultimo tramo de la url del artifact, sin la barra final", () => {
  assert.equal(lastUrlSegment("https://claude.ai/artifact/abc123"), "abc123");
  assert.equal(lastUrlSegment("https://claude.ai/code/artifact/xyz-999/"), "xyz-999");
  assert.equal(lastUrlSegment(""), "");
});

test("localArtifactLink: con el HTML en la PC arma view y watch; sin el HTML, ambos quedan null", () => {
  const item = { url: "https://claude.ai/artifact/abc123", path: "C:\\ws\\demo\\scratchpad\\landing.html", title: "Landing" };
  const found = localArtifactLink(item, true);
  assert.equal(found.exists, true);
  assert.equal(found.view, `${LOCAL_VIEW_PREFIX}abc123/${encodeURIComponent("landing.html")}`);
  assert.equal(found.watch, `${LOCAL_WATCH_PREFIX}abc123/${encodeURIComponent("landing.html")}`);
  assert.equal(found.url, item.url);
  assert.equal(found.title, item.title);

  const missing = localArtifactLink(item, false);
  assert.equal(missing.exists, false);
  assert.equal(missing.view, null);
  assert.equal(missing.watch, null);

  const sinPath = localArtifactLink({ ...item, path: null }, false);
  assert.equal(sinPath.view, null);
  assert.equal(sinPath.watch, null);
});

test("localArtifactLink: un artifact de tipo (su archivo local es un json de datos) no se muestra crudo", () => {
  const item = { url: "https://claude.ai/artifact/def456", path: "C:\\ws\\demo\\scratchpad\\project\\canvas.json", title: "Diseño" };
  const data = localArtifactLink(item, true);
  assert.equal(data.exists, false);
  assert.equal(data.dataOnly, true);
  assert.equal(data.view, null);
  assert.equal(data.watch, null);
  assert.equal(localArtifactLink({ ...item, path: "C:\\ws\\demo\\logo.SVG" }, true).dataOnly, false);
  assert.equal(localArtifactLink({ ...item, path: "C:\\ws\\demo\\notas.md" }, true).exists, true);
  assert.equal(localArtifactLink(item, false).dataOnly, false);
});
