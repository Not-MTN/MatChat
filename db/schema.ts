import { bigint, customType, pgTable, text, timestamp, boolean, integer, uuid, index, uniqueIndex } from "drizzle-orm/pg-core";

/**
 * A Postgres `bytea` column. Drizzle has no built-in binary column type, so the
 * conversion is declared once here: JS sees a Uint8Array, the driver sees a
 * Buffer. Used only by `file_objects` — the fallback object store below.
 */
const bytea = customType<{ data: Uint8Array; driverData: Buffer }>({
  dataType() {
    return "bytea";
  },
  fromDriver(value) {
    return value instanceof Uint8Array ? value : new Uint8Array(value as unknown as ArrayBuffer);
  },
  toDriver(value) {
    return Buffer.from(value as unknown as Uint8Array);
  },
});

/**
 * The zero-config object store: raw file bytes for deployments where no
 * S3-compatible bucket or Vercel Blob store is connected.
 *
 * This is deliberately the LAST backend lib/storage.ts picks (see the
 * precedence list there). Platform object storage is always preferred because
 * it is cheaper, has no per-file size ceiling and keeps the database small —
 * this table exists so that sending a photo or a voice note works out of the
 * box on a serverless host whose filesystem is read-only, instead of failing.
 *
 * One row per stored object, keyed by the same object key the attachment
 * metadata row carries, so `attachments` stays a tiny metadata table.
 */
export const fileObjects = pgTable("file_objects", {
  /** Object key, e.g. `attachments/photo/<uuid>.jpg`. */
  key: text("key").primaryKey(),
  contentType: text("content_type").notNull(),
  /** Stored byte length (kept so size can be read without loading `data`). */
  size: integer("size").notNull(),
  data: bytea("data").notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
});

export const users = pgTable("users", {
  id: uuid("id").primaryKey().defaultRandom(),
  email: text("email").notNull().unique(),
  emailVerified: boolean("email_verified").default(false).notNull(),
  name: text("name"),
  username: text("username").notNull().unique(),
  displayName: text("display_name"),
  image: text("image"),
  bio: text("bio"),
  /** A short current-status line shown under a person's name on their profile. */
  status: text("status"),
  /** Free-text pronouns (e.g. "she/her"), shown as a badge by the name. */
  pronouns: text("pronouns"),
  /** A free-text location, e.g. "Helsinki, Finland". */
  location: text("location"),
  /** A public website / link. */
  website: text("website"),
  phone: text("phone"),
  firstName: text("first_name"),
  lastName: text("last_name"),
  birthday: text("birthday"),
  personalChannelId: uuid("personal_channel_id"),
  lastSeen: timestamp("last_seen", { withTimezone: true }),
  isOnline: boolean("is_online").default(false).notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
  accountStatus: text("account_status").default("active").notNull(),
  privacySettings: text("privacy_settings").default('{"lastSeen":"everyone","readReceipts":true,"onlineStatus":true}'),
}, (table) => ({
  emailIdx: uniqueIndex("users_email_idx").on(table.email),
  usernameIdx: uniqueIndex("users_username_idx").on(table.username),
}));

export const sessions = pgTable("sessions", {
  // Better Auth's drizzle adapter reports supportsUUIDs: true for provider "pg",
  // which makes it emit `default` for id and rely on the database to fill it.
  // A bare text PK has no server default, so the INSERT fails with 23502.
  // Supply the id in JS instead (same approach as accounts.id).
  id: text("id").primaryKey().$defaultFn(() => crypto.randomUUID()),
  expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
  token: text("token").notNull().unique(),
  createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
  ipAddress: text("ip_address"),
  userAgent: text("user_agent"),
  userId: uuid("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
}, (table) => ({
  userIdIdx: index("sessions_user_id_idx").on(table.userId),
}));

export const accounts = pgTable("accounts", {
  // See the "ID generation" note in lib/auth.ts. Because the drizzle adapter
  // reports supportsUUIDs for provider "pg", Better Auth emits `default` for id
  // instead of generating one, so every PK needs a server- or JS-side default.
  // This one did not, which broke registration right after the users insert.
  id: text("id").primaryKey().$defaultFn(() => crypto.randomUUID()),
  accountId: text("account_id").notNull(),
  providerId: text("provider_id").notNull(),
  userId: uuid("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
  accessToken: text("access_token"),
  refreshToken: text("refresh_token"),
  password: text("password"),
  // Required to match Better Auth core account model (the 4 extra columns we added earlier).
  idToken: text("id_token"),
  accessTokenExpiresAt: timestamp("access_token_expires_at", { withTimezone: true }),
  refreshTokenExpiresAt: timestamp("refresh_token_expires_at", { withTimezone: true }),
  scope: text("scope"),
  createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
}, (table) => ({
  userIdIdx: index("accounts_user_id_idx").on(table.userId),
}));

export const verifications = pgTable("verifications", {
  // Same supportsUUIDs/"default" issue as sessions.id — see note there.
  id: text("id").primaryKey().$defaultFn(() => crypto.randomUUID()),
  identifier: text("identifier").notNull(),
  value: text("value").notNull(),
  expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
});

export const chats = pgTable("chats", {
  id: uuid("id").primaryKey().defaultRandom(),
  type: text("type").default("direct").notNull(),
  name: text("name"),
  description: text("description"),
  image: text("image"),
  createdBy: uuid("created_by").references(() => users.id),
  /**
   * Group permissions. Both default to false, which is exactly today's
   * behaviour: everyone may post, and only moderators may reshape the room.
   *
   * `onlyAdminsPost` tightens posting to moderators; `allowMembersEdit`
   * loosens editing (name, photo, description, adding people) to ordinary
   * members. They are deliberately phrased in opposite directions so that
   * false/false is the current, safe status quo.
   */
  onlyAdminsPost: boolean("only_admins_post").default(false).notNull(),
  allowMembersEdit: boolean("allow_members_edit").default(false).notNull(),
  /**
   * Channels only. A public channel appears in the discovery directory and can
   * be joined by anyone; a private one is reachable by invite link alone.
   * Defaults to true, which is how every existing channel already behaves.
   */
  isPublic: boolean("is_public").default(true).notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
  lastMessageAt: timestamp("last_message_at", { withTimezone: true }),
}, (table) => ({
  lastMessageIdx: index("chats_last_message_idx").on(table.lastMessageAt),
}));

/**
 * Revocable invite links. A code grants membership of one group to whoever
 * follows it, subject to expiry and a use count, so a link that leaks can be
 * turned off without disturbing the group.
 */
export const chatInvites = pgTable("chat_invites", {
  id: uuid("id").primaryKey().defaultRandom(),
  chatId: uuid("chat_id").notNull().references(() => chats.id, { onDelete: "cascade" }),
  /** URL-safe opaque code; the secret half of the link. */
  code: text("code").notNull(),
  createdBy: uuid("created_by").notNull().references(() => users.id, { onDelete: "cascade" }),
  createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  /** Null = never expires. */
  expiresAt: timestamp("expires_at", { withTimezone: true }),
  /** Null = unlimited uses. */
  maxUses: integer("max_uses"),
  uses: integer("uses").default(0).notNull(),
  /** Set when a moderator revokes the link; revoked links never resolve. */
  revokedAt: timestamp("revoked_at", { withTimezone: true }),
}, (table) => ({
  codeUnique: uniqueIndex("chat_invites_code_idx").on(table.code),
  chatIdx: index("chat_invites_chat_idx").on(table.chatId),
}));

export const chatParticipants = pgTable("chat_participants", {
  id: uuid("id").primaryKey().defaultRandom(),
  chatId: uuid("chat_id").notNull().references(() => chats.id, { onDelete: "cascade" }),
  userId: uuid("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
  role: text("role").default("member").notNull(),
  joinedAt: timestamp("joined_at", { withTimezone: true }).defaultNow().notNull(),
  isMuted: boolean("is_muted").default(false),
  isPinned: boolean("is_pinned").default(false),
  /**
   * The user's position for this chat inside their pinned section, 1-based.
   * Null = not pinned. Kept explicit so pinned chats keep the order the user
   * drags them into, instead of re-sorting by recency on every poll.
   */
  pinnedOrder: integer("pinned_order"),
  isArchived: boolean("is_archived").default(false),
  /** Private folder label for this chat (null = inbox). */
  folder: text("folder"),
  lastReadAt: timestamp("last_read_at", { withTimezone: true }),
}, (table) => ({
  chatUserUnique: uniqueIndex("chat_participants_chat_user_idx").on(table.chatId, table.userId),
  // "Which chats is this user in?" — the unique index above leads with chat_id,
  // so it cannot serve a lookup by user. See migration 0008.
  userIdx: index("chat_participants_user_id_idx").on(table.userId),
  // Supports the total-unread badge, which walks every chat a user is in and
  // reads their read marker. See migration 0010.
  userReadIdx: index("chat_participants_user_read_idx").on(table.userId, table.lastReadAt),
}));

export const messages = pgTable("messages", {
  id: uuid("id").primaryKey().defaultRandom(),
  chatId: uuid("chat_id").notNull().references(() => chats.id, { onDelete: "cascade" }),
  senderId: uuid("sender_id").notNull().references(() => users.id, { onDelete: "cascade" }),
  content: text("content"),
  type: text("type").default("text").notNull(),
  replyToId: uuid("reply_to_id"),
  editedAt: timestamp("edited_at", { withTimezone: true }),
  deletedAt: timestamp("deleted_at", { withTimezone: true }),
  /** Set when the message is pinned to the top of its chat. */
  pinnedAt: timestamp("pinned_at", { withTimezone: true }),
  /**
   * Timed/self-destructing media (photos, videos, video messages).
   *
   * `timedSeconds` = how long the media stays viewable after it is opened.
   * `timedOpenedAt` is stamped by the server on the first RECIPIENT's open
   * (whoever opens first starts the clock for the whole chat); the sender's own
   * reads never stamp it, so looking at what you sent cannot burn the window
   * you gave away. Until `timedOpenedAt` is set the attachment bytes and the
   * caption are withheld from every reader but the sender; once the clock runs
   * out the row and its storage objects are removed by the server's expiry
   * sweep — expiry is never just a client-side hide. Null on ordinary messages.
   */
  timedSeconds: integer("timed_seconds"),
  timedOpenedAt: timestamp("timed_opened_at", { withTimezone: true }),
  /**
   * Set on a forwarded copy: who wrote the original. Nulled on user deletion
   * rather than cascading — the forward is the recipient's message and must not
   * vanish from their history because the original author left.
   */
  forwardedFrom: uuid("forwarded_from").references(() => users.id, { onDelete: "set null" }),
  /**
   * The original author's display name, snapshotted at forward time. Keeps the
   * "Forwarded from …" label readable after the account is gone.
   */
  forwardedFromName: text("forwarded_from_name"),
  /**
   * True when this row is a forwarded copy. Needed because the original
   * author's privacy scope can strip forwardedFrom/forwardedFromName, and
   * without a separate marker an unattributed forward would be
   * indistinguishable from an ordinary message — the recipient would be shown
   * someone else's words as if the sender had written them.
   */
  isForwarded: boolean("is_forwarded").default(false).notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
}, (table) => ({
  chatIdx: index("messages_chat_idx").on(table.chatId),
  createdAtIdx: index("messages_created_at_idx").on(table.createdAt),
  pinnedChatIdx: index("messages_pinned_chat_idx").on(table.chatId, table.pinnedAt),
  senderIdx: index("messages_sender_id_idx").on(table.senderId),
  // Unread counting: (chat, sender, created_at) over live messages only. The
  // partial WHERE lives in migration 0010 — drizzle's index builder does not
  // express partial indexes, so this declaration is the non-partial shadow of
  // it and drizzle-kit is not used to generate that migration.
  unreadIdx: index("messages_unread_idx").on(table.chatId, table.senderId, table.createdAt),
  // Matches the pagination keyset exactly: newest-first within a chat.
  chatCreatedIdIdx: index("messages_chat_created_id_idx").on(
    table.chatId,
    table.createdAt.desc(),
    table.id.desc()
  ),
}));

export const attachments = pgTable("attachments", {
  id: uuid("id").primaryKey().defaultRandom(),
  messageId: uuid("message_id").notNull().references(() => messages.id, { onDelete: "cascade" }),
  /** media | voice | video_message | document — mirrors the message's kind. */
  type: text("type").notNull(),
  /** Object-storage key. File bytes live in cloud/local storage, never here. */
  key: text("key"),
  /** Browser-loadable URL, resolved from `key` at upload time. */
  url: text("url").notNull(),
  filename: text("filename"),
  size: integer("size"),
  mimeType: text("mime_type"),
  /** Intrinsic image/video dimensions, when known. */
  width: integer("width"),
  height: integer("height"),
  /** Playback length in milliseconds for audio/video attachments. */
  duration: integer("duration"),
  createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
}, (table) => ({
  // Attachments are always fetched by their parent message(s).
  messageIdx: index("attachments_message_id_idx").on(table.messageId),
}));

/**
 * Who has seen a channel post.
 *
 * One row per (message, viewer). Channels are broadcasts, so the interesting
 * number is how many people saw a post — unlike a DM, where per-person read
 * receipts matter. The unique index makes recording a view idempotent, so the
 * client can report freely without inflating the count.
 */
export const messageViews = pgTable("message_views", {
  id: uuid("id").primaryKey().defaultRandom(),
  messageId: uuid("message_id").notNull().references(() => messages.id, { onDelete: "cascade" }),
  userId: uuid("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
  viewedAt: timestamp("viewed_at", { withTimezone: true }).defaultNow().notNull(),
}, (table) => ({
  unique: uniqueIndex("message_views_unique").on(table.messageId, table.userId),
  // Counting views for a page of messages.
  messageIdx: index("message_views_message_idx").on(table.messageId),
}));

export const reactions = pgTable("reactions", {
  id: uuid("id").primaryKey().defaultRandom(),
  messageId: uuid("message_id").notNull().references(() => messages.id, { onDelete: "cascade" }),
  userId: uuid("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
  emoji: text("emoji").notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
}, (table) => ({
  unique: uniqueIndex("reactions_unique").on(table.messageId, table.userId, table.emoji),
}));

export const readReceipts = pgTable("read_receipts", {
  id: uuid("id").primaryKey().defaultRandom(),
  messageId: uuid("message_id").notNull().references(() => messages.id, { onDelete: "cascade" }),
  userId: uuid("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
  deliveredAt: timestamp("delivered_at", { withTimezone: true }).defaultNow(),
  readAt: timestamp("read_at", { withTimezone: true }),
}, (table) => ({
  unique: uniqueIndex("read_receipts_unique").on(table.messageId, table.userId),
}));

export const userSettings = pgTable("user_settings", {
  id: uuid("id").primaryKey().defaultRandom(),
  userId: uuid("user_id").notNull().unique().references(() => users.id, { onDelete: "cascade" }),
  theme: text("theme").default("dark").notNull(),
  language: text("language").default("en").notNull(),
  notificationsEnabled: boolean("notifications_enabled").default(true),
  /** JSON blob of ChatPrefs (appearance, gestures, privacy extras). */
  prefs: text("prefs"),
  /** scrypt hash of the two-step password (`saltHex:hashHex`). Null = off. */
  twoStepHash: text("two_step_hash"),
  createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
});

export const blockedUsers = pgTable(
  "blocked_users",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    ownerUserId: uuid("owner_user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    blockedUserId: uuid("blocked_user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => ({
    ownerBlockedUnique: uniqueIndex("blocked_users_owner_blocked_idx").on(
      table.ownerUserId,
      table.blockedUserId
    ),
  })
);

/**
 * A saved contact. One row per (owner, contact) pair — this is the user's own
 * address book. Contacts are added by messaging someone, by searching for a
 * person and adding them, or by importing vCard/CSV files (only people already
 * on MatChat can be saved, since contacts reference real user accounts).
 *
 * Note: a contact row is NOT the same as the privacy "my contacts" rule — that
 * is derived from who you've *messaged* (areContacts). Saving someone here is
 * about your own quick-access list and is stored only for you.
 */
export const contacts = pgTable(
  "contacts",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    ownerUserId: uuid("owner_user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    contactUserId: uuid("contact_user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    /** A private display label the owner gives this contact (optional). */
    nickname: text("nickname"),
    /** A private note the owner keeps about this contact (optional). */
    note: text("note"),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => ({
    // A user can save the same person only once.
    ownerContactUnique: uniqueIndex("contacts_owner_contact_idx").on(
      table.ownerUserId,
      table.contactUserId
    ),
    ownerIdx: index("contacts_owner_idx").on(table.ownerUserId),
  })
);

/**
 * A historical sign-in event, shown on Settings → Security → Login history.
 * Unlike `sessions` (rows are deleted on sign-out / revocation), this row is
 * written when a fresh session is created and never auto-removed, so users can
 * review what devices/places have accessed their account.
 */
export const loginEvents = pgTable("login_events", {
  id: uuid("id").primaryKey().defaultRandom(),
  userId: uuid("user_id")
    .notNull()
    .references(() => users.id, { onDelete: "cascade" }),
  /** How the session was created: "password" | "register" | "otp" | etc. */
  method: text("method").default("password").notNull(),
  ipAddress: text("ip_address"),
  userAgent: text("user_agent"),
  createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
}, (table) => ({
  userIdx: index("login_events_user_idx").on(table.userId),
}));

/**
 * Shared rate-limit counters.
 *
 * The limiter used to keep its window in a per-process Map, which on serverless
 * gives every instance its own independent allowance and resets whenever an
 * instance is recycled. These rows put the counter in the one place all
 * instances already agree on. Each bucket is a fixed window: `windowStart` plus
 * a hit count, advanced by a single atomic upsert (the Neon HTTP driver has no
 * multi-statement transactions, so read-then-write would race).
 */
export const rateLimits = pgTable("rate_limits", {
  /** Bucket identity, e.g. "signin:account:a@b.com" or "send:<userId>". */
  key: text("key").primaryKey(),
  /** Start of the current window, epoch milliseconds. */
  windowStart: bigint("window_start", { mode: "number" }).notNull(),
  hits: integer("hits").default(0).notNull(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
}, (table) => ({
  updatedAtIdx: index("rate_limits_updated_at_idx").on(table.updatedAt),
}));

/**
 * Web Push endpoints — one row per browser a user has allowed notifications on.
 *
 * Keyed by `endpoint` (unique) rather than by user: a push service reissues the
 * same endpoint for the same browser profile, so if that browser signs in as
 * someone else the row must MOVE to the new owner rather than duplicate, or the
 * previous account's messages would keep arriving on it. See migration 0011.
 */
export const pushSubscriptions = pgTable("push_subscriptions", {
  id: uuid("id").primaryKey().defaultRandom(),
  userId: uuid("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
  /** Push service URL to POST the encrypted payload to. Globally unique. */
  endpoint: text("endpoint").notNull(),
  /** Client public key used to encrypt the payload for this device. */
  p256dh: text("p256dh").notNull(),
  /** Client auth secret, part of the same encryption handshake. */
  auth: text("auth").notNull(),
  /** Shown in a future "your devices" list; purely informational. */
  userAgent: text("user_agent"),
  createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  lastUsedAt: timestamp("last_used_at", { withTimezone: true }),
}, (table) => ({
  endpointUnique: uniqueIndex("push_subscriptions_endpoint_idx").on(table.endpoint),
  userIdx: index("push_subscriptions_user_idx").on(table.userId),
}));
