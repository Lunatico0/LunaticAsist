// Imágenes adjuntas al chat (v6). Se guardan en data/chat/adjuntos/<conversación>/
// y al modelo le llega solo la ruta absoluta (nada de base64): Claude las abre con
// Read y las puede pasar a otra sesión por SendMessage con esa misma ruta.
// Acá vive la lógica pura (tipo por magic bytes, tamaño, nombres, rutas seguras);
// server.mjs y chat.mjs solo la usan.
import { randomBytes } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdir, readdir, rename, rm, stat, writeFile, unlink } from "node:fs/promises";
import path from "node:path";

export const MAX_ATTACH_BYTES = 10 * 1024 * 1024;
export const MAX_ATTACH_PER_MSG = 5;

const ID_RE = /^[a-z0-9-]{6,64}$/i; // el mismo de store.mjs
// Solo los nombres que genera uniqueName: sin barras, sin puntos de más, sin extensiones raras.
const NAME_RE = /^\d{10,16}-[0-9a-f]{8}\.(png|jpg|gif|webp)$/;
const MIME = { png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", gif: "image/gif", webp: "image/webp" };

const err = (status, message) => Object.assign(new Error(message), { status });
const startsWith = (buf, sig, at = 0) => buf.length >= at + sig.length && sig.every((b, i) => buf[at + i] === b);
const ascii = (s) => [...s].map((c) => c.charCodeAt(0));

/** Tipo real por los primeros bytes (no confía en el Content-Type). null si no es png, jpg, gif ni webp. */
export function detectImageType(buf) {
  if (!Buffer.isBuffer(buf)) return null;
  if (startsWith(buf, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) return { ext: "png", mime: MIME.png };
  if (startsWith(buf, [0xff, 0xd8, 0xff])) return { ext: "jpg", mime: MIME.jpg };
  if (startsWith(buf, ascii("GIF87a")) || startsWith(buf, ascii("GIF89a"))) return { ext: "gif", mime: MIME.gif };
  if (startsWith(buf, ascii("RIFF")) && startsWith(buf, ascii("WEBP"), 8)) return { ext: "webp", mime: MIME.webp };
  return null;
}

/** { ok, ext, mime, size } o { ok: false, status, error } con un texto para mostrar. */
export function validateImage(buf) {
  if (!Buffer.isBuffer(buf) || !buf.length) return { ok: false, status: 400, error: "La imagen está vacía." };
  if (buf.length > MAX_ATTACH_BYTES) return { ok: false, status: 413, error: "La imagen pasa los 10 MB." };
  const t = detectImageType(buf);
  if (!t) return { ok: false, status: 415, error: "Solo se aceptan imágenes png, jpg, gif o webp." };
  return { ok: true, ext: t.ext, mime: t.mime, size: buf.length };
}

/** Content-Type por la extensión de un nombre ya validado. */
export function contentTypeFor(name) {
  return MIME[path.extname(String(name)).slice(1).toLowerCase()] || null;
}

export const uniqueName = (ext) => `${Date.now()}-${randomBytes(4).toString("hex")}.${ext}`;

/** true si p queda ADENTRO de root (no la raíz misma). En Windows compara sin mayúsculas. */
export function isInside(root, p) {
  const norm = (x) => (process.platform === "win32" ? path.resolve(x).toLowerCase() : path.resolve(x));
  const rel = path.relative(norm(root), norm(String(p)));
  return Boolean(rel) && !rel.startsWith("..") && !path.isAbsolute(rel);
}

/** Ruta absoluta de un adjunto, o null si el id o el nombre no son válidos o se escapan de adjuntos/. */
export function resolveAttachment(root, convId, name) {
  if (typeof convId !== "string" || !ID_RE.test(convId)) return null;
  if (typeof name !== "string" || !NAME_RE.test(name)) return null;
  const p = path.join(path.resolve(root), convId, name);
  return isInside(path.join(path.resolve(root), convId), p) ? p : null;
}

/** Valida y guarda una imagen con escritura atómica (tmp + rename). Devuelve el descriptor. */
export async function saveAttachment({ root, convId, buf }) {
  if (typeof convId !== "string" || !ID_RE.test(convId)) throw err(400, "id de conversación inválido");
  const v = validateImage(buf);
  if (!v.ok) throw err(v.status, v.error);
  const name = uniqueName(v.ext);
  const p = resolveAttachment(root, convId, name);
  if (!p) throw err(400, "nombre inválido");
  await mkdir(path.dirname(p), { recursive: true });
  const tmp = `${p}.${process.pid}.tmp`;
  await writeFile(tmp, buf);
  try { await rename(tmp, p); } catch (e) { await unlink(tmp).catch(() => {}); throw e; }
  return { name, path: p, mime: v.mime, size: v.size };
}

/**
 * Lo que el cliente manda en /send (nombres de adjuntos ya subidos) a descriptores
 * verificados: de esa conversación, existentes y como máximo 5.
 */
export async function collectAttachments(root, convId, names) {
  if (names === undefined || names === null) return { ok: true, items: [] };
  if (!Array.isArray(names)) return { ok: false, error: "Adjuntos inválidos." };
  if (names.length > MAX_ATTACH_PER_MSG) return { ok: false, error: `Máximo ${MAX_ATTACH_PER_MSG} imágenes por mensaje.` };
  const items = [];
  for (const name of names) {
    const p = resolveAttachment(root, convId, name);
    if (!p) return { ok: false, error: "Adjunto inválido." };
    const st = await stat(p).catch(() => null);
    if (!st || !st.isFile()) return { ok: false, error: "No encontré una de las imágenes. Volvé a adjuntarla." };
    items.push({ name, path: p, mime: contentTypeFor(name), size: st.size });
  }
  return { ok: true, items };
}

/** Una línea por imagen, al final del turno, para Claude (que las abre con Read). */
export function modelAttachmentLines(items) {
  return (items || []).map((a) => `[Imagen adjunta: ${a.path}]`).join("\n");
}

/** Lo mismo para el proveedor alternativo, que no tiene herramientas: sabe que existen, no las ve. */
export function altAttachmentLines(items) {
  return (items || []).map((a) => `[Imagen adjunta que este proveedor no puede ver: ${a.path}]`).join("\n");
}

/**
 * Borra las carpetas de adjuntos cuya conversación ya no está ni en chat/ ni en la
 * papelera (se purgó del todo). Mientras está en la papelera se puede deshacer: quedan.
 * Solo toca carpetas con nombre de id. Devuelve cuántas borró.
 */
export async function purgeOrphanAttachments(root, { chatDir, trashDir }) {
  if (!existsSync(root)) return 0;
  let n = 0;
  for (const d of await readdir(root, { withFileTypes: true })) {
    if (!d.isDirectory() || !ID_RE.test(d.name)) continue;
    if (existsSync(path.join(chatDir, `${d.name}.json`)) || existsSync(path.join(trashDir, `${d.name}.json`))) continue;
    await rm(path.join(root, d.name), { recursive: true, force: true });
    n++;
  }
  return n;
}
