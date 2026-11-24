// Original synthesized tones; no recordings or third-party assets. Rebuild with Node.js.
import { mkdirSync, writeFileSync } from 'node:fs';
import { Buffer } from 'node:buffer';
import { URL } from 'node:url';

const directory = new URL('../apps/web/public/sounds/', import.meta.url);
mkdirSync(directory, { recursive: true });
const rate = 16000;
const sounds = {
  operation: [0.14, 660, 880],
  special: [0.22, 784, 1047],
  win: [0.28, 880, 1320],
  draw: [0.22, 440, 330],
  settled: [0.16, 523, 659],
  'match-end': [0.36, 523, 784],
  discard: [0.15, 0, 0],
  deal: [0.26, 0, 0],
};

function tileTap(time, noise) {
  if (time < 0) return 0;
  const body = Math.sin(2 * Math.PI * 720 * time) + 0.45 * Math.sin(2 * Math.PI * 1370 * time);
  return (0.65 * body + 0.35 * noise * Math.exp(-100 * time)) * Math.exp(-63 * time);
}

for (const [name, [duration, first, second]] of Object.entries(sounds)) {
  const samples = Math.round(rate * duration);
  const wav = Buffer.alloc(44 + samples * 2);
  wav.write('RIFF');
  wav.writeUInt32LE(wav.length - 8, 4);
  wav.write('WAVEfmt ', 8);
  wav.writeUInt32LE(16, 16);
  wav.writeUInt16LE(1, 20);
  wav.writeUInt16LE(1, 22);
  wav.writeUInt32LE(rate, 24);
  wav.writeUInt32LE(rate * 2, 28);
  wav.writeUInt16LE(2, 32);
  wav.writeUInt16LE(16, 34);
  wav.write('data', 36);
  wav.writeUInt32LE(samples * 2, 40);
  let seed = 1789;
  for (let i = 0; i < samples; i++) {
    const t = i / rate;
    const envelope = Math.min(t / 0.012, 1) * (1 - t / duration) ** 2;
    const tone = Math.sin(2 * Math.PI * first * t) + 0.4 * Math.sin(2 * Math.PI * second * t);
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    const noise = (seed / 2 ** 32) * 2 - 1;
    const tap =
      name === 'deal'
        ? 0.6 * (tileTap(t, noise) + tileTap(t - 0.05, noise) + tileTap(t - 0.105, noise))
        : tileTap(t, noise);
    const value = first ? envelope * tone : Math.min(t / 0.001, 1) * tap;
    wav.writeInt16LE(Math.round(6500 * value), 44 + i * 2);
  }
  writeFileSync(new URL(`${name}.wav`, directory), wav);
}
