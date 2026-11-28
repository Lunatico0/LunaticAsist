import "./helpers/profile.mjs";
// Datos nuevos de la UI en el server: /api/status (vivo, despertares, costo, uso del día, carpeta de
// datos), costo y minutos calientes por conversación, uso del día en /api/usage y el widget, la
// preparación por reunión del calendario, novedades una por una (vista y leer completo), "Avisame
// en 10 min" del widget, pedirle a una sesión sin conversación activa y la fría que se resuelve
// sola cuando el usuario escribe. Server de test: nada corre claude.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
import { createServer } from "node:http";
import { fileURLToPath } from "node:url";
import { localDateKey } from "../lib/time.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const JSON_HEADERS = { "Content-Type": "application/json" };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

test("server: datos de la UI nueva (status, chat, uso, prep, novedades, snooze, ask y fría)", { timeout: 40000 }, async () => {
  const port = 4602;
  const data = mkdtempSync(path.join(tmpdir(), "asis-uidata-"));
  const now = Date.now();
  const iso = (ms) => new Date(ms).toISOString();
  const today = localDateKey(new Date());
  const resetsAt = iso(now + 3 * 86400000);
  const prepKey = "p-9@2026-01-01T10:00:00.000Z";
  // Proveedor alternativo falso (compatible con OpenAI): el único turno que termina ok en el server de test.
  const llm = createServer((req, res) => {
    req.resume();
    req.on("end", () => {
      res.writeHead(200, { "Content-Type": "text/event-stream" });
      res.end(`data: ${JSON.stringify({ choices: [{ delta: { content: "Leí las respuestas." } }] })}\n\ndata: [DONE]\n\n`);
    });
  });
  await new Promise((r) => llm.listen(0, "127.0.0.1", r));
  writeFileSync(path.join(data, "settings.json"), JSON.stringify({
    active: true, workdays: [0, 1, 2, 3, 4, 5, 6], autoWakeDailyMax: 7, fullReadDailyMax: 1, dailyUsagePct: 20, prepLeadMinutes: 60, coldPolicy: "preguntar",
    // Proveedores guardados (no pasan por validateProviders): un host local falso solo para el test.
    providers: [{ id: "falso", nombre: "Falso", tipo: "openai-compatible", baseUrl: `http://127.0.0.1:${llm.address().port}/v1`, model: "falso", apiKeyEnv: "", capacidades: ["chat"], activo: true }],
  }));
  writeFileSync(path.join(data, "state.json"), JSON.stringify({
    usage: { status: "allowed", at: iso(now - 60000), windows: { seven_day: { pct: 40, resetsAt, at: iso(now - 60000) } } },
    usageDaily: { date: today, weeklyStartPct: 30, resetsAt },
    liveWakes: { date: today, count: 2 },
    prepSent: [prepKey],
  }));
  mkdirSync(path.join(data, "chat"), { recursive: true });
  writeFileSync(path.join(data, "chat", "c-acme-001.json"), JSON.stringify({
    id: "c-acme-001", title: "Acme", createdAt: iso(now - 600000), messages: [
      { id: "m-1", role: "user", content: "¿Cómo va Acme?", ts: iso(now - 30000) },
      { id: "m-2", role: "assistant", content: "Bien.", ts: iso(now - 20000), status: "ok", cost: 0.25, usage: { input: 100, cacheRead: 1000, output: 50 } },
    ],
  }));
  const evStart = iso(now + 2 * 86400000);
  writeFileSync(path.join(data, "calendar.json"), JSON.stringify({ version: 1, events: [
    { id: "ev-acme-1", subject: "Daily Acme", start: evStart, end: iso(now + 2 * 86400000 + 1800000) },
  ] }));
  writeFileSync(path.join(data, "novedades.json"), JSON.stringify({ version: 1, items: [
    { id: "n-1", source: "teams", title: "Ana Torres", body: "¿Viste lo de Kiosko?", at: iso(now - 60000), important: true, seen: false },
    { id: "n-2", source: "teams", title: "Ana Torres", body: "Otra cosa de Acme", at: iso(now - 50000), important: true, seen: false },
    { id: "n-3", source: "calendario", title: "Cambió la Daily Acme", body: "", at: iso(now - 40000), important: true, seen: false },
    // Lectura cortada por un reinicio del server: quedó "leyendo" para siempre.
    { id: "n-4", source: "teams", title: "Ana Torres", body: "Lo de ayer", at: iso(now - 30000), important: true, seen: false, full: { status: "leyendo" } },
  ] }));
  const server = spawn(process.execPath, [path.join(ROOT, "server.mjs")], {
    env: { ...process.env, ASISTENTE_PORT: String(port), ASISTENTE_DATA: data, ASISTENTE_NO_DESKTOP: "1" }, stdio: "ignore", windowsHide: true,
  });
  const ctrl = new AbortController();
  try {
    const base = `http://127.0.0.1:${port}`;
    for (let i = 0; i < 40; i++) { try { if ((await fetch(`${base}/api/health`)).ok) break; } catch { /* arranca */ } await sleep(150); }
    let sse = "";
    const ev = await fetch(`${base}/api/events`, { signal: ctrl.signal });
    (async () => { try { for await (const c of ev.body) sse += Buffer.from(c).toString("utf8"); } catch { /* cortado */ } })();
    const post = (p, body) => fetch(`${base}${p}`, { method: "POST", headers: JSON_HEADERS, body: JSON.stringify(body || {}) });
    const get = async (p) => (await fetch(`${base}${p}`)).json();

    // 1. /api/status: lo de antes sigue y suma vivo, despertares, costo de hoy, uso del día y la carpeta de datos.
    const st = await get("/api/status");
    assert.ok(st.version && st.settings && st.assistant && st.jobs, "los campos de antes siguen");
    assert.deepEqual(Object.keys(st.live).sort(), ["alive", "name"]);
    assert.equal(st.live.alive, false);
    assert.deepEqual(st.wakes, { today: 2, max: 7 });
    assert.deepEqual(st.costToday, { usd: 0.25, inputTokens: 1100, outputTokens: 50, usdFiveHour: null });
    assert.deepEqual(st.usage, { usedTodayPct: 10, budgetPct: 20, over: false });
    assert.equal(path.resolve(st.dataDir), path.resolve(data));

    // 2. Lista de conversaciones con costo y minutos calientes.
    const list = await get("/api/chat");
    const c1 = list.conversations.find((c) => c.id === "c-acme-001");
    assert.deepEqual(c1.cost, { usd: 0.25, inputTokens: 1100, outputTokens: 50 });
    assert.ok(c1.warmMin >= 29 && c1.warmMin <= 30, `warmMin ${c1.warmMin}`);
    assert.equal(c1.resumeMode, "nueva", "sin sesión de claude todavía: el próximo turno arranca una nueva");

    // 3. Uso del día en /api/usage y en el widget.
    const u = await get("/api/usage");
    assert.equal(u.usage.windows.seven_day.pct, 40, "usage sigue igual");
    assert.deepEqual(u.view.daily, { usedTodayPct: 10, budgetPct: 20, over: false });
    assert.match(u.summary, /Hoy: 10 % de 20 %/);
    assert.match((await get("/api/widget/state")).usageSummary, /Hoy: 10 % de 20 %/);

    // 5. Preparación por reunión desde el calendario.
    assert.equal((await post("/api/calendar/ev-nada/prep", { enabled: true })).status, 404);
    assert.equal((await post("/api/calendar/ev-acme-1/prep", { enabled: "si" })).status, 400);
    assert.equal((await get("/api/calendar")).events[0].prep.enabled, false);
    const on = await post("/api/calendar/ev-acme-1/prep", { enabled: true, leadMin: 30 });
    assert.equal(on.status, 200);
    const onBody = await on.json();
    assert.equal(onBody.ok, true);
    assert.equal(onBody.prep.enabled, true);
    assert.equal(onBody.prep.leadMin, 30);
    assert.match(onBody.prep.itemId, /^p-[0-9a-f]{8}$/);
    const plan = JSON.parse(readFileSync(path.join(data, "plan.json"), "utf8"));
    const item = Object.values(plan.days).flat().find((i) => i.id === onBody.prep.itemId);
    assert.equal(item.text, "Preparar Daily Acme");
    assert.equal(item.meetingRef.id, "ev-acme-1");
    const cal = await get("/api/calendar");
    assert.deepEqual(pickPrep(cal.events[0].prep), { enabled: true, leadMin: 30, itemId: onBody.prep.itemId });
    await sleep(150);
    assert.match(sse, /"type":"data-changed"/, "avisa como un cambio del plan");
    const off = await (await post("/api/calendar/ev-acme-1/prep", { enabled: false })).json();
    assert.equal(off.prep.enabled, false);

    // 6. Novedades una por una: vista y leer completo con el cupo diario.
    assert.equal((await post("/api/novedades/n-nada/seen")).status, 404);
    assert.equal((await post("/api/novedades/n-1/seen")).status, 200);
    let nov = Object.fromEntries((await get("/api/novedades")).items.map((i) => [i.id, i]));
    assert.equal(nov["n-1"].seen, true);
    assert.equal(nov["n-2"].seen, false, "solo esa");
    assert.equal((await post("/api/novedades/n-nada/full")).status, 404);
    assert.equal((await post("/api/novedades/n-3/full")).status, 400, "solo Teams u Outlook");
    const full = await post("/api/novedades/n-1/full");
    assert.equal(full.status, 202);
    assert.equal((await full.json()).status, "leyendo");
    for (let i = 0; i < 40; i++) {
      nov = Object.fromEntries((await get("/api/novedades")).items.map((x) => [x.id, x]));
      if (nov["n-1"].full && nov["n-1"].full.status !== "leyendo") break;
      await sleep(100);
    }
    assert.equal(nov["n-1"].full.status, "error", "sin claude en el server de test");
    const cupo = await post("/api/novedades/n-2/full");
    assert.equal(cupo.status, 429, "fullReadDailyMax 1: ya se usó");
    nov = Object.fromEntries((await get("/api/novedades")).items.map((x) => [x.id, x]));
    assert.equal(nov["n-2"].full.status, "cupo");
    // Al arrancar, la lectura que quedó "leyendo" pasa a error y se puede volver a pedir (acá sin cupo, no 409).
    assert.deepEqual(nov["n-4"].full, { status: "error", error: "Se cortó la lectura" });
    assert.equal((await post("/api/novedades/n-4/full")).status, 429, "ya no dice que lo está leyendo");

    // 7. "Avisame en 10 min": guarda el pospuesto en state y valida el aviso y los minutos.
    assert.equal((await post("/api/widget/snooze", { id: "prep-nada@x", minutes: 10 })).status, 404);
    assert.equal((await post("/api/widget/snooze", { id: `prep-${prepKey}`, minutes: 0 })).status, 400);
    const sn = await post("/api/widget/snooze", { id: `prep-${prepKey}`, minutes: 10 });
    assert.equal(sn.status, 200);
    const until = Date.parse((await sn.json()).until);
    assert.ok(until - Date.now() > 9 * 60000 && until - Date.now() <= 10 * 60000 + 1000);
    const state = JSON.parse(readFileSync(path.join(data, "state.json"), "utf8"));
    assert.deepEqual(state.prepSnoozed.map((s) => s.key), [prepKey]);

    // 8a. Pedirle a una sesión sin conversación activa: va a la más reciente.
    const ask = await post("/api/sessions/acme-api/ask", { text: "¿Cómo va Kiosko?" });
    assert.equal(ask.status, 200);
    await ask.text();
    const saved = await get("/api/chat/c-acme-001");
    assert.ok(saved.messages.some((m) => m.role === "user" && m.content === "Pedile a acme-api: ¿Cómo va Kiosko?"));

    // 8c. Una fría abierta se resuelve sola cuando el usuario le escribe a esa conversación,
    // solo si el turno terminó bien: si falla, las respuestas no se leyeron y la fría sigue abierta.
    const cold = await (await fetch(`${base}/api/chat/new`, { method: "POST" })).json();
    assert.equal((await post("/api/agent-reply", { from: "kiosko-web", project: "Kiosko", inReplyTo: cold.id, text: "Deploy de Kiosko listo." })).status, 200);
    const qItems = (await get("/api/queue")).items;
    assert.ok(qItems.some((i) => i.kind === "cold" && i.convId === cold.id), JSON.stringify(qItems));
    const failed = await (await post(`/api/chat/${cold.id}/send`, { text: "Dale, contame" })).text();
    assert.doesNotMatch(failed, /"status":"ok"/, "sin claude en el server de test: el turno falla");
    assert.ok((await get("/api/queue")).items.some((i) => i.kind === "cold" && i.convId === cold.id), "turno fallido: la fría sigue abierta");
    const okTurn = await (await post(`/api/chat/${cold.id}/send`, { text: "Dale, contame", provider: "openai" })).text();
    assert.match(okTurn, /"status":"ok"/, okTurn);
    assert.ok(!(await get("/api/queue")).items.some((i) => i.kind === "cold" && i.convId === cold.id), "la fría se cerró");
    const q = JSON.parse(readFileSync(path.join(data, "queue.json"), "utf8"));
    const closed = q.items.find((i) => i.kind === "cold" && i.convId === cold.id);
    assert.equal(closed.status, "resolved");
    assert.equal(closed.resolution.label, "Procesada con tu mensaje");
  } finally {
    ctrl.abort();
    server.kill();
    llm.close();
  }
});

function pickPrep(p) {
  return { enabled: p.enabled, leadMin: p.leadMin, itemId: p.itemId };
}
