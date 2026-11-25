import "./helpers/profile.mjs";
// Sonido del widget: el server decide el nivel (lib/sound.mjs) y el widget solo lo reproduce.
import { test } from "node:test";
import assert from "node:assert/strict";
import { soundLevel, soundRepeat, applyMute, SOUND_REPEAT } from "../lib/sound.mjs";
import { noticeFromNovedad } from "../lib/widget.mjs";

const NOW = new Date("2026-11-24T15:00:00Z");
const ON = { widgetSound: true };

test("soundLevel: fuerte para agent, closing y novedad importante de Teams", () => {
  assert.equal(soundLevel({ kind: "agent" }, ON, {}, NOW), "fuerte");
  assert.equal(soundLevel({ kind: "closing" }, ON, {}, NOW), "fuerte");
  const teams = noticeFromNovedad({ important: true, source: "teams", sender: "JD Kim", text: "hola" });
  assert.equal(teams.kind, "teams");
  assert.equal(soundLevel(teams, ON, {}, NOW), "fuerte");
});

test("soundLevel: una novedad de Teams no importante no llega como aviso, así que no suena", () => {
  assert.equal(noticeFromNovedad({ important: false, source: "teams", sender: "X", text: "y" }), null);
  assert.equal(soundLevel(null, ON, {}, NOW), null);
});

test("soundLevel: suave para calendar (cambios de reuniones)", () => {
  assert.equal(soundLevel({ kind: "calendar" }, ON, {}, NOW), "suave");
  const cal = noticeFromNovedad({ important: true, kind: "calendar-change", title: "Se movió la daily" });
  assert.equal(soundLevel(cal, ON, {}, NOW), "suave");
});

test("soundLevel: sin sonido para usage, chat, test y lo que no está definido", () => {
  for (const kind of ["usage", "chat", "test", "prep", "outlook", "otro", undefined]) {
    assert.equal(soundLevel({ kind }, ON, {}, NOW), null, `kind ${kind}`);
  }
});

test("soundLevel: entre las novedades de Teams, solo el chat 1:1 (privado) suena; grupo o canal no", () => {
  const directo = noticeFromNovedad({ important: true, source: "teams", sender: "JD Kim", chat: null, body: "hola" });
  assert.equal(directo.chat, null, "el aviso 1:1 lleva chat null");
  assert.equal(soundLevel(directo, ON, {}, NOW), "fuerte");
  const grupo = noticeFromNovedad({ important: true, source: "teams", sender: "Betsabe Amaguai", chat: "Kiosko Testing", body: "listo" });
  assert.equal(grupo.chat, "Kiosko Testing");
  assert.equal(soundLevel(grupo, ON, {}, NOW), null, "grupo o canal no suena");
});

test("soundLevel: outlook, prep, chat y test nunca suenan, aunque el aviso venga de una novedad importante", () => {
  const outlook = noticeFromNovedad({ important: true, source: "outlook", sender: "Betsabe Amaguai", chat: null, body: "Re: QA" });
  assert.equal(outlook.kind, "outlook");
  assert.equal(soundLevel(outlook, ON, {}, NOW), null);
  const prep = noticeFromNovedad({ important: true, source: "asistente", kind: "prep", title: "Preparación: Daily", body: "x" });
  assert.equal(soundLevel(prep, ON, {}, NOW), null);
});

test("soundLevel: widgetSound apagado silencia todo", () => {
  for (const kind of ["agent", "closing", "teams", "calendar"]) assert.equal(soundLevel({ kind }, { widgetSound: false }, {}, NOW), null, kind);
});

test("soundLevel: sin el ajuste cargado, suena (widgetSound es true por defecto)", () => {
  assert.equal(soundLevel({ kind: "agent" }, {}, {}, NOW), "fuerte");
  assert.equal(soundLevel({ kind: "agent" }, undefined, undefined, NOW), "fuerte");
});

test("soundLevel: 'Silenciar 1 h' activo calla, vencido vuelve a sonar", () => {
  const muted = { soundMutedUntil: "2026-11-24T15:30:00.000Z" };
  assert.equal(soundLevel({ kind: "agent" }, ON, muted, NOW), null);
  assert.equal(soundLevel({ kind: "agent" }, ON, muted, new Date("2026-11-24T15:30:00.000Z")), "fuerte", "justo al vencer");
  assert.equal(soundLevel({ kind: "agent" }, ON, muted, new Date("2026-11-24T16:00:00Z")), "fuerte");
  assert.equal(soundLevel({ kind: "agent" }, ON, { soundMutedUntil: "basura" }, NOW), "fuerte", "una fecha rota no silencia para siempre");
});

test("applyMute: silencia N minutos desde ahora y 0 lo levanta, sin tocar el resto del estado", () => {
  const st = applyMute({ x: 1 }, 60, NOW);
  assert.deepEqual(st, { x: 1, soundMutedUntil: "2026-11-24T16:00:00.000Z" });
  assert.equal(soundLevel({ kind: "agent" }, ON, st, NOW), null);
  const off = applyMute(st, 0, NOW);
  assert.deepEqual(off, { x: 1 });
});

test("soundRepeat: un aviso con sonido se repite a los 5 min, máximo 2 veces; sin sonido no", () => {
  assert.deepEqual(SOUND_REPEAT, { everyMs: 5 * 60 * 1000, max: 2 });
  assert.deepEqual(soundRepeat("fuerte"), { everyMs: 300000, max: 2 });
  assert.deepEqual(soundRepeat("suave"), { everyMs: 300000, max: 2 });
  assert.equal(soundRepeat(null), null);
});

// ---------- los .wav propios (scripts/generar-sonidos.mjs) ----------
const { wavBuffer, SOUNDS, RATE } = await import("../scripts/generar-sonidos.mjs");

const readWav = (buf) => ({
  riff: buf.toString("ascii", 0, 4), wave: buf.toString("ascii", 8, 12), fmt: buf.toString("ascii", 12, 16),
  pcm: buf.readUInt16LE(20), channels: buf.readUInt16LE(22), rate: buf.readUInt32LE(24), bits: buf.readUInt16LE(34),
  data: buf.toString("ascii", 36, 40), dataLen: buf.readUInt32LE(40), riffLen: buf.readUInt32LE(4), total: buf.length,
});
const peak = (samples) => samples.reduce((m, v) => Math.max(m, Math.abs(v)), 0);

test("wavBuffer: PCM 16 bits mono con encabezado RIFF válido", () => {
  const w = readWav(wavBuffer(new Float32Array([0, 0.5, -0.5, 1, -1]), RATE));
  assert.deepEqual([w.riff, w.wave, w.fmt, w.data], ["RIFF", "WAVE", "fmt ", "data"]);
  assert.deepEqual([w.pcm, w.channels, w.rate, w.bits], [1, 1, RATE, 16]);
  assert.equal(w.dataLen, 10);
  assert.equal(w.riffLen, w.total - 8);
});

test("sonidos: fuerte es un chime de varias notas de ~0,6 s; suave una nota corta y más baja", () => {
  const f = SOUNDS.fuerte(), s = SOUNDS.suave();
  assert.ok(f.notes >= 2 && f.notes <= 3, `notas del fuerte: ${f.notes}`);
  const fd = f.samples.length / RATE, sd = s.samples.length / RATE;
  assert.ok(fd >= 0.5 && fd <= 0.75, `duración fuerte ${fd}`);
  assert.equal(s.notes, 1);
  assert.ok(sd < fd && sd <= 0.4, `duración suave ${sd}`);
  assert.ok(peak(f.samples) <= 1 && peak(s.samples) <= 1, "sin saturar");
  assert.ok(peak(s.samples) < peak(f.samples) / 2, "el suave suena bastante más bajo");
});
