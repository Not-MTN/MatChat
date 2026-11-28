/**
 * Offline audio analysis — BPM and musical key — with pure, dependency-free
 * DSP so it runs identically in the browser (upload form) and in Node (verify
 * scripts). The caller decodes to mono PCM first (the form uses an
 * OfflineAudioContext at 22050 Hz, first ~120s), then hands over the samples.
 *
 * Method: STFT (iterative radix-2 FFT, Hann windows) → chroma accumulation
 * correlated against Krumhansl–Schmuckler profiles for the key, and a
 * spectral-flux onset envelope autocorrelated against plausible beat periods
 * for the BPM. Results are honest estimates, not certainties: keyConfidence
 * reports how far the winning key stood out, and callers must treat a failed
 * analysis (silence, noise) as "no value", never as a fact.
 *
 * This module must stay free of framework/database imports — it is loaded by
 * `scripts/verify-audio-analyze.ts` directly.
 */

export type AudioAnalysis = {
  /** Beats per minute, rounded; 0 when no pulse could be found. */
  bpm: number;
  /** Key in the shared MUSICAL_KEYS spelling ("C", "Am", "F#m", …). */
  musicalKey: string;
  /** Winning-key correlation minus runner-up; ~0–1, low means "unsure". */
  keyConfidence: number;
};

/** Same 24 keys and order as MUSICAL_KEYS in lib/music/song-track.ts. */
export const KEY_NAMES = [
  "C", "C#", "D", "D#", "E", "F", "F#", "G", "G#", "A", "A#", "B",
  "Am", "Bbm", "Bm", "Cm", "C#m", "Dm", "D#m", "Em", "Fm", "F#m", "Gm", "G#m",
] as const;

const MAJOR_PROFILE = [6.35, 2.23, 3.48, 2.33, 4.38, 4.09, 2.52, 5.19, 2.39, 3.66, 2.29, 2.88];
const MINOR_PROFILE = [6.33, 2.68, 3.52, 5.38, 2.60, 3.53, 2.54, 4.75, 3.98, 2.69, 3.34, 3.17];

/** Iterative radix-2 Cooley–Tukey FFT. n must be a power of two. */
export function fft(re: Float64Array, im: Float64Array): void {
  const n = re.length;
  if ((n & (n - 1)) !== 0) throw new Error("fft: length must be a power of two");
  for (let i = 1, j = 0; i < n; i++) {
    let bit = n >> 1;
    for (; j & bit; bit >>= 1) j ^= bit;
    j ^= bit;
    if (i < j) {
      const tr = re[i]; re[i] = re[j]; re[j] = tr;
      const ti = im[i]; im[i] = im[j]; im[j] = ti;
    }
  }
  for (let len = 2; len <= n; len <<= 1) {
    const angle = (-2 * Math.PI) / len;
    const wRe = Math.cos(angle), wIm = Math.sin(angle);
    for (let i = 0; i < n; i += len) {
      let curRe = 1, curIm = 0;
      for (let k = 0; k < len / 2; k++) {
        const uRe = re[i + k], uIm = im[i + k];
        const vRe = re[i + k + len / 2] * curRe - im[i + k + len / 2] * curIm;
        const vIm = re[i + k + len / 2] * curIm + im[i + k + len / 2] * curRe;
        re[i + k] = uRe + vRe; im[i + k] = uIm + vIm;
        re[i + k + len / 2] = uRe - vRe; im[i + k + len / 2] = uIm - vIm;
        const nextRe = curRe * wRe - curIm * wIm;
        curIm = curRe * wIm + curIm * wRe;
        curRe = nextRe;
      }
    }
  }
}

function pearson(a: number[], b: number[]): number {
  const n = a.length;
  let ma = 0, mb = 0;
  for (let i = 0; i < n; i++) { ma += a[i]; mb += b[i]; }
  ma /= n; mb /= n;
  let num = 0, da = 0, db = 0;
  for (let i = 0; i < n; i++) {
    const xa = a[i] - ma, xb = b[i] - mb;
    num += xa * xb; da += xa * xa; db += xb * xb;
  }
  return da > 0 && db > 0 ? num / Math.sqrt(da * db) : 0;
}

/** STFT chroma (12 pitch classes) over wide windows, plus a spectral-flux
 * onset envelope over a SEPARATE fast pass — beat periods need fine time
 * resolution (~43 frames/s), pitch needs wide windows (~5Hz bins). */
function stftFeatures(samples: Float32Array, sampleRate: number) {
  const chroma = new Array<number>(12).fill(0);
  const flux: number[] = [];
  // Pass 1 — chroma: window 4096, hop 2048.
  {
    const windowSize = 4096, hop = 2048;
    const re = new Float64Array(windowSize);
    const im = new Float64Array(windowSize);
    const frames = Math.max(0, Math.floor((samples.length - windowSize) / hop) + 1);
    const binHz = sampleRate / windowSize;
    const minMidi = 24, maxMidi = 96; // 32.7Hz … 2093Hz — the musical band
    for (let f = 0; f < frames; f++) {
      const start = f * hop;
      for (let i = 0; i < windowSize; i++) {
        re[i] = samples[start + i] * (0.5 - 0.5 * Math.cos((2 * Math.PI * i) / (windowSize - 1)));
        im[i] = 0;
      }
      fft(re, im);
      for (let b = 1; b < windowSize / 2; b++) {
        const mag = Math.hypot(re[b], im[b]);
        const freq = b * binHz;
        const midi = 69 + 12 * Math.log2(freq / 440);
        if (midi >= minMidi && midi <= maxMidi) {
          const pc = ((Math.round(midi) % 12) + 12) % 12;
          chroma[pc] += mag;
        }
      }
    }
  }
  // Pass 2 — onset envelope: window 1024, hop 512.
  let fluxFrameRate = 0;
  {
    const windowSize = 1024, hop = 512;
    fluxFrameRate = sampleRate / hop;
    const re = new Float64Array(windowSize);
    const im = new Float64Array(windowSize);
    const mags = new Float64Array(windowSize / 2);
    let prevMags: Float64Array | null = null;
    const frames = Math.max(0, Math.floor((samples.length - windowSize) / hop) + 1);
    for (let f = 0; f < frames; f++) {
      const start = f * hop;
      for (let i = 0; i < windowSize; i++) {
        re[i] = samples[start + i] * (0.5 - 0.5 * Math.cos((2 * Math.PI * i) / (windowSize - 1)));
        im[i] = 0;
      }
      fft(re, im);
      let frameFlux = 0;
      for (let b = 1; b < windowSize / 2; b++) {
        const mag = Math.hypot(re[b], im[b]);
        mags[b] = mag;
        if (prevMags) {
          const d = mag - prevMags[b];
          if (d > 0) frameFlux += d;
        }
      }
      flux.push(frameFlux);
      if (!prevMags) prevMags = new Float64Array(windowSize / 2);
      prevMags.set(mags);
    }
  }
  return { chroma, flux, fluxFrameRate };
}

/** Krumhansl–Schmuckler key detection over a 12-bin chroma vector. */
function detectKey(chroma: number[]): { musicalKey: string; keyConfidence: number } {
  const scores: number[] = [];
  for (let tonic = 0; tonic < 12; tonic++) {
    const rotated = Array.from({ length: 12 }, (_, i) => chroma[(i + tonic) % 12]);
    scores.push(pearson(rotated, MAJOR_PROFILE));
    scores.push(pearson(rotated, MINOR_PROFILE));
  }
  const order = scores.map((s, i) => ({ s, i })).sort((a, b) => b.s - a.s);
  const best = order[0];
  const runnerUp = order[1];
  if (!best || best.s <= 0) return { musicalKey: "", keyConfidence: 0 };
  const musicalKey =
    best.i % 2 === 0
      ? KEY_NAMES[best.i / 2] // major: tonic i/2
      : KEY_NAMES[12 + (((best.i - 1) / 2 + 3) % 12)]; // minor, MUSICAL_KEYS order
  return { musicalKey, keyConfidence: best.s - (runnerUp?.s ?? 0) };
}

/**
 * BPM from an onset envelope by autocorrelation over 55–210 BPM periods,
 * scored through a log-Gaussian tempo prior centered at 120 BPM (Ellis): a
 * beat train's autocorrelation is equally high at 2×, 3×… the period, and the
 * prior resolves the octave toward the plausible listening tempo. Parabolic
 * interpolation around the winner recovers sub-frame timing — frames are only
 * ~43 per second, so integer lags alone quantize BPM badly.
 */
function detectBpm(flux: number[], frameRate: number): number {
  if (flux.length < 32) return 0;
  // Mean-center: autocorrelation wants the oscillation, not the DC level.
  const mean = flux.reduce((a, b) => a + b, 0) / flux.length;
  const env = flux.map((v) => v - mean);
  const minLag = Math.max(2, Math.floor((60 * frameRate) / 210));
  const maxLag = Math.min(env.length - 3, Math.ceil((60 * frameRate) / 55));
  const scores: number[] = [];
  for (let lag = minLag; lag <= maxLag; lag++) {
    let s = 0;
    for (let i = 0; i + lag < env.length; i++) s += env[i] * env[i + lag];
    const bpm = (60 * frameRate) / lag;
    const prior = Math.exp(-0.5 * ((Math.log2(bpm / 120) / 0.9) ** 2));
    scores.push((s / (env.length - lag)) * prior);
  }
  let peak = 0;
  for (let i = 1; i < scores.length; i++) {
    if (scores[i] > scores[peak]) peak = i;
  }
  if (!(scores[peak] > 0)) return 0;
  // Parabolic (sub-bin) refinement of the peak position; plateau centers get
  // the half-bin shift this implies, edge peaks stay put.
  let shift = 0;
  if (peak > 0 && peak < scores.length - 1) {
    const [y0, y1, y2] = [scores[peak - 1], scores[peak], scores[peak + 1]];
    const denom = y0 - 2 * y1 + y2;
    shift = denom !== 0 ? Math.max(-1, Math.min(1, (0.5 * (y0 - y2)) / denom)) : 0;
  }
  const lag = minLag + peak + shift;
  return Math.round((60 * frameRate) / lag);
}

/**
 * Amplitude peaks for the playback scrubber: max-absolute amplitude per
 * bucket, normalized 0..1. Pure and cheap — identical in browser and Node.
 * Pass the FULL decoded channel (not the analysis window) so the peaks span
 * the whole song.
 */
export function computeWaveformPeaks(samples: Float32Array, buckets = 120): number[] {
  if (samples.length === 0) return [];
  const n = Math.min(Math.max(1, Math.floor(buckets)), 256);
  const peaks: number[] = [];
  const size = samples.length / n;
  let max = 0;
  for (let i = 0; i < n; i++) {
    const start = Math.floor(i * size);
    const end = Math.min(samples.length, Math.max(start + 1, Math.floor((i + 1) * size)));
    let peak = 0;
    for (let j = start; j < end; j++) {
      const v = Math.abs(samples[j]);
      if (v > peak) peak = v;
    }
    peaks.push(peak);
    if (peak > max) max = peak;
  }
  if (max > 0) return peaks.map((p) => Math.round((p / max) * 1000) / 1000);
  return peaks.map(() => 0);
}

/**
 * Analyze decoded mono PCM. Returns zero/empty values (never throws) when the
 * audio carries no analyzable content.
 */
export function analyzeAudio(samples: Float32Array, sampleRate: number): AudioAnalysis {
  if (samples.length < sampleRate || !(sampleRate > 0)) return { bpm: 0, musicalKey: "", keyConfidence: 0 };
  let energy = 0;
  for (let i = 0; i < samples.length; i++) energy += samples[i] * samples[i];
  if (energy / samples.length < 1e-8) return { bpm: 0, musicalKey: "", keyConfidence: 0 };

  const { chroma, flux, fluxFrameRate } = stftFeatures(samples, sampleRate);
  const chromaTotal = chroma.reduce((a, b) => a + b, 0);
  const key = chromaTotal > 0 ? detectKey(chroma) : { musicalKey: "", keyConfidence: 0 };
  const bpm = detectBpm(flux, fluxFrameRate);
  return { bpm, musicalKey: key.musicalKey, keyConfidence: key.keyConfidence };
}
