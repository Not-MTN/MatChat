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

/** The local object URL if this file is already fully downloaded. */
export function cachedMediaUrl(url: string | null | undefined): string | null {
  if (!url) return null;
  const entry = cache.get(url);
  if (!entry) return null;
  entry.at = Date.now();
  return entry.blobUrl;
}

/** True while the file is still downloading. */
export function isMediaLoading(url: string): boolean {
  return inflight.has(url);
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
  onProgress?: (p: MediaProgress) => void
): Promise<string> {
  const hit = cachedMediaUrl(url);
  if (hit) {
    onProgress?.({ loaded: 1, total: 1 });
    return Promise.resolve(hit);
  }
  const existing = inflight.get(url);
  if (existing) return existing;

  const task = (async () => {
    const res = await fetch(url, { credentials: "same-origin" });
    if (!res.ok) throw new Error(`Couldn't load the file (${res.status})`);

    const totalHeader = res.headers.get("Content-Length");
    const total =
      totalHeader && Number(totalHeader) > 0 ? Number(totalHeader) : null;
    const contentType = res.headers.get("Content-Type") || "application/octet-stream";

    if (!res.body) {
      // Very old browsers: no streaming reader, but arrayBuffer() still
      // downloads the whole thing before resolving — which is the contract.
      const buf = new Uint8Array(await res.arrayBuffer());
      onProgress?.({ loaded: buf.byteLength, total: total ?? buf.byteLength });
      const blobUrl = URL.createObjectURL(new Blob([buf], { type: contentType }));
      store(url, blobUrl, buf.byteLength);
      return blobUrl;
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
    const blobUrl = URL.createObjectURL(new Blob(chunks, { type: contentType }));
    store(url, blobUrl, loaded);
    onProgress?.({ loaded, total: total ?? loaded });
    return blobUrl;
  })();

  inflight.set(
    url,
    task.finally(() => {
      inflight.delete(url);
    })
  );
  return inflight.get(url)!;
}

/** Kick off (or join) a download without caring about its result yet. */
export function warmMedia(url: string): void {
  void loadMedia(url).catch(() => {
    /* a failed warm-up just means the next open retries it */
  });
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
  opts: { immediate?: boolean } = {}
): UseMediaUrlState {
  const { immediate = false } = opts;
  const [blobUrl, setBlobUrl] = useState<string | null>(() => cachedMediaUrl(url));
  const [progress, setProgress] = useState<MediaProgress | null>(null);
  const [error, setError] = useState(false);
  // Track the URL the state belongs to, so a prop change resets cleanly.
  const [forUrl, setForUrl] = useState(url);

  if (forUrl !== url) {
    setForUrl(url);
    setBlobUrl(cachedMediaUrl(url));
    setProgress(null);
    setError(false);
  }

  const load = useCallback((): Promise<string | null> => {
    if (!url) return Promise.resolve(null);
    const hit = cachedMediaUrl(url);
    if (hit) {
      setBlobUrl(hit);
      return Promise.resolve(hit);
    }
    setError(false);
    setProgress((p) => p ?? { loaded: 0, total: null });
    return loadMedia(url, (p) => setProgress(p))
      .then((local) => {
        setProgress(null);
        setBlobUrl(local);
        return local;
      })
      .catch(() => {
        setProgress(null);
        setError(true);
        return null;
      });
  }, [url]);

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

  return { blobUrl, progress, error, load };
}
