/**
 * A local, in-memory search index of the secret messages THIS device has already
 * decrypted.
 *
 * Why it has to be here. Message search runs on the server, over a column the
 * server can read — and in a secret chat that column holds ciphertext, so the
 * server cannot search it and correctly returns nothing. Sending the plaintext
 * up to be indexed would undo the encryption, so the only honest place to search
 * a secret chat is the device that can read it.
 *
 * Which fixes the feature and also bounds it, and the bound is worth stating
 * plainly: this index only knows what has already been decrypted on this device,
 * which means what you have scrolled through. Open a secret chat and its visible
 * history becomes searchable; a conversation you have never opened on this device
 * is not in here and will not appear. That is not a bug to fix — the alternative
 * is decrypting the entire history of every secret chat into memory at startup.
 *
 * Privacy notes, because this module holds plaintext:
 *
 *   • Memory only. Nothing is written to localStorage, IndexedDB or disk, so the
 *     plaintext does not outlive the tab. The React Query cache already holds the
 *     same strings for rendering; this adds no new place they live.
 *   • Per-chat, and clearable. Leaving or deleting a chat drops its entries.
 *   • Bounded per chat, oldest first, so a long conversation cannot grow this
 *     without limit.
 *
 * Matching is a case-insensitive substring scan with no stemming and no
 * fuzzy matching. At this size that is the right trade: the corpus is one
 * person's recent reading, and a search that quietly misses a word because of a
 * stemmer is worse than one that is plainly literal.
 */

/** One indexed message. Text is the DECRYPTED content. */
export interface SecretSearchEntry {
  messageId: string;
  chatId: string;
  senderId: string;
  /** Sender's display name at index time, for the result row. */
  senderName: string | null;
  /** Decrypted text. Never leaves this process. */
  text: string;
  createdAt: string;
}

/** Cap per chat: roughly a long weekend of a busy conversation. */
export const SECRET_INDEX_MAX_PER_CHAT = 4_000;
/** How many results a search returns, newest-matching first. */
export const SECRET_INDEX_MAX_RESULTS = 50;

const byChat = new Map<string, SecretSearchEntry[]>();
const listeners = new Set<() => void>();

function notify(): void {
  for (const fn of listeners) {
    try {
      fn();
    } catch {
      // A listener that throws must not stop the others, and must not break the
      // render that triggered the index write.
    }
  }
}

/** Subscribe to index changes; returns the unsubscribe function. */
export function subscribeSecretIndex(fn: () => void): () => void {
  listeners.add(fn);
  return () => {
    listeners.delete(fn);
  };
}

/**
 * Add decrypted messages to the index.
 *
 * Idempotent by message id: the same page is decrypted again on every poll, and
 * re-adding it must not duplicate results or churn the cap.
 */
export function indexSecretMessages(rows: readonly SecretSearchEntry[]): void {
  let changed = false;
  for (const row of rows) {
    if (!row.text || !row.messageId || !row.chatId) continue;
    const list = byChat.get(row.chatId) ?? [];
    const at = list.findIndex((e) => e.messageId === row.messageId);
    if (at >= 0) {
      // Already here. Refresh the text only if it actually differs — an edit
      // re-decrypts to new words, and the index should follow.
      if (list[at].text !== row.text) {
        list[at] = row;
        changed = true;
      }
      continue;
    }
    list.push(row);
    if (list.length > SECRET_INDEX_MAX_PER_CHAT) list.splice(0, list.length - SECRET_INDEX_MAX_PER_CHAT);
    byChat.set(row.chatId, list);
    changed = true;
  }
  if (changed) notify();
}

/**
 * Search the index. Newest match first, because in a chat "where did we say
 * that" almost always means recently.
 */
export function searchSecretIndex(query: string, chatId?: string): SecretSearchEntry[] {
  const needle = query.trim().toLowerCase();
  if (needle.length === 0) return [];
  const out: SecretSearchEntry[] = [];
  for (const [id, list] of byChat) {
    if (chatId && id !== chatId) continue;
    for (const entry of list) {
      if (entry.text.toLowerCase().includes(needle)) out.push(entry);
    }
  }
  out.sort((a, b) => (a.createdAt < b.createdAt ? 1 : a.createdAt > b.createdAt ? -1 : 0));
  return out.slice(0, SECRET_INDEX_MAX_RESULTS);
}

/** Drop a chat's entries, or everything when called with no argument. */
export function clearSecretIndex(chatId?: string): void {
  if (chatId) {
    if (!byChat.delete(chatId)) return;
  } else {
    if (byChat.size === 0) return;
    byChat.clear();
  }
  notify();
}

/** How many messages are indexed — for a screen that has to say so honestly. */
export function secretIndexSize(chatId?: string): number {
  if (chatId) return byChat.get(chatId)?.length ?? 0;
  let total = 0;
  for (const list of byChat.values()) total += list.length;
  return total;
}
