"use client";
import { useCallback, useEffect, useState } from "react";

/**
 * Download-before-open: every media file is fetched to a local Blob FIRST and
 * only then handed to an <img>/<video>/<audio> or the full-screen viewer.
 *
 * Why this exists: a timed/self-destructing clip whose countdown starts on open
 * used to spend its whole window buffering on a slow connection — the file
 * arrived after the timer had already killed the message. Downloading the bytes
 * BEFORE the clock starts (see the prepare/confirm open-timed flow) fixes that,
 * and as a bonus every other file gets instant, stall-free playback from the
 * local copy and an honest progress bar instead of a frozen spinner.
 *
 * The cache is deliberately process-lifetime and bounded: entries are plain
 * object URLs (no service worker, no IndexedDB), evicted least-recently-used
 * so a long session cannot grow without end. A revoked URL only means "load it
 * again on demand" — nothing is lost but a re-download.
 */

export interface MediaProgress {
  /** Bytes received so far. */
  loaded: number;
  /** Total bytes when the server told us (Content-Length), else null. */
  total: number | null;
}

/** 0..1, or null when the size is unknown (indeterminate progress). */
export function progressFraction(p: MediaProgress | null): number | null {
  if (!p || !p.total || p.total <= 0) return null;
  return Math.min(1, p.loaded / p.total);
}

/** "1.2 MB / 4.5 MB" or just "1.2 MB" when the total is unknown. */
export function progressBytesLabel(p: MediaProgress | null): string {
  if (!p) return "";
  const loaded = formatBytes(p.loaded);
  return p.total ? `${loaded} / ${formatBytes(p.total)}` : loaded;
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

type CacheEntry = { blobUrl: string; bytes: number; at: number };

/** Completed downloads: source URL → object URL of the local Blob. */
const cache = new Map<string, CacheEntry>();
/** Downloads in flight, keyed by source URL so everyone awaits the same one. */
const inflight = new Map<string, Promise<string>>();

/** Bounded cache: past either limit the least-recently-used entry is dropped. */
const MAX_ENTRIES = 40;
const MAX_TRACKED_BYTES = 200 * 1024 * 1024;
let trackedBytes = 0;

function store(url: string, blobUrl: string, bytes: number): void {
  const existing = cache.get(url);
  if (existing) {
    trackedBytes -= existing.bytes;
    URL.revokeObjectURL(existing.blobUrl);
  }
  cache.set(url, { blobUrl, bytes, at: Date.now() });
  trackedBytes += bytes;
  evict();
}

function evict(): void {
  while (cache.size > MAX_ENTRIES || trackedBytes > MAX_TRACKED_BYTES) {
    // Find the least-recently-used entry (Map preserves insertion order; a
    // get() re-inserts, making the first entry the oldest touched).
    let oldest: string | null = null;
    let oldestAt = Infinity;
    for (const [key, entry] of cache) {
      if (entry.at < oldestAt) {
        oldestAt = entry.at;
        oldest = key;
      }
    }
    if (oldest === null) break;
    const entry = cache.get(oldest)!;
    cache.delete(oldest);
    trackedBytes -= entry.bytes;
    URL.revokeObjectURL(entry.blobUrl);
  }
}

/**
 * A transform applied to the downloaded bytes before they are cached.
 *
 * This is how a secret chat's attachment is opened: the object in storage is
 * ciphertext, and the bytes a player or an <img> needs are the plaintext. The
 * transform runs once, at the end of the download, and the CACHE HOLDS THE
 * RESULT — so a decrypted file is never re-decrypted, and, more importantly, the
 * ciphertext never reaches a component that would put it in a `src` attribute.
 *
 * `tag` is part of the cache key precisely because the result differs: the same
 * URL loaded plain and loaded through a transform are two different files as far
 * as a renderer is concerned, and sharing one entry between them is how a
 * ciphertext ends up on screen.
 */
export interface MediaTransform {
  tag: string;
  run: (blob: Blob) => Promise<Blob>;
}

/** Where a download's result lives: the URL alone, or namespaced by transform. */
function cacheKey(url: string, transform?: MediaTransform | null): string {
  return transform ? `${transform.tag}\u0000${url}` : url;
}

/** The local object URL if this file is already fully downloaded. */
export function cachedMediaUrl(
  url: string | null | undefined,
  transform?: MediaTransform | null
): string | null {
  if (!url) return null;
  const entry = cache.get(cacheKey(url, transform));
  if (!entry) return null;
  entry.at = Date.now();
  return entry.blobUrl;
}

/** True while the file is still downloading. */
export function isMediaLoading(url: string, transform?: MediaTransform | null): boolean {
  return inflight.has(cacheKey(url, transform));
}

/**
 * URLs whose pre-download failed and which are therefore allowed to stream
 * directly. Timed media normally refuses to render anything but a fully local
 * copy; when the pre-download itself proves impossible (a store that will not
 * serve CORS to fetch), streaming beats a permanently dead tile.
 */
const streamFallbackUrls = new Set<string>();

/** Mark a URL as allowed to stream after its pre-download failed. */
export function allowStreamFallback(url: string): void {
  streamFallbackUrls.add(url);
}

/** Whether this URL may be streamed instead of waiting for a local copy. */
export function mayStreamFallback(url: string): boolean {
  return streamFallbackUrls.has(url);
}

/**
 * Why a download failed, in a shape a caller can act on.
 *
 * `status` is the HTTP answer when there was one (403/404 from our own file
 * route are the two worth telling apart: one is "you may not read this", the
 * other is "the object is gone"), and null when the request never completed —
 * which is what a store that refuses CORS looks like from in here.
 */
export class MediaLoadError extends Error {
  constructor(
    message: string,
    readonly status: number | null,
    readonly url: string
  ) {
    super(message);
    this.name = "MediaLoadError";
  }
}

/**
 * Is this URL on another origin?
 *
 * This decides whether a failed download is worth falling back from, and the
 * distinction is a browser rule rather than a preference: `fetch()` on a
 * cross-origin URL is refused without the store's CORS blessing, while the very
 * same URL in an `<img>`/`<video>` `src` needs no such blessing. An object store
 * with no CORS rule therefore breaks download-before-open and nothing else —
 * which is exactly the shape of "the thumbnail shows, opening it does not".
 */
function isCrossOrigin(url: string): boolean {
  if (typeof window === "undefined") return false;
  try {
    return new URL(url, window.location.href).origin !== window.location.origin;
  } catch {
    return false;
  }
}

/**
 * Download a file completely and resolve to a local object URL for its bytes.
 *
 * Progress is reported via streaming reads whenever the response body can be
 * read (same-origin always; cross-origin stores only when their CORS policy
 * exposes the response). When the length is unknown the fraction stays null and
 * the caller shows an indeterminate indicator plus the bytes received so far.
 *
 * Concurrent callers for the same URL share one request. The promise rejects
 * on network/HTTP failure — callers decide whether to fall back to streaming
 * the original URL (fine for ordinary media, refused for timed media).
 */
export function loadMedia(
  url: string,
  onProgress?: (p: MediaProgress) => void,
  transform?: MediaTransform | null
): Promise<string> {
  const key = cacheKey(url, transform);
  const hit = cachedMediaUrl(url, transform);
  if (hit) {
    onProgress?.({ loaded: 1, total: 1 });
    return Promise.resolve(hit);
  }
  const existing = inflight.get(key);
  if (existing) return existing;

  const task = (async () => {
    const res = await fetch(url, { credentials: "same-origin" });
    if (!res.ok) {
      throw new MediaLoadError(
        `Couldn't load the file (${res.status})`,
        res.status,
        url
      );
    }

    const totalHeader = res.headers.get("Content-Length");
    const total =
      totalHeader && Number(totalHeader) > 0 ? Number(totalHeader) : null;
    const contentType = res.headers.get("Content-Type") || "application/octet-stream";

    /**
     * Cache the bytes a renderer will actually use. A transform failure is a
     * failure of the whole load — for a secret attachment that means "this
     * device cannot open this file", and the caller shows the locked tile rather
     * than falling back to the undecryptable original.
     */
    const finish = async (raw: Blob): Promise<string> => {
      const out = transform ? await transform.run(raw) : raw;
      const blobUrl = URL.createObjectURL(out);
      store(key, blobUrl, out.size);
      return blobUrl;
    };

    if (!res.body) {
      // Very old browsers: no streaming reader, but arrayBuffer() still
      // downloads the whole thing before resolving — which is the contract.
      const buf = new Uint8Array(await res.arrayBuffer());
      onProgress?.({ loaded: buf.byteLength, total: total ?? buf.byteLength });
      return finish(new Blob([buf], { type: contentType }));
    }

    const reader = res.body.getReader();
    const chunks: BlobPart[] = [];
    let loaded = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      chunks.push(value as unknown as BlobPart);
      loaded += value.byteLength;
      onProgress?.({ loaded, total });
    }
    const blobUrl = await finish(new Blob(chunks, { type: contentType }));
    onProgress?.({ loaded, total: total ?? loaded });
    return blobUrl;
  })();

  /*
   * A download that fails on a CROSS-ORIGIN url is marked streamable right here —
   * the one place that knows it failed. Callers must not have to remember to do
   * it, because the failure this covers is invisible from the outside: a store
   * with no CORS rule refuses `fetch()` while serving the very same URL to an
   * <img>/<video> src, so the thumbnail in the bubble renders and the viewer
   * beside it says "couldn't download". Streaming is the recovery.
   *
   * Same-origin failures are deliberately NOT marked: /api/files/… answered 403
   * or 404, and handing the same URL to an <img> would fail identically while
   * hiding which of the two it was. Those get a retry and the status.
   */
  const tracked = task
    .catch((err: unknown) => {
      if (isCrossOrigin(url)) allowStreamFallback(url);
      throw err instanceof MediaLoadError
        ? err
        : new MediaLoadError(
            err instanceof Error ? err.message : "Couldn't load the file",
            null,
            url
          );
    })
    .finally(() => {
      inflight.delete(key);
    });

  inflight.set(key, tracked);
  return tracked;
}

/* ── React binding ────────────────────────────────────────────────────────── */

export interface UseMediaUrlState {
  /** Local object URL once the file is fully downloaded, else null. */
  blobUrl: string | null;
  /** Non-null while downloading. */
  progress: MediaProgress | null;
  /** True when the download failed (caller may fall back to streaming). */
  error: boolean;
  /**
   * What the failure was, for the line under "Couldn't download". The HTTP
   * status when the server answered, so a 403 ("you may not read this") and a
   * 404 ("the object is gone") are distinguishable instead of both reading as
   * "check your connection" — advice that is wrong for both of them.
   */
  errorDetail: string | null;
  /**
   * Start (or join) the download. Resolves to the local object URL on success
   * or null on failure — so a play/open tap can await it and act on the
   * outcome instead of watching state settle.
   */
  load: () => Promise<string | null>;
}

/**
 * Download-on-demand binding for players and cards.
 *
 * `immediate: true` starts the download on mount (used by timed media, whose
 * bytes must be local before anything is allowed on screen, and by the
 * full-screen viewer for whatever it is showing). Otherwise `load()` is called
 * from a play/open tap and the caller renders progress until `blobUrl` lands.
 */
export function useMediaUrl(
  url: string | null | undefined,
  opts: { immediate?: boolean; transform?: MediaTransform | null } = {}
): UseMediaUrlState {
  const { immediate = false, transform = null } = opts;

  const [blobUrl, setBlobUrl] = useState<string | null>(() => cachedMediaUrl(url, transform));
  const [progress, setProgress] = useState<MediaProgress | null>(null);
  const [error, setError] = useState(false);
  const [errorDetail, setErrorDetail] = useState<string | null>(null);
  // Track the URL the state belongs to, so a prop change resets cleanly.
  const [forUrl, setForUrl] = useState(url);

  if (forUrl !== url) {
    setForUrl(url);
    setBlobUrl(cachedMediaUrl(url, transform));
    setProgress(null);
    setError(false);
    setErrorDetail(null);
  }

  const load = useCallback((): Promise<string | null> => {
    if (!url) return Promise.resolve(null);
    const hit = cachedMediaUrl(url, transform);
    if (hit) {
      setBlobUrl(hit);
      return Promise.resolve(hit);
    }
    setError(false);
    setErrorDetail(null);
    setProgress((p) => p ?? { loaded: 0, total: null });
    return loadMedia(url, (p) => setProgress(p), transform)
      .then((local) => {
        setProgress(null);
        setBlobUrl(local);
        return local;
      })
      .catch((err: unknown) => {
        setProgress(null);
        setError(true);
        // The status, when the server gave one. "Check your connection" is the
        // wrong thing to print for a 403 or a 404, and those are the two a
        // deployment actually hits when an object was swept or an authorization
        // rule changed.
        const status = err instanceof MediaLoadError ? err.status : null;
        setErrorDetail(status === null ? null : `The server answered ${status}.`);
        return null;
      });
    // `transform` is a dep, so a caller must memoize it (see use-secret-media.ts):
    // a fresh object every render would re-arm the download effect below on every
    // keystroke upstream. The loader dedups in-flight requests, so the cost of
    // getting that wrong is churn, not a second download.
  }, [url, transform]);

  useEffect(() => {
    if (!immediate || !url || blobUrl) return;
    let cancelled = false;
    // Deferred one tick out of the effect body: `load` updates progress state
    // synchronously, and that belongs in a callback tick, not the render pass.
    // (loadMedia dedups in-flight requests, so a double fire is harmless.)
    const t = window.setTimeout(() => {
      if (!cancelled) void load();
    }, 0);
    return () => {
      cancelled = true;
      window.clearTimeout(t);
    };
  }, [immediate, url, blobUrl, load]);

  return { blobUrl, progress, error, errorDetail, load };
}

/** Normalised peak amplitudes for equal slices of decoded PCM audio. */
export function audioPeaks(channels: Float32Array[], count = 22): number[] {
  if (!Number.isInteger(count) || count < 1 || count > 256) return [];
  const length = Math.max(0, ...channels.map((channel) => channel.length));
  if (!length) return Array(count).fill(0);
  const peaks = Array(count).fill(0) as number[];
  for (const channel of channels) {
    for (let i = 0; i < channel.length; i++) {
      const value = Math.abs(channel[i]);
      const bucket = Math.min(count - 1, Math.floor(i * count / length));
      if (Number.isFinite(value)) peaks[bucket] = Math.max(peaks[bucket], value);
    }
  }
  const max = Math.max(...peaks);
  return max > 0 ? peaks.map((peak) => Math.min(1, peak / max)) : peaks;
}
