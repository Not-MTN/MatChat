import { and, desc, eq, inArray, like, ne, or, sql } from "drizzle-orm";
import type { Db } from "@/lib/db";
import { chats, chatParticipants, messages, reactions, users } from "@/db/schema";

/**
 * Database query layer.
 *
 * Every function takes the database handle as its first argument rather than
 * importing the singleton from lib/db, so the exact same code paths can be
 * exercised against a real Postgres (PGlite) in scripts/verify.ts without a
 * live Neon connection. Keep it that way — the registration bug survived five
 * commits precisely because none of this code had ever been executed.
 *
 * Note: the Neon HTTP driver does not support multi-statement transactions, so
 * these helpers are written as portable sequential statements. Do not reach for
 * db.transaction() or db.batch() here without also updating the harness.
 */

// ── Shared response shapes ───────────────────────────────────────────────────
// Defined in lib/chat-format.ts so client components can import them without
// pulling Drizzle into the browser bundle. Re-exported here for convenience.
// All date fields are normalised to ISO-8601 strings, so these shapes are
// exactly what the API returns over the wire.
export type {
  ChatPeer,
  ChatPreview,
  ChatSummary,
  MessageReaction,
  MessageRow,
  ProfileSummary,
  ReactionMap,
  ReplyPreview,
  UserSummary,
} from "@/lib/chat-format";
import type {
  ChatPeer,
  ChatPreview,
  ChatSummary,
  MessageReaction,
  MessageRow,
  ProfileSummary,
  ReactionMap,
  ReplyPreview,
  UserSummary,
} from "@/lib/chat-format";
import { EDIT_WINDOW_MS, sortReactions } from "@/lib/chat-format";

// ── Chats ────────────────────────────────────────────────────────────────────

/**
 * Chats the user belongs to, most recently active first.
 *
 * Fixed two bugs here: the previous version ordered by lastMessageAt ascending
 * (oldest conversations first), and never returned the counterpart of a direct
 * chat — chats.name is null for DMs, so every row in the UI rendered as the
 * literal string "Direct chat".
 *
 * Two queries regardless of how many chats exist: one for the chats, one batch
 * lookup of every DM counterpart.
 */
export async function listChatsForUser(db: Db, userId: string): Promise<ChatSummary[]> {
  const rows = await db
    .select({
      id: chats.id,
      type: chats.type,
      name: chats.name,
      image: chats.image,
      lastMessageAt: chats.lastMessageAt,
      createdAt: chats.createdAt,
      isPinned: chatParticipants.isPinned,
      isMuted: chatParticipants.isMuted,
    })
    .from(chatParticipants)
    .innerJoin(chats, eq(chats.id, chatParticipants.chatId))
    .where(eq(chatParticipants.userId, userId))
    // A brand-new chat has no messages yet; fall back to creation time so it
    // sorts sensibly instead of dropping to the bottom of the list.
    // Pinned conversations float to the top, then most-recently-active.
    .orderBy(
      desc(chatParticipants.isPinned),
      desc(sql`coalesce(${chats.lastMessageAt}, ${chats.createdAt})`)
    );

  if (rows.length === 0) return [];

  const directIds = rows.filter((r) => r.type === "direct").map((r) => r.id);
  const peers = new Map<string, ChatPeer>();

  if (directIds.length > 0) {
    const peerRows = await db
      .select({
        chatId: chatParticipants.chatId,
        id: users.id,
        username: users.username,
        name: users.name,
        displayName: users.displayName,
        image: users.image,
        bio: users.bio,
        isOnline: users.isOnline,
        lastSeen: users.lastSeen,
      })
      .from(chatParticipants)
      .innerJoin(users, eq(users.id, chatParticipants.userId))
      .where(
        and(inArray(chatParticipants.chatId, directIds), ne(chatParticipants.userId, userId))
      );

    for (const p of peerRows) {
      peers.set(p.chatId, {
        id: p.id,
        username: p.username,
        name: p.name,
        displayName: p.displayName,
        image: p.image,
        bio: p.bio,
        isOnline: p.isOnline,
        lastSeen: p.lastSeen?.toISOString() ?? null,
      });
    }
  }

  // Newest message per chat, for the list preview. DISTINCT ON is a single
  // index-ordered scan, so this stays one query no matter how many chats the
  // user has — the alternative (a query per row) is the classic N+1 that made
  // the chat list slow to open.
  const previews = new Map<string, ChatPreview>();
  const chatIds = rows.map((r) => r.id);

  const previewRows = await db
    .selectDistinctOn([messages.chatId], {
      chatId: messages.chatId,
      content: messages.content,
      senderId: messages.senderId,
      createdAt: messages.createdAt,
    })
    .from(messages)
    .where(inArray(messages.chatId, chatIds))
    .orderBy(messages.chatId, desc(messages.createdAt), desc(messages.id));

  const unread = await unreadCounts(db, userId);

  for (const p of previewRows) {
    previews.set(p.chatId, {
      content: p.content,
      senderId: p.senderId,
      createdAt: p.createdAt.toISOString(),
    });
  }

  return rows.map((r) => ({
    id: r.id,
    type: r.type,
    name: r.name,
    image: r.image,
    lastMessageAt: r.lastMessageAt?.toISOString() ?? null,
    createdAt: r.createdAt.toISOString(),
    isPinned: r.isPinned,
    isMuted: r.isMuted,
    peer: peers.get(r.id) ?? null,
    lastMessage: previews.get(r.id) ?? null,
    unreadCount: unread[r.id] ?? 0,
  }));
}

/**
 * Existing direct chat between two users, or null.
 *
 * Replaces the previous implementation, which selected *every* direct chat in
 * the database and then issued one participants query per chat in a loop — O(n)
 * queries scaling with total platform usage. This is a single query with two
 * subselects.
 */
export async function findDirectChat(
  db: Db,
  userA: string,
  userB: string
): Promise<string | null> {
  const participantChats = (userId: string) =>
    db
      .select({ chatId: chatParticipants.chatId })
      .from(chatParticipants)
      .where(eq(chatParticipants.userId, userId));

  const [row] = await db
    .select({ id: chats.id })
    .from(chats)
    .where(
      and(
        eq(chats.type, "direct"),
        inArray(chats.id, participantChats(userA)),
        inArray(chats.id, participantChats(userB))
      )
    )
    .limit(1);

  return row?.id ?? null;
}

export async function userExists(db: Db, userId: string): Promise<boolean> {
  const [row] = await db.select({ id: users.id }).from(users).where(eq(users.id, userId)).limit(1);
  return !!row;
}

/** A single user's full public profile (used by the contact profile drawer). */
export async function getUserProfile(db: Db, userId: string): Promise<ProfileSummary | null> {
  const [row] = await db
    .select({
      id: users.id,
      username: users.username,
      name: users.name,
      displayName: users.displayName,
      image: users.image,
      bio: users.bio,
      isOnline: users.isOnline,
      lastSeen: users.lastSeen,
      createdAt: users.createdAt,
    })
    .from(users)
    .where(eq(users.id, userId))
    .limit(1);

  if (!row) return null;
  return {
    id: row.id,
    username: row.username,
    name: row.name,
    displayName: row.displayName,
    image: row.image,
    bio: row.bio,
    isOnline: row.isOnline,
    lastSeen: row.lastSeen?.toISOString() ?? null,
    createdAt: row.createdAt.toISOString(),
  };
}

/**
 * The signed-in user's full profile, including private fields like email.
 */
export async function getSelfProfile(db: Db, userId: string): Promise<ProfileSummary | null> {
  const [row] = await db
    .select({
      id: users.id,
      username: users.username,
      email: users.email,
      name: users.name,
      displayName: users.displayName,
      image: users.image,
      bio: users.bio,
      isOnline: users.isOnline,
      lastSeen: users.lastSeen,
      createdAt: users.createdAt,
    })
    .from(users)
    .where(eq(users.id, userId))
    .limit(1);

  if (!row) return null;
  return {
    id: row.id,
    username: row.username,
    name: row.name,
    displayName: row.displayName,
    image: row.image,
    bio: row.bio,
    email: row.email,
    isOnline: row.isOnline,
    lastSeen: row.lastSeen?.toISOString() ?? null,
    createdAt: row.createdAt.toISOString(),
    isSelf: true,
  };
}

/** Update editable profile fields for the signed-in user. Returns updated profile. */
export async function updateProfile(
  db: Db,
  userId: string,
  fields: { displayName?: string | null; bio?: string | null; image?: string | null }
): Promise<ProfileSummary | null> {
  await db.update(users).set(fields).where(eq(users.id, userId));
  return getSelfProfile(db, userId);
}

export async function createDirectChat(db: Db, userA: string, userB: string): Promise<string> {
  const [chat] = await db
    .insert(chats)
    .values({ type: "direct", createdBy: userA })
    .returning({ id: chats.id });

  await db.insert(chatParticipants).values([
    { chatId: chat.id, userId: userA, role: "member" },
    { chatId: chat.id, userId: userB, role: "member" },
  ]);

  return chat.id;
}

/** Membership check used to authorize message reads and writes. */
export async function isParticipant(
  db: Db,
  chatId: string,
  userId: string
): Promise<boolean> {
  const [row] = await db
    .select({ id: chatParticipants.id })
    .from(chatParticipants)
    .where(and(eq(chatParticipants.chatId, chatId), eq(chatParticipants.userId, userId)))
    .limit(1);
  return !!row;
}

// ── Messages ─────────────────────────────────────────────────────────────────

// Limits live in lib/constants.ts so client code can share them without
// importing this module (which pulls in Drizzle). Re-exported for convenience.
export {
  DEFAULT_MESSAGES_PER_PAGE,
  MAX_MESSAGES_PER_PAGE,
  MAX_SEARCH_RESULTS,
  MIN_SEARCH_QUERY,
} from "@/lib/constants";
import {
  DEFAULT_MESSAGES_PER_PAGE,
  MAX_MESSAGES_PER_PAGE,
  MAX_SEARCH_RESULTS,
  MIN_SEARCH_QUERY,
} from "@/lib/constants";

/**
 * Normalise a caller-supplied limit.
 *
 * Anything that is not a positive finite number falls back to the default
 * rather than being clamped to 1 — silently returning a single row for a
 * nonsensical limit is worse than using the intended page size. The upper bound
 * is still capped so a client cannot ask for the whole table.
 */
function normalizeLimit(limit: number, fallback: number, max: number): number {
  if (!Number.isFinite(limit) || limit < 1) return Math.min(fallback, max);
  return Math.min(Math.floor(limit), max);
}

/** Columns selected for a message, joined with its sender. */
const messageSelect = {
  id: messages.id,
  chatId: messages.chatId,
  senderId: messages.senderId,
  content: messages.content,
  type: messages.type,
  editedAt: messages.editedAt,
  deletedAt: messages.deletedAt,
  createdAt: messages.createdAt,
  senderUsername: users.username,
  senderName: users.name,
  senderImage: users.image,
  replyToId: messages.replyToId,
} as const;

interface RawMessage {
  id: string;
  chatId: string;
  senderId: string;
  content: string | null;
  type: string;
  editedAt: Date | null;
  deletedAt: Date | null;
  createdAt: Date;
  senderUsername: string | null;
  senderName: string | null;
  senderImage: string | null;
  replyToId: string | null;
}

function toMessageRow(m: RawMessage, replyTo: ReplyPreview | null = null): MessageRow {
  // replyToId is resolved into `replyTo` and deliberately not sent to clients.
  const rest: Omit<RawMessage, "replyToId"> & { replyToId?: string | null } = { ...m };
  delete rest.replyToId;
  return {
    ...(rest as Omit<RawMessage, "replyToId">),
    createdAt: m.createdAt.toISOString(),
    editedAt: m.editedAt?.toISOString() ?? null,
    deletedAt: m.deletedAt?.toISOString() ?? null,
    // A deleted message keeps its row but loses its text: the tombstone is
    // rendered client-side, and the content must not travel over the wire.
    content: m.deletedAt ? null : m.content,
    replyTo,
  };
}

/**
 * Resolve the quoted excerpt for any message that is a reply.
 *
 * One batched lookup for the whole page rather than a self-join per row: the
 * quoted message is frequently already in the same page, and a join would
 * duplicate every column of the parent onto every child.
 */
async function attachReplies(db: Db, rows: RawMessage[]): Promise<MessageRow[]> {
  const parentIds = [...new Set(rows.map((r) => r.replyToId).filter((id): id is string => !!id))];
  if (parentIds.length === 0) return rows.map((r) => toMessageRow(r));

  const parents = await db
    .select({
      id: messages.id,
      content: messages.content,
      senderId: messages.senderId,
      deletedAt: messages.deletedAt,
      senderName: users.name,
      senderDisplayName: users.displayName,
    })
    .from(messages)
    .innerJoin(users, eq(users.id, messages.senderId))
    .where(inArray(messages.id, parentIds));

  const byId = new Map<string, ReplyPreview>();
  for (const p of parents) {
    byId.set(p.id, {
      id: p.id,
      // Quoting a deleted message shows "message deleted", not its old text.
      content: p.deletedAt ? null : p.content,
      senderId: p.senderId,
      senderName: p.senderDisplayName || p.senderName,
      deleted: !!p.deletedAt,
    });
  }

  return rows.map((r) => toMessageRow(r, r.replyToId ? byId.get(r.replyToId) ?? null : null));
}

/** Newest `limit` messages of a chat, returned oldest-first for rendering. */
export async function listMessages(
  db: Db,
  chatId: string,
  limit: number = DEFAULT_MESSAGES_PER_PAGE
): Promise<MessageRow[]> {
  const capped = normalizeLimit(limit, DEFAULT_MESSAGES_PER_PAGE, MAX_MESSAGES_PER_PAGE);

  const rows = await db
    .select(messageSelect)
    .from(messages)
    .innerJoin(users, eq(users.id, messages.senderId))
    .where(eq(messages.chatId, chatId))
    .orderBy(desc(messages.createdAt))
    .limit(capped);

  return attachReplies(db, rows.reverse());
}

/**
 * Messages newer than a cursor, oldest-first.
 *
 * This is what makes polling cheap: an open chat asks "anything since the last
 * message I have?" every couple of seconds instead of re-downloading its whole
 * recent history. The response is normally empty.
 *
 * The cursor is a (createdAt, id) keyset rather than a timestamp alone. Two
 * messages inserted in the same millisecond share a createdAt, and a plain
 * `createdAt > $1` comparison would skip whichever one the client already had
 * last — or, with `>=`, return it again forever. Comparing the pair with the id
 * as tiebreak is exact in both directions.
 */
export async function listMessagesSince(
  db: Db,
  chatId: string,
  after: { createdAt: string; id: string },
  limit: number = DEFAULT_MESSAGES_PER_PAGE
): Promise<MessageRow[]> {
  const capped = normalizeLimit(limit, DEFAULT_MESSAGES_PER_PAGE, MAX_MESSAGES_PER_PAGE);
  const cursorTime = new Date(after.createdAt);

  const rows = await db
    .select(messageSelect)
    .from(messages)
    .innerJoin(users, eq(users.id, messages.senderId))
    .where(
      and(
        eq(messages.chatId, chatId),
        sql`(${messages.createdAt}, ${messages.id}) > (${cursorTime}, ${after.id})`
      )
    )
    .orderBy(messages.createdAt, messages.id)
    .limit(capped);

  return attachReplies(db, rows);
}

export async function createMessage(
  db: Db,
  chatId: string,
  senderId: string,
  content: string,
  replyToId?: string | null
): Promise<MessageRow> {
  // createdAt is set explicitly rather than relying on the column's defaultNow().
  // Postgres stores microsecond precision, but the Node driver parses timestamps
  // into JS Date, which truncates to milliseconds. A cursor built from that
  // truncated value would compare *before* the stored row, so the keyset query
  // in listMessagesSince would keep returning the message the client already
  // has. Writing a millisecond-precision timestamp makes the round trip lossless
  // and the cursor exact.
  const createdAt = new Date();

  // A reply must point at a live message in the *same* chat. Without this check
  // a crafted replyToId could quote a message from a conversation the sender
  // cannot read, and attachReplies would happily render its text.
  let parentId: string | null = null;
  if (replyToId) {
    const [parent] = await db
      .select({ id: messages.id })
      .from(messages)
      .where(and(eq(messages.id, replyToId), eq(messages.chatId, chatId)))
      .limit(1);
    parentId = parent?.id ?? null;
  }

  const [row] = await db
    .insert(messages)
    .values({ chatId, senderId, content, type: "text", createdAt, replyToId: parentId })
    .returning();

  // Keeps chat lists ordered by recency without a second round trip to read it.
  await db.update(chats).set({ lastMessageAt: row.createdAt }).where(eq(chats.id, chatId));

  const [enriched] = await attachReplies(db, [
    {
      id: row.id,
      chatId: row.chatId,
      senderId: row.senderId,
      content: row.content,
      type: row.type,
      editedAt: null,
      deletedAt: null,
      createdAt: row.createdAt,
      senderUsername: null,
      senderName: null,
      senderImage: null,
      replyToId: row.replyToId,
    },
  ]);
  return enriched;
}

/** A single message with its sender joined, or null. */
export async function getMessage(db: Db, messageId: string): Promise<MessageRow | null> {
  const rows = await db
    .select(messageSelect)
    .from(messages)
    .innerJoin(users, eq(users.id, messages.senderId))
    .where(eq(messages.id, messageId))
    .limit(1);

  if (rows.length === 0) return null;
  const [row] = await attachReplies(db, rows);
  return row;
}

/**
 * May `userId` edit this message?
 *
 * Only the author, only while it is not deleted, and only inside the edit
 * window. lib/chat-format.canEdit mirrors this so the UI hides the pencil at
 * exactly the moment the API would start refusing.
 */
export async function canEditMessage(
  db: Db,
  messageId: string,
  userId: string,
  now = Date.now()
): Promise<{ ok: true } | { ok: false; reason: "not_found" | "forbidden" | "expired" }> {
  const [row] = await db
    .select({
      senderId: messages.senderId,
      createdAt: messages.createdAt,
      deletedAt: messages.deletedAt,
    })
    .from(messages)
    .where(eq(messages.id, messageId))
    .limit(1);

  if (!row || row.deletedAt) return { ok: false, reason: "not_found" };
  if (row.senderId !== userId) return { ok: false, reason: "forbidden" };
  if (now - row.createdAt.getTime() > EDIT_WINDOW_MS) return { ok: false, reason: "expired" };
  return { ok: true };
}

/** Rewrite a message's text and stamp editedAt. Caller must authorize first. */
export async function editMessage(
  db: Db,
  messageId: string,
  content: string
): Promise<MessageRow | null> {
  await db
    .update(messages)
    .set({ content, editedAt: new Date() })
    .where(eq(messages.id, messageId));

  return getMessage(db, messageId);
}

/**
 * Soft-delete a message.
 *
 * The row is kept and its content cleared rather than the row being removed:
 * replies pointing at it must still resolve (to a "deleted" placeholder), and
 * the polling cursor walks (createdAt, id) pairs — deleting rows outright would
 * punch holes that clients already past that point would never learn about.
 */
export async function deleteMessage(db: Db, messageId: string): Promise<MessageRow | null> {
  await db
    .update(messages)
    .set({ content: null, deletedAt: new Date() })
    .where(eq(messages.id, messageId));

  return getMessage(db, messageId);
}

/**
 * Messages in a chat edited or deleted since a given moment.
 *
 * This is the counterpart to listMessagesSince, and it exists because that
 * cursor only ever walks *forwards*: an edit to an older message changes a row
 * the client already has, so no forward cursor would ever return it and the
 * change stayed invisible until a reload. Polling both keeps a thread correct,
 * not just growing.
 */
export async function listMessageRevisions(
  db: Db,
  chatId: string,
  since: string,
  limit: number = DEFAULT_MESSAGES_PER_PAGE
): Promise<MessageRow[]> {
  const capped = normalizeLimit(limit, DEFAULT_MESSAGES_PER_PAGE, MAX_MESSAGES_PER_PAGE);
  const sinceDate = new Date(since);

  const rows = await db
    .select(messageSelect)
    .from(messages)
    .innerJoin(users, eq(users.id, messages.senderId))
    .where(
      and(
        eq(messages.chatId, chatId),
        or(
          sql`${messages.editedAt} > ${sinceDate}`,
          sql`${messages.deletedAt} > ${sinceDate}`
        )
      )
    )
    .orderBy(messages.createdAt, messages.id)
    .limit(capped);

  return attachReplies(db, rows);
}

// ── Read state ───────────────────────────────────────────────────────────────

/**
 * Mark a chat read up to now for one participant.
 *
 * Stored on the participant row rather than as per-message receipts: the unread
 * *count* only needs a watermark, and one UPDATE per chat-open is dramatically
 * cheaper than a row per message per reader.
 */
export async function markChatRead(db: Db, chatId: string, userId: string): Promise<void> {
  await db
    .update(chatParticipants)
    .set({ lastReadAt: new Date() })
    .where(and(eq(chatParticipants.chatId, chatId), eq(chatParticipants.userId, userId)));
}

/** Unread counts for every chat the user belongs to, keyed by chat id. */
export async function unreadCounts(db: Db, userId: string): Promise<Record<string, number>> {
  const rows = await db
    .select({
      chatId: chatParticipants.chatId,
      unread: sql<number>`count(${messages.id})::int`,
    })
    .from(chatParticipants)
    .leftJoin(
      messages,
      and(
        eq(messages.chatId, chatParticipants.chatId),
        // Never count your own messages, or ones you have already seen.
        ne(messages.senderId, userId),
        sql`${messages.deletedAt} is null`,
        or(
          sql`${chatParticipants.lastReadAt} is null`,
          sql`${messages.createdAt} > ${chatParticipants.lastReadAt}`
        )
      )
    )
    .where(eq(chatParticipants.userId, userId))
    .groupBy(chatParticipants.chatId);

  const out: Record<string, number> = {};
  for (const r of rows) out[r.chatId] = Number(r.unread);
  return out;
}

// ── Chat preferences ─────────────────────────────────────────────────────────

/**
 * Toggle pin/mute for one participant's view of a chat.
 *
 * These are per-participant, not per-chat: muting a conversation must not mute
 * it for the other person.
 */
export async function setChatFlags(
  db: Db,
  chatId: string,
  userId: string,
  flags: { isPinned?: boolean; isMuted?: boolean }
): Promise<void> {
  await db
    .update(chatParticipants)
    .set(flags)
    .where(and(eq(chatParticipants.chatId, chatId), eq(chatParticipants.userId, userId)));
}


// ── Users ────────────────────────────────────────────────────────────────────

/** Escape LIKE metacharacters so user input cannot widen the match. */
function escapeLike(input: string): string {
  return input.replace(/[\\%_]/g, (m) => `\\${m}`);
}

/**
 * Search users by username or display name.
 *
 * Differences from the previous version: self-exclusion and the active-account
 * filter happen in SQL (previously it fetched 10 rows then dropped self in JS,
 * so a self-match silently returned only 9 results), LIKE metacharacters in the
 * query are escaped, and deactivated accounts are excluded.
 */
export async function searchUsers(
  db: Db,
  query: string,
  excludeUserId: string,
  limit: number = 10
): Promise<UserSummary[]> {
  const term = escapeLike(query.trim());
  if (term.length < MIN_SEARCH_QUERY) return [];

  const capped = normalizeLimit(limit, 10, MAX_SEARCH_RESULTS);
  const pattern = `%${term}%`;

  return db
    .select({
      id: users.id,
      username: users.username,
      name: users.name,
      displayName: users.displayName,
      image: users.image,
      bio: users.bio,
    })
    .from(users)
    .where(
      and(
        eq(users.accountStatus, "active"),
        ne(users.id, excludeUserId),
        or(like(users.username, pattern), like(users.name, pattern), like(users.displayName, pattern))
      )
    )
    .orderBy(users.username)
    .limit(capped);
}

// ── Reactions ────────────────────────────────────────────────────────────────

/**
 * Every reaction on a set of messages, grouped by message id.
 *
 * One query for the whole thread rather than one per message: the thread view
 * renders up to MAX_MESSAGES_PER_PAGE bubbles, so a per-bubble lookup would be
 * a 50-query page load. Aggregation happens in SQL (count + a bool_or for
 * "did I react"), so the payload is one row per (message, emoji) pair instead
 * of one per individual reaction.
 */
export async function listReactionsForMessages(
  db: Db,
  messageIds: string[],
  viewerId: string
): Promise<ReactionMap> {
  if (messageIds.length === 0) return {};

  const rows = await db
    .select({
      messageId: reactions.messageId,
      emoji: reactions.emoji,
      count: sql<number>`count(*)::int`,
      mine: sql<boolean>`bool_or(${reactions.userId} = ${viewerId})`,
    })
    .from(reactions)
    .where(inArray(reactions.messageId, messageIds))
    .groupBy(reactions.messageId, reactions.emoji);

  const out: ReactionMap = {};
  for (const row of rows) {
    (out[row.messageId] ??= []).push({
      emoji: row.emoji,
      count: Number(row.count),
      mine: !!row.mine,
    });
  }
  for (const id of Object.keys(out)) out[id] = sortReactions(out[id]);
  return out;
}

/** All reactions on a single message, most popular first. */
export async function listReactions(
  db: Db,
  messageId: string,
  viewerId: string
): Promise<MessageReaction[]> {
  const map = await listReactionsForMessages(db, [messageId], viewerId);
  return map[messageId] ?? [];
}

/** The chat a message belongs to, or null. Used to authorize reactions. */
export async function getMessageChatId(db: Db, messageId: string): Promise<string | null> {
  const [row] = await db
    .select({ chatId: messages.chatId })
    .from(messages)
    .where(eq(messages.id, messageId))
    .limit(1);
  return row?.chatId ?? null;
}

/**
 * Add or remove one person's reaction to a message, and return the message's
 * full new tally.
 *
 * Toggle semantics (same as every mainstream messenger): reacting with an emoji
 * you already used removes it. The delete is issued unconditionally and its
 * row count decides whether an insert follows, which makes the operation
 * idempotent under double-taps without needing a transaction — important
 * because the Neon HTTP driver has no multi-statement transactions.
 */
export async function toggleReaction(
  db: Db,
  messageId: string,
  userId: string,
  emoji: string
): Promise<MessageReaction[]> {
  const removed = await db
    .delete(reactions)
    .where(
      and(
        eq(reactions.messageId, messageId),
        eq(reactions.userId, userId),
        eq(reactions.emoji, emoji)
      )
    )
    .returning({ id: reactions.id });

  if (removed.length === 0) {
    // onConflictDoNothing keeps a racing double-tap from erroring on the
    // (message, user, emoji) unique index.
    await db
      .insert(reactions)
      .values({ messageId, userId, emoji })
      .onConflictDoNothing();
  }

  return listReactions(db, messageId, userId);
}
