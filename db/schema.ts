import { sql } from "drizzle-orm";
import type { AnyPgColumn } from "drizzle-orm/pg-core/columns/common";
import { bigint, boolean, customType, index, integer, jsonb, pgTable, primaryKey, text, timestamp, uniqueIndex, uuid } from "drizzle-orm/pg-core";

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

/**
 * Running byte count per Vercel Blob store, so an upload can be routed to a
 * store that still has room BEFORE the bytes move (see lib/blob-usage.ts).
 *
 * Vercel exposes no "how full is this store" call that is cheap enough to make
 * per upload, so the app keeps its own ledger: +size on every write it makes,
 * −size on every delete, and a nightly `list()` reconciliation that replaces
 * the estimate with the truth. One row per store, keyed "pool#index"
 * ("photos#1", "songs#2"). Purely advisory — a missing or stale row never
 * blocks an upload, it only makes the routing less clever.
 */
export const blobStoreUsage = pgTable("blob_store_usage", {
  /** "pool#index", e.g. "primary#1", "videos#2" (lib/blob-stores.ts storeId). */
  store: text("store").primaryKey(),
  /** Bytes believed to be stored right now. */
  bytes: bigint("bytes", { mode: "number" }).default(0).notNull(),
  /** Objects believed to be stored right now. */
  objects: integer("objects").default(0).notNull(),
  /** Set when the store refused a write for lack of room; cleared by reconciliation. */
  fullAt: timestamp("full_at", { withTimezone: true }),
  /** Last time bytes/objects were recomputed from the store itself. */
  reconciledAt: timestamp("reconciled_at", { withTimezone: true }),
  updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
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
  /**
   * Platform role — "member" | "curator" | "admin" | "owner" — and NOT the same
   * thing as chat_participants.role, which is a group's owner/admin for one
   * chat. Two kinds of authority in one column is how "chat admin" turns into
   * "site admin" the first time someone reuses a helper.
   *
   * THE LADDER, and what each rung can do, is declared once in
   * lib/permissions.ts (ROLE_CAPS). Nothing here or in a route is allowed to
   * hardcode "role === 'admin'": a capability check ("can this account write the
   * music catalog?") keeps meaning the same thing when a rung is inserted, and
   * it is the reason a music curator cannot acquire moderation by accident.
   *
   *   • owner   — the deployment's operator. Every capability, and the only role
   *               that can grant or revoke roles. Also the only account that
   *               carries the public "official" tick (see lib/permissions.ts
   *               for why the tick stops at owner).
   *   • admin   — everything except the power to hand out power.
   *   • curator — the music library only.
   *   • member  — everyone else.
   *
   * WHY A COLUMN RATHER THAN AN ALLOWLIST IN AN ENV VAR: the reports queue needs
   * an actor, a disposition has to be attributable to an account (the row stores
   * `resolved_by`), and an env-var list of emails cannot be audited after the
   * person leaves — nor revoked without a redeploy.
   *
   * HOW IT IS WRITTEN, which is the part that used to be "never, from inside the
   * app" and is now a rule with three doors and no fourth:
   *   1. `setPlatformRole` (lib/permissions.ts) — the ONLY function that may
   *      write this column, called by exactly two callers:
   *   2. the owner-only grant route (app/api/admin/roles), which re-reads the
   *      GRANTOR's role from the database, refuses self-edits, refuses to demote
   *      the last owner, and writes a `platform_grants` row per flip;
   *   3. the operator bootstrap (lib/bootstrap-owner.ts), which applies
   *      MATCHAT_OWNER_USERNAMES at boot so the first owner can exist at all
   *      without shell access to the database. It promotes, never demotes.
   * What is still forbidden, and asserted by verify.ts §43: any other write path,
   * and any role key in the profile PATCH / registration payload. The ladder is
   * only worth having if self-promotion stays impossible.
   */
  platformRole: text("platform_role").default("member").notNull(),
  /**
   * Public staff alias — the name a staff account is credited under on the
   * things they add to the shared music catalog ("Added by …" under a song,
   * "by …" on a playlist). Optional: without one, a staff member's display
   * name is used; an EX-staff member with no nickname is credited neutrally
   * as "MatChat staff" rather than by a real name they can no longer manage.
   *
   * Written ONLY through setStaffNickname (lib/permissions.ts): the owner may
   * set or clear anyone's, a staff member may set their own, and nobody else
   * writes it — the same shape of rule the platform_role column follows, for
   * the same reason (it is a public label of authority, so it must not be
   * self-assignable by arbitrary accounts). Case-insensitively unique, so two
   * curators can never be credited identically.
   */
  staffNickname: text("staff_nickname"),

  /** A short current-status line shown under a person's name on their profile. */
  status: text("status"),
  /** Optional emoji paired with the custom status thought bubble. */
  statusEmoji: text("status_emoji"),
  /** Optional expiry timestamp after which custom status & emoji auto-clear. */
  statusExpiresAt: timestamp("status_expires_at", { withTimezone: true }),
  /** User-selected Discord presence mode: "online" | "idle" | "dnd" | "invisible". */
  presenceStatus: text("presence_status").default("online").notNull(),
  /** Uploaded or remote profile banner image URL. */
  bannerImage: text("banner_image"),
  /** Custom hex banner color (#RRGGBB) when no banner image is set. */
  bannerColor: text("banner_color"),
  /** Primary hex color (#RRGGBB) for two-tone Discord-style profile card theming. */
  themePrimary: text("theme_primary"),
  /** Accent hex color (#RRGGBB) for two-tone Discord-style profile card theming. */
  themeAccent: text("theme_accent"),
  /** Selected Discord-style avatar decoration/ring identifier. */
  avatarDecoration: text("avatar_decoration"),
  /** Extended profile customization JSON (patterns, fonts, shapes, looks, showcase, privacy, highlights, etc.). */
  profileStyle: jsonb("profile_style"),
  /** Optional Telegram-Premium-style animated/custom emoji badge beside display name. */
  emojiStatus: text("emoji_status"),
  /** Pinned song showcase ("Profile Anthem") displayed on the user's Discord profile. */
  anthemTrack: jsonb("anthem_track"),
  /** Optional featured public/user playlist pinned on the user's Discord profile. */
  pinnedPlaylistId: uuid("pinned_playlist_id"),
  /** Opt-in live solo/party listening state for one-click profile "Listen Along". */
  activeListening: jsonb("active_listening"),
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
  /**
   * Nicknames are unique case-insensitively ("DJ Lina" and "dj lina" are the
   * same credit), expressed as a functional index because that is the only form
   * Postgres unique constraint that folds case. NULLs — the overwhelming
   * majority of accounts — never collide.
   */
  staffNicknameIdx: uniqueIndex("users_staff_nickname_lower_idx").on(sql`lower(${table.staffNickname})`),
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
  /**
   * The one index that makes "drop expired sessions" a seek instead of a scan of
   * every session this deployment has ever issued. Better Auth still decides
   * whether a session is valid by reading `expires_at`; this exists so the hourly
   * prune of a table that grows with every login does not get slower forever.
   */
  expiryIdx: index("sessions_expires_at_idx").on(table.expiresAt),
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

/**
 * Single-use, expiring tokens: password resets and email-verification links.
 *
 * `updatedAt` is not decoration — Better Auth's drizzle adapter refuses to
 * write a verification without it ("The field \"updatedAt\" does not exist in
 * the \"verification\" Drizzle schema"), which is what a password reset does the
 * moment the link is clicked. That error was silent until `npm run verify:auth`
 * started exercising the real flow, so the column belongs here even though
 * nothing in MatChat reads it.
 *
 * The index on `identifier` exists because Better Auth looks tokens up by
 * `(identifier, value)` and because expiry sweeps would otherwise sequential
 * scan the table on a schedule.
 */
export const verifications = pgTable("verifications", {
  // Same supportsUUIDs/"default" issue as sessions.id — see note there.
  id: text("id").primaryKey().$defaultFn(() => crypto.randomUUID()),
  identifier: text("identifier").notNull(),
  value: text("value").notNull(),
  expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
}, (table) => ({
  identifierIdx: index("verifications_identifier_idx").on(table.identifier),
  expiryIdx: index("verifications_expires_at_idx").on(table.expiresAt),
}));

/**
 * WebAuthn passkeys, written by the @better-auth/passkey plugin (see
 * docs/PASSKEYS.md). Field names follow the plugin's model exactly — the
 * drizzle adapter maps model fields to table columns by property name, so a
 * renamed column here is a passkey the plugin can no longer read.
 *
 * `credential_id` is what the browser sends back on sign-in (base64url of the
 * credential's raw id), so it carries an index: a sign-in with a passkey is
 * one lookup by that id, not a scan of every passkey the account owns.
 */
export const passkeys = pgTable("passkey", {
  // Plugin models get no generated id from Better Auth (same pg-adapter
  // supportsUUIDs logic as sessions.id — see the note in lib/auth.ts), so the
  // PK is supplied in JS like accounts/sessions/verifications.
  id: text("id").primaryKey().$defaultFn(() => crypto.randomUUID()),
  name: text("name"),
  publicKey: text("public_key").notNull(),
  userId: uuid("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
  credentialID: text("credential_id").notNull(),
  counter: integer("counter").notNull(),
  deviceType: text("device_type").notNull(),
  backedUp: boolean("backed_up").notNull(),
  transports: text("transports"),
  createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  aaguid: text("aaguid"),
}, (table) => ({
  userIdIdx: index("passkey_user_id_idx").on(table.userId),
  credentialIdx: index("passkey_credential_id_idx").on(table.credentialID),
}));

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
  /** Optional per-member message cooldown in seconds (0 = disabled). */
  slowmodeSeconds: integer("slowmode_seconds").default(0).notNull(),
  /** Optional auto-moderation blocked keyword list for group moderation. */
  automodWords: jsonb("automod_words").$type<string[]>().default([]).notNull(),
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
  /**
   * One Saved Messages chat per user, enforced at the database level. The
   * partial WHERE lives in migration 0029 — drizzle's index builder does not
   * express partial indexes, so this declaration is the non-partial shadow of
   * it (same name, same column) and drizzle-kit is not used to generate that
   * migration. `ensureSavedChat` relies on it to make two racing creations of
   * the same user's saved chat collapse into one.
   */
  savedOwnerIdx: index("saved_chats_owner_idx").on(table.createdBy),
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
  /**
   * Snooze (7.11): muted only until this instant.
   *
   * `isMuted` stays the source of truth for "is this chat quiet right now", and
   * this column is what un-quiets it. The cleanup job clears both when the time
   * passes, so a snooze survives a closed tab, another device and a deploy —
   * which is the whole difference between a snooze and a timer in one component.
   */
  mutedUntil: timestamp("muted_until", { withTimezone: true }),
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
  // The snooze sweep (7.11) asks "which mutes have expired?" every cleanup pass.
  // Partial, because the answer is a vanishingly small share of the table and
  // the whole point is that scanning every participant row cannot happen once a
  // schedule touches this. Leading column is `muted_until` so the range under
  // `is_muted = true` is read straight from the index.
  snoozeIdx: index("chat_participants_snooze_idx")
    .on(table.mutedUntil)
    .where(sql`is_muted = true and muted_until is not null`),
}));

export const messages = pgTable("messages", {
  id: uuid("id").primaryKey().defaultRandom(),
  chatId: uuid("chat_id").notNull().references(() => chats.id, { onDelete: "cascade" }),
  senderId: uuid("sender_id").notNull().references(() => users.id, { onDelete: "cascade" }),
  content: text("content"),
  type: text("type").default("text").notNull(),
  /** Optional group sub-channel/topic id (null = #general / main feed). */
  topicId: uuid("topic_id"),
  replyToId: uuid("reply_to_id"),
  /**
   * Set when this row is a reply INSIDE a thread; the value is the thread's root.
   *
   * Threads are flat here on purpose. Nested replies would need a reader to follow
   * a chain of parents to reconstruct one conversation, and the "how deep did this
   * argument go" query would stop being an index seek. So a reply written inside a
   * thread is attached to the root, and quoting a specific reply within the thread
   * stays what `replyToId` is for — the two are different facts and are stored
   * separately rather than overloaded onto one column.
   *
   * `SET NULL` on delete, not a cascade: hard-deleting the root — an expired
   * self-destructing photo, a pruned service notice, a deleted account's message
   * going out through a cascade — must not take other people's replies with it, and
   * it must not strand them either. With the link cleared they become ordinary
   * messages in the chat, where they can still be read. The database enforces that
   * for every path, including the ones nobody writes an UPDATE into, which is the
   * reason this is a constraint rather than a rule the data layer agrees to follow.
   *
   * The `AnyPgColumn` annotation is what lets a table reference itself here: with a
   * bare `() => messages.id` the inferred type of `messages` cycles through its own
   * column list, and the file stops typechecking.
   */
  parentMessageId: uuid("parent_message_id").references(
    (): AnyPgColumn => messages.id,
    { onDelete: "set null" }
  ),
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
  /**
   * Client-generated idempotency key for ONE send attempt (a uuid the composer
   * invents and keeps on the optimistic row).
   *
   * WHY THIS EXISTS — a failed POST is not a message that was not sent. On a
   * flaky connection the request usually reaches the server and the *response*
   * is what dies, so "tap to retry" would create a second copy, and the next
   * poll would show the user their message twice: once as their failed bubble,
   * once as the delivered row. The key makes both impossible — a repeat of the
   * same key returns the row that already exists.
   *
   * It is a claim about the sender's own attempt, so it is scoped to
   * (chat, sender, key) rather than being globally unique, and it carries no
   * meaning to anyone else: reads strip it for everyone but the sender.
   */
  clientKey: text("client_key"),
  /**
   * Structured payload for message kinds that are not files: a location pin
   * (`{ lat, lon, label }`). Validated per message type at the route — never
   * read as a bag of arbitrary JSON — and deliberately NOT used for polls,
   * which have their own tables because votes are written by many users and
   * would be a read-modify-write race inside one row.
   *
   * WHY A COLUMN RATHER THAN A TABLE: the value travels with the message on
   * every read path, is never queried by itself, and has exactly one row per
   * message. A side table would add a join to the hottest query in the app
   * (the thread page) to store a dozen bytes.
   */
  metadata: jsonb("metadata").$type<Record<string, unknown> | null>(),
  createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
}, (table) => ({
  // Idempotent send lookup, and the thing that makes a racing retry a conflict
  // instead of a duplicate. NULLs are exempt in Postgres, so the many messages
  // with no key (service messages, forwards, anything written server-side)
  // never collide here.
  clientKeyIdx: uniqueIndex("messages_client_key_idx").on(table.chatId, table.senderId, table.clientKey),
  chatIdx: index("messages_chat_idx").on(table.chatId),
  createdAtIdx: index("messages_created_at_idx").on(table.createdAt),
  pinnedChatIdx: index("messages_pinned_chat_idx").on(table.chatId, table.pinnedAt),
  senderIdx: index("messages_sender_id_idx").on(table.senderId),
  // Unread counting: (chat, sender, created_at) over live messages only. The
  // partial WHERE lives in migration 0010 — drizzle's index builder does not
  // express partial indexes, so this declaration is the non-partial shadow of
  // it and drizzle-kit is not used to generate that migration.
  /**
   * The thread reader: "the replies to this root, in order". Leading on the parent
   * is also what makes the FK check and the `parent_message_id is null` filter on
   * the main line cheap.
   */
  threadIdx: index("messages_thread_idx").on(
    table.parentMessageId,
    table.createdAt.desc(),
    table.id.desc()
  ),
  unreadIdx: index("messages_unread_idx").on(table.chatId, table.senderId, table.createdAt),
  // Matches the pagination keyset exactly: newest-first within a chat.
  chatCreatedIdIdx: index("messages_chat_created_id_idx").on(
    table.chatId,
    table.createdAt.desc(),
    table.id.desc()
  ),
  chatTopicIdx: index("messages_chat_topic_idx").on(
    table.chatId,
    table.topicId,
    table.createdAt.desc()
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
  /**
   * Generated thumbnail URL (DESIGN_BACKLOG 6.5) — a bounded WebP derived at
   * upload time from the original. Rows load THIS instead of the original so
   * scrolling a chat no longer downloads full-size media; the viewer alone
   * touches the original. Null on legacy rows and non-images: render falls
   * back to `url`.
   */
  thumbUrl: text("thumb_url"),
  /**
   * `#rrggbb` dominant colour of the image, sampled when the thumbnail is
   * derived. Paints as the row's placeholder background — colour before even
   * the thumb arrives. Cosmetic; null renders the neutral skeleton.
   */
  dominantColor: text("dominant_color"),
  /** Playback length in milliseconds for audio/video attachments. */
  duration: integer("duration"),
  /**
   * End-to-end encryption marker for a secret chat's attachment: base64 of the
   * 12-byte AES-GCM nonce this file was sealed with. Null means the bytes are
   * stored in the clear, which for a secret chat is refused at the send route
   * rather than merely discouraged (see lib/secret-attachment.ts).
   *
   * Deliberately server-VISIBLE: the server cannot read the ciphertext, so the
   * marker is the only evidence it has that a file was encrypted before upload,
   * and it is what lets the route reject a plaintext-shaped secret attachment.
   */
  encIv: text("enc_iv"),
  /** Stored ciphertext length in bytes, GCM tag included. Paired with encIv. */
  encLen: integer("enc_len"),
  /**
   * Where this file's key came from: the sender's ratchet epoch and its position
   * in that chain. Files are sealed with a one-per-item key like messages are,
   * so one leaked key opens one file rather than every file in the chat — but the
   * chain only walks forward, so the position has to be stored or the recipient
   * has no way to find the key again.
   *
   * Null on a version-1 marker: a file sealed before the chain existed, under the
   * chat's long-lived session key. Those still open; nothing new writes one.
   */
  encEpoch: text("enc_epoch"),
  /** Position in `encEpoch`'s chain. Paired with it; null for a legacy marker. */
  encN: integer("enc_n"),
  createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
}, (table) => ({
  // Attachments are always fetched by their parent message(s).
  messageIdx: index("attachments_message_id_idx").on(table.messageId),
  /**
   * …and by their object key, which is a different access path entirely and the
   * hot one: /api/files resolves key → message → chat → participant on EVERY
   * authorized media request, and the cleanup job asks the same question for
   * whole batches of keys. Without this index each of those is a full scan of a
   * table that only ever grows — one attachment row per photo, per voice note, per
   * clip, forever. `key` is nullable (legacy rows had URLs only), and a btree
   * handles that fine; a partial index on `key is not null` would be smaller, and
   * is the thing to try first if this one ever shows up in pg_stat_user_indexes
   * as unused.
   */
  keyIdx: index("attachments_key_idx").on(table.key),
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
  /** True when placed as a free Discord-style burst Super Reaction. */
  isSuper: boolean("is_super").default(false).notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
}, (table) => ({
  unique: uniqueIndex("reactions_unique").on(table.messageId, table.userId, table.emoji),
}));

/**
 * Read marks for the Activity panel (DESIGN_BACKLOG 5.3).
 *
 * The feed itself is DERIVED at read time from replies, reactions, mentions and
 * joins — the sources of truth are the message and membership tables, and an
 * event that predates this panel is still in the feed. What needs its own
 * store is the one thing that has no other home: whether THIS user has seen an
 * item. `itemKey` is the derived item's stable identity ("reply:<messageId>",
 * "reaction:<messageId>:<emoji>:<actorId>", "mention:<messageId>:<actorId>",
 * "join:<chatId>:<userId>:<joinedAt>"), so re-deriving the feed never
 * resurrects a read item.
 */
export const activityReads = pgTable("activity_reads", {
  userId: uuid("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
  /** Stable identity of one derived feed item — see the table note. */
  itemKey: text("item_key").notNull(),
  readAt: timestamp("read_at", { withTimezone: true }).defaultNow().notNull(),
}, (table) => ({
  pk: primaryKey({ columns: [table.userId, table.itemKey] }),
  /** The unread check: one user's marks, keyed. The PK prefix serves it. */
  userKeyIdx: index("activity_reads_user_idx").on(table.userId),
}));

/**
 * Edit history for text messages.
 *
 * Each edit records the version it *replaced*: the first edit snapshots the
 * original text, the second snapshots the first edit, and so on, while
 * `messages.content` always holds the current version. That keeps the hottest
 * read (the thread page) free of a join, and it makes "restore an old version"
 * the same operation as editing — restoring also records the version it
 * displaced, so no text is ever overwritten without being remembered first.
 *
 * Only the sender edits (the edit path enforces that), so in practice every
 * row's `editorId` equals the message's sender; it is still stored, so the
 * history stays honest if editing ever broadens, and the join can name the
 * editor without trusting the message row.
 *
 * Deleted with the message (cascade): the history of a deleted message dies
 * with it, because deleted is deleted.
 */
export const messageEdits = pgTable("message_edits", {
  id: uuid("id").primaryKey().defaultRandom(),
  messageId: uuid("message_id")
    .notNull()
    .references(() => messages.id, { onDelete: "cascade" }),
  editorId: uuid("editor_id")
    .notNull()
    .references(() => users.id, { onDelete: "cascade" }),
  /** The text this edit replaced — the version that came immediately before it. */
  content: text("content").notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
}, (table) => ({
  /** History is read newest-first for one message. */
  messageIdx: index("message_edits_message_idx").on(table.messageId, table.createdAt),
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
  /**
   * Quiet hours: `{ start: "23:30", end: "07:00", timeZone: "Europe/Helsinki" }`.
   *
   * This is a SERVER-side policy, not a client preference, which is why it is a
   * column and not part of the `prefs` blob: what it suppresses is a push
   * notification, and a preference the client could rewrite to stay awake would
   * be enforced by the party it is meant to silence. Minutes are local to
   * `timeZone` so a trip does not move the window, and `end` < `start` means the
   * window crosses midnight (the ordinary case for sleeping).
   */
  quietHours: jsonb("quiet_hours"),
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
  /** Retention pruning walks this table by time, not by user (see lib/jobs.ts). */
  createdAtIdx: index("login_events_created_at_idx").on(table.createdAt),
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

/* ═══════════════════════════════════════════════════════════════════════════
 * Hardening-era tables (multi-instance realtime, direct uploads, scheduled
 * cleanup). Each exists because a specific failure mode could not be fixed with
 * the tables above; the comment says which.
 * ═══════════════════════════════════════════════════════════════════════════ */

/**
 * Durable, ordered per-chat events — the transport the realtime layer replays
 * from after a reconnect.
 *
 * WHY THIS EXISTS
 * The in-process bus (lib/realtime.ts) delivers a frame to whoever happens to
 * be connected at that moment. On a serverless/multi-instance deployment that
 * means: an event published on instance A never reaches a client streamed by
 * instance B, and an event published while a client was disconnected is gone
 * forever. The client's only recourse was the polling fallback, which recovers
 * *content* but not ordering and burns a query per chat.
 *
 * So an event is written to Postgres first and the bus becomes what it should
 * be: a low-latency hint. The `id` is a monotonic bigserial — the sequence number
 * a client stores as `lastKnownEventId` and resumes from. Gaps are then
 * detectable and repairable with one query instead of a full refetch.
 *
 * Retention is bounded by the cleanup job (delete after CHAT_EVENT_RETENTION);
 * the table is append-only and never updated, so it stays cheap to index and to
 * prune.
 */
export const chatEvents = pgTable("chat_events", {
  /** Global monotonic sequence. Not per-chat: one number orders everything. */
  id: bigint("id", { mode: "number" }).primaryKey().generatedByDefaultAsIdentity(),
  chatId: uuid("chat_id")
    .notNull()
    .references(() => chats.id, { onDelete: "cascade" }),
  /** message | message-update | message-delete | chat | typing | presence. */
  type: text("type").notNull(),
  /** Frame payload as the client receives it. Never contains credentials. */
  payload: jsonb("payload").notNull(),
  /** Wall clock, for retention and for "am I looking at a stale replay" hints. */
  createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
}, (table) => ({
  /** The resume query: events for my chats after a cursor, in id order. */
  chatIdIdx: index("chat_events_chat_id_id_idx").on(table.chatId, table.id),
  createdAtIdx: index("chat_events_created_at_idx").on(table.createdAt),
}));

/**
 * A claim on storage, opened before the bytes move.
 *
 * WHY THIS EXISTS
 * A direct-to-storage upload means the server authorises a write it cannot see.
 * Without a record of what was authorised, "the object exists" tells you nothing
 * about whether it is allowed, who owns it, or whether anything refers to it —
 * which is how an upload endpoint becomes a free hard drive and how orphaned
 * objects accumulate forever.
 *
 * The row therefore carries the *contract*: owner, destination chat, expected
 * size ceiling, and the resulting status. A client may only finish an upload it
 * started (userId) into a chat it belongs to (chatId is authorised at intent
 * time, not at completion time), and only objects with a `completed` intent can
 * be attached to a message. `pending` rows that never completed are exactly the
 * orphans the cleanup job deletes.
 */
export const uploadIntents = pgTable("upload_intents", {
  id: uuid("id").primaryKey().defaultRandom(),
  userId: uuid("user_id")
    .notNull()
    .references(() => users.id, { onDelete: "cascade" }),
  /**
   * The chat the file is destined for. Nullable because an avatar upload has no
   * chat; a null here is what `attachments` must never reference (enforced in
   * lib/uploads.ts, since a chat-less object key cannot be access-checked).
   */
  chatId: uuid("chat_id").references(() => chats.id, { onDelete: "cascade" }),
  /** attachments/... or avatars/... — the storage key the bytes land under. */
  objectKey: text("object_key").notNull().unique(),
  /** Server-declared ceiling for this intent, bytes. */
  maxSize: bigint("max_size", { mode: "number" }).notNull(),
  /** Content type the server will accept; sniffing still has to agree with it. */
  expectedType: text("expected_type"),
  /**
   * pending → completed (bytes verified) → attached (an attachment row points at
   * it). `failed`/`expired` are terminal and eligible for object deletion.
   */
  status: text("status").default("pending").notNull(),
  /** Real byte length after the transfer — the only size the app trusts. */
  actualSize: bigint("actual_size", { mode: "number" }),
  /** Real content type after sniffing the stored bytes. */
  detectedType: text("detected_type"),
  /**
   * `#rrggbb` dominant colour computed when the thumbnail variant was derived
   * (DESIGN_BACKLOG 6.5). Stored on the intent so a retried completion is a
   * pure row read — an idempotent ack, not a re-measure of the bytes.
   */
  dominantColor: text("dominant_color"),
  /** Which store the bytes went to, so completion reads from the same place. */
  storage: text("storage").default("blob").notNull(),
  /** Set when an attachment row consumes it; orphans keep `attachedAt` null. */
  attachedAt: timestamp("attached_at", { withTimezone: true }),
  /** Past this, the cleanup job may delete the object and the row. */
  expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
}, (table) => ({
  /** Completion path: look up one intent of one user. */
  userIdx: index("upload_intents_user_idx").on(table.userId, table.createdAt),
  /** Cleanup path: find expired unfinished rows without a full scan. */
  expiryIdx: index("upload_intents_expires_at_idx").on(table.status, table.expiresAt),
}));

/**
 * One row per scheduled job, used as both a lock and the audit trail.
 *
 * WHY THIS EXISTS
 * On a platform with no cron guarantees (and where a Vercel cron can overlap a
 * still-running invocation), two sweeps running at once can double-delete or
 * fight over the same rows. `lockedUntil` is claimed with a single conditional
 * UPDATE — the Neon HTTP driver has no transactions, so the compare-and-set has
 * to be one statement. `lastError` is kept so an operator can see *why* the
 * nightly prune stopped working without reproducing it locally.
 */
export const jobRuns = pgTable("job_runs", {
  name: text("name").primaryKey(),
  /** Held exclusively until this moment by whichever instance claimed it. */
  lockedUntil: timestamp("locked_until", { withTimezone: true }),
  /** Which instance holds it — for diagnosing a job that never releases. */
  lockedBy: text("locked_by"),
  lastStartedAt: timestamp("last_started_at", { withTimezone: true }),
  lastFinishedAt: timestamp("last_finished_at", { withTimezone: true }),
  /** Rows affected by the last successful run, as JSON (small, no payloads). */
  lastResult: text("last_result"),
  lastError: text("last_error"),
  /** Consecutive failures; a monitor alert should read this, not the log. */
  consecutiveFailures: integer("consecutive_failures").default(0).notNull(),
  totalRuns: integer("total_runs").default(0).notNull(),
});

/**
 * Cache for link unfurling.
 *
 * WHY THIS EXISTS
 * Fetching a preview means asking the server to retrieve a URL a user typed.
 * Doing that on every render is slow, and — far more importantly — it turns
 * every message with a link into a repeated outbound request: the cache is what
 * bounds that to once per URL per TTL, next to the SSRF guard in lib/link-preview.ts.
 */
export const linkPreviews = pgTable("link_previews", {
  /** sha256(normalizedUrl) — keys are not user-visible and cannot collide with a path. */
  urlHash: text("url_hash").primaryKey(),
  /** The URL the preview describes, kept for display and for cache-busting audits. */
  url: text("url").notNull(),
  title: text("title"),
  description: text("description"),
  /** Absolute URL of the site's own image, already validated on read. */
  imageUrl: text("image_url"),
  siteName: text("site_name"),
  /** favicon/og:image etc. — the label shown under the preview. */
  label: text("label"),
  /** Fetch outcome so a dead host is not retried at line rate. */
  status: text("status").default("ok").notNull(),
  hitCount: integer("hit_count").default(1).notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
}, (table) => ({
  /** The prune query deletes by recency, and the client lists by URL. */
  updatedIdx: index("link_previews_updated_at_idx").on(table.updatedAt),
}));

/**
 * One-time recovery codes for two-step verification.
 *
 * WHY THESE EXIST — without them, the second factor has a cliff: lose the
 * passcode and the only way out is support. That is both a support burden and a
 * quiet security downgrade, because the tempting fix is a backdoor. Ten codes,
 * shown once at setup, each usable exactly once, is the standard answer.
 *
 * A code is hashed like the passcode itself (scrypt, `saltHex:hashHex`) so a
 * database leak cannot be replayed against the app, and the unique index on the
 * hash is what makes redemption a single lookup that cannot be ambiguous.
 * `usedAt` is set rather than the row deleted: "the code you tried was already
 * used" is a different, and more useful, answer than "that code is invalid" —
 * and it is the audit trail for a passcode reset.
 */
export const twoStepRecoveryCodes = pgTable(
  "two_step_recovery_codes",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    codeHash: text("code_hash").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
    usedAt: timestamp("used_at", { withTimezone: true }),
  },
  (table) => ({
    /** Redemption looks a code up by hash, with no user id supplied. */
    hashIdx: uniqueIndex("two_step_recovery_codes_hash_idx").on(table.codeHash),
    /** "How many codes do I have left", and the setup flow's replace-all. */
    ownerIdx: index("two_step_recovery_codes_owner_idx").on(table.userId, table.usedAt),
  })
);

/**
 * A previously verified Bale or Telegram DM destination for account recovery.
 * The bot platform's opaque chat/user identifiers are scoped by provider and
 * never treated as an app username or login credential.
 */
export const recoveryBotLinks = pgTable(
  "recovery_bot_links",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    userId: uuid("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
    provider: text("provider").notNull(),
    chatId: text("chat_id").notNull(),
    providerUserId: text("provider_user_id").notNull(),
    username: text("username"),
    linkedAt: timestamp("linked_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => ({
    userProviderIdx: uniqueIndex("recovery_bot_links_user_provider_idx").on(table.userId, table.provider),
    providerChatIdx: uniqueIndex("recovery_bot_links_provider_chat_idx").on(table.provider, table.chatId),
  })
);

/** Short-lived, single-use pairing challenges; only a keyed digest is stored. */
export const recoveryBotLinkChallenges = pgTable(
  "recovery_bot_link_challenges",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    userId: uuid("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
    provider: text("provider").notNull(),
    codeHash: text("code_hash").notNull(),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    usedAt: timestamp("used_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => ({
    codeHashIdx: uniqueIndex("recovery_bot_link_challenges_code_hash_idx").on(table.codeHash),
    expiryIdx: index("recovery_bot_link_challenges_expiry_idx").on(table.expiresAt),
  })
);

/** Direct-call signalling history. A joined room does not prove media was audible. */
export const directCallHistory = pgTable("direct_call_history", {
  id: uuid("id").primaryKey().defaultRandom(),
  chatId: uuid("chat_id").notNull().references(() => chats.id, { onDelete: "cascade" }),
  callerId: uuid("caller_id").notNull().references(() => users.id, { onDelete: "cascade" }),
  recipientId: uuid("recipient_id").notNull().references(() => users.id, { onDelete: "cascade" }),
  signalId: bigint("signal_id", { mode: "number" }).notNull(),
  withVideo: boolean("with_video").default(false).notNull(),
  startedAt: timestamp("started_at", { withTimezone: true }).defaultNow().notNull(),
  answeredAt: timestamp("answered_at", { withTimezone: true }),
  declinedAt: timestamp("declined_at", { withTimezone: true }),
  endedAt: timestamp("ended_at", { withTimezone: true }),
}, (table) => ({
  signalIdx: uniqueIndex("direct_call_history_signal_idx").on(table.signalId),
  chatIdx: index("direct_call_history_chat_idx").on(table.chatId, table.startedAt),
  recipientIdx: index("direct_call_history_recipient_idx").on(table.recipientId, table.startedAt),
}));

/** Private reminder metadata; message contents are never copied here. */
export const messageReminders = pgTable("message_reminders", {
  id: uuid("id").primaryKey().defaultRandom(),
  userId: uuid("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
  messageId: uuid("message_id").notNull().references(() => messages.id, { onDelete: "cascade" }),
  chatId: uuid("chat_id").notNull().references(() => chats.id, { onDelete: "cascade" }),
  remindAt: timestamp("remind_at", { withTimezone: true }).notNull(),
  notifiedAt: timestamp("notified_at", { withTimezone: true }),
  createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
}, (table) => ({
  dueIdx: index("message_reminders_due_idx").on(table.notifiedAt, table.remindAt),
  userIdx: index("message_reminders_user_idx").on(table.userId, table.remindAt),
}));

/**
 * A poll attached to one message.
 *
 * The question and its options live here rather than in `messages.metadata`
 * because voting is a write from every participant, and a JSON column would
 * make two simultaneous votes a lost update. The message row is what makes the
 * poll visible in the thread, gets deleted with it (cascade), and carries the
 * notification; this row is what makes the votes real.
 */
export const polls = pgTable(
  "polls",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    messageId: uuid("message_id")
      .notNull()
      .references(() => messages.id, { onDelete: "cascade" }),
    question: text("question").notNull(),
    /** [{ id: 0..n, label: string }] — order is the id, so a ballot is one integer. */
    options: jsonb("options").notNull(),
    allowMultiple: boolean("allow_multiple").default(false).notNull(),
    /** Anonymous to chat members, not to the server that stores ballots. */
    anonymous: boolean("anonymous").default(false).notNull(),
    closesAt: timestamp("closes_at", { withTimezone: true }),
    /** The creator may close it early; a closed poll is read-only for everyone. */
    closedAt: timestamp("closed_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => ({
    /** One poll per message, and the thread page resolves polls by message id. */
    messageIdx: uniqueIndex("polls_message_idx").on(table.messageId),
  })
);

/**
 * One ballot line. Unique on (poll, user, option) so multi-select polls can
 * allow two choices while a double tap on the same box is impossible — and so
 * retracting is a delete of exactly the row that matches, never a count guess.
 */
export const pollVotes = pgTable(
  "poll_votes",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    pollId: uuid("poll_id")
      .notNull()
      .references(() => polls.id, { onDelete: "cascade" }),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    optionIndex: integer("option_index").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => ({
    ballotIdx: uniqueIndex("poll_votes_ballot_idx").on(table.pollId, table.userId, table.optionIndex),
    /** "Did I already vote", and the cascade when a user is deleted. */
    voterIdx: index("poll_votes_voter_idx").on(table.userId),
  })
);

/**
 * Abuse reports, and the queue an operator works through.
 *
 * WHY THIS EXISTS — a chat service with no way to report a stranger is a
 * service that asks victims to leave instead. The row deliberately stores the
 * reason and a snapshot of nothing else: the reported content is read through
 * the target ids at review time, by a route that re-checks what the admin is
 * allowed to see, so a report can never become a side channel for reading
 * private messages that were deleted after the report.
 *
 * One open report per (reporter, target) is enough; a repeat updates the
 * existing row rather than filling the queue with duplicates.
 */
export const reports = pgTable(
  "reports",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    reporterId: uuid("reporter_id").references(() => users.id, { onDelete: "set null" }),
    targetType: text("target_type").notNull(),
    targetId: uuid("target_id").notNull(),
    /** A short reason from a fixed list, never free text: it keeps the queue sortable. */
    reason: text("reason").notNull(),
    details: text("details"),
    status: text("status").default("open").notNull(),
    resolvedBy: uuid("resolved_by").references(() => users.id, { onDelete: "set null" }),
    resolvedAt: timestamp("resolved_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => ({
    /** The operator's queue: open reports, newest first. */
    queueIdx: index("reports_queue_idx").on(table.status, table.createdAt),
    /** "Has anyone already reported this?", and the dedupe upsert. */
    targetIdx: index("reports_target_idx").on(table.targetType, table.targetId),
    /*
     * One OPEN report per (reporter, target), as a constraint rather than as a
     * read-then-insert in `fileReport`. That helper does check first, and a check
     * and a write in two statements is a race: two taps of the same button, or a
     * client retrying the request it lost the response to, and the queue gets two
     * tickets from one complaint — which is precisely the inflation a dedupe exists
     * to prevent. Partial because it must stop applying the moment a report is
     * closed: a re-report after a dismissal is a new complaint, not a duplicate.
     */
    openDedupe: uniqueIndex("reports_open_dedupe_idx")
      .on(table.targetType, table.targetId, table.reporterId)
      .where(sql`${table.status} = 'open'`),
    reporterIdx: index("reports_reporter_idx").on(table.reporterId),
  })
);

/**
 * The audit trail of platform roles being handed out and taken back.
 *
 * WHY A TABLE AND NOT "just read the column": the column records who has power
 * right now, which is the wrong question after the fact. "Who gave Mira admin,
 * when, and did Matin know?" is the question a deployment owner actually asks,
 * and it is only answerable from an append-only log. It is also what makes an
 * in-app grant route safe where an env var was safe for a different reason: the
 * env var was unforgeable because nobody could edit it, and this is unforgeable
 * because every edit names its author.
 *
 * Rows are never updated or deleted, and the target is remembered by USERNAME as
 * well as by id: a deleted account must not take its own promotion history with
 * it, or the trail becomes evidence only for people who are still around. The
 * actor id is nullable for exactly one case — the operator bootstrap — which has
 * no human author, and `action = 'bootstrap'` is what marks those rows as "the
 * deployment did this", not "somebody did this and forgot to say who".
 */
export const platformGrants = pgTable(
  "platform_grants",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    /** Who made the change. Null only for `action = 'bootstrap'`. */
    actorId: uuid("actor_id").references(() => users.id, { onDelete: "set null" }),
    /** Who was changed. Kept after deletion so the history survives the account. */
    targetId: uuid("target_id").references(() => users.id, { onDelete: "set null" }),
    /** Snapshot of the target's handle at the time — ids are unreadable in a log. */
    targetUsername: text("target_username").notNull(),
    /** The role the target holds (or held, for a revoke) after this row. */
    role: text("role").notNull(),
    /** "grant" | "revoke" | "bootstrap". */
    action: text("action").notNull(),
    /** An optional reason, free text, capped — the operator's own note to memory. */
    note: text("note"),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => ({
    /** "Show me the recent changes", newest first — the panel's only read. */
    createdIdx: index("platform_grants_created_idx").on(table.createdAt.desc()),
    /** "What has happened to this account?" */
    targetIdx: index("platform_grants_target_idx").on(table.targetId, table.createdAt.desc()),
  })
);

/** Opt-in, chat-scoped listening sessions; stale rows expire and are pruned. */
export const listeningSessions = pgTable("listening_sessions", {
  id: uuid("id").primaryKey().defaultRandom(),
  chatId: uuid("chat_id").notNull().references(() => chats.id, { onDelete: "cascade" }),
  hostId: uuid("host_id").notNull().references(() => users.id, { onDelete: "cascade" }),
  track: jsonb("track").notNull(),
  playing: boolean("playing").notNull(),
  positionMs: integer("position_ms").notNull(),
  /** Upvoted shared party queue items for collaborative listening rooms. */
  partyQueue: jsonb("party_queue").default([]).notNull(),
  /** Recent floating beat-drop emoji reactions in the room. */
  reactions: jsonb("reactions").default([]).notNull(),
  /** Active listeners currently tuned into this host's session. */
  listeners: jsonb("listeners").default([]).notNull(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
  expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
}, (table) => ({
  hostChat: uniqueIndex("listening_sessions_host_chat_idx").on(table.hostId, table.chatId),
  chatIdx: index("listening_sessions_chat_idx").on(table.chatId),
  expiry: index("listening_sessions_expiry_idx").on(table.expiresAt),
}));

/** Append-only administrative suspension and reinstatement audit trail. */
export const moderationActions = pgTable("moderation_actions", {
  id: uuid("id").primaryKey().defaultRandom(),
  actorId: uuid("actor_id").references(() => users.id, { onDelete: "set null" }),
  targetId: uuid("target_id").references(() => users.id, { onDelete: "set null" }),
  targetUsername: text("target_username").notNull(),
  action: text("action").notNull(),
  reason: text("reason").notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
}, (table) => ({
  targetIdx: index("moderation_actions_target_idx").on(table.targetId, table.createdAt.desc()),
  createdIdx: index("moderation_actions_created_idx").on(table.createdAt.desc()),
}));

/**
 * Scheduled sends.
 *
 * WHY A TABLE AND NOT `messages.scheduled_at` — a future-dated row in
 * `messages` would have to be excluded from every read path in the app (thread
 * pages, unread counts, last-message previews, search, realtime replay) and one
 * forgotten WHERE clause is a message that appears before it was meant to. A
 * separate queue needs no such discipline to be correct: the thread cannot show
 * what the thread does not contain.
 *
 * The delivery is the same `deliverMessage` the POST route uses, so a scheduled
 * message is not a second-rate copy: same participant check, same push fan-out,
 * same events. The attempt key makes the cron re-runnable — the guarantee the
 * cleanup job has, extended to this one because the same scheduler can fire
 * twice.
 */
export const scheduledMessages = pgTable(
  "scheduled_messages",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    chatId: uuid("chat_id")
      .notNull()
      .references(() => chats.id, { onDelete: "cascade" }),
    replyToId: uuid("reply_to_id"),
    content: text("content").notNull(),
    scheduledAt: timestamp("scheduled_at", { withTimezone: true }).notNull(),
    /** pending | sent | failed | cancelled */
    status: text("status").default("pending").notNull(),
    /** Bounded retries: a chat the sender was removed from must not be retried forever. */
    attempts: integer("attempts").default(0).notNull(),
    lastError: text("last_error"),
    sentMessageId: uuid("sent_message_id"),
    sentAt: timestamp("sent_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => ({
    /** The job's claim query: due rows, oldest first. */
    dueIdx: index("scheduled_messages_due_idx").on(table.status, table.scheduledAt),
    /** "What have I queued in this chat", and cancelling one from the composer. */
    ownerIdx: index("scheduled_messages_owner_idx").on(table.userId, table.status),
    chatIdx: index("scheduled_messages_chat_idx").on(table.chatId),
  })
);

/**
 * One object a draft is holding onto — the same metadata a message attachment
 * row carries, without the `id` (there is no attachment row yet). Kept as JSON
 * because it is written and read as a unit with the draft, never queried by
 * itself.
 */
export type DraftAttachment = {
  type: "photo" | "video" | "audio" | "voice" | "video_message" | "document" | "sticker" | "gif";
  /** Object-storage key; the upload-intent row this draft is keeping alive. */
  key?: string | null;
  url: string;
  filename?: string | null;
  mimeType?: string | null;
  size?: number | null;
  width?: number | null;
  height?: number | null;
  duration?: number | null;
};

/**
 * Per-user, per-chat composer drafts.
 *
 * A half-typed message is worth keeping exactly as long as the user might come
 * back to it, and it must survive the things that currently destroy it: closing
 * the tab, switching to another chat, or opening the app on a different device.
 * The composer's `useState` draft is none of those things, so the draft lives
 * here — one row per (user, chat), upserted on a debounced autosave and cleared
 * when the composer empties or the send succeeds.
 *
 * A draft is text plus two borrowed lifetimes, both resolved at save time:
 *
 *   • `replyToId` is the message being quoted. It is a nullable FK with
 *     `SET NULL`, so deleting the quoted message un-quotes the draft instead of
 *     taking the draft down with it — the composer re-fetches the quote on
 *     load, and a quote that no longer exists simply does not come back.
 *   • `attachments` are uploaded-but-unsent objects. Saving a draft renews
 *     their upload-intent TTL (`retainDraftObjects`) so the cleanup job does
 *     not collect the bytes while the draft still points at them; sending
 *     takes the ordinary `markIntentsAttached` path, after which the object's
 *     life is bound to the message, not to the draft. A draft cleared by the
 *     user stops renewing, and the objects age out on the normal 24h
 *     completed-upload window.
 *
 * Scoped by (user, chat): a draft is the owner's private scratch, never shared
 * with the other participant the way messages are. A deleted chat (or account)
 * takes its drafts with it via the cascades.
 */
export const drafts = pgTable(
  "drafts",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    chatId: uuid("chat_id")
      .notNull()
      .references(() => chats.id, { onDelete: "cascade" }),
    /** The un-sent text, stored verbatim so indentation and newlines survive. */
    content: text("content").notNull().default(""),
    /** The message being quoted, if the draft is a reply. NULLed by the FK if it dies. */
    replyToId: uuid("reply_to_id").references(() => messages.id, { onDelete: "set null" }),
    /** Uploaded-but-unsent attachments this draft is keeping alive. */
    attachments: jsonb("attachments").$type<DraftAttachment[]>().notNull().default(sql`'[]'::jsonb`),
    updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => ({
    /** One draft per chat per user: the autosave is an upsert on this. */
    ownerChat: uniqueIndex("drafts_owner_chat_idx").on(table.userId, table.chatId),
    /** Cascade delete and any per-chat listing find drafts by chat. */
    chatIdx: index("drafts_chat_idx").on(table.chatId),
  })
);

/**
 * Public key halves of a secret chat's key exchange.
 *
 * Secret chats are end-to-end encrypted: message content is encrypted on the
 * sender's device and decrypted only on the recipient's, so the server must
 * never store a private key or any plaintext. The only thing the server needs
 * to hold is each participant's PUBLIC key, so the two sides can perform
 * X25519 key agreement and derive the same AES key without the server ever
 * seeing it. A public key is not a secret — publishing it here is the whole
 * point of the handshake.
 *
 * One row per participant per chat: the composite primary key enforces it, and
 * the `user_id` index serves the \"which chats has this device already joined\"
 * bookkeeping that keeps a client from re-publishing on every load. Deleting a
 * chat or an account removes the keys with it (cascade), which is correct —
 * without the chat there is nothing left to decrypt, and a key without its
 * owner would only sit there being stale.
 */
export const secretChatKeys = pgTable(
  "secret_chat_keys",
  {
    chatId: uuid("chat_id")
      .notNull()
      .references(() => chats.id, { onDelete: "cascade" }),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    /** The X25519 public key, base64 of the 32 raw bytes. Public, not secret. */
    publicKey: text("public_key").notNull(),
    /**
     * Which device this key belongs to.
     *
     * A person has several devices and each one has its own key pair, because a
     * key that a phone shares with a laptop is a key a compromised phone can
     * hand over on the laptop's behalf. The id is generated per browser profile
     * (see lib/secret-device.ts) and is not a secret — it labels a public key
     * that is already public.
     *
     * Rows written before devices existed carry the empty string, and are treated
     * as "the one device this person had".
     */
    deviceId: text("device_id").default("").notNull(),
    /** Human-readable name for the device, for the verification list. */
    deviceLabel: text("device_label"),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => ({
    /** One key per DEVICE per chat, not one per person: see deviceId above. */
    pk: primaryKey({ columns: [table.chatId, table.userId, table.deviceId] }),
    userIdx: index("secret_chat_keys_user_idx").on(table.userId),
    chatIdx: index("secret_chat_keys_chat_idx").on(table.chatId),
  })
);

/**
 * A track the user pinned to their library.
 *
 * Identity is (provider, track_id) — MatChat is not a catalog; the provider owns
 * the song. `snapshot` is render-only fallback (title/artist/art) so a library
 * row still paints if the provider is briefly unreachable, justified exactly like
 * linkPreviews and forwardedFromName. The unique index makes the save toggle an
 * idempotent upsert.
 */
export const musicSavedTracks = pgTable(
  "music_saved_tracks",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    provider: text("provider").notNull(),
    trackId: text("track_id").notNull(),
    /** Render-only: {title, artist, album?, artworkUrl?, …}. Never queried alone. */
    snapshot: jsonb("snapshot").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => ({
    ownerTrackUnique: uniqueIndex("music_saved_tracks_user_provider_track_idx").on(
      table.userId,
      table.provider,
      table.trackId
    ),
  })
);

/**
 * Recently played. Insert-only; pruned to the newest 500 rows per user inside
 * the existing cleanup job — never on the request path. The read path IS the
 * (user_id, played_at desc) index.
 */
export const musicPlayHistory = pgTable(
  "music_play_history",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    provider: text("provider").notNull(),
    trackId: text("track_id").notNull(),
    snapshot: jsonb("snapshot").notNull(),
    playedAt: timestamp("played_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => ({
    userPlayedIdx: index("music_play_history_user_played_idx").on(
      table.userId,
      table.playedAt.desc()
    ),
  })
);

/**
 * The MatChat song catalog — admin-curated, no external providers.
 *
 * This is the "we host our own music" decision: platform admins upload real
 * audio files with real metadata (title / artist / album / cover art are all
 * REQUIRED server-side, so the library can never fill up with `ekxoo91.mp3`),
 * and every signed-in user can search, play, like and share the result.
 *
 * Files go through the standard upload pipeline (so bytes are sniffed, size is
 * measured, and keys are server-minted); the catalog row stores BOTH the object
 * key and a browser-loadable URL. Uploaded media is served from the dedicated
 * /api/music/files route (one membership-free check: the key must be referenced
 * by a catalog row — catalog media is shared library content, not private chat
 * bytes). `audioUrl` may instead point at a same-origin static asset, which is
 * how the offline demo catalog boots with zero uploads.
 */
export const musicSongs = pgTable(
  "music_songs",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    /** REQUIRED display metadata — a song without these is refused, not guessed. */
    title: text("title").notNull(),
    artist: text("artist").notNull(),
    album: text("album").notNull(),
    /** Optional extras — enrich search and AI mixes, never required. */
    genre: text("genre"),
    year: integer("year"),
    /** Track number within its album — albums sort and play in this order. */
    trackNumber: integer("track_number"),
    /** Object-storage key for the audio (null when audioUrl is a static asset). */
    audioKey: text("audio_key"),
    /** SHA-256 of the audio bytes — identical-file detection at upload time. */
    audioSha256: text("audio_sha256"),
    /** Browser-loadable playback URL (/api/music/files/<key> or same-origin /…). */
    audioUrl: text("audio_url").notNull(),
    /** Cover art — REQUIRED, same pairing as the audio. */
    artworkKey: text("artwork_key"),
    artworkUrl: text("artwork_url").notNull(),
    audioMime: text("audio_mime"),
    durationMs: integer("duration_ms"),
    /** Optional tempo (BPM), musical key, mood tag, motion canvas, chorus offset, LRC lyrics & peaks. */
    bpm: integer("bpm"),
    musicalKey: text("musical_key"),
    mood: text("mood"),
    canvasUrl: text("canvas_url"),
    chorusStartMs: integer("chorus_start_ms"),
    syncedLyrics: text("synced_lyrics"),
    waveformPeaks: jsonb("waveform_peaks"),
    /** Total recorded plays across the deployment (best-effort counter). */
    plays: integer("plays").default(0).notNull(),
    uploadedBy: uuid("uploaded_by")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => ({
    /** A file can only ever back one catalog row. */
    audioKeyUnique: uniqueIndex("music_songs_audio_key_idx").on(table.audioKey),
    /** …and identical bytes can only ever BE one catalog row — UNIQUE, so the
     * concurrent-batch race cannot slip a twin through the pre-check. */
    audioShaIdx: uniqueIndex("music_songs_audio_sha_idx").on(table.audioSha256),
    artistIdx: index("music_songs_artist_idx").on(table.artist),
    titleIdx: index("music_songs_title_idx").on(table.title),
    createdIdx: index("music_songs_created_idx").on(table.createdAt.desc()),
  })
);

/**
 * Playlists — curated global playlists ("public"), personal user playlists
 * ("private" or "public", origin = "user"), and group collaborative playlists
 * ("collaborative", linked to `chatId`). Cover art uses `coverUrl` when set,
 * otherwise derives from the first song's artwork at read time.
 */
export const musicPlaylists = pgTable(
  "music_playlists",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    title: text("title").notNull(),
    description: text("description"),
    createdBy: uuid("created_by")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    /** How the playlist came to be — "manual", "ai", or "user". */
    origin: text("origin").default("manual").notNull(),
    /** "public" | "private" | "collaborative". */
    visibility: text("visibility").default("public").notNull(),
    /** Linked group chat when visibility === "collaborative". */
    chatId: uuid("chat_id").references(() => chats.id, { onDelete: "set null" }),
    /** Optional custom cover image URL. */
    coverUrl: text("cover_url"),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => ({
    createdIdx: index("music_playlists_created_idx").on(table.createdAt.desc()),
    creatorIdx: index("music_playlists_creator_idx").on(table.createdBy, table.createdAt.desc()),
    visibilityIdx: index("music_playlists_visibility_idx").on(table.visibility, table.createdAt.desc()),
    chatIdx: index("music_playlists_chat_idx").on(table.chatId),
  })
);

/** Ordered playlist membership. Unique per (playlist, song); position = play order. */
export const musicPlaylistSongs = pgTable(
  "music_playlist_songs",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    playlistId: uuid("playlist_id")
      .notNull()
      .references(() => musicPlaylists.id, { onDelete: "cascade" }),
    songId: uuid("song_id")
      .notNull()
      .references(() => musicSongs.id, { onDelete: "cascade" }),
    position: integer("position").default(0).notNull(),
    addedBy: uuid("added_by").references(() => users.id, { onDelete: "set null" }),
    addedAt: timestamp("added_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => ({
    /** Adding the same song twice to one playlist is a no-op, not a dupe. */
    playlistSongUnique: uniqueIndex("music_playlist_songs_unique_idx").on(
      table.playlistId,
      table.songId
    ),
    /** The read that matters: one playlist's songs, in order. */
    playlistOrderIdx: index("music_playlist_songs_order_idx").on(
      table.playlistId,
      table.position
    ),
  })
);

/* ── Games ───────────────────────────────────────────────────────────────────
   Turn-based games played inside a conversation. The design contract lives in
   docs/GAMES.md; the decisions that shape these two tables are repeated here
   because the schema is where a future reader will look first.

   WHY A GAME IS CHAT-ANCHORED: every session references the DM between its two
   players. That one column buys durable realtime delivery scoped to exactly the
   players (chat_events rows are authorized by the chat_participants join in
   lib/events.ts), reconnect replay, the transcript card's home, and push via
   announceMessage — none of which a standalone "games lobby" would get for free.

   WHY TWO TABLES AND NO game_moves: the Neon HTTP driver has no transactions,
   so "append a move row + update the state" is two statements that can partially
   apply. One conditional UPDATE on `games` — compare-and-swap on `move_count` —
   is atomic by being a single statement (the same trick the job_runs lease
   uses). The move history lives inside `state` (chess will need it there anyway
   for repetition rules), worst case ~15 KB a game. A moves table only pays for
   itself when someone needs move-level analytics at volume; nothing here does.

   WHY game_players RATHER THAN TWO USER COLUMNS: "my games", the hub lists,
   history and the lifetime W/L/D counts are all single-index queries on
   (user_id) instead of OR-scans over two columns, it mirrors
   chat_participants, and `seat` keeps N-player party games structurally
   possible without a migration. Engines speak seats (0|1), never user ids; the
   route layer translates. */

/**
 * One game session: invite → play → result, with the rematch chain beside it.
 *
 * STATUS is one-directional and every transition is a conditional UPDATE:
 *   invited → active (accept) → finished (win/draw/resign)
 *   invited → declined | expired (TTL, lazily flipped on read — there is no
 *             scheduler finer than daily on a Vercel Hobby deployment)
 *   active  → abandoned (stale window, sweep) | finished
 * Terminal states are never reopened; a rematch is a NEW row.
 *
 * `state` is engine-owned JSON behind a `{ v }` envelope (lib/games/types.ts):
 * read and written whole, never queried by itself, never accepted from a client
 * — the only inbound game payload in the entire API is a strict per-kind move
 * descriptor. `winner_user_id` is written exclusively from the server engine's
 * output, which is why no route can be talked into declaring a winner.
 *
 * `turn_user_id`/`winner_user_id` are SET NULL on user deletion rather than
 * cascade: account deletion preserves other people's data (the rule §5d of the
 * verify harness holds), so the surviving player keeps the row in their history
 * — the players cascade removes the deleted seat, and the stale sweep retires
 * what can no longer be played as `abandoned`.
 *
 * `challenge_message_id` is SET NULL, not cascade: a transcript cleanup that
 * deletes the card must not delete the game it announced (same reasoning as
 * messages.reply_to_id — the link is a pointer, not an ownership).
 */
export const games = pgTable(
  "games",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    /** The DM this game belongs to; its participants are the frame audience. */
    chatId: uuid("chat_id")
      .notNull()
      .references(() => chats.id, { onDelete: "cascade" }),
    /** Registry key ('tictactoe' | …) — validated against lib/games, not an enum. */
    kind: text("kind").notNull(),
    /** invited | active | finished | declined | expired | abandoned */
    status: text("status").default("invited").notNull(),
    /** Engine-owned position + bounded move list, `{ v, … }`. Written whole, via CAS. */
    state: jsonb("state").$type<Record<string, unknown>>().notNull(),
    /**
     * Number of applied moves — and the CAS token. Every mutating statement
     * carries `WHERE move_count = <the value the caller read>`, so a duplicate,
     * replayed or racing move matches zero rows and answers 409 instead of
     * corrupting the position.
     */
    moveCount: integer("move_count").default(0).notNull(),
    /**
     * Who sent the invite — the accept authorization. Only the OTHER player may
     * accept (a self-accepted invite would be a game nobody consented to), and
     * a rematch swaps seats, so "the accepter" cannot be derived from `seat`.
     * Deriving it from the challenge message's sender instead would couple an
     * authorization decision to the transcript and make every hub list join
     * messages to label "who invited whom". SET NULL on account deletion, the
     * same policy as the two columns below: an invite whose creator is gone can
     * no longer be accepted — it can be declined, and then it expires.
     */
    createdBy: uuid("created_by").references(() => users.id, { onDelete: "set null" }),
    /** Whose turn; set on accept, cleared when the game is not active. */
    turnUserId: uuid("turn_user_id").references(() => users.id, { onDelete: "set null" }),
    /** Set only by the server engine's verdict. finished + null = draw. */
    winnerUserId: uuid("winner_user_id").references(() => users.id, { onDelete: "set null" }),
    /** The one card this game owns in the transcript (type "game"). */
    challengeMessageId: uuid("challenge_message_id").references(
      (): AnyPgColumn => messages.id,
      { onDelete: "set null" }
    ),
    /** The finished game a rematch continues; self-reference needs AnyPgColumn. */
    rematchOf: uuid("rematch_of").references((): AnyPgColumn => games.id, {
      onDelete: "set null",
    }),
    /**
     * The computer's difficulty — 'easy' | 'medium' | 'hard' | 'impossible' —
     * set ONLY on a game whose opponent is the computer user (null on human
     * games and on rows from before migration 0041). The vocabulary lives in
     * lib/games/bot.ts (BOT_MODES); nothing here repeats it.
     *
     * The column is deliberately INERT without a bot: the bot's play path keys
     * off the opponent's user id (the fixed BOT_USER_ID), never off this
     * column, so a forged value on a human game changes nothing — it is a
     * display and replay fact, not an authority. A human game that carries one
     * simply shows no difficulty chip (the chip also requires the bot player).
     */
    aiMode: text("ai_mode"),
    /**
     * The host's game settings (map, mode, house rules) after the ENGINE's own
     * `configSchema` has parsed them — the ai_mode precedent generalized, in
     * the docs/MONOPOLY_AUDIT.md phase-0 widening. Infrastructure stores and
     * forwards an opaque value; the engine is the only validator, and the
     * challenge path refuses config outright for kinds that declare no
     * schema, so a host is never silently playing rules they did not pick.
     * Null on every game with no settings (all kinds before Estates). A
     * rematch copies it from the finished row, never from the request — the
     * same inheritance rule as ai_mode.
     */
    config: jsonb("config").$type<Record<string, unknown>>(),
    /** Invite deadline (null once active — there are no turn clocks). */
    expiresAt: timestamp("expires_at", { withTimezone: true }),
    startedAt: timestamp("started_at", { withTimezone: true }),
    finishedAt: timestamp("finished_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => ({
    /** Per-chat history, newest first — the card-and-transcript read. */
    chatCreatedIdx: index("games_chat_created_idx").on(
      table.chatId,
      table.createdAt.desc()
    ),
    /** The sweeper: overdue invites and stale active games, without a scan. */
    statusExpiresIdx: index("games_status_expires_idx").on(table.status, table.expiresAt),
  })
);

/**
 * One seat in one game. Membership — and therefore authorization — for every
 * game route: a non-member and a nonexistent game answer identically (404), so
 * the table cannot be walked as an id oracle.
 *
 * `seat` is the engine's player identity (0 moves first). The challenger takes
 * seat 0; a rematch swaps, so first move alternates without any RNG.
 */
export const gamePlayers = pgTable(
  "game_players",
  {
    gameId: uuid("game_id")
      .notNull()
      .references(() => games.id, { onDelete: "cascade" }),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    seat: integer("seat").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => ({
    gameUserPk: primaryKey({ columns: [table.gameId, table.userId] }),
    /**
     * "My games" — hub lists, history keysets and the lifetime W/L/D COUNT all
     * lead with the user. (The PK leads with game_id and cannot serve them.)
     */
    userIdx: index("game_players_user_idx").on(table.userId),
  })
);

/**
 * Private Discord-style user notes ("NOTE — only visible to you").
 *
 * Keyed on `(author_id, target_user_id)` so every read and write filters by
 * `author_id` first (never readable by `target_user_id`), while `target_idx`
 * keeps account-deletion cascades indexed.
 */
export const userProfileNotes = pgTable(
  "user_profile_notes",
  {
    authorId: uuid("author_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    targetUserId: uuid("target_user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    note: text("note").notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => ({
    pk: primaryKey({ columns: [table.authorId, table.targetUserId] }),
    targetIdx: index("user_profile_notes_target_idx").on(table.targetUserId),
  })
);

/**
 * Custom colored Discord-style roles inside a group chat (e.g. "DJ", "VIP",
 * "Moderator"). Ordered by `position` for the right-hand member sidebar.
 */
export const groupRoles = pgTable(
  "group_roles",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    chatId: uuid("chat_id")
      .notNull()
      .references(() => chats.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    color: text("color").notNull(),
    position: integer("position").default(0).notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => ({
    chatPosIdx: index("group_roles_chat_pos_idx").on(table.chatId, table.position),
  })
);

/** Assignment of custom colored roles to members of a group chat. */
export const groupMemberRoles = pgTable(
  "group_member_roles",
  {
    chatId: uuid("chat_id")
      .notNull()
      .references(() => chats.id, { onDelete: "cascade" }),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    roleId: uuid("role_id")
      .notNull()
      .references(() => groupRoles.id, { onDelete: "cascade" }),
    assignedAt: timestamp("assigned_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => ({
    pk: primaryKey({ columns: [table.chatId, table.userId, table.roleId] }),
    roleIdx: index("group_member_roles_role_idx").on(table.roleId),
    userIdx: index("group_member_roles_user_idx").on(table.userId),
  })
);

/**
 * Active participants in a group's free browser-to-browser WebRTC voice lounge.
 * Rows with `heartbeat_at` older than the active TTL are swept on read.
 */
export const voiceRoomParticipants = pgTable(
  "voice_room_participants",
  {
    chatId: uuid("chat_id")
      .notNull()
      .references(() => chats.id, { onDelete: "cascade" }),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    muted: boolean("muted").default(false).notNull(),
    deafened: boolean("deafened").default(false).notNull(),
    screenSharing: boolean("screen_sharing").default(false).notNull(),
    djMode: boolean("dj_mode").default(false).notNull(),
    joinedAt: timestamp("joined_at", { withTimezone: true }).defaultNow().notNull(),
    heartbeatAt: timestamp("heartbeat_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => ({
    pk: primaryKey({ columns: [table.chatId, table.userId] }),
    userIdx: index("voice_room_participants_user_idx").on(table.userId),
  })
);

/**
 * Ephemeral SDP offer/answer & ICE candidate mailbox for P2P group voice rooms.
 * Polled monotonically by `(chat_id, recipient_id, id)` only during negotiation.
 */
export const voiceRoomSignals = pgTable(
  "voice_room_signals",
  {
    id: bigint("id", { mode: "number" }).primaryKey().generatedByDefaultAsIdentity(),
    chatId: uuid("chat_id")
      .notNull()
      .references(() => chats.id, { onDelete: "cascade" }),
    senderId: uuid("sender_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    recipientId: uuid("recipient_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    kind: text("kind").notNull(),
    payload: jsonb("payload").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => ({
    inboxIdx: index("voice_room_signals_inbox_idx").on(
      table.chatId,
      table.recipientId,
      table.id
    ),
    senderIdx: index("voice_room_signals_sender_idx").on(table.senderId),
    incomingIdx: index("voice_room_signals_incoming_idx").on(table.recipientId, table.kind, table.createdAt),
  })
);

/**
 * Discord-style sub-channels / topics inside a group (#music, #clips, #announcements).
 */
export const groupTopics = pgTable(
  "group_topics",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    chatId: uuid("chat_id")
      .notNull()
      .references(() => chats.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    icon: text("icon").default("#").notNull(),
    category: text("category").default("Text Channels").notNull(),
    position: integer("position").default(0).notNull(),
    adminOnly: boolean("admin_only").default(false).notNull(),
    allowedRoleIds: jsonb("allowed_role_ids").$type<string[]>().default([]).notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => ({
    chatPosIdx: index("group_topics_chat_pos_idx").on(table.chatId, table.position),
  })
);

/**
 * Scheduled group hangouts, listening parties, voice nights & tournaments.
 */
export const groupEvents = pgTable(
  "group_events",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    chatId: uuid("chat_id")
      .notNull()
      .references(() => chats.id, { onDelete: "cascade" }),
    creatorId: uuid("creator_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    title: text("title").notNull(),
    description: text("description"),
    kind: text("kind").default("hangout").notNull(),
    startsAt: timestamp("starts_at", { withTimezone: true }).notNull(),
    endsAt: timestamp("ends_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => ({
    chatStartsIdx: index("group_events_chat_starts_idx").on(table.chatId, table.startsAt),
    creatorIdx: index("group_events_creator_idx").on(table.creatorId),
    startsIdx: index("group_events_starts_idx").on(table.startsAt),
  })
);

export const groupEventRsvps = pgTable(
  "group_event_rsvps",
  {
    eventId: uuid("event_id")
      .notNull()
      .references(() => groupEvents.id, { onDelete: "cascade" }),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    status: text("status").default("going").notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => ({
    pk: primaryKey({ columns: [table.eventId, table.userId] }),
    userIdx: index("group_event_rsvps_user_idx").on(table.userId),
  })
);

/**
 * 24-hour ephemeral user stories (text card, photo, or Song of the Day).
 * Expired stories are automatically swept by `lib/jobs.ts`.
 */
export const userStories = pgTable(
  "user_stories",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    kind: text("kind").default("text").notNull(),
    caption: text("caption"),
    mediaUrl: text("media_url"),
    bgGradient: text("bg_gradient"),
    musicTrack: jsonb("music_track"),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
  },
  (table) => ({
    userCreatedIdx: index("user_stories_user_created_idx").on(
      table.userId,
      table.createdAt.desc()
    ),
    expiresIdx: index("user_stories_expires_idx").on(table.expiresAt),
    createdIdx: index("user_stories_created_idx").on(table.createdAt),
    mediaUrlIdx: index("user_stories_media_url_idx").on(table.mediaUrl),
  })
);

export const userStoryViews = pgTable(
  "user_story_views",
  {
    storyId: uuid("story_id")
      .notNull()
      .references(() => userStories.id, { onDelete: "cascade" }),
    viewerId: uuid("viewer_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    reaction: text("reaction"),
    viewedAt: timestamp("viewed_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => ({
    pk: primaryKey({ columns: [table.storyId, table.viewerId] }),
    viewerIdx: index("user_story_views_viewer_idx").on(table.viewerId),
  })
);

/**
 * Collaborative interactive checklists inside chats & groups.
 */
export const chatChecklists = pgTable(
  "chat_checklists",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    chatId: uuid("chat_id")
      .notNull()
      .references(() => chats.id, { onDelete: "cascade" }),
    creatorId: uuid("creator_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    title: text("title").notNull(),
    items: jsonb("items").default([]).notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => ({
    chatCreatedIdx: index("chat_checklists_chat_created_idx").on(
      table.chatId,
      table.createdAt.desc()
    ),
    creatorIdx: index("chat_checklists_creator_idx").on(table.creatorId),
  })
);

/**
 * Shared real-time sketch/whiteboard canvas per chat.
 */
export const chatWhiteboards = pgTable(
  "chat_whiteboards",
  {
    chatId: uuid("chat_id")
      .primaryKey()
      .references(() => chats.id, { onDelete: "cascade" }),
    strokes: jsonb("strokes").default([]).notNull(),
    updatedBy: uuid("updated_by").references(() => users.id, { onDelete: "set null" }),
    updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => ({
    updatedByIdx: index("chat_whiteboards_updated_by_idx").on(table.updatedBy),
  })
);

/**
 * Single-elimination 4- or 8-player bracket tournaments inside groups.
 */
export const gameTournaments = pgTable(
  "game_tournaments",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    chatId: uuid("chat_id")
      .notNull()
      .references(() => chats.id, { onDelete: "cascade" }),
    creatorId: uuid("creator_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    title: text("title").notNull(),
    gameKind: text("game_kind").notNull(),
    size: integer("size").default(4).notNull(),
    status: text("status").default("open").notNull(),
    participants: jsonb("participants").default([]).notNull(),
    rounds: jsonb("rounds").default([]).notNull(),
    winnerUserId: uuid("winner_user_id").references(() => users.id, { onDelete: "set null" }),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => ({
    chatCreatedIdx: index("game_tournaments_chat_created_idx").on(
      table.chatId,
      table.createdAt.desc()
    ),
    creatorIdx: index("game_tournaments_creator_idx").on(table.creatorId),
    winnerIdx: index("game_tournaments_winner_idx").on(table.winnerUserId),
  })
);

/**
 * Real-time multiplayer Party Arcade rooms (Guess the Song Music Quiz, Word Duel, Sketch & Guess).
 */
export const partyGameRooms = pgTable(
  "party_game_rooms",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    chatId: uuid("chat_id")
      .notNull()
      .references(() => chats.id, { onDelete: "cascade" }),
    hostId: uuid("host_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    kind: text("kind").notNull(),
    status: text("status").default("lobby").notNull(),
    round: integer("round").default(1).notNull(),
    totalRounds: integer("total_rounds").default(5).notNull(),
    state: jsonb("state").default({}).notNull(),
    scores: jsonb("scores").default({}).notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => ({
    chatUpdatedIdx: index("party_game_rooms_chat_updated_idx").on(
      table.chatId,
      table.updatedAt.desc()
    ),
    hostIdx: index("party_game_rooms_host_idx").on(table.hostId),
  })
);

/**
 * Per-group profile overrides — custom nickname, avatar, banner, or bio scoped
 * to a single group chat while keeping the global profile everywhere else.
 */
export const groupMemberProfiles = pgTable(
  "group_member_profiles",
  {
    chatId: uuid("chat_id")
      .notNull()
      .references(() => chats.id, { onDelete: "cascade" }),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    nickname: text("nickname"),
    avatarUrl: text("avatar_url"),
    bannerUrl: text("banner_url"),
    bannerColor: text("banner_color"),
    bio: text("bio"),
    updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => ({
    pk: primaryKey({ columns: [table.chatId, table.userId] }),
    userIdx: index("group_member_profiles_user_idx").on(table.userId),
  })
);

/**
 * Profile guestbook & vibe reactions — quick reactions, short notes, or mini
 * signature doodles left on a user's profile card when enabled.
 */
export const profileGuestbookEntries = pgTable(
  "profile_guestbook_entries",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    profileUserId: uuid("profile_user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    authorId: uuid("author_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    kind: text("kind").default("reaction").notNull(),
    reaction: text("reaction"),
    message: text("message"),
    doodleStrokes: jsonb("doodle_strokes"),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => ({
    profileCreatedIdx: index("profile_guestbook_profile_created_idx").on(
      table.profileUserId,
      table.createdAt.desc()
    ),
    authorIdx: index("profile_guestbook_author_idx").on(table.authorId),
  })
);

/**
 * Free user- & community-created custom emoji and sticker packs (Telegram
 * Premium + Discord Nitro style, completely free for all users).
 */
export const customEmojiPacks = pgTable(
  "custom_emoji_packs",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    creatorId: uuid("creator_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    slug: text("slug").notNull(),
    /** "emoji" | "sticker" */
    kind: text("kind").default("emoji").notNull(),
    coverUrl: text("cover_url"),
    isPublic: boolean("is_public").default(true).notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => ({
    slugUnique: uniqueIndex("custom_emoji_packs_slug_idx").on(table.slug),
    creatorIdx: index("custom_emoji_packs_creator_idx").on(table.creatorId),
    publicCreatedIdx: index("custom_emoji_packs_public_created_idx").on(
      table.isPublic,
      table.createdAt.desc()
    ),
  })
);

export const customEmojiItems = pgTable(
  "custom_emoji_items",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    packId: uuid("pack_id")
      .notNull()
      .references(() => customEmojiPacks.id, { onDelete: "cascade" }),
    shortcode: text("shortcode").notNull(),
    label: text("label").notNull(),
    imageUrl: text("image_url").notNull(),
    animated: boolean("animated").default(false).notNull(),
    position: integer("position").default(0).notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => ({
    packPosIdx: index("custom_emoji_items_pack_pos_idx").on(table.packId, table.position),
    shortcodeIdx: index("custom_emoji_items_shortcode_idx").on(table.shortcode),
  })
);

export const userSavedEmojiPacks = pgTable(
  "user_saved_emoji_packs",
  {
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    packId: uuid("pack_id")
      .notNull()
      .references(() => customEmojiPacks.id, { onDelete: "cascade" }),
    savedAt: timestamp("saved_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => ({
    pk: primaryKey({ columns: [table.userId, table.packId] }),
    packIdx: index("user_saved_emoji_packs_pack_idx").on(table.packId),
  })
);

/**
 * SoundCloud-style timed waveform reactions & micro-comments pinned to a
 * millisecond timestamp on a track.
 */
export const musicTimedComments = pgTable(
  "music_timed_comments",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    provider: text("provider").notNull(),
    trackId: text("track_id").notNull(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    timestampMs: integer("timestamp_ms").notNull(),
    emoji: text("emoji"),
    body: text("body"),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => ({
    trackTimeIdx: index("music_timed_comments_track_time_idx").on(
      table.provider,
      table.trackId,
      table.timestampMs
    ),
    trackIdIdx: index("music_timed_comments_track_id_idx").on(table.trackId),
    userIdx: index("music_timed_comments_user_idx").on(table.userId),
  })
);

/**
 * Feature flags (5.13), DB-backed.
 *
 * ── WHY A TABLE AND NOT AN ENV VAR ──────────────────────────────────────────
 * An env var needs a deploy to change, which means the person who notices a
 * feature misbehaving cannot be the person who turns it off. This one is a row:
 * a staff member with the right capability flips it, and the next read sees it.
 *
 * ── WHY A NULLABLE `enabledFor` INSTEAD OF A PERCENTAGE ─────────────────────
 * A percentage rollout needs a stable per-user bucket, which needs a hash of the
 * user id — and a hash is a promise that the same person sees the same side of
 * the flag forever, which is easy to get subtly wrong and impossible to reason
 * about from the toggle screen. Flags here are on or off for everybody; when
 * per-cohort rollouts are genuinely needed they get their own design.
 *
 * A flag that has never been written is absent, and code must treat absent as
 * its compiled-in default — so deleting a row is a safe way to return to default.
 */
export const featureFlags = pgTable("feature_flags", {
  key: text("key").primaryKey(),
  enabled: boolean("enabled").default(false).notNull(),
  /** One line for the staff screen: what flipping this actually changes. */
  description: text("description"),
  updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
  updatedBy: uuid("updated_by").references(() => users.id, { onDelete: "set null" }),
});
