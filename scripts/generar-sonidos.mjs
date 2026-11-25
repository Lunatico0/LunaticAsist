// Genera los sonidos propios del widget, sin dependencias: sounds/fuerte.wav y sounds/suave.wav.
// Son sintetizados acá (no son de Teams ni de Windows) para que se reconozcan como del asistente.
//  · fuerte: chime de 3 notas ascendentes (Mi, Sol#, Si) con timbre de campana, ~0,6 s.
//  · suave: una nota corta y grave-media (Re), a volumen bajo, ~0,25 s.
// PCM 16 bits mono a 22.050 Hz (System.Media.SoundPlayer lo reproduce sin codecs).
//
// Uso: node scripts/generar-sonidos.mjs   (pisa los .wav de sounds/)

import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

export const RATE = 22050;

/** Una nota con timbre de campana: fundamental más parciales que se apagan antes. */
function bell(out, startSec, freq, durSec, amp) {
  const start = Math.round(startSec * RATE);
  const len = Math.min(Math.round(durSec * RATE), out.length - start);
  const attack = Math.round(0.004 * RATE); // sin clic al empezar
  for (let i = 0; i < len; i++) {
    const t = i / RATE;
    const env = (i < attack ? i / attack : 1) * Math.exp(-t * 7);
    const v = Math.sin(2 * Math.PI * freq * t)
      + 0.35 * Math.sin(2 * Math.PI * freq * 2 * t) * Math.exp(-t * 10)
      + 0.12 * Math.sin(2 * Math.PI * freq * 3.01 * t) * Math.exp(-t * 16);
    out[start + i] += amp * env * v / 1.47;
  }
}

/** Fundido al final para que el último sample llegue a cero. */
function fadeOut(out, sec) {
  const n = Math.round(sec * RATE);
  for (let i = 0; i < n; i++) out[out.length - 1 - i] *= i / n;
}

export const SOUNDS = Object.freeze({
  fuerte() {
    const notes = [[0, 659.25], [0.13, 830.61], [0.26, 987.77]];
    const samples = new Float32Array(Math.round(0.62 * RATE));
    for (const [at, f] of notes) bell(samples, at, f, 0.62 - at, 0.42);
    fadeOut(samples, 0.03);
    return { samples, notes: notes.length };
  },
  suave() {
    const samples = new Float32Array(Math.round(0.25 * RATE));
    bell(samples, 0, 587.33, 0.25, 0.16);
    fadeOut(samples, 0.03);
    return { samples, notes: 1 };
  },
});

/** WAV PCM 16 bits mono. Los samples van de -1 a 1 (se recortan si se pasan). */
export function wavBuffer(samples, rate = RATE) {
  const data = samples.length * 2;
  const buf = Buffer.alloc(44 + data);
  buf.write("RIFF", 0, "ascii");
  buf.writeUInt32LE(36 + data, 4);
  buf.write("WAVE", 8, "ascii");
  buf.write("fmt ", 12, "ascii");
  buf.writeUInt32LE(16, 16); // tamaño del bloque fmt
  buf.writeUInt16LE(1, 20); // PCM
  buf.writeUInt16LE(1, 22); // mono
  buf.writeUInt32LE(rate, 24);
  buf.writeUInt32LE(rate * 2, 28); // bytes por segundo
  buf.writeUInt16LE(2, 32); // bytes por frame
  buf.writeUInt16LE(16, 34); // bits
  buf.write("data", 36, "ascii");
  buf.writeUInt32LE(data, 40);
  for (let i = 0; i < samples.length; i++) {
    const v = Math.max(-1, Math.min(1, samples[i]));
    buf.writeInt16LE(Math.round(v * 32767), 44 + i * 2);
  }
  return buf;
}

if (import.meta.main) {
  const dir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "sounds");
  mkdirSync(dir, { recursive: true });
  for (const [name, make] of Object.entries(SOUNDS)) {
    const file = path.join(dir, `${name}.wav`);
    const { samples } = make();
    writeFileSync(file, wavBuffer(samples));
    console.log(`${file} (${(samples.length / RATE).toFixed(2)} s)`);
  }
}
