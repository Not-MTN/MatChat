"use client";

/**
 * Table sounds for 8-ball, synthesised on the fly with WebAudio.
 *
 * WHY SYNTHESIS AND NOT FILES: the app has no asset pipeline for games (the
 * design doc's "emoji identity, no assets" rule), and a pool table needs six
 * noises, not a soundtrack. Six short envelopes built from an oscillator and a
 * noise buffer cost about 2 KB and load instantly; six mp3s cost a fetch each
 * and a decode, on the first shot of a game someone is already waiting on.
 *
 * WHY LAZY: browsers refuse to start an AudioContext before a user gesture.
 * Every sound here is only ever reachable from a tap or a shot, so the context
 * is created on first use and resumed if the browser suspended it.
 *
 * The mute switch is persisted: sound is a preference, not a per-session mood.
 */

const STORE_KEY = "matchat:pool-sfx";

let ctx: AudioContext | null = null;
let noise: AudioBuffer | null = null;
let enabled = true;
let lastClick = 0;
const listeners = new Set<() => void>();

/**
 * React reads the switch through `useSyncExternalStore`, so a muted preference
 * in localStorage cannot disagree with the server's first paint: the server
 * snapshot is always "on", and the browser reconciles in the same commit
 * instead of hydrating a different icon than the one it was sent.
 */
export function subscribeSfx(onChange: () => void): () => void {
  listeners.add(onChange);
  return () => {
    listeners.delete(onChange);
  };
}
export function getSfxEnabled(): boolean {
  return enabled;
}
/** Always "on" during SSR — the server has no localStorage to consult. */
export function getSfxEnabledServer(): boolean {
  return true;
}

function loadPref(): void {
  if (typeof window === "undefined") return;
  try {
    const v = window.localStorage.getItem(STORE_KEY);
    if (v !== null) enabled = v === "1";
  } catch {
    /* private mode — keep the default */
  }
}
loadPref();

function ac(): AudioContext | null {
  if (typeof window === "undefined") return null;
  if (!ctx) {
    const Ctor =
      window.AudioContext ??
      (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!Ctor) return null;
    try {
      ctx = new Ctor();
    } catch {
      return null;
    }
  }
  if (ctx.state === "suspended") void ctx.resume();
  return ctx;
}

/** A one-second white-noise buffer, built once and reused by every transient. */
function noiseBuffer(c: AudioContext): AudioBuffer {
  if (noise) return noise;
  const len = Math.floor(c.sampleRate * 0.4);
  const buf = c.createBuffer(1, len, c.sampleRate);
  const data = buf.getChannelData(0);
  // A fixed-seed xorshift, not Math.random: the same table hiss everywhere.
  let s = 0x2f6e2b1;
  for (let i = 0; i < len; i++) {
    s ^= s << 13;
    s ^= s >>> 17;
    s ^= s << 5;
    s >>>= 0;
    data[i] = s / 0x7fffffff - 1;
  }
  noise = buf;
  return buf;
}

function tone(
  freq: number,
  dur: number,
  gain: number,
  type: OscillatorType = "sine",
  slideTo?: number
): void {
  const c = ac();
  if (!c) return;
  const t = c.currentTime;
  const osc = c.createOscillator();
  const g = c.createGain();
  osc.type = type;
  osc.frequency.setValueAtTime(freq, t);
  if (slideTo !== undefined) osc.frequency.exponentialRampToValueAtTime(Math.max(20, slideTo), t + dur);
  g.gain.setValueAtTime(0, t);
  g.gain.linearRampToValueAtTime(gain, t + 0.004);
  g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
  osc.connect(g).connect(c.destination);
  osc.start(t);
  osc.stop(t + dur + 0.02);
}

function burst(dur: number, gain: number, freq: number, q: number, type: BiquadFilterType = "bandpass"): void {
  const c = ac();
  if (!c) return;
  const t = c.currentTime;
  const src = c.createBufferSource();
  src.buffer = noiseBuffer(c);
  const filt = c.createBiquadFilter();
  filt.type = type;
  filt.frequency.setValueAtTime(freq, t);
  filt.Q.setValueAtTime(q, t);
  const g = c.createGain();
  g.gain.setValueAtTime(gain, t);
  g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
  src.connect(filt).connect(g).connect(c.destination);
  src.start(t);
  src.stop(t + dur + 0.02);
}

export const poolSfx = {
  get enabled(): boolean {
    return enabled;
  },
  /** Flip the switch. Returns the new state so the caller can paint the icon. */
  toggle(): boolean {
    enabled = !enabled;
    if (enabled) {
      // Audible confirmation that sound just came back on.
      poolSfx.place();
    }
    try {
      window.localStorage.setItem(STORE_KEY, enabled ? "1" : "0");
    } catch {
      /* ignore */
    }
    for (const l of [...listeners]) l();
    return enabled;
  },
  /** The stick striking the cue ball. Louder and lower with power. */
  cue(power: number): void {
    if (!enabled) return;
    const p = Math.min(1, Math.max(0, power));
    burst(0.05, 0.1 + p * 0.28, 900 + p * 900, 1.2);
    tone(150 - p * 40, 0.09, 0.06 + p * 0.12, "triangle", 70);
  },
  /** Ball on ball. Rate-limited: a break makes dozens of these at once. */
  click(v: number): void {
    if (!enabled) return;
    const now = (typeof performance !== "undefined" ? performance.now() : Date.now());
    if (now - lastClick < 22) return;
    lastClick = now;
    const s = Math.min(1, Math.max(0.06, v));
    burst(0.035, 0.05 + s * 0.22, 1800 + s * 2600, 2.4);
    tone(520 + s * 900, 0.05, 0.02 + s * 0.06, "square", 320);
  },
  /** A ball into a cushion — duller and lower than a ball on a ball. */
  rail(v: number): void {
    if (!enabled) return;
    const s = Math.min(1, Math.max(0.05, v));
    burst(0.07, 0.03 + s * 0.14, 340 + s * 260, 0.9, "lowpass");
  },
  /** A ball dropping: the throat of the pocket, then the shelf. */
  pocket(): void {
    if (!enabled) return;
    burst(0.1, 0.16, 420, 1.1, "lowpass");
    tone(300, 0.18, 0.09, "sine", 90);
  },
  /** The cue ball being set down by hand. */
  place(): void {
    if (!enabled) return;
    tone(660, 0.07, 0.06, "sine", 880);
  },
  /** A foul: two flat notes, unmistakably not a good sound. */
  foul(): void {
    if (!enabled) return;
    tone(220, 0.14, 0.08, "sawtooth", 180);
    window.setTimeout(() => tone(160, 0.2, 0.07, "sawtooth", 130), 110);
  },
  /** Won the game. */
  win(): void {
    if (!enabled) return;
    [523, 659, 784, 1047].forEach((f, i) =>
      window.setTimeout(() => tone(f, 0.22, 0.09, "triangle"), i * 95)
    );
  },
  /** Lost the game. */
  lose(): void {
    if (!enabled) return;
    [392, 330, 262].forEach((f, i) =>
      window.setTimeout(() => tone(f, 0.26, 0.08, "triangle"), i * 130)
    );
  },
};
