"use client";
import { useSyncExternalStore } from "react";
import {
  bindAudioElementToDsp,
  consumeStopAtTrackEnd,
  getDspState,
  registerSleepExpireHandler,
  resumeDspContext,
  setCrossfadeRamp,
} from "@/lib/audio-dsp";
import { isTrackCachedOffline, resolveOfflineBlobUrl } from "@/lib/music/offline-cache";

/**
 * ONE global playback engine for the whole tab.
 *
 * Upgraded for v2:
 *  - preload="auto" to buffer far ahead (never stops)
 *  - adaptive quality 320 → 120 kbps based on network + stalls
 *  - next-track prefetch (audio element + fetch cache)
 *  - buffer-ahead monitoring (45s)
 */

export type MusicProvider = "itunes" | "archive" | "jamendo" | "matchat";

export type MusicTrack = {
  provider: MusicProvider;
  trackId: string;
  title: string;
  artist: string;
  album?: string;
  artworkUrl?: string;
  previewUrl?: string;
  durationMs?: number;
  sourceUrl?: string;
  license?: string;
  attribution?: string;
  bpm?: number;
  musicalKey?: string;
  mood?: string;
  canvasUrl?: string;
  chorusStartMs?: number;
  waveformPeaks?: number[];
  clipStartMs?: number;
  clipStopAtMs?: number;
};

export type PlayerStatus = "idle" | "loading" | "playing" | "paused" | "error";
export type RepeatMode = "off" | "all" | "one";
export type PlayerSource = "chat" | "library" | "search" | "queue" | "resume" | null;
export type ExclusiveKind = "voice" | "recording" | "media";
export type AudioQuality = "auto" | "high" | "medium" | "low";

export type PlayerState = {
  status: PlayerStatus;
  current: MusicTrack | null;
  queueIndex: number;
  queueLength: number;
  source: PlayerSource;
  error: string | null;
  canResume: boolean;
  /** What the resume offer points at — the chip names it instead of saying "a track". */
  resumeTrack: Pick<MusicTrack, "trackId" | "title" | "artist" | "artworkUrl"> | null;
  /** Where it stopped, so the chip can say how far in you were. */
  resumeAtMs: number;
  shuffle: boolean;
  repeat: RepeatMode;
  quality: AudioQuality;
  resolvedQuality: AudioQuality;
  volume: number;
  buffering: boolean;
  bufferedAheadSec: number;
};

export type PlayerPosition = {
  positionMs: number;
  durationMs: number;
};

const RESUME_KEY = "matchat:player:resume";
const RESUME_MAX_AGE_MS = 24 * 60 * 60 * 1000;
const MODES_KEY = "matchat:player:modes";
const QUALITY_KEY = "matchat:player:quality";
const VOLUME_KEY = "matchat:player:volume";
const QUEUE_PERSIST_MAX = 200;

type ResumeBlob = {
  ref: MusicTrack;
  positionMs: number;
  at: number;
  source: PlayerSource;
  queue?: MusicTrack[];
  queueIndex?: number;
};

type CoarseListener = () => void;
type PositionListener = () => void;

let audio: HTMLAudioElement | null = null;
let prefetchAudio: HTMLAudioElement | null = null;
let outgoingAudio: HTMLAudioElement | null = null;
let transitionTimer: ReturnType<typeof setInterval> | null = null;
let transitionStarting = false;
let prefetchUrl: string | null = null;
let status: PlayerStatus = "idle";
let current: MusicTrack | null = null;
let queue: MusicTrack[] = [];
let queueIndex = -1;
let source: PlayerSource = null;
let error: string | null = null;
let positionMs = 0;
let durationMs = 0;
let playGeneration = 0;
let loadedTrack: MusicTrack | null = null;
let sourceGeneration = 0;

let currentQuality: AudioQuality = "auto";
let resolvedQuality: AudioQuality = "high";
let volume = 1;
let lastAudibleVolume = 1;
let volumeHydrated = false;
let buffering = false;
let bufferedAheadSec = 0;
let stallCount = 0;
let lastStallAt = 0;
let lastQualityDowngradeAt = 0;
let bufferCheckTimer: ReturnType<typeof setInterval> | null = null;

const STALL_WINDOW_MS = 30_000;
const STALL_THRESHOLD = 2;
const BUFFER_AHEAD_SEC = 45;
const PREFETCH_THRESHOLD = 0.5;
const QUALITY_DOWNGRADE_COOLDOWN = 15_000;

const exclusives = new Set<ExclusiveKind>();
let pausedForExclusive: MusicTrack | null = null;
let pausedForExclusivePos = 0;
let resumeOffer: ResumeBlob | null = null;

let shuffle = false;
let repeat: RepeatMode = "off";
let shuffleOrder: { provider: MusicProvider; trackId: string }[] = [];

const coarseListeners = new Set<CoarseListener>();
const positionListeners = new Set<PositionListener>();

let lastPositionEmit = 0;
const POSITION_HZ_MS = 250;

let coarseSnapshot: PlayerState = {
  status: "idle",
  current: null,
  queueIndex: -1,
  queueLength: 0,
  source: null,
  error: null,
  canResume: false,
  resumeTrack: null,
  resumeAtMs: 0,
  shuffle: false,
  repeat: "off",
  quality: "auto",
  resolvedQuality: "high",
  volume: 1,
  buffering: false,
  bufferedAheadSec: 0,
};
let positionSnapshot: PlayerPosition = { positionMs: 0, durationMs: 0 };

function rebuildCoarse(): PlayerState {
  hydrateModes();
  hydrateQuality();
  return {
    status,
    current,
    queueIndex,
    queueLength: queue.length,
    source,
    error,
    canResume: !!resumeOffer && !current,
    resumeTrack:
      resumeOffer && !current
        ? {
            trackId: resumeOffer.ref.trackId,
            title: resumeOffer.ref.title ?? "Last track",
            artist: resumeOffer.ref.artist ?? "",
            artworkUrl: resumeOffer.ref.artworkUrl,
          }
        : null,
    resumeAtMs: resumeOffer && !current ? (resumeOffer.positionMs ?? 0) : 0,
    shuffle,
    repeat,
    quality: currentQuality,
    resolvedQuality,
    volume,
    buffering,
    bufferedAheadSec,
  };
}

function emitCoarse() {
  coarseSnapshot = rebuildCoarse();
  for (const l of coarseListeners) l();
}

function emitPosition(force = false) {
  const now = typeof performance !== "undefined" ? performance.now() : Date.now();
  if (!force && now - lastPositionEmit < POSITION_HZ_MS) return;
  lastPositionEmit = now;
  if (
    positionSnapshot.positionMs === positionMs &&
    positionSnapshot.durationMs === durationMs
  ) {
    return;
  }
  positionSnapshot = { positionMs, durationMs };
  for (const l of positionListeners) l();
}

function setStatus(next: PlayerStatus, err: string | null = null) {
  if (status === next && error === err) return;
  status = next;
  error = err;
  emitCoarse();
}

function setCurrent(track: MusicTrack | null, src: PlayerSource) {
  current = track;
  source = src;
  emitCoarse();
}

function setBuffering(next: boolean, aheadSec: number) {
  if (buffering === next && Math.abs(bufferedAheadSec - aheadSec) < 0.5) return;
  buffering = next;
  bufferedAheadSec = aheadSec;
  emitCoarse();
}

/* ── Quality & Network ─────────────────────────────────────────────── */

function hydrateQuality() {
  if (typeof window === "undefined") return;
  try {
    const raw = localStorage.getItem(QUALITY_KEY);
    if (raw === "high" || raw === "medium" || raw === "low" || raw === "auto") {
      currentQuality = raw;
    }
  } catch {}
}

function persistQuality() {
  if (typeof window === "undefined") return;
  try {
    localStorage.setItem(QUALITY_KEY, currentQuality);
  } catch {}
}

function hydrateVolume() {
  if (volumeHydrated || typeof window === "undefined") return;
  volumeHydrated = true;
  try {
    const raw = localStorage.getItem(VOLUME_KEY);
    if (raw != null) {
      const v = Number(raw);
      if (Number.isFinite(v) && v >= 0 && v <= 1) {
        volume = v;
        if (v > 0) lastAudibleVolume = v;
      }
    }
  } catch {}
}

function persistVolume() {
  if (typeof window === "undefined") return;
  try {
    localStorage.setItem(VOLUME_KEY, String(volume));
  } catch {}
}

function detectNetworkQuality(): AudioQuality {
  if (typeof navigator === "undefined") return "high";
  try {
    const conn = (navigator as unknown as { connection?: { effectiveType?: string; downlink?: number; saveData?: boolean } }).connection;
    if (!conn) return "high";
    if (conn.saveData) return "low";
    const downlink = conn.downlink ?? 10;
    const eff = conn.effectiveType ?? "4g";
    if (eff === "slow-2g" || eff === "2g" || downlink < 0.8) return "low";
    if (eff === "3g" || downlink < 2.5) return "medium";
    return "high";
  } catch {
    return "high";
  }
}

function withQualityParam(url: string, q: AudioQuality): string {
  if (!url) return url;
  // Don't add quality to external CDNs (iTunes etc) — only our own /api/music/files
  if (!url.includes("/api/music/files") && !url.includes("/api/files")) return url;
  try {
    const u = new URL(url, typeof window !== "undefined" ? window.location.origin : "http://localhost");
    if (q !== "high") {
      u.searchParams.set("quality", q === "auto" ? resolvedQuality : q);
    } else {
      // high quality = no param (original file)
      u.searchParams.delete("quality");
    }
    // aggressive buffering hint for server
    u.searchParams.set("buffer", "aggressive");
    return u.pathname + (u.search ? u.search : "") + (u.hash ? u.hash : "");
  } catch {
    const sep = url.includes("?") ? "&" : "?";
    if (q !== "high") return `${url}${sep}quality=${q}&buffer=aggressive`;
    return url;
  }
}

function handleStall() {
  const now = Date.now();
  if (now - lastStallAt > STALL_WINDOW_MS) {
    stallCount = 0;
  }
  lastStallAt = now;
  stallCount += 1;

  if (stallCount >= STALL_THRESHOLD && currentQuality === "auto") {
    if (now - lastQualityDowngradeAt < QUALITY_DOWNGRADE_COOLDOWN) return;
    // downgrade: high -> medium -> low
    if (resolvedQuality === "high") {
      resolvedQuality = "medium";
      lastQualityDowngradeAt = now;
      attemptQualitySwitch("medium");
    } else if (resolvedQuality === "medium") {
      resolvedQuality = "low";
      lastQualityDowngradeAt = now;
      attemptQualitySwitch("low");
    }
  }
}

function attemptQualitySwitch(newQ: AudioQuality) {
  if (!current || !audio) return;
  // Only switch if we have a local file (matchat) — external providers don't support quality
  if (current.provider !== "matchat") return;
  const curUrl = audio.src;
  if (!curUrl) return;
  const newUrl = withQualityParam(playbackUrl(current) ?? curUrl, newQ);
  if (newUrl === curUrl) return;
  const wasPlaying = status === "playing" || status === "loading";
  const pos = audio.currentTime;
  try {
    audio.src = newUrl;
    audio.load();
    audio.currentTime = pos;
    if (wasPlaying) {
      void audio.play().catch(() => {});
    }
    resolvedQuality = newQ;
    emitCoarse();
  } catch {
    /* ignore */
  }
}

function resetStallTracking() {
  stallCount = 0;
  lastStallAt = 0;
}

function getBufferedAheadSec(el: HTMLAudioElement): number {
  try {
    const cur = el.currentTime || 0;
    const buf = el.buffered;
    if (!buf || buf.length === 0) return 0;
    // find range containing currentTime or next
    for (let i = 0; i < buf.length; i++) {
      const start = buf.start(i);
      const end = buf.end(i);
      if (cur >= start && cur <= end) {
        return Math.max(0, end - cur);
      }
      if (start > cur) {
        // gap, but we have future buffer
        return Math.max(0, end - cur);
      }
    }
    return 0;
  } catch {
    return 0;
  }
}

function startBufferMonitor() {
  if (bufferCheckTimer) clearInterval(bufferCheckTimer);
  bufferCheckTimer = setInterval(() => {
    if (!audio || status !== "playing") return;
    const ahead = getBufferedAheadSec(audio);
    // Buffered ranges can be empty even while audio is playing normally.
    // Only actual waiting events should label playback as buffering.
    setBuffering(false, ahead);

    // If buffer is low, try to ensure we keep loading
    if (ahead < 10) {
      // hint browser to keep fetching
      try {
        if (audio.preload !== "auto") audio.preload = "auto";
      } catch {}
    }

    // Prefetch next track when we're past threshold
    const dur = audio.duration;
    if (Number.isFinite(dur) && dur > 0) {
      const progress = (audio.currentTime || 0) / dur;
      if (progress > PREFETCH_THRESHOLD) {
        prefetchNext();
      }
    }
  }, 1000);
}

function stopBufferMonitor() {
  if (bufferCheckTimer) {
    clearInterval(bufferCheckTimer);
    bufferCheckTimer = null;
  }
}

function prefetchNext() {
  if (queue.length === 0 || queueIndex < 0) return;
  const nextIdx = nextIndexAfter(queueIndex);
  if (nextIdx === null) return;
  const nextTrack = queue[nextIdx];
  if (!nextTrack) return;
  const rawUrl = playbackUrl(nextTrack);
  if (!rawUrl) return;
  const url = withQualityParam(rawUrl, resolvedQuality);
  if (prefetchUrl === url) return;
  prefetchUrl = url;

  // Prefetch via audio element
  try {
    if (!prefetchAudio) {
      prefetchAudio = new Audio();
      prefetchAudio.preload = "auto";
      prefetchAudio.volume = 0;
      prefetchAudio.muted = true;
    }
    if (prefetchAudio.src !== url) {
      prefetchAudio.src = url;
      prefetchAudio.load();
    }
  } catch {}


}

function clearPrefetch() {
  prefetchUrl = null;
  if (prefetchAudio) {
    try {
      prefetchAudio.pause();
      prefetchAudio.removeAttribute("src");
      prefetchAudio.load();
    } catch {}
  }
  if (typeof document !== "undefined") {
    try {
      document.querySelectorAll("link[data-prefetch]").forEach((el) => el.remove());
    } catch {}
  }
}

function cancelTransition(): void {
  if (transitionTimer) clearInterval(transitionTimer);
  transitionTimer = null;
  if (outgoingAudio) { outgoingAudio.pause(); outgoingAudio = null; }
  transitionStarting = false;
  if (audio) audio.volume = volume;
}

/** Overlap the next queued track; the outgoing element remains alive until the
 * incoming one actually starts, so a slow load does not cut the first short. */
async function transitionTo(index: number, seconds: number): Promise<void> {
  if (!audio || transitionStarting || outgoingAudio) return;
  const old = audio;
  transitionStarting = true;
  outgoingAudio = old;
  audio = null;
  const incoming = getAudio();
  audio = incoming;
  incoming.volume = 0;
  await playAt(index);
  if (audio !== incoming || outgoingAudio !== old || incoming.paused || status !== "playing") {
    if (outgoingAudio === old) { old.pause(); outgoingAudio = null; }
    transitionStarting = false;
    return;
  }
  const started = Date.now();
  const duration = Math.max(100, seconds * 1000);
  transitionTimer = setInterval(() => {
    if (audio !== incoming || outgoingAudio !== old || incoming.paused) { cancelTransition(); return; }
    const fraction = Math.min(1, (Date.now() - started) / duration);
    incoming.volume = volume * fraction;
    old.volume = volume * (1 - fraction);
    if (fraction >= 1 || old.ended) cancelTransition();
  }, 50);
  transitionStarting = false;
}

function getAudio(): HTMLAudioElement {
  if (audio) return audio;
  if (typeof window === "undefined" || typeof Audio === "undefined") {
    const stub = {
      src: "",
      currentTime: 0,
      duration: NaN,
      paused: true,
      volume: 1,
      buffered: { length: 0 } as unknown as TimeRanges,
      preload: "auto" as const,
      play: () => Promise.resolve(),
      pause: () => {},
      load: () => {},
      addEventListener: () => {},
      removeEventListener: () => {},
    } as unknown as HTMLAudioElement;
    audio = stub;
    return stub;
  }
  const el = new Audio();
  el.preload = "auto";
  el.volume = volume;
  el.setAttribute("playsinline", "true");
  el.setAttribute("webkit-playsinline", "true");
  try {
    (el as HTMLAudioElement & { playsInline?: boolean }).playsInline = true;
  } catch {}

  el.addEventListener("loadstart", () => {
    if (audio !== el) return;
    if (status !== "playing" && status !== "loading") return;
    setStatus("loading");
    setBuffering(true, 0);
  });
  el.addEventListener("playing", () => {
    if (audio !== el || !current || el.paused || status === "paused") return;
    setStatus("playing");
    setBuffering(false, getBufferedAheadSec(el));
    writeMediaPosition();
    resetStallTracking();
    startBufferMonitor();
  });
  el.addEventListener("pause", () => {
    if (audio !== el || !el.paused) return;
    if (status === "playing" || status === "loading") {
      if (el.ended) return;
      setStatus("paused");
      setBuffering(false, getBufferedAheadSec(el));
      persistResume();
      stopBufferMonitor();
    }
  });
  el.addEventListener("ended", () => {
    if (audio !== el) return;
    positionMs = 0;
    emitPosition(true);
    stopBufferMonitor();
    clearPrefetch();
    setCrossfadeRamp(1);
    if (consumeStopAtTrackEnd()) {
      setStatus("paused");
      persistResume();
      return;
    }
    const inQueue =
      !!current &&
      queueIndex >= 0 &&
      queueIndex < queue.length &&
      sameRef(current, queue[queueIndex]);
    if (inQueue && repeat === "one") {
      void playAt(queueIndex);
      return;
    }
    if (inQueue) {
      const following = nextIndexAfter(queueIndex);
      if (following !== null) {
        void playAt(following);
        return;
      }
    }
    // Smart Autoplay Radio when queue finishes naturally
    if (
      repeat === "off" &&
      current &&
      !isVoiceMessageTrack(current) &&
      getDspState().autoplayRadio &&
      typeof window !== "undefined"
    ) {
      const seedTrack = current;
      const excludeIds = queue
        .filter((t) => t.provider === "matchat")
        .map((t) => t.trackId)
        .slice(-50)
        .join(",");
      void fetch(
        `/api/music/artists?radio=1&artist=${encodeURIComponent(seedTrack.artist)}&exclude=${encodeURIComponent(excludeIds)}`
      )
        .then((r) => (r.ok ? r.json() : null))
        .then((data: { tracks?: MusicTrack[] } | null) => {
          const nextTracks = data?.tracks ?? [];
          if (nextTracks.length > 0 && sameRef(current, seedTrack)) {
            const startIdx = queue.length;
            queue = [...queue, ...nextTracks];
            if (shuffle) reshuffleOrder();
            emitCoarse();
            void playAt(startIdx);
          } else if (sameRef(current, seedTrack)) {
            setStatus("paused");
            clearResume();
            clearMediaSession();
          }
        })
        .catch(() => {
          setStatus("paused");
          clearResume();
          clearMediaSession();
        });
      return;
    }
    setStatus("paused");
    clearResume();
    clearMediaSession();
  });
  el.addEventListener("error", () => {
    if (audio !== el) return;
    let msg = "Couldn't play this track";
    try {
      const code = el.error?.code;
      if (code === 2) msg = "Network error — check your connection";
      else if (code === 3) msg = "This device can't decode that audio";
      else if (code === 4) msg = "Audio format not supported here";
    } catch {}
    setStatus("error", msg);
    setBuffering(false, 0);
    stopBufferMonitor();
  });
  el.addEventListener("waiting", () => {
    if (audio !== el) return;
    if (status === "playing") {
      setStatus("loading");
      setBuffering(true, getBufferedAheadSec(el));
    }
    handleStall();
  });
  el.addEventListener("stalled", () => {
    if (audio !== el) return;
    // A stalled fetch does not imply playback has stopped: buffered audio may
    // still be playing. Waiting is the event that signals an actual pause.
    if (status === "loading") handleStall();
  });
  el.addEventListener("canplay", () => {
    if (audio !== el) return;
    setBuffering(false, getBufferedAheadSec(el));
  });
  el.addEventListener("canplaythrough", () => {
    if (audio !== el) return;
    setBuffering(false, getBufferedAheadSec(el));
    // buffer enough that playback never stops
    if (getBufferedAheadSec(el) < BUFFER_AHEAD_SEC) {
      // keep loading, browser will continue
    }
  });
  el.addEventListener("progress", () => {
    if (audio !== el) return;
    setBuffering(status === "loading", getBufferedAheadSec(el));
  });
  el.addEventListener("timeupdate", () => {
    if (audio !== el) return;
    positionMs = Math.max(0, (el.currentTime || 0) * 1000);
    const d = el.duration;
    if (Number.isFinite(d) && d > 0) durationMs = d * 1000;

    // Snippet / Hook Card auto-stop boundary
    if (
      current?.clipStopAtMs &&
      current.clipStopAtMs > 0 &&
      positionMs >= current.clipStopAtMs &&
      status === "playing"
    ) {
      current = { ...current, clipStopAtMs: undefined };
      pause();
      return;
    }

    const dsp = getDspState();
    const remaining = durationMs - positionMs;
    // A buffered next item can be handed off just before the boundary even
    // when crossfade is off. Network and browser buffering can still introduce
    // a gap; never skip a tail when the next item has not been prefetched.
    const candidateIndex = repeat === "one" ? queueIndex : nextIndexAfter(queueIndex);
    const candidate = candidateIndex === null ? null : queue[candidateIndex];
    const candidateUrl = candidate ? playbackUrl(candidate) : null;
    const gaplessReady = dsp.crossfadeSec === 0 && prefetchAudio && prefetchAudio.readyState >= 3 &&
      candidateUrl && prefetchUrl === withQualityParam(candidateUrl, resolvedQuality);
    const transitionMs = dsp.crossfadeSec > 0 ? dsp.crossfadeSec * 1000 : gaplessReady ? 120 : 0;
    if (transitionMs && !dsp.sleepTimerEndsAt && !dsp.sleepStopAtTrackEnd &&
        !current?.clipStopAtMs && status === "playing" && remaining > 0 &&
        remaining <= transitionMs && durationMs > transitionMs * 2) {
      if (candidateIndex !== null && candidateIndex >= 0 && current && queue[queueIndex] && sameRef(current, queue[queueIndex])) {
        void transitionTo(candidateIndex, remaining / 1000);
      }
    }
    emitPosition();
    writeMediaPosition();
    // update buffered ahead
    const ahead = getBufferedAheadSec(el);
    if (Math.abs(ahead - bufferedAheadSec) > 1) {
      setBuffering(status === "loading", ahead);
    }
  });
  el.addEventListener("durationchange", () => {
    if (audio !== el) return;
    const d = el.duration;
    if (Number.isFinite(d) && d > 0) {
      durationMs = d * 1000;
      emitPosition(true);
      writeMediaPosition();
    }
  });
  el.addEventListener("seeked", () => {
    if (audio !== el) return;
    positionMs = Math.max(0, (el.currentTime || 0) * 1000);
    emitPosition(true);
    writeMediaPosition();
    persistResume();
    setBuffering(false, getBufferedAheadSec(el));
  });

  audio = el;

  // Listen to network changes for auto quality
  if (typeof navigator !== "undefined" && typeof window !== "undefined") {
    try {
      const conn = (navigator as unknown as { connection?: EventTarget }).connection;
      conn?.addEventListener?.("change", () => {
        if (currentQuality === "auto" && status === "playing") {
          const newQ = detectNetworkQuality();
          if (newQ !== resolvedQuality && newQ !== "high") {
            // only downgrade automatically, upgrade on next track
            const wasHigh = resolvedQuality === "high";
            resolvedQuality = newQ;
            if (newQ === "low" || (newQ === "medium" && wasHigh)) {
              // downgrade if we are stalling
              if (stallCount > 0) attemptQualitySwitch(newQ);
            }
            emitCoarse();
          }
        }
      });
    } catch {}
  }

  return el;
}

function playbackUrl(track: MusicTrack): string | null {
  const full = track.sourceUrl?.trim();
  if (full) return full;
  const preview = track.previewUrl?.trim();
  if (preview) return preview;
  return null;
}

function sameRef(a: MusicTrack | null, b: MusicTrack | null): boolean {
  if (!a || !b) return false;
  return a.provider === b.provider && a.trackId === b.trackId;
}

function sanitizeText(value: string | undefined, max: number): string {
  if (!value) return "";
  return value.replace(/[\u0000-\u001F\u007F]/g, " ").trim().slice(0, max);
}

function writeMediaSession(track: MusicTrack) {
  if (typeof navigator === "undefined" || !("mediaSession" in navigator)) return;
  try {
    const artwork = track.artworkUrl
      ? [{ src: track.artworkUrl, sizes: "600x600", type: "image/jpeg" }]
      : [];
    navigator.mediaSession.metadata = new MediaMetadata({
      title: sanitizeText(track.title, 200) || "Unknown title",
      artist: sanitizeText(track.artist, 200) || "Unknown artist",
      album: sanitizeText(track.album, 200) || undefined,
      artwork,
    });
    navigator.mediaSession.setActionHandler("play", () => {
      void resume();
    });
    navigator.mediaSession.setActionHandler("pause", () => {
      pause();
    });
    navigator.mediaSession.setActionHandler("previoustrack", () => {
      void prev();
    });
    navigator.mediaSession.setActionHandler("nexttrack", () => {
      void next();
    });
    navigator.mediaSession.setActionHandler("stop", () => {
      stop();
    });
    try {
      navigator.mediaSession.setActionHandler("seekto", (details) => {
        if (typeof details.seekTime === "number") seek(details.seekTime * 1000);
      });
      navigator.mediaSession.setActionHandler("seekbackward", (details) => {
        const off = (details.seekOffset ?? 10) * 1000;
        seek(Math.max(0, positionMs - off));
      });
      navigator.mediaSession.setActionHandler("seekforward", (details) => {
        const off = (details.seekOffset ?? 10) * 1000;
        seek(positionMs + off);
      });
    } catch {}
    writeMediaPosition();
  } catch {}
}

function writeMediaPosition() {
  if (typeof navigator === "undefined" || !("mediaSession" in navigator)) return;
  if (!current || !Number.isFinite(durationMs) || durationMs <= 0) return;
  try {
    navigator.mediaSession.setPositionState({
      duration: durationMs / 1000,
      playbackRate: 1,
      position: Math.min(durationMs, Math.max(0, positionMs)) / 1000,
    });
  } catch {}
  try {
    navigator.mediaSession.playbackState =
      status === "playing" ? "playing" : status === "paused" || status === "idle" ? "paused" : "none";
  } catch {}
}

function clearMediaSession() {
  if (typeof navigator === "undefined" || !("mediaSession" in navigator)) return;
  try {
    navigator.mediaSession.metadata = null;
    navigator.mediaSession.setActionHandler("play", null);
    navigator.mediaSession.setActionHandler("pause", null);
    navigator.mediaSession.setActionHandler("previoustrack", null);
    navigator.mediaSession.setActionHandler("nexttrack", null);
    navigator.mediaSession.setActionHandler("stop", null);
    try {
      navigator.mediaSession.setActionHandler("seekto", null);
      navigator.mediaSession.setActionHandler("seekbackward", null);
      navigator.mediaSession.setActionHandler("seekforward", null);
    } catch {}
    try {
      navigator.mediaSession.playbackState = "none";
    } catch {}
  } catch {}
}

let modesHydrated = false;

function hydrateModes() {
  if (modesHydrated || typeof window === "undefined") return;
  modesHydrated = true;
  try {
    const raw = localStorage.getItem(MODES_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as { shuffle?: unknown; repeat?: unknown };
      if (typeof parsed?.shuffle === "boolean") shuffle = parsed.shuffle;
      if (parsed?.repeat === "off" || parsed?.repeat === "all" || parsed?.repeat === "one") {
        repeat = parsed.repeat;
      }
    }
  } catch {}
  if (shuffle) reshuffleOrder();
}

function persistModes() {
  if (typeof window === "undefined") return;
  try {
    localStorage.setItem(MODES_KEY, JSON.stringify({ shuffle, repeat }));
  } catch {}
}

function reshuffleOrder() {
  const keys = queue.map((t) => ({ provider: t.provider, trackId: t.trackId }));
  for (let i = keys.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    const tmp = keys[i];
    keys[i] = keys[j];
    keys[j] = tmp;
  }
  if (current) {
    const at = keys.findIndex((k) => k.provider === current!.provider && k.trackId === current!.trackId);
    if (at > 0) {
      const tmp = keys[0];
      keys[0] = keys[at];
      keys[at] = tmp;
    }
  }
  shuffleOrder = keys;
}

function indexOfKey(key: { provider: MusicProvider; trackId: string }): number {
  return queue.findIndex((t) => t.provider === key.provider && t.trackId === key.trackId);
}

function firstIndex(): number {
  if (shuffle) {
    for (const k of shuffleOrder) {
      const idx = indexOfKey(k);
      if (idx >= 0) return idx;
    }
  }
  return 0;
}

function nextIndexAfter(from: number): number | null {
  if (queue.length === 0 || from < 0) return null;
  if (shuffle && shuffleOrder.length > 0) {
    const here = queue[from];
    const at = here
      ? shuffleOrder.findIndex((k) => k.provider === here.provider && k.trackId === here.trackId)
      : -1;
    for (let step = at < 0 ? 0 : 1; step < shuffleOrder.length; step++) {
      const pos = at < 0 ? step : (at + step) % shuffleOrder.length;
      const idx = indexOfKey(shuffleOrder[pos]);
      if (idx >= 0 && idx !== from) return idx;
    }
    if (repeat !== "all") return null;
    reshuffleOrder();
    for (const k of shuffleOrder) {
      const idx = indexOfKey(k);
      if (idx >= 0 && idx !== from) return idx;
    }
    return null;
  }
  if (from + 1 < queue.length) return from + 1;
  return repeat === "all" ? 0 : null;
}

function prevIndexBefore(from: number): number | null {
  if (queue.length === 0 || from < 0) return null;
  if (shuffle && shuffleOrder.length > 0) {
    const here = queue[from];
    const at = here
      ? shuffleOrder.findIndex((k) => k.provider === here.provider && k.trackId === here.trackId)
      : -1;
    for (let step = 1; at > 0 && step <= at; step++) {
      const idx = indexOfKey(shuffleOrder[at - step]);
      if (idx >= 0 && idx !== from) return idx;
    }
    if (repeat !== "all") return null;
    for (let i = shuffleOrder.length - 1; i >= 0; i--) {
      const idx = indexOfKey(shuffleOrder[i]);
      if (idx >= 0 && idx !== from) return idx;
    }
    return null;
  }
  if (from - 1 >= 0) return from - 1;
  return repeat === "all" ? queue.length - 1 : null;
}

function persistResume() {
  if (!current || typeof window === "undefined") return;
  const url = playbackUrl(current);
  if (url?.startsWith("blob:")) return;
  const blob: ResumeBlob = {
    ref: current,
    positionMs,
    at: Date.now(),
    source,
    queue: queue.length > 0 ? queue.slice(0, QUEUE_PERSIST_MAX) : undefined,
    queueIndex: queueIndex >= 0 ? queueIndex : undefined,
  };
  try {
    localStorage.setItem(RESUME_KEY, JSON.stringify(blob));
    if (!resumeOffer) {
      resumeOffer = blob;
      emitCoarse();
    } else {
      resumeOffer = blob;
    }
  } catch {}
}

function clearResume() {
  resumeOffer = null;
  try {
    localStorage.removeItem(RESUME_KEY);
  } catch {}
  emitCoarse();
}

function readResumeOffer(): ResumeBlob | null {
  if (typeof window === "undefined") return null;
  try {
    const raw = localStorage.getItem(RESUME_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as ResumeBlob;
    if (!parsed?.ref?.provider || !parsed?.ref?.trackId) return null;
    if (typeof parsed.positionMs !== "number" || parsed.positionMs < 0) return null;
    if (typeof parsed.at !== "number" || Date.now() - parsed.at > RESUME_MAX_AGE_MS) {
      localStorage.removeItem(RESUME_KEY);
      return null;
    }
    if (Array.isArray(parsed.queue)) {
      parsed.queue = parsed.queue
        .filter((t) => !!t && !!t.provider && !!t.trackId)
        .slice(0, QUEUE_PERSIST_MAX);
      if (parsed.queue.length === 0) delete parsed.queue;
    }
    if (typeof parsed.queueIndex !== "number" || parsed.queueIndex < 0) delete parsed.queueIndex;
    const url = playbackUrl(parsed.ref);
    if (url?.startsWith("blob:")) {
      localStorage.removeItem(RESUME_KEY);
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
}

let resumeHydrated = false;
function hydrateResume() {
  if (resumeHydrated || typeof window === "undefined") return;
  resumeHydrated = true;
  resumeOffer = readResumeOffer();
}

async function playAt(index: number, startMs?: number, src: PlayerSource = "queue"): Promise<void> {
  if (index < 0 || index >= queue.length) return;
  queueIndex = index;
  emitCoarse();
  await play(queue[index], startMs, src === "library" || src === "search" ? "queue" : src);
}

export async function playAtIndex(index: number): Promise<void> {
  cancelTransition();
  await playAt(index);
}

let audioUnlocked = false;
let pendingUnlock: { el: HTMLAudioElement; muted: boolean; generation: number } | null = null;

/** End the temporary gesture probe before a real play can use this element. */
function cancelPendingUnlock() {
  const probe = pendingUnlock;
  pendingUnlock = null;
  if (probe) probe.el.muted = probe.muted;
}

export function unlockAudio(): void {
  if (audioUnlocked || pendingUnlock || typeof window === "undefined") return;
  // A loaded track can be resumed directly in the click gesture. Probing it
  // would start it muted and could race the subsequent play/pause click.
  if (current) return;
  const el = getAudio();
  const probe = { el, muted: el.muted, generation: playGeneration };
  pendingUnlock = probe;
  try {
    el.muted = true;
    const p = el.play() as unknown as Promise<void> | undefined;
    const done = (success: boolean) => {
      if (pendingUnlock !== probe) return;
      pendingUnlock = null;
      el.muted = probe.muted;
      // A late probe completion must never pause a newer song.
      if (probe.generation !== playGeneration || audio !== el) return;
      if (success) {
        audioUnlocked = true;
        try { el.pause(); } catch {}
      }
    };
    if (p && typeof p.then === "function") void p.then(() => done(true), () => done(false));
    else done(true);
  } catch {
    if (pendingUnlock === probe) { pendingUnlock = null; el.muted = probe.muted; }
  }
}

export function isAudioUnlocked(): boolean {
  return audioUnlocked;
}

if (typeof document !== "undefined") {
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState !== "visible" || !audio) return;
    try {
      if (!audio.paused && status !== "playing" && status !== "loading") {
        setStatus("playing");
      } else if (audio.paused && status === "playing" && !audio.ended) {
        setStatus("paused");
        persistResume();
      }
      writeMediaPosition();
    } catch {}
  });
}

export async function play(ref: MusicTrack, startMs?: number, src: PlayerSource = "chat"): Promise<void> {
  if (outgoingAudio && !transitionStarting) cancelTransition();
  if (!ref?.provider || !ref?.trackId) return;
  const rawUrl = playbackUrl(ref);
  if (!rawUrl) {
    pause();
    setCurrent(ref, src);
    setBuffering(false, 0);
    setStatus("error", "No preview available");
    return;
  }

  // Resolve quality
  if (currentQuality === "auto") {
    resolvedQuality = detectNetworkQuality();
  } else {
    resolvedQuality = currentQuality;
  }

  const url = withQualityParam(rawUrl, resolvedQuality);

  if (sameRef(current, ref) && sameRef(loadedTrack, ref) && audio && audio.src && status !== "error") {
    if (typeof startMs === "number" && startMs >= 0) {
      try {
        audio.currentTime = startMs / 1000;
      } catch {}
      positionMs = startMs;
      emitPosition(true);
    }
    source = src;
    if (src === "library" || src === "search") syncQueueAround(ref, src);
    emitCoarse();
    return resume();
  }

  const el = getAudio();
  const gen = ++playGeneration;
  cancelPendingUnlock();
  try { el.pause(); } catch {}
  if (src === "library" || src === "search") syncQueueAround(ref, src);
  setCurrent(ref, src);
  setStatus("loading");
  positionMs = typeof startMs === "number" && startMs > 0 ? startMs : 0;
  durationMs = ref.durationMs ?? 0;
  emitPosition(true);
  pausedForExclusive = null;
  clearPrefetch();
  resetStallTracking();

  // Most tracks are not downloaded. Avoid an asynchronous cache lookup in the
  // click gesture so the browser can start playback immediately.
  const offlineUrl = isTrackCachedOffline(ref) ? await resolveOfflineBlobUrl(ref) : null;
  if (gen !== playGeneration) return;
  const finalUrl = offlineUrl ?? url;

  const sourceGen = ++sourceGeneration;
  el.src = finalUrl;
  loadedTrack = ref;
  el.preload = "auto";
  bindAudioElementToDsp(el, finalUrl);
  resumeDspContext();
  try {
    el.load();
  } catch {}
  if (typeof startMs === "number" && startMs > 0) {
    const onMeta = () => {
      if (sourceGen === sourceGeneration && audio === el && sameRef(current, ref)) {
        try { el.currentTime = startMs / 1000; } catch {}
      }
      el.removeEventListener("loadedmetadata", onMeta);
    };
    el.addEventListener("loadedmetadata", onMeta);
  }

  writeMediaSession(ref);

  try {
    const p = el.play() as unknown as Promise<void> | undefined;
    if (p && typeof p.then === "function") await p;
    audioUnlocked = true;
  } catch (err) {
    if (gen !== playGeneration) return;
    const name = err && typeof err === "object" && "name" in err ? String((err as { name: string }).name) : "";
    const msg =
      name === "NotAllowedError"
        ? "Tap play to start"
        : name === "NotSupportedError"
          ? "Audio format not supported here"
          : "Couldn't play this track";
    setStatus("error", msg);
    return;
  }
  // A pause may arrive while the browser's play promise is still pending.
  // Do not let that late resolution undo the user's (or sync host's) pause.
  if (gen !== playGeneration || el.paused) return;
  setStatus("playing");
  setBuffering(false, getBufferedAheadSec(el));
  persistResume();
  startBufferMonitor();
  // prefetch next after short delay
  setTimeout(() => prefetchNext(), 2000);
}

export function pause(): void {
  cancelTransition();
  playGeneration += 1;
  cancelPendingUnlock();
  const el = audio;
  if (!el) return;
  try {
    el.pause();
  } catch {}
  if (status === "playing" || status === "loading") setStatus("paused");
  persistResume();
  writeMediaPosition();
  stopBufferMonitor();
}

export async function resume(): Promise<void> {
  if (!current) {
    if (resumeOffer) {
      const offer = resumeOffer;
      await play(offer.ref, offer.positionMs, offer.source ?? "resume");
      return;
    }
    return;
  }
  const el = getAudio();
  cancelPendingUnlock();
  if (status === "error" || !sameRef(loadedTrack, current)) {
    await play(current, positionMs, source);
    return;
  }
  const gen = ++playGeneration;
  if (!el.src) {
    const raw = playbackUrl(current);
    if (!raw) {
      setStatus("error", "No preview available");
      return;
    }
    el.src = withQualityParam(raw, resolvedQuality);
  }
  try {
    const p = el.play() as unknown as Promise<void> | undefined;
    if (p && typeof p.then === "function") await p;
    if (gen !== playGeneration || el.paused || !current) return;
    audioUnlocked = true;
    setStatus("playing");
    writeMediaSession(current);
    persistResume();
    startBufferMonitor();
  } catch (err) {
    if (gen !== playGeneration) return;
    const name = err && typeof err === "object" && "name" in err ? String((err as { name: string }).name) : "";
    setStatus("error", name === "NotAllowedError" ? "Tap play to start" : "Couldn't play this track");
  }
}

export async function acceptResume(): Promise<void> {
  if (!resumeOffer) return;
  const offer = resumeOffer;
  if (Array.isArray(offer.queue) && offer.queue.length > 0) {
    queue = offer.queue.slice();
    const at = queue.findIndex((t) => sameRef(t, offer.ref));
    queueIndex =
      at >= 0
        ? at
        : typeof offer.queueIndex === "number" && offer.queueIndex < queue.length
          ? offer.queueIndex
          : -1;
    if (shuffle) reshuffleOrder();
    emitCoarse();
  }
  await play(offer.ref, offer.positionMs, "resume");
}

export function dismissResume(): void {
  clearResume();
}

export function stop(): void {
  cancelTransition();
  playGeneration += 1;
  cancelPendingUnlock();
  loadedTrack = null;
  sourceGeneration += 1;
  const el = audio;
  if (el) {
    try {
      el.pause();
    } catch {}
    try {
      el.removeAttribute("src");
      el.load();
    } catch {}
  }
  current = null;
  source = null;
  queue = [];
  queueIndex = -1;
  positionMs = 0;
  durationMs = 0;
  pausedForExclusive = null;
  exclusives.clear();
  clearPrefetch();
  stopBufferMonitor();
  setStatus("idle");
  emitPosition(true);
  clearMediaSession();
  clearResume();
  setBuffering(false, 0);
}

export async function next(): Promise<void> {
  cancelTransition();
  if (queue.length === 0) return;
  if (queueIndex < 0) {
    await playAt(firstIndex());
    return;
  }
  const following = nextIndexAfter(queueIndex);
  if (following === null) return;
  await playAt(following);
}

export function toggleShuffle(): boolean {
  hydrateModes();
  shuffle = !shuffle;
  if (shuffle) reshuffleOrder();
  persistModes();
  emitCoarse();
  return shuffle;
}

export function cycleRepeat(): RepeatMode {
  hydrateModes();
  repeat = repeat === "off" ? "all" : repeat === "all" ? "one" : "off";
  persistModes();
  emitCoarse();
  return repeat;
}

export async function prev(): Promise<void> {
  cancelTransition();
  if (positionMs > 3000 && current) {
    seek(0);
    return;
  }
  if (queue.length === 0) {
    if (current) seek(0);
    return;
  }
  const back = queueIndex < 0 ? null : prevIndexBefore(queueIndex);
  if (back === null) {
    seek(0);
    return;
  }
  await playAt(back);
}

export function seek(ms: number): void {
  cancelTransition();
  const el = audio;
  if (!el) return;
  const clamped = Math.max(0, ms);
  try {
    const d = el.duration;
    const max = Number.isFinite(d) && d > 0 ? d * 1000 : durationMs || clamped;
    el.currentTime = Math.min(clamped, max) / 1000;
    positionMs = Math.min(clamped, max);
    emitPosition(true);
    persistResume();
    writeMediaPosition();
  } catch {}
}

export function setVolume(v: number): void {
  const clamped = Math.max(0, Math.min(1, Number.isFinite(v) ? v : 1));
  volume = clamped;
  if (clamped > 0) lastAudibleVolume = clamped;
  if (audio) audio.volume = clamped;
  if (outgoingAudio && clamped === 0) outgoingAudio.volume = 0;
  persistVolume();
  emitCoarse();
}

export function getVolume(): number {
  return volume;
}

/** Toggle between muted (0) and the last audible level. Returns the new volume. */
export function toggleMute(): number {
  if (volume > 0) {
    lastAudibleVolume = volume;
    volume = 0;
  } else {
    volume = lastAudibleVolume > 0 ? lastAudibleVolume : 1;
  }
  if (audio) audio.volume = volume;
  if (outgoingAudio && volume === 0) outgoingAudio.volume = 0;
  persistVolume();
  emitCoarse();
  return volume;
}

export function setQueue(tracks: MusicTrack[], startIndex = 0): void {
  queue = tracks.slice();
  queueIndex = tracks.length === 0 ? -1 : Math.max(0, Math.min(startIndex, tracks.length - 1));
  if (shuffle) reshuffleOrder();
  emitCoarse();
}

/** Read the shared audio clock without subscribing React to animation frames. */
export function getPlaybackPositionMs(): number {
  return audio && Number.isFinite(audio.currentTime) ? audio.currentTime * 1000 : positionMs;
}

/** The actual next track, including repeat and shuffle rules. */
export function getNextQueuedTrack(): MusicTrack | null {
  if (!current || queueIndex < 0 || !queue[queueIndex] || !sameRef(current, queue[queueIndex])) return null;
  if (repeat === "one") return current;
  if (shuffle && shuffleOrder.length) {
    const here = queue[queueIndex];
    const at = shuffleOrder.findIndex((k) => k.provider === here.provider && k.trackId === here.trackId);
    for (let step = at < 0 ? 0 : 1; step < shuffleOrder.length; step++) {
      const index = indexOfKey(shuffleOrder[at < 0 ? step : (at + step) % shuffleOrder.length]);
      if (index >= 0 && index !== queueIndex) return queue[index];
    }
    return null; // Do not reshuffle merely because lyrics were prefetched.
  }
  return queue[queueIndex + 1] ?? (repeat === "all" ? queue[0] : null);
}

export function getQueue(): MusicTrack[] {
  return queue.slice();
}

export function getQueueIndex(): number {
  return queueIndex;
}

export function addToQueue(track: MusicTrack): boolean {
  if (!track?.provider || !track?.trackId) return false;
  if (queue.some((t) => sameRef(t, track))) return false;
  queue = [...queue, track];
  if (queueIndex < 0 && current && sameRef(current, track)) queueIndex = queue.length - 1;
  emitCoarse();
  return true;
}

export function removeFromQueue(index: number): void {
  if (index < 0 || index >= queue.length) return;
  const next = queue.slice();
  next.splice(index, 1);
  queue = next;
  if (queue.length === 0) {
    queueIndex = -1;
  } else if (queueIndex > index) {
    queueIndex -= 1;
  } else if (queueIndex === index) {
    queueIndex = Math.min(index, queue.length - 1);
  }
  emitCoarse();
}

export function clearQueue(): void {
  queue = [];
  queueIndex = -1;
  shuffleOrder = [];
  emitCoarse();
}

/**
 * Move a queue entry to another position, keeping `queueIndex` pointed at the
 * same track and the shuffle order in step with the new layout. Used by the
 * queue sheet's reorder controls.
 */
export function moveInQueue(fromIndex: number, toIndex: number): void {
  if (fromIndex === toIndex) return;
  if (fromIndex < 0 || fromIndex >= queue.length) return;
  const to = Math.max(0, Math.min(toIndex, queue.length - 1));
  if (fromIndex === to) return;

  const moved = queue[fromIndex]!;
  const next = queue.slice();
  next.splice(fromIndex, 1);
  next.splice(to, 0, moved);
  queue = next;

  if (queueIndex === fromIndex) {
    queueIndex = to;
  } else if (fromIndex < queueIndex && to >= queueIndex) {
    queueIndex -= 1;
  } else if (fromIndex > queueIndex && to <= queueIndex) {
    queueIndex += 1;
  }

  // Shuffle order is a sequence of track refs; reflect the same reorder so a
  // shuffled "next" still advances through the list the user just arranged.
  if (shuffleOrder.length === queue.length) {
    const order = shuffleOrder.slice();
    const key = order[fromIndex]!;
    order.splice(fromIndex, 1);
    order.splice(to, 0, key);
    shuffleOrder = order;
  }

  emitCoarse();
}

export async function playQueue(tracks: MusicTrack[], startIndex = 0, src: PlayerSource = "queue"): Promise<void> {
  cancelTransition();
  if (tracks.length === 0) return;
  setQueue(tracks, startIndex);
  await playAt(Math.max(0, Math.min(startIndex, tracks.length - 1)), undefined, "queue");
  if (src && src !== "queue") {
    source = src;
    emitCoarse();
  }
}

function syncQueueAround(ref: MusicTrack, src: PlayerSource): void {
  void src;
  const idx = queue.findIndex((t) => sameRef(t, ref));
  if (idx >= 0) {
    queueIndex = idx;
    return;
  }
  queue = [ref];
  queueIndex = 0;
}

export function requestExclusive(kind: ExclusiveKind): void {
  const wasEmpty = exclusives.size === 0;
  exclusives.add(kind);
  if (!wasEmpty) return;
  const root = typeof document !== "undefined" ? document.documentElement : null;
  const pauseMedia = root?.dataset.pauseMusicMedia !== "0";
  const pauseRec = root?.dataset.pauseMusicRecording !== "0";
  const shouldPause = kind === "recording" ? pauseRec : kind === "voice" || kind === "media" ? pauseMedia : true;
  if (!shouldPause) return;
  if (status === "playing" || status === "loading") {
    pausedForExclusive = current;
    pausedForExclusivePos = positionMs;
    pause();
  }
}

export function releaseExclusive(kind: ExclusiveKind): void {
  exclusives.delete(kind);
  if (exclusives.size > 0) return;
  if (pausedForExclusive && sameRef(pausedForExclusive, current)) {
    const pos = pausedForExclusivePos;
    pausedForExclusive = null;
    if (status === "paused") {
      if (Math.abs(positionMs - pos) > 500) {
      } else {
        void resume();
      }
    }
  } else {
    pausedForExclusive = null;
  }
}

function getCoarseSnapshot(): PlayerState {
  if (!resumeHydrated) {
    hydrateResume();
    hydrateQuality();
    hydrateVolume();
    coarseSnapshot = rebuildCoarse();
  }
  return coarseSnapshot;
}

const SERVER_COARSE: PlayerState = {
  status: "idle",
  current: null,
  queueIndex: -1,
  queueLength: 0,
  source: null,
  error: null,
  canResume: false,
  resumeTrack: null,
  resumeAtMs: 0,
  shuffle: false,
  repeat: "off",
  quality: "auto",
  resolvedQuality: "high",
  volume: 1,
  buffering: false,
  bufferedAheadSec: 0,
};

const SERVER_POSITION: PlayerPosition = { positionMs: 0, durationMs: 0 };

function getPositionSnapshot(): PlayerPosition {
  return positionSnapshot;
}

function subscribeCoarse(cb: CoarseListener): () => void {
  coarseListeners.add(cb);
  return () => {
    coarseListeners.delete(cb);
  };
}

function subscribePosition(cb: PositionListener): () => void {
  positionListeners.add(cb);
  return () => {
    positionListeners.delete(cb);
  };
}

/** Snapshot for imperative synchronization without creating another audio element. */
export function getPlayerState(): PlayerState { return getCoarseSnapshot(); }

export function usePlayerState(): PlayerState {
  return useSyncExternalStore(subscribeCoarse, getCoarseSnapshot, () => SERVER_COARSE);
}

export function usePlayerPosition(): PlayerPosition {
  return useSyncExternalStore(subscribePosition, getPositionSnapshot, () => SERVER_POSITION);
}

export function isCurrentTrack(ref: Pick<MusicTrack, "provider" | "trackId"> | null | undefined): boolean {
  if (!ref || !current) return false;
  return current.provider === ref.provider && current.trackId === ref.trackId;
}

export function isVoiceMessageTrack(track: MusicTrack | null | undefined): boolean {
  if (!track || track.provider !== "matchat") return false;
  return track.artist === "Voice message" || track.title === "Voice message";
}

export function isMusicChromeTrack(track: MusicTrack | null | undefined): boolean {
  return !!track && !isVoiceMessageTrack(track);
}

export function matchatTrackFromAttachment(
  a: { id: string; filename?: string | null; duration?: number | null; url?: string | null },
  playableUrl: string
): MusicTrack {
  const title = (a.filename || "Audio").replace(/\.[a-z0-9]{2,5}$/i, "") || "Audio";
  return {
    provider: "matchat",
    trackId: a.id,
    title,
    artist: "Shared file",
    durationMs: a.duration ?? undefined,
    sourceUrl: playableUrl,
  };
}

/* ── Quality public API ─────────────────────────────────────────────── */

export function getQuality(): AudioQuality {
  return currentQuality;
}

export function getResolvedQuality(): AudioQuality {
  return resolvedQuality;
}

export function setQuality(q: AudioQuality): void {
  if (q !== "auto" && q !== "high" && q !== "medium" && q !== "low") return;
  currentQuality = q;
  resolvedQuality = q === "auto" ? detectNetworkQuality() : q;
  persistQuality();
  emitCoarse();
  if (current && status === "playing") {
    attemptQualitySwitch(resolvedQuality);
  }
}

export function getBufferedAhead(): number {
  return bufferedAheadSec;
}

export function isBuffering(): boolean {
  return buffering;
}

export function qualityLabel(q: AudioQuality): string {
  switch (q) {
    case "high":
      return "320 kbps";
    case "medium":
      return "192 kbps";
    case "low":
      return "120 kbps";
    case "auto":
      return `Auto (${qualityLabel(resolvedQuality)})`;
    default:
      return q;
  }
}

export function qualityOptions(): { value: AudioQuality; label: string; desc: string }[] {
  return [
    { value: "auto", label: "Auto", desc: "320→120 kbps based on network" },
    { value: "high", label: "High", desc: "320 kbps" },
    { value: "medium", label: "Medium", desc: "192 kbps" },
    { value: "low", label: "Low", desc: "120 kbps — saves data" },
  ];
}

registerSleepExpireHandler(() => {
  pause();
});

