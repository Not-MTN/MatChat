#!/usr/bin/env node
/**
 * Generates the MatChat demo audio loop (public/demo-audio/*.wav).
 *
 * These four short instrumental loops are the offline demo catalog: seeded as
 * `matchat` provider tracks for the demo user, they let the player, queue and
 * library be exercised with ZERO network access (the provider catalogs need
 * outbound internet, which sandboxes/CI often don't have).
 *
 * Pure Node — no dependencies. Re-run with:  node scripts/make-demo-audio.mjs
 */
import { writeFileSync, mkdirSync } from "node:fs";
import { join } from "node:path";

const SR = 22050; // sample rate — plenty for mellow loops, keeps files small

/** Write a mono 16-bit PCM WAV. */
function wav(samples) {
  const n = samples.length;
  const buf = Buffer.alloc(44 + n * 2);
  buf.write("RIFF", 0);
  buf.writeUInt32LE(36 + n * 2, 4);
  buf.write("WAVE", 8);
  buf.write("fmt ", 12);
  buf.writeUInt32LE(16, 16); // PCM chunk size
  buf.writeUInt16LE(1, 20); // PCM
  buf.writeUInt16LE(1, 22); // mono
  buf.writeUInt32LE(SR, 24);
  buf.writeUInt32LE(SR * 2, 28); // byte rate
  buf.writeUInt16LE(2, 32); // block align
  buf.writeUInt16LE(16, 34); // bits
  buf.write("data", 36);
  buf.writeUInt32LE(n * 2, 40);
  for (let i = 0; i < n; i++) {
    const v = Math.max(-1, Math.min(1, samples[i]));
    buf.writeInt16LE((v * 32767) | 0, 44 + i * 2);
  }
  return buf;
}

const NOTE = (semitonesFromA4) => 440 * Math.pow(2, semitonesFromA4 / 12);
// Helper: name → semitones from A4 (equal temperament).
const F = { C: -9, D: -7, E: -5, F: -4, G: -2, A: 0, B: 2 };
const hz = (name) => {
  const m = /^([A-G])(#?)(-?\d)$/.exec(name);
  if (!m) throw new Error(`bad note ${name}`);
  const semi = F[m[1]] + (m[2] ? 1 : 0) + (Number(m[3]) - 4) * 12;
  return NOTE(semi);
};

/** Soft, warm voice: sine + a whisper of 2nd/3rd harmonic. */
function voice(t, f, bright = 0.25) {
  return (
    Math.sin(2 * Math.PI * f * t) +
    bright * 0.35 * Math.sin(2 * Math.PI * f * 2 * t) +
    bright * 0.12 * Math.sin(2 * Math.PI * f * 3 * t)
  ) / 1.5;
}

const fade = (i, n, ms = 1200) => {
  const e = Math.min(1, i / ((ms / 1000) * SR));
  return e * Math.min(1, (n - i) / ((ms / 1000) * SR));
};

/**
 * One loop: chord pads + bass + arpeggio + echo.
 * chords: [{ root: "A2", notes: ["A3","C4","E4"], arp: ["A4","C5","E5","G5"] }]
 */
function render({ bpm, bars, chords, arpNote = 0.5, swing = 0 }) {
  const beat = 60 / bpm;
  const barLen = beat * 4;
  const total = Math.round(bars * barLen * SR);
  const out = new Float64Array(total);

  const chordFor = (bar) => chords[bar % chords.length];

  for (let bar = 0; bar < bars; bar++) {
    const ch = chordFor(bar);
    const barStart = bar * barLen;

    // Pad — slow attack/release, detuned pair for width.
    for (const note of ch.notes) {
      const f = hz(note);
      for (let i = 0; i < Math.round(barLen * SR); i++) {
        const t = i / SR;
        const gt = barStart + t;
        if (gt * SR >= total) break;
        const env = Math.min(1, t / 0.35) * Math.min(1, (barLen - t) / 0.5);
        const det = 1 + 0.0015 * Math.sin(2 * Math.PI * 0.13 * gt);
        out[gt * SR | 0] += 0.05 * env * voice(t, f * det, 0.1);
      }
    }

    // Bass — root, beats 1 and 3(ish).
    const bf = hz(ch.root);
    for (const b of [0, 2.5]) {
      const start = (barStart + b * beat) * SR | 0;
      const len = Math.round(beat * 1.6 * SR);
      for (let i = 0; i < len && start + i < total; i++) {
        const t = i / SR;
        const env = Math.min(1, t / 0.01) * Math.exp(-t * 2.2);
        out[start + i] += 0.22 * env * voice(t, bf, 0.05);
      }
    }

    // Arpeggio — eighth notes over the chord's arp set.
    const steps = 8;
    for (let s = 0; s < steps; s++) {
      const sw = swing && s % 2 === 1 ? swing * beat : 0;
      const start = (barStart + s * (beat / 2) + sw) * SR | 0;
      const f = hz(ch.arp[s % ch.arp.length]);
      const len = Math.round(arpNote * SR);
      for (let i = 0; i < len && start + i < total; i++) {
        const t = i / SR;
        const env = Math.min(1, t / 0.008) * Math.exp(-t * 5.5);
        out[start + i] += 0.16 * env * voice(t, f, 0.3);
      }
      // Occasional octave sparkle on beat 4.
      if (s === 7 && bar % 2 === 1) {
        const f2 = hz(ch.arp[(s + 2) % ch.arp.length]) * 2;
        for (let i = 0; i < len && start + i < total; i++) {
          const t = i / SR;
          const env = Math.min(1, t / 0.008) * Math.exp(-t * 6);
          out[start + i] += 0.07 * env * voice(t, f2, 0.2);
        }
      }
    }
  }

  // Feedback echo (dotted eighth) for air.
  const d = Math.round(beat * 0.75 * SR);
  const echo = new Float64Array(total);
  for (let i = 0; i < total; i++) echo[i] = out[i] + (i >= d ? 0.34 * echo[i - d] : 0);

  // Normalize + fades.
  let peak = 0;
  for (let i = 0; i < total; i++) peak = Math.max(peak, Math.abs(echo[i]));
  const g = 0.8 / (peak || 1);
  const pcm = new Float64Array(total);
  for (let i = 0; i < total; i++) pcm[i] = Math.tanh(echo[i] * g) * fade(i, total);

  return wav(Array.from(pcm, (v) => v));
}

const OUT = join(process.cwd(), "public", "demo-audio");
mkdirSync(OUT, { recursive: true });

const TRACKS = [
  {
    file: "neon-rain.wav",
    bpm: 84,
    bars: 16,
    chords: [
      { root: "A2", notes: ["A3", "C4", "E4"], arp: ["A4", "C5", "E5", "G5"] },
      { root: "F2", notes: ["F3", "A3", "C4"], arp: ["F4", "A4", "C5", "E5"] },
      { root: "C3", notes: ["C4", "E4", "G4"], arp: ["G4", "C5", "E5", "G5"] },
      { root: "G2", notes: ["G3", "B3", "D4"], arp: ["G4", "B4", "D5", "F5"] },
    ],
  },
  {
    file: "midnight-tram.wav",
    bpm: 76,
    bars: 16,
    swing: 0.06,
    chords: [
      { root: "D2", notes: ["D3", "F3", "A3", "C4"], arp: ["D4", "F4", "A4", "C5"] },
      { root: "A2", notes: ["A3", "C4", "E4"], arp: ["A3", "E4", "A4", "E5"] },
      { root: "B2", notes: ["B3", "D4", "F#4"], arp: ["B4", "D5", "F#5", "D5"] },
      { root: "G2", notes: ["G3", "B3", "D4"], arp: ["G4", "B4", "D5", "B5"] },
    ],
  },
  {
    file: "paper-planes.wav",
    bpm: 96,
    bars: 16,
    chords: [
      { root: "C3", notes: ["C4", "E4", "G4"], arp: ["C5", "E5", "G5", "E5"] },
      { root: "G2", notes: ["G3", "B3", "D4"], arp: ["B4", "D5", "G5", "D5"] },
      { root: "A2", notes: ["A3", "C4", "E4"], arp: ["A4", "C5", "E5", "A5"] },
      { root: "F2", notes: ["F3", "A3", "C4"], arp: ["F4", "A4", "C5", "F5"] },
    ],
  },
  {
    file: "slow-orbit.wav",
    bpm: 60,
    bars: 12,
    arpNote: 0.9,
    chords: [
      { root: "E2", notes: ["E3", "B3", "G#4"], arp: ["E4", "G#4", "B4", "E5"] },
      { root: "C2", notes: ["C3", "G3", "E4"], arp: ["C4", "E4", "G4", "C5"] },
      { root: "G2", notes: ["G3", "D4", "B4"], arp: ["G4", "B4", "D5", "G5"] },
      { root: "D2", notes: ["D3", "A3", "F#4"], arp: ["D4", "F#4", "A4", "D5"] },
    ],
  },
];

for (const t of TRACKS) {
  const buf = render(t);
  writeFileSync(join(OUT, t.file), buf);
  console.log(`wrote public/demo-audio/${t.file} (${(buf.length / 1024 / 1024).toFixed(2)} MB)`);
}
