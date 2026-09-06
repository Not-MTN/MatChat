"use client";

import { useSyncExternalStore } from "react";

/**
 * "Frequently used" memory for the pickers — emoji, reactions, stickers and
 * GIFs — the way Telegram keeps a most-used row at the top of each panel.
 *
 * Every pick bumps a per-item counter; the list is ordered by count, then by
 * recency, so the things you actually send float to the front instead of
 * merely the last thing you tapped. Stored in localStorage (per browser, no
 * server round-trip) and broadcast with a window event so every open picker
 * updates the moment another one records a pick.
 */

export type RecentKind = "emoji" | "reaction" | "sticker" | "gif";

export interface RecentEntry {
  /** Emoji character, or the URL of a sticker/GIF. */
  id: string;
  count: number;
  lastUsed: number;
  /** Extra data needed to re-send a sticker/GIF (dimensions, label…). */
  meta?: Record<string, unknown>;
}

const STORAGE_PREFIX = "matchat:recent:";
const CHANGE_EVENT = "matchat:recent-change";
const MAX_ENTRIES: Record<RecentKind, number> = {
  emoji: 48,
  reaction: 24,
  sticker: 30,
  gif: 24,
};

function keyFor(kind: RecentKind) {
  return `${STORAGE_PREFIX}${kind}`;
}

function read(kind: RecentKind): RecentEntry[] {
  if (typeof window === "undefined") return [];
  try {
    const raw = window.localStorage.getItem(keyFor(kind));
    if (!raw) return [];
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(
      (e): e is RecentEntry =>
        !!e && typeof e === "object" && typeof (e as RecentEntry).id === "string" && typeof (e as RecentEntry).count === "number"
    );
  } catch {
    return [];
  }
}

function write(kind: RecentKind, entries: RecentEntry[]) {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(keyFor(kind), JSON.stringify(entries));
  } catch {
    // Quota / private mode — recents are a convenience, never fatal.
  }
  try {
    const Ctor = window.CustomEvent ?? globalThis.CustomEvent;
    window.dispatchEvent(new Ctor(CHANGE_EVENT, { detail: { kind } }));
  } catch {
    // Non-browser DOM without CustomEvent — listeners simply won't be nudged.
  }
}

/** Most used first; ties broken by whichever was used most recently. */
function sortEntries(entries: RecentEntry[]): RecentEntry[] {
  return [...entries].sort((a, b) => b.count - a.count || b.lastUsed - a.lastUsed);
}

/** Record one use of `id`. Safe to call on the server (no-op). */
export function recordRecent(kind: RecentKind, id: string, meta?: Record<string, unknown>) {
  if (typeof window === "undefined" || !id) return;
  const entries = read(kind);
  const now = Date.now();
  const existing = entries.find((e) => e.id === id);
  if (existing) {
    existing.count += 1;
    existing.lastUsed = now;
    if (meta) existing.meta = { ...existing.meta, ...meta };
  } else {
    entries.push({ id, count: 1, lastUsed: now, meta });
  }
  // Keep the list bounded; drop whatever is used least (and longest ago).
  const trimmed = sortEntries(entries).slice(0, MAX_ENTRIES[kind]);
  write(kind, trimmed);
}

/** Forget everything of one kind (used by the "clear" affordance). */
export function clearRecent(kind: RecentKind) {
  write(kind, []);
}

/** Ordered recents of a kind, most used first. */
export function getRecent(kind: RecentKind): RecentEntry[] {
  return sortEntries(read(kind));
}

/* Snapshot cache so useSyncExternalStore gets a stable reference until the
 * underlying storage actually changes. */
const snapshots = new Map<RecentKind, { raw: string | null; value: RecentEntry[] }>();
const EMPTY: RecentEntry[] = [];

function snapshot(kind: RecentKind): RecentEntry[] {
  if (typeof window === "undefined") return EMPTY;
  let raw: string | null = null;
  try {
    raw = window.localStorage.getItem(keyFor(kind));
  } catch {
    raw = null;
  }
  const cached = snapshots.get(kind);
  if (cached && cached.raw === raw) return cached.value;
  const value = sortEntries(read(kind));
  snapshots.set(kind, { raw, value });
  return value;
}

function subscribe(kind: RecentKind, onChange: () => void) {
  const onCustom = (event: Event) => {
    const detail = (event as CustomEvent<{ kind?: RecentKind }>).detail;
    if (!detail?.kind || detail.kind === kind) onChange();
  };
  const onStorage = (event: StorageEvent) => {
    if (!event.key || event.key === keyFor(kind)) onChange();
  };
  window.addEventListener(CHANGE_EVENT, onCustom);
  window.addEventListener("storage", onStorage);
  return () => {
    window.removeEventListener(CHANGE_EVENT, onCustom);
    window.removeEventListener("storage", onStorage);
  };
}

/**
 * Live view of the recents for one kind. Empty on the server and during
 * hydration (so SSR markup matches), then filled in on the client.
 */
export function useRecent(kind: RecentKind): RecentEntry[] {
  return useSyncExternalStore(
    (cb) => subscribe(kind, cb),
    () => snapshot(kind),
    () => EMPTY
  );
}

/**
 * Quick-reaction strip: the user's most-used reactions, topped up with the
 * defaults so there are always `size` choices (and never a duplicate).
 */
export function mergeQuickReactions(recent: RecentEntry[], defaults: string[], size = 6): string[] {
  const out: string[] = [];
  for (const e of recent) {
    if (out.length >= size) break;
    if (!out.includes(e.id)) out.push(e.id);
  }
  for (const d of defaults) {
    if (out.length >= size) break;
    if (!out.includes(d)) out.push(d);
  }
  return out;
}
