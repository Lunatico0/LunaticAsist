import "./helpers/profile.mjs";
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, existsSync, readdirSync, writeFileSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

process.env.ASISTENTE_DATA = mkdtempSync(path.join(tmpdir(), "asis-att-"));
const store = await import("../lib/store.mjs");
const att = await import("../lib/attachments.mjs");
const chat = await import("../lib/chat.mjs");
const { saveConversation, trashConversation, purgeTrash, CHAT_DIR } = store;
const ROOT = path.join(CHAT_DIR, "adjuntos");
const TRASH = path.join(CHAT_DIR, "papelera");

const bytes = (...xs) => Buffer.from(xs);
const PNG = Buffer.concat([bytes(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a), Buffer.alloc(32)]);
const JPG = Buffer.concat([bytes(0xff, 0xd8, 0xff, 0xe0), Buffer.alloc(32)]);
const GIF = Buffer.concat([Buffer.from("GIF89a"), Buffer.alloc(32)]);
const WEBP = Buffer.concat([Buffer.from("RIFF"), bytes(0x24, 0, 0, 0), Buffer.from("WEBP"), Buffer.alloc(32)]);
const conv = (id) => ({ id, title: `Conv ${id}`, createdAt: "2026-11-19T10:00:00.000Z", claudeSessionId: "11111111-1111-4111-8111-111111111111", claudeStarted: true, messages: [] });

test("validateImage: acepta png, jpg, gif y webp por magic bytes", () => {
  assert.deepEqual(att.validateImage(PNG), { ok: true, ext: "png", mime: "image/png", size: PNG.length });
  assert.equal(att.validateImage(JPG).ext, "jpg");
  assert.equal(att.validateImage(GIF).ext, "gif");
  assert.equal(att.validateImage(Buffer.concat([Buffer.from("GIF87a"), Buffer.alloc(8)])).ext, "gif");
  assert.equal(att.validateImage(WEBP).mime, "image/webp");
});

test("validateImage: rechaza lo que no es imagen aunque diga serlo (no mira el Content-Type)", () => {
  for (const b of [
    Buffer.alloc(0),
    Buffer.from("hola, soy texto"),
    Buffer.from("%PDF-1.7 ..."),
    Buffer.from("<svg xmlns='http://www.w3.org/2000/svg'></svg>"),
    Buffer.concat([Buffer.from("BM"), Buffer.alloc(32)]),
    Buffer.concat([Buffer.from("RIFF"), bytes(0x24, 0, 0, 0), Buffer.from("WAVE"), Buffer.alloc(8)]),
    bytes(0x89, 0x50, 0x4e),
  ]) {
    const r = att.validateImage(b);
    assert.equal(r.ok, false, b.toString("latin1").slice(0, 12));
    assert.ok(r.error);
  }
});

test("validateImage: máximo 10 MB por imagen", () => {
  assert.equal(att.MAX_ATTACH_BYTES, 10 * 1024 * 1024);
  const big = Buffer.concat([PNG, Buffer.alloc(att.MAX_ATTACH_BYTES - PNG.length + 1)]);
  const r = att.validateImage(big);
  assert.equal(r.ok, false);
  assert.match(r.error, /10 MB/);
  const justo = Buffer.concat([PNG, Buffer.alloc(att.MAX_ATTACH_BYTES - PNG.length)]);
  assert.equal(att.validateImage(justo).ok, true);
});

test("resolveAttachment: solo nombres dentro de adjuntos/<conversación>, sin path traversal", () => {
  const ok = att.resolveAttachment(ROOT, "aaaaaaaa", "1763550000000-0a1b2c3d.png");
  assert.equal(ok, path.join(ROOT, "aaaaaaaa", "1763550000000-0a1b2c3d.png"));
  assert.ok(path.isAbsolute(ok));
  for (const name of [
    "../settings.json", "..\\settings.png", "../../x.png", "..", ".", "",
    "sub/../../x.png", "sub\\..\\..\\x.png", "a/b.png", "a\\b.png", "./x.png",
    "C:\\Windows\\win.png", "C:/Windows/win.png", "/etc/passwd.png", "\\\\server\\share\\x.png",
    "x.exe", "x.png.exe", "x.svg", "x", null, undefined, 42,
  ]) assert.equal(att.resolveAttachment(ROOT, "aaaaaaaa", name), null, String(name));
  for (const id of ["..", "../chat", "..\\chat", "aaaa/bbbb", "a", "", "C:\\x\\yyyyyy"]) {
    assert.equal(att.resolveAttachment(ROOT, id, "1763550000000-0a1b2c3d.png"), null, id);
  }
});

test("isInside: separadores mezclados de Windows y rutas ajenas", () => {
  const root = path.resolve(tmpdir(), "raiz", "adjuntos");
  assert.equal(att.isInside(root, path.join(root, "conv", "a.png")), true);
  assert.equal(att.isInside(root, root + "/conv\\a.png"), true);
  assert.equal(att.isInside(root, root + "\\..\\..\\otra\\a.png"), false);
  assert.equal(att.isInside(root, root + "/../adjuntos-falso/a.png"), false);
  assert.equal(att.isInside(root, root + "-falso/a.png"), false);
  assert.equal(att.isInside(root, root), false, "la raíz misma no es un adjunto");
  assert.equal(att.isInside(root, path.resolve(tmpdir(), "otra", "a.png")), false);
});

test("saveAttachment: guarda en adjuntos/<id>/<nombre único>.<ext>, atómico (sin .tmp)", async () => {
  const a = await att.saveAttachment({ root: ROOT, convId: "cccccccc", buf: PNG });
  const b = await att.saveAttachment({ root: ROOT, convId: "cccccccc", buf: PNG });
  assert.notEqual(a.name, b.name);
  assert.match(a.name, /\.png$/);
  assert.equal(a.path, path.join(ROOT, "cccccccc", a.name));
  assert.ok(path.isAbsolute(a.path));
  assert.equal(a.mime, "image/png");
  assert.equal(a.size, PNG.length);
  assert.ok(existsSync(a.path));
  assert.deepEqual(readdirSync(path.join(ROOT, "cccccccc")).filter((f) => f.endsWith(".tmp")), []);
  await assert.rejects(att.saveAttachment({ root: ROOT, convId: "cccccccc", buf: Buffer.from("no") }), (e) => e.status === 415);
  await assert.rejects(att.saveAttachment({ root: ROOT, convId: "../x", buf: PNG }), (e) => e.status === 400);
});

test("collectAttachments: máximo 5 por mensaje, solo archivos que existen en esa conversación", async () => {
  assert.equal(att.MAX_ATTACH_PER_MSG, 5);
  const saved = [];
  for (let i = 0; i < 6; i++) saved.push(await att.saveAttachment({ root: ROOT, convId: "dddddddd", buf: i % 2 ? JPG : PNG }));
  const r = await att.collectAttachments(ROOT, "dddddddd", saved.slice(0, 5).map((s) => s.name));
  assert.equal(r.ok, true);
  assert.equal(r.items.length, 5);
  assert.deepEqual(r.items[1], { name: saved[1].name, path: saved[1].path, mime: "image/jpeg", size: JPG.length });
  const six = await att.collectAttachments(ROOT, "dddddddd", saved.map((s) => s.name));
  assert.equal(six.ok, false);
  assert.match(six.error, /5/);
  assert.equal((await att.collectAttachments(ROOT, "dddddddd", ["../x.png"])).ok, false);
  assert.equal((await att.collectAttachments(ROOT, "eeeeeeee", [saved[0].name])).ok, false, "de otra conversación no");
  assert.equal((await att.collectAttachments(ROOT, "dddddddd", ["1763550000000-ffffffff.png"])).ok, false, "no existe");
  assert.deepEqual(await att.collectAttachments(ROOT, "dddddddd", undefined), { ok: true, items: [] });
  assert.equal((await att.collectAttachments(ROOT, "dddddddd", "x.png")).ok, false);
});

test("líneas para el modelo: una por imagen con la ruta ABSOLUTA, sin base64", () => {
  const p1 = "C:\\ws\\acme\\asistente\\data\\chat\\adjuntos\\abc12345\\1-aaaaaaaa.png";
  const p2 = "C:\\ws\\acme\\asistente\\data\\chat\\adjuntos\\abc12345\\2-bbbbbbbb.jpg";
  const items = [{ path: p1, mime: "image/png", size: 10 }, { path: p2, mime: "image/jpeg", size: 20 }];
  assert.equal(att.modelAttachmentLines(items), `[Imagen adjunta: ${p1}]\n[Imagen adjunta: ${p2}]`);
  assert.equal(att.altAttachmentLines(items), `[Imagen adjunta que este proveedor no puede ver: ${p1}]\n[Imagen adjunta que este proveedor no puede ver: ${p2}]`);
  assert.equal(att.modelAttachmentLines([]), "");
  assert.equal(att.modelAttachmentLines(undefined), "");
});

test("buildTurnPrompt: Claude recibe las rutas al final del turno; el alternativo, el aviso de que no las ve", () => {
  const p = path.join(ROOT, "abc12345", "1-aaaaaaaa.png");
  const now = new Date("2026-11-19T15:00:00Z");
  const c = chat.buildTurnPrompt({ now, convId: "abc12345", text: "¿Qué dice esto?", attachments: [{ path: p }] });
  const lines = c.split("\n");
  assert.match(lines[0], /^\[Ahora: .*\] \[Conversación abc12345\]$/);
  assert.equal(lines[1], "¿Qué dice esto?");
  assert.equal(lines[lines.length - 1], `[Imagen adjunta: ${p}]`);
  assert.doesNotMatch(c, /base64/);
  const o = chat.buildTurnPrompt({ now, convId: "abc12345", text: "¿Qué dice esto?", attachments: [{ path: p }], provider: "openai" });
  assert.equal(o.split("\n").pop(), `[Imagen adjunta que este proveedor no puede ver: ${p}]`);
  const solo = chat.buildTurnPrompt({ now, convId: "abc12345", text: "", attachments: [{ path: p }] });
  assert.deepEqual(solo.split("\n").slice(1), [`[Imagen adjunta: ${p}]`], "solo imágenes, sin línea vacía");
  const sin = chat.buildTurnPrompt({ now, convId: "abc12345", text: "hola", pending: [{ from: "kioskoone-d8", project: "Kiosko", content: "listo" }] });
  assert.match(sin, /\[Respuestas de sesiones que llegaron:\n- kioskoone-d8 \(Kiosko\): listo\]\nhola$/);
});

test("ROLE: mirar las imágenes con Read y pasarlas a otra sesión por SendMessage con la ruta", () => {
  for (const r of [chat.ROLE, chat.roleLive("asistente-abc1")]) {
    assert.match(r, /\[Imagen adjunta: /);
    assert.match(r, /Read/);
    assert.match(r, /SendMessage[^\n]*ruta absoluta/);
    assert.match(r, /[Nn]unca inventes/);
    assert.doesNotMatch(r, /[\u2013\u2014]/);
  }
});

test("al borrar del todo la conversación se borran sus adjuntos; en la papelera quedan", async () => {
  await saveConversation(conv("ffffffff"));
  await saveConversation(conv("gggggggg"));
  const a = await att.saveAttachment({ root: ROOT, convId: "ffffffff", buf: PNG });
  const b = await att.saveAttachment({ root: ROOT, convId: "gggggggg", buf: GIF });
  await trashConversation("ffffffff", new Date("2026-11-19T12:00:00Z"));
  await att.purgeOrphanAttachments(ROOT, { chatDir: CHAT_DIR, trashDir: TRASH });
  assert.ok(existsSync(a.path), "en la papelera se puede deshacer: los adjuntos quedan");
  assert.equal(await purgeTrash(new Date("2026-11-19T12:03:00Z"), 120000), 1);
  const n = await att.purgeOrphanAttachments(ROOT, { chatDir: CHAT_DIR, trashDir: TRASH });
  assert.ok(n >= 1);
  assert.equal(existsSync(path.join(ROOT, "ffffffff")), false);
  assert.ok(existsSync(b.path), "los de otra conversación no se tocan");
  // Carpetas raras dentro de adjuntos (que no son ids) no se tocan.
  mkdirSync(path.join(ROOT, "no es id"), { recursive: true });
  writeFileSync(path.join(ROOT, "suelto.txt"), "x");
  await att.purgeOrphanAttachments(ROOT, { chatDir: CHAT_DIR, trashDir: TRASH });
  assert.ok(existsSync(path.join(ROOT, "no es id")));
  assert.ok(existsSync(path.join(ROOT, "suelto.txt")));
  assert.equal(await att.purgeOrphanAttachments(path.join(ROOT, "no-existe"), { chatDir: CHAT_DIR, trashDir: TRASH }), 0);
});

test("contentTypeFor: el Content-Type sale de la extensión del nombre ya validado", () => {
  assert.equal(att.contentTypeFor("1-a.png"), "image/png");
  assert.equal(att.contentTypeFor("1-a.jpg"), "image/jpeg");
  assert.equal(att.contentTypeFor("1-a.jpeg"), "image/jpeg");
  assert.equal(att.contentTypeFor("1-a.gif"), "image/gif");
  assert.equal(att.contentTypeFor("1-a.webp"), "image/webp");
  assert.equal(att.contentTypeFor("1-a.svg"), null);
});

test("endpoints: subir, servir, rechazar tipo falso, origen ajeno y traversal; /send valida los adjuntos", { timeout: 60000 }, async () => {
  const { spawn } = await import("node:child_process");
  const { fileURLToPath } = await import("node:url");
  const APP = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
  const port = 4597;
  const data = mkdtempSync(path.join(tmpdir(), "asis-att-srv-"));
  const server = spawn(process.execPath, [path.join(APP, "server.mjs")], {
    env: { ...process.env, ASISTENTE_PORT: String(port), ASISTENTE_DATA: data, ASISTENTE_NO_DESKTOP: "1" }, stdio: "ignore", windowsHide: true,
  });
  try {
    const base = `http://127.0.0.1:${port}`;
    for (let i = 0; i < 40; i++) { try { if ((await fetch(`${base}/api/health`)).ok) break; } catch { /* arranca */ } await new Promise((r) => setTimeout(r, 150)); }
    const conv = await (await fetch(`${base}/api/chat/new`, { method: "POST" })).json();
    const up = (body, headers = {}, id = conv.id) => fetch(`${base}/api/chat/${id}/attachments`, { method: "POST", headers: { "Content-Type": "image/png", ...headers }, body });

    const r = await up(PNG);
    assert.equal(r.status, 200);
    const a = await r.json();
    assert.equal(a.path, path.join(data, "chat", "adjuntos", conv.id, a.name));
    assert.equal(a.url, `/api/chat/${conv.id}/attachments/${a.name}`);
    const g = await fetch(base + a.url);
    assert.equal(g.status, 200);
    assert.equal(g.headers.get("content-type"), "image/png");
    assert.deepEqual(Buffer.from(await g.arrayBuffer()), PNG);

    assert.equal((await up(Buffer.from("no soy png"))).status, 415, "Content-Type de imagen pero bytes de texto");
    assert.equal((await up(PNG, { Origin: "http://evil.example" })).status, 403);
    assert.equal((await up(PNG, {}, "no-existe-123")).status, 404);
    for (const bad of ["..%2F..%2Fsettings.json", "..%5C..%5Csettings.json", "%2E%2E", "x.svg"]) {
      assert.equal((await fetch(`${base}/api/chat/${conv.id}/attachments/${bad}`)).status, 404, bad);
    }

    const send = (body) => fetch(`${base}/api/chat/${conv.id}/send`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
    assert.equal((await send({ text: "" })).status, 400, "sin texto ni imágenes");
    assert.equal((await send({ text: "", attachments: ["../x.png"] })).status, 400);
    assert.equal((await send({ text: "hola", attachments: Array(6).fill(a.name) })).status, 400, "más de 5");
  } finally {
    server.kill();
  }
});
