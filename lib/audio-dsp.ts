"use client";

import { useSyncExternalStore } from "react";

/**
 * Web Audio DSP & Playback Enhancements for MatChat Music 3.0:
 * - 10-band graphic equalizer (32Hz – 16kHz) + studio presets
 * - Vibe modes: Normal, Slowed + Reverb, Nightcore, Lo-Fi Tape, Wide Spatial
 * - Karaoke Vocal-Cancel Mode (Web Audio Mid/Side phase inversion + <140Hz bass preserve)
 * - Bass-reactive shader canvas themes ("off" | "aurora" | "cyber" | "pulse")
 * - Voice Lounge DJ Auto-Ducking envelope
 * - Real-time FFT frequency analyser (for canvas / bar visualizers)
 * - Smooth crossfade duration setting (0s – 12s)
 * - Smart Autoplay Radio toggle & Sleep Timer
 */

export const EQ_FREQUENCIES = [
  32, 64, 125, 250, 500, 1000, 2000, 4000, 8000, 16000,
] as const;

export type EqPresetId =
  | "flat"
  | "bass_boost"
  | "electronic"
  | "vocal"
  | "acoustic"
  | "late_night"
  | "custom";

export const EQ_PRESETS: Record<
  Exclude<EqPresetId, "custom">,
  { label: string; gains: readonly number[] }
> = {
  flat: { label: "Flat", gains: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
  bass_boost: { label: "Bass Boost", gains: [7, 6, 4.5, 2, 0, -0.5, 0, 1, 1.5, 1.5] },
  electronic: { label: "Electronic", gains: [5, 4.5, 1.5, -1, -1.5, 1, 2.5, 4, 4.5, 5] },
  vocal: { label: "Vocal Clarity", gains: [-2, -1.5, -0.5, 1.5, 4, 4.5, 3.5, 1.5, 0, -0.5] },
  acoustic: { label: "Acoustic", gains: [3, 2.5, 1.5, 0.5, 1, 1.5, 2.5, 3, 2.5, 1.5] },
  late_night: { label: "Late Night", gains: [3.5, 2.5, 1, 0, -1, -1.5, -1, 0.5, 1.5, 2] },
};

export type VibeMode =
  | "normal"
  | "slowed_reverb"
  | "nightcore"
  | "lofi"
  | "cinema";

export const VIBE_MODES: readonly {
  id: VibeMode;
  label: string;
  subtitle: string;
  rate: number;
  preservePitch: boolean;
}[] = [
  { id: "normal", label: "Studio Original", subtitle: "1.0x uncolored master", rate: 1, preservePitch: true },
  { id: "slowed_reverb", label: "Slowed + Reverb", subtitle: "0.85x tape pitch + lush hall", rate: 0.85, preservePitch: false },
  { id: "nightcore", label: "Nightcore", subtitle: "1.22x energetic pitch & tempo", rate: 1.22, preservePitch: false },
  { id: "lofi", label: "Lo-Fi Vinyl", subtitle: "Warm low-pass analog filter", rate: 0.96, preservePitch: false },
  { id: "cinema", label: "Wide Spatial", subtitle: "Deep sub + airy presence", rate: 1, preservePitch: true },
];

export type ShaderTheme = "off" | "aurora" | "cyber" | "pulse";

export type DspState = {
  eqPreset: EqPresetId;
  eqGains: number[];
  vibe: VibeMode;
  karaokeMode: boolean;
  shaderTheme: ShaderTheme;
  crossfadeSec: number;
  djAutomix: boolean;
  customSpeed: number;
  pitchSemitones: number;
  muffledQuizMode: boolean;
  autoplayRadio: boolean;
  broadcastProfileActivity: boolean;
  sleepTimerEndsAt: number | null;
  sleepStopAtTrackEnd: boolean;
};

const STORAGE_KEY = "matchat:music:dsp:v3";

let state: DspState = {
  eqPreset: "flat",
  eqGains: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
  vibe: "normal",
  karaokeMode: false,
  shaderTheme: "aurora",
  crossfadeSec: 0,
  djAutomix: false,
  customSpeed: 1,
  pitchSemitones: 0,
  muffledQuizMode: false,
  autoplayRadio: true,
  broadcastProfileActivity: true,
  sleepTimerEndsAt: null,
  sleepStopAtTrackEnd: false,
};

const SERVER_DSP_STATE: DspState = {
  eqPreset: "flat",
  eqGains: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
  vibe: "normal",
  karaokeMode: false,
  shaderTheme: "aurora",
  crossfadeSec: 0,
  djAutomix: false,
  customSpeed: 1,
  pitchSemitones: 0,
  muffledQuizMode: false,
  autoplayRadio: true,
  broadcastProfileActivity: true,
  sleepTimerEndsAt: null,
  sleepStopAtTrackEnd: false,
};

let hydrated = false;
const listeners = new Set<() => void>();

function emit() {
  state = { ...state, eqGains: [...state.eqGains] };
  for (const cb of listeners) cb();
}

function hydrate() {
  if (hydrated || typeof window === "undefined") return;
  hydrated = true;
  try {
    const raw =
      localStorage.getItem(STORAGE_KEY) ??
      localStorage.getItem("matchat:music:dsp:v2");
    if (!raw) return;
    const parsed = JSON.parse(raw) as Partial<DspState>;
    if (Array.isArray(parsed.eqGains) && parsed.eqGains.length === 10) {
      state.eqGains = parsed.eqGains.map((n) =>
        typeof n === "number" && Number.isFinite(n) ? Math.max(-12, Math.min(12, n)) : 0
      );
    }
    if (parsed.eqPreset && (parsed.eqPreset === "custom" || parsed.eqPreset in EQ_PRESETS)) {
      state.eqPreset = parsed.eqPreset;
    }
    if (parsed.vibe && VIBE_MODES.some((v) => v.id === parsed.vibe)) {
      state.vibe = parsed.vibe;
    }
    if (typeof parsed.karaokeMode === "boolean") {
      state.karaokeMode = parsed.karaokeMode;
    }
    if (
      parsed.shaderTheme === "off" ||
      parsed.shaderTheme === "aurora" ||
      parsed.shaderTheme === "cyber" ||
      parsed.shaderTheme === "pulse"
    ) {
      state.shaderTheme = parsed.shaderTheme;
    }
    if (typeof parsed.crossfadeSec === "number") {
      state.crossfadeSec = Math.max(0, Math.min(12, Math.round(parsed.crossfadeSec)));
    }
    if (typeof parsed.djAutomix === "boolean") {
      state.djAutomix = parsed.djAutomix;
    }
    if (typeof parsed.customSpeed === "number" && Number.isFinite(parsed.customSpeed)) {
      state.customSpeed = Math.max(0.5, Math.min(1.5, Number(parsed.customSpeed.toFixed(2))));
    }
    if (typeof parsed.pitchSemitones === "number" && Number.isFinite(parsed.pitchSemitones)) {
      state.pitchSemitones = Math.max(-6, Math.min(6, Math.round(parsed.pitchSemitones)));
    }
    if (typeof parsed.autoplayRadio === "boolean") {
      state.autoplayRadio = parsed.autoplayRadio;
    }
    if (typeof parsed.broadcastProfileActivity === "boolean") {
      state.broadcastProfileActivity = parsed.broadcastProfileActivity;
    }
  } catch {}
}

function persist() {
  if (typeof window === "undefined") return;
  try {
    localStorage.setItem(
      STORAGE_KEY,
      JSON.stringify({
        eqPreset: state.eqPreset,
        eqGains: state.eqGains,
        vibe: state.vibe,
        karaokeMode: state.karaokeMode,
        shaderTheme: state.shaderTheme,
        crossfadeSec: state.crossfadeSec,
        djAutomix: state.djAutomix,
        customSpeed: state.customSpeed,
        pitchSemitones: state.pitchSemitones,
        autoplayRadio: state.autoplayRadio,
        broadcastProfileActivity: state.broadcastProfileActivity,
      })
    );
  } catch {}
}

// ── Web Audio Graph ──────────────────────────────────────────────────────────

let audioCtx: AudioContext | null = null;
const connectedElements = new WeakSet<HTMLAudioElement>();
let eqNodes: BiquadFilterNode[] = [];
let lofiFilter: BiquadFilterNode | null = null;
let dryGain: GainNode | null = null;
let wetGain: GainNode | null = null;
let stereoBypassGain: GainNode | null = null;
let karaokeOutGain: GainNode | null = null;
let duckingGain: GainNode | null = null;
let convolver: ConvolverNode | null = null;
let masterGain: GainNode | null = null;
let analyser: AnalyserNode | null = null;
let currentBoundAudio: HTMLAudioElement | null = null;

function createSyntheticImpulse(ctx: AudioContext, seconds = 2.1, decay = 2.6): AudioBuffer {
  const rate = ctx.sampleRate;
  const length = Math.floor(rate * seconds);
  const impulse = ctx.createBuffer(2, length, rate);
  for (let ch = 0; ch < 2; ch++) {
    const channel = impulse.getChannelData(ch);
    for (let i = 0; i < length; i++) {
      const env = Math.pow(1 - i / length, decay);
      channel[i] = (Math.random() * 2 - 1) * env;
    }
  }
  return impulse;
}

function isSameOriginOrBlob(url: string): boolean {
  if (!url) return false;
  if (url.startsWith("blob:") || (url.startsWith("/") && !url.startsWith("//"))) {
    return true;
  }
  if (typeof window === "undefined") return false;
  try {
    const parsed = new URL(url, window.location.origin);
    return parsed.origin === window.location.origin;
  } catch {
    return false;
  }
}

export function applyElementPlaybackVibe(el: HTMLAudioElement | null): void {
  if (!el) return;
  hydrate();
  const spec = VIBE_MODES.find((v) => v.id === state.vibe) ?? VIBE_MODES[0]!;
  try {
    const elAny = el as HTMLAudioElement & {
      preservesPitch?: boolean;
      mozPreservesPitch?: boolean;
      webkitPreservesPitch?: boolean;
    };
    const hasPitchShift = state.pitchSemitones !== 0;
    const pitchRatio = hasPitchShift ? Math.pow(2, state.pitchSemitones / 12) : 1;
    const preserve = hasPitchShift ? false : state.vibe === "normal" ? true : spec.preservePitch;
    if ("preservesPitch" in elAny) elAny.preservesPitch = preserve;
    if ("mozPreservesPitch" in elAny) elAny.mozPreservesPitch = preserve;
    if ("webkitPreservesPitch" in elAny) elAny.webkitPreservesPitch = preserve;
    const effectiveRate = Math.max(0.35, Math.min(2.2, spec.rate * state.customSpeed * pitchRatio));
    el.playbackRate = effectiveRate;
  } catch {}
}

function syncAudioGraphParams() {
  if (!audioCtx) return;
  for (let i = 0; i < eqNodes.length; i++) {
    const node = eqNodes[i];
    const baseGain = state.eqGains[i] ?? 0;
    const cinemaBoost =
      state.vibe === "cinema"
        ? i <= 1
          ? 3.5
          : i >= 7
            ? 2.5
            : 0
        : 0;
    // Formant warmth compensation when shifting pitch
    const pitchWarmth =
      state.pitchSemitones > 0 && i <= 2
        ? state.pitchSemitones * 0.55
        : state.pitchSemitones < 0 && i >= 6
          ? Math.abs(state.pitchSemitones) * 0.5
          : 0;
    if (node) {
      node.gain.value = Math.max(-15, Math.min(15, baseGain + cinemaBoost + pitchWarmth));
    }
  }
  if (lofiFilter) {
    lofiFilter.frequency.value = state.muffledQuizMode
      ? 430
      : state.vibe === "lofi"
        ? 3100
        : 20000;
    lofiFilter.Q.value = state.muffledQuizMode ? 1.3 : state.vibe === "lofi" ? 0.9 : 0.5;
  }
  if (stereoBypassGain && karaokeOutGain) {
    stereoBypassGain.gain.value = state.karaokeMode ? 0 : 1;
    karaokeOutGain.gain.value = state.karaokeMode ? 1.15 : 0;
  }
  if (dryGain && wetGain) {
    if (state.vibe === "slowed_reverb") {
      dryGain.gain.value = 0.78;
      wetGain.gain.value = 0.42;
    } else if (state.vibe === "cinema") {
      dryGain.gain.value = 0.88;
      wetGain.gain.value = 0.2;
    } else {
      dryGain.gain.value = 1;
      wetGain.gain.value = state.karaokeMode ? 0.14 : 0;
    }
  }
}

export function bindAudioElementToDsp(el: HTMLAudioElement, url: string): void {
  currentBoundAudio = el;
  applyElementPlaybackVibe(el);

  if (!isSameOriginOrBlob(url)) return;
  if (typeof window === "undefined") return;

  try {
    const Ctor =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!Ctor) return;

    if (!audioCtx) {
      audioCtx = new Ctor();
      eqNodes = EQ_FREQUENCIES.map((freq, idx) => {
        const f = audioCtx!.createBiquadFilter();
        f.type = idx === 0 ? "lowshelf" : idx === EQ_FREQUENCIES.length - 1 ? "highshelf" : "peaking";
        f.frequency.value = freq;
        f.Q.value = 1.1;
        f.gain.value = 0;
        return f;
      });
      lofiFilter = audioCtx.createBiquadFilter();
      lofiFilter.type = "lowpass";
      lofiFilter.frequency.value = 20000;

      // Karaoke Mid/Side Vocal-Cancel Matrix (L - R side isolation + <140Hz sub-bass preserve)
      stereoBypassGain = audioCtx.createGain();
      karaokeOutGain = audioCtx.createGain();
      karaokeOutGain.gain.value = 0;

      const splitter = audioCtx.createChannelSplitter(2);
      const invertRight = audioCtx.createGain();
      invertRight.gain.value = -1;
      const sideSum = audioCtx.createGain();
      sideSum.gain.value = 0.85;

      const bassPreserve = audioCtx.createBiquadFilter();
      bassPreserve.type = "lowpass";
      bassPreserve.frequency.value = 140;
      const bassGain = audioCtx.createGain();
      bassGain.gain.value = 0.75;

      convolver = audioCtx.createConvolver();
      convolver.buffer = createSyntheticImpulse(audioCtx);

      dryGain = audioCtx.createGain();
      wetGain = audioCtx.createGain();
      duckingGain = audioCtx.createGain();
      duckingGain.gain.value = 1;
      masterGain = audioCtx.createGain();
      analyser = audioCtx.createAnalyser();
      analyser.fftSize = 128;
      analyser.smoothingTimeConstant = 0.78;

      for (let i = 0; i < eqNodes.length - 1; i++) {
        eqNodes[i]!.connect(eqNodes[i + 1]!);
      }
      const lastEq = eqNodes[eqNodes.length - 1]!;
      lastEq.connect(lofiFilter);

      // Normal stereo path
      lofiFilter.connect(stereoBypassGain);

      // Karaoke vocal-cancel path: (L - R) + low-end mono foundation
      lofiFilter.connect(splitter);
      splitter.connect(sideSum, 0);
      splitter.connect(invertRight, 1);
      invertRight.connect(sideSum);
      lofiFilter.connect(bassPreserve);
      bassPreserve.connect(bassGain);
      sideSum.connect(karaokeOutGain);
      bassGain.connect(karaokeOutGain);

      const postStage = audioCtx.createGain();
      stereoBypassGain.connect(postStage);
      karaokeOutGain.connect(postStage);

      postStage.connect(dryGain);
      postStage.connect(convolver);
      convolver.connect(wetGain);

      dryGain.connect(duckingGain);
      wetGain.connect(duckingGain);
      duckingGain.connect(masterGain);
      masterGain.connect(analyser);
      analyser.connect(audioCtx.destination);
    }

    if (audioCtx.state === "suspended") {
      void audioCtx.resume().catch(() => {});
    }

    if (!connectedElements.has(el) && eqNodes[0]) {
      const src = audioCtx.createMediaElementSource(el);
      src.connect(eqNodes[0]);
      connectedElements.add(el);
    }

    syncAudioGraphParams();
  } catch {
    // Graceful fallback to native HTMLAudioElement output
  }
}

export function resumeDspContext(): void {
  if (audioCtx && audioCtx.state === "suspended") {
    void audioCtx.resume().catch(() => {});
  }
}

/**
 * Smoothly duck background DJ music when someone in the Voice Lounge speaks.
 */
export function setVoiceDuckingGain(ducked: boolean): void {
  const target = ducked ? 0.28 : 1;
  if (duckingGain && audioCtx) {
    try {
      duckingGain.gain.setTargetAtTime(target, audioCtx.currentTime, 0.08);
    } catch {
      duckingGain.gain.value = target;
    }
  } else if (currentBoundAudio) {
    try {
      currentBoundAudio.volume = Math.max(0.1, Math.min(1, target));
    } catch {}
  }
}

export function sampleVisualizerBars(barCount = 28, isPlaying = false): number[] {
  const out = new Array<number>(barCount).fill(0.06);
  if (!isPlaying) return out;

  if (analyser && audioCtx && audioCtx.state === "running") {
    const bins = new Uint8Array(analyser.frequencyBinCount);
    analyser.getByteFrequencyData(bins);
    let maxVal = 0;
    for (let i = 0; i < bins.length; i++) {
      if ((bins[i] ?? 0) > maxVal) maxVal = bins[i] ?? 0;
    }
    if (maxVal > 4) {
      const usable = Math.max(barCount, Math.floor(bins.length * 0.78));
      for (let b = 0; b < barCount; b++) {
        const idx = Math.min(bins.length - 1, Math.floor((b / barCount) * usable));
        out[b] = Math.max(0.08, Math.min(1, (bins[idx] ?? 0) / 255));
      }
      return out;
    }
  }

  const t = (typeof performance !== "undefined" ? performance.now() : Date.now()) / 1000;
  for (let b = 0; b < barCount; b++) {
    const norm = b / barCount;
    const bassWeight = 1 - norm * 0.55;
    const wave =
      Math.sin(t * 6.2 + b * 0.55) * 0.32 +
      Math.sin(t * 11.4 - b * 0.9) * 0.22 +
      0.46;
    out[b] = Math.max(0.1, Math.min(0.95, wave * bassWeight));
  }
  return out;
}

// ── Public Controls ──────────────────────────────────────────────────────────

export function setEqPreset(preset: Exclude<EqPresetId, "custom">): void {
  hydrate();
  state.eqPreset = preset;
  state.eqGains = [...EQ_PRESETS[preset].gains];
  syncAudioGraphParams();
  persist();
  emit();
}

export function setEqBandGain(bandIndex: number, gainDb: number): void {
  hydrate();
  if (bandIndex < 0 || bandIndex >= 10) return;
  state.eqPreset = "custom";
  state.eqGains[bandIndex] = Math.max(-12, Math.min(12, Math.round(gainDb * 2) / 2));
  syncAudioGraphParams();
  persist();
  emit();
}

export function setVibeMode(vibe: VibeMode): void {
  hydrate();
  state.vibe = vibe;
  applyElementPlaybackVibe(currentBoundAudio);
  syncAudioGraphParams();
  persist();
  emit();
}

export function setKaraokeMode(enabled: boolean): void {
  hydrate();
  state.karaokeMode = enabled;
  syncAudioGraphParams();
  persist();
  emit();
}

export function setShaderTheme(theme: ShaderTheme): void {
  hydrate();
  state.shaderTheme = theme;
  persist();
  emit();
}

export function setCrossfadeSec(sec: number): void {
  hydrate();
  state.crossfadeSec = Math.max(0, Math.min(12, Math.round(sec)));
  persist();
  emit();
}

export function setCrossfadeRamp(gain: number): void {
  if (masterGain && audioCtx) {
    masterGain.gain.value = Math.max(0, Math.min(1, gain));
  }
  if (state.djAutomix && lofiFilter && audioCtx && !state.muffledQuizMode && state.vibe !== "lofi") {
    // Gentle DJ low-pass filter sweep during crossfade transitions
    const clamped = Math.max(0.15, Math.min(1, gain));
    lofiFilter.frequency.value = clamped >= 0.98 ? 20000 : Math.round(900 + clamped * 18000);
  }
}

export function setDjAutomix(enabled: boolean): void {
  hydrate();
  state.djAutomix = enabled;
  if (enabled && state.crossfadeSec < 4) {
    state.crossfadeSec = 5;
  }
  syncAudioGraphParams();
  persist();
  emit();
}

export function setCustomSpeed(speed: number): void {
  hydrate();
  state.customSpeed = Math.max(0.5, Math.min(1.5, Number(speed.toFixed(2))));
  applyElementPlaybackVibe(currentBoundAudio);
  persist();
  emit();
}

export function setPitchSemitones(semitones: number): void {
  hydrate();
  state.pitchSemitones = Math.max(-6, Math.min(6, Math.round(semitones)));
  applyElementPlaybackVibe(currentBoundAudio);
  syncAudioGraphParams();
  persist();
  emit();
}

export function setMuffledQuizMode(active: boolean): void {
  hydrate();
  state.muffledQuizMode = active;
  syncAudioGraphParams();
  emit();
}

export function setAutoplayRadio(enabled: boolean): void {
  hydrate();
  state.autoplayRadio = enabled;
  persist();
  emit();
}

export function setBroadcastProfileActivity(enabled: boolean): void {
  hydrate();
  state.broadcastProfileActivity = enabled;
  persist();
  emit();
  if (!enabled && typeof window !== "undefined") {
    void fetch("/api/music/profile-listening", { method: "DELETE" }).catch(() => {});
  }
}

let sleepInterval: ReturnType<typeof setInterval> | null = null;
let onSleepExpireCallback: (() => void) | null = null;

export function registerSleepExpireHandler(cb: () => void): void {
  onSleepExpireCallback = cb;
}

export function setSleepTimer(minutes: number | "track_end" | null): void {
  hydrate();
  if (sleepInterval) {
    clearInterval(sleepInterval);
    sleepInterval = null;
  }
  setCrossfadeRamp(1);

  if (minutes === null) {
    state.sleepTimerEndsAt = null;
    state.sleepStopAtTrackEnd = false;
    emit();
    return;
  }

  if (minutes === "track_end") {
    state.sleepTimerEndsAt = null;
    state.sleepStopAtTrackEnd = true;
    emit();
    return;
  }

  state.sleepStopAtTrackEnd = false;
  state.sleepTimerEndsAt = Date.now() + minutes * 60_000;
  emit();

  sleepInterval = setInterval(() => {
    if (!state.sleepTimerEndsAt) return;
    const remainingMs = state.sleepTimerEndsAt - Date.now();
    if (remainingMs <= 4_000 && remainingMs > 0) {
      setCrossfadeRamp(remainingMs / 4_000);
    }
    if (remainingMs <= 0) {
      if (sleepInterval) clearInterval(sleepInterval);
      sleepInterval = null;
      state.sleepTimerEndsAt = null;
      setCrossfadeRamp(1);
      emit();
      onSleepExpireCallback?.();
    }
  }, 500);
}

export function consumeStopAtTrackEnd(): boolean {
  if (!state.sleepStopAtTrackEnd) return false;
  state.sleepStopAtTrackEnd = false;
  emit();
  return true;
}

export function getDspState(): DspState {
  hydrate();
  return state;
}

function subscribe(cb: () => void): () => void {
  listeners.add(cb);
  return () => {
    listeners.delete(cb);
  };
}

export function useDspState(): DspState {
  return useSyncExternalStore(subscribe, getDspState, () => SERVER_DSP_STATE);
}
