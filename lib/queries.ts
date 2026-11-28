import { logger } from "@/lib/log";
import {
  and,
  asc,
  desc,
  eq,
  exists,
  gt,
  gte,
  ilike,
  inArray,
  isNotNull,
  isNull,
  lte,
  ne,
  notInArray,
  or,
  sql,
} from "drizzle-orm";
import type { Db } from "@/lib/db";
import { randomBytes, randomUUID } from "crypto";
import {
  attachments,
  customEmojiItems,
  customEmojiPacks,
  blockedUsers,
  chats,
  chatInvites,
  chatParticipants,
  drafts,
  groupMemberProfiles,
  messageViews,
  messageEdits,
  contacts,
  loginEvents,
  messages,
  polls,
  pollVotes,
  pushSubscriptions,
  reactions,
  secretChatKeys,
  sessions,
  userSettings,
  userStories,
  users,
  type DraftAttachment,
} from "@/db/schema";

/**
 * Database query layer.
 *
 * Every function takes the database handle as its first argument rather than
 * importing the singleton from lib/db, so the exact same code paths can be
 * exercised against a real Postgres (PGlite) in scripts/verify.ts without a
 * live Neon connection. Keep it that way — the registration bug survived five
 * commits precisely because none of this code had ever been executed.
 *
 * Neon HTTP does not support interactive transaction callbacks, but supports
 * predeclared atomic batches. Most helpers still use sequential statements;
 * where a batch is used, the PGlite demo/test adapter needs an equivalent real
 * transaction and regression coverage. Do not silently substitute sequential
 * writes when atomicity is required.
 */

// ── Shared response shapes ───────────────────────────────────────────────────
// Defined in lib/chat-format.ts so client components can import them without
// pulling Drizzle into the browser bundle. Re-exported here for convenience.
// All date fields are normalised to ISO-8601 strings, so these shapes are
// exactly what the API returns over the wire.
export type {
  ActiveSession,
  ChannelDirectoryEntry,
  ChatPeer,
  ChatSummary,
  ContactSummary,
  GroupDetail,
  GroupMember,
  GroupRole,
  MessageRow,
  ProfileSummary,
  UserSummary,
} from "@/lib/chat-format";
import type {
  ChatInvite,
  InvitePreview,
  ActiveSession,
  ChannelDirectoryEntry,
  ChatKind,
  ChatLastMessage,
  ChatPeer,
  ChatSummary,
  ContactSummary,
  GroupDetail,
  GroupMember,
  GroupRole,
  MessageRow,
  ProfileSummary,
  UserSummary,
  UserPrivacy,
} from "@/lib/chat-format";
import type { ReadByPerson, ReadByResult } from "@/lib/chat-format";
import { normalizeRole } from "@/lib/platform-roles";
import { plainTextOf } from "@/lib/message-entities";
import {
  INVITE_CODE_BYTES,
  LAST_MESSAGE_PREVIEW_CHARS,
  MAX_CHANNEL_MEMBERS,
  MAX_INVITES_PER_CHAT,
  MAX_PINNED_CHATS,
  SAVED_CHAT_NAME,
  SAVED_CHAT_TYPE,
  SECRET_CHAT_TYPE,
  SYSTEM_MESSAGE_TTL_MS,
} from "@/lib/constants";
import { deleteObject, errorChainText, objectKeyUploader, servingUrlFor } from "@/lib/storage";
import { parentKeyOfThumb, thumbKeyFor } from "@/lib/media/thumb";
import { isAvatarKey } from "@/lib/blob-stores";
import { escapeLikePattern } from "@/lib/like";
import { computeSafetyNumber } from "@/lib/secret-fingerprint";
import { buildSecretAttachmentEnvelope, type SecretAttachmentEnvelope } from "@/lib/secret-attachment";

// Preserve the existing query-layer API while keeping privacy/presence logic in
// a focused module. Existing routes and tests can continue importing from here.
import {
  parsePrivacySettings, isPresenceOnline, revealActivity,
  fieldVisible, areContacts, countSharedChats, getBlockRelation,
  canInteractWithUser, blockedUserIds, type PrivacyWhoScope,
} from "@/lib/privacy-queries";
export {
  parsePrivacySettings, updatePresence, isPresenceOnline, revealActivity, privacyScope,
  fieldVisible, areContacts, countSharedChats, getBlockRelation,
  canInteractWithUser, blockedUserIds,
} from "@/lib/privacy-queries";
export type { BlockRelation, InteractOutcome, PrivacyWhoScope } from "@/lib/privacy-queries";

import {
  hasCustomProfileStyle,
  loadDiscordProfileExtras,
  resolveActiveCustomStatus,
  resolveEffectivePresence,
} from "@/lib/discord-profile-queries";
import { normalizePresenceMode, parseProfileStyle } from "@/lib/discord-profile";

// Profile "identity" fields shared by the self + others' profile readers so the
// selects stay consistent in one place.
const profileIdentitySelect = {
  status: users.status,
  statusEmoji: users.statusEmoji,
  statusExpiresAt: users.statusExpiresAt,
  presenceStatus: users.presenceStatus,
  bannerImage: users.bannerImage,
  bannerColor: users.bannerColor,
  themePrimary: users.themePrimary,
  themeAccent: users.themeAccent,
  avatarDecoration: users.avatarDecoration,
  profileStyle: users.profileStyle,
  emojiStatus: users.emojiStatus,
  anthemTrack: users.anthemTrack,
  pinnedPlaylistId: users.pinnedPlaylistId,
  activeListening: users.activeListening,
  pronouns: users.pronouns,
  location: users.location,
  website: users.website,
  phone: users.phone,
  firstName: users.firstName,
  lastName: users.lastName,
  birthday: users.birthday,
  personalChannelId: users.personalChannelId,
} as const;

async function resolvePersonalChannel(
  db: Db,
  channelId: string | null | undefined
): Promise<{ id: string; name: string; image: string | null } | null> {
  if (!channelId) return null;
  const [row] = await db
    .select({ id: chats.id, name: chats.name, image: chats.image, type: chats.type })
    .from(chats)
    .where(eq(chats.id, channelId))
    .limit(1);
  if (!row || row.type !== "channel") return null;
  return { id: row.id, name: row.name ?? "Channel", image: row.image };
}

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
      createdBy: chats.createdBy,
      isPinned: chatParticipants.isPinned,
      pinnedOrder: chatParticipants.pinnedOrder,
      isMuted: chatParticipants.isMuted,
      mutedUntil: chatParticipants.mutedUntil,
      isArchived: chatParticipants.isArchived,
      folder: chatParticipants.folder,
      lastReadAt: chatParticipants.lastReadAt,
    })
    .from(chatParticipants)
    .innerJoin(chats, eq(chats.id, chatParticipants.chatId))
    .where(eq(chatParticipants.userId, userId))
    // Pinned chats sort above everything else. Within the pinned group the
    // explicit per-user pinned_order (set when pinning, rewritable by dragging)
    // decides, so the order the user arranged is kept — not recency, which
    // would shuffle rows under them whenever a pinned chat gets a message.
    // Unpinned chats fall back to recency below.
    //
    // coalesce() because `is_pinned` is a nullable column with a default; a row
    // written before the default landed would otherwise sort unpredictably.
    // `chats.id` is the tie-breaker, not decoration: without a total order, two
    // chats sharing a last_message_at (bulk imports, seeded data, two messages
    // in the same millisecond) can come back in a different order on each
    // query — SQL guarantees nothing for tied rows — and the list would
    // reshuffle between polls. The client comparator applies the same rule.
    .orderBy(
      desc(sql`coalesce(${chatParticipants.isPinned}, false)`),
      sql`${chatParticipants.pinnedOrder} asc nulls last`,
      desc(sql`coalesce(${chats.lastMessageAt}, ${chats.createdAt})`),
      desc(chats.id)
    );

  if (rows.length === 0) return [];

  // Secret chats resolve their counterpart exactly like DMs do (the title is
  // the other person), so they share the peer lookup.
  const directIds = rows
    .filter((r) => r.type === "direct" || r.type === SECRET_CHAT_TYPE)
    .map((r) => r.id);
  const peers = new Map<string, ChatPeer>();

  // Member/subscriber counts for groups & channels (so the list can render
  // "N members" / "N subscribers"). Fetched with one query; counted in JS
  // because a portable count+groupBy is fiddly on both the Neon HTTP and
  // PGlite drivers.
  const groupIds = rows.filter((r) => r.type === "group" || r.type === "channel").map((r) => r.id);
  const groupCounts = new Map<string, number>();
  if (groupIds.length > 0) {
    const partRows = await db
      .select({ chatId: chatParticipants.chatId })
      .from(chatParticipants)
      .where(inArray(chatParticipants.chatId, groupIds));
    for (const p of partRows) groupCounts.set(p.chatId, (groupCounts.get(p.chatId) ?? 0) + 1);
  }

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
        status: users.status,
        statusEmoji: users.statusEmoji,
        statusExpiresAt: users.statusExpiresAt,
        presenceStatus: users.presenceStatus,
        avatarDecoration: users.avatarDecoration,
        emojiStatus: users.emojiStatus,
        themePrimary: users.themePrimary,
        themeAccent: users.themeAccent,
        profileStyle: users.profileStyle,
        isOnline: users.isOnline,
        lastSeen: users.lastSeen,
        privacySettings: users.privacySettings,
      })
      .from(chatParticipants)
      .innerJoin(users, eq(users.id, chatParticipants.userId))
      .where(
        and(inArray(chatParticipants.chatId, directIds), ne(chatParticipants.userId, userId))
      );

    for (const p of peerRows) {
      // The viewer shares a chat with this peer, so they count as a contact.
      // Only a "nobody" policy (or Invisible mode) therefore hides activity here.
      const privacy = parsePrivacySettings(p.privacySettings);
      const revealed =
        revealActivity(privacy.lastSeen, true) &&
        normalizePresenceMode(p.presenceStatus) !== "invisible";
      const eff = resolveEffectivePresence({
        presenceStatus: p.presenceStatus,
        lastSeen: p.lastSeen,
        revealed,
      });
      const activeStatus = resolveActiveCustomStatus(p);
      const showPhoto = fieldVisible(privacy, "photo", { isSelf: false, isContact: true });
      peers.set(p.chatId, {
        id: p.id,
        username: p.username,
        name: p.name,
        displayName: p.displayName,
        image: showPhoto ? p.image : null,
        bio: p.bio,
        isOnline: eff.isOnline,
        presence: eff.presence,
        avatarDecoration: showPhoto ? p.avatarDecoration : null,
        emojiStatus: p.emojiStatus,
        themePrimary: p.themePrimary,
        themeAccent: p.themeAccent,
        profileStyle: parseProfileStyle(p.profileStyle),
        status: activeStatus.status,
        statusEmoji: activeStatus.statusEmoji,
        lastSeen: revealed ? p.lastSeen?.toISOString() ?? null : null,
      });
    }
  }

  // Unread counts and last-message previews, two batched queries for the whole
  // list (never one per chat — that is what makes a sidebar slow).
  const chatIds = rows.map((r) => r.id);
  const readMarkers = new Map<string, Date | null>();
  for (const r of rows) readMarkers.set(r.id, r.lastReadAt ?? null);
  const unread = await unreadCountsFor(db, userId, readMarkers);
  const lastMessages = await lastMessagesFor(db, chatIds, userId);
  const receipts = await othersReadStateFor(db, chatIds, userId);

  /**
   * Trim the preview body before it goes over the wire.
   *
   * The sidebar renders the last message as ONE truncated line, but the list
   * was shipping every message in full — a single long message costs the same
   * whether it is 60 characters or 4000, and this field alone was ~38% of the
   * response. Cutting it at a generous ceiling leaves the rendered preview
   * byte-for-byte identical (nothing near this length survives the clamp) while
   * bounding what one chatty conversation can do to the payload.
   *
   * The full body is always available from the thread endpoint; this is a
   * preview, not a source of truth.
   */
  const trimPreview = (m: ChatLastMessage | null): ChatLastMessage | null => {
    if (!m?.content || m.content.length <= LAST_MESSAGE_PREVIEW_CHARS) return m;
    return { ...m, content: m.content.slice(0, LAST_MESSAGE_PREVIEW_CHARS) };
  };

  return rows.map((r) => ({
    id: r.id,
    type: r.type,
    name: r.name,
    image: r.image,
    lastMessageAt: r.lastMessageAt?.toISOString() ?? null,
    createdAt: r.createdAt.toISOString(),
    createdBy: r.createdBy ?? null,
    isPinned: r.isPinned,
    pinnedOrder: r.pinnedOrder,
    isMuted: r.isMuted,
    mutedUntil: r.mutedUntil?.toISOString() ?? null,
    isArchived: r.isArchived,
    folder: r.folder,
    memberCount: r.type === "direct" || r.type === "saved" || r.type === SECRET_CHAT_TYPE ? null : groupCounts.get(r.id) ?? 0,
    peer: peers.get(r.id) ?? null,
    unreadCount: unread.get(r.id) ?? 0,
    lastReadAt: r.lastReadAt?.toISOString() ?? null,
    lastMessage: trimPreview(lastMessages.get(r.id) ?? null),
    othersReadAt: receipts.get(r.id)?.othersReadAt?.toISOString() ?? null,
    receiptsVisible: receipts.get(r.id)?.visible ?? false,
  }));
}

/**
 * Read-receipt state for many chats at once.
 *
 * Returns, per chat, the EARLIEST read marker among the other participants —
 * "everyone else has read up to here" — plus whether receipts may be shown.
 *
 * Two design points worth keeping:
 *
 *  • Receipts are derived from chat_participants.last_read_at, which Phase 1
 *    already maintains. The read_receipts table stays unused: a row per message
 *    per viewer would be a second, redundant copy of the same fact and a write
 *    on every message a user scrolls past.
 *
 *  • Receipts are MUTUAL. A user who turns their own receipts off stops seeing
 *    everyone else's, which is the rule people expect and the only version that
 *    cannot be gamed by watching others while hiding yourself. In a group, one
 *    member opting out hides the tick for that whole chat rather than silently
 *    reporting a "seen" that excludes them.
 *
 * Two queries total regardless of chat count, so the sidebar stays batched.
 */
async function othersReadStateFor(
  db: Db,
  chatIds: string[],
  viewerId: string
): Promise<Map<string, { othersReadAt: Date | null; visible: boolean }>> {
  // `blocked` is internal bookkeeping: a participant who has never read anything
  // means "not everyone has seen it", which must win over other members' markers
  // no matter what order the rows arrive in.
  type Acc = { othersReadAt: Date | null; visible: boolean; blocked: boolean };
  const out = new Map<string, Acc>();
  if (chatIds.length === 0) return new Map();

  // Every other participant's marker, with their privacy setting alongside.
  const rows = await db
    .select({
      chatId: chatParticipants.chatId,
      userId: chatParticipants.userId,
      lastReadAt: chatParticipants.lastReadAt,
      privacySettings: users.privacySettings,
    })
    .from(chatParticipants)
    .innerJoin(users, eq(users.id, chatParticipants.userId))
    .where(
      and(inArray(chatParticipants.chatId, chatIds), ne(chatParticipants.userId, viewerId))
    );

  // The viewer's own setting gates everything (mutuality).
  const [me] = await db
    .select({ privacySettings: users.privacySettings })
    .from(users)
    .where(eq(users.id, viewerId))
    .limit(1);
  const viewerShares = parsePrivacySettings(me?.privacySettings).readReceipts !== false;

  for (const id of chatIds) out.set(id, { othersReadAt: null, visible: viewerShares, blocked: false });

  for (const r of rows) {
    const cur = out.get(r.chatId);
    if (!cur) continue;

    if (parsePrivacySettings(r.privacySettings).readReceipts === false) {
      cur.visible = false;
      continue;
    }
    // "Everyone has seen it" is the WEAKEST claim: take the earliest marker, and
    // treat a participant who has never read anything as blocking the tick.
    if (!r.lastReadAt) {
      cur.othersReadAt = null;
      cur.blocked = true;
      continue;
    }
    if (cur.blocked) continue;
    if (!cur.othersReadAt || r.lastReadAt.getTime() < cur.othersReadAt.getTime()) {
      cur.othersReadAt = r.lastReadAt;
    }
  }

  const final = new Map<string, { othersReadAt: Date | null; visible: boolean }>();
  for (const [id, v] of out) {
    final.set(id, { othersReadAt: v.blocked ? null : v.othersReadAt, visible: v.visible });
  }
  return final;
}

/* ── Who has read a message ──────────────────────────────────────────────────
 *
 * The double tick already answers "has everybody seen this?". This answers the
 * follow-up a group actually needs: *who*.
 *
 * Three rules, all inherited from the tick rather than invented here:
 *
 *   • MUTUALITY. A viewer who turned their own receipts off does not get to
 *     read anybody else's. Same gate `readMarkersFor` applies, so the panel can
 *     never be more revealing than the tick it explains.
 *   • ONLY YOUR OWN MESSAGES. Read state is offered on messages the viewer
 *     sent, which is the question they are actually asking ("did they see
 *     mine?"). Reading the audience of somebody else's message is a different
 *     and more intrusive thing, so it is simply not on offer.
 *   • AN OPT-OUT IS NOT AN UNREAD. A member hiding their receipts is simply
 *     absent from the list. Naming them anywhere — even in a "not yet" column
 *     — would publish that they had NOT read it, which is precisely what they
 *     asked not to share. Absence leaks nothing.
 */

export async function readByForMessage(
  db: Db,
  chatId: string,
  messageId: string,
  viewerId: string
): Promise<ReadByResult | null> {
  const [msg] = await db
    .select({ id: messages.id, createdAt: messages.createdAt, senderId: messages.senderId })
    .from(messages)
    .where(and(eq(messages.id, messageId), eq(messages.chatId, chatId)))
    .limit(1);
  // Not your message, not your receipt to read.
  if (!msg || msg.senderId !== viewerId) return null;

  // The viewer's own setting decides whether the panel exists at all.
  const [me] = await db
    .select({ privacySettings: users.privacySettings })
    .from(users)
    .where(eq(users.id, viewerId))
    .limit(1);
  const visible = parsePrivacySettings(me?.privacySettings ?? null).readReceipts !== false;
  /*
   * Answer with nothing at all, rather than with a flag the caller has to
   * remember to honour. The panel already refuses to render these names, but
   * an opt-out that lives only in the UI is one curl away from leaking —
   * mutuality has to hold in the payload or it does not hold. Short-circuiting
   * here also skips the roster query for a viewer who cannot see the result.
   */
  if (!visible) {
    return { visible: false, read: [], totalOthers: 0 };
  }

  /*
   * Only the readers come back.
   *
   * A "not yet" list sounds helpful and is not: in a 200-member group it is
   * 197 rows telling you nothing, and it drags the entire roster across the
   * wire to render three names. So the filter happens in SQL — a member with no
   * marker, or a marker older than the message, never leaves the database — and
   * the roster itself is a COUNT rather than rows.
   */
  const [tally] = await db
    .select({ others: sql<number>`count(*)::int` })
    .from(chatParticipants)
    .where(and(eq(chatParticipants.chatId, chatId), ne(chatParticipants.userId, viewerId)));
  const totalOthers = tally?.others ?? 0;

  const rows = await db
    .select({
      id: users.id,
      name: users.name,
      displayName: users.displayName,
      username: users.username,
      image: users.image,
      lastReadAt: chatParticipants.lastReadAt,
      privacySettings: users.privacySettings,
    })
    .from(chatParticipants)
    .innerJoin(users, eq(users.id, chatParticipants.userId))
    .where(
      and(
        eq(chatParticipants.chatId, chatId),
        ne(chatParticipants.userId, viewerId),
        // A null marker (never opened) fails the comparison, which is right.
        gte(chatParticipants.lastReadAt, msg.createdAt)
      )
    )
    .orderBy(desc(chatParticipants.lastReadAt));

  const read: ReadByPerson[] = [];
  for (const r of rows) {
    // Somebody who hid their receipts is simply absent. They are not listed as
    // unread either — that would publish the opposite of what they asked for.
    if (parsePrivacySettings(r.privacySettings).readReceipts === false) continue;
    read.push({
      id: r.id,
      name: r.displayName || r.name || `@${r.username}`,
      username: r.username,
      image: r.image,
      readAt: r.lastReadAt ? r.lastReadAt.toISOString() : null,
    });
  }

  return { visible, read, totalOthers };
}

/**
 * Unread message counts for many chats at once.
 *
 * "Unread" means: not sent by the viewer, not soft-deleted, and created after
 * the viewer's `last_read_at` marker for that chat. A null marker means the
 * chat has never been opened, so everything from other people counts.
 *
 * One query for every chat, grouped in SQL. Counting in JS would mean pulling
 * every message row in every conversation into memory, and a per-chat query
 * would put the sidebar's cost on a 5-second poll loop.
 */
async function unreadCountsFor(
  db: Db,
  userId: string,
  markers: Map<string, Date | null>
): Promise<Map<string, number>> {
  const out = new Map<string, number>();
  const chatIds = Array.from(markers.keys());
  if (chatIds.length === 0) return out;

  // `last_read_at` differs per chat, so the comparison is expressed against the
  // participant row itself rather than as a bound parameter. A null marker is
  // treated as "beginning of time" so every foreign message counts.
  const rows = await db
    .select({
      chatId: messages.chatId,
      n: sql<number>`count(*)::int`,
    })
    .from(messages)
    .innerJoin(
      chatParticipants,
      and(
        eq(chatParticipants.chatId, messages.chatId),
        eq(chatParticipants.userId, userId)
      )
    )
    .where(
      and(
        inArray(messages.chatId, chatIds),
        ne(messages.senderId, userId),
        isNull(messages.deletedAt),
        // Service notices ("Ben left") are context, not correspondence: they
        // must not raise an unread badge that the user cannot meaningfully
        // "reply" to.
        //
        // Thread replies are excluded for the same shape of reason, and this is a
        // decision rather than an oversight: the chat line shows roots only, so a
        // badge counting replies would promise unread content the reader cannot
        // scroll to. The activity is not hidden — the chat surfaces at the top of
        // the list, and the root's chip says how many replies are waiting.
        ne(messages.type, "system"),
        isNull(messages.parentMessageId),
        sql`${messages.createdAt} > coalesce(${chatParticipants.lastReadAt}, to_timestamp(0))`
      )
    )
    .groupBy(messages.chatId);

  for (const r of rows) out.set(r.chatId, Number(r.n));
  return out;
}

/**
 * The newest message of each chat, for the list subtitle.
 *
 * Uses DISTINCT ON — Postgres's "first row per group" — so this stays a single
 * query no matter how many chats the user is in. The ORDER BY matches the
 * composite index added in migration 0008, so it reads straight off the index.
 *
 * Soft-deleted messages are included rather than skipped: if the newest message
 * was deleted, the list should say "This message was deleted", not silently
 * show the one before it (which would look like the message came back).
 */
async function lastMessagesFor(
  db: Db,
  chatIds: string[],
  viewerId: string
): Promise<Map<string, ChatLastMessage>> {
  const out = new Map<string, ChatLastMessage>();
  if (chatIds.length === 0) return out;

  const rows = await db
    .selectDistinctOn([messages.chatId], {
      id: messages.id,
      chatId: messages.chatId,
      senderId: messages.senderId,
      content: messages.content,
      type: messages.type,
      metadata: messages.metadata,
      createdAt: messages.createdAt,
      deletedAt: messages.deletedAt,
      timedSeconds: messages.timedSeconds,
      timedOpenedAt: messages.timedOpenedAt,
      senderName: users.name,
      senderDisplayName: users.displayName,
    })
    .from(messages)
    .innerJoin(users, eq(users.id, messages.senderId))
    .where(inArray(messages.chatId, chatIds))
    .orderBy(messages.chatId, desc(messages.createdAt), desc(messages.id));

  for (const r of rows) {
    // An unopened timed message hides its caption from the sidebar too — the
    // row stays in the list (labelled "Timed photo/video"), the text does not.
    // Not for the sender, though: the thread already shows them their own media
    // and caption, so hiding it from their own list would just be inconsistent.
    const lockedTimed =
      !!r.timedSeconds && !r.timedOpenedAt && !r.deletedAt && r.senderId !== viewerId;
    let musicLabel: string | null = null;
    if (r.type === "music" && r.metadata && typeof r.metadata === "object") {
      const m = (r.metadata as { music?: { title?: unknown; artist?: unknown; listenInvite?: unknown } }).music;
      if (m && typeof m.title === "string" && typeof m.artist === "string") {
        const base = `${m.title.trim().slice(0, 200)} — ${m.artist.trim().slice(0, 200)}`;
        musicLabel = m.listenInvite === true ? `Listen · ${base}` : base;
      }
    }
    // A game card's row says which game was asked, straight from the snapshot
    // the server wrote when the card was minted (the musicLabel pattern).
    let gameLabel: string | null = null;
    if (r.type === "game" && r.metadata && typeof r.metadata === "object") {
      const g = (r.metadata as { game?: { label?: unknown } }).game;
      if (g && typeof g.label === "string" && g.label.trim()) {
        gameLabel = g.label.trim().slice(0, 200);
      }
    }
    out.set(r.chatId, {
      id: r.id,
      senderId: r.senderId,
      // A deleted message must not leak its text through the sidebar.
      content: r.deletedAt || lockedTimed ? null : r.content,
      type: r.type,
      createdAt: r.createdAt.toISOString(),
      deletedAt: r.deletedAt?.toISOString() ?? null,
      senderName: r.senderDisplayName ?? r.senderName,
      isMine: r.senderId === viewerId,
      isTimed: lockedTimed,
      musicLabel,
      gameLabel,
    });
  }
  return out;
}

/**
 * Move the viewer's read marker for a chat forward.
 *
 * Only ever moves forward: an out-of-order request (a slow "mark read" landing
 * after a newer one, or a stale tab catching up) must not resurrect unread
 * badges the user already cleared. `readAt` is clamped to now so a client
 * cannot mark future messages read by sending a timestamp from next year.
 *
 * Returns the effective marker, or null when the user is not a participant —
 * which the route turns into a 404 rather than silently succeeding.
 */
export async function markChatRead(
  db: Db,
  chatId: string,
  userId: string,
  readAt: Date = new Date()
): Promise<{ lastReadAt: string; unreadCount: number } | null> {
  const [row] = await db
    .select({ id: chatParticipants.id, lastReadAt: chatParticipants.lastReadAt })
    .from(chatParticipants)
    .where(and(eq(chatParticipants.chatId, chatId), eq(chatParticipants.userId, userId)))
    .limit(1);
  if (!row) return null;

  const now = new Date();
  const clamped = readAt.getTime() > now.getTime() ? now : readAt;
  const effective =
    row.lastReadAt && row.lastReadAt.getTime() >= clamped.getTime() ? row.lastReadAt : clamped;

  if (!row.lastReadAt || effective.getTime() !== row.lastReadAt.getTime()) {
    await db
      .update(chatParticipants)
      .set({ lastReadAt: effective })
      .where(eq(chatParticipants.id, row.id));
  }

  const counts = await unreadCountsFor(db, userId, new Map([[chatId, effective]]));
  return { lastReadAt: effective.toISOString(), unreadCount: counts.get(chatId) ?? 0 };
}

/** Total unread messages across every chat — used for the app-wide badge. */
export async function totalUnreadCount(db: Db, userId: string): Promise<number> {
  const parts = await db
    .select({ chatId: chatParticipants.chatId, lastReadAt: chatParticipants.lastReadAt })
    .from(chatParticipants)
    .where(eq(chatParticipants.userId, userId));
  if (parts.length === 0) return 0;

  const markers = new Map<string, Date | null>();
  for (const p of parts) markers.set(p.chatId, p.lastReadAt ?? null);
  const counts = await unreadCountsFor(db, userId, markers);

  let total = 0;
  for (const n of counts.values()) total += n;
  return total;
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
/**
 * A user's profile as seen by `viewerId`. Presence (online / last seen) is
 * revealed only when the target's privacy settings allow it: the target sees
 * their own presence; others see it only under "everyone", or "contacts" when
 * they share a chat. Non-presence fields are always public.
 */
export async function getUserProfileForViewer(
  db: Db,
  userId: string,
  viewerId: string,
  chatId?: string | null
): Promise<ProfileSummary | null> {
  const [row] = await db
    .select({
      id: users.id,
      username: users.username,
      name: users.name,
      displayName: users.displayName,
      image: users.image,
      bio: users.bio,
      ...profileIdentitySelect,
      isOnline: users.isOnline,
      lastSeen: users.lastSeen,
      privacySettings: users.privacySettings,
      createdAt: users.createdAt,
    })
    .from(users)
    .where(eq(users.id, userId))
    .limit(1);

  if (!row) return null;

  const isSelf = userId === viewerId;

  // Blocking outranks every other visibility rule. `blockedBy` (the profile's
  // owner has blocked the viewer) hides presence and personal detail exactly as
  // a "nobody" privacy scope would — someone you blocked should not keep
  // watching you come online. `blocked` (the viewer blocked them) hides nothing
  // extra; it is surfaced so the UI can show "Unblock" instead of "Message".
  const { blocked, blockedBy } = isSelf
    ? { blocked: false, blockedBy: false }
    : await getBlockRelation(db, viewerId, userId);

  const contact = isSelf || (blockedBy ? false : await areContacts(db, userId, viewerId));
  const mode = normalizePresenceMode(row.presenceStatus);
  const revealed =
    isSelf ||
    (!blockedBy &&
      mode !== "invisible" &&
      revealActivity(parsePrivacySettings(row.privacySettings).lastSeen, contact));
  const sharedChatCount = isSelf ? undefined : await countSharedChats(db, userId, viewerId);
  const privacy = parsePrivacySettings(row.privacySettings);
  // Shared with search, the contact list and forward attribution so one setting
  // means the same thing everywhere.
  const show = (key: string, fallback: PrivacyWhoScope = "everyone") =>
    fieldVisible(privacy, key, { isSelf, isContact: contact, blockedBy }, fallback);

  const showPhoto = show("photo");
  const parsedStyle = parseProfileStyle(row.profileStyle);
  const vis = parsedStyle.sectionVisibility ?? {};
  const canSeeSection = (scope?: "everyone" | "contacts") =>
    isSelf || (!blockedBy && (scope !== "contacts" || contact));

  const personalChannel = await resolvePersonalChannel(db, row.personalChannelId);
  const effPresence = resolveEffectivePresence({
    presenceStatus: row.presenceStatus,
    lastSeen: row.lastSeen,
    revealed,
    isSelf,
  });
  const activeStatus =
    blockedBy || !canSeeSection(vis.status)
      ? { status: null, statusEmoji: null, statusExpiresAt: null }
      : resolveActiveCustomStatus(row);
  const extras = await loadDiscordProfileExtras(db, row.id, viewerId, {
    isSelf,
    includeActivities: revealed && canSeeSection(vis.activity),
    blockedBy,
    hasCustomStyle: hasCustomProfileStyle(row),
    hasPersonalChannel: Boolean(personalChannel),
    activeListeningRaw: row.activeListening,
    anthemTrackRaw: row.anthemTrack,
    pinnedPlaylistId: row.pinnedPlaylistId,
    chatId: chatId ?? null,
    guestbookEnabled: parsedStyle.guestbookEnabled !== false,
    createdAt: row.createdAt,
    showListening: canSeeSection(vis.activity),
  });

  // Strip savedLooks from other people's wire profile (saved presets are personal)
  const publicStyle = blockedBy
    ? null
    : (() => {
        const clone = { ...parsedStyle };
        if (!isSelf) delete clone.savedLooks;
        if (!canSeeSection(vis.localTime)) {
          clone.showLocalTime = false;
          clone.timeZone = null;
        }
        return clone;
      })();

  return {
    id: row.id,
    username: row.username,
    name: row.name,
    displayName: row.displayName,
    image: showPhoto ? row.image : null,
    bannerImage: showPhoto ? row.bannerImage : null,
    bannerColor: blockedBy ? null : row.bannerColor,
    themePrimary: blockedBy ? null : row.themePrimary,
    themeAccent: blockedBy ? null : row.themeAccent,
    avatarDecoration: showPhoto ? row.avatarDecoration : null,
    emojiStatus: blockedBy ? null : row.emojiStatus,
    profileStyle: publicStyle,
    quietHoursActive: canSeeSection(vis.localTime) ? extras.quietHoursActive : false,
    isContactOfTarget: contact,
    guestbookEntries: extras.guestbookEntries,
    groupProfile: extras.groupProfile,
    bio: show("bio") ? row.bio : null,
    status: activeStatus.status,
    statusEmoji: activeStatus.statusEmoji,
    statusExpiresAt: activeStatus.statusExpiresAt,
    ...(isSelf ? { presenceStatus: mode } : {}),
    presence: effPresence.presence,
    badges: extras.badges,
    achievements: extras.achievements,
    activities: extras.activities,
    viewerNote: extras.viewerNote,
    mutualGroupsCount: canSeeSection(vis.mutuals) ? extras.mutualGroupsCount : 0,
    mutualContactsCount: canSeeSection(vis.mutuals) ? extras.mutualContactsCount : 0,
    anthemTrack: extras.anthemTrack,
    pinnedPlaylistId: blockedBy ? null : row.pinnedPlaylistId,
    pinnedPlaylist: extras.pinnedPlaylist,
    gameStats: blockedBy ? undefined : extras.gameStats,
    pronouns: blockedBy ? null : row.pronouns,
    location: blockedBy ? null : row.location,
    website: blockedBy ? null : row.website,
    phone: show("phone", "contacts") ? row.phone : null,
    firstName: row.firstName,
    lastName: row.lastName,
    birthday: show("birthday", "contacts") ? row.birthday : null,
    personalChannelId: row.personalChannelId,
    personalChannel,
    isOnline: effPresence.isOnline,
    lastSeen: revealed ? row.lastSeen?.toISOString() ?? null : null,
    createdAt: row.createdAt.toISOString(),
    isSelf,
    sharedChatCount,
    blocked,
    blockedBy,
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
      ...profileIdentitySelect,
      // Self only, and only so the settings menu can offer "Moderation" at all.
      // It is a display affordance: every admin route re-reads the column (see
      // requireAdmin in lib/reports.ts), because hiding a menu item is not
      // authorization and a hand-typed URL is one request away. It is absent from
      // `getUserProfileForViewer` on purpose — publishing who the operators are
      // turns an admin list into a target list.
      platformRole: users.platformRole,
      isOnline: users.isOnline,
      lastSeen: users.lastSeen,
      privacySettings: users.privacySettings,
      createdAt: users.createdAt,
    })
    .from(users)
    .where(eq(users.id, userId))
    .limit(1);

  if (!row) return null;

  const [settings] = await db
    .select({
      notificationsEnabled: userSettings.notificationsEnabled,
      prefs: userSettings.prefs,
      theme: userSettings.theme,
      twoStepHash: userSettings.twoStepHash,
      quietHours: userSettings.quietHours,
    })
    .from(userSettings)
    .where(eq(userSettings.userId, userId))
    .limit(1);

  let prefs: Record<string, unknown> | null = null;
  if (settings?.prefs) {
    try {
      prefs = JSON.parse(settings.prefs) as Record<string, unknown>;
    } catch {
      prefs = null;
    }
  }

  const personalChannel = await resolvePersonalChannel(db, row.personalChannelId);
  const selfMode = normalizePresenceMode(row.presenceStatus);
  const selfEff = resolveEffectivePresence({
    presenceStatus: row.presenceStatus,
    lastSeen: row.lastSeen,
    revealed: true,
    isSelf: true,
  });
  const activeStatus = resolveActiveCustomStatus(row);
  const extras = await loadDiscordProfileExtras(db, row.id, row.id, {
    isSelf: true,
    includeActivities: true,
    blockedBy: false,
    hasCustomStyle: hasCustomProfileStyle(row),
    hasPersonalChannel: Boolean(personalChannel),
    activeListeningRaw: row.activeListening,
    anthemTrackRaw: row.anthemTrack,
    pinnedPlaylistId: row.pinnedPlaylistId,
    createdAt: row.createdAt,
  });

  return {
    id: row.id,
    username: row.username,
    name: row.name,
    displayName: row.displayName,
    image: row.image,
    bannerImage: row.bannerImage,
    bannerColor: row.bannerColor,
    themePrimary: row.themePrimary,
    themeAccent: row.themeAccent,
    avatarDecoration: row.avatarDecoration,
    emojiStatus: row.emojiStatus,
    profileStyle: parseProfileStyle(row.profileStyle),
    quietHoursActive: extras.quietHoursActive,
    guestbookEntries: extras.guestbookEntries,
    bio: row.bio,
    status: activeStatus.status,
    statusEmoji: activeStatus.statusEmoji,
    statusExpiresAt: activeStatus.statusExpiresAt,
    presenceStatus: selfMode,
    presence: selfEff.presence,
    badges: extras.badges,
    achievements: extras.achievements,
    activities: extras.activities,
    anthemTrack: extras.anthemTrack,
    pinnedPlaylistId: row.pinnedPlaylistId,
    pinnedPlaylist: extras.pinnedPlaylist,
    gameStats: extras.gameStats,
    pronouns: row.pronouns,
    location: row.location,
    website: row.website,
    phone: row.phone,
    firstName: row.firstName,
    lastName: row.lastName,
    birthday: row.birthday,
    personalChannelId: row.personalChannelId,
    personalChannel,
    email: row.email,
    isOnline: isPresenceOnline(row.lastSeen),
    lastSeen: row.lastSeen?.toISOString() ?? null,
    createdAt: row.createdAt.toISOString(),
    isSelf: true,
    // Normalized, not defaulted: the column is free text, so a value the ladder has
    // never heard of must read as "member" (no powers, no badge) rather than
    // reaching the client as a string some `role === "admin"` check will miss.
    role: normalizeRole(row.platformRole),
    privacy: parsePrivacySettings(row.privacySettings),
    notificationsEnabled: settings?.notificationsEnabled ?? true,
    prefs,
    twoStepEnabled: !!settings?.twoStepHash,
    // Passed through raw: the read path that acts on it (lib/push.ts) validates
    // with the same helper, so a row written before a schema change is ignored
    // rather than thrown on.
    quietHours: settings?.quietHours ?? null,
  };
}

/**
 * Update the signed-in user's privacy and notification preferences.
 *
 * Privacy lives in the users.privacy_settings JSON; the notifications flag lives
 * in user_settings (upserted on first write).
 */
export async function updateUserSettings(
  db: Db,
  userId: string,
  fields: {
    lastSeen?: "everyone" | "contacts" | "nobody";
    readReceipts?: boolean;
    notificationsEnabled?: boolean;
    privacyExtra?: Record<string, string>;
    prefs?: Record<string, unknown>;
    quietHours?: {
      enabled: boolean;
      start: string;
      end: string;
      timeZone: string;
    } | null;
  }
): Promise<ProfileSummary | null> {
  const [existing] = await db
    .select({ privacySettings: users.privacySettings })
    .from(users)
    .where(eq(users.id, userId))
    .limit(1);
  if (!existing) return null;

  const next = parsePrivacySettings(existing.privacySettings) as UserPrivacy & Record<string, unknown>;
  if (fields.lastSeen) next.lastSeen = fields.lastSeen;
  if (fields.readReceipts !== undefined) next.readReceipts = fields.readReceipts;
  if (fields.privacyExtra) {
    for (const [k, v] of Object.entries(fields.privacyExtra)) next[k] = v;
  }

  await db
    .update(users)
    .set({ privacySettings: JSON.stringify(next) })
    .where(eq(users.id, userId));

  if (
    fields.notificationsEnabled !== undefined ||
    fields.prefs !== undefined ||
    fields.quietHours !== undefined
  ) {
    const patch: {
      notificationsEnabled?: boolean;
      prefs?: string;
      theme?: string;
      quietHours?: unknown;
    } = {};
    if (fields.quietHours !== undefined) {
      // null is a real answer here ("turn it off and forget the window"), so the
      // check is `undefined`, not truthiness.
      patch.quietHours = fields.quietHours;
    }
    if (fields.notificationsEnabled !== undefined) patch.notificationsEnabled = fields.notificationsEnabled;
    if (fields.prefs !== undefined) {
      patch.prefs = JSON.stringify(fields.prefs);
      if (typeof fields.prefs.theme === "string") patch.theme = fields.prefs.theme;
    }
    await db
      .insert(userSettings)
      .values({
        userId,
        notificationsEnabled: fields.notificationsEnabled ?? true,
        prefs: patch.prefs,
        theme: patch.theme ?? "dark",
        // Set on insert as well as on update: a user's very first settings write
        // can be "turn quiet hours on", and dropping it here would store the
        // intent as silence.
        quietHours: patch.quietHours ?? null,
      })
      .onConflictDoUpdate({
        target: userSettings.userId,
        set: patch,
      });
  }

  return getSelfProfile(db, userId);
}

/** Update editable profile fields for the signed-in user. Returns updated profile. */
export async function updateProfile(
  db: Db,
  userId: string,
  fields: {
    displayName?: string | null;
    bio?: string | null;
    image?: string | null;
    bannerImage?: string | null;
    bannerColor?: string | null;
    themePrimary?: string | null;
    themeAccent?: string | null;
    avatarDecoration?: string | null;
    emojiStatus?: string | null;
    profileStyle?: unknown;
    anthemTrack?: unknown;
    pinnedPlaylistId?: string | null;
    presenceStatus?: string;
    status?: string | null;
    statusEmoji?: string | null;
    statusExpiresAt?: Date | null;
    pronouns?: string | null;
    location?: string | null;
    website?: string | null;
    phone?: string | null;
    firstName?: string | null;
    lastName?: string | null;
    birthday?: string | null;
    username?: string;
    personalChannelId?: string | null;
  }
): Promise<ProfileSummary | null> {
  await db.update(users).set(fields).where(eq(users.id, userId));
  return getSelfProfile(db, userId);
}

export async function usernameTaken(db: Db, username: string, exceptUserId?: string): Promise<boolean> {
  const [row] = await db
    .select({ id: users.id })
    .from(users)
    .where(sql`lower(${users.username}) = lower(${username})`)
    .limit(1);
  if (!row) return false;
  return exceptUserId ? row.id !== exceptUserId : true;
}

export async function emailTaken(db: Db, email: string, exceptUserId?: string): Promise<boolean> {
  const [row] = await db
    .select({ id: users.id })
    .from(users)
    .where(sql`lower(${users.email}) = lower(${email})`)
    .limit(1);
  if (!row) return false;
  return exceptUserId ? row.id !== exceptUserId : true;
}

export async function listBlockedUsers(db: Db, ownerId: string): Promise<UserSummary[]> {
  return db
    .select({
      id: users.id,
      username: users.username,
      name: users.name,
      displayName: users.displayName,
      image: users.image,
      bio: users.bio,
    })
    .from(blockedUsers)
    .innerJoin(users, eq(users.id, blockedUsers.blockedUserId))
    .where(eq(blockedUsers.ownerUserId, ownerId));
}

export async function blockUser(db: Db, ownerId: string, targetId: string): Promise<"ok" | "self" | "exists"> {
  if (ownerId === targetId) return "self";
  const [existing] = await db
    .select({ id: blockedUsers.id })
    .from(blockedUsers)
    .where(and(eq(blockedUsers.ownerUserId, ownerId), eq(blockedUsers.blockedUserId, targetId)))
    .limit(1);
  if (existing) return "exists";
  await db.insert(blockedUsers).values({ ownerUserId: ownerId, blockedUserId: targetId });
  return "ok";
}

export async function unblockUser(db: Db, ownerId: string, targetId: string): Promise<boolean> {
  const [row] = await db
    .select({ id: blockedUsers.id })
    .from(blockedUsers)
    .where(and(eq(blockedUsers.ownerUserId, ownerId), eq(blockedUsers.blockedUserId, targetId)))
    .limit(1);
  if (!row) return false;
  await db.delete(blockedUsers).where(eq(blockedUsers.id, row.id));
  return true;
}

/**
 * Pin or unpin one chat for one participant.
 *
 * A freshly pinned chat lands AT THE TOP of its user's pinned section (rank 1)
 * and every already-pinned chat shifts down one — Telegram's behavior. The user
 * can then drag chats into any arrangement (reorderPinnedChats); the client
 * sidebar reads `pinnedOrder` 1..n and the server sorts by it.
 *
 * The ceiling is MAX_PINNED_CHATS and it is enforced HERE, in the query layer,
 * so every caller (the PATCH route, and anything future) shares one rule.
 * Unpinning clears the position; any gap left behind is harmless because
 * ordering reads relative values and reorder rewrites a clean 1..n sequence.
 */
export type PinChatResult = "ok" | "not-found" | "limit";

export async function setChatPinned(
  db: Db,
  chatId: string,
  userId: string,
  pinned: boolean
): Promise<PinChatResult> {
  const [row] = await db
    .select({ id: chatParticipants.id, isPinned: chatParticipants.isPinned })
    .from(chatParticipants)
    .where(and(eq(chatParticipants.chatId, chatId), eq(chatParticipants.userId, userId)))
    .limit(1);
  if (!row) return "not-found";
  if (row.isPinned === pinned) return "ok";

  if (pinned) {
    const [{ count }] = await db
      .select({ count: sql<number>`count(*)::int` })
      .from(chatParticipants)
      .where(
        and(eq(chatParticipants.userId, userId), sql`coalesce(${chatParticipants.isPinned}, false) = true`)
      );
    if (count >= MAX_PINNED_CHATS) return "limit";
    if (count > 0) {
      // Make room at the top. At most MAX_PINNED_CHATS rows exist per user, so
      // one incrementing UPDATE is cheaper and simpler than reading+writes.
      await db
        .update(chatParticipants)
        .set({ pinnedOrder: sql`${chatParticipants.pinnedOrder} + 1` })
        .where(and(eq(chatParticipants.userId, userId), isNotNull(chatParticipants.pinnedOrder)));
    }
    await db
      .update(chatParticipants)
      .set({ isPinned: true, pinnedOrder: 1 })
      .where(eq(chatParticipants.id, row.id));
    return "ok";
  }

  await db
    .update(chatParticipants)
    .set({ isPinned: false, pinnedOrder: null })
    .where(eq(chatParticipants.id, row.id));
  return "ok";
}

/**
 * Persist a user's new pinned-chat order after a drag.
 *
 * `orderedIds` must be EXACTLY the set of chats this user currently has pinned
 * (any missing/foreign/duplicate id is rejected) so a client can never smuggle
 * an unpinned chat into the pinned section, drop one silently, or reorder
 * someone else's list. Orders are written 1..n in the given sequence.
 */
export async function reorderPinnedChats(
  db: Db,
  userId: string,
  orderedIds: string[]
): Promise<"ok" | "mismatch"> {
  const clean = Array.from(new Set(orderedIds));
  if (clean.length !== orderedIds.length || clean.length === 0 || clean.length > MAX_PINNED_CHATS) {
    return "mismatch";
  }
  const pinned = await db
    .select({ id: chatParticipants.id, chatId: chatParticipants.chatId })
    .from(chatParticipants)
    .where(
      and(eq(chatParticipants.userId, userId), sql`coalesce(${chatParticipants.isPinned}, false) = true`)
    );
  if (pinned.length !== clean.length) return "mismatch";
  const pinnedSet = new Set(pinned.map((p) => p.chatId));
  if (!clean.every((id) => pinnedSet.has(id))) return "mismatch";

  // Only a handful of rows are ever touched (<= MAX_PINNED_CHATS); the Neon
  // HTTP driver has no multi-statement transactions, so sequential updates are
  // the portable way to write 1..n without a CASE per row.
  const orderByChat = new Map(clean.map((chatId, index) => [chatId, index + 1]));
  for (const p of pinned) {
    await db
      .update(chatParticipants)
      .set({ pinnedOrder: orderByChat.get(p.chatId) ?? null })
      .where(eq(chatParticipants.id, p.id));
  }
  return "ok";
}

/**
 * Mute, unmute, or snooze (7.11) — one row, one write.
 *
 * `until` is the snooze half: mute now and unmute at that instant. The client
 * never has to remember to wake the chat up, because the cleanup sweep reads
 * `muted_until` and clears both columns when it passes. Any write without
 * `until` clears it, so a plain unmute can never leave a stale snooze behind to
 * re-mute the chat an hour later.
 *
 * A snooze whose instant has already passed is treated as no mute at all.
 * Asking for "muted until 09:00" at 09:30 means the quiet part is over, and a
 * literal mute would leave the chat silent with nothing left to lift it.
 */
export async function setChatMuted(
  db: Db,
  chatId: string,
  userId: string,
  muted: boolean,
  until: Date | null = null
): Promise<boolean> {
  const [row] = await db
    .select({ id: chatParticipants.id })
    .from(chatParticipants)
    .where(and(eq(chatParticipants.chatId, chatId), eq(chatParticipants.userId, userId)))
    .limit(1);
  if (!row) return false;
  const expired = until !== null && until.getTime() <= Date.now();
  const untilAt: Date | null = muted && until && !expired ? until : null;
  await db
    .update(chatParticipants)
    .set({ isMuted: muted && !expired, mutedUntil: untilAt })
    .where(eq(chatParticipants.id, row.id));
  return true;
}

export async function leaveChat(db: Db, chatId: string, userId: string): Promise<boolean> {
  const [row] = await db
    .select({ id: chatParticipants.id })
    .from(chatParticipants)
    .where(and(eq(chatParticipants.chatId, chatId), eq(chatParticipants.userId, userId)))
    .limit(1);
  if (!row) return false;

  // Saved Messages cannot be left: it is a per-user chat, not a room, and the
  // only member IS the user. Refusing here (the one chokepoint) is what keeps
  // the dedicated sidebar row from ever pointing at a chat that was "removed".
  const [chat] = await db
    .select({ type: chats.type })
    .from(chats)
    .where(eq(chats.id, chatId))
    .limit(1);
  if (chat?.type === SAVED_CHAT_TYPE) return false;

  await db.delete(chatParticipants).where(eq(chatParticipants.id, row.id));
  return true;
}

/**
 * Put a chat back in the list after a "removed" toast was undone (7.9).
 *
 * This is the exact inverse of `leaveChat`, and it is deliberately narrow: it
 * re-creates the PARTICIPANT row and nothing else. It cannot resurrect content
 * (leaving never deleted any), cannot re-add somebody else, and refuses any chat
 * that has since been deleted or that the caller can no longer see — the undo is
 * a courtesy on the local list, not a way back into a room you were removed from.
 */
export async function rejoinChat(db: Db, chatId: string, userId: string): Promise<boolean> {
  const [chat] = await db
    .select({ id: chats.id, type: chats.type })
    .from(chats)
    .where(eq(chats.id, chatId))
    .limit(1);
  // Saved Messages is per-user and can never be left, so it can never be reused
  // here either; a vanished chat has nothing to rejoin.
  if (!chat || chat.type === SAVED_CHAT_TYPE) return false;

  await db
    .insert(chatParticipants)
    .values({ chatId, userId, role: "member" })
    .onConflictDoNothing();
  return true;
}

export async function deleteAllContacts(db: Db, ownerId: string): Promise<number> {
  const rows = await db.select({ id: contacts.id }).from(contacts).where(eq(contacts.ownerUserId, ownerId));
  if (rows.length === 0) return 0;
  await db.delete(contacts).where(eq(contacts.ownerUserId, ownerId));
  return rows.length;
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

/**
 * The existing secret chat between two people, if one exists.
 *
 * A secret chat is a 1:1 room (type "secret") whose content is end-to-end
 * encrypted. One per pair, like a DM: the lookup is the same pairwise
 * membership scan `findDirectChat` uses, scoped to the secret type.
 */
export async function findSecretChat(db: Db, userA: string, userB: string): Promise<string | null> {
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
        eq(chats.type, SECRET_CHAT_TYPE),
        inArray(chats.id, participantChats(userA)),
        inArray(chats.id, participantChats(userB))
      )
    )
    .limit(1);

  return row?.id ?? null;
}

/**
 * Create a secret chat between two people.
 *
 * Structurally a DM with a different type: both participants are added
 * immediately, so the chat appears in the counterpart's list and their client
 * can publish a key and start reading. No name, no member count — the peer
 * resolves the title exactly like a direct chat does.
 */
export async function createSecretChat(db: Db, userA: string, userB: string): Promise<string> {
  const [chat] = await db
    .insert(chats)
    .values({ type: SECRET_CHAT_TYPE, createdBy: userA })
    .returning({ id: chats.id });

  await db.insert(chatParticipants).values([
    { chatId: chat.id, userId: userA, role: "member" },
    { chatId: chat.id, userId: userB, role: "member" },
  ]);

  return chat.id;
}

/** Whether a chat is a secret chat (no membership implied). */
export async function isSecretChat(db: Db, chatId: string): Promise<boolean> {
  const [row] = await db.select({ type: chats.type }).from(chats).where(eq(chats.id, chatId)).limit(1);
  return row?.type === SECRET_CHAT_TYPE;
}

/**
 * Record (or replace) this user's public key half for a secret chat.
 *
 * The public key is the only secret-chat material the server ever holds, and it
 * is public by definition — this write is an upsert on the composite primary
 * key, so a re-publish (new device, rotated key) overwrites rather than stacks.
 */
/** One published key, with the device it belongs to. */
export type SecretDeviceKey = {
  userId: string;
  /** Empty string for keys published before devices existed. */
  deviceId: string;
  deviceLabel: string | null;
  publicKey: string;
  updatedAt: string;
};

/**
 * Publish (or refresh) one DEVICE's key for a chat.
 *
 * The conflict target includes the device id, so a second device adds a key
 * instead of overwriting the first. That overwrite is what made a new laptop look
 * like an identity change: same person, same chat, different key, and the other
 * side had no way to tell a new device from an attacker.
 *
 * `deviceId` defaults to the empty string so callers that predate devices keep
 * working and their rows read as "the one device this person had".
 */
export async function upsertSecretKey(
  db: Db,
  chatId: string,
  userId: string,
  publicKey: string,
  deviceId = "",
  deviceLabel?: string | null
): Promise<void> {
  await db
    .insert(secretChatKeys)
    .values({
      chatId,
      userId,
      publicKey,
      deviceId,
      deviceLabel: deviceLabel ?? null,
      updatedAt: new Date(),
    })
    .onConflictDoUpdate({
      target: [secretChatKeys.chatId, secretChatKeys.userId, secretChatKeys.deviceId],
      set: {
        publicKey,
        updatedAt: new Date(),
        // A device that renames itself republishes; a null label here would wipe
        // a name the user chose, so an absent label leaves the stored one alone.
        ...(deviceLabel !== undefined ? { deviceLabel } : {}),
      },
    });
}

/**
 * The devices a message from `senderId` has to be sealed for: every device the
 * OTHER person in a one-to-one secret chat has published.
 *
 * Returns null when there is no such list to enforce:
 *   • the chat is not secret, or is a secret GROUP — a group message is sealed
 *     once under the group key, and the pairwise envelopes that carry that key
 *     are each addressed to one member, which the server cannot tell apart;
 *   • keys published before devices existed (an empty device id) — they name no
 *     device, so no envelope could list them.
 *
 * The sender's own devices are never required. A message is not sealed for its
 * author; the device that wrote it reads it back by re-deriving its own key.
 */
export async function secretPeerDeviceIds(
  db: Db,
  chatId: string,
  senderId: string
): Promise<string[] | null> {
  const [chat] = await db
    .select({ type: chats.type, name: chats.name })
    .from(chats)
    .where(eq(chats.id, chatId))
    .limit(1);
  // A named secret chat is a group; that is the same test the client uses.
  if (!chat || chat.type !== SECRET_CHAT_TYPE || chat.name !== null) return null;
  const keys = await listSecretChatDeviceKeys(db, chatId);
  return keys.filter((k) => k.userId !== senderId && k.deviceId !== "").map((k) => k.deviceId);
}

/** Every published key in the chat, one per device, newest first. */
export async function listSecretChatDeviceKeys(
  db: Db,
  chatId: string
): Promise<SecretDeviceKey[]> {
  const rows = await db
    .select({
      userId: secretChatKeys.userId,
      deviceId: secretChatKeys.deviceId,
      deviceLabel: secretChatKeys.deviceLabel,
      publicKey: secretChatKeys.publicKey,
      updatedAt: secretChatKeys.updatedAt,
    })
    .from(secretChatKeys)
    .where(eq(secretChatKeys.chatId, chatId))
    .orderBy(desc(secretChatKeys.updatedAt));
  return rows.map((r) => ({ ...r, updatedAt: r.updatedAt.toISOString() }));
}

/**
 * The public keys of every participant of a secret chat, keyed by user id.
 *
 * Callers must have checked membership first; the response only carries public
 * keys, which is all a client needs to derive the shared AES key.
 */
/**
 * The current key of each participant, keyed by user id.
 *
 * With several devices per person this is deliberately lossy — it answers "which
 * key is this person using now", newest first, which is what the pre-device
 * callers all want. Anything that needs to address a specific device uses
 * listSecretChatDeviceKeys.
 */
export async function listSecretChatKeys(db: Db, chatId: string): Promise<Map<string, string>> {
  const rows = await listSecretChatDeviceKeys(db, chatId);
  const out = new Map<string, string>();
  // Already newest-first, so the first key seen for a user is the current one.
  for (const r of rows) if (!out.has(r.userId)) out.set(r.userId, r.publicKey);
  return out;
}

/**
 * What a caller is allowed to know about a secret chat's safety number.
 *
 * The four states are the whole authorization story, so they are spelled out
 * rather than collapsed into `null`:
 *   • "missing"   — no such secret chat (a caller must not learn which ids exist).
 *   • "forbidden" — the chat exists but the caller is not in it.
 *   • "pending"   — the caller is in it, but fewer than two public keys have
 *                   been published, so there is no pair to fingerprint yet.
 *   • "ready"     — the number, derived from the two published public keys.
 */
export type SecretSafetyNumberView =
  | { state: "missing" }
  | { state: "forbidden" }
  | { state: "pending"; published: number; participants: number }
  | {
      state: "ready";
      digits: string;
      groups: string[];
      keys: Record<string, string>;
      /** Which device on each side this number describes. */
      myDeviceId: string;
      peerDeviceId: string;
      /**
       * Every device the OTHER person has published, each with the number it
       * forms against the caller's current device. Verification is per device:
       * trusting their phone says nothing about their laptop, and a number that
       * quietly covered both would be a number nobody actually compared.
       */
      peerDevices: Array<{
        deviceId: string;
        deviceLabel: string | null;
        publicKey: string;
        digits: string;
        groups: string[];
      }>;
    };

/**
 * The safety number of a secret chat, participant-gated.
 *
 * The derivation (lib/secret-fingerprint.ts) touches public keys only, so the
 * server can compute it — but computing it is not the same as being allowed to
 * see it. A stranger who could read the number would learn which key pair a
 * conversation is using, which is exactly the fact a MITM needs to check their
 * substitution against. So the membership check happens HERE, in the query, and
 * not only in the route: a future caller cannot forget it.
 *
 * Two published keys are required. Before that there is no pair to fingerprint,
 * and inventing a number from one half would give the user something to compare
 * that means nothing.
 */
export async function secretChatSafetyNumber(
  db: Db,
  chatId: string,
  userId: string,
  opts: { myDeviceId?: string; peerDeviceId?: string } = {}
): Promise<SecretSafetyNumberView> {
  if (!(await isSecretChat(db, chatId))) return { state: "missing" };
  if (!(await isParticipant(db, chatId, userId))) return { state: "forbidden" };

  const all = await listSecretChatDeviceKeys(db, chatId);
  const [countRow] = await db
    .select({ n: sql<number>`count(*)::int` })
    .from(chatParticipants)
    .where(eq(chatParticipants.chatId, chatId));
  const participants = countRow?.n ?? 0;

  const mine = all.filter((k) => k.userId === userId);
  const theirs = all.filter((k) => k.userId !== userId);
  if (mine.length === 0 || theirs.length === 0) {
    return { state: "pending", published: all.length, participants };
  }

  // Newest first, so "the current one" is the first match; an explicit device id
  // always wins, which is how the UI verifies a specific laptop rather than
  // whichever device happens to have published last.
  const pick = (list: SecretDeviceKey[], wanted?: string) =>
    (wanted ? list.find((k) => k.deviceId === wanted) : undefined) ?? list[0];
  const my = pick(mine, opts.myDeviceId);
  const peer = pick(theirs, opts.peerDeviceId);
  if (!my || !peer) return { state: "pending", published: all.length, participants };

  const number = await computeSafetyNumber(chatId, [my.publicKey, peer.publicKey]);
  if (!number) return { state: "pending", published: all.length, participants };

  // One number per device they have. Computed here rather than on the client so
  // the two halves of the comparison the UI shows are derived the same way.
  const peerDevices: Array<{
    deviceId: string;
    deviceLabel: string | null;
    publicKey: string;
    digits: string;
    groups: string[];
  }> = [];
  for (const d of theirs) {
    const n = await computeSafetyNumber(chatId, [my.publicKey, d.publicKey]);
    if (!n) continue;
    peerDevices.push({
      deviceId: d.deviceId,
      deviceLabel: d.deviceLabel,
      publicKey: d.publicKey,
      digits: n.digits,
      groups: n.groups,
    });
  }

  return {
    state: "ready",
    digits: number.digits,
    groups: number.groups,
    keys: Object.fromEntries(
      all.map((k) => [k.userId, k.publicKey] as const)
    ),
    myDeviceId: my.deviceId,
    peerDeviceId: peer.deviceId,
    peerDevices,
  };
}

/**
 * The caller's Saved Messages chat, created on first use.
 *
 * A one-participant chat (the owner is the only member) where a user keeps
 * notes, links and forwarded media for themselves. It is an ordinary chat in
 * every respect — messages, forwards, search and export all work — except that
 * it has no counterpart, so it never shows presence, typing or read receipts.
 *
 * Idempotent by construction. The partial unique index `saved_chats_owner_idx`
 * (migration 0029) makes the insert the single chokepoint: two racing calls
 * both attempt the insert, exactly one wins, and both re-select the winner —
 * the same shape as a message-send replay. `existed` tells the caller whether
 * this invocation created the chat or found an existing one.
 */
export async function ensureSavedChat(
  db: Db,
  userId: string
): Promise<{ id: string; existed: boolean }> {
  const existing = await db
    .select({ id: chats.id })
    .from(chats)
    .where(and(eq(chats.type, SAVED_CHAT_TYPE), eq(chats.createdBy, userId)))
    .limit(1);

  if (existing[0]) {
    // Heal the participant row if it was ever lost (e.g. a stray "leave"),
    // because the saved chat is unreachable without it.
    await db
      .insert(chatParticipants)
      .values({ chatId: existing[0].id, userId, role: "owner" })
      .onConflictDoNothing();
    return { id: existing[0].id, existed: true };
  }

  const inserted = await db
    .insert(chats)
    .values({ type: SAVED_CHAT_TYPE, name: SAVED_CHAT_NAME, createdBy: userId })
    .onConflictDoNothing()
    .returning({ id: chats.id });

  // Lost the race to a concurrent creation: fall through to the winner.
  if (inserted.length === 0) return ensureSavedChat(db, userId);

  await db.insert(chatParticipants).values({
    chatId: inserted[0].id,
    userId,
    role: "owner",
  });
  return { id: inserted[0].id, existed: false };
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

/**
 * Every member of a chat.
 *
 * Used to address realtime events: the publisher resolves the audience from the
 * database so a client can never widen its own delivery list.
 */
export async function chatParticipantIds(db: Db, chatId: string): Promise<string[]> {
  const rows = await db
    .select({ userId: chatParticipants.userId })
    .from(chatParticipants)
    .where(eq(chatParticipants.chatId, chatId));
  return rows.map((r) => r.userId);
}

/**
 * A cheap "has anything changed for me?" fingerprint across a user's chats.
 *
 * The SSE stream polls this as its cross-instance safety net (see lib/realtime.ts
 * for why LISTEN/NOTIFY is unavailable). It must stay a single indexed aggregate:
 * it runs on a timer for every connected client, so it is the one query whose
 * cost scales with connection count.
 *
 * `chats.last_message_at` is maintained on every send and covered by
 * chats_last_message_idx; joining participants by user hits
 * chat_participants_user_id_idx. Returns the newest activity timestamp seen and
 * how many chats the user is in, so that a chat being added or removed also
 * changes the fingerprint even when no message arrives.
 */
export async function activityFingerprint(
  db: Db,
  userId: string
): Promise<{ latest: number; chats: number }> {
  const [row] = await db
    .select({
      latest: sql<Date | null>`max(greatest(${chats.lastMessageAt}, ${chats.updatedAt}))`,
      chats: sql<number>`count(*)`,
    })
    .from(chatParticipants)
    .innerJoin(chats, eq(chats.id, chatParticipants.chatId))
    .where(eq(chatParticipants.userId, userId));

  return {
    latest: row?.latest ? new Date(row.latest).getTime() : 0,
    chats: Number(row?.chats ?? 0),
  };
}

/**
 * Minimal chat identity for composing a notification title.
 *
 * Deliberately not the full ChatSummary: that runs several joins per call and
 * this is on the send path, where the notification is a side effect.
 */
export async function getChatBrief(
  db: Db,
  chatId: string
): Promise<{ id: string; name: string | null; type: string } | null> {
  const [row] = await db
    .select({ id: chats.id, name: chats.name, type: chats.type })
    .from(chats)
    .where(eq(chats.id, chatId))
    .limit(1);
  return row ?? null;
}

// ── Push subscriptions ───────────────────────────────────────────────────────

/**
 * Store (or re-own) a browser's push endpoint.
 *
 * Upsert on `endpoint`, not on (user, endpoint): a push service reissues the
 * same endpoint for the same browser profile, so signing in as someone else on
 * a shared browser must MOVE the row, otherwise the previous account's
 * notifications would keep being delivered to whoever is sitting there now.
 * The encryption keys are refreshed at the same time because a browser may
 * rotate them when it renews a subscription.
 */
/**
 * Register (or refresh) a subscription.
 *
 * THE ONE THING THAT LOOKS WRONG HERE, ON PURPOSE: an endpoint that already
 * belongs to another account is *reassigned* rather than refused, because the
 * push endpoint identifies a BROWSER registration, not a user — logging out of
 * Alice and into Bob on the same laptop must move the subscription, or Bob gets
 * no notifications and Alice keeps sending to a device nobody is using.
 *
 * What that does and does not allow, in the direction that matters:
 *
 *  • It is not a way to read anybody. The payload is encrypted to the p256dh key
 *    stored on the row, and the row's keys come from whoever posts them — so a
 *    claimer can only ever *push* to the endpoint, never decrypt it on the
 *    victim's device (whose real keypair they do not have).
 *  • It is a way to silence somebody, if they can learn the endpoint URL — hence
 *    the endpoint is never echoed by any API (GET /api/push/subscribe answers
 *    only `enabled` + `publicKey`), and the DELETE path is owner-scoped so a
 *    stranger cannot remove a subscription they have not claimed.
 *  • Guessing an endpoint is not realistic: it is a long opaque service URL that
 *    exists only in this table and in the browser.
 *
 * A future "your devices" list is the answer to the residual problem (letting a
 * user see and revoke what is registered), which is why `userAgent` is kept.
 */
export async function savePushSubscription(
  db: Db,
  userId: string,
  sub: { endpoint: string; p256dh: string; auth: string; userAgent?: string | null }
): Promise<void> {
  await db
    .insert(pushSubscriptions)
    .values({
      userId,
      endpoint: sub.endpoint,
      p256dh: sub.p256dh,
      auth: sub.auth,
      userAgent: sub.userAgent ?? null,
    })
    .onConflictDoUpdate({
      target: pushSubscriptions.endpoint,
      set: {
        userId,
        p256dh: sub.p256dh,
        auth: sub.auth,
        userAgent: sub.userAgent ?? null,
        lastUsedAt: new Date(),
      },
    });
}

/**
 * Forget one endpoint.
 *
 * Scoped to the owner so a caller cannot unsubscribe somebody else's device by
 * guessing an endpoint URL. Also used to prune endpoints the push service has
 * reported as gone (404/410).
 */
export async function deletePushSubscription(
  db: Db,
  userId: string,
  endpoint: string
): Promise<void> {
  await db
    .delete(pushSubscriptions)
    .where(and(eq(pushSubscriptions.userId, userId), eq(pushSubscriptions.endpoint, endpoint)));
}

/** Drop an endpoint the push service says no longer exists, whoever owns it. */
export async function deletePushEndpoint(db: Db, endpoint: string): Promise<void> {
  await db.delete(pushSubscriptions).where(eq(pushSubscriptions.endpoint, endpoint));
}

export type PushTarget = {
  endpoint: string;
  p256dh: string;
  auth: string;
};

/**
 * Every push endpoint that should be notified about a new message in a chat.
 *
 * This is where notification POLICY is enforced, server-side, in one place:
 *
 *   • never the sender — you do not get pushed your own message;
 *   • only chat participants;
 *   • not if the user turned notifications off (user_settings.notifications_enabled);
 *   • not if the user muted THIS chat (chat_participants.is_muted) — muting has
 *     always been documented as "silences notifications", and until now it did
 *     nothing at all;
 *   • not if either party has blocked the other, so a blocked user cannot ring
 *     someone's phone even if a message row somehow exists.
 *
 * Returns endpoints grouped per user so the caller can render a per-recipient
 * payload without re-querying.
 */
export async function pushTargetsForChat(
  db: Db,
  chatId: string,
  senderId: string,
  /**
   * People explicitly @mentioned in this message. A mention punches through a
   * MUTED CHAT (that is the point of mentioning someone) but deliberately not
   * through the global notifications-off switch or a block — those are the
   * user's own account-level decisions, not a per-chat preference, and letting
   * message text override them would make "notifications off" a lie.
   */
  mentionedUserIds: string[] = []
): Promise<{ userId: string; targets: PushTarget[]; quietHours: unknown }[]> {
  const rows = await db
    .select({
      userId: pushSubscriptions.userId,
      endpoint: pushSubscriptions.endpoint,
      p256dh: pushSubscriptions.p256dh,
      auth: pushSubscriptions.auth,
      // Read alongside the rest so the push path can apply quiet hours without
      // a second query per recipient — this join already exists for the
      // notifications-off check, so the column is free.
      quietHours: userSettings.quietHours,
    })
    .from(chatParticipants)
    .innerJoin(pushSubscriptions, eq(pushSubscriptions.userId, chatParticipants.userId))
    .innerJoin(users, eq(users.id, chatParticipants.userId))
    .leftJoin(userSettings, eq(userSettings.userId, chatParticipants.userId))
    .where(
      and(
        eq(chatParticipants.chatId, chatId),
        ne(chatParticipants.userId, senderId),
        // is_muted is nullable; NULL means "never touched the mute button".
        mentionedUserIds.length
          ? or(
              eq(chatParticipants.isMuted, false),
              isNull(chatParticipants.isMuted),
              inArray(chatParticipants.userId, mentionedUserIds)
            )
          : or(eq(chatParticipants.isMuted, false), isNull(chatParticipants.isMuted)),
        or(eq(userSettings.notificationsEnabled, true), isNull(userSettings.notificationsEnabled)),
        // DND is an account-level decision, never bypassed by a mention.
        ne(users.presenceStatus, "dnd")
      )
    );

  if (rows.length === 0) return [];

  // Blocking is symmetric for interaction, so check both directions in one pass
  // rather than per recipient.
  const candidateIds = [...new Set(rows.map((r) => r.userId))];
  const blocks = await db
    .select({ owner: blockedUsers.ownerUserId, blocked: blockedUsers.blockedUserId })
    .from(blockedUsers)
    .where(
      or(
        and(eq(blockedUsers.ownerUserId, senderId), inArray(blockedUsers.blockedUserId, candidateIds)),
        and(eq(blockedUsers.blockedUserId, senderId), inArray(blockedUsers.ownerUserId, candidateIds))
      )
    );
  const blocked = new Set<string>();
  for (const b of blocks) blocked.add(b.owner === senderId ? b.blocked : b.owner);

  const byUser = new Map<string, PushTarget[]>();
  const quietByUser = new Map<string, unknown>();
  for (const r of rows) {
    if (blocked.has(r.userId)) continue;
    const list = byUser.get(r.userId) ?? [];
    list.push({ endpoint: r.endpoint, p256dh: r.p256dh, auth: r.auth });
    byUser.set(r.userId, list);
    if (r.quietHours !== undefined && !quietByUser.has(r.userId)) quietByUser.set(r.userId, r.quietHours);
  }
  return [...byUser.entries()].map(([userId, targets]) => ({
    userId,
    targets,
    quietHours: quietByUser.get(userId) ?? null,
  }));
}

// ── Messages ─────────────────────────────────────────────────────────────────

// Limits live in lib/constants.ts so client code can share them without
// importing this module (which pulls in Drizzle). Re-exported for convenience.
export {
  DEFAULT_MESSAGES_PER_PAGE,
  DEFAULT_SEARCH_RESULTS,
  MAX_FORWARD_TARGETS,
  MAX_MENTIONS_PER_MESSAGE,
  MAX_MESSAGES_PER_PAGE,
  MAX_SEARCH_RESULTS,
  MIN_SEARCH_QUERY,
} from "@/lib/constants";
import {
  DEFAULT_MESSAGES_PER_PAGE,
  DEFAULT_SEARCH_RESULTS,
  MAX_GROUP_MEMBERS,
  MAX_MENTIONS_PER_MESSAGE,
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
  replyToId: messages.replyToId,
  /** Set when this row is a reply inside a thread; see db/schema.ts. */
  parentMessageId: messages.parentMessageId,
  editedAt: messages.editedAt,
  deletedAt: messages.deletedAt,
  pinnedAt: messages.pinnedAt,
  forwardedFrom: messages.forwardedFrom,
  forwardedFromName: messages.forwardedFromName,
  isForwarded: messages.isForwarded,
  timedSeconds: messages.timedSeconds,
  timedOpenedAt: messages.timedOpenedAt,
  // Structured extras (poll summary, location pin, edit history marker). Read as
  // a whole value and never queried by field, so it stays one jsonb column rather
  // than a migration per feature.
  metadata: messages.metadata,
  createdAt: messages.createdAt,
  senderUsername: users.username,
  senderName: users.name,
  senderImage: users.image,
  senderEmojiStatus: users.emojiStatus,
  senderProfileStyle: users.profileStyle,
  senderDecoration: users.avatarDecoration,
  // Lets hydrateMessages tell a broadcast from a conversation without paying
  // for another round trip; stripped before the row reaches the client.
  chatType: chats.type,
  // Read on every row, sent back only to the sender (see toMessageRow).
  clientKey: messages.clientKey,
} as const;

type RawMessageRow = {
  id: string;
  chatId: string;
  chatType?: string | null;
  clientKey?: string | null;
  senderId: string;
  content: string | null;
  type: string;
  replyToId: string | null;
  parentMessageId: string | null;
  /**
   * Only present on the chat line's pages, where `pageSelect` folds it into the page
   * query itself: the count of replies under this message, computed in the same
   * statement rather than in a second round trip.
   */
  threadReplyCount?: number;
  editedAt: Date | null;
  deletedAt: Date | null;
  pinnedAt: Date | null;
  forwardedFrom: string | null;
  forwardedFromName: string | null;
  isForwarded: boolean;
  timedSeconds: number | null;
  timedOpenedAt: Date | null;
  metadata?: Record<string, unknown> | null;
  createdAt: Date;
  senderUsername: string | null;
  senderName: string | null;
  senderImage: string | null;
  senderEmojiStatus?: string | null;
  senderProfileStyle?: unknown;
  senderDecoration?: string | null;
};

type RawReplyPreview = {
  id: string;
  senderId: string;
  senderName: string | null;
  senderUsername: string | null;
  content: string | null;
  deletedAt: Date | null;
  type?: string | null;
  musicLabel?: string | null;
  gameLabel?: string | null;
  /**
   * The quoted message's first attachment, reduced to what a 34 px square can
   * actually use. The quote used to be text-only, so replying to a photo showed
   * "Photo" — the person had to jump to the original to remember WHICH photo.
   * Only the URL and mime type travel; no sizes, no dimensions, no second query
   * beyond the one already made for the quote itself.
   */
  thumbUrl?: string | null;
  thumbMime?: string | null;
};

type RawAttachment = {
  id: string;
  type: string;
  key: string | null;
  url: string;
  filename: string | null;
  size: number | null;
  mimeType: string | null;
  width: number | null;
  height: number | null;
  duration: number | null;
  thumbUrl: string | null;
  dominantColor: string | null;
  /**
   * Secret-chat encryption marker, as stored: the nonce, the ciphertext size, and
   * (on a version-2 marker) where in the sender's ratchet the file's key sits.
   */
  encIv: string | null;
  encLen: number | null;
  encEpoch: string | null;
  encN: number | null;
};

/**
 * Reassemble the stored encryption marker into the wire shape a client expects.
 *
 * The format version is implied by the columns rather than stored: a row with an
 * `enc_epoch` was sealed with a one-per-file key from the sender's ratchet
 * (version 2), and one with only `enc_iv`/`enc_len` was sealed with the chat's
 * long-lived session key (version 1). Both still open; only the second is written
 * any more.
 */
function toAttachmentRow(a: RawAttachment): MessageRow["attachments"][number] {
  const { encIv, encLen, encEpoch, encN, ...rest } = a;
  /*
   * The stored URL is re-derived rather than trusted. Rows written when this
   * deployment minted a URL its store will not serve — a private blob store
   * guessed as public is the one that happens in production — would otherwise
   * hand every reader a 404 for a file that is sitting there intact. See
   * servingUrlFor: it only ever swaps an absolute store URL for our own
   * authorized route, so a genuinely public store keeps its CDN URL.
   */
  rest.url = servingUrlFor(a.key, a.url);
  // Same re-derivation for the generated thumbnail: a stale stored store-URL
  // would 404 while the object sits intact behind our own route.
  rest.thumbUrl = a.thumbUrl != null ? servingUrlFor(a.key ? thumbKeyFor(a.key) : null, a.thumbUrl) : null;
  if (encIv == null || encLen == null) return { ...rest, enc: null };
  const enc =
    encEpoch != null && encN != null
      ? buildSecretAttachmentEnvelope(encIv, encLen, { e: encEpoch, n: encN })
      : ({ v: 1, iv: encIv, len: encLen } as SecretAttachmentEnvelope);
  return { ...rest, enc };
}

function toMessageRow(
  m: RawMessageRow,
  opts: {
    reactions?: MessageRow["reactions"];
    replyTo?: RawReplyPreview | null;
    attachments?: MessageRow["attachments"];
    viewCount?: number | null;
    /** How many replies this message has, when it is the root of a thread. */
    threadReplyCount?: number;
    /** Who is reading this row — the only viewer allowed to see `clientKey`. */
    viewerId?: string;
  } = {}
): MessageRow {
  // chatType is an internal hint for hydrateMessages; it must not reach the
  // client, so it is dropped rather than spread onto the wire row.
  const rest = { ...m };
  delete rest.chatType;
  // The idempotency key is a claim about the SENDER's own attempt. Nobody else
  // can do anything with it, so it is withheld rather than broadcast: `undefined`
  // drops out of the JSON entirely, so other participants do not even see a null.
  const { clientKey, senderProfileStyle: rawSenderStyle } = rest;
  delete rest.clientKey;
  const forSender = opts.viewerId !== undefined && opts.viewerId === m.senderId;
  return {
    ...rest,
    senderProfileStyle: rawSenderStyle ? parseProfileStyle(rawSenderStyle) : null,
    ...(forSender ? { clientKey: clientKey ?? null } : {}),
    replyTo: opts.replyTo
      ? {
          ...opts.replyTo,
          deletedAt: opts.replyTo.deletedAt?.toISOString() ?? null,
        }
      : null,
    threadReplyCount: opts.threadReplyCount ?? m.threadReplyCount ?? 0,
    reactions: opts.reactions ?? [],
    attachments: opts.attachments ?? [],
    viewCount: opts.viewCount ?? null,
    createdAt: m.createdAt.toISOString(),
    editedAt: m.editedAt?.toISOString() ?? null,
    deletedAt: m.deletedAt?.toISOString() ?? null,
    pinnedAt: m.pinnedAt?.toISOString() ?? null,
    forwardedFrom: m.forwardedFrom ?? null,
    forwardedFromName: m.forwardedFromName ?? null,
    isForwarded: m.isForwarded ?? !!m.forwardedFrom,
    timedSeconds: m.timedSeconds ?? null,
    timedOpenedAt: m.timedOpenedAt?.toISOString() ?? null,
  };
}

async function hydrateMessages(
  db: Db,
  rows: RawMessageRow[],
  currentUserId: string,
  opts: { revealTimedFor?: string } = {}
): Promise<MessageRow[]> {
  if (rows.length === 0) return [];

  const messageIds = rows.map((r) => r.id);
  const reactionRows = await db
    .select({
      messageId: reactions.messageId,
      userId: reactions.userId,
      emoji: reactions.emoji,
      isSuper: reactions.isSuper,
    })
    .from(reactions)
    .where(inArray(reactions.messageId, messageIds));

  const reactionMap = new Map<
    string,
    Map<string, { count: number; reactedByMe: boolean; isSuper?: boolean }>
  >();
  for (const r of reactionRows) {
    const byEmoji =
      reactionMap.get(r.messageId) ??
      new Map<string, { count: number; reactedByMe: boolean; isSuper?: boolean }>();
    const item = byEmoji.get(r.emoji) ?? { count: 0, reactedByMe: false };
    item.count += 1;
    if (r.userId === currentUserId) item.reactedByMe = true;
    if (r.isSuper) item.isSuper = true;
    byEmoji.set(r.emoji, item);
    reactionMap.set(r.messageId, byEmoji);
  }

  const replyIds = Array.from(new Set(rows.map((r) => r.replyToId).filter((id): id is string => !!id)));
  const replyMap = new Map<string, RawReplyPreview>();
  /**
   * One attachment per quoted message, for the thumbnail in the quote. It is a
   * second query rather than a join on the query above because the quote query
   * joins users and returns one row per message; joining attachments there
   * would multiply the reply rows by their attachment count for a field that is
   * only ever the first one.
   */
  const thumbs = new Map<string, { url: string; mimeType: string | null }>();
  if (replyIds.length > 0) {
    const replyRows = await db
      .select({
        id: messages.id,
        senderId: messages.senderId,
        senderName: users.name,
        senderUsername: users.username,
        content: messages.content,
        deletedAt: messages.deletedAt,
        type: messages.type,
        metadata: messages.metadata,
      })
      .from(messages)
      .innerJoin(users, eq(users.id, messages.senderId))
      .where(inArray(messages.id, replyIds));
    const thumbRows = await db
      .select({
        messageId: attachments.messageId,
        url: attachments.url,
        key: attachments.key,
        mimeType: attachments.mimeType,
        createdAt: attachments.createdAt,
      })
      .from(attachments)
      .where(inArray(attachments.messageId, replyIds))
      // First file is the album's cover, so the order has to be defined rather
      // than "whatever the planner returns".
      .orderBy(attachments.createdAt);
    for (const t of thumbRows) {
      // First by creation time wins: an album's cover is the first file, not
      // whichever row the database happened to return first.
      const existing = thumbs.get(t.messageId);
      if (!existing) thumbs.set(t.messageId, { url: servingUrlFor(t.key, t.url), mimeType: t.mimeType });
    }

    for (const r of replyRows) {
      let musicLabel: string | null = null;
      if (r.type === "music" && r.metadata && typeof r.metadata === "object") {
        const m = (r.metadata as { music?: { title?: unknown; artist?: unknown } }).music;
        if (m && typeof m.title === "string" && typeof m.artist === "string") {
          musicLabel = `${m.title.trim().slice(0, 200)} — ${m.artist.trim().slice(0, 200)}`;
        }
      }
      let gameLabel: string | null = null;
      if (r.type === "game" && r.metadata && typeof r.metadata === "object") {
        const g = (r.metadata as { game?: { label?: unknown } }).game;
        if (g && typeof g.label === "string" && g.label.trim()) {
          gameLabel = g.label.trim().slice(0, 200);
        }
      }
      // Drop metadata from the wire reply preview — only the label travels.
      replyMap.set(r.id, {
        id: r.id,
        senderId: r.senderId,
        senderName: r.senderName,
        senderUsername: r.senderUsername,
        content: r.content,
        deletedAt: r.deletedAt,
        type: r.type,
        musicLabel,
        gameLabel,
        thumbUrl: thumbs.get(r.id)?.url ?? null,
        thumbMime: thumbs.get(r.id)?.mimeType ?? null,
      });
    }
  }

  // Attachments for these messages (metadata only; bytes live in object storage).
  const attachmentMap = new Map<string, MessageRow["attachments"]>();
  if (messageIds.length > 0) {
    const attachmentRows = await db
      .select({
        messageId: attachments.messageId,
        id: attachments.id,
        type: attachments.type,
        key: attachments.key,
        url: attachments.url,
        filename: attachments.filename,
        size: attachments.size,
        mimeType: attachments.mimeType,
        width: attachments.width,
        height: attachments.height,
        duration: attachments.duration,
        thumbUrl: attachments.thumbUrl,
        dominantColor: attachments.dominantColor,
        encIv: attachments.encIv,
        encLen: attachments.encLen,
        encEpoch: attachments.encEpoch,
        encN: attachments.encN,
      })
      .from(attachments)
      .where(inArray(attachments.messageId, messageIds))
      .orderBy(attachments.createdAt);
    for (const a of attachmentRows) {
      const list = attachmentMap.get(a.messageId) ?? ([] as MessageRow["attachments"]);
      list.push(toAttachmentRow(a));
      attachmentMap.set(a.messageId, list);
    }
  }

  // View counts are a channel affordance only: in a group or DM the number of
  // people who opened a message is surveillance, not a feature. One extra query
  // for the page, and only when the chat is actually a channel.
  // `chatType` rides along on the row's existing join, so establishing this
  // costs no extra query and a page keeps its constant query count.
  let viewMap = new Map<string, number>();
  if (rows[0]?.chatType === "channel") {
    viewMap = await messageViewCounts(db, messageIds);
  }

  return rows.map((row) => {
    const byEmoji = reactionMap.get(row.id);
    const reactionSummary = byEmoji
      ? Array.from(byEmoji.entries()).map(([emoji, data]) => ({ emoji, ...data }))
      : [];
    const message = toMessageRow(row, {
      reactions: reactionSummary,
      replyTo: row.replyToId ? replyMap.get(row.replyToId) ?? null : null,
      attachments: attachmentMap.get(row.id) ?? [],
      viewCount: viewMap.get(row.id) ?? null,
      threadReplyCount: row.threadReplyCount,
      viewerId: currentUserId,
    });
    // Timed media that nobody has opened yet: withhold the attachment bytes
    // AND the caption from every RECIPIENT until a recipient's open stamps
    // timedOpenedAt. The row still announces itself as timed so the client can
    // render its locked tile. Once opened the very same hydration path reveals
    // content — the gate is purely "opened or not".
    //
    // The sender is deliberately exempt. It is their own content (they uploaded
    // the bytes and typed the caption), and the whole point of the timer is the
    // recipient's single viewing window: letting the sender glance at what they
    // just sent must not start — or burn — a countdown for somebody else.
    //
    // `revealTimedFor` is the one sanctioned bypass, used by the PREPARE half
    // of the timed-media open flow: a recipient asked to download the bytes
    // BEFORE the clock starts (poor connections otherwise burn the whole
    // window on buffering). It hands this one viewer the attachment URL while
    // the tile stays sealed for everyone else — the clock is still stamped
    // only by the confirm call that follows a completed download.
    if (
      message.timedSeconds &&
      !message.timedOpenedAt &&
      message.senderId !== currentUserId &&
      opts.revealTimedFor !== currentUserId
    ) {
      message.content = null;
      message.attachments = [];
    }
    return message;
  });
}

/** Newest `limit` messages of a chat, returned oldest-first for rendering. */
/**
 * What a paged read of a chat should contain.
 *
 * `rootOnly` is opt-in, and deliberately so. The chat window wants the line of
 * top-level messages; *every other reader in the app* — export, search, the chat
 * list preview, an admin snapshot — must keep seeing thread replies, because a
 * reply that only exists inside a thread is still a message in that chat. Flipping
 * the default would have quietly deleted those rows from history for features that
 * were not part of this change, which is the exact failure mode a flag avoids.
 */
export type ThreadReadOptions = { rootOnly?: boolean; topicId?: string | null };

function threadScope(opts: ThreadReadOptions) {
  const conds = [];
  if (opts.rootOnly) conds.push(isNull(messages.parentMessageId));
  if (opts.topicId) conds.push(eq(messages.topicId, opts.topicId));
  else if (opts.topicId === null) conds.push(isNull(messages.topicId));
  return conds;
}

/**
 * The page's select list.
 *
 * The chat line is the only reader that needs reply counts (a chip is meaningless on a
 * page that already shows the replies), and it gets them as a correlated subquery
 * inside the page statement rather than a second query: the line is the hottest read
 * in the app, `verify.ts` pins its statement count, and `messages_thread_idx` makes
 * each probe an index seek. A batched `GROUP BY` after the page would have been the
 * same work with an extra round trip in front of it.
 */
function pageSelect(opts: ThreadReadOptions) {
  if (!opts.rootOnly) return messageSelect;
  return {
    ...messageSelect,
    threadReplyCount: sql<number>`(
      select count(*)::int from messages reply
      where reply.parent_message_id = ${messages.id} and reply.deleted_at is null
    )`,
  };
}

export async function listMessages(
  db: Db,
  chatId: string,
  currentUserIdOrLimit: string | number = "",
  limit: number = DEFAULT_MESSAGES_PER_PAGE,
  opts: ThreadReadOptions = {}
): Promise<MessageRow[]> {
  const currentUserId = typeof currentUserIdOrLimit === "string" ? currentUserIdOrLimit : "";
  const effectiveLimit = typeof currentUserIdOrLimit === "number" ? currentUserIdOrLimit : limit;
  const capped = normalizeLimit(effectiveLimit, DEFAULT_MESSAGES_PER_PAGE, MAX_MESSAGES_PER_PAGE);

  const rows = await db
    .select(pageSelect(opts))
    .from(messages)
    .innerJoin(users, eq(users.id, messages.senderId))
    .innerJoin(chats, eq(chats.id, messages.chatId))
    .where(and(eq(messages.chatId, chatId), ...threadScope(opts)))
    .orderBy(desc(messages.createdAt))
    .limit(capped);

  return hydrateMessages(db, rows.reverse(), currentUserId);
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
export type MessageSearchHit = {
  id: string;
  chatId: string;
  /** Title of the chat the hit belongs to, resolved for the viewer. */
  chatName: string | null;
  chatType: string;
  /** DM counterpart, so the UI can label a direct chat without a second call. */
  peerUsername: string | null;
  peerDisplayName: string | null;
  peerImage: string | null;
  content: string;
  createdAt: string;
  senderId: string;
  senderName: string | null;
  senderUsername: string | null;
  isMine: boolean;
  filename?: string | null;
};

/**
 * Extra constraints a message search can carry. Every one of them is applied in
 * SQL through the same membership join as the text term, so no filter widens the
 * scope past the viewer's own chats.
 */
export type MessageSearchFilters = {
  /**
   * Restrict the search to one chat — the in-chat search box.
   *
   * It is a narrowing filter, not a scope: the membership join below is still
   * what decides what the viewer may see, so naming a chat they are not in
   * returns nothing rather than that chat's messages. That property is why the
   * parameter is safe to accept from the client at all.
   */
  chatId?: string;
  /** Sender: matches username, name or display name (case-insensitive substring). */
  from?: string;
  /** Attachment kind every hit must carry. */
  has?: "photo" | "video" | "voice" | "file" | "link";
  /** Match attachment names instead of message content. */
  filenames?: boolean;
  /** Only messages sent at or after this ISO timestamp (inclusive). */
  after?: string;
  /** Only messages sent at or before this ISO timestamp (inclusive). */
  before?: string;
};

/**
 * The SQL for one `has:` attachment filter. `link` is special: previews are
 * rendered client-side from the message text, so the text is the only place to
 * look; every other kind is a row in `attachments`.
 */
function hasAttachment(db: Db, kind: NonNullable<MessageSearchFilters["has"]>) {
  if (kind === "link") {
    // `~*` is case-insensitive regex; `https?` so bare `http` links still count.
    return sql`${messages.content} ~* 'https?://'`;
  }
  // A video bubble is stored as either "video" or "video_message".
  const types = kind === "video" ? ["video", "video_message"] : kind === "file" ? ["document", "file"] : [kind];
  return exists(
    db
      .select({ one: sql`1` })
      .from(attachments)
      .where(and(eq(attachments.messageId, messages.id), inArray(attachments.type, types)))
  );
}

/**
 * Full-text-ish search across the messages of every chat the viewer is in.
 *
 * AUTHORIZATION IS THE WHOLE POINT: the query joins through chat_participants
 * for THIS viewer, so a chat they do not belong to can never contribute a row.
 * No post-filtering in JS could be skipped, and every filter — `chatId`
 * included — is an additional `where` on top of that join, so the worst a
 * forged filter can do is narrow the result to nothing.
 *
 * Deleted messages are excluded (a tombstone has no content to match, and
 * surfacing one would leak text the sender retracted).
 *
 * ILIKE with a contains-pattern, matching searchUsers. This is deliberately not
 * a tsvector/GIN setup: that changes matching semantics (stemming, stop words,
 * no substring matches), needs a generated column plus a migration, and this
 * corpus is per-user-scoped and small. The trigram index added in migration
 * 0012 keeps the contains-pattern fast. If the corpus ever outgrows it, that is
 * a Phase 12 performance decision, not a correctness one.
 */
export async function searchMessages(
  db: Db,
  viewerId: string,
  query: string,
  limit: number = DEFAULT_SEARCH_RESULTS,
  filters: MessageSearchFilters = {}
): Promise<MessageSearchHit[]> {
  const term = escapeLike(query.trim());
  const from = escapeLike((filters.from ?? "").trim());

  // A search needs at least one thing to look for — a text term, a sender, an
  // attachment kind or a date. With none of those it is the "typed nothing"
  // case and answers nothing, the same convention as the too-short term below.
  const hasTerm = term.length >= MIN_SEARCH_QUERY;
  const hasFrom = from.length >= MIN_SEARCH_QUERY;
  if (filters.filenames && !hasTerm) return [];
  if (!hasTerm && !hasFrom && !filters.has && !filters.after && !filters.before) return [];

  const capped = normalizeLimit(limit, DEFAULT_SEARCH_RESULTS, MAX_SEARCH_RESULTS);
  const pattern = `%${term}%`;
  const fromPattern = `%${from}%`;

  const conditions = [
    isNull(messages.deletedAt),
    // Secret chats hold ciphertext, not text: nothing in them can match a
    // plaintext term, and surfacing a ciphertext blob as a "result" would be a
    // lie with a lock on it. They are excluded wholesale rather than matched.
    ne(chats.type, SECRET_CHAT_TYPE),
    // In-chat search. Applied alongside the membership join, never instead of
    // it, so a chatId can only ever take rows away.
    filters.chatId ? eq(messages.chatId, filters.chatId) : undefined,
    filters.filenames ? isNull(messages.timedSeconds) : undefined,
    hasTerm ? (filters.filenames
      ? exists(db.select({ one: sql`1` }).from(attachments).where(and(eq(attachments.messageId, messages.id), ilike(attachments.filename, pattern))))
      : ilike(messages.content, pattern)) : undefined,
    hasFrom
      ? or(
          ilike(users.username, fromPattern),
          ilike(users.name, fromPattern),
          ilike(users.displayName, fromPattern)
        )
      : undefined,
    filters.has ? hasAttachment(db, filters.has) : undefined,
    filters.after ? gte(messages.createdAt, new Date(filters.after)) : undefined,
    filters.before ? lte(messages.createdAt, new Date(filters.before)) : undefined,
    // A timed message whose caption is still sealed stays out of the
    // results for everybody but its sender. Matching it here would leak
    // precisely the text the locked bubble is withholding — and the sender
    // is exempt for the same reason they can see their own media.
    or(
      isNull(messages.timedSeconds),
      isNotNull(messages.timedOpenedAt),
      eq(messages.senderId, viewerId)
    ),
  ];

  const rows = await db
    .select({
      id: messages.id,
      chatId: messages.chatId,
      chatName: chats.name,
      chatType: chats.type,
      content: messages.content,
      createdAt: messages.createdAt,
      senderId: messages.senderId,
      senderName: users.name,
      senderUsername: users.username,
      filename: filters.filenames ? sql<string | null>`(select ${attachments.filename} from ${attachments} where ${attachments.messageId} = ${messages.id} and ${attachments.filename} ilike ${pattern} order by ${attachments.id} limit 1)` : sql<string | null>`null`,
    })
    .from(messages)
    .innerJoin(
      chatParticipants,
      and(
        eq(chatParticipants.chatId, messages.chatId),
        eq(chatParticipants.userId, viewerId)
      )
    )
    .innerJoin(chats, eq(chats.id, messages.chatId))
    .innerJoin(users, eq(users.id, messages.senderId))
    .where(and(...conditions))
    .orderBy(desc(messages.createdAt), desc(messages.id))
    .limit(capped);

  if (rows.length === 0) return [];

  // Resolve DM counterparts in one batch so a page of hits does not turn into a
  // query per row.
  const directIds = [...new Set(rows.filter((r) => r.chatType === "direct").map((r) => r.chatId))];
  const peers = new Map<string, { username: string; displayName: string | null; name: string | null; image: string | null }>();
  if (directIds.length > 0) {
    const peerRows = await db
      .select({
        chatId: chatParticipants.chatId,
        username: users.username,
        displayName: users.displayName,
        name: users.name,
        image: users.image,
      })
      .from(chatParticipants)
      .innerJoin(users, eq(users.id, chatParticipants.userId))
      .where(
        and(inArray(chatParticipants.chatId, directIds), ne(chatParticipants.userId, viewerId))
      );
    for (const p of peerRows) {
      peers.set(p.chatId, {
        username: p.username,
        displayName: p.displayName,
        name: p.name,
        image: p.image,
      });
    }
  }

  return rows.map((r) => {
    const peer = peers.get(r.chatId);
    return {
      id: r.id,
      chatId: r.chatId,
      chatName: r.chatName,
      chatType: r.chatType,
      peerUsername: peer?.username ?? null,
      peerDisplayName: peer?.displayName ?? peer?.name ?? null,
      peerImage: peer?.image ?? null,
      // Markers stripped and spoiler content replaced: the result row renders
      // the match without the reveal interaction, so `||hidden||` must not show
      // through it the way the message bubble does.
      content: plainTextOf(r.content ?? ""),
      filename: r.filename,
      createdAt: r.createdAt.toISOString(),
      senderId: r.senderId,
      senderName: r.senderName,
      senderUsername: r.senderUsername,
      isMine: r.senderId === viewerId,
    };
  });
}

/**
 * Messages OLDER than a cursor, oldest-first — the "load earlier history" page.
 *
 * The mirror image of listMessagesSince. Until now the thread could only ever
 * show the newest DEFAULT_MESSAGES_PER_PAGE messages: anything before that was
 * in the database but unreachable from the UI.
 *
 * Scans backwards with the same keyset comparison the forward path uses, so it
 * rides `messages_chat_created_id_idx` (chat_id, created_at DESC, id DESC) and
 * costs the same whether you are 50 messages back or 50,000. Rows come out of
 * Postgres newest-first (that is the direction the index runs) and are reversed
 * before hydration so callers always receive oldest-first, matching every other
 * message query.
 */
export async function listMessagesBefore(
  db: Db,
  chatId: string,
  currentUserId: string,
  before: { createdAt: string; id: string },
  limit: number = DEFAULT_MESSAGES_PER_PAGE,
  opts: ThreadReadOptions = {}
): Promise<MessageRow[]> {
  const capped = normalizeLimit(limit, DEFAULT_MESSAGES_PER_PAGE, MAX_MESSAGES_PER_PAGE);
  const cursorTime = new Date(before.createdAt);

  const rows = await db
    .select(pageSelect(opts))
    .from(messages)
    .innerJoin(users, eq(users.id, messages.senderId))
    .innerJoin(chats, eq(chats.id, messages.chatId))
    .where(
      and(
        eq(messages.chatId, chatId),
        sql`(${messages.createdAt}, ${messages.id}) < (${cursorTime}, ${before.id})`,
        ...threadScope(opts)
      )
    )
    .orderBy(desc(messages.createdAt), desc(messages.id))
    .limit(capped);

  return hydrateMessages(db, rows.reverse(), currentUserId);
}

export async function listMessagesSince(
  db: Db,
  chatId: string,
  currentUserIdOrAfter: string | { createdAt: string; id: string },
  afterOrLimit?: { createdAt: string; id: string } | number,
  limit: number = DEFAULT_MESSAGES_PER_PAGE,
  opts: ThreadReadOptions = {}
): Promise<MessageRow[]> {
  const currentUserId = typeof currentUserIdOrAfter === "string" ? currentUserIdOrAfter : "";
  const after = typeof currentUserIdOrAfter === "string"
    ? (afterOrLimit as { createdAt: string; id: string })
    : currentUserIdOrAfter;
  const effectiveLimit = typeof afterOrLimit === "number" ? afterOrLimit : limit;
  const capped = normalizeLimit(effectiveLimit, DEFAULT_MESSAGES_PER_PAGE, MAX_MESSAGES_PER_PAGE);
  const cursorTime = new Date(after.createdAt);

  const rows = await db
    .select(pageSelect(opts))
    .from(messages)
    .innerJoin(users, eq(users.id, messages.senderId))
    .innerJoin(chats, eq(chats.id, messages.chatId))
    .where(
      and(
        eq(messages.chatId, chatId),
        sql`(${messages.createdAt}, ${messages.id}) > (${cursorTime}, ${after.id})`,
        ...threadScope(opts)
      )
    )
    .orderBy(messages.createdAt, messages.id)
    .limit(capped);

  return hydrateMessages(db, rows, currentUserId);
}

/**
 * Attachments are metadata only — `key`/`url` point at object storage, never at
 * bytes kept in the database.
 */
export type NewAttachment = {
  type: "photo" | "video" | "audio" | "voice" | "video_message" | "document" | "sticker" | "gif";
  key?: string | null;
  url: string;
  filename?: string | null;
  size?: number | null;
  mimeType?: string | null;
  width?: number | null;
  height?: number | null;
  duration?: number | null;
  /** Generated image variants (shared with the original row on forwards). */
  thumbUrl?: string | null;
  dominantColor?: string | null;
  /**
   * A secret chat's attachment arrives already encrypted; this is the marker the
   * server stores so it can tell that from a plaintext upload. Null elsewhere.
   */
  enc?: { v: number; iv: string; len: number; e?: string; n?: number } | null;
};

export type CreateMessageOptions = {
  /** Message.type — defaults to "text". */
  type?: string;
  replyToId?: string | null;
  /**
   * The thread this row belongs to, by ROOT id. The caller is responsible for
   * flattening it: pass the root, not the message being quoted, and not a reply
   * inside the thread (see the column's note in db/schema.ts).
   */
  parentMessageId?: string | null;
  attachments?: NewAttachment[];
  /** Original author, when this row is a forwarded copy. */
  forwardedFrom?: string | null;
  /** Marks the row as a forward even when attribution is withheld. */
  isForwarded?: boolean;
  /** Original author's name at forward time (survives their deletion). */
  forwardedFromName?: string | null;
  /**
   * Timed/self-destructing media: how long the content stays viewable once
   * someone opens it. Validation (single photo/video) happens in the request
   * schema; this layer just stores it.
   */
  timedSeconds?: number | null;
  topicId?: string | null;
  /**
   * Client idempotency key for one send attempt. Only the sender's own POST sets
   * it; server-written rows (service messages, forwards) leave it null.
   */
  clientKey?: string | null;
  /**
   * Structured extras stored on the row (poll summary, location pin). Written only
   * by routes that own the shape; never trusted as authorization, and never used
   * for a WHERE clause.
   */
  metadata?: Record<string, unknown> | null;
};

/**
 * A Postgres unique-violation, however the driver chose to report it.
 *
 * The SQLSTATE is matched through the cause chain because drizzle wraps the
 * driver error in a `DrizzleQueryError` whose own message is only the query text
 * (the same trap that made a missing-table check useless — see errorChainText).
 */
export function isUniqueViolation(err: unknown): boolean {
  const text = errorChainText(err);
  return /code=23505/.test(text) || /duplicate key value violates unique constraint/i.test(text);
}

/**
 * The message this send attempt already created, if it did.
 *
 * Scoped to (chat, sender, key) on purpose: the key is only ever a claim about
 * the caller's own attempt, so this cannot be used to look at anyone else's
 * messages — and the unique index covers exactly this triple.
 */
export async function findMessageByClientKey(
  db: Db,
  chatId: string,
  senderId: string,
  clientKey: string
): Promise<MessageRow | null> {
  const [row] = await db
    .select({ id: messages.id })
    .from(messages)
    .where(
      and(
        eq(messages.chatId, chatId),
        eq(messages.senderId, senderId),
        eq(messages.clientKey, clientKey)
      )
    )
    .limit(1);
  // Re-read through the normal path so a replay returns a row identical in shape
  // to the one the first request returned (hydration, permissions, all of it).
  return row ? getMessageForUser(db, row.id, senderId) : null;
}

export async function createMessage(
  db: Db,
  chatId: string,
  senderId: string,
  content: string | null,
  options: CreateMessageOptions = {}
): Promise<MessageRow> {
  // createdAt is set explicitly rather than relying on the column's defaultNow().
  // Postgres stores microsecond precision, but the Node driver parses timestamps
  // into JS Date, which truncates to milliseconds. A cursor built from that
  // truncated value would compare *before* the stored row, so the keyset query
  // in listMessagesSince would keep returning the message the client already
  // has. Writing a millisecond-precision timestamp makes the round trip lossless
  // and the cursor exact.
  const createdAt = new Date();
  const type = options.type ?? "text";
  const replyToId = options.replyToId ?? null;

  const [row] = await db
    .insert(messages)
    .values({
      chatId,
      senderId,
      content,
      topicId: options.topicId ?? null,
      replyToId,
      parentMessageId: options.parentMessageId ?? null,
      type,
      createdAt,
      forwardedFrom: options.forwardedFrom ?? null,
      forwardedFromName: options.forwardedFromName ?? null,
      isForwarded: options.isForwarded ?? !!options.forwardedFrom,
      timedSeconds: options.timedSeconds ?? null,
      clientKey: options.clientKey ?? null,
      metadata: options.metadata ?? null,
    })
    .returning();

  if (options.attachments && options.attachments.length > 0) {
    for (const a of options.attachments) {
      await db.insert(attachments).values({
        messageId: row.id,
        type: a.type,
        key: a.key ?? null,
        url: a.url,
        filename: a.filename ?? null,
        size: a.size ?? null,
        mimeType: a.mimeType ?? null,
        width: a.width ?? null,
        height: a.height ?? null,
        duration: a.duration ?? null,
        thumbUrl: a.thumbUrl ?? null,
        dominantColor: a.dominantColor ?? null,
        encIv: a.enc?.iv ?? null,
        encLen: a.enc?.len ?? null,
        encEpoch: a.enc?.e ?? null,
        encN: a.enc?.n ?? null,
      });
    }
  }

  // Keeps chat lists ordered by recency without a second round trip to read it.
  await db.update(chats).set({ lastMessageAt: row.createdAt }).where(eq(chats.id, chatId));

  const message = await getMessageForUser(db, row.id, senderId);
  if (!message) throw new Error("Created message could not be read");
  return message;
}

export async function getMessageForUser(
  db: Db,
  messageId: string,
  userId: string,
  opts: { revealTimedFor?: string } = {}
): Promise<MessageRow | null> {
  const rows = await db
    .select(messageSelect)
    .from(messages)
    .innerJoin(users, eq(users.id, messages.senderId))
    .innerJoin(chats, eq(chats.id, messages.chatId))
    .innerJoin(chatParticipants, eq(chatParticipants.chatId, messages.chatId))
    .where(and(eq(messages.id, messageId), eq(chatParticipants.userId, userId)))
    .limit(1);

  const [message] = await hydrateMessages(db, rows, userId, opts);
  return message ?? null;
}

export async function updateMessageContent(
  db: Db,
  messageId: string,
  userId: string,
  content: string
): Promise<MessageRow | null> {
  const existing = await getMessageForUser(db, messageId, userId);
  if (!existing || existing.senderId !== userId || existing.deletedAt) return null;

  // Remember the version this edit replaces, so nothing is overwritten without
  // being recalled first. A no-op edit records nothing.
  if (existing.content != null && existing.content !== content) {
    await db.insert(messageEdits).values({ messageId, editorId: userId, content: existing.content });
  }

  await db
    .update(messages)
    .set({ content, editedAt: new Date() })
    .where(and(eq(messages.id, messageId), eq(messages.senderId, userId)));

  return getMessageForUser(db, messageId, userId);
}

/** One historical version of a message, oldest first in the returned list. */
export type MessageEditRow = {
  id: string;
  /** The text this edit replaced — the version immediately before it. */
  content: string;
  createdAt: string;
  editorName: string | null;
  editorUsername: string | null;
};

/**
 * The edit history of a text message, oldest first, for any participant of its
 * chat. Returns null when the message is deleted (history dies with it) or when
 * the viewer is not a participant — collapsed, so a stranger cannot use the
 * difference to probe message ids.
 */
export async function listMessageEdits(
  db: Db,
  messageId: string,
  userId: string
): Promise<MessageEditRow[] | null> {
  const existing = await getMessageForUser(db, messageId, userId);
  if (!existing || existing.deletedAt) return null;

  const rows = await db
    .select({
      id: messageEdits.id,
      content: messageEdits.content,
      createdAt: messageEdits.createdAt,
      editorName: users.name,
      editorUsername: users.username,
    })
    .from(messageEdits)
    .innerJoin(users, eq(users.id, messageEdits.editorId))
    .where(eq(messageEdits.messageId, messageId))
    .orderBy(asc(messageEdits.createdAt), asc(messageEdits.id));

  return rows.map((r) => ({ ...r, createdAt: r.createdAt.toISOString() }));
}

/**
 * Restore an older version of your own message.
 *
 * Restoring is the same operation as editing: the version being displaced is
 * snapshotted first, then `content` is set to the chosen old text. So a restore
 * is itself recorded in the history, and no text is ever overwritten without
 * being remembered. Returns the refreshed message row, or null when the edit is
 * not found, the message is deleted, or the caller is not its sender.
 */
export async function restoreMessageEdit(
  db: Db,
  editId: string,
  userId: string
): Promise<MessageRow | null> {
  const [edit] = await db
    .select({ id: messageEdits.id, messageId: messageEdits.messageId, content: messageEdits.content })
    .from(messageEdits)
    .where(eq(messageEdits.id, editId))
    .limit(1);
  if (!edit) return null;

  const existing = await getMessageForUser(db, edit.messageId, userId);
  if (!existing || existing.senderId !== userId || existing.deletedAt) return null;

  if (existing.content != null) {
    await db.insert(messageEdits).values({ messageId: edit.messageId, editorId: userId, content: existing.content });
  }

  await db
    .update(messages)
    .set({ content: edit.content, editedAt: new Date() })
    .where(and(eq(messages.id, edit.messageId), eq(messages.senderId, userId)));

  return getMessageForUser(db, edit.messageId, userId);
}

export async function softDeleteMessage(
  db: Db,
  messageId: string,
  userId: string
): Promise<MessageRow | null> {
  const existing = await getMessageForUser(db, messageId, userId);
  if (!existing || existing.senderId !== userId || existing.deletedAt) return null;

  await db
    .update(messages)
    .set({ content: null, deletedAt: new Date() })
    .where(and(eq(messages.id, messageId), eq(messages.senderId, userId)));

  return getMessageForUser(db, messageId, userId);
}

/**
 * Undo a soft delete (used by the "Undo" action on the delete toast).
 *
 * Deleting clears `content` and removes the attachment rows, so the caller has
 * to hand the text back: it is the sender's own message, they can only restore
 * it while it is still soft-deleted, and the payload goes through the same
 * length validation as an edit. Messages that had attachments are not offered
 * an undo in the UI — their bytes are already gone from storage.
 */
export async function restoreMessage(
  db: Db,
  messageId: string,
  userId: string,
  content: string
): Promise<MessageRow | null> {
  const existing = await getMessageForUser(db, messageId, userId);
  if (!existing || existing.senderId !== userId || !existing.deletedAt) return null;

  await db
    .update(messages)
    .set({ content, deletedAt: null, editedAt: null })
    .where(and(eq(messages.id, messageId), eq(messages.senderId, userId)));

  return getMessageForUser(db, messageId, userId);
}

/**
 * Timed-media sweep: hard-delete every timed message whose viewing window has
 * closed (openedAt + timer < now), releasing its storage bytes.
 *
 * This is the actual expiry — the client's countdown is only presentation. A
 * device that never runs the sweep (or lies about the clock) still loses the
 * content on its next server read, and the row stops existing for everyone.
 *
 * Scoped to one chat when the caller knows it (thread reads), global when it
 * does not. Never throws: storage cleanup is best-effort like ordinary message
 * deletion.
 */
/**
 * The message a thread reply should actually be attached to: the root.
 *
 * One lookup, one hop, and the rule lives here rather than in the composer: a client
 * that posts `parentMessageId` = the reply it was quoting would create a thread
 * inside a thread, which the schema says cannot exist and the UI has no way to render.
 * Returning the root for a nested target is the difference between "we forbid that"
 * (a 400 the user cannot act on) and "we read your intent" (a reply in the right
 * place). `null` means the target does not exist or the sender cannot see it, which
 * the route turns into the same 404 as any other invisible message.
 */
export async function resolveThreadRoot(
  db: Db,
  targetId: string,
  currentUserId: string
): Promise<{ rootId: string; chatId: string } | null> {
  const [row] = await db
    .select({ id: messages.id, chatId: messages.chatId, parentMessageId: messages.parentMessageId })
    .from(messages)
    .innerJoin(
      chatParticipants,
      and(eq(chatParticipants.chatId, messages.chatId), eq(chatParticipants.userId, currentUserId))
    )
    .where(eq(messages.id, targetId))
    .limit(1);
  if (!row) return null;
  if (!row.parentMessageId) return { rootId: row.id, chatId: row.chatId };

  const [root] = await db
    .select({ id: messages.id, chatId: messages.chatId })
    .from(messages)
    .innerJoin(
      chatParticipants,
      and(eq(chatParticipants.chatId, messages.chatId), eq(chatParticipants.userId, currentUserId))
    )
    .where(eq(messages.id, row.parentMessageId))
    .limit(1);
  // The FK makes a dangling parent impossible in stored data, so this branch only
  // fires in the instant a root is being deleted underneath this request: the reply
  // then starts its own thread rather than failing the send with a 500.
  return root ? { rootId: root.id, chatId: root.chatId } : { rootId: row.id, chatId: row.chatId };
}

export type ThreadRead = { root: MessageRow; replies: MessageRow[]; total: number };

/**
 * One thread: its root, a page of replies (oldest-first) and the reply total.
 *
 * `null` means "you may not see this", which the route turns into a 404 rather than a
 * 403: whether a given message id exists at all is the thing a stranger is not
 * entitled to learn.
 *
 * The root and the page are hydrated together so a thread read costs the same
 * handful of queries a chat page does — reactions, attachments, quoted previews and
 * reply counts are all batched across both.
 */
export async function listThread(
  db: Db,
  rootId: string,
  currentUserId: string,
  opts: { before?: { createdAt: string; id: string } | null; limit?: number } = {}
): Promise<ThreadRead | null> {
  const capped = normalizeLimit(
    opts.limit ?? DEFAULT_MESSAGES_PER_PAGE,
    DEFAULT_MESSAGES_PER_PAGE,
    MAX_MESSAGES_PER_PAGE
  );

  // The participant join is the authorization: a thread is a slice of a chat, so
  // membership of the chat is exactly the right scope, and even the root's content
  // is withheld from anyone who is not in it.
  const [rawRoot] = await db
    .select(messageSelect)
    .from(messages)
    .innerJoin(users, eq(users.id, messages.senderId))
    .innerJoin(chats, eq(chats.id, messages.chatId))
    .innerJoin(
      chatParticipants,
      and(eq(chatParticipants.chatId, messages.chatId), eq(chatParticipants.userId, currentUserId))
    )
    .where(eq(messages.id, rootId))
    .limit(1);
  if (!rawRoot) return null;

  const scoped = and(eq(messages.parentMessageId, rootId), isNull(messages.deletedAt));
  const [replyRows, tallyRows] = await Promise.all([
    db
      .select(messageSelect)
      .from(messages)
      .innerJoin(users, eq(users.id, messages.senderId))
      .innerJoin(chats, eq(chats.id, messages.chatId))
      .where(
        opts.before
          ? and(
              scoped,
              sql`(${messages.createdAt}, ${messages.id}) < (${new Date(opts.before.createdAt)}, ${opts.before.id})`
            )
          : scoped
      )
      .orderBy(desc(messages.createdAt), desc(messages.id))
      .limit(capped),
    db
      .select({ n: sql<number>`count(*)::int` })
      .from(messages)
      .where(scoped),
  ]);

  const hydrated = await hydrateMessages(db, [rawRoot, ...replyRows.reverse()], currentUserId);
  return {
    root: hydrated[0],
    replies: hydrated.slice(1),
    total: Number((tallyRows as unknown as Array<{ n: number }>)[0]?.n ?? 0),
  };
}

export async function expireTimedMedia(
  db: Db,
  chatId?: string
): Promise<{ removed: number; chatIds: string[] }> {
  const due = await db
    .select({ id: messages.id, chatId: messages.chatId })
    .from(messages)
    .where(
      and(
        isNotNull(messages.timedSeconds),
        isNotNull(messages.timedOpenedAt),
        sql`${messages.timedOpenedAt} + (${messages.timedSeconds} * interval '1 second') < now()`,
        ...(chatId ? [eq(messages.chatId, chatId)] : [])
      )
    )
    .limit(200);
  if (due.length === 0) return { removed: 0, chatIds: [] };

  const chatIds = [...new Set(due.map((d) => d.chatId))];
  for (const { id } of due) {
    try {
      const keys = await deleteMessageAttachments(db, id);
      for (const key of keys) await deleteObject(key);
    } catch (err) {
      // A storage outage must not stop the clock — the rows still go.
      logger.warn("timed-media expiry sweep failed during a read", { code: "timed_expiry_failed", error: err });
    }
    // The replies of a deleted root are kept and un-threaded by the FK on
    // messages.parent_message_id (ON DELETE SET NULL), which is what puts them back
    // in the line — nobody's message disappears because someone else's photo expired.
    await db.delete(messages).where(eq(messages.id, id));
  }
  return { removed: due.length, chatIds };
}

/** Outcome of asking the server to reveal a timed message. */
export type OpenTimedResult =
  /**
   * `started` is true only for the call that actually began the countdown. The
   * route uses it to decide whether the rest of the chat needs a realtime frame
   * — a sender re-reading their own media changed nothing for anybody else.
   */
  | { ok: true; message: MessageRow; started: boolean }
  | { ok: false; reason: "not-found" | "not-timed" | "expired" };

/** Options for openTimedMedia. */
export type OpenTimedOptions = {
  /**
   * PREPARE phase of the open flow: return the revealed row to this recipient
   * WITHOUT stamping timedOpenedAt. The client downloads the full file first
   * (poor connections must not burn the viewing window on buffering) and only
   * then calls again without `prepare` to actually start the shared clock.
   *
   * If the clock is already running (someone else opened it first) the row is
   * simply returned revealed — there is nothing left to prepare.
   */
  prepare?: boolean;
};

/**
 * Reveal a timed message and return the fully hydrated row, whose attachment
 * bytes and caption are finally visible.
 *
 * The countdown belongs to the RECIPIENT: the first recipient to open the media
 * stamps `timedOpenedAt` (once — a racing second opener cannot restart it) and
 * starts the clock for the whole chat. The sender's own open never stamps it.
 * They can look at their own photo a dozen times without spending the single
 * viewing window they gave away, which is exactly what "self-destructs 10s
 * after they view it" is supposed to mean.
 *
 * With `opts.prepare` the clock is NOT stamped: the row comes back revealed for
 * this one recipient so their client can download the bytes first, and a second
 * call (without prepare) starts the countdown once the download is complete.
 * The tile stays sealed for everyone else in the meantime. Prepare is refused
 * once the window has closed, exactly like a real open — the bytes must not
 * outlive the timer they were sent with.
 *
 * Authorization is a plain participant check like every other message read; a
 * stranger gets the same "not found" they would get from any endpoint, so this
 * cannot be used to probe chats.
 */
export async function openTimedMedia(
  db: Db,
  messageId: string,
  userId: string,
  opts: OpenTimedOptions = {}
): Promise<OpenTimedResult> {
  const [row] = await db
    .select({
      id: messages.id,
      chatId: messages.chatId,
      senderId: messages.senderId,
      timedSeconds: messages.timedSeconds,
      timedOpenedAt: messages.timedOpenedAt,
    })
    .from(messages)
    .where(eq(messages.id, messageId))
    .limit(1);
  if (!row) return { ok: false, reason: "not-found" };
  if (!(await isParticipant(db, row.chatId, userId))) return { ok: false, reason: "not-found" };
  if (!row.timedSeconds) return { ok: false, reason: "not-timed" };

  const isSender = row.senderId === userId;

  // Already past the deadline (a recipient viewed it on another device some
  // time ago): clean it up and report it gone rather than returning bytes that
  // should be gone. This applies to the sender too — once the recipient has
  // spent the window, the content is gone for the sender as well.
  if (row.timedOpenedAt) {
    const opened = row.timedOpenedAt.getTime();
    if (opened + row.timedSeconds * 1000 < Date.now()) {
      await expireTimedMedia(db, row.chatId);
      return { ok: false, reason: "expired" };
    }
  }

  let started = false;
  if (!row.timedOpenedAt && !isSender && !opts.prepare) {
    // Claim the open. The `is null` predicate makes two simultaneous openers
    // race cleanly: exactly one UPDATE wins, so the clock starts once — and
    // `returning` is what tells the loser (and any sender re-read) that it did
    // not start anything.
    const claimed = await db
      .update(messages)
      .set({ timedOpenedAt: new Date() })
      .where(and(eq(messages.id, messageId), isNull(messages.timedOpenedAt)))
      .returning({ id: messages.id });
    started = claimed.length > 0;
  }

  // A prepare call by the recipient is the one case where a sealed row must
  // come back revealed WITHOUT the clock running — that is the entire contract
  // (see OpenTimedOptions.prepare).
  const message = await getMessageForUser(db, messageId, userId, {
    revealTimedFor: opts.prepare ? userId : undefined,
  });
  if (!message) return { ok: false, reason: "expired" };
  return { ok: true, message, started };
}

/**
 * Remove a message's attachment metadata rows and return the object-storage keys
 * whose bytes are now genuinely unreferenced, so callers can delete them.
 *
 * Deleting a message should not leave orphaned files behind — but it must also
 * not delete bytes somebody else is still using. Forwarding (Phase 6) points a
 * new attachment row at the SAME storage key rather than copying the bytes, so
 * a key can be referenced several times over. Returning every key here would
 * mean deleting the original also blanked every forwarded copy, in other
 * people's chats, which is exactly the kind of collateral damage the account
 * deletion work in Phase 0 set out to prevent.
 *
 * So: drop this message's rows first, then report only the keys that no
 * remaining row references. Doing the check after the delete is what makes it
 * correct — a key used twice by this same message must still be collected.
 */
export async function deleteMessageAttachments(
  db: Db,
  messageId: string
): Promise<string[]> {
  const rows = await db
    .select({ key: attachments.key })
    .from(attachments)
    .where(eq(attachments.messageId, messageId));

  if (rows.length === 0) return [];

  await db.delete(attachments).where(eq(attachments.messageId, messageId));

  const keys = [...new Set(rows.map((r) => r.key).filter((k): k is string => !!k))];
  if (keys.length === 0) return [];

  const stillUsed = await db
    .select({ key: attachments.key })
    .from(attachments)
    .where(inArray(attachments.key, keys));

  const referenced = new Set(stillUsed.map((r) => r.key));
  return keys.filter((k) => !referenced.has(k));
}

/**
 * Keys among `keys` that no attachment row references any more.
 *
 * Exposed for the account-deletion path, which removes many messages at once
 * and needs the same "is anyone else still using this?" question answered.
 */
export async function unreferencedObjectKeys(db: Db, keys: string[]): Promise<string[]> {
  const wanted = [...new Set(keys.filter(Boolean))];
  if (wanted.length === 0) return [];

  const stillUsed = await db
    .select({ key: attachments.key })
    .from(attachments)
    .where(inArray(attachments.key, wanted));

  const referenced = new Set(stillUsed.map((r) => r.key));
  // Emoji store canonical /api/files URLs with display metadata in a fragment.
  const emojiUrls = wanted.map((key) => `/api/files/${key}`);
  const emojiRows = await db.select({ url: customEmojiItems.imageUrl }).from(customEmojiItems)
    .where(inArray(sql<string>`split_part(${customEmojiItems.imageUrl}, '#', 1)`, emojiUrls));
  for (const row of emojiRows) referenced.add(row.url.split("#", 1)[0]!.slice("/api/files/".length));
  const storyRows = await db.select({ url: userStories.mediaUrl }).from(userStories)
    .where(inArray(userStories.mediaUrl, emojiUrls));
  for (const row of storyRows) if (row.url) referenced.add(row.url.slice("/api/files/".length));
  return wanted.filter((k) => !referenced.has(k));
}

export type ReactOutcome = "ok" | "not-found" | "blocked";

/**
 * Whether `userId` may still interact with the chat a message belongs to.
 *
 * Reacting to (or pinning) a message in a DM is an interaction with the other
 * person, so it has to respect blocking the same way sending does. Group and
 * channel messages are unaffected — see the reasoning in mayPostInChat.
 */
export async function mayInteractWithChat(
  db: Db,
  chatId: string,
  userId: string
): Promise<boolean> {
  if ((await chatType(db, chatId)) !== "direct") return true;
  const peer = await directChatPeer(db, chatId, userId);
  if (!peer) return true;
  return (await canInteractWithUser(db, userId, peer)) === "ok";
}

export async function toggleReaction(
  db: Db,
  messageId: string,
  userId: string,
  emoji: string,
  isSuper = false
): Promise<MessageRow | null> {
  const existing = await getMessageForUser(db, messageId, userId);
  if (!existing || existing.deletedAt) return null;
  if (!(await mayInteractWithChat(db, existing.chatId, userId))) return null;

  const [current] = await db
    .select({ id: reactions.id, isSuper: reactions.isSuper })
    .from(reactions)
    .where(and(eq(reactions.messageId, messageId), eq(reactions.userId, userId), eq(reactions.emoji, emoji)))
    .limit(1);

  if (current) {
    if (isSuper && !current.isSuper) {
      await db.update(reactions).set({ isSuper: true }).where(eq(reactions.id, current.id));
    } else {
      await db.delete(reactions).where(eq(reactions.id, current.id));
    }
  } else {
    await db.insert(reactions).values({ messageId, userId, emoji, isSuper });
  }

  return getMessageForUser(db, messageId, userId);
}

/**
 * Who reacted to one message, and with what.
 *
 * Scoped by `getMessageForUser`, which is the same read path the message itself
 * uses — a caller who cannot read the message cannot enumerate its reactions.
 * Returns null (the route answers 404) rather than an empty list when the
 * message is not theirs: "no reactions" and "not your message" must not look
 * the same to a prober.
 *
 * The reaction rows are ordered emoji-then-time so the sheet can group without
 * sorting, group by group: a reaction roster is a small set read rarely, and
 * client-side sorting of an unordered payload is how a sheet's order becomes
 * non-deterministic between two readers of the same message.
 */
export type ReactionRosterEntry = {
  emoji: string;
  isSuper: boolean;
  userId: string;
  name: string | null;
  displayName: string | null;
  username: string;
  image: string | null;
};

export async function messageReactionRoster(
  db: Db,
  viewerId: string,
  messageId: string
): Promise<ReactionRosterEntry[] | null> {
  const message = await getMessageForUser(db, messageId, viewerId);
  if (!message) return null;

  const rows = await db
    .select({
      emoji: reactions.emoji,
      isSuper: reactions.isSuper,
      userId: reactions.userId,
      name: users.name,
      displayName: groupMemberProfiles.nickname,
      username: users.username,
      image: users.image,
      createdAt: reactions.createdAt,
    })
    .from(reactions)
    .innerJoin(users, eq(users.id, reactions.userId))
    .leftJoin(
      groupMemberProfiles,
      and(
        eq(groupMemberProfiles.userId, reactions.userId),
        eq(groupMemberProfiles.chatId, message.chatId)
      )
    )
    .where(eq(reactions.messageId, messageId))
    .orderBy(reactions.emoji, reactions.createdAt);

  return rows.map((r) => ({
    emoji: r.emoji,
    isSuper: r.isSuper,
    userId: r.userId,
    name: r.name,
    displayName: r.displayName ?? null,
    username: r.username,
    image: r.image,
  }));
}

// ── Users ────────────────────────────────────────────────────────────────────

/** Escape LIKE metacharacters so user input cannot widen the match. */
function escapeLike(input: string): string {
  return escapeLikePattern(input);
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

  // People the searcher has blocked, or who blocked them, are excluded: search
  // is the entry point to starting a chat, and offering a result that every
  // write path will then refuse is worse than not showing it. Fetched first so
  // the exclusion happens in SQL and the LIMIT still returns a full page.
  const barred = await blockedUserIds(db, excludeUserId);
  const excluded = [excludeUserId, ...barred];

  // ILIKE, not LIKE: usernames and names are stored with their original casing,
  // so a case-sensitive match made "Alice" unfindable by typing "alice" — the
  // way virtually everyone types a search. Ordering by username is unchanged.
  const rows = await db
    .select({
      id: users.id,
      username: users.username,
      name: users.name,
      displayName: users.displayName,
      image: users.image,
      bio: users.bio,
      privacySettings: users.privacySettings,
    })
    .from(users)
    .where(
      and(
        eq(users.accountStatus, "active"),
        notInArray(users.id, excluded),
        or(
          ilike(users.username, pattern),
          ilike(users.name, pattern),
          ilike(users.displayName, pattern)
        )
      )
    )
    .orderBy(users.username)
    .limit(capped);

  if (rows.length === 0) return [];

  // Apply the SAME photo/bio scopes the profile page applies. Without this a
  // "Photo → Nobody" setting hid the picture on the profile while search
  // results happily rendered it — the setting was only half enforced, which is
  // worse than not offering it.
  //
  // "Contacts" here means sharing a chat, matching areContacts(). It is
  // resolved for the whole page in ONE query rather than per row, so search
  // stays a constant number of round trips.
  const contactIds = await sharedChatUserIds(
    db,
    excludeUserId,
    rows.map((r) => r.id)
  );

  return rows.map((r) => {
    const privacy = parsePrivacySettings(r.privacySettings);
    const opts = { isSelf: false, isContact: contactIds.has(r.id) };
    return {
      id: r.id,
      username: r.username,
      name: r.name,
      displayName: r.displayName,
      image: fieldVisible(privacy, "photo", opts) ? r.image : null,
      bio: fieldVisible(privacy, "bio", opts) ? r.bio : null,
    };
  });
}

/**
 * Of `candidateIds`, which ones share at least one chat with `viewerId`.
 *
 * The set-based counterpart to areContacts(), for list surfaces that would
 * otherwise run one membership query per row.
 */
export async function sharedChatUserIds(
  db: Db,
  viewerId: string,
  candidateIds: string[]
): Promise<Set<string>> {
  const wanted = [...new Set(candidateIds)].filter((id) => id && id !== viewerId);
  if (wanted.length === 0) return new Set();

  const mine = db
    .select({ chatId: chatParticipants.chatId })
    .from(chatParticipants)
    .where(eq(chatParticipants.userId, viewerId));

  const rows = await db
    .select({ userId: chatParticipants.userId })
    .from(chatParticipants)
    .where(and(inArray(chatParticipants.chatId, mine), inArray(chatParticipants.userId, wanted)));

  return new Set(rows.map((r) => r.userId));
}

// ── Attachment access control ────────────────────────────────────────────────

/**
 * Whether `viewerId` is allowed to download the stored object `key`.
 *
 * Being signed in is NOT enough. Attachment keys are unguessable UUIDs, but
 * "unguessable" is not an authorization model: keys travel through message
 * payloads, logs, and browser history, and anyone who obtains one could
 * previously fetch someone else's private photo from any account.
 *
 * The chain enforced here is: key → attachment → message → chat → the viewer is
 * a participant of that chat. If several attachments share a key (they don't,
 * but the schema does not forbid it), access to any one of them is enough.
 *
 * Two extra allowances, both deliberate:
 *   • A key that is not attached to any message yet is readable only by the
 *     user who uploaded it (encoded in the key by newObjectKey). This covers
 *     the upload-preview window before the message is sent.
 *   • Avatars are public by design — they are shown next to every message and
 *     in search results — so an `avatar/` key (`attachments/avatar/...`,
 *     `photos/avatar/...`) is readable by any signed in user. This is the one
 *     intentional exception, not an oversight.
 */
export async function canReadObjectKey(
  db: Db,
  viewerId: string,
  key: string
): Promise<boolean> {
  // A generated thumbnail is authorized exactly like its original: the derived
  // object carries no rights of its own (DESIGN_BACKLOG 6.5).
  key = parentKeyOfThumb(key) ?? key;
  if (isAvatarKey(key)) return true;
  // Public pack art is shared intentionally, but only when the pack creator is
  // also the object's uploader. A forged pack cannot publish another user's key.
  const owner = objectKeyUploader(key);
  if (owner) {
    const [emoji] = await db.select({ id: customEmojiItems.id }).from(customEmojiItems)
      .innerJoin(customEmojiPacks, eq(customEmojiPacks.id, customEmojiItems.packId))
      .where(and(eq(customEmojiPacks.creatorId, owner), eq(customEmojiPacks.isPublic, true),
        eq(sql<string>`split_part(${customEmojiItems.imageUrl}, '#', 1)`, `/api/files/${key}`))).limit(1);
    if (emoji) return true;
  }


  const storyRows = await db.select({ author: userStories.userId, expiresAt: userStories.expiresAt })
    .from(userStories).where(eq(userStories.mediaUrl, `/api/files/${key}`));
  if (storyRows.some((story) => story.author === viewerId)) return true;
  if (storyRows.some((story) => story.expiresAt > new Date())) {
    const { allowedStoryAuthorIdsForViewer } = await import("@/lib/stories");
    const allowed = await allowedStoryAuthorIdsForViewer(db, viewerId);
    if (storyRows.some((story) => story.expiresAt > new Date() && allowed.has(story.author))) return true;
  }

  const rows = await db
    .select({ chatId: messages.chatId })
    .from(attachments)
    .innerJoin(messages, eq(messages.id, attachments.messageId))
    .where(eq(attachments.key, key));

  if (rows.length === 0) {
    // Not referenced by any message: only the uploader may read it.
    return objectKeyUploader(key) === viewerId;
  }

  const chatIds = Array.from(new Set(rows.map((r) => r.chatId)));
  const [member] = await db
    .select({ id: chatParticipants.id })
    .from(chatParticipants)
    .where(
      and(inArray(chatParticipants.chatId, chatIds), eq(chatParticipants.userId, viewerId))
    )
    .limit(1);
  return !!member;
}

// ── Security / active sessions ───────────────────────────────────────────────

/**
 * All non-expired sessions belonging to `userId`, newest first. The caller marks
 * which one corresponds to the current request by passing the raw session token
 * read from its cookie.
 */
export async function listActiveSessions(
  db: Db,
  userId: string,
  currentToken: string | null
): Promise<ActiveSession[]> {
  const rows = await db
    .select({
      id: sessions.id,
      createdAt: sessions.createdAt,
      updatedAt: sessions.updatedAt,
      expiresAt: sessions.expiresAt,
      ipAddress: sessions.ipAddress,
      userAgent: sessions.userAgent,
      token: sessions.token,
    })
    .from(sessions)
    .where(and(eq(sessions.userId, userId), gt(sessions.expiresAt, new Date())))
    .orderBy(desc(sessions.createdAt));

  return rows.map((r) => ({
    id: r.id,
    createdAt: r.createdAt.toISOString(),
    updatedAt: r.updatedAt.toISOString(),
    expiresAt: r.expiresAt.toISOString(),
    ipAddress: r.ipAddress,
    userAgent: r.userAgent,
    isCurrent: !!currentToken && r.token === currentToken,
  }));
}

/**
 * Delete one session, but only if it belongs to `userId`. Returns true when a
 * matching session was removed, false when the id did not exist for this user.
 */
export async function revokeUserSession(
  db: Db,
  userId: string,
  sessionId: string
): Promise<boolean> {
  const [owned] = await db
    .select({ id: sessions.id })
    .from(sessions)
    .where(and(eq(sessions.id, sessionId), eq(sessions.userId, userId)))
    .limit(1);
  if (!owned) return false;

  await db.delete(sessions).where(eq(sessions.id, sessionId));
  return true;
}

/**
 * Delete every session for `userId` except the one identified by
 * `currentToken` (the current device). Returns how many were removed.
 */
export async function revokeOtherSessions(
  db: Db,
  userId: string,
  currentToken: string | null
): Promise<number> {
  if (!currentToken) return 0; // no identifiable current session — delete nothing

  const others = await db
    .select({ id: sessions.id })
    .from(sessions)
    .where(and(eq(sessions.userId, userId), ne(sessions.token, currentToken)));

  if (others.length === 0) return 0;
  await db.delete(sessions).where(
    and(eq(sessions.userId, userId), inArray(sessions.id, others.map((r) => r.id)))
  );
  return others.length;
}

// ── Groups ───────────────────────────────────────────────────────────────────

/** The caller's role in a chat, or null if they're not a participant. */
export async function getParticipantRole(
  db: Db,
  chatId: string,
  userId: string
): Promise<GroupRole | null> {
  const [row] = await db
    .select({ role: chatParticipants.role })
    .from(chatParticipants)
    .where(and(eq(chatParticipants.chatId, chatId), eq(chatParticipants.userId, userId)))
    .limit(1);
  if (!row) return null;
  return toRole(row.role);
}

/** The chat type for `chatId`, or null if the chat does not exist. */
async function chatType(db: Db, chatId: string): Promise<string | null> {
  const [row] = await db.select({ type: chats.type }).from(chats).where(eq(chats.id, chatId)).limit(1);
  return row?.type ?? null;
}

/** Whether a role can moderate (add/remove members, but not owner-only actions). */
function isModerator(role: GroupRole | null): boolean {
  return role === "owner" || role === "admin";
}

/**
 * Which of the given ids belong to an existing, active user account. Used before
 * adding people to a group so a bad/disabled id becomes a 4xx, not an FK 500.
 */
export async function existingActiveUsers(db: Db, ids: string[]): Promise<Set<string>> {
  const unique = Array.from(new Set(ids));
  if (unique.length === 0) return new Set();
  const rows = await db
    .select({ id: users.id })
    .from(users)
    .where(and(inArray(users.id, unique), eq(users.accountStatus, "active")));
  return new Set(rows.map((r) => r.id));
}

/** Normalise a DB role string to a GroupRole (defaults to "member"). */
function toRole(raw: string): GroupRole {
  if (raw === "owner") return "owner";
  if (raw === "admin") return "admin";
  return "member";
}

/**
 * Create a group chat with `creatorId` as owner plus the given member ids. The
 * caller must already have validated names, membership count and that every id
 * is a real, distinct user.
 */
/**
 * Of `candidateIds`, which ones consent to being added to a chat by `actorId`.
 *
 * Enforces two things that were previously unchecked on every add path:
 *   • blocking in either direction, and
 *   • the invitee's "Invites" privacy scope.
 *
 * Filtering silently (rather than erroring) is deliberate: reporting which
 * specific person refused would disclose that they blocked the actor or
 * restricted their settings.
 */
export async function invitableUserIds(
  db: Db,
  actorId: string,
  candidateIds: string[]
): Promise<Set<string>> {
  const wanted = [...new Set(candidateIds)].filter((id) => id && id !== actorId);
  if (wanted.length === 0) return new Set();

  const rows = await db
    .select({ id: users.id, privacySettings: users.privacySettings })
    .from(users)
    .where(inArray(users.id, wanted));
  const barred = await blockedUserIds(db, actorId);
  const known = await sharedChatUserIds(db, actorId, wanted);

  return new Set(
    rows
      .filter((u) => !barred.has(u.id))
      .filter((u) =>
        fieldVisible(parsePrivacySettings(u.privacySettings), "invites", {
          isSelf: false,
          isContact: known.has(u.id),
        })
      )
      .map((u) => u.id)
  );
}

export async function createGroupChat(
  db: Db,
  creatorId: string,
  name: string,
  memberIds: string[],
  kind: ChatKind = "group",
  description?: string | null,
  secret = false
): Promise<string> {
  /*
   * A secret group is the same "secret" type as a 1:1 secret chat with more
   * participants — the type was never structurally limited to two, only
   * createSecretChat was. What changes is the crypto: a group cannot derive one
   * key from a pair of public keys, so it uses a shared key that is distributed
   * over the members' pairwise channels and rotated when membership changes
   * (lib/secret-group.ts).
   */
  const [chat] = await db
    .insert(chats)
    .values({
      type: secret ? SECRET_CHAT_TYPE : kind,
      name,
      createdBy: creatorId,
      description: description ?? null,
    })
    .returning({ id: chats.id });

  // Creating a group is another add path, so it honours blocking and the
  // invitees' "Invites" scope exactly as addGroupMembers does.
  const consenting = await invitableUserIds(db, creatorId, memberIds);
  const unique = Array.from(new Set([creatorId, ...memberIds.filter((id) => consenting.has(id))]));
  await db.insert(chatParticipants).values(
    unique.map((userId) => ({
      chatId: chat.id,
      userId,
      role: userId === creatorId ? "owner" : "member",
    }))
  );

  return chat.id;
}

/**
 * A group's full detail for the info screen, but only if `userId` is a member.
 * Returns null for non-groups, missing chats or non-members.
 */
export async function getGroupDetail(
  db: Db,
  chatId: string,
  userId: string,
  kind: ChatKind = "group"
): Promise<GroupDetail | null> {
  const type = await chatType(db, chatId);
  if (type !== kind) return null;

  const myRole = await getParticipantRole(db, chatId, userId);
  if (!myRole) return null;

  const [chat] = await db
    .select({
      id: chats.id,
      name: chats.name,
      image: chats.image,
      description: chats.description,
      createdBy: chats.createdBy,
      createdAt: chats.createdAt,
      onlyAdminsPost: chats.onlyAdminsPost,
      allowMembersEdit: chats.allowMembersEdit,
      isPublic: chats.isPublic,
    })
    .from(chats)
    .where(eq(chats.id, chatId))
    .limit(1);
  if (!chat) return null;

  const [memberRows, groupProfileRows] = await Promise.all([
    db
      .select({
        userId: chatParticipants.userId,
        username: users.username,
        name: users.name,
        displayName: users.displayName,
        image: users.image,
        bio: users.bio,
        avatarDecoration: users.avatarDecoration,
        emojiStatus: users.emojiStatus,
        themePrimary: users.themePrimary,
        themeAccent: users.themeAccent,
        profileStyle: users.profileStyle,
        role: chatParticipants.role,
        joinedAt: chatParticipants.joinedAt,
      })
      .from(chatParticipants)
      .innerJoin(users, eq(users.id, chatParticipants.userId))
      .where(eq(chatParticipants.chatId, chatId)),
    db
      .select()
      .from(groupMemberProfiles)
      .where(eq(groupMemberProfiles.chatId, chatId)),
  ]);

  const overrideByUser = new Map(groupProfileRows.map((p) => [p.userId, p]));

  const members: GroupMember[] = memberRows
    .map((m) => {
      const ov = overrideByUser.get(m.userId);
      return {
        userId: m.userId,
        username: m.username,
        name: m.name,
        displayName: m.displayName,
        image: m.image,
        bio: ov?.bio || m.bio,
        avatarDecoration: m.avatarDecoration,
        emojiStatus: m.emojiStatus,
        themePrimary: m.themePrimary,
        themeAccent: m.themeAccent,
        profileStyle: parseProfileStyle(m.profileStyle),
        groupNickname: ov?.nickname ?? null,
        groupAvatar: ov?.avatarUrl ?? null,
        role: toRole(m.role),
        joinedAt: m.joinedAt.toISOString(),
      };
    })
    .sort((a, b) => {
      const rank = (r: GroupRole) => (r === "owner" ? 0 : r === "admin" ? 1 : 2);
      const d = rank(a.role) - rank(b.role);
      return d !== 0 ? d : a.joinedAt.localeCompare(b.joinedAt);
    });

  // Opportunistic retention: there is no scheduler in this deployment, so an
  // active group prunes its own expired service messages as it is viewed.
  await pruneSystemMessages(db, chatId);

  return {
    id: chat.id,
    name: chat.name ?? "Group",
    image: chat.image,
    description: chat.description,
    createdBy: chat.createdBy ?? "",
    createdAt: chat.createdAt.toISOString(),
    myRole,
    members,
    onlyAdminsPost: !!chat.onlyAdminsPost,
    allowMembersEdit: !!chat.allowMembersEdit,
    isPublic: !!chat.isPublic,
  };
}

export type AddMembersOutcome =
  | "ok"
  | "forbidden"
  | "not-found"
  | "full"
  | "no-op";

/**
 * An owner or admin adds members to a group. Non-members / non-moderators get
 * "not-found"/"forbidden"; existing members are skipped; the hard cap is
 * enforced. Returns the outcome — callers can read fresh detail afterwards.
 */
export async function addGroupMembers(
  db: Db,
  chatId: string,
  actorId: string,
  memberIds: string[],
  kind: ChatKind = "group"
): Promise<AddMembersOutcome> {
  if ((await chatType(db, chatId)) !== kind) return "not-found";
  const actorRole = await getParticipantRole(db, chatId, actorId);
  if (!actorRole) return "not-found";
  const mayAdd =
    kind === "group" ? await mayEditGroup(db, chatId, actorRole) : isModerator(actorRole);
  if (!mayAdd) return "forbidden";

  const existing = await db
    .select({ userId: chatParticipants.userId })
    .from(chatParticipants)
    .where(eq(chatParticipants.chatId, chatId));
  const have = new Set(existing.map((e) => e.userId));

  let toAdd = Array.from(new Set(memberIds)).filter((id) => !have.has(id));
  if (toAdd.length === 0) return "no-op";

  // Two consent rules that nothing enforced before, so anybody could be pulled
  // into any group by anyone:
  //   1. Blocking — being added to a group by someone you blocked put you back
  //      in a room with them, defeating the block.
  //   2. The "Invites" privacy scope — "Nobody" means nobody may add you to a
  //      group; "My contacts" means only people you already share a chat with.
  // Both are silent filters rather than errors: telling the adder *which*
  // person refused would leak that person's block or setting.
  const allowed = await invitableUserIds(db, actorId, toAdd);
  toAdd = toAdd.filter((id) => allowed.has(id));
  if (toAdd.length === 0) return "no-op";
  const memberCap = kind === "channel" ? MAX_CHANNEL_MEMBERS : MAX_GROUP_MEMBERS;
  if (have.size + toAdd.length > memberCap) return "full";

  await db.insert(chatParticipants).values(
    toAdd.map((userId) => ({ chatId, userId, role: "member" }))
  );
  await recordSystemMessage(db, chatId, { kind: "added", actor: actorId, targets: toAdd });
  return "ok";
}

export type RemoveMemberOutcome =
  | "removed"
  | "transferred"
  | "forbidden"
  | "not-found";

/**
 * Remove someone or leave a group/channel.
 *
 * Rules (apply to group and channel alike, kind is passed through):
 *   • Anyone can leave themselves.
 *   • An owner or admin can remove a plain member.
 *   • Only the owner can remove an admin; nobody can remove the owner.
 *   • When the owner leaves and members remain, ownership passes to the
 *     longest-serving remaining member so the chat isn't orphaned.
 */
export async function removeGroupMember(
  db: Db,
  chatId: string,
  actorId: string,
  memberId: string,
  kind: ChatKind = "group"
): Promise<RemoveMemberOutcome> {
  if ((await chatType(db, chatId)) !== kind) return "not-found";
  const actorRole = await getParticipantRole(db, chatId, actorId);
  const targetRole = await getParticipantRole(db, chatId, memberId);
  if (!actorRole || !targetRole) return "not-found";

  if (actorId !== memberId) {
    // Someone removing another member.
    if (!isModerator(actorRole)) return "forbidden";
    if (targetRole === "owner") return "forbidden";
    if (targetRole === "admin" && actorRole !== "owner") return "forbidden";
    await db
      .delete(chatParticipants)
      .where(and(eq(chatParticipants.chatId, chatId), eq(chatParticipants.userId, memberId)));
    await recordSystemMessage(db, chatId, {
      kind: "removed",
      actor: actorId,
      targets: [memberId],
    });
    return "removed";
  }

  // Self-leave (works for any participant, including the owner).
  await db
    .delete(chatParticipants)
    .where(and(eq(chatParticipants.chatId, chatId), eq(chatParticipants.userId, memberId)));
  await recordSystemMessage(db, chatId, { kind: "left", actor: memberId });

  if (targetRole === "owner") {
    const [next] = await db
      .select({ userId: chatParticipants.userId, joinedAt: chatParticipants.joinedAt })
      .from(chatParticipants)
      .where(eq(chatParticipants.chatId, chatId))
      .orderBy(asc(chatParticipants.joinedAt))
      .limit(1);
    if (next) {
      await db
        .update(chatParticipants)
        .set({ role: "owner" })
        .where(and(eq(chatParticipants.chatId, chatId), eq(chatParticipants.userId, next.userId)));
      // Keep chats.createdBy (which the account-deletion flow keys off) in sync
      // with who actually owns the chat now. Otherwise deleting the original
      // creator's account could take down a group they already left.
      await db.update(chats).set({ createdBy: next.userId }).where(eq(chats.id, chatId));
      return "transferred";
    }

    // The departing owner was the last participant. Leaving them in place would
    // strand an ownerless `chats` row that no participant (and therefore no API
    // route — every lookup is gated on a membership role) could ever reach or
    // clean up, so it is data that lingers forever. An empty group/channel no
    // one belongs to is indistinguishable from a deleted one, so remove it.
    await db.delete(chats).where(eq(chats.id, chatId));
  }
  return "removed";
}

export type RenameOutcome = "ok" | "forbidden" | "not-found";

/** Owner (or admin) renames a group. */
export async function renameGroup(
  db: Db,
  chatId: string,
  actorId: string,
  name: string,
  kind: ChatKind = "group"
): Promise<RenameOutcome> {
  if ((await chatType(db, chatId)) !== kind) return "not-found";
  const role = await getParticipantRole(db, chatId, actorId);
  if (!role) return "not-found";
  // Channels keep the strict moderator rule; groups may have opted members in.
  const mayRename = kind === "group" ? await mayEditGroup(db, chatId, role) : isModerator(role);
  if (!mayRename) return "forbidden";
  await db.update(chats).set({ name }).where(eq(chats.id, chatId));
  await recordSystemMessage(db, chatId, { kind: "renamed", actor: actorId, name });
  return "ok";
}

export type SetRoleOutcome = "ok" | "forbidden" | "not-found" | "invalid";

/**
 * The owner promotes a member to admin or demotes an admin back to member.
 * Admins cannot change roles; the owner cannot be changed.
 */
export async function setMemberRole(
  db: Db,
  chatId: string,
  actorId: string,
  memberId: string,
  role: "admin" | "member",
  kind: ChatKind = "group"
): Promise<SetRoleOutcome> {
  if ((await chatType(db, chatId)) !== kind) return "not-found";
  const actorRole = await getParticipantRole(db, chatId, actorId);
  const targetRole = await getParticipantRole(db, chatId, memberId);
  if (!actorRole || !targetRole) return "not-found";
  if (actorRole !== "owner") return "forbidden";
  if (targetRole === "owner") return "invalid";
  if (targetRole === role) return "invalid"; // no-op
  await db
    .update(chatParticipants)
    .set({ role })
    .where(and(eq(chatParticipants.chatId, chatId), eq(chatParticipants.userId, memberId)));
  return "ok";
}

export type DeleteChatOutcome = "ok" | "forbidden" | "not-found";

/**
 * Owner permanently deletes a group or channel (and, via cascade, its messages,
 * attachments and reactions). Everyone loses access — there is no undo.
 */
export async function deleteChat(
  db: Db,
  chatId: string,
  actorId: string,
  kind: ChatKind = "group"
): Promise<DeleteChatOutcome> {
  if ((await chatType(db, chatId)) !== kind) return "not-found";
  const role = await getParticipantRole(db, chatId, actorId);
  if (!role) return "not-found";
  if (role !== "owner") return "forbidden";

  await db.delete(chats).where(eq(chats.id, chatId));
  return "ok";
}

/**
 * Who may post in a chat. Everyone in a DM or group can; in a broadcast
 * channel only the owner can (subscribers read + react). Returns a reason so
 * the caller can return a precise 403.
 */
export async function mayPostInChat(
  db: Db,
  chatId: string,
  userId: string
): Promise<"ok" | "no-member" | "read-only-channel" | "blocked" | "blocked-by"> {
  const type = await chatType(db, chatId);
  if (!type) return "no-member";

  const role = await getParticipantRole(db, chatId, userId);
  if (!role) return "no-member";

  // In a broadcast channel the owner and any admin may post; subscribers read
  // and react. Admins were previously a role with no power at all here.
  if (type === "channel") return isModerator(role) ? "ok" : "read-only-channel";

  // A group whose owner restricted posting behaves like a channel for ordinary
  // members: they still read and react, but may not send. Enforced here, the
  // one chokepoint every write path already funnels through, so it cannot be
  // sidestepped by calling the API directly.
  if (type === "group") {
    const [row] = await db
      .select({ onlyAdminsPost: chats.onlyAdminsPost })
      .from(chats)
      .where(eq(chats.id, chatId))
      .limit(1);
    if (row?.onlyAdminsPost && !isModerator(role)) return "read-only-channel";
  }

  // A direct chat between two people who have blocked each other must not
  // accept new messages from either side. The DM row still exists (blocking is
  // not deletion, and unblocking restores the conversation), so the check has
  // to happen on write rather than by removing membership. Group chats are
  // deliberately unaffected: blocking is a personal boundary, not a veto over
  // shared rooms — Telegram behaves the same way. Secret chats are one-to-one
  // too, so the same boundary applies to them.
  if (type === "direct" || type === SECRET_CHAT_TYPE) {
    const peer = await directChatPeer(db, chatId, userId);
    if (peer) {
      const relation = await canInteractWithUser(db, userId, peer);
      if (relation === "blocked") return "blocked";
      if (relation === "blocked-by") return "blocked-by";
    }
  }

  // Saved Messages needs no further rule: the only participant is the owner,
  // and the membership check above has already excluded everyone else. Made
  // explicit so the intent is documented rather than arriving by fallthrough.
  if (type === "saved") return "ok";

  return "ok";
}

/** The other participant of a direct chat, or null if it isn't a 1:1 chat. */
export async function directChatPeer(
  db: Db,
  chatId: string,
  userId: string
): Promise<string | null> {
  const [row] = await db
    .select({ userId: chatParticipants.userId })
    .from(chatParticipants)
    .where(and(eq(chatParticipants.chatId, chatId), ne(chatParticipants.userId, userId)))
    .limit(1);
  return row?.userId ?? null;
}

// ── Contacts ─────────────────────────────────────────────────────────────────

/**
 * The viewer's saved contacts (their address book), newest first. Presence is
 * gated by each contact's own privacy settings — a "contacts" or "nobody"
 * policy hides it from strangers who just saved the person but never messaged
 * them. `chatId` is filled in when the two already share a direct chat.
 */
export async function listContacts(db: Db, viewerId: string): Promise<ContactSummary[]> {
  const rows = await db
    .select({
      userId: users.id,
      username: users.username,
      name: users.name,
      displayName: users.displayName,
      image: users.image,
      bio: users.bio,
      status: users.status,
      statusEmoji: users.statusEmoji,
      statusExpiresAt: users.statusExpiresAt,
      presenceStatus: users.presenceStatus,
      avatarDecoration: users.avatarDecoration,
      isOnline: users.isOnline,
      lastSeen: users.lastSeen,
      privacySettings: users.privacySettings,
      nickname: contacts.nickname,
      note: contacts.note,
      addedAt: contacts.createdAt,
    })
    .from(contacts)
    .innerJoin(users, eq(users.id, contacts.contactUserId))
    .where(eq(contacts.ownerUserId, viewerId))
    .orderBy(desc(contacts.createdAt));

  if (rows.length === 0) return [];

  // Which people the viewer has shared a chat with ("contacts" for privacy),
  // and their direct-chat counterpart, computed in a couple of queries.
  const myParts = await db
    .select({ chatId: chatParticipants.chatId })
    .from(chatParticipants)
    .where(eq(chatParticipants.userId, viewerId));
  const myChatIds = myParts.map((p) => p.chatId);

  const shared = new Set<string>();
  const directChat = new Map<string, string>();
  if (myChatIds.length > 0) {
    const chatRows = await db
      .select({ id: chats.id, type: chats.type })
      .from(chats)
      .where(inArray(chats.id, myChatIds));
    const directIds = new Set(chatRows.filter((c) => c.type === "direct").map((c) => c.id));

    const parts = await db
      .select({ chatId: chatParticipants.chatId, userId: chatParticipants.userId })
      .from(chatParticipants)
      .where(and(inArray(chatParticipants.chatId, myChatIds), ne(chatParticipants.userId, viewerId)));
    for (const p of parts) {
      shared.add(p.userId);
      if (directIds.has(p.chatId)) directChat.set(p.userId, p.chatId);
    }
  }

  return rows.map((r) => {
    const isContact = shared.has(r.userId) || r.userId === viewerId;
    const privacy = parsePrivacySettings(r.privacySettings);
    const revealed =
      revealActivity(privacy.lastSeen, isContact) &&
      (r.userId === viewerId || normalizePresenceMode(r.presenceStatus) !== "invisible");
    // Saving someone as a contact does not entitle you to fields they have
    // restricted, so the photo/bio scopes apply here exactly as in search and
    // on the profile page.
    const opts = { isSelf: r.userId === viewerId, isContact };
    const showPhoto = fieldVisible(privacy, "photo", opts);
    const eff = resolveEffectivePresence({
      presenceStatus: r.presenceStatus,
      lastSeen: r.lastSeen,
      revealed,
      isSelf: r.userId === viewerId,
    });
    const activeStatus = resolveActiveCustomStatus(r);
    return {
      userId: r.userId,
      username: r.username,
      name: r.name,
      displayName: r.displayName,
      image: showPhoto ? r.image : null,
      bio: fieldVisible(privacy, "bio", opts) ? r.bio : null,
      isOnline: eff.isOnline,
      presence: eff.presence,
      avatarDecoration: showPhoto ? r.avatarDecoration : null,
      status: activeStatus.status,
      statusEmoji: activeStatus.statusEmoji,
      lastSeen: revealed ? r.lastSeen?.toISOString() ?? null : null,
      addedAt: r.addedAt.toISOString(),
      chatId: directChat.get(r.userId) ?? null,
      nickname: r.nickname,
      note: r.note,
    };
  });
}

export type AddContactOutcome = "added" | "exists" | "self" | "not-found" | "blocked";

/** Save a user to your contacts. */
export async function addContact(
  db: Db,
  ownerId: string,
  contactId: string
): Promise<AddContactOutcome> {
  if (ownerId === contactId) return "self";
  const active = await existingActiveUsers(db, [contactId]);
  if (!active.has(contactId)) return "not-found";

  // Blocking has to hold here too. Saving a contact is how the app decides who
  // counts as a "contact" for privacy scopes and how someone reappears in your
  // lists, so letting a blocked pair save each other would quietly re-open a
  // relationship the block was meant to end.
  if ((await canInteractWithUser(db, ownerId, contactId)) !== "ok") return "blocked";

  const [existing] = await db
    .select({ id: contacts.id })
    .from(contacts)
    .where(and(eq(contacts.ownerUserId, ownerId), eq(contacts.contactUserId, contactId)))
    .limit(1);
  if (existing) return "exists";

  await db
    .insert(contacts)
    .values({ ownerUserId: ownerId, contactUserId: contactId })
    .onConflictDoNothing();
  return "added";
}

/** Remove a saved contact. Returns true when a row was removed. */
export async function removeContact(
  db: Db,
  ownerId: string,
  contactId: string
): Promise<boolean> {
  const [row] = await db
    .select({ id: contacts.id })
    .from(contacts)
    .where(and(eq(contacts.ownerUserId, ownerId), eq(contacts.contactUserId, contactId)))
    .limit(1);
  if (!row) return false;
  await db.delete(contacts).where(eq(contacts.id, row.id));
  return true;
}

/**
 * A single contact entry imported from a vCard/CSV. Users are matched by email
 * or username — a browser cannot read the phone book, so "syncing" means
 * importing your address book and matching the people already on MatChat.
 */
export interface ImportPerson {
  email?: string | null;
  username?: string | null;
}

export interface ImportResult {
  added: number;
  already: number;
  notFound: number;
  self: number;
  /** The newly saved contacts (ids only) for optional immediate messaging. */
  addedIds: string[];
}

/**
 * Try to import a list of contacts (from vCard/CSV) by email or username.
 * Only existing, active users can be saved; unmatched entries are counted.
 * Returns after adding whatever it could (skipping self and duplicates).
 */
export async function importContacts(
  db: Db,
  viewerId: string,
  people: ImportPerson[]
): Promise<ImportResult> {
  const seenIdentifier = new Set<string>();
  let added = 0;
  let already = 0;
  let notFound = 0;
  let self = 0;
  const addedIds: string[] = [];

  // One lookup per distinct email/username. Imports are infrequent, so N small
  // lookups beat loading the whole user table into memory.
  for (const person of people) {
    // Normalise identifiers: drop a leading '@' on usernames (CSV rows often
    // carry one), lowercase both so matches are case-insensitive.
    const email = (person.email ?? "").trim().toLowerCase();
    const username = (person.username ?? "").trim().toLowerCase().replace(/^@/, "");
    const key = email || username;
    if (!key || seenIdentifier.has(key)) continue;
    seenIdentifier.add(key);

    const matchWhere = [
      eq(users.accountStatus, "active"),
      email ? sql`lower(${users.email}) = lower(${email})` : undefined,
      username ? sql`lower(${users.username}) = lower(${username})` : undefined,
    ];

    const [match] = await db
      .select({ id: users.id })
      .from(users)
      .where(and(...matchWhere))
      .limit(1);
    if (!match) {
      notFound++;
      continue;
    }
    if (match.id === viewerId) {
      self++;
      continue;
    }
    const outcome = await addContact(db, viewerId, match.id);
    if (outcome === "added") {
      added++;
      addedIds.push(match.id);
    } else if (outcome === "exists") {
      already++;
    }
  }

  return { added, already, notFound, self, addedIds };
}

// ── Message pinning ──────────────────────────────────────────────────────────

export type PinOutcome = "ok" | "not-found" | "forbidden" | "no-member";

/**
 * Pin or unpin a message. Only someone who may post in the chat (any member of
 * a group, the owner of a channel) can pin. Returns the updated message so the
 * caller can refresh its pinned state optimistically.
 */
export async function setMessagePin(
  db: Db,
  messageId: string,
  userId: string,
  pinned: boolean
): Promise<{ outcome: PinOutcome; message?: MessageRow }> {
  const [row] = await db
    .select({ chatId: messages.chatId, deletedAt: messages.deletedAt })
    .from(messages)
    .where(eq(messages.id, messageId))
    .limit(1);
  if (!row) return { outcome: "not-found" };

  const post = await mayPostInChat(db, row.chatId, userId);
  if (post === "no-member") return { outcome: "no-member" };
  if (post !== "ok") return { outcome: "forbidden" };

  await db
    .update(messages)
    .set({ pinnedAt: pinned ? new Date() : null })
    .where(eq(messages.id, messageId));

  const message = await getMessageForUser(db, messageId, userId);
  return { outcome: "ok", message: message ?? undefined };
}

/** The single newest pinned message of a chat (if any). */
export async function getPinnedMessage(
  db: Db,
  chatId: string,
  userId: string
): Promise<MessageRow | null> {
  if (!(await isParticipant(db, chatId, userId))) return null;
  const [row] = await db
    .select(messageSelect)
    .from(messages)
    .innerJoin(users, eq(users.id, messages.senderId))
    .innerJoin(chats, eq(chats.id, messages.chatId))
    .where(and(eq(messages.chatId, chatId), sql`${messages.pinnedAt} is not null`))
    .orderBy(desc(messages.pinnedAt))
    .limit(1);
  if (!row) return null;
  const [hydrated] = await hydrateMessages(db, [row], userId);
  return hydrated ?? null;
}

// ── Mentions, jump-to-message and forwarding ─────────────────────────────────

/**
 * Resolve @usernames to the ids of people who are ACTUALLY IN this chat.
 *
 * Mentioning someone does not grant them anything, so this is not a security
 * boundary in itself — but it is the list used to punch through mute for a
 * mention notification, and that must never be steerable from message text.
 * Restricting resolution to current participants means writing "@someone" can
 * only ever ping a person who is already in the room with you.
 *
 * The sender is excluded: you cannot notify yourself.
 */
export async function resolveMentions(
  db: Db,
  chatId: string,
  senderId: string,
  usernames: string[]
): Promise<{ userId: string; username: string }[]> {
  if (usernames.length === 0) return [];
  // Cap the fan-out: a message stuffed with hundreds of mentions must not turn
  // into hundreds of notification targets. Lower-cased here rather than trusting
  // the caller to have done it — the comparison below is against lower(username),
  // so a stray capital would silently resolve to nobody.
  const wanted = [...new Set(usernames.map((u) => u.toLowerCase()))].slice(
    0,
    MAX_MENTIONS_PER_MESSAGE
  );

  const rows = await db
    .select({ userId: users.id, username: users.username })
    .from(chatParticipants)
    .innerJoin(users, eq(users.id, chatParticipants.userId))
    .where(
      and(
        eq(chatParticipants.chatId, chatId),
        ne(chatParticipants.userId, senderId),
        inArray(sql`lower(${users.username})`, wanted)
      )
    );

  return rows.map((r) => ({ userId: r.userId, username: r.username }));
}

/**
 * A window of messages centred on one message, for "jump to this message".
 *
 * Two keyset scans around the target rather than an OFFSET: the same index
 * serves both halves, and the cost does not grow with how far back the target
 * is. Returns null when the message does not exist, is not in this chat, or
 * the viewer is not a participant — the caller then has nothing to leak.
 */
export async function listMessagesAround(
  db: Db,
  chatId: string,
  currentUserId: string,
  messageId: string,
  radius: number = DEFAULT_MESSAGES_PER_PAGE
): Promise<MessageRow[] | null> {
  if (!(await isParticipant(db, chatId, currentUserId))) return null;

  const [target] = await db
    .select({ id: messages.id, chatId: messages.chatId, createdAt: messages.createdAt })
    .from(messages)
    .where(eq(messages.id, messageId))
    .limit(1);
  if (!target || target.chatId !== chatId) return null;

  const half = normalizeLimit(radius, DEFAULT_MESSAGES_PER_PAGE, MAX_MESSAGES_PER_PAGE);
  const cursor = { createdAt: target.createdAt.toISOString(), id: target.id };

  const [older, newer] = await Promise.all([
    listMessagesBefore(db, chatId, currentUserId, cursor, half),
    listMessagesSince(db, chatId, currentUserId, cursor, half),
  ]);

  const [self] = await hydrateMessages(
    db,
    await db
      .select(messageSelect)
      .from(messages)
      .innerJoin(users, eq(users.id, messages.senderId))
      .innerJoin(chats, eq(chats.id, messages.chatId))
      .where(eq(messages.id, messageId))
      .limit(1),
    currentUserId
  );

  return self ? [...older, self, ...newer] : [...older, ...newer];
}

export type ForwardOutcome =
  | { ok: true; delivered: { chatId: string; message: MessageRow }[] }
  | { ok: false; reason: "source-forbidden" | "source-not-found" | "source-timed" | "source-secret" | "target-forbidden" };

/**
 * Copy a message into one or more other chats.
 *
 * Forwarding is TWO authorization questions, and both are answered here rather
 * than in the route so they cannot drift apart:
 *   1. may the caller READ the source? (they must be a participant of its chat)
 *   2. may the caller POST into every target? (mayPostInChat, which also covers
 *      read-only channels and blocked DMs)
 *
 * Nothing is written unless every target passes: a partial forward that silently
 * skipped a chat would be worse than a clean refusal, because the sender would
 * believe the message went everywhere.
 *
 * The copy re-points attachments at the SAME storage objects instead of
 * duplicating bytes. Deleting the original does not remove the forward's row,
 * but it does delete the shared object — a known trade-off recorded in the
 * phase report rather than silently accepted.
 */
export async function forwardMessage(
  db: Db,
  messageId: string,
  senderId: string,
  targetChatIds: string[]
): Promise<ForwardOutcome> {
  const source = await getMessageForUser(db, messageId, senderId);
  if (!source) return { ok: false, reason: "source-not-found" };
  if (source.deletedAt) return { ok: false, reason: "source-not-found" };
  if (source.timedSeconds) return { ok: false, reason: "source-timed" };
  if (!(await isParticipant(db, source.chatId, senderId))) {
    return { ok: false, reason: "source-forbidden" };
  }

  // A secret message is ciphertext on the server: forwarding it into an
  // ordinary chat would copy a blob nobody there can read (and would leak the
  // envelope out of the room it is bound to). Refused, not silently degraded.
  if (await isSecretChat(db, source.chatId)) {
    return { ok: false, reason: "source-secret" };
  }

  const targets = [...new Set(targetChatIds)];
  for (const chatId of targets) {
    if ((await mayPostInChat(db, chatId, senderId)) !== "ok") {
      return { ok: false, reason: "target-forbidden" };
    }
  }

  // The original author's "Forwarded messages" scope decides whether their name
  // travels with the copy. Restricted means the forward still happens but is
  // attributed to nobody — the recipient sees "Forwarded message" with no link
  // back to a person who did not agree to be quoted onward.
  //
  // Resolved once against the FORWARDER (the person whose chats the copy lands
  // in decides nothing here; the author's own setting governs).
  let attributedName: string | null = source.senderName ?? source.senderUsername ?? null;
  let attributedId: string | null = source.senderId;
  if (source.senderId && source.senderId !== senderId) {
    const [author] = await db
      .select({ privacySettings: users.privacySettings })
      .from(users)
      .where(eq(users.id, source.senderId))
      .limit(1);
    const privacy = parsePrivacySettings(author?.privacySettings ?? null);
    const isContact = await areContacts(db, source.senderId, senderId);
    if (!fieldVisible(privacy, "forwards", { isSelf: false, isContact })) {
      attributedName = null;
      attributedId = null;
    }
  }

  const delivered: { chatId: string; message: MessageRow }[] = [];
  for (const chatId of targets) {
    const message = await createMessage(db, chatId, senderId, source.content, {
      type: source.type,
      // A forward is not a reply: the original's reply target lives in another
      // conversation and pointing at it would dangle.
      attachments: source.attachments.length
        ? source.attachments.map((a) => ({
            type: a.type as NewAttachment["type"],
            key: a.key ?? null,
            url: a.url,
            filename: a.filename ?? null,
            size: a.size ?? null,
            mimeType: a.mimeType ?? null,
            width: a.width ?? null,
            height: a.height ?? null,
            duration: a.duration ?? null,
            thumbUrl: a.thumbUrl ?? null,
            dominantColor: a.dominantColor ?? null,
          }))
        : undefined,
      // Snapshot copy without re-resolve (forwardedFromName precedent): the
      // stored music/location/poll metadata travels with the row as-is.
      metadata: source.metadata ?? null,
      forwardedFrom: attributedId,
      forwardedFromName: attributedName,
      isForwarded: true,
    });
    delivered.push({ chatId, message });
  }

  return { ok: true, delivered };
}

// ── Channel directory & joining ──────────────────────────────────────────────

/**
 * Public channels the viewer is NOT subscribed to, newest first. Used by the
 * "Discover channels" screen. All broadcast channels are public/discoverable.
 */
export async function listDiscoverableChannels(
  db: Db,
  viewerId: string,
  limit: number = 20,
  query?: string
): Promise<ChannelDirectoryEntry[]> {
  const term = query?.trim();

  // Channels owned by (or belonging to) someone in a blocking relationship with
  // the viewer must not be advertised to them: joining is already refused, so
  // listing them would only dangle a door that cannot open.
  const barred = await blockedUserIds(db, viewerId);

  const joined = db
    .select({ chatId: chatParticipants.chatId })
    .from(chatParticipants)
    .where(eq(chatParticipants.userId, viewerId));

  const rows = await db
    .select({
      id: chats.id,
      name: chats.name,
      image: chats.image,
      description: chats.description,
      createdAt: chats.createdAt,
      createdBy: chats.createdBy,
      ownerUsername: users.username,
      ownerName: users.name,
      ownerDisplayName: users.displayName,
    })
    .from(chats)
    .innerJoin(users, eq(users.id, chats.createdBy))
    // Private channels are reachable by invite link only, so they must never
    // surface in the directory — that is the whole meaning of "private".
    .where(
      and(
        eq(chats.type, "channel"),
        eq(chats.isPublic, true),
        notInArray(chats.id, joined),
        // Case-insensitive across name and description, matching the ILIKE
        // convention the user search already uses.
        term
          ? or(ilike(chats.name, `%${term}%`), ilike(chats.description, `%${term}%`))
          : undefined
      )
    )
    .orderBy(desc(chats.createdAt))
    .limit(Math.min(Math.max(1, Math.floor(limit)), 100));

  const visible = rows.filter((r) => !r.createdBy || !barred.has(r.createdBy));
  if (visible.length === 0) return [];

  // Subscriber counts for these channels, computed in JS (see listChatsForUser).
  const channelIds = visible.map((r) => r.id);
  const counts = new Map<string, number>();
  const partRows = await db
    .select({ chatId: chatParticipants.chatId })
    .from(chatParticipants)
    .where(inArray(chatParticipants.chatId, channelIds));
  for (const p of partRows) counts.set(p.chatId, (counts.get(p.chatId) ?? 0) + 1);

  return visible.map((r) => ({
    id: r.id,
    name: r.name ?? "Channel",
    image: r.image,
    description: r.description,
    memberCount: counts.get(r.id) ?? 0,
    createdAt: r.createdAt.toISOString(),
    ownerUsername: r.ownerUsername,
    ownerDisplayName: r.ownerDisplayName ?? r.ownerName,
  }));
}

export type JoinOutcome = "ok" | "already" | "not-found";

/** Subscribe the caller to a channel they're not yet in. */
export async function joinChat(
  db: Db,
  chatId: string,
  userId: string
): Promise<JoinOutcome> {
  const [chat] = await db
    .select({ type: chats.type, isPublic: chats.isPublic, createdBy: chats.createdBy })
    .from(chats)
    .where(eq(chats.id, chatId))
    .limit(1);
  if (!chat || chat.type !== "channel") return "not-found";

  // A private channel is not open to walk-ins. Reported as "not-found" rather
  // than "forbidden" so its existence is not confirmed to a stranger.
  if (!chat.isPublic) return "not-found";

  // Blocking must survive the channel door too: previously anyone you had
  // blocked (or who had blocked you) could still subscribe to your channel and
  // read everything you broadcast.
  if (chat.createdBy) {
    const relation = await canInteractWithUser(db, userId, chat.createdBy);
    if (relation !== "ok") return "not-found";
  }

  const [existing] = await db
    .select({ id: chatParticipants.id })
    .from(chatParticipants)
    .where(and(eq(chatParticipants.chatId, chatId), eq(chatParticipants.userId, userId)))
    .limit(1);
  if (existing) return "already";

  await db
    .insert(chatParticipants)
    .values({ chatId, userId, role: "member" })
    .onConflictDoNothing();
  return "ok";
}

// ── Contact editing (nickname / note) ────────────────────────────────────────

export type UpdateContactOutcome = "ok" | "not-found";

/** Set the private nickname / note the viewer keeps about a saved contact. */
export async function updateContact(
  db: Db,
  ownerId: string,
  contactUserId: string,
  fields: { nickname?: string | null; note?: string | null }
): Promise<UpdateContactOutcome> {
  const [existing] = await db
    .select({ id: contacts.id })
    .from(contacts)
    .where(and(eq(contacts.ownerUserId, ownerId), eq(contacts.contactUserId, contactUserId)))
    .limit(1);
  if (!existing) return "not-found";

  const patch: Partial<typeof contacts.$inferInsert> = { updatedAt: new Date() };
  if (fields.nickname !== undefined) patch.nickname = fields.nickname?.trim() || null;
  if (fields.note !== undefined) patch.note = fields.note?.trim() || null;
  await db.update(contacts).set(patch).where(eq(contacts.id, existing.id));
  return "ok";
}

/** Record a fresh sign-in so Settings → Security → Login history stays useful. */
export async function recordLoginEvent(
  db: Db,
  userId: string,
  method: string,
  ipAddress: string | null,
  userAgent: string | null
): Promise<void> {
  await db.insert(loginEvents).values({ userId, method, ipAddress, userAgent });
}

export type LoginEventRow = {
  id: string;
  method: string;
  ipAddress: string | null;
  userAgent: string | null;
  createdAt: string;
};

/** The user's recent sign-in history, newest first. */
export async function listLoginEvents(
  db: Db,
  userId: string,
  limit: number = 30
): Promise<LoginEventRow[]> {
  const rows = await db
    .select({
      id: loginEvents.id,
      method: loginEvents.method,
      ipAddress: loginEvents.ipAddress,
      userAgent: loginEvents.userAgent,
      createdAt: loginEvents.createdAt,
    })
    .from(loginEvents)
    .where(eq(loginEvents.userId, userId))
    .orderBy(desc(loginEvents.createdAt))
    .limit(Math.min(Math.max(1, Math.floor(limit)), 100));
  return rows.map((r) => ({
    id: r.id,
    method: r.method,
    ipAddress: r.ipAddress,
    userAgent: r.userAgent,
    createdAt: r.createdAt.toISOString(),
  }));
}

export async function setChatArchived(db: Db, chatId: string, userId: string, archived: boolean): Promise<boolean> {
  const [row] = await db
    .select({ id: chatParticipants.id })
    .from(chatParticipants)
    .where(and(eq(chatParticipants.chatId, chatId), eq(chatParticipants.userId, userId)))
    .limit(1);
  if (!row) return false;
  await db.update(chatParticipants).set({ isArchived: archived }).where(eq(chatParticipants.id, row.id));
  return true;
}

export async function setChatFolder(db: Db, chatId: string, userId: string, folder: string | null): Promise<boolean> {
  const [row] = await db
    .select({ id: chatParticipants.id })
    .from(chatParticipants)
    .where(and(eq(chatParticipants.chatId, chatId), eq(chatParticipants.userId, userId)))
    .limit(1);
  if (!row) return false;
  await db.update(chatParticipants).set({ folder }).where(eq(chatParticipants.id, row.id));
  return true;
}

/** What a draft is when it is read back: text, an optional reply quote, and uploads. */
export type DraftState = {
  content: string;
  replyToId: string | null;
  attachments: DraftAttachment[];
};

/**
 * The caller's un-sent composer text for one chat, or null when there is none.
 *
 * A draft is scoped to the owner alone — it is never shown to the other
 * participant — so the lookup is `(user, chat)` with no membership condition to
 * satisfy: a draft for a chat you have left is still your own scratch, and it
 * dies with the chat via the FK cascade.
 */
export async function getDraft(db: Db, userId: string, chatId: string): Promise<DraftState | null> {
  const [row] = await db
    .select({ content: drafts.content, replyToId: drafts.replyToId, attachments: drafts.attachments })
    .from(drafts)
    .where(and(eq(drafts.userId, userId), eq(drafts.chatId, chatId)))
    .limit(1);
  if (!row) return null;
  return {
    content: row.content ?? "",
    replyToId: row.replyToId ?? null,
    // A malformed JSON array can never come from the API (it is validated on
    // write), but a defensive filter keeps a hand-edited row from crashing the
    // composer that reads it.
    attachments: Array.isArray(row.attachments)
      ? row.attachments.filter((a): a is DraftAttachment => !!a && typeof a.url === "string" && !!a.type)
      : [],
  };
}

/**
 * Upsert the caller's draft for a chat, or clear it when it is empty.
 *
 * "Empty" means no text, no reply quote and no attachment — a draft that holds
 * only a quote or only a photo is still a draft, so clearing cannot key off the
 * text alone. The upsert is the autosave's whole concurrency story: two devices
 * typing in the same chat race harmlessly, last write wins, and there is never
 * more than one row per (user, chat) thanks to `drafts_owner_chat_idx`.
 *
 * Attachment lifetimes are the caller's job: this writes the metadata verbatim,
 * and the route renews the matching upload intents (`retainDraftObjects`) after
 * a successful save. Keeping that renewal out of the query layer avoids a
 * queries → uploads → queries import cycle.
 */
export async function saveDraft(
  db: Db,
  userId: string,
  chatId: string,
  draft: { content: string; replyToId?: string | null; attachments?: DraftAttachment[] }
): Promise<"saved" | "cleared"> {
  const content = draft.content ?? "";
  const replyToId = draft.replyToId ?? null;
  const attachments = draft.attachments ?? [];

  if (!content.trim() && !replyToId && attachments.length === 0) {
    await db.delete(drafts).where(and(eq(drafts.userId, userId), eq(drafts.chatId, chatId)));
    return "cleared";
  }
  await db
    .insert(drafts)
    .values({ userId, chatId, content, replyToId, attachments, updatedAt: new Date() })
    .onConflictDoUpdate({
      target: [drafts.userId, drafts.chatId],
      set: { content, replyToId, attachments, updatedAt: new Date() },
    });
  return "saved";
}

export async function getTwoStepHash(db: Db, userId: string): Promise<string | null> {
  const [row] = await db
    .select({ twoStepHash: userSettings.twoStepHash })
    .from(userSettings)
    .where(eq(userSettings.userId, userId))
    .limit(1);
  return row?.twoStepHash ?? null;
}

export async function setTwoStepHash(db: Db, userId: string, hash: string | null): Promise<void> {
  await db
    .insert(userSettings)
    .values({ userId, twoStepHash: hash, theme: "dark" })
    .onConflictDoUpdate({
      target: userSettings.userId,
      set: { twoStepHash: hash },
    });
}

/**
 * Permanently delete an account.
 *
 * The previous implementation deleted every chat where `chats.created_by`
 * pointed at the departing user. Because `createDirectChat` records the
 * *initiator* as the creator, deleting your account wiped whole conversations
 * out from under the people you had messaged first — their own messages, sent
 * from their own account, vanished from their history. That is other people's
 * data, and destroying it is not something a user consents to when they delete
 * their own account.
 *
 * What happens now:
 *   • The user's rows cascade away via existing FKs — their sessions, accounts,
 *     settings, contacts, blocks, login events, reactions, read receipts, their
 *     participant rows, and the messages they sent (with their attachments).
 *     Removing their own messages is the intended, privacy-correct outcome.
 *   • Chats that still have other participants SURVIVE. Ownership of
 *     `created_by` is handed to the longest-serving remaining participant so
 *     the row keeps a valid reference (the FK is ON DELETE NO ACTION, so it
 *     must be repointed before the user row can go) and so groups/channels stay
 *     administrable.
 *   • Chats left with no other participant are deleted, exactly as the
 *     "last member leaves" path in removeGroupMember does — nobody could ever
 *     reach them again, so they would linger forever.
 *
 * Ordering matters and there is no transaction available (the Neon HTTP driver
 * has no multi-statement transactions), so the steps are individually safe and
 * idempotent: repoint/delete chats first, then delete the user. A failure part
 * way through leaves a consistent database that a retry finishes.
 */
export async function deleteUserAccount(db: Db, userId: string): Promise<void> {
  // Every chat the user participates in, plus any they created (they may have
  // already left a group whose created_by still points at them).
  const memberships = await db
    .select({ chatId: chatParticipants.chatId })
    .from(chatParticipants)
    .where(eq(chatParticipants.userId, userId));
  const created = await db.select({ id: chats.id }).from(chats).where(eq(chats.createdBy, userId));

  const candidates = Array.from(
    new Set([...memberships.map((m) => m.chatId), ...created.map((c) => c.id)])
  );

  const emptied: string[] = [];
  for (const chatId of candidates) {
    // Longest-serving participant who is NOT the departing user.
    const [heir] = await db
      .select({ userId: chatParticipants.userId })
      .from(chatParticipants)
      .where(and(eq(chatParticipants.chatId, chatId), ne(chatParticipants.userId, userId)))
      .orderBy(asc(chatParticipants.joinedAt))
      .limit(1);

    if (!heir) {
      // Nobody else is in this chat — it becomes unreachable, so remove it.
      // Cascades take its participants, messages, attachments and reactions.
      emptied.push(chatId);
      continue;
    }

    // Someone remains: keep the conversation and repoint the creator reference.
    await db.update(chats).set({ createdBy: heir.userId }).where(eq(chats.id, chatId));

    // If the departing user held the owner role, promote the heir so groups and
    // channels are not left without anyone who can administer them.
    const role = await getParticipantRole(db, chatId, userId);
    if (role === "owner") {
      await db
        .update(chatParticipants)
        .set({ role: "owner" })
        .where(and(eq(chatParticipants.chatId, chatId), eq(chatParticipants.userId, heir.userId)));
    }
  }

  // Collect the storage keys belonging to the chats that are about to vanish,
  // BEFORE the delete cascade removes the attachment rows that point at them.
  // Without this the database forgets the files while the bytes stay on disk /
  // S3 forever — a deleted account's photos and voice notes would remain
  // retrievable by anyone who had a key, which is exactly what "delete my
  // account" is supposed to prevent.
  let orphanKeys: string[] = [];
  if (emptied.length > 0) {
    const rows = await db
      .select({ key: attachments.key })
      .from(attachments)
      .innerJoin(messages, eq(messages.id, attachments.messageId))
      .where(inArray(messages.chatId, emptied));
    orphanKeys = rows.map((r) => r.key).filter((k): k is string => !!k);

    await db.delete(chats).where(inArray(chats.id, emptied));
  }

  await db.delete(users).where(eq(users.id, userId));

  // Only remove objects no surviving attachment still references — a forwarded
  // message can share a key with a copy in a chat that lives on.
  if (orphanKeys.length > 0) {
    const removable = await unreferencedObjectKeys(db, orphanKeys);
    for (const key of removable) {
      try {
        await deleteObject(key);
      } catch (err) {
        // Never let a storage hiccup abort the deletion: the account rows are
        // already gone, and a leftover object is a smaller problem than a
        // half-deleted account.
        logger.error("account deletion could not remove a stored object", err, { code: "orphan_object_left", key });
      }
    }
  }
}


/* ────────────────────────────────────────────────────────────────────────────
 * Phase 8 — advanced groups: service messages, permissions, invite links.
 * ──────────────────────────────────────────────────────────────────────── */

/** The membership/administrative events that produce a service message. */
export type SystemEvent =
  | { kind: "added"; actor: string; targets: string[] }
  | { kind: "removed"; actor: string; targets: string[] }
  | { kind: "joined"; actor: string }
  | { kind: "left"; actor: string }
  | { kind: "renamed"; actor: string; name: string }
  | { kind: "photo"; actor: string }
  | { kind: "description"; actor: string }
  | { kind: "permissions"; actor: string };

/**
 * Render a service message.
 *
 * The text is composed server-side and stored verbatim so it still reads
 * correctly years later, after the people involved have renamed themselves or
 * deleted their accounts. Names are resolved here, once, rather than being
 * re-derived by every client from ids that may no longer exist.
 */
function systemText(event: SystemEvent, names: Map<string, string>): string {
  const who = (id: string) => names.get(id) ?? "Someone";
  const list = (ids: string[]) => {
    const parts = ids.map(who);
    if (parts.length <= 1) return parts[0] ?? "someone";
    return `${parts.slice(0, -1).join(", ")} and ${parts[parts.length - 1]}`;
  };
  switch (event.kind) {
    case "added": return `${who(event.actor)} added ${list(event.targets)}`;
    case "removed": return `${who(event.actor)} removed ${list(event.targets)}`;
    case "joined": return `${who(event.actor)} joined the group`;
    case "left": return `${who(event.actor)} left the group`;
    case "renamed": return `${who(event.actor)} changed the group name to "${event.name}"`;
    case "photo": return `${who(event.actor)} changed the group photo`;
    case "description": return `${who(event.actor)} changed the group description`;
    case "permissions": return `${who(event.actor)} updated the group permissions`;
  }
}

/** Look up display names for the people mentioned in a service message. */
async function displayNames(db: Db, ids: string[]): Promise<Map<string, string>> {
  const unique = Array.from(new Set(ids)).filter(Boolean);
  if (unique.length === 0) return new Map();
  const rows = await db
    .select({
      id: users.id,
      username: users.username,
      name: users.name,
      displayName: users.displayName,
    })
    .from(users)
    .where(inArray(users.id, unique));
  return new Map(
    rows.map((r) => [r.id, r.displayName || r.name || (r.username ? `@${r.username}` : "Someone")])
  );
}

/**
 * Record a service message in the transcript.
 *
 * Written as a normal row with type "system" so it paginates, renders and
 * cascades exactly like any other message. The sender is the actor, which keeps
 * the NOT NULL sender_id foreign key honest; clients key off the type, not the
 * sender, when deciding how to draw it. Failures are swallowed: an unrecorded
 * notice must never roll back the membership change that caused it, which
 * matters because Neon's HTTP driver gives us no transaction to share.
 */
export async function recordSystemMessage(
  db: Db,
  chatId: string,
  event: SystemEvent
): Promise<void> {
  try {
    const involved = [event.actor, ...("targets" in event ? event.targets : [])];
    const names = await displayNames(db, involved);
    await db.insert(messages).values({
      chatId,
      senderId: event.actor,
      content: systemText(event, names),
      type: "system",
    });
  } catch {
    // Best effort by design — see above.
  }
}

/**
 * Delete service messages older than the retention window.
 *
 * Called opportunistically whenever a group's detail is loaded, which keeps
 * pruning free of any scheduler (there is no cron in this deployment) while
 * ensuring an active group tidies itself. Returns how many rows went.
 */
export async function pruneSystemMessages(db: Db, chatId: string): Promise<number> {
  const cutoff = new Date(Date.now() - SYSTEM_MESSAGE_TTL_MS);
  const gone = await db
    .delete(messages)
    .where(
      and(
        eq(messages.chatId, chatId),
        eq(messages.type, "system"),
        sql`${messages.createdAt} < ${cutoff.toISOString()}`
      )
    )
    .returning({ id: messages.id });
  // A service notice can be the root of a thread — "who added whom" attracts a
  // conversation of its own — and this is a sweep that deletes rows by itself, so the
  // ON DELETE SET NULL on messages.parent_message_id is what keeps the replies
  // reachable instead of parented to an id that no longer exists.
  return gone.length;
}

/** Group permission flags, as stored on the chat. */
export interface GroupPermissions {
  onlyAdminsPost: boolean;
  allowMembersEdit: boolean;
}

export type UpdateGroupOutcome = "ok" | "not-found" | "forbidden";

/**
 * Update a group's description, photo and/or permissions.
 *
 * Description and photo obey `allowMembersEdit`; permissions themselves are
 * owner-only, because otherwise an admin could seize control of the room's
 * rules from the person who created it.
 */
export async function updateGroupInfo(
  db: Db,
  chatId: string,
  actorId: string,
  fields: {
    description?: string | null;
    image?: string | null;
    onlyAdminsPost?: boolean;
    allowMembersEdit?: boolean;
    isPublic?: boolean;
  },
  kind: ChatKind = "group"
): Promise<UpdateGroupOutcome> {
  if ((await chatType(db, chatId)) !== kind) return "not-found";
  const role = await getParticipantRole(db, chatId, actorId);
  if (!role) return "not-found";

  const touchesPermissions =
    fields.onlyAdminsPost !== undefined ||
    fields.allowMembersEdit !== undefined ||
    fields.isPublic !== undefined;
  if (touchesPermissions && role !== "owner") return "forbidden";
  // Channels keep the strict moderator rule; groups may have opted members in.
  const mayEdit =
    kind === "group" ? await mayEditGroup(db, chatId, role) : isModerator(role);
  if (!mayEdit) return "forbidden";

  const patch: Record<string, unknown> = {};
  if (fields.description !== undefined) patch.description = fields.description;
  if (fields.image !== undefined) patch.image = fields.image;
  if (fields.onlyAdminsPost !== undefined) patch.onlyAdminsPost = fields.onlyAdminsPost;
  if (fields.allowMembersEdit !== undefined) patch.allowMembersEdit = fields.allowMembersEdit;
  if (fields.isPublic !== undefined) patch.isPublic = fields.isPublic;
  if (Object.keys(patch).length === 0) return "ok";

  patch.updatedAt = new Date();
  await db.update(chats).set(patch).where(eq(chats.id, chatId));

  // One notice per kind of change, so "changed the photo and the description"
  // reads as two honest lines rather than one vague one. Channels are a
  // broadcast feed — injecting housekeeping notices between an owner's posts
  // would be noise their audience never asked for, so they are group-only.
  if (kind !== "group") return "ok";
  if (fields.image !== undefined) {
    await recordSystemMessage(db, chatId, { kind: "photo", actor: actorId });
  }
  if (fields.description !== undefined) {
    await recordSystemMessage(db, chatId, { kind: "description", actor: actorId });
  }
  if (touchesPermissions) {
    await recordSystemMessage(db, chatId, { kind: "permissions", actor: actorId });
  }
  return "ok";
}

/** Read a group's permission flags (false/false for any non-group chat). */
export async function groupPermissions(db: Db, chatId: string): Promise<GroupPermissions> {
  const [row] = await db
    .select({ post: chats.onlyAdminsPost, edit: chats.allowMembersEdit })
    .from(chats)
    .where(eq(chats.id, chatId))
    .limit(1);
  return { onlyAdminsPost: !!row?.post, allowMembersEdit: !!row?.edit };
}

/**
 * May someone with this role reshape the group (name, photo, description,
 * membership)? Moderators always may; ordinary members only when the owner has
 * opted into it.
 */
async function mayEditGroup(db: Db, chatId: string, role: GroupRole | null): Promise<boolean> {
  if (!role) return false;
  if (isModerator(role)) return true;
  const { allowMembersEdit } = await groupPermissions(db, chatId);
  return allowMembersEdit;
}

export type InviteFailure =
  | "not-found"
  | "revoked"
  | "expired"
  | "exhausted";

function toInvite(row: {
  id: string;
  code: string;
  createdBy: string;
  createdAt: Date;
  expiresAt: Date | null;
  maxUses: number | null;
  uses: number;
  revokedAt: Date | null;
}): ChatInvite {
  return {
    id: row.id,
    code: row.code,
    createdBy: row.createdBy,
    createdAt: row.createdAt.toISOString(),
    expiresAt: row.expiresAt ? row.expiresAt.toISOString() : null,
    maxUses: row.maxUses,
    uses: row.uses,
    revokedAt: row.revokedAt ? row.revokedAt.toISOString() : null,
  };
}

/**
 * Mint an invite code.
 *
 * The code is 96 bits of CSPRNG output in base64url. It is the only secret
 * protecting the group, so it must be unguessable — a short or sequential code
 * would let anyone enumerate their way into private rooms.
 */
function newInviteCode(): string {
  return randomBytes(INVITE_CODE_BYTES).toString("base64url");
}

export type CreateInviteOutcome =
  | { ok: true; invite: ChatInvite }
  | { ok: false; reason: "not-found" | "forbidden" | "too-many" };

/** Create an invite link for a group (moderators only). */
export async function createChatInvite(
  db: Db,
  chatId: string,
  actorId: string,
  options: { expiresAt?: Date | null; maxUses?: number | null } = {},
  kind: ChatKind | "any" = "any"
): Promise<CreateInviteOutcome> {
  const actualType = await chatType(db, chatId);
  // Invite links work for both groups and channels; a DM has no roster to join.
  if (actualType !== "group" && actualType !== "channel") {
    return { ok: false, reason: "not-found" };
  }
  if (kind !== "any" && actualType !== kind) return { ok: false, reason: "not-found" };
  const role = await getParticipantRole(db, chatId, actorId);
  if (!role) return { ok: false, reason: "not-found" };
  if (!isModerator(role)) return { ok: false, reason: "forbidden" };

  const live = await listChatInvites(db, chatId);
  if (live.length >= MAX_INVITES_PER_CHAT) return { ok: false, reason: "too-many" };

  const [row] = await db
    .insert(chatInvites)
    .values({
      chatId,
      code: newInviteCode(),
      createdBy: actorId,
      expiresAt: options.expiresAt ?? null,
      maxUses: options.maxUses ?? null,
    })
    .returning();
  return { ok: true, invite: toInvite(row) };
}

/** Every live (unrevoked) invite for a group, newest first. */
export async function listChatInvites(db: Db, chatId: string): Promise<ChatInvite[]> {
  const rows = await db
    .select()
    .from(chatInvites)
    .where(and(eq(chatInvites.chatId, chatId), isNull(chatInvites.revokedAt)))
    .orderBy(desc(chatInvites.createdAt));
  return rows.map(toInvite);
}

/** Revoke one invite (moderators only). Revocation is permanent. */
export async function revokeChatInvite(
  db: Db,
  chatId: string,
  actorId: string,
  inviteId: string
): Promise<"ok" | "not-found" | "forbidden"> {
  const role = await getParticipantRole(db, chatId, actorId);
  if (!role) return "not-found";
  if (!isModerator(role)) return "forbidden";

  const updated = await db
    .update(chatInvites)
    .set({ revokedAt: new Date() })
    .where(
      and(
        eq(chatInvites.id, inviteId),
        eq(chatInvites.chatId, chatId),
        isNull(chatInvites.revokedAt)
      )
    )
    .returning({ id: chatInvites.id });
  return updated.length > 0 ? "ok" : "not-found";
}

/**
 * Resolve a code to a usable invite, or explain why it is not usable.
 *
 * Every rule (revoked / expired / used up) is checked here so that both the
 * preview and the join path agree; a preview that says "join" for a link the
 * join endpoint would reject is worse than no preview.
 */
async function resolveInvite(
  db: Db,
  code: string
): Promise<{ ok: true; invite: ChatInvite } | { ok: false; reason: InviteFailure }> {
  const [row] = await db.select().from(chatInvites).where(eq(chatInvites.code, code)).limit(1);
  if (!row) return { ok: false, reason: "not-found" };
  const invite = toInvite(row);
  if (invite.revokedAt) return { ok: false, reason: "revoked" };
  if (invite.expiresAt && new Date(invite.expiresAt).getTime() <= Date.now()) {
    return { ok: false, reason: "expired" };
  }
  if (invite.maxUses !== null && invite.uses >= invite.maxUses) {
    return { ok: false, reason: "exhausted" };
  }
  return { ok: true, invite };
}

/** What the invite landing view shows before the user commits to joining. */
export async function previewInvite(
  db: Db,
  code: string,
  viewerId: string
): Promise<{ ok: true; preview: InvitePreview } | { ok: false; reason: InviteFailure }> {
  const resolved = await resolveInvite(db, code);
  if (!resolved.ok) return resolved;
  const chatId = (await db
    .select({ chatId: chatInvites.chatId })
    .from(chatInvites)
    .where(eq(chatInvites.id, resolved.invite.id))
    .limit(1))[0]?.chatId;
  if (!chatId) return { ok: false, reason: "not-found" };

  const [chat] = await db
    .select({ name: chats.name, image: chats.image, description: chats.description })
    .from(chats)
    .where(eq(chats.id, chatId))
    .limit(1);
  if (!chat) return { ok: false, reason: "not-found" };

  const members = await db
    .select({ userId: chatParticipants.userId })
    .from(chatParticipants)
    .where(eq(chatParticipants.chatId, chatId));

  return {
    ok: true,
    preview: {
      chatId,
      name: chat.name ?? "Group",
      image: chat.image,
      description: chat.description,
      memberCount: members.length,
      alreadyMember: members.some((m) => m.userId === viewerId),
    },
  };
}

export type RedeemOutcome =
  | { ok: true; chatId: string; already: boolean }
  | { ok: false; reason: InviteFailure | "full" };

/**
 * Join a group by invite code.
 *
 * An already-member redemption is a no-op that does NOT burn a use — otherwise
 * refreshing the invite page would quietly exhaust a limited link.
 */
export async function redeemInvite(
  db: Db,
  code: string,
  userId: string
): Promise<RedeemOutcome> {
  const resolved = await resolveInvite(db, code);
  if (!resolved.ok) return { ok: false, reason: resolved.reason };

  const [row] = await db
    .select({ chatId: chatInvites.chatId })
    .from(chatInvites)
    .where(eq(chatInvites.id, resolved.invite.id))
    .limit(1);
  if (!row) return { ok: false, reason: "not-found" };
  const chatId = row.chatId;

  const existing = await db
    .select({ userId: chatParticipants.userId })
    .from(chatParticipants)
    .where(eq(chatParticipants.chatId, chatId));
  if (existing.some((e) => e.userId === userId)) {
    return { ok: true, chatId, already: true };
  }
  const kind = await chatType(db, chatId);
  const cap = kind === "channel" ? MAX_CHANNEL_MEMBERS : MAX_GROUP_MEMBERS;
  if (existing.length >= cap) return { ok: false, reason: "full" };

  await db.insert(chatParticipants).values({ chatId, userId, role: "member" }).onConflictDoNothing();

  // Count the use only after the membership actually landed. The guard on
  // `uses` makes the increment safe under concurrency: two simultaneous
  // redemptions of a single-use link cannot both succeed.
  await db
    .update(chatInvites)
    .set({ uses: sql`${chatInvites.uses} + 1` })
    .where(eq(chatInvites.id, resolved.invite.id));

  // Groups narrate arrivals; a broadcast channel does not (see updateGroupInfo).
  if ((await chatType(db, chatId)) === "group") {
    await recordSystemMessage(db, chatId, { kind: "joined", actor: userId });
  }
  return { ok: true, chatId, already: false };
}


/* ────────────────────────────────────────────────────────────────────────────
 * Phase 9 — advanced channels: post view counts.
 * ──────────────────────────────────────────────────────────────────────── */

/**
 * Record that a user has seen some channel posts.
 *
 * Idempotent by construction: the unique (message, user) index means reporting
 * the same view repeatedly cannot inflate the number. Only genuine participants
 * of the chat are counted, so a view cannot be manufactured for a channel the
 * caller cannot even read.
 */
export async function recordMessageViews(
  db: Db,
  chatId: string,
  userId: string,
  messageIds: string[]
): Promise<number> {
  const unique = Array.from(new Set(messageIds)).filter(Boolean);
  if (unique.length === 0) return 0;
  if (!(await isParticipant(db, chatId, userId))) return 0;

  // Never trust the ids: only messages that really belong to this chat count.
  const own = await db
    .select({ id: messages.id })
    .from(messages)
    .where(and(eq(messages.chatId, chatId), inArray(messages.id, unique)));
  if (own.length === 0) return 0;

  const inserted = await db
    .insert(messageViews)
    .values(own.map((m) => ({ messageId: m.id, userId })))
    .onConflictDoNothing()
    .returning({ id: messageViews.id });
  return inserted.length;
}

/** View counts for a page of messages, keyed by message id. */
export async function messageViewCounts(
  db: Db,
  messageIds: string[]
): Promise<Map<string, number>> {
  const out = new Map<string, number>();
  const unique = Array.from(new Set(messageIds)).filter(Boolean);
  if (unique.length === 0) return out;

  const rows = await db
    .select({ messageId: messageViews.messageId, n: sql<number>`count(*)::int` })
    .from(messageViews)
    .where(inArray(messageViews.messageId, unique))
    .groupBy(messageViews.messageId);
  for (const r of rows) out.set(r.messageId, Number(r.n));
  return out;
}

/**
 * Platform authority is NOT decided here any more. `isAdmin` used to live in this
 * file and answered "is this account an admin?" — one boolean for every admin
 * surface, which stopped being enough the moment a music curator needed to exist
 * without also getting the keys to moderation.
 *
 * The ladder and its capabilities are in lib/permissions.ts; routes ask
 * `hasCapability(db, userId, "music.catalog")` rather than naming a role. Read it
 * from there and this stays one source of truth rather than two that drift.
 */



/* ────────────────────────────────────────────────────────────────────────────
 * Polls — one question per message, one ballot LINE per (voter, option).
 *
 * A poll is a message. The row in `messages` is what makes it visible in the
 * thread, ordered with everything else, deletable, forwardable and notifiable;
 * the `polls` row holds the question's options, and `poll_votes` holds the
 * ballots. Splitting the tally out of `messages.metadata` is not tidiness: every
 * participant writes a vote, and a vote stored in the message's JSON column
 * would be a read-modify-write race where two simultaneous taps lose one ballot.
 * A row per (poll, user, option) makes voting idempotent by index instead.
 *
 * WHAT TRAVELS ON THE MESSAGE ROW, AND WHAT DOES NOT: metadata carries the poll
 * id, the option labels and the multi-select rule — everything a bubble needs to
 * paint before its tally query answers, and nothing that changes after the send.
 * Votes, the voter count and `closedAt` live behind /api/polls/[pollId] and are
 * read by the bubble's own query, so a vote never invalidates a thread page.
 *
 * `question` is stored twice — in messages.content, which is what every reader
 * path already carries, and in polls.question, which is NOT NULL and keeps the
 * poll table meaningful on its own. The wire always takes the content copy, so a
 * future edit to one cannot make the two disagree on screen.
 * ──────────────────────────────────────────────────────────────────────── */

/** One option with its tally. `index` is the ballot value, never the label. */
export type PollOptionTally = { index: number; label: string; votes: number };

/**
 * The tally view of a poll. Mirrors PollView in lib/chat-queries.ts, which is the
 * client's copy of this shape; `question` is empty only for a row whose message
 * text was cleared, which the bubble renders as "Poll" rather than crashing.
 */
export type PollView = {
  id: string;
  chatId: string;
  messageId: string;
  question: string;
  options: PollOptionTally[];
  allowMultiple: boolean;
  anonymous: boolean;
  closesAt: string | null;
  closedAt: string | null;
  totalVoters: number;
  /** The option indexes THIS viewer voted for. Empty when they have not voted. */
  myVotes: number[];
  /**
   * Who picked each option, keyed by option index. Empty for an anonymous poll:
   * the ballots still exist — the server needs them to enforce one-vote-per-person
   * — but no name leaves the server, which is the whole content of the promise the
   * composer makes. A non-anonymous poll lists them, capped at
   * MAX_POLL_VOTERS_SHOWN per read.
   */
  votersByOption: Record<number, PollVoter[]>;
  /** True when more ballots exist than this read lists; the count above is exact. */
  votersTruncated: boolean;
  /** The message's sender. Only this account may close the poll. */
  creatorId: string;
};

/** One named ballot. `name` is already the display name when there is one. */
export type PollVoter = { id: string; name: string };

/** Bound on the names a single tally may carry: a 500-person channel poll is a
 *  number, not a roster, and the payload is the poll bubble's problem. */
export const MAX_POLL_VOTERS_SHOWN = 120;

/** The stored option list, read defensively — a corrupt row is not a crash. */
function parseStoredOptions(raw: unknown): { index: number; label: string }[] {
  if (!Array.isArray(raw)) return [];
  const out: { index: number; label: string }[] = [];
  raw.forEach((option, position) => {
    const item = option as { index?: unknown; label?: unknown } | null;
    const label = typeof item?.label === "string" ? item.label : null;
    if (!label) return;
    out.push({ index: typeof item?.index === "number" ? item.index : position, label });
  });
  return out;
}

/**
 * Create the poll and the message that carries it.
 *
 * TWO INSERTS, AND THE ORDER MATTERS: `poll_votes.poll_id` and `polls.message_id`
 * are foreign keys, so the message has to exist before the poll row can point at
 * it. The Neon HTTP driver has no transactions (see the note at the top of this
 * file), so a failure between the two statements would leave a message whose
 * metadata names a poll that was never written — a bubble with a question and a
 * tally endpoint that 404s. That is why the message is removed (soft-deleted, so
 * the id stays resolvable) when the second insert fails: an un-sent poll is a
 * better outcome than a permanently half-rendered one, and the caller is told.
 *
 * The id is generated here rather than by the column default because the message's
 * metadata has to name it in the FIRST statement.
 */
export async function createPollMessage(
  db: Db,
  args: {
    chatId: string;
    creatorId: string;
    question: string;
    options: string[];
    allowMultiple?: boolean;
    anonymous?: boolean;
    closesAt?: Date | null;
    replyToId?: string | null;
    clientKey?: string;
  }
): Promise<{ message: MessageRow; pollId: string }> {
  const pollId = randomUUID();
  const allowMultiple = args.allowMultiple === true;
  const labels = args.options.map((label, index) => ({ index, label }));

  const message = await createMessage(db, args.chatId, args.creatorId, args.question, {
    type: "poll",
    replyToId: args.replyToId ?? null,
    clientKey: args.clientKey ?? null,
    metadata: { poll: { id: pollId, options: labels, allowMultiple } },
  });

  try {
    await db.insert(polls).values({
      id: pollId,
      messageId: message.id,
      question: args.question,
      options: labels,
      allowMultiple,
      anonymous: args.anonymous === true,
      closesAt: args.closesAt ?? null,
    });
  } catch (err) {
    await db.update(messages).set({ deletedAt: new Date() }).where(eq(messages.id, message.id));
    logger.error("poll row could not be written; the message was withdrawn", err, {
      code: "poll_write_failed",
    });
    throw err;
  }

  return { message, pollId };
}

/**
 * The poll behind a message, or null.
 *
 * Used by the create path to answer a replayed idempotent send with the poll it
 * already created — the client re-sends the same clientKey after a lost response,
 * and the second answer must name the same poll rather than a second one.
 */
export async function pollIdForMessage(db: Db, messageId: string): Promise<string | null> {
  const [row] = await db
    .select({ id: polls.id })
    .from(polls)
    .where(eq(polls.messageId, messageId))
    .limit(1);
  return row?.id ?? null;
}

/**
 * Everything a bubble renders, for a viewer who is allowed to see it.
 *
 * Authorization is a participant check on the poll's chat, and a non-participant
 * gets null — the same answer as a poll that does not exist, so the endpoint
 * cannot be used to probe which ids are real. Voting rules are NOT applied here:
 * reading a closed poll must stay possible, which is the whole point of keeping
 * the result visible.
 */
export async function pollViewForUser(
  db: Db,
  pollId: string,
  viewerId: string
): Promise<PollView | null> {
  const [row] = await db
    .select({
      id: polls.id,
      messageId: polls.messageId,
      options: polls.options,
      allowMultiple: polls.allowMultiple,
      anonymous: polls.anonymous,
      closesAt: polls.closesAt,
      closedAt: polls.closedAt,
      chatId: messages.chatId,
      creatorId: messages.senderId,
      content: messages.content,
      deletedAt: messages.deletedAt,
    })
    .from(polls)
    .innerJoin(messages, eq(messages.id, polls.messageId))
    .where(eq(polls.id, pollId))
    .limit(1);
  if (!row) return null;
  if (!(await isParticipant(db, row.chatId, viewerId))) return null;

  /*
   * Two aggregates rather than one pass over every ballot.
   *
   * The grouped read answers "how many votes per option, and did I vote for it"
   * in one statement; the distinct-voter count is a separate statement because
   * `count(distinct user_id)` over a grouped query would count distinct users
   * PER OPTION, which is a different number the moment a multi-select poll exists.
   * Reading the ballot rows into JavaScript and counting them there would be the
   * same two numbers at the cost of transferring one row per vote — for a poll in
   * a large channel that is the whole table.
   */
  const grouped = await db
    .select({
      optionIndex: pollVotes.optionIndex,
      votes: sql<number>`count(*)::int`,
      mine: sql<boolean>`bool_or(${pollVotes.userId} = ${viewerId})`,
    })
    .from(pollVotes)
    .where(eq(pollVotes.pollId, pollId))
    .groupBy(pollVotes.optionIndex);

  /*
   * The second read is only made when it can be shown. An anonymous poll pays one
   * extra WHERE clause's worth of nothing, and — just as importantly — the names
   * never enter this process's memory for a poll that promised they would not
   * leave the database.
   */
  const [voterRows, totalRows] = await Promise.all([
    row.anonymous ? Promise.resolve([]) : db
      .select({ optionIndex: pollVotes.optionIndex, userId: pollVotes.userId,
        name: users.displayName, username: users.username })
      .from(pollVotes)
      .innerJoin(users, eq(users.id, pollVotes.userId))
      .where(eq(pollVotes.pollId, pollId))
      .orderBy(asc(pollVotes.optionIndex), asc(pollVotes.userId))
      .limit(MAX_POLL_VOTERS_SHOWN + 1),
    db
      .select({ voters: sql<number>`count(distinct ${pollVotes.userId})::int` })
      .from(pollVotes)
      .where(eq(pollVotes.pollId, pollId)),
  ]);
  const totalVoters = Number(totalRows[0]?.voters ?? 0);
  const votersTruncated = voterRows.length > MAX_POLL_VOTERS_SHOWN;
  const votersByOption: Record<number, PollVoter[]> = {};
  for (const voter of voterRows.slice(0, MAX_POLL_VOTERS_SHOWN)) {
    (votersByOption[voter.optionIndex] ??= []).push({
      id: voter.userId,
      name: voter.name || voter.username || "Member",
    });
  }

  const tally = new Map(grouped.map((g) => [g.optionIndex, { votes: Number(g.votes), mine: !!g.mine }]));
  const options = parseStoredOptions(row.options);
  return {
    id: row.id,
    chatId: row.chatId,
    messageId: row.messageId,
    question: row.content ?? "",
    options: options.map((option) => ({
      index: option.index,
      label: option.label,
      votes: tally.get(option.index)?.votes ?? 0,
    })),
    allowMultiple: row.allowMultiple,
    anonymous: row.anonymous,
    closesAt: row.closesAt?.toISOString() ?? null,
    closedAt: row.closedAt?.toISOString() ?? (row.closesAt && row.closesAt.getTime() <= Date.now() ? row.closesAt.toISOString() : null),
    totalVoters,
    myVotes: options.filter((o) => tally.get(o.index)?.mine).map((o) => o.index),
    votersByOption,
    votersTruncated,
    creatorId: row.creatorId,
  };
}

export type PollVoteOutcome =
  | { ok: true; poll: PollView }
  | { ok: false; reason: "not-found" | "closed" | "invalid" };

/**
 * Replace this viewer's ballot with `options`. An empty array retracts it.
 *
 * Why replace rather than add: "did I vote" is a property of the person, not of
 * the tap. A multi-select poll lets somebody pick two boxes and then change their
 * mind about one, and every client that has to diff that itself will eventually
 * get it wrong — so the write is always "here is my ballot now".
 *
 * The delete and insert run atomically: Neon HTTP uses a predeclared batch,
 * PGlite uses its transaction callback. A transaction-scoped advisory lock
 * serializes replacements for the same voter and poll, including retractions.
 * The transaction also locks the poll and membership before deciding whether
 * the ballot is eligible. The deadline is evaluated by the database after
 * those locks; the decision is held constant for the entire replacement.
 */
export async function setPollVotes(
  db: Db,
  pollId: string,
  viewerId: string,
  options: number[]
): Promise<PollVoteOutcome> {
  const [row] = await db
    .select({
      id: polls.id,
      options: polls.options,
      allowMultiple: polls.allowMultiple,
      closedAt: polls.closedAt,
      closesAt: polls.closesAt,
      chatId: messages.chatId,
    })
    .from(polls)
    .innerJoin(messages, eq(messages.id, polls.messageId))
    .where(eq(polls.id, pollId))
    .limit(1);
  if (!row) return { ok: false, reason: "not-found" };
  if (!(await isParticipant(db, row.chatId, viewerId))) return { ok: false, reason: "not-found" };
  if (row.closedAt || (row.closesAt && row.closesAt.getTime() <= Date.now())) return { ok: false, reason: "closed" };

  const stored = parseStoredOptions(row.options);
  const ballot = Array.from(new Set(options));
  if (ballot.some((index) => !stored.some((option) => option.index === index))) {
    return { ok: false, reason: "invalid" };
  }
  // The multi-select rule is enforced where the write happens, not in whatever
  // the composer happened to render: a single-choice poll that accepts two
  // options because the client said so is a poll whose tally is wrong forever.
  if (!row.allowMultiple && ballot.length > 1) return { ok: false, reason: "invalid" };

  const lockName = `matchat:poll-ballot:${pollId}:${viewerId}`;
  // The row locks serialize a close and participant removal with this ballot.
  // `set_config(..., true)` is transaction-local: both write statements use
  // exactly one post-lock decision even if the deadline arrives between them.
  // This also works in Neon's predeclared HTTP batch (no interactive callback).
  const lock = sql`select pg_advisory_xact_lock(hashtextextended(${lockName}, 0))`;
  const lockPoll = sql`select ${polls.id} from ${polls} where ${polls.id} = ${pollId} for update`;
  const lockMember = sql`select ${chatParticipants.id} from ${chatParticipants}
    where ${chatParticipants.chatId} = ${row.chatId} and ${chatParticipants.userId} = ${viewerId} for key share`;
  const decide = sql`select set_config('matchat.poll_vote_state', case
    when not exists (select 1 from ${polls} inner join ${messages} on ${messages.id} = ${polls.messageId}
      inner join ${chatParticipants} on ${chatParticipants.chatId} = ${messages.chatId}
      where ${polls.id} = ${pollId} and ${chatParticipants.userId} = ${viewerId}) then 'not-found'
    when exists (select 1 from ${polls} where ${polls.id} = ${pollId} and
      (${polls.closedAt} is not null or (${polls.closesAt} is not null and ${polls.closesAt} <= clock_timestamp()))) then 'closed'
    else 'ok' end, true) as state`;
  const remove = sql`delete from ${pollVotes} where ${pollVotes.pollId} = ${pollId}
    and ${pollVotes.userId} = ${viewerId} and current_setting('matchat.poll_vote_state', true) = 'ok'`;
  const add = ballot.length ? sql`insert into ${pollVotes} (poll_id, user_id, option_index)
    select ${pollId}::uuid, ${viewerId}::uuid, x.option_index from (values
      ${sql.join(ballot.map((optionIndex) => sql`(${optionIndex}::integer)`), sql`, `)}) as x(option_index)
    where current_setting('matchat.poll_vote_state', true) = 'ok' on conflict do nothing` : sql`select 1`;
  let state: string | undefined;
  if (typeof db.batch === "function") {
    const result = await db.batch([db.execute(lock), db.execute(lockPoll), db.execute(lockMember),
      db.execute<{ state: string }>(decide), db.execute(remove), db.execute(add)]);
    state = result[3].rows[0]?.state;
  } else {
    state = await db.transaction(async (tx) => {
      await tx.execute(lock);
      await tx.execute(lockPoll);
      await tx.execute(lockMember);
      const decision = await tx.execute<{ state: string }>(decide);
      await tx.execute(remove);
      await tx.execute(add);
      return decision.rows[0]?.state;
    });
  }
  if (state === "closed" || state === "not-found") return { ok: false, reason: state };
  if (state !== "ok") throw new Error("Poll ballot decision unavailable");

  const poll = await pollViewForUser(db, pollId, viewerId);
  if (!poll) return { ok: false, reason: "not-found" };
  return { ok: true, poll };
}

/**
 * Close a poll early. Only the account that created it may do so.
 *
 * Idempotent: closing an already-closed poll answers with the same view instead
 * of an error, because the second tap of a button whose first response was lost
 * is not a mistake the user made. A non-participant gets "not-found" and a
 * participant who did not create it gets "forbidden" — the distinction is
 * deliberate, unlike the read path: they can already see the poll, so telling
 * them "that is the creator's call" leaks nothing they did not know.
 */
export async function closePoll(
  db: Db,
  pollId: string,
  viewerId: string
): Promise<{ ok: true; poll: PollView } | { ok: false; reason: "not-found" | "forbidden" }> {
  const [row] = await db
    .select({
      id: polls.id,
      closedAt: polls.closedAt,
      chatId: messages.chatId,
      creatorId: messages.senderId,
    })
    .from(polls)
    .innerJoin(messages, eq(messages.id, polls.messageId))
    .where(eq(polls.id, pollId))
    .limit(1);
  if (!row) return { ok: false, reason: "not-found" };
  if (!(await isParticipant(db, row.chatId, viewerId))) return { ok: false, reason: "not-found" };
  if (row.creatorId !== viewerId) return { ok: false, reason: "forbidden" };

  if (!row.closedAt) {
    await db.update(polls).set({ closedAt: new Date() }).where(eq(polls.id, pollId));
  }
  const poll = await pollViewForUser(db, pollId, viewerId);
  if (!poll) return { ok: false, reason: "not-found" };
  return { ok: true, poll };
}
