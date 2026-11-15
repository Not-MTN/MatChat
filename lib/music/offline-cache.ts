"use client";

import { useSyncExternalStore } from "react";
import type { MusicTrack } from "@/lib/player";

/**
 * Offline Track Caching via browser CacheStorage (`matchat-music-offline-v1`).
 * Allows users to save MatChat tracks & artwork locally on their device for
 * zero-buffering and offline playback with $0 server bandwidth on repeat plays.
 */

const CACHE_NAME = "matchat-music-offline-v1";
const META_KEY = "matchat:music:offline-meta:v1";

export type OfflineCachedEntry = {
  key: string;
  track: MusicTrack;
  audioUrl: string;
  sizeBytes: number;
  cachedAt: string;
};

let entries: OfflineCachedEntry[] = [];
const EMPTY_ENTRIES: OfflineCachedEntry[] = [];
let hydrated = false;
const blobUrlCache = new Map<string, string>();
const listeners = new Set<() => void>();

function trackKey(ref: Pick<MusicTrack, "provider" | "trackId">): string {
  return `${ref.provider}:${ref.trackId}`;
}

function emit() {
  entries = [...entries];
  for (const cb of listeners) cb();
}

function hydrate() {
  if (hydrated || typeof window === "undefined") return;
  hydrated = true;
  try {
    const raw = localStorage.getItem(META_KEY);
    if (!raw) return;
    const parsed = JSON.parse(raw);
    if (Array.isArray(parsed)) {
      entries = parsed.filter(
        (e): e is OfflineCachedEntry =>
          !!e && typeof e.key === "string" && !!e.track && typeof e.audioUrl === "string"
      );
    }
  } catch {}
}

function persist() {
  if (typeof window === "undefined") return;
  try {
    localStorage.setItem(META_KEY, JSON.stringify(entries));
  } catch {}
}

export function isTrackCachedOffline(
  ref: Pick<MusicTrack, "provider" | "trackId"> | null | undefined
): boolean {
  if (!ref) return false;
  hydrate();
  const k = trackKey(ref);
  return entries.some((e) => e.key === k);
}

/** Ask the browser to reduce automatic eviction; this is a request, not a guarantee. */
export async function requestOfflinePersistence(): Promise<boolean | null> {
  if (typeof navigator === "undefined" || !navigator.storage?.persist) return null;
  try { return await navigator.storage.persist(); } catch { return null; }
}

export async function cacheTrackOffline(track: MusicTrack, onProgress?: (fraction: number | null) => void): Promise<boolean> {
  if (typeof window === "undefined" || !("caches" in window)) return false;
  hydrate();
  const audioUrl = track.sourceUrl?.trim() || track.previewUrl?.trim();
  if (!audioUrl) return false;

  try {
    const cache = await window.caches.open(CACHE_NAME);
    const audioRes = await fetch(audioUrl, { credentials: "same-origin" });
    if (!audioRes.ok) return false;
    const cloned = audioRes.clone();
    const total = Number(audioRes.headers.get("content-length"));
    let sizeBytes = 0;
    onProgress?.(null);
    if (cloned.body) {
      const reader = cloned.body.getReader();
      while (true) {
        const { value, done } = await reader.read();
        if (done) break;
        sizeBytes += value.byteLength;
        onProgress?.(Number.isFinite(total) && total > 0 ? Math.min(1, sizeBytes / total) : null);
      }
    } else {
      sizeBytes = (await cloned.blob()).size;
    }
    await cache.put(audioUrl, audioRes);

    if (track.artworkUrl) {
      await fetch(track.artworkUrl, { credentials: "same-origin" })
        .then((r) => (r.ok ? cache.put(track.artworkUrl!, r) : undefined))
        .catch(() => {});
    }

    const key = trackKey(track);
    entries = entries.filter((e) => e.key !== key);
    entries.unshift({
      key,
      track,
      audioUrl,
      sizeBytes,
      cachedAt: new Date().toISOString(),
    });
    persist();
    emit();
    return true;
  } catch {
    return false;
  }
}

export async function removeTrackOffline(
  ref: Pick<MusicTrack, "provider" | "trackId">
): Promise<void> {
  if (typeof window === "undefined") return;
  hydrate();
  const key = trackKey(ref);
  const found = entries.find((e) => e.key === key);
  entries = entries.filter((e) => e.key !== key);

  const existingBlob = blobUrlCache.get(key);
  if (existingBlob) {
    try {
      URL.revokeObjectURL(existingBlob);
    } catch {}
    blobUrlCache.delete(key);
  }

  if (found && "caches" in window) {
    try {
      const cache = await window.caches.open(CACHE_NAME);
      await cache.delete(found.audioUrl);
    } catch {}
  }

  persist();
  emit();
}

export async function clearAllOfflineTracks(): Promise<void> {
  if (typeof window === "undefined") return;
  hydrate();
  for (const url of blobUrlCache.values()) {
    try {
      URL.revokeObjectURL(url);
    } catch {}
  }
  blobUrlCache.clear();
  entries = [];
  if ("caches" in window) {
    try {
      await window.caches.delete(CACHE_NAME);
    } catch {}
  }
  persist();
  emit();
}

/**
 * Resolve an instant local `blob:` URL from CacheStorage if this track was
 * downloaded for offline listening. Returns `null` if not cached.
 */
export async function resolveOfflineBlobUrl(
  ref: Pick<MusicTrack, "provider" | "trackId">
): Promise<string | null> {
  if (typeof window === "undefined" || !("caches" in window)) return null;
  hydrate();
  const key = trackKey(ref);
  const found = entries.find((e) => e.key === key);
  if (!found) return null;

  const memo = blobUrlCache.get(key);
  if (memo) return memo;

  try {
    const cache = await window.caches.open(CACHE_NAME);
    const match = await cache.match(found.audioUrl);
    if (!match) {
      // Storage may have been evicted while localStorage survived. Only prune
      // the exact entry checked: a newer download must not be removed by this
      // asynchronous lookup. Storage failures are caught below, not treated as
      // eviction. Playback then falls back to the network as usual.
      if (entries.includes(found)) {
        entries = entries.filter((entry) => entry !== found);
        persist();
        emit();
      }
      return null;
    }
    const blob = await match.blob();
    const objUrl = URL.createObjectURL(blob);
    blobUrlCache.set(key, objUrl);
    return objUrl;
  } catch {
    return null;
  }
}

export function getOfflineEntries(): OfflineCachedEntry[] {
  hydrate();
  return entries;
}

function subscribe(cb: () => void): () => void {
  listeners.add(cb);
  return () => {
    listeners.delete(cb);
  };
}

export function useOfflineTracks(): OfflineCachedEntry[] {
  return useSyncExternalStore(subscribe, getOfflineEntries, () => EMPTY_ENTRIES);
}
