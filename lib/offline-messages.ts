"use client";
import { isTempId, type MessageRow } from "@/lib/chat-format";

/** Bounded, account-scoped read cache. Never store secret-chat or timed rows. */
export const OFFLINE_CACHE_PREFIX = "matchat:offline:messages:";
export const OFFLINE_MAX_CHATS = 10;
export const OFFLINE_MAX_MESSAGES = 50;
export const OFFLINE_MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000;

type Entry = { chatId: string; savedAt: number; rows: MessageRow[] };

function readEntries(storage: Storage, userId: string, now: number): Entry[] {
  try {
    const parsed: unknown = JSON.parse(storage.getItem(OFFLINE_CACHE_PREFIX + userId) ?? "[]");
    if (!Array.isArray(parsed)) return [];
    return parsed.filter((entry): entry is Entry =>
      !!entry && typeof entry.chatId === "string" && typeof entry.savedAt === "number" &&
      entry.savedAt <= now && now - entry.savedAt <= OFFLINE_MAX_AGE_MS && Array.isArray(entry.rows)
    ).slice(0, OFFLINE_MAX_CHATS);
  } catch { return []; }
}

export function saveOfflineMessages(storage: Storage, userId: string, chatId: string, rows: MessageRow[], now = Date.now()): boolean {
  const safe = rows.filter((row) => row.chatId === chatId && !isTempId(row.id) && !row.pending && !row.failed && !row.timedSeconds && !row.timedOpenedAt && !row.secretKeyMessage && !row.secretLocked).slice(-OFFLINE_MAX_MESSAGES);
  const entries = readEntries(storage, userId, now).filter((entry) => entry.chatId !== chatId);
  try {
    storage.setItem(OFFLINE_CACHE_PREFIX + userId, JSON.stringify([{ chatId, savedAt: now, rows: safe }, ...entries].slice(0, OFFLINE_MAX_CHATS)));
    return true;
  } catch { return false; }
}

export function loadOfflineMessages(storage: Storage, userId: string, chatId: string, now = Date.now()): MessageRow[] | null {
  const entry = readEntries(storage, userId, now).find((item) => item.chatId === chatId);
  if (!entry) return null;
  // Storage can be edited or corrupted: reapply security and size bounds on read.
  return entry.rows.filter((row) => row && row.chatId === chatId && typeof row.id === "string" && !isTempId(row.id) && !row.pending && !row.failed && !row.timedSeconds && !row.timedOpenedAt && !row.secretKeyMessage && !row.secretLocked).slice(-OFFLINE_MAX_MESSAGES);
}

export function clearOfflineMessages(storage: Storage): void {
  try {
    for (let i = storage.length - 1; i >= 0; i--) {
      const key = storage.key(i);
      if (key?.startsWith(OFFLINE_CACHE_PREFIX)) storage.removeItem(key);
    }
  } catch { /* storage unavailable */ }
}
