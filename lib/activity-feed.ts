/**
 * The Activity feed (DESIGN_BACKLOG 5.3): mentions, replies, reactions and
 * joins — the things that happen TO you while you are away, gathered in one
 * panel with read state and deep links.
 *
 * The feed is DERIVED at read time from the message and membership tables
 * rather than written by every event source: the sources of truth already
 * record each event (a reply row, a reaction row, a participant row), so a
 * panel that existed since day one would show exactly this, and events that
 * predate the panel are not lost. Only read marks are stored (activity_reads).
 *
 * Every query is a bounded recency window over existing indexes — this is a
 * "what did I miss lately" surface, not a complete archive. Mentions are
 * matched against the viewer's @username in recent message text (the same
 * tokens resolveMentions resolves at send time); the scan is capped and
 * documented as such, favouring a fast panel over a content-indexed search.
 */
import { and, desc, eq, gt, inArray, isNull, ne } from "drizzle-orm";
import { activityReads, chatParticipants, chats, messages, reactions, users } from "@/db/schema";
import type { Db } from "@/lib/db";

/** How far back the feed looks. */
const WINDOW_MS = 90 * 24 * 60 * 60 * 1000;
/** Per-source caps before merging. */
const PER_SOURCE = 25;
/** Cap on the recent-message scan used for mention matching. */
const MENTION_SCAN = 300;

export type ActivityKind = "mention" | "reply" | "reaction" | "join";

export type ActivityItem = {
  /** Stable identity — also the read-mark key. */
  id: string;
  kind: ActivityKind;
  chatId: string;
  chatName: string | null;
  chatType: string;
  /** The message to jump to; null for joins (jump to the chat). */
  messageId: string | null;
  actorId: string;
  actorName: string | null;
  actorUsername: string | null;
  actorImage: string | null;
  /** Reaction emoji, for kind="reaction". */
  emoji: string | null;
  /** A short context line: the message text (truncated) where relevant. */
  preview: string | null;
  createdAt: string;
  read: boolean;
};

function previewOf(content: string | null, limit = 120): string | null {
  if (!content) return null;
  const flat = content.replace(/\s+/g, " ").trim();
  return flat.length > limit ? `${flat.slice(0, limit - 1)}…` : flat;
}

export async function fetchActivityFeed(
  db: Db,
  viewerId: string,
  opts: { limit?: number } = {},
): Promise<{ items: ActivityItem[]; unread: number }> {
  const limit = Math.min(Math.max(opts.limit ?? 40, 1), 100);
  const since = new Date(Date.now() - WINDOW_MS);

  const myChats = await db
    .select({ chatId: chatParticipants.chatId, type: chats.type, name: chats.name })
    .from(chatParticipants)
    .innerJoin(chats, eq(chats.id, chatParticipants.chatId))
    .where(eq(chatParticipants.userId, viewerId));
  const chatMeta = new Map(myChats.map((c) => [c.chatId, { name: c.name, type: c.type }]));
  const myChatIds = myChats.map((c) => c.chatId);
  const myGroupIds = myChats.filter((c) => c.type === "group" || c.type === "channel").map((c) => c.chatId);

  const me = await db
    .select({ username: users.username })
    .from(users)
    .where(eq(users.id, viewerId))
    .limit(1);
  const myUsername = me[0]?.username ?? null;

  // ── Replies to my messages ────────────────────────────────────────────────
  // A reply row IS the event; its replyToId walks back to the message being
  // answered. Bounded by my recent messages (senderId index) so the panel is a
  // "what did I miss lately" surface, not a complete archive.
  const myMessageIds = (
    await db
      .select({ id: messages.id })
      .from(messages)
      .where(and(eq(messages.senderId, viewerId), isNull(messages.deletedAt)))
      .orderBy(desc(messages.createdAt))
      .limit(200)
  ).map((r) => r.id);

  const replies: ActivityItem[] =
    myMessageIds.length === 0
      ? []
      : (
          await db
            .select({
              id: messages.id,
              chatId: messages.chatId,
              content: messages.content,
              createdAt: messages.createdAt,
              actor: {
                id: users.id,
                name: users.name,
                username: users.username,
                image: users.image,
              },
            })
            .from(messages)
            .innerJoin(users, eq(users.id, messages.senderId))
            .where(
              and(
                inArray(messages.replyToId, myMessageIds),
                ne(messages.senderId, viewerId),
                isNull(messages.deletedAt),
                gt(messages.createdAt, since),
              ),
            )
            .orderBy(desc(messages.createdAt))
            .limit(PER_SOURCE)
        ).map((r) => ({
          id: `reply:${r.id}`,
          kind: "reply" as const,
          chatId: r.chatId,
          chatName: chatMeta.get(r.chatId)?.name ?? null,
          chatType: chatMeta.get(r.chatId)?.type ?? "direct",
          messageId: r.id,
          actorId: r.actor.id,
          actorName: r.actor.name ?? r.actor.username,
          actorUsername: r.actor.username,
          actorImage: r.actor.image,
          emoji: null,
          preview: previewOf(r.content),
          createdAt: r.createdAt.toISOString(),
          read: false,
        }));

  // ── Reactions on my messages ──────────────────────────────────────────────
  const reactionsOnMine =
    myMessageIds.length === 0
      ? []
      : await db
          .select({
            messageId: reactions.messageId,
            userId: reactions.userId,
            emoji: reactions.emoji,
            createdAt: reactions.createdAt,
            chatId: messages.chatId,
            content: messages.content,
            actor: {
              id: users.id,
              name: users.name,
              username: users.username,
              image: users.image,
            },
          })
          .from(reactions)
          .innerJoin(messages, eq(messages.id, reactions.messageId))
          .innerJoin(users, eq(users.id, reactions.userId))
          .where(
            and(
              inArray(reactions.messageId, myMessageIds),
              ne(reactions.userId, viewerId),
              gt(reactions.createdAt, since),
            ),
          )
          .orderBy(desc(reactions.createdAt))
          .limit(PER_SOURCE);

  const reactionItems: ActivityItem[] = reactionsOnMine.map((r) => ({
    id: `reaction:${r.messageId}:${r.emoji}:${r.userId}`,
    kind: "reaction" as const,
    chatId: r.chatId,
    chatName: chatMeta.get(r.chatId)?.name ?? null,
    chatType: chatMeta.get(r.chatId)?.type ?? "direct",
    messageId: r.messageId,
    actorId: r.actor.id,
    actorName: r.actor.name ?? r.actor.username,
    actorUsername: r.actor.username,
    actorImage: r.actor.image,
    emoji: r.emoji,
    preview: previewOf(r.content),
    createdAt: r.createdAt.toISOString(),
    read: false,
  }));

  // ── Joins in my groups and channels ───────────────────────────────────────
  const joinRows =
    myGroupIds.length === 0
      ? []
      : await db
          .select({
            chatId: chatParticipants.chatId,
            userId: chatParticipants.userId,
            joinedAt: chatParticipants.joinedAt,
            actor: {
              id: users.id,
              name: users.name,
              username: users.username,
              image: users.image,
            },
          })
          .from(chatParticipants)
          .innerJoin(users, eq(users.id, chatParticipants.userId))
          .where(
            and(
              inArray(chatParticipants.chatId, myGroupIds),
              ne(chatParticipants.userId, viewerId),
              gt(chatParticipants.joinedAt, since),
            ),
          )
          .orderBy(desc(chatParticipants.joinedAt))
          .limit(PER_SOURCE);

  const joinItems: ActivityItem[] = joinRows.map((r) => ({
    id: `join:${r.chatId}:${r.userId}:${r.joinedAt.toISOString()}`,
    kind: "join" as const,
    chatId: r.chatId,
    chatName: chatMeta.get(r.chatId)?.name ?? null,
    chatType: chatMeta.get(r.chatId)?.type ?? "group",
    messageId: null,
    actorId: r.actor.id,
    actorName: r.actor.name ?? r.actor.username,
    actorUsername: r.actor.username,
    actorImage: r.actor.image,
    emoji: null,
    preview: null,
    createdAt: r.joinedAt.toISOString(),
    read: false,
  }));

  // ── Mentions of me ────────────────────────────────────────────────────────
  // No mention table exists — mentions resolve from @usernames at send time —
  // so the panel matches the same tokens in a bounded scan of recent messages.
  const mentionItems: ActivityItem[] = [];
  if (myUsername && myChatIds.length > 0) {
    const recent = await db
      .select({
        id: messages.id,
        chatId: messages.chatId,
        content: messages.content,
        createdAt: messages.createdAt,
        actor: {
          id: users.id,
          name: users.name,
          username: users.username,
          image: users.image,
        },
      })
      .from(messages)
      .innerJoin(users, eq(users.id, messages.senderId))
      .where(
        and(
          inArray(messages.chatId, myChatIds),
          ne(messages.senderId, viewerId),
          isNull(messages.deletedAt),
          gt(messages.createdAt, since),
        ),
      )
      .orderBy(desc(messages.createdAt))
      .limit(MENTION_SCAN);
    const needle = new RegExp(
      `(^|[^A-Za-z0-9_])@${myUsername.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}([^A-Za-z0-9_]|$)`,
      "i",
    );
    for (const r of recent) {
      if (!r.content || !needle.test(r.content)) continue;
      mentionItems.push({
        id: `mention:${r.id}:${r.actor.id}`,
        kind: "mention" as const,
        chatId: r.chatId,
        chatName: chatMeta.get(r.chatId)?.name ?? null,
        chatType: chatMeta.get(r.chatId)?.type ?? "direct",
        messageId: r.id,
        actorId: r.actor.id,
        actorName: r.actor.name ?? r.actor.username,
        actorUsername: r.actor.username,
        actorImage: r.actor.image,
        emoji: null,
        preview: previewOf(r.content),
        createdAt: r.createdAt.toISOString(),
        read: false,
      });
    }
  }

  // ── Merge + read state ────────────────────────────────────────────────────
  const merged = [...replies, ...reactionItems, ...joinItems, ...mentionItems].sort((a, b) =>
    a.createdAt < b.createdAt ? 1 : -1,
  );
  const seen = merged.slice(0, limit);
  const marks = await db
    .select({ itemKey: activityReads.itemKey })
    .from(activityReads)
    .where(eq(activityReads.userId, viewerId));
  const readSet = new Set(marks.map((m) => m.itemKey));
  for (const item of seen) item.read = readSet.has(item.id);
  return { items: seen, unread: seen.filter((i) => !i.read).length };
}

/** Mark feed items read — stable ids, keyed per user. */
export async function markActivityRead(db: Db, viewerId: string, itemKeys: string[]): Promise<void> {
  if (itemKeys.length === 0) return;
  await db
    .insert(activityReads)
    .values(itemKeys.slice(0, 500).map((itemKey) => ({ userId: viewerId, itemKey })))
    .onConflictDoNothing();
}
