/**
 * Chat presentation types and pure formatting helpers.
 *
 * This module must stay free of database and server-only imports: both the API
 * layer (lib/queries.ts) and client components import it, so anything here ends
 * up in the browser bundle.
 */

export interface ChatPeer {
  id: string;
  username: string;
  name: string | null;
  displayName: string | null;
  image: string | null;
  bio: string | null;
  isOnline: boolean;
  lastSeen: string | null;
}

/**
 * A person's profile (self or a contact) for the profile drawer and the
 * "me" endpoint. Dates are ISO-8601 strings over the wire.
 */
export interface ProfileSummary {
  id: string;
  username: string;
  name: string | null;
  displayName: string | null;
  image: string | null;
  bio: string | null;
  email?: string | null;
  isOnline: boolean;
  lastSeen: string | null;
  createdAt: string;
  /** Is this the signed-in user themselves? */
  isSelf?: boolean;
}

export interface ChatSummary {
  id: string;
  type: string;
  /** Group name; null for direct chats, where `peer` carries the title. */
  name: string | null;
  image: string | null;
  lastMessageAt: string | null;
  createdAt: string;
  isPinned: boolean | null;
  isMuted: boolean | null;
  /** Counterpart of a direct chat, or null for groups. */
  peer: ChatPeer | null;
  /** Preview of the newest message, for the conversation list. */
  lastMessage: ChatPreview | null;
  /** Messages from others since this user last opened the chat. */
  unreadCount: number;
}

/** The newest message in a chat, reduced to what a list row needs. */
export interface ChatPreview {
  content: string | null;
  senderId: string;
  createdAt: string;
}

export interface MessageRow {
  id: string;
  chatId: string;
  senderId: string;
  content: string | null;
  type: string;
  editedAt: string | null;
  deletedAt: string | null;
  createdAt: string;
  senderUsername: string | null;
  senderName: string | null;
  senderImage: string | null;
  /** The message this one replies to, resolved for rendering the quote. */
  replyTo: ReplyPreview | null;
}

/** The quoted excerpt shown above a reply. */
export interface ReplyPreview {
  id: string;
  content: string | null;
  senderId: string;
  senderName: string | null;
  /** True when the quoted message has since been deleted. */
  deleted: boolean;
}

/** A message whose author removed it. Rendered as a tombstone, never dropped. */
export function isDeleted(message: Pick<MessageRow, "deletedAt">): boolean {
  return message.deletedAt !== null;
}

/**
 * Can the signed-in user still edit this message?
 *
 * Mirrors the server rule exactly (see canEditMessage in lib/queries.ts) so the
 * pencil is hidden precisely when the API would reject the edit — an action
 * that is offered and then refused is worse than one never offered.
 */
export function canEdit(
  message: Pick<MessageRow, "senderId" | "createdAt" | "deletedAt">,
  currentUserId: string | undefined,
  now = Date.now()
): boolean {
  if (!currentUserId || message.senderId !== currentUserId) return false;
  if (message.deletedAt) return false;
  return now - new Date(message.createdAt).getTime() <= EDIT_WINDOW_MS;
}

/** How long after sending a message may still be edited. */
export const EDIT_WINDOW_MS = 15 * 60 * 1000;

export interface UserSummary {
  id: string;
  username: string;
  name: string | null;
  displayName: string | null;
  image: string | null;
  bio?: string | null;
}

/**
 * One emoji's tally on a message: how many people picked it, and whether the
 * signed-in user is one of them (which renders the chip in the accent colour
 * and makes a second tap remove it).
 */
export interface MessageReaction {
  emoji: string;
  count: number;
  mine: boolean;
}

/** messageId → its reactions, most popular first. */
export type ReactionMap = Record<string, MessageReaction[]>;

/**
 * Apply a toggle to a reaction list locally, mirroring exactly what
 * toggleReaction does on the server.
 *
 * The UI calls this optimistically so a tap feels instant; the server response
 * then replaces the list. Keeping the rule in one pure function is what stops
 * the two from drifting (an optimistic add followed by a server list that
 * disagrees makes chips visibly flicker).
 */
export function applyReactionToggle(
  current: MessageReaction[] | undefined,
  emoji: string
): MessageReaction[] {
  const list = current ?? [];
  const existing = list.find((r) => r.emoji === emoji);

  if (!existing) {
    return sortReactions([...list, { emoji, count: 1, mine: true }]);
  }

  if (existing.mine) {
    // Removing my own: drop the chip entirely when I was the only one.
    const next = list
      .map((r) => (r.emoji === emoji ? { ...r, count: r.count - 1, mine: false } : r))
      .filter((r) => r.count > 0);
    return sortReactions(next);
  }

  return sortReactions(
    list.map((r) => (r.emoji === emoji ? { ...r, count: r.count + 1, mine: true } : r))
  );
}

/** Most-used first, then alphabetically so ordering never jitters on a tie. */
export function sortReactions(list: MessageReaction[]): MessageReaction[] {
  return [...list].sort((a, b) => b.count - a.count || a.emoji.localeCompare(b.emoji));
}

/** Best available title for a chat. */
export function chatTitle(chat: Pick<ChatSummary, "name" | "peer">): string {
  if (chat.name) return chat.name;
  if (chat.peer) {
    return chat.peer.displayName || chat.peer.name || `@${chat.peer.username}`;
  }
  return "Conversation";
}

/**
 * One-line preview text for a conversation row.
 *
 * Collapses newlines so a multi-line message can't blow up the row height, and
 * prefixes your own messages with "You: " the way every messenger does.
 */
export function previewText(
  chat: Pick<ChatSummary, "lastMessage" | "peer" | "type">,
  currentUserId?: string
): string {
  const last = chat.lastMessage;
  if (!last) return chat.peer?.bio?.replace(/\s+/g, " ").trim() || "No messages yet";

  const body = (last.content ?? "").replace(/\s+/g, " ").trim();
  if (!body) return "Attachment";

  const mine = currentUserId ? last.senderId === currentUserId : false;
  return mine ? `You: ${body}` : body;
}

/** Best available display name for a user. */
export function userLabel(user: Pick<UserSummary, "name" | "displayName" | "username">): string {
  return user.displayName || user.name || `@${user.username}`;
}

/** Initials for an avatar fallback, from a display name or @username. */
export function initials(label: string): string {
  const cleaned = label.replace(/^@/, "").trim();
  if (!cleaned) return "?";
  const parts = cleaned.split(/[\s._-]+/).filter(Boolean);
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return (parts[0][0] + parts[parts.length - 1][0]).toUpperCase();
}

/**
 * Append messages, skipping ids already present.
 *
 * The dedupe is load-bearing, not just tidy: rows written before createMessage
 * started setting an explicit millisecond timestamp carry microsecond precision
 * in Postgres, which the Node driver truncates when it hands back a JS Date. A
 * cursor built from that truncated value compares *before* the stored row, so the
 * keyset query can return a message the client already has. Dropping known ids
 * makes that harmless.
 *
 * Returns the original array reference when nothing was added, so React Query's
 * structural sharing sees no change and skips a re-render.
 */
export function mergeMessages(existing: MessageRow[], incoming: MessageRow[]): MessageRow[] {
  if (incoming.length === 0) return existing;

  const byId = new Map(existing.map((m) => [m.id, m]));
  const added: MessageRow[] = [];
  let changed = false;

  for (const message of incoming) {
    const current = byId.get(message.id);
    if (!current) {
      added.push(message);
      byId.set(message.id, message);
      changed = true;
      continue;
    }
    // An id we already have is not necessarily unchanged: edits and deletes
    // reuse it. Replace the row when a mutable field actually differs, so a
    // poll reflects the new text instead of silently dropping it — the append-
    // only version of this function made edits invisible until a reload.
    if (
      current.content !== message.content ||
      current.editedAt !== message.editedAt ||
      current.deletedAt !== message.deletedAt
    ) {
      byId.set(message.id, message);
      changed = true;
    }
  }

  if (!changed) return existing;

  // Rebuild in place so updated rows keep their position, then append new ones
  // (which are always newer, since the cursor only walks forwards).
  return [...existing.map((m) => byId.get(m.id) ?? m), ...added];
}

/**
 * Human "last seen" phrasing, Telegram-style ("last seen recently",
 * "last seen 5 minutes ago", "last seen yesterday at 14:03"…).
 */
export function lastSeenText(iso: string | null | undefined, now = Date.now()): string | null {
  if (!iso) return null;
  const then = new Date(iso).getTime();
  if (Number.isNaN(then)) return null;
  const diffSec = Math.max(0, Math.round((now - then) / 1000));

  const prefix = "last seen ";
  if (diffSec < 30) return prefix + "now";
  if (diffSec < 3600) {
    const m = Math.max(1, Math.round(diffSec / 60));
    return prefix + `${m} ${m === 1 ? "minute" : "minutes"} ago`;
  }
  const d = new Date(then);
  const nowD = new Date(now);
  const sameDay = d.toDateString() === nowD.toDateString();
  if (sameDay) {
    const h = Math.floor(diffSec / 3600);
    return prefix + `${h} ${h === 1 ? "hour" : "hours"} ago`;
  }
  const yesterday = new Date(now - 86_400_000);
  if (d.toDateString() === yesterday.toDateString()) {
    return prefix + `yesterday at ${d.toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit" })}`;
  }
  const time = d.toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit" });
  return prefix + `${d.toLocaleDateString(undefined, { month: "short", day: "numeric" })} at ${time}`;
}

/** Short relative label for chat headers ("online", "last seen 5m ago"). */
export function presenceLabel(
  peer: { isOnline: boolean; lastSeen?: string | null },
  now = Date.now()
): { text: string; online: boolean } {
  if (peer.isOnline) return { text: "online", online: true };
  if (peer.lastSeen) {
    const diffSec = Math.round((now - new Date(peer.lastSeen).getTime()) / 1000);
    if (diffSec < 60) return { text: "recently", online: false };
    if (diffSec < 3600) return { text: `${Math.max(1, Math.round(diffSec / 60))}m ago`, online: false };
    if (diffSec < 86_400) {
      const h = Math.floor(diffSec / 3600);
      return { text: `${h}h ago`, online: false };
    }
    return { text: new Date(peer.lastSeen).toLocaleDateString(undefined, { month: "short", day: "numeric" }), online: false };
  }
  return { text: "offline", online: false };
}

/** Compact relative timestamp for chat lists and message bubbles. */
export function formatWhen(iso: string | null | undefined, now = Date.now()): string {
  if (!iso) return "";
  const then = new Date(iso).getTime();
  if (Number.isNaN(then)) return "";

  const diffSec = Math.round((now - then) / 1000);
  if (diffSec < 60) return "now";
  if (diffSec < 3600) return `${Math.floor(diffSec / 60)}m`;

  const d = new Date(then);
  const today = new Date(now);
  const sameDay = d.toDateString() === today.toDateString();
  if (sameDay) {
    return d.toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit" });
  }

  const yesterday = new Date(now - 86_400_000);
  if (d.toDateString() === yesterday.toDateString()) return "Yesterday";

  const sameYear = d.getFullYear() === today.getFullYear();
  return d.toLocaleDateString(undefined, {
    month: "short",
    day: "numeric",
    ...(sameYear ? {} : { year: "numeric" }),
  });
}
