"use client";

/** Each item gets its own key so two tabs cannot overwrite each other's sends.
 * Server-side clientKey idempotency makes concurrent replay safe. Secret and
 * timed messages are deliberately refused by the caller rather than persisted.
 */
export const OFFLINE_SEND_PREFIX = "matchat:offline:send:";
export const OFFLINE_SEND_CHANGED = "matchat:offline-send-changed";
export const OFFLINE_SEND_LIMIT = 100;
export interface QueuedSend {
  userId: string;
  chatId: string;
  clientKey: string;
  createdAt: number;
  body: Record<string, unknown>;
  error: string | null;
}

const keyFor = (userId: string, clientKey: string) => `${OFFLINE_SEND_PREFIX}${encodeURIComponent(userId)}:${encodeURIComponent(clientKey)}`;
const prefixFor = (userId: string) => `${OFFLINE_SEND_PREFIX}${encodeURIComponent(userId)}:`;

export function listQueuedSends(storage: Storage, userId: string): QueuedSend[] {
  const entries: QueuedSend[] = [];
  try {
    for (let i = 0; i < storage.length; i++) {
      const key = storage.key(i);
      if (!key?.startsWith(prefixFor(userId))) continue;
      try {
        const item = JSON.parse(storage.getItem(key) ?? "null") as QueuedSend | null;
        if (item && item.userId === userId && typeof item.chatId === "string" && typeof item.clientKey === "string" && key === keyFor(userId, item.clientKey) && typeof item.createdAt === "number" && item.body && typeof item.body === "object" && item.body.chatId === item.chatId && item.body.clientKey === item.clientKey) entries.push(item);
      } catch { /* ignore corrupted entries */ }
    }
  } catch { return []; }
  return entries.sort((a, b) => a.createdAt - b.createdAt || a.clientKey.localeCompare(b.clientKey));
}

export function saveQueuedSend(storage: Storage, entry: QueuedSend): void {
  const key = keyFor(entry.userId, entry.clientKey);
  if (!storage.getItem(key) && listQueuedSends(storage, entry.userId).length >= OFFLINE_SEND_LIMIT) throw new Error("Offline send queue is full. Reconnect or discard a queued message.");
  storage.setItem(key, JSON.stringify(entry)); // quota errors must reach the composer
}

export function removeQueuedSend(storage: Storage, entry: Pick<QueuedSend, "userId" | "clientKey">): void {
  storage.removeItem(keyFor(entry.userId, entry.clientKey));
}

export function notifyQueueChanged(): void {
  window.dispatchEvent(new Event(OFFLINE_SEND_CHANGED));
}
