import "./helpers/profile.mjs";
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { filetimeToIso, parseToastXml, classifyNotification, toNovedad, readNewNotifications } from "../lib/notifications.mjs";

test("filetimeToIso convierte FILETIME de Windows (100 ns desde 1601) a ISO", () => {
  assert.equal(filetimeToIso(134081609640340000n), "2025-11-21T01:09:24.034Z");
  assert.equal(filetimeToIso(null), null);
});

test("parseToastXml saca los textos en orden y decodifica entidades", () => {
  const xml = '<?xml version="1.0"?><toast launch="msteams:/l/chat/19:abc&amp;x=1"><visual><binding template="ToastGeneric"><text hint-maxLines="1">Juan Perez</text><text>Dale, lo hacemos mañana &amp; te aviso &lt;3</text><text placement="attribution">Estudio</text></binding></visual></toast>';
  assert.deepEqual(parseToastXml(xml), { texts: ["Juan Perez", "Dale, lo hacemos mañana & te aviso <3"], attribution: "Estudio", launch: "msteams:/l/chat/19:abc&x=1" });
  assert.equal(parseToastXml('<badge value="3"/>'), null);
  assert.equal(parseToastXml(""), null);
});

test("classifyNotification distingue Teams, Outlook y calendario", () => {
  const T = "MSTeams_8wekyb3d8bbwe!MSTeams";
  assert.deepEqual(classifyNotification(T, ["Juan Perez", "Dale, mañana lo vemos"]), { source: "teams", kind: "message" });
  assert.deepEqual(classifyNotification(T, ["Susana Lopez", "Te invitó a UX Meet Estudio"]), { source: "teams", kind: "calendar" });
  assert.deepEqual(classifyNotification("Microsoft.OutlookForWindows_8wekyb3d8bbwe!Microsoft.OutlookforWindows", ["Canceled: Development Daily", "Susana Lopez"]), { source: "outlook", kind: "calendar" });
  assert.deepEqual(classifyNotification("Microsoft.Office.OUTLOOK.EXE.15", ["Betsabe Amaguai", "Re: QA de la 1.37.0"]), { source: "outlook", kind: "message" });
  assert.deepEqual(classifyNotification("Microsoft.OutlookForWindows_8wekyb3d8bbwe!Microsoft.OutlookforWindows", ["Updated invitation: Project - Estudio Daily", "Thu 11/19"]), { source: "outlook", kind: "calendar" });
  assert.deepEqual(classifyNotification("5319275A.WhatsAppDesktop_cv1g1gvanyjgm!App", ["Mamá", "hola"]), { source: "otra", kind: "otra" });
});

test("toNovedad arma la novedad que muestra la UI", () => {
  const n = toNovedad({ order: 910n, app: "MSTeams_8wekyb3d8bbwe!MSTeams", arrival: 134081609640340000n, payload: '<toast><visual><binding><text>Juan Perez</text><text>Dale</text></binding></visual></toast>' });
  assert.deepEqual(n, { id: "wpn-910-134081609640340000", source: "teams", kind: "message", title: "Juan Perez", body: "Dale", at: "2025-11-21T01:09:24.034Z", app: "MSTeams_8wekyb3d8bbwe!MSTeams" });
  assert.equal(toNovedad({ order: 1n, app: "x", arrival: 0n, payload: '<badge value="1"/>' }), null);
});

test("readNewNotifications lee solo toasts nuevos de una base con el esquema de Windows", () => {
  const dir = mkdtempSync(path.join(tmpdir(), "asis-wpn-"));
  const file = path.join(dir, "wpndatabase.db");
  const db = new DatabaseSync(file);
  db.exec(`CREATE TABLE NotificationHandler ([RecordId] INTEGER PRIMARY KEY, [PrimaryId] TEXT NOT NULL);
    CREATE TABLE Notification ([Order] INTEGER NOT NULL PRIMARY KEY, [Id] INTEGER NOT NULL, [HandlerId] INTEGER, [Type] TEXT NOT NULL, [Payload] BLOB, [ArrivalTime] INT64, [PayloadType] TEXT NOT NULL);
    INSERT INTO NotificationHandler VALUES (1, 'MSTeams_8wekyb3d8bbwe!MSTeams'), (2, 'Otra.App');`);
  const ins = db.prepare("INSERT INTO Notification VALUES (?, ?, ?, ?, ?, ?, 'Xml')");
  ins.run(5, 5, 1, "toast", Buffer.from("<toast><visual><binding><text>Viejo</text></binding></visual></toast>"), 134081609640340000n);
  ins.run(6, 6, 1, "badge", Buffer.from('<badge value="2"/>'), 134081609640340000n);
  ins.run(7, 7, 1, "toast", Buffer.from("<toast><visual><binding><text>Sofia Ruiz</text><text>¿Viste lo del exchange?</text></binding></visual></toast>"), 134081609650340000n);
  ins.run(8, 8, 2, "toast", Buffer.from("<toast><visual><binding><text>Otra</text></binding></visual></toast>"), 134081609660340000n);
  db.close();
  const r = readNewNotifications(file, 5);
  assert.equal(r.maxOrder, 8);
  assert.deepEqual(r.items.map((n) => [n.id, n.source, n.title]), [["wpn-7-134081609650340000", "teams", "Sofia Ruiz"], ["wpn-8-134081609660340000", "otra", "Otra"]]);
  assert.deepEqual(readNewNotifications(file, 8).items, []);
});

test("NotificationWatcher arranca desde la última notificación existente y avisa solo las nuevas", async () => {
  const { NotificationWatcher } = await import("../lib/notifications.mjs");
  const dir = mkdtempSync(path.join(tmpdir(), "asis-wpn-"));
  const file = path.join(dir, "wpndatabase.db");
  const db = new DatabaseSync(file);
  db.exec(`CREATE TABLE NotificationHandler ([RecordId] INTEGER PRIMARY KEY, [PrimaryId] TEXT NOT NULL);
    CREATE TABLE Notification ([Order] INTEGER NOT NULL PRIMARY KEY, [Id] INTEGER NOT NULL, [HandlerId] INTEGER, [Type] TEXT NOT NULL, [Payload] BLOB, [ArrivalTime] INT64, [PayloadType] TEXT NOT NULL);
    INSERT INTO NotificationHandler VALUES (1, 'MSTeams_8wekyb3d8bbwe!MSTeams');`);
  const ins = db.prepare("INSERT INTO Notification VALUES (?, ?, 1, 'toast', ?, 134081609640340000, 'Xml')");
  ins.run(3, 3, Buffer.from("<toast><visual><binding><text>Viejo</text></binding></visual></toast>"));
  const got = [];
  const w = new NotificationWatcher({ file, intervalMs: 60000, onNew: (n) => got.push(n.title) });
  const started = w.start();
  const baseline = w.last;
  w.stop();
  assert.equal(started, true);
  assert.equal(baseline, 3, "no arranca desde lo viejo ni desde un número inventado");
  ins.run(4, 4, Buffer.from("<toast><visual><binding><text>Juan Perez</text><text>Nuevo</text></binding></visual></toast>"));
  w.check();
  db.close();
  assert.deepEqual(got, ["Juan Perez"]);
});

test("readNewNotifications no pierde un toast que reusa el [Order] de uno borrado (usa también la hora de llegada)", () => {
  const dir = mkdtempSync(path.join(tmpdir(), "asis-wpn-"));
  const file = path.join(dir, "wpndatabase.db");
  const db = new DatabaseSync(file);
  db.exec(`CREATE TABLE NotificationHandler ([RecordId] INTEGER PRIMARY KEY, [PrimaryId] TEXT NOT NULL);
    CREATE TABLE Notification ([Order] INTEGER NOT NULL PRIMARY KEY, [Id] INTEGER NOT NULL, [HandlerId] INTEGER, [Type] TEXT NOT NULL, [Payload] BLOB, [ArrivalTime] INT64, [PayloadType] TEXT NOT NULL);
    INSERT INTO NotificationHandler VALUES (1, 'MSTeams_8wekyb3d8bbwe!MSTeams');`);
  const ins = db.prepare("INSERT INTO Notification VALUES (?, ?, 1, 'toast', ?, ?, 'Xml')");
  ins.run(9, 9, Buffer.from("<toast><visual><binding><text>Primero</text></binding></visual></toast>"), 134081609640340000n);
  const first = readNewNotifications(file, { order: 8, arrival: 0n });
  assert.deepEqual(first.items.map((n) => n.title), ["Primero"]);
  // Teams lo borra al leerlo y el siguiente toast reusa el Order 9, más tarde
  db.exec("DELETE FROM Notification WHERE [Order] = 9");
  ins.run(9, 10, Buffer.from("<toast><visual><binding><text>Segundo</text></binding></visual></toast>"), 134081609700340000n);
  db.close();
  const second = readNewNotifications(file, first.cursor);
  assert.deepEqual(second.items.map((n) => n.title), ["Segundo"]);
  assert.deepEqual(readNewNotifications(file, second.cursor).items, []);
});
