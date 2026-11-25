import "./helpers/profile.mjs";
import { test } from "node:test";
import assert from "node:assert/strict";
import { parseUiaLine, bannerFromUia, BannerDeduper, nextBackoff, parseBannerTexts } from "../lib/uiawatch.mjs";

// Eventos REALES capturados el 18/11/2026 01:21 a 01:24 UTC (data/uia-raw.jsonl).
const REAL_MAIN = { type: "show", at: "2026-11-18T01:21:52.9372150Z", ms: 6, hwnd: 1312398, class: "TeamsWebView", title: "Chat | [DevX] | KioskoOne | Ana.Torres@acme.com | Microsoft Teams", rect: [552, 64, 1116, 824], texts: [] };
const REAL_TEST = { type: "show", at: "2026-11-18T01:23:43.4044297Z", ms: 525, hwnd: 984754, class: "TeamsWebView", title: "Microsoft Teams", rect: [1548, 656, 372, 136],
  texts: ["Microsoft Teams", "Microsoft Teams - Web content", "Vista previa del mensaje. Esta es una notificación de prueba Ana.Torres@acme.... - KioskoOne", "Vista previa del mensaje. Esta es una notificación de prueba", "Ana.Torres@acme.... - KioskoOne", "Más opciones", "Descartar notificación", "Esta es una notificación de prueba", "Vista previa del mensaje."] };
// Mensaje directo con el formato REAL (el de Matias Solis), con otro remitente y texto.
const DM = { ...REAL_TEST, hwnd: 984754, at: "2026-11-18T14:02:10.0000000Z", rect: [1548, 766, 372, 176],
  texts: ["Microsoft Teams", "Microsoft Teams - Web content", "Dale, mañana a primera hora lo deployamos. Juan Perez Ana.Torres@acme.... - KioskoOne", "Dale, mañana a primera hora lo deployamos. Juan Perez", "Ana.Torres@acme.... - KioskoOne", "Más opciones", "Enviar reacción", "Descartar notificación", "Juan Perez", "Dale, mañana a primera hora lo deployamos.", "Envía una respuesta rápida", "Respuesta"] };

test("parseUiaLine acepta solo objetos JSON con type", () => {
  assert.deepEqual(parseUiaLine('{"type":"ready","pid":22000}'), { type: "ready", pid: 22000 });
  assert.equal(parseUiaLine("basura"), null);
  assert.equal(parseUiaLine('{"sin":"tipo"}'), null);
});

test("parseBannerTexts saca remitente, tenant y vista previa del árbol real, sin ruido ni repetidos", () => {
  assert.deepEqual(parseBannerTexts(DM.texts), { sender: "Juan Perez", tenant: "KioskoOne", chat: null, preview: "Dale, mañana a primera hora lo deployamos." });
  assert.deepEqual(parseBannerTexts(REAL_TEST.texts), { sender: null, tenant: "KioskoOne", chat: null, preview: "Esta es una notificación de prueba" }, "la línea \"x - KioskoOne\" es la cuenta de Ana, no el remitente");
});

// Mensajes directos REALES de Matias Solis (18/11/2026 12:41 a 12:45 UTC).
const REAL_DM = (preview) => ({ type: "show", at: "2026-11-18T12:41:43.7996065Z", hwnd: 1246070, class: "TeamsWebView", title: "Microsoft Teams", rect: [1548, 766, 372, 176],
  texts: ["Microsoft Teams", "Microsoft Teams - Web content", `${preview} Matias Solis Ana.Torres@acme.... - KioskoOne`, `${preview} Matias Solis`, "Ana.Torres@acme.... - KioskoOne", "Más opciones", "Enviar reacción", "Descartar notificación", "Matias Solis", preview, "Envía una respuesta rápida", "Respuesta"] });

test("parseBannerTexts con mensajes directos reales: remitente, texto y nada de botones", () => {
  assert.deepEqual(parseBannerTexts(REAL_DM("podes ver las personas conectadas? o solo es mi teams?").texts),
    { sender: "Matias Solis", tenant: "KioskoOne", chat: null, preview: "podes ver las personas conectadas? o solo es mi teams?" });
  const n = bannerFromUia(REAL_DM("No tengo una respuesta, si mejor consúltalo con JD y de mientras segui con tu propuesta"));
  assert.deepEqual([n.title, n.sender, n.chat, n.body, n.kind], ["Matias Solis", "Matias Solis", null, "No tengo una respuesta, si mejor consúltalo con JD y de mientras segui con tu propuesta", "message"]);
  assert.equal(bannerFromUia(REAL_DM("Se envió una imagen")).body, "Se envió una imagen");
});

test("parseBannerTexts: en un grupo, la línea que sobra es el chat (supuesto: todavía no llegó uno real)", () => {
  const t = ["Microsoft Teams", "Microsoft Teams - Web content", "Kiosko Testing", "listo el build Betsabe Amaguai Ana.Torres@acme.... - KioskoOne", "listo el build Betsabe Amaguai", "Ana.Torres@acme.... - KioskoOne", "Más opciones", "Enviar reacción", "Descartar notificación", "Betsabe Amaguai", "listo el build", "Envía una respuesta rápida", "Respuesta"];
  assert.deepEqual(parseBannerTexts(t), { sender: "Betsabe Amaguai", tenant: "KioskoOne", chat: "Kiosko Testing", preview: "listo el build" });
});

test("bannerFromUia: mensaje directo real con remitente y texto limpios", () => {
  const n = bannerFromUia(DM);
  assert.deepEqual(
    { source: n.source, kind: n.kind, title: n.title, body: n.body, sender: n.sender, chat: n.chat, via: n.via, hwnd: n.hwnd },
    { source: "teams", kind: "message", title: "Juan Perez", body: "Dale, mañana a primera hora lo deployamos.", sender: "Juan Perez", chat: null, via: "banner", hwnd: 984754 },
  );
});

test("bannerFromUia: la notificación de prueba de Teams es kind test", () => {
  const n = bannerFromUia(REAL_TEST);
  assert.equal(n.kind, "test");
});

test("bannerFromUia: solo banners (título 'Microsoft Teams', chico, con textos); la ventana principal no", () => {
  assert.equal(bannerFromUia(REAL_MAIN), null);
  assert.equal(bannerFromUia({ ...REAL_MAIN, rect: [552, 64, 564, 760] }), null, "aunque sea angosta, el título no es el de un banner");
  assert.equal(bannerFromUia({ ...REAL_TEST, rect: [234, 234, 1440, 753] }), null);
  assert.equal(bannerFromUia({ ...REAL_TEST, texts: [] }), null);
  assert.equal(bannerFromUia({ ...REAL_TEST, texts: ["Microsoft Teams", "Microsoft Teams - Web content", "Más opciones"] }), null);
  assert.equal(bannerFromUia({ type: "ready" }), null);
});

test("bannerFromUia marca calendario cuando el banner habla de una reunión", () => {
  const t = ["Microsoft Teams", "Vista previa del mensaje. Te invitó a UX Meet Estudio Susana Lopez - KioskoOne", "Vista previa del mensaje. Te invitó a UX Meet Estudio", "Susana Lopez - KioskoOne"];
  assert.equal(bannerFromUia({ ...REAL_TEST, texts: t }).kind, "calendar");
});

test("BannerDeduper: el mismo cartel reposicionado (mismo hwnd y texto) no se repite", () => {
  const d = new BannerDeduper(60000);
  const a = { hwnd: 984754, title: "Juan Perez", body: "Dale" };
  assert.equal(d.isNew(a, Date.parse("2026-11-18T01:23:43Z")), true);
  assert.equal(d.isNew(a, Date.parse("2026-11-18T01:23:56Z")), false);
  assert.equal(d.isNew(a, Date.parse("2026-11-18T01:24:15Z")), false, "se reposicionó otra vez: sigue siendo el mismo");
  assert.equal(d.isNew({ ...a, body: "Otra cosa" }, Date.parse("2026-11-18T01:24:20Z")), true);
  assert.equal(d.isNew(a, Date.parse("2026-11-18T01:30:00Z")), true, "pasada la ventana es uno nuevo");
});

test("nextBackoff crece hasta un minuto y se resetea si estuvo vivo un rato", () => {
  assert.equal(nextBackoff(0, 0), 2000);
  assert.equal(nextBackoff(2000, 1000), 4000);
  assert.equal(nextBackoff(32000, 1000), 60000);
  assert.equal(nextBackoff(60000, 10 * 60 * 1000), 2000);
});

// Banner real de un chat grupal (18/11 13:07): el encabezado es el nombre del grupo y el texto
// viene con "Remitente: " adelante. Antes se tomaba "[DevX]" como remitente de un chat directo.
const REAL_GROUP = { type: "show", at: "2026-11-18T13:07:59.2860103Z", ms: 406, hwnd: 1246070, class: "TeamsWebView", title: "Microsoft Teams", rect: [1548, 766, 372, 176],
  texts: ["Microsoft Teams", "Microsoft Teams - Web content", "Bruno: Logging in. Today I’ll be working on pedidos web [DevX] Ana.Torres@acme.... - KioskoOne", "Bruno: Logging in. Today I’ll be working on pedidos web [DevX]", "Ana.Torres@acme.... - KioskoOne", "Más opciones", "Enviar reacción", "Descartar notificación", "[DevX]", "Bruno: Logging in. Today I’ll be working on pedidos web", "Envía una respuesta rápida", "Respuesta"] };

test("parseBannerTexts con un grupo real: chat = [DevX], remitente = Bruno, texto sin el prefijo", () => {
  assert.deepEqual(parseBannerTexts(REAL_GROUP.texts), { sender: "Bruno", tenant: "KioskoOne", chat: "[DevX]", preview: "Logging in. Today I’ll be working on pedidos web" });
});

test("parseBannerTexts: un directo que empieza con 'Ojo:' o 'FYI:' sigue siendo directo", () => {
  for (const pv of ["Ojo: mañana no hay deploy", "FYI: ya subí el build"]) {
    const p = parseBannerTexts(REAL_DM(pv).texts);
    assert.equal(p.sender, "Matias Solis", pv);
    assert.equal(p.chat, null, pv);
    assert.equal(p.preview, pv);
  }
});

test("un grupo que no es importante no es 'directo' (no hay burbuja ni nada)", async () => {
  const { classifyImportance } = await import("../lib/importance.mjs");
  const { DEFAULT_SETTINGS } = await import("../lib/schedule.mjs");
  const n = bannerFromUia(REAL_GROUP);
  assert.equal(n.chat, "[DevX]");
  assert.equal(n.sender, "Bruno");
  const c = classifyImportance(n, DEFAULT_SETTINGS);
  assert.equal(c.important, false, JSON.stringify(c));
});
