"use client";
import { useSyncExternalStore } from "react";

/**
 * ONE global playback engine for the whole tab.
 *
 * Deliberately a module singleton rather than a hook-owned <audio> — exactly the
 * same shape as realtime-client.ts. Browsers already struggle with multiple media
 * elements fighting for focus (and iOS background audio only works for the element
 * that started under a user gesture). Every surface — chat bubbles, the music
 * browser, OS media keys — therefore drives THIS engine, and the hooks below only
 * read its state.
 *
 * The engine never tears down. Sign-out calls stop(); the element stays so the next
 * session does not pay for a fresh create + gesture re-bind.
 */

/** Free providers only. UI never reads a provider's raw field — only this shape. */
export type MusicProvider = "itunes" | "archive" | "jamendo" | "matchat";

/**
 * Normalized track. (provider, trackId) is the ONLY durable identity; everything
 * else is a render/snapshot convenience that may go stale (preview URLs rotate).
 */
export type MusicTrack = {
  provider: MusicProvider;
  trackId: string;
  title: string;
  artist: string;
  album?: string;
  artworkUrl?: string;
  /** Stream URL the browser fetches itself. Never a MatChat proxy of third-party bytes. */
  previewUrl?: string;
  durationMs?: number;
  /** Full-length stream (archive / jamendo / matchat file). */
  sourceUrl?: string;
  license?: string;
  attribution?: string;
};

export type PlayerStatus = "idle" | "loading" | "playing" | "paused" | "error";

/**
 * What happens when a track ends.
 *  - "off": stop at the end of the queue
 *  - "all": wrap back to the start
 *  - "one": replay this track
 */
export type RepeatMode = "off" | "all" | "one";

/** Why the current track is playing — coarse, for chrome / analytics later. */
export type PlayerSource = "chat" | "library" | "search" | "queue" | "resume" | null;

/** Who asked the engine to yield: voice notes and the recorder. */
export type ExclusiveKind = "voice" | "recording" | "media";

export type PlayerState = {
  status: PlayerStatus;
  current: MusicTrack | null;
  queueIndex: number;
  queueLength: number;
  source: PlayerSource;
  error: string | null;
  /** True when a previous session left a resumable position (never autoplays). */
  canResume: boolean;
  /** Walk the queue in a random order. The queue sheet still shows the real order. */
  shuffle: boolean;
  repeat: RepeatMode;
};

export type PlayerPosition = {
  positionMs: number;
  durationMs: number;
};

const RESUME_KEY = "matchat:player:resume";
const RESUME_MAX_AGE_MS = 24 * 60 * 60 * 1000;

type ResumeBlob = {
  ref: MusicTrack;
  positionMs: number;
  at: number;
  source: PlayerSource;
  /**
   * The up-next list and where in it we were. Optional, so a blob written by an
   * older build — which saved only the current track — still parses.
   */
  queue?: MusicTrack[];
  queueIndex?: number;
};

type CoarseListener = () => void;
type PositionListener = () => void;

let audio: HTMLAudioElement | null = null;
let status: PlayerStatus = "idle";
let current: MusicTrack | null = null;
let queue: MusicTrack[] = [];
let queueIndex = -1;
let source: PlayerSource = null;
let error: string | null = null;
let positionMs = 0;
let durationMs = 0;
let playGeneration = 0;
/** Exclusive holders currently active (voice note, recorder, …). */
const exclusives = new Set<ExclusiveKind>();
/** Track we paused for an exclusive; restored on release when prefs say so. */
let pausedForExclusive: MusicTrack | null = null;
let pausedForExclusivePos = 0;
let resumeOffer: ResumeBlob | null = null;

/* ── Shuffle and repeat ────────────────────────────────────────────────────
 *
 * Both survive a reload: they are preferences, not part of one playback
 * session, so they live under their own key rather than in the resume blob
 * (which is tied to a single track and expires after a day).
 *
 * Shuffle is a permutation of the queue keyed on track IDENTITY, not index.
 * Keying on index would scramble the order every time a track is added or
 * removed, because the indices underneath shift; identity survives both, and a
 * track that has since left the queue is simply skipped when it comes up.
 */
let shuffle = false;
let repeat: RepeatMode = "off";
let shuffleOrder: { provider: MusicProvider; trackId: string }[] = [];
const MODES_KEY = "matchat:player:modes";
/** A queue is small objects, but localStorage is not bottomless. */
const QUEUE_PERSIST_MAX = 200;

const coarseListeners = new Set<CoarseListener>();
const positionListeners = new Set<PositionListener>();

/** Coalesce timeupdate to ~4 Hz so the ticking clock re-renders ONE leaf. */
let lastPositionEmit = 0;
const POSITION_HZ_MS = 250;

/** Cached snapshots — useSyncExternalStore requires referential stability when
 *  nothing changed; a fresh object every getSnapshot() loops forever. */
let coarseSnapshot: PlayerState = {
  status: "idle",
  current: null,
  queueIndex: -1,
  queueLength: 0,
  source: null,
  error: null,
  canResume: false,
  shuffle: false,
  repeat: "off",
};
let positionSnapshot: PlayerPosition = { positionMs: 0, durationMs: 0 };

function rebuildCoarse(): PlayerState {
  hydrateModes();
  return {
    status,
    current,
    queueIndex,
    queueLength: queue.length,
    source,
    error,
    canResume: !!resumeOffer && !current,
    shuffle,
    repeat,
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

function getAudio(): HTMLAudioElement {
  if (audio) return audio;
  if (typeof window === "undefined" || typeof Audio === "undefined") {
    // SSR / non-DOM: a stub so calls are no-ops rather than crashes.
    const stub = {
      src: "",
      currentTime: 0,
      duration: NaN,
      paused: true,
      volume: 1,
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
  el.preload = "metadata";
  // iOS/iPadOS: inline playback (no forced fullscreen) + keep playing when locked
  // only works for the element started under a user gesture (this singleton).
  el.setAttribute("playsinline", "true");
  el.setAttribute("webkit-playsinline", "true");
  try {
    (el as HTMLAudioElement & { playsInline?: boolean }).playsInline = true;
  } catch {
    /* ignore */
  }
  // Do NOT set crossOrigin=anonymous — third-party CDNs (iTunes/Archive) often
  // lack CORS; the browser can still stream without reading samples.

  el.addEventListener("loadstart", () => {
    if (status === "idle") return;
    setStatus("loading");
  });
  el.addEventListener("playing", () => {
    setStatus("playing");
    writeMediaPosition();
  });
  el.addEventListener("pause", () => {
    // Native pause can fire during seek/load; only surface it when we meant to.
    if (status === "playing" || status === "loading") {
      // If the element is at the end, `ended` will follow; don't flicker to paused.
      if (el.ended) return;
      setStatus("paused");
      persistResume();
    }
  });
  el.addEventListener("ended", () => {
    positionMs = 0;
    emitPosition(true);
    // Auto-advance only when the track that just ended IS the queued one.
    // A voice note / one-off chat play leaves queueIndex on the previous music
    // track; advancing then would skip a song the user never finished.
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
    setStatus("paused");
    clearResume();
    clearMediaSession();
  });
  el.addEventListener("error", () => {
    // mediaError codes: 1=aborted 2=network 3=decode 4=src not supported
    let msg = "Couldn't play this track";
    try {
      const code = el.error?.code;
      if (code === 2) msg = "Network error — check your connection";
      else if (code === 3) msg = "This device can't decode that audio";
      else if (code === 4) msg = "Audio format not supported here";
    } catch {
      /* ignore */
    }
    setStatus("error", msg);
  });
  el.addEventListener("waiting", () => {
    if (status === "playing") setStatus("loading");
  });
  el.addEventListener("stalled", () => {
    if (status === "playing") setStatus("loading");
  });
  el.addEventListener("timeupdate", () => {
    positionMs = Math.max(0, (el.currentTime || 0) * 1000);
    const d = el.duration;
    if (Number.isFinite(d) && d > 0) durationMs = d * 1000;
    emitPosition();
    writeMediaPosition();
  });
  el.addEventListener("durationchange", () => {
    const d = el.duration;
    if (Number.isFinite(d) && d > 0) {
      durationMs = d * 1000;
      // Prefer the live duration over a stale snapshot.
      emitPosition(true);
      writeMediaPosition();
    }
  });
  el.addEventListener("seeked", () => {
    positionMs = Math.max(0, (el.currentTime || 0) * 1000);
    emitPosition(true);
    writeMediaPosition();
    persistResume();
  });

  audio = el;
  return el;
}

/** Resolve the URL the browser should fetch. Prefer full source over preview. */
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
  // Media Session / OS lock-screen text rejects control chars on some platforms.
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
    /*
     * "stop" is what Android's media notification and ChromeOS offer to dismiss
     * the player outright rather than merely pause it. Without a handler the OS
     * hides the control, so the only way off the lock screen is to unlock.
     */
    navigator.mediaSession.setActionHandler("stop", () => {
      stop();
    });
    // seekto is best-effort — some browsers throw; degrade to play/pause-only.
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
    } catch {
      /* older WebKit: play/pause/prev/next only */
    }
    writeMediaPosition();
  } catch {
    /* Media Session is decorative — never break playback for it. */
  }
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
  } catch {
    /* setPositionState throws when duration is 0 or args are out of range */
  }
  try {
    navigator.mediaSession.playbackState =
      status === "playing" ? "playing" : status === "paused" || status === "idle" ? "paused" : "none";
  } catch {
    /* ignore */
  }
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
    } catch {
      /* ignore */
    }
    try {
      navigator.mediaSession.playbackState = "none";
    } catch {
      /* ignore */
    }
  } catch {
    /* ignore */
  }
}

/* ── shuffle / repeat internals ────────────────────────────────────────── */

let modesHydrated = false;

/**
 * Read the two preferences once, on first client-side use.
 *
 * Called from rebuildCoarse() — the function that produces the snapshot the UI
 * reads — so the very first paint already shows the right toggle states rather
 * than defaulting to off and flipping a frame later. One-shot and idempotent.
 */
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
  } catch {
    /* private mode / corrupt JSON: keep the defaults */
  }
  if (shuffle) reshuffleOrder();
}

function persistModes() {
  if (typeof window === "undefined") return;
  try {
    localStorage.setItem(MODES_KEY, JSON.stringify({ shuffle, repeat }));
  } catch {
    /* private mode */
  }
}

/** Fisher-Yates over the current queue, starting from the playing track. */
function reshuffleOrder() {
  const keys = queue.map((t) => ({ provider: t.provider, trackId: t.trackId }));
  for (let i = keys.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    const tmp = keys[i];
    keys[i] = keys[j];
    keys[j] = tmp;
  }
  // Put the playing track first, so "next" moves away from it instead of
  // possibly landing straight back on it.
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

/** The track to start on when nothing is selected yet. */
function firstIndex(): number {
  if (shuffle) {
    for (const k of shuffleOrder) {
      const idx = indexOfKey(k);
      if (idx >= 0) return idx;
    }
  }
  return 0;
}

/**
 * What follows `from`, or null when the run is over.
 *
 * Walking the shuffled order by identity rather than by index is what lets a
 * track be added to or removed from the queue mid-listen without scrambling the
 * order you are already half way through; entries that no longer resolve are
 * skipped.
 */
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
    // Shuffled list exhausted: only "repeat all" starts another pass.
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

/** Mirror of nextIndexAfter, for the previous button. */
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
  // Don't persist ephemeral blob: URLs — they die with the page.
  const url = playbackUrl(current);
  if (url?.startsWith("blob:")) return;
  const blob: ResumeBlob = {
    ref: current,
    positionMs,
    at: Date.now(),
    source,
    // The whole up-next list, so a reload restores the session rather than the
    // one track that happened to be playing when the tab closed.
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
  } catch {
    /* private mode */
  }
}

function clearResume() {
  resumeOffer = null;
  try {
    localStorage.removeItem(RESUME_KEY);
  } catch {
    /* ignore */
  }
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
    // A corrupt or tampered blob must not become the queue: keep only entries
    // shaped like tracks, and fall back to the single track if none survive.
    if (Array.isArray(parsed.queue)) {
      parsed.queue = parsed.queue
        .filter((t) => !!t && !!t.provider && !!t.trackId)
        .slice(0, QUEUE_PERSIST_MAX);
      if (parsed.queue.length === 0) delete parsed.queue;
    }
    if (typeof parsed.queueIndex !== "number" || parsed.queueIndex < 0) delete parsed.queueIndex;

    const url = playbackUrl(parsed.ref);
    // Blob URLs from a previous page life are dead.
    if (url?.startsWith("blob:")) {
      localStorage.removeItem(RESUME_KEY);
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
}

/** Load any leftover resume offer once, on first client getSnapshot. */
let resumeHydrated = false;
function hydrateResume() {
  if (resumeHydrated || typeof window === "undefined") return;
  resumeHydrated = true;
  resumeOffer = readResumeOffer();
}

async function playAt(
  index: number,
  startMs?: number,
  src: PlayerSource = "queue"
): Promise<void> {
  if (index < 0 || index >= queue.length) return;
  queueIndex = index;
  emitCoarse();
  // Queue-driven advances use src "queue" (or the batch label) so syncQueueAround
  // does not rewrite the batch when src is library/search.
  await play(queue[index], startMs, src === "library" || src === "search" ? "queue" : src);
}

/** Public: jump to a queue slot (queue sheet). */
export async function playAtIndex(index: number): Promise<void> {
  await playAt(index);
}

/**
 * Prime the audio element under a user gesture (tap/click).
 *
 * iOS Safari and some Android WebViews refuse later play() calls unless the
 * element was unlocked in the same gesture chain that the user started. Call
 * this from any music play button's onPointerDown so a slow resolve() still
 * counts as user-initiated when play() finally runs.
 */
let audioUnlocked = false;
export function unlockAudio(): void {
  if (audioUnlocked || typeof window === "undefined") return;
  const el = getAudio();
  try {
    // Silent unlock: play muted empty, then restore. Some WebKits need a real
    // play() in the gesture; a no-src play() rejects — we still mark unlocked
    // after any gesture so the next real play is attempted immediately.
    const wasMuted = el.muted;
    el.muted = true;
    const p = el.play() as unknown as Promise<void> | undefined;
    const done = () => {
      try {
        el.pause();
      } catch {
        /* ignore */
      }
      el.muted = wasMuted;
      audioUnlocked = true;
    };
    if (p && typeof p.then === "function") {
      void p.then(done, done);
    } else {
      done();
    }
  } catch {
    audioUnlocked = true;
  }
}

/** Whether the engine has been unlocked by a user gesture this page life. */
export function isAudioUnlocked(): boolean {
  return audioUnlocked;
}

// Re-sync status when returning from background (iOS often pauses silently).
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
    } catch {
      /* ignore */
    }
  });
}

/**
 * Play a track. If it is already current and paused, resume instead of reloading
 * (preserves position and avoids a flash of "loading").
 */
export async function play(
  ref: MusicTrack,
  startMs?: number,
  src: PlayerSource = "chat"
): Promise<void> {
  if (!ref?.provider || !ref?.trackId) return;
  const url = playbackUrl(ref);
  if (!url) {
    setCurrent(ref, src);
    setStatus("error", "No preview available");
    return;
  }

  // Same track, already loaded: toggle-style resume / restart-from.
  if (sameRef(current, ref) && audio && audio.src && status !== "error") {
    if (typeof startMs === "number" && startMs >= 0) {
      try {
        audio.currentTime = startMs / 1000;
      } catch {
        /* ignore */
      }
      positionMs = startMs;
      emitPosition(true);
    }
    source = src;
    // Keep queueIndex honest when the same track is re-selected from a list/batch.
    if (src === "library" || src === "search") syncQueueAround(ref, src);
    emitCoarse();
    return resume();
  }

  const el = getAudio();
  const gen = ++playGeneration;
  // Library/search batches must not leave a stale queue: ended would otherwise
  // jump into tracks the user is no longer listening through. Chat/voice/resume
  // MUST leave the queue alone — a voice note must not erase a music batch.
  if (src === "library" || src === "search") syncQueueAround(ref, src);
  setCurrent(ref, src);
  setStatus("loading");
  positionMs = typeof startMs === "number" && startMs > 0 ? startMs : 0;
  durationMs = ref.durationMs ?? 0;
  emitPosition(true);
  pausedForExclusive = null;

  // Drop exclusive-pause bookkeeping: the user explicitly picked a new track.
  try {
    el.pause();
  } catch {
    /* ignore */
  }
  el.src = url;
  try {
    el.load();
  } catch {
    /* ignore */
  }
  if (typeof startMs === "number" && startMs > 0) {
    const onMeta = () => {
      try {
        el.currentTime = startMs / 1000;
      } catch {
        /* ignore */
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
    // Autoplay policy or network — surface honestly. NotAllowedError is the
    // iOS/Android "you need a fresh gesture" case — never claim the file is bad.
    const name =
      err && typeof err === "object" && "name" in err
        ? String((err as { name: string }).name)
        : "";
    const msg =
      name === "NotAllowedError"
        ? "Tap play to start"
        : name === "NotSupportedError"
          ? "Audio format not supported here"
          : "Couldn't play this track";
    setStatus("error", msg);
    return;
  }
  if (gen !== playGeneration) return;
  setStatus("playing");
  persistResume();
}

export function pause(): void {
  const el = audio;
  if (!el) return;
  try {
    el.pause();
  } catch {
    /* ignore */
  }
  if (status === "playing" || status === "loading") setStatus("paused");
  persistResume();
  writeMediaPosition();
}

export async function resume(): Promise<void> {
  if (!current) {
    // One-tap resume from a previous session.
    if (resumeOffer) {
      const offer = resumeOffer;
      await play(offer.ref, offer.positionMs, offer.source ?? "resume");
      return;
    }
    return;
  }
  const el = getAudio();
  if (!el.src) {
    const url = playbackUrl(current);
    if (!url) {
      setStatus("error", "No preview available");
      return;
    }
    el.src = url;
  }
  try {
    const p = el.play() as unknown as Promise<void> | undefined;
    if (p && typeof p.then === "function") await p;
    audioUnlocked = true;
    setStatus("playing");
    writeMediaSession(current);
    persistResume();
  } catch (err) {
    const name =
      err && typeof err === "object" && "name" in err
        ? String((err as { name: string }).name)
        : "";
    setStatus(
      "error",
      name === "NotAllowedError" ? "Tap play to start" : "Couldn't play this track"
    );
  }
}

/** Accept the leftover resume offer (mini bar button). Never autoplays on its own. */
export async function acceptResume(): Promise<void> {
  if (!resumeOffer) return;
  const offer = resumeOffer;
  // Put the up-next list back BEFORE playing, so next/prev and the queue sheet
  // show the session the user left rather than a queue of one. Resolved by
  // identity rather than trusting the stored index, which may be stale.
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
  // Keep the offer until play succeeds so a failed gesture can retry.
  await play(offer.ref, offer.positionMs, "resume");
}

export function dismissResume(): void {
  clearResume();
}

export function stop(): void {
  playGeneration += 1;
  const el = audio;
  if (el) {
    try {
      el.pause();
    } catch {
      /* ignore */
    }
    try {
      el.removeAttribute("src");
      el.load();
    } catch {
      /* ignore */
    }
  }
  current = null;
  source = null;
  queue = [];
  queueIndex = -1;
  positionMs = 0;
  durationMs = 0;
  pausedForExclusive = null;
  exclusives.clear();
  setStatus("idle");
  emitPosition(true);
  clearMediaSession();
  clearResume();
}

export async function next(): Promise<void> {
  if (queue.length === 0) return;
  if (queueIndex < 0) {
    await playAt(firstIndex());
    return;
  }
  // Null means the run is over (end of the queue, repeat off) — a manual "next"
  // there does nothing rather than silently restarting the list.
  const following = nextIndexAfter(queueIndex);
  if (following === null) return;
  await playAt(following);
}

/** Flip shuffle. Returns the new state so the button can reflect it. */
export function toggleShuffle(): boolean {
  hydrateModes();
  shuffle = !shuffle;
  if (shuffle) reshuffleOrder();
  persistModes();
  emitCoarse();
  return shuffle;
}

/** Cycle repeat: off → all → one → off. */
export function cycleRepeat(): RepeatMode {
  hydrateModes();
  repeat = repeat === "off" ? "all" : repeat === "all" ? "one" : "off";
  persistModes();
  emitCoarse();
  return repeat;
}

export async function prev(): Promise<void> {
  // Restart current if we're more than 3 s in; otherwise go back a track.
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
  } catch {
    /* ignore */
  }
}

/**
 * Replace the internal auto-advance queue. The full-player queue sheet and
 * "Play all" surfaces drive this; search/album batches also land here so
 * next/prev and ended keep walking the same list.
 */
export function setQueue(tracks: MusicTrack[], startIndex = 0): void {
  queue = tracks.slice();
  queueIndex = tracks.length === 0 ? -1 : Math.max(0, Math.min(startIndex, tracks.length - 1));
  // A brand-new list gets a fresh order: keeping the old permutation would mean
  // walking tracks that are no longer in the queue.
  if (shuffle) reshuffleOrder();
  emitCoarse();
}

export function getQueue(): MusicTrack[] {
  return queue.slice();
}

export function getQueueIndex(): number {
  return queueIndex;
}

/** Append a track if it is not already in the queue (by provider:trackId). */
export function addToQueue(track: MusicTrack): boolean {
  if (!track?.provider || !track?.trackId) return false;
  if (queue.some((t) => sameRef(t, track))) return false;
  queue = [...queue, track];
  if (queueIndex < 0 && current && sameRef(current, track)) queueIndex = queue.length - 1;
  emitCoarse();
  return true;
}

/** Remove by index. Adjusts queueIndex so the current pointer stays coherent. */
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
    // Removed the current slot — clamp onto the next item (or last).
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
 * Play a batch as a queue starting at `startIndex`. Used by "Play all" and the
 * queue sheet. Source is always "queue" so syncQueueAround does not rewrite it.
 */
export async function playQueue(
  tracks: MusicTrack[],
  startIndex = 0,
  src: PlayerSource = "queue"
): Promise<void> {
  if (tracks.length === 0) return;
  setQueue(tracks, startIndex);
  // Drive play with "queue" so the batch is not collapsed to one track; then
  // stamp the caller's source (search/library) for chrome / history.
  await playAt(Math.max(0, Math.min(startIndex, tracks.length - 1)), undefined, "queue");
  if (src && src !== "queue") {
    source = src;
    emitCoarse();
  }
}

/**
 * After a library/search play: if the track is already queued, point at it;
 * otherwise replace the queue with a single-item list so ended/next do not
 * surprise. Chat/voice/resume never call this — they must not erase a batch.
 */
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

/**
 * Ask the engine to yield for a voice note / recorder / other media.
 * Honours the existing pauseMusicMedia / pauseMusicRecording prefs (dataset).
 * Nested requests are refcounted by kind; the last release may resume.
 */
export function requestExclusive(kind: ExclusiveKind): void {
  const wasEmpty = exclusives.size === 0;
  exclusives.add(kind);
  if (!wasEmpty) return;

  const root = typeof document !== "undefined" ? document.documentElement : null;
  const pauseMedia = root?.dataset.pauseMusicMedia !== "0";
  const pauseRec = root?.dataset.pauseMusicRecording !== "0";
  // Defaults are ON (see app-prefs); missing dataset ⇒ pause.
  const shouldPause =
    kind === "recording" ? pauseRec : kind === "voice" || kind === "media" ? pauseMedia : true;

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
    // Only resume if we are still paused at roughly where we left off — the user
    // may have started something else in the meantime.
    if (status === "paused") {
      if (Math.abs(positionMs - pos) > 500) {
        /* user scrubbed; leave paused */
      } else {
        void resume();
      }
    }
  } else {
    pausedForExclusive = null;
  }
}

function getCoarseSnapshot(): PlayerState {
  // Hydrate once on first client read; emitCoarse rebuilds the cached snapshot
  // only when the offer actually appears (so getSnapshot stays stable otherwise).
  if (!resumeHydrated) {
    hydrateResume();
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
  shuffle: false,
  repeat: "off",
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

/** Coarse player state — status, current track, queue index. Does NOT tick. */
export function usePlayerState(): PlayerState {
  return useSyncExternalStore(subscribeCoarse, getCoarseSnapshot, () => SERVER_COARSE);
}

/**
 * Position clock on its OWN narrow subscription, coalesced to ~4 Hz.
 * Mount this only in leaf chrome (mini bar, full player progress) — never in
 * a chat-tree parent, or the whole list re-renders on every tick.
 */
export function usePlayerPosition(): PlayerPosition {
  return useSyncExternalStore(subscribePosition, getPositionSnapshot, () => SERVER_POSITION);
}

/** True when `ref` is the engine's current track (playing or paused on it). */
export function isCurrentTrack(ref: Pick<MusicTrack, "provider" | "trackId"> | null | undefined): boolean {
  if (!ref || !current) return false;
  return current.provider === ref.provider && current.trackId === ref.trackId;
}

/**
 * Voice notes share the engine but must not open the music mini/full chrome —
 * they already have an in-bubble transport. Detected by the matchat artist label
 * VoicePlayer stamps (and title fallback).
 */
export function isVoiceMessageTrack(track: MusicTrack | null | undefined): boolean {
  if (!track || track.provider !== "matchat") return false;
  return track.artist === "Voice message" || track.title === "Voice message";
}

/** Music chrome (mini bar / full sheet / queue) should show for this track. */
export function isMusicChromeTrack(track: MusicTrack | null | undefined): boolean {
  return !!track && !isVoiceMessageTrack(track);
}

/** Build a matchat library ref from a chat audio attachment + a playable URL. */
export function matchatTrackFromAttachment(
  a: {
    id: string;
    filename?: string | null;
    duration?: number | null;
    url?: string | null;
  },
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
