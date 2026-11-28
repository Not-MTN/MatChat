/**
 * Verify scripts/… checks for lib/music/analyze.ts (BPM + musical key).
 * Synthesizes exact signals — a 120 BPM click track and an A-minor chord — so
 * the DSP answers can be checked precisely. Run with: npm run verify:audio-analyze
 */
import { analyzeAudio, computeWaveformPeaks, fft, KEY_NAMES } from "../lib/music/analyze";

let failures = 0;

function check(name: string, ok: boolean, detail?: string) {
  if (ok) {
    console.log(`ok - ${name}`);
  } else {
    failures += 1;
    console.error(`not ok - ${name}${detail ? ` :: ${detail}` : ""}`);
  }
}

/** 8s of clicks at `bpm` (a short click every beat) at 22050Hz. */
function clickTrack(bpm: number, seconds = 8, sampleRate = 22050): Float32Array {
  const n = seconds * sampleRate;
  const out = new Float32Array(n);
  const period = (60 / bpm) * sampleRate;
  for (let t = 0; t < n; t += period) {
    const i0 = Math.round(t);
    // 2ms decaying click — broadband, so it produces a clear onset envelope.
    for (let k = 0; k < Math.round(0.002 * sampleRate) && i0 + k < n; k++) {
      out[i0 + k] = Math.exp(-k / (0.0005 * sampleRate)) * (k % 2 === 0 ? 1 : -1);
    }
  }
  return out;
}

/** Sustained A-minor chord (A2/C3/E3 + A3), slight detune-free and static. */
function aMinorChord(seconds = 8, sampleRate = 22050): Float32Array {
  const n = seconds * sampleRate;
  const out = new Float32Array(n);
  const freqs = [110, 130.81, 164.81, 220]; // A2, C3, E3, A3
  for (let t = 0; t < n; t++) {
    let v = 0;
    for (const f of freqs) v += Math.sin((2 * Math.PI * f * t) / sampleRate);
    out[t] = v / freqs.length;
  }
  return out;
}

// ── FFT sanity ──────────────────────────────────────────────────────────────
{
  // 440Hz sine must land on bin 4 of an 8-point FFT at 8Hz sample rate… use a
  // bigger, more realistic check: energy at the right bin of a 1024-window.
  const n = 1024, sampleRate = 22050, freq = 440;
  const re = new Float64Array(n), im = new Float64Array(n);
  for (let i = 0; i < n; i++) re[i] = Math.sin((2 * Math.PI * freq * i) / sampleRate);
  fft(re, im);
  let peakBin = 0, peakMag = -1;
  for (let b = 1; b < n / 2; b++) {
    const mag = Math.hypot(re[b], im[b]);
    if (mag > peakMag) { peakMag = mag; peakBin = b; }
  }
  const expectedBin = Math.round((freq * n) / sampleRate); // ≈ 20.5 → 20 or 21
  check("fft: 440Hz sine peaks at the right bin", Math.abs(peakBin - expectedBin) <= 1, `bin=${peakBin} expected≈${expectedBin}`);
}

// ── BPM ─────────────────────────────────────────────────────────────────────
{
  const analysis = analyzeAudio(clickTrack(120), 22050);
  // Octave ambiguity is acceptable for pulse tracking — 60, 120 and 240 are
  // all true periodicities of a 120 BPM click — and frame quantization at
  // ~43 envelopes/s leaves ±2 BPM of drift. Anything outside ±3 of an octave
  // reading is wrong.
  const near = (v: number) => Math.abs(analysis.bpm - v) <= 3;
  check(
    "bpm: 120 BPM click track reads 60/120/240 (±3)",
    near(60) || near(120) || near(240),
    `got ${analysis.bpm}`
  );
}

// ── key ─────────────────────────────────────────────────────────────────────
{
  const analysis = analyzeAudio(aMinorChord(), 22050);
  check("key: A-minor chord reads Am", analysis.musicalKey === "Am", `got ${analysis.musicalKey}`);
  check("key: confidence is a positive number", analysis.keyConfidence > 0, `got ${analysis.keyConfidence}`);
}

// ── graceful no-answers ─────────────────────────────────────────────────────
{
  const silence = new Float32Array(22050 * 2);
  const analysis = analyzeAudio(silence, 22050);
  check("silence: no BPM, no key", analysis.bpm === 0 && analysis.musicalKey === "", JSON.stringify(analysis));
}
{
  const tiny = new Float32Array(1000);
  const analysis = analyzeAudio(tiny, 22050);
  check("too-short input: no answer, no crash", analysis.bpm === 0 && analysis.musicalKey === "", JSON.stringify(analysis));
}

// ── key names stay compatible with the catalog spelling ────────────────────
check("key names cover all 24 catalog keys", KEY_NAMES.length === 24 && KEY_NAMES[12] === "Am" && KEY_NAMES[0] === "C");

// ── waveform peaks ─────────────────────────────────────────────────────────
{
  // A constant signal normalizes to uniform full-height peaks.
  const flat = new Float32Array(1000).fill(0.5);
  const peaks = computeWaveformPeaks(flat, 10);
  check("peaks: constant signal → 10 uniform peaks", peaks.length === 10 && peaks.every((p) => p === 1), JSON.stringify(peaks));
  // Silence stays silent (and never divides by zero).
  const zeros = computeWaveformPeaks(new Float32Array(500), 5);
  check("peaks: silence → all zeros", zeros.length === 5 && zeros.every((p) => p === 0), JSON.stringify(zeros));
  // Loud middle, quiet edges → the middle buckets dominate after normalization.
  const ramp = new Float32Array(300);
  for (let i = 0; i < 300; i++) ramp[i] = i >= 100 && i < 200 ? 0.9 : 0.1;
  const shaped = computeWaveformPeaks(ramp, 3);
  check(
    "peaks: shape follows the audio",
    shaped[0]! < 0.25 && shaped[1] === 1 && shaped[2]! < 0.25,
    JSON.stringify(shaped)
  );
  check("peaks: empty input → empty", computeWaveformPeaks(new Float32Array(0)).length === 0);
}

if (failures > 0) {
  console.error(`\n${failures} audio-analysis check(s) failed`);
  process.exitCode = 1;
} else {
  console.log("\nall audio-analysis checks passed");
}
