import "./helpers/profile.mjs";
// 2.2 y 2.5: mails de Outlook importantes y tareas de Planner por mail. Lógica pura: el link de
// Outlook con el borrador, qué mails quedan y cuáles se descartan, la separación de Planner y su
// dedupe, la tarjeta "Sumar al plan" y la frecuencia del sync (2 h, 4 h en ahorro, nada en el corte).
import { test } from "node:test";
import assert from "node:assert/strict";
import * as H from "../public/hoy.js";
import { classifyMail } from "../lib/importance.mjs";
import { splitMail, buildMailDoc, buildInboxDoc, isPlannerMail, MAIL_SCHEMA, mailPrompt } from "../lib/sync.mjs";
import { validateInbox } from "../lib/validate.mjs";
import { plannerKey, mergePlanner, pendingPlanner, markQueued, plannerCard, validatePlanner, PLANNER_MAX } from "../lib/planner.mjs";
import { normalizeQueueItem, resolveQueueItem, addQueueItem, QUEUE_KINDS } from "../lib/queue.mjs";
import { JOBS, isJobDue, dueJobs, DEFAULT_SETTINGS } from "../lib/schedule.mjs";

const now = new Date("2026-11-18T15:00:00Z"); // miércoles 12:00 AR
const S = (over = {}) => ({ ...DEFAULT_SETTINGS, workdays: [1, 2, 3, 4, 5], ...over });
const ago = (min) => new Date(now.getTime() - min * 60000).toISOString();

// ---------- link de Outlook ----------

test("outlookComposeLink: abre un mail nuevo con para, asunto RE: y cuerpo, todo encodeado", () => {
  assert.equal(
    H.outlookComposeLink("ana@acme.example", "Presupuesto Q4", "Dale, lo veo hoy"),
    "https://outlook.office.com/mail/deeplink/compose?to=ana%40acme.example&subject=RE%3A%20Presupuesto%20Q4&body=Dale%2C%20lo%20veo%20hoy",
  );
  // Caracteres que romperían el link si no se encodean: &, #, ?, +, %, acentos y saltos de línea.
  const url = H.outlookComposeLink(" beto@acme.example ", "¿Vamos? A&B #1", "Hola Beto,\n50% + IVA & listo?");
  const u = new URL(url);
  assert.equal(u.origin + u.pathname, "https://outlook.office.com/mail/deeplink/compose");
  assert.equal(u.searchParams.get("to"), "beto@acme.example");
  assert.equal(u.searchParams.get("subject"), "RE: ¿Vamos? A&B #1");
  assert.equal(u.searchParams.get("body"), "Hola Beto,\n50% + IVA & listo?");
  assert.ok(!url.includes(" ") && !url.includes("\n"), "nada sin encodear");
});

test("replySubject: suma RE: una sola vez", () => {
  assert.equal(H.replySubject("Presupuesto"), "RE: Presupuesto");
  assert.equal(H.replySubject("RE: Presupuesto"), "RE: Presupuesto");
  assert.equal(H.replySubject("Re: Presupuesto"), "Re: Presupuesto");
  assert.equal(H.replySubject("  "), "RE:");
  assert.equal(H.replySubject(null), "RE:");
});

test("outlookComposeLink: sin mail válido (o con & o ? que colarían parámetros) no hay link", () => {
  assert.equal(H.outlookComposeLink(null, "x", "y"), null);
  assert.equal(H.outlookComposeLink("Ana Torres", "x", "y"), null);
  assert.equal(H.outlookComposeLink("ana@acme.example&cc=otro@acme.example", "x", "y"), null);
});

test("inboxReply de un mail: abre Outlook con el borrador y además lo copia", () => {
  const it = { id: "mail-1", from: "Ana Torres", source: "outlook", email: "ana@acme.example", subject: "Presupuesto", draft: "Te lo paso hoy", link: "https://outlook.office.com/mail/id/AAA" };
  const r = H.inboxReply(it);
  assert.equal(r.mode, "mail");
  assert.equal(r.label, "Abrir en Outlook con el borrador");
  assert.equal(r.url, H.outlookComposeLink("ana@acme.example", "Presupuesto", "Te lo paso hoy"));
  assert.equal(r.copy, "Te lo paso hoy", "el botón también copia el borrador");
  assert.equal(r.link, "https://outlook.office.com/mail/id/AAA");
  // Sin mail: copia y abre el original.
  const noMail = H.inboxReply({ ...it, email: null });
  assert.deepEqual([noMail.mode, noMail.label, noMail.url, noMail.copy], ["copy", "Copiar y abrir en Outlook", "https://outlook.office.com/mail/id/AAA", "Te lo paso hoy"]);
  // Sin borrador: nada que abrir con texto.
  assert.equal(H.inboxReply({ ...it, draft: "" }).mode, "none");
  // Teams sigue igual.
  assert.equal(H.inboxReply({ id: "teams-1", source: "teams", chatType: "oneOnOne", email: "ana@acme.example", draft: "Hola" }).mode, "chat");
});

test("buildQueue: un mail pendiente es una tarjeta 'Mail para responder' con el asunto", () => {
  const cards = H.buildQueue({ inbox: [{ id: "mail-1", from: "Ana Torres", where: "Presupuesto", subject: "Presupuesto", date: ago(30), text: "Pide el presupuesto", status: "pendiente", source: "outlook" }] });
  assert.equal(cards.length, 1);
  assert.deepEqual([cards[0].src, cards[0].kind, cards[0].label, cards[0].where, cards[0].title], ["inbox", "mail", "Mail para responder", "Presupuesto", "Ana Torres te escribió"]);
  const teams = H.buildQueue({ inbox: [{ id: "teams-1", from: "Beto", where: "Acme", text: "x", status: "pendiente", source: "teams" }] });
  assert.equal(teams[0].kind, "reply", "Teams no cambia");
});

test("queueKindMeta y closingPending: Planner y mails con su rótulo", () => {
  assert.equal(H.queueKindMeta("planner").label, "Tarea de Planner");
  const p = H.closingPending({ pending: { inbox: [{ id: "mail-1", from: "Ana", text: "x", source: "outlook" }, { id: "teams-1", from: "Beto", text: "y", source: "teams" }] } });
  assert.deepEqual(p.map((x) => x.from), ["Para responder · Outlook, Ana", "Para responder · Teams, Beto"]);
});

// ---------- qué mails quedan ----------

test("classifyMail: persona importante, directo o que pide respuesta; el resto se descarta", () => {
  const people = ["Ana Torres"];
  assert.equal(classifyMail({ from: "Ana Torres", direct: false, asksReply: false }, people), "persona");
  assert.equal(classifyMail({ from: "Beto Ruiz", direct: true, asksReply: false }, people), "directo");
  assert.equal(classifyMail({ from: "Beto Ruiz", direct: false, asksReply: true }, people), "respuesta");
  assert.equal(classifyMail({ from: "Boletín Acme", direct: false, asksReply: false }, people), null);
  assert.equal(classifyMail({ from: "Beto Ruiz", direct: "true", asksReply: "si" }, people), null, "solo booleanos de verdad");
});

const mail = (id, o = {}) => ({ id, from: "Beto Ruiz", email: "beto@acme.example", subject: "Demo", date: ago(60), text: "¿Venís a la demo del jueves?", link: "https://outlook.office.com/mail/id/" + id, draft: "Sí, voy", direct: true, asksReply: true, replied: false, ...o });

test("splitMail: separa importantes, Planner y descartados", () => {
  const r = splitMail({
    mails: [
      mail("m1"),
      mail("m2", { from: "Boletín Acme", email: "news@acme.example", direct: false, asksReply: false }),
      mail("m3", { from: "Ana Torres", direct: false, asksReply: false, replied: true }),
      mail("m4", { from: "Microsoft Planner", email: "noreply@planner.office365.com", subject: "Te asignaron una tarea", planner: true, task: { title: "Armar la demo", plan: "Lanzamiento", due: "2026-11-20", link: "https://planner.cloud.microsoft/webui/plan/abc/view/board/task/TaskAAA111" } }),
      mail("m5", { id: "" }),
    ],
  }, { important: ["Ana Torres"], now });
  assert.deepEqual(r.mails.map((m) => [m.id, m.reason, m.status]), [["mail-m1", "directo", "pendiente"], ["mail-m3", "persona", "respondido"]]);
  assert.deepEqual(r.discarded.sort(), ["", "m2"].sort(), "el boletín y el que vino sin id");
  assert.equal(r.planner.length, 1);
  assert.deepEqual(r.planner[0], { title: "Armar la demo", plan: "Lanzamiento", due: "2026-11-20", link: "https://planner.cloud.microsoft/webui/plan/abc/view/board/task/TaskAAA111", mailId: "m4", date: ago(60) });
  const m1 = r.mails[0];
  assert.deepEqual(
    [m1.from, m1.email, m1.subject, m1.where, m1.source, m1.link, m1.draft],
    ["Beto Ruiz", "beto@acme.example", "Demo", "Demo", "outlook", "https://outlook.office.com/mail/id/m1", "Sí, voy"],
  );
});

test("isPlannerMail: por remitente o por asunto de notificación, aunque el modelo no lo marque", () => {
  assert.equal(isPlannerMail({ from: "Microsoft Planner", email: "noreply@planner.office365.com", subject: "x" }), true);
  assert.equal(isPlannerMail({ from: "Planner", email: null, subject: "x" }), true);
  assert.equal(isPlannerMail({ from: "Ana", email: "ana@acme.example", subject: "Te asignaron una tarea: Armar la demo" }), true);
  assert.equal(isPlannerMail({ from: "Ana", email: "ana@acme.example", subject: "You have been assigned a task" }), true);
  assert.equal(isPlannerMail({ from: "Ana", email: "ana@acme.example", subject: "Plan de la demo", planner: true }), true);
  assert.equal(isPlannerMail({ from: "Ana", email: "ana@acme.example", subject: "Plan de la demo" }), false);
});

test("splitMail: un Planner sin task usa el asunto; links que no son https quedan en null; sin guiones largos", () => {
  const r = splitMail({ mails: [
    mail("p1", { from: "Microsoft Planner", email: "noreply@planner.office365.com", subject: "Te asignaron una tarea: Revisar contrato", direct: false, task: null }),
    mail("m9", { text: "Necesito esto \u2014 hoy", link: "javascript:alert(1)", date: "ayer" }),
  ] }, { important: [], now });
  assert.equal(r.planner[0].title, "Te asignaron una tarea: Revisar contrato");
  assert.equal(r.planner[0].link, null);
  assert.equal(r.mails[0].link, null);
  assert.equal(r.mails[0].date, null, "fecha inválida: null, no rompe el sync");
  assert.ok(!/[\u2013\u2014]/.test(r.mails[0].text));
});

test("buildMailDoc: guarda los mails sin tocar Teams ni manuales; conserva lo que marcaste", () => {
  const prev = { version: 1, items: [
    { id: "teams-1", from: "Ana", where: "Acme", date: ago(90), text: "hola", status: "pendiente", source: "teams" },
    { id: "man-1", from: "Caro", where: "", text: "manual", status: "pendiente", source: "manual" },
    { id: "mail-m1", from: "Beto Ruiz", where: "Demo", date: ago(60), text: "viejo", status: "respondido", draft: "Mi borrador", source: "outlook" },
    { id: "mail-old", from: "Beto Ruiz", where: "Otro", date: ago(600), text: "ya no vino", status: "pendiente", source: "outlook" },
  ] };
  const doc = buildMailDoc({ mails: [mail("m1"), mail("m2")] }, prev, now, { important: [] });
  assert.ok(validateInbox(doc).ok, validateInbox(doc).errors.join("; "));
  const by = Object.fromEntries(doc.items.map((i) => [i.id, i]));
  assert.deepEqual(Object.keys(by).sort(), ["mail-m1", "mail-m2", "man-1", "teams-1"]);
  assert.equal(by["mail-m1"].status, "respondido", "lo marcado se conserva");
  assert.equal(by["mail-m1"].draft, "Mi borrador");
  assert.equal(by["teams-1"].text, "hola", "Teams intacto");
});

test("buildInboxDoc (Teams) ya no borra los mails de Outlook", () => {
  const prev = { version: 1, items: [{ id: "mail-m1", from: "Beto", where: "Demo", date: ago(60), text: "x", status: "pendiente", source: "outlook" }] };
  const doc = buildInboxDoc({ items: [{ id: "1", from: "Ana", where: "Acme", date: ago(30), text: "hola", status: "pendiente" }] }, prev, now);
  assert.deepEqual(doc.items.map((i) => i.id).sort(), ["mail-m1", "teams-1"]);
});

test("MAIL_SCHEMA y mailPrompt: solo lectura, con las personas importantes", () => {
  assert.deepEqual(MAIL_SCHEMA.required, ["mails"]);
  const p = mailPrompt(now, { important: ["Ana Torres"], known: [] });
  assert.match(p, /outlook_email_search/);
  assert.match(p, /Ana Torres/);
  assert.match(p, /[Nn]unca (mandes|envíes|respondas)/);
  assert.match(p, /muevas/);
  assert.ok(!/[\u2013\u2014]/.test(p));
});

// ---------- Planner: dedupe y tarjeta ----------

test("plannerKey: el id de la tarea del link; sin link, título y plan normalizados", () => {
  assert.equal(plannerKey({ title: "x", link: "https://planner.cloud.microsoft/webui/plan/abc/view/board/task/TaskAAA111" }), "task:TaskAAA111");
  assert.equal(plannerKey({ title: "x", link: "https://tasks.office.com/acme.example/Home/Task/TaskBBB222?Type=TaskLink" }), "task:TaskBBB222");
  assert.equal(plannerKey({ title: "Armar la Demo", plan: "Lanzamiento", link: null }), plannerKey({ title: "armar  la demo", plan: "lanzamiento" }));
});

test("mergePlanner: la misma tarea notificada dos veces queda una sola vez", () => {
  const t = { title: "Armar la demo", plan: "Lanzamiento", due: null, link: "https://planner.cloud.microsoft/webui/plan/abc/view/board/task/TaskAAA111", mailId: "m4", date: ago(60) };
  let r = mergePlanner(null, [t, { ...t, mailId: "m5" }], now);
  assert.equal(r.doc.items.length, 1, "dos mails de la misma tarea en la misma corrida");
  assert.equal(r.added.length, 1);
  r = mergePlanner(markQueued(r.doc, r.added[0].key, "q-1"), [{ ...t, mailId: "m6", due: "2026-11-21" }], now);
  assert.equal(r.doc.items.length, 1, "otra corrida, la misma tarea");
  assert.equal(r.added.length, 0);
  assert.equal(r.doc.items[0].queueId, "q-1", "conserva su tarjeta");
  assert.equal(r.doc.items[0].due, "2026-11-21", "toma el vencimiento nuevo");
  assert.deepEqual(pendingPlanner(r.doc), [], "ya tiene tarjeta: no se crea otra");
  assert.ok(validatePlanner(r.doc).ok);
});

test("mergePlanner: guarda a lo sumo PLANNER_MAX tareas (las más nuevas)", () => {
  const many = Array.from({ length: PLANNER_MAX + 5 }, (_, i) => ({ title: `Tarea ${i}`, plan: "P", due: null, link: null, mailId: `m${i}`, date: ago(1000 - i) }));
  const r = mergePlanner(null, many, now);
  assert.equal(r.doc.items.length, PLANNER_MAX);
  assert.ok(r.doc.items.some((x) => x.title === `Tarea ${PLANNER_MAX + 4}`));
});

test("plannerCard: tarjeta de Te necesitan con 'Sumar al plan' (plan.add) y el link a la tarea", () => {
  const task = { key: "task:TaskAAA111", title: "Armar la demo", plan: "Lanzamiento", due: "2026-11-20", link: "https://planner.cloud.microsoft/webui/plan/abc/view/board/task/TaskAAA111" };
  const item = normalizeQueueItem(plannerCard(task, "2026-11-18"), { id: "q-1", now });
  assert.equal(item.kind, "planner");
  assert.equal(item.from, "Planner");
  assert.equal(item.title, "Armar la demo");
  assert.match(item.detail, /Lanzamiento/);
  assert.match(item.detail, /20\/11/);
  assert.deepEqual(item.options[0], { label: "Sumar al plan de hoy", action: { type: "plan.add", date: "2026-11-18", text: "Armar la demo" } });
  assert.deepEqual(item.options[1], { label: "Abrir en Planner", action: { type: "open", url: task.link } });
  // Sin link ni vencimiento: solo Sumar al plan.
  const bare = normalizeQueueItem(plannerCard({ key: "t:x", title: "Revisar contrato", plan: "", due: null, link: null }, "2026-11-18"), { id: "q-2", now });
  assert.equal(bare.options.length, 1);
  assert.equal(bare.detail, null);
});

test("Sumar al plan: resolver la tarjeta devuelve plan.add local con la fecha del día en que la resolvés", () => {
  assert.ok(QUEUE_KINDS.includes("planner"));
  const item = normalizeQueueItem(plannerCard({ key: "t:x", title: "Armar la demo", plan: "", due: null, link: null }, "2026-11-18"), { id: "q-1", now });
  const q = addQueueItem(null, item, now).queue;
  const r = resolveQueueItem(q, "q-1", 0, now);
  assert.deepEqual(r.effect, { kind: "local", action: { type: "plan.add", date: "2026-11-18", text: "Armar la demo" } });
  // Pasada a mañana y resuelta al día siguiente: va al plan de ese día, no al de la tarjeta.
  const moved = { ...q, items: [{ ...q.items[0], status: "moved", movedTo: "2026-11-19" }] };
  const next = resolveQueueItem(moved, "q-1", 0, new Date("2026-11-19T13:00:00Z"));
  assert.equal(next.effect.action.date, "2026-11-19");
});

// ---------- frecuencia ----------

test("JOBS.mail: desde las 08:00, cada 120 minutos", () => {
  assert.deepEqual(JOBS.mail, { from: "08:00", everyMinutes: 120 });
});

test("isJobDue mail: a la mañana una vez, después cada 2 h en horario laboral", () => {
  const settings = S();
  const due = (state, n = now, extra = {}) => isJobDue("mail", { now: n, settings, state, ...extra });
  assert.equal(due({}), true, "sin correr hoy: corre");
  assert.equal(due({}, new Date("2026-11-18T10:30:00Z")), false, "07:30: todavía no");
  assert.equal(due({}, new Date("2026-11-18T10:30:00Z"), { startup: true }), true, "al arrancar corre igual");
  assert.equal(due({ lastRuns: { mail: ago(119) } }), false, "hace menos de 2 h");
  assert.equal(due({ lastRuns: { mail: ago(120) } }), true, "2 h justas");
  assert.equal(due({ lastRuns: { mail: ago(150) } }, now, { startup: true }), true);
  assert.equal(due({ lastRuns: { mail: ago(30) } }, now, { startup: true }), false, "arrancar no saltea el intervalo");
  // Después del cierre (18:00) ya corrió hoy: no repite.
  const late = new Date("2026-11-18T21:30:00Z");
  assert.equal(due({ lastRuns: { mail: new Date("2026-11-18T18:00:00Z").toISOString() } }, late), false);
  assert.equal(due({ lastRuns: { mail: new Date("2026-11-17T20:00:00Z").toISOString() } }, late), true, "si hoy no corrió, corre una vez");
  assert.equal(due({ lastRuns: { mail: ago(200) } }, now, { running: true }), false);
});

test("isJobDue mail en ahorro (intervalFactor 2): cada 4 h", () => {
  const settings = S();
  const due = (min) => isJobDue("mail", { now, settings, state: { lastRuns: { mail: ago(min) } }, intervalFactor: 2 });
  assert.equal(due(200), false);
  assert.equal(due(239), false);
  assert.equal(due(240), true);
});

test("isJobDue: calendario e inbox siguen siendo una vez por día", () => {
  const settings = S();
  assert.equal(isJobDue("inbox", { now, settings, state: { lastRuns: { inbox: ago(300) } } }), false);
  assert.equal(isJobDue("calendar", { now, settings, state: { lastRuns: { calendar: ago(300) } }, intervalFactor: 2 }), false);
});

test("dueJobs: los que tocan; en el corte del 95 % ninguno", () => {
  const settings = S();
  const state = { lastRuns: { calendar: ago(30), inbox: ago(30), mail: ago(130) } };
  const free = { backgroundAllowed: true, intervalFactor: 1 };
  assert.deepEqual(dueJobs({ now, settings, state, saving: free, isRunning: () => false }), ["mail"]);
  assert.deepEqual(dueJobs({ now, settings, state, saving: { backgroundAllowed: true, intervalFactor: 2 }, isRunning: () => false }), [], "en ahorro faltan 4 h");
  assert.deepEqual(dueJobs({ now, settings, state: {}, saving: { backgroundAllowed: false, intervalFactor: 2 }, isRunning: () => false }), [], "corte: nada");
  assert.deepEqual(dueJobs({ now, settings, state: {}, saving: free, isRunning: (j) => j === "mail" }), ["calendar", "inbox"]);
});
