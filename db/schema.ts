import { customType, pgTable, text, timestamp, boolean, integer, uuid, index, uniqueIndex } from "drizzle-orm/pg-core";

/**
 * Postgres `bytea` column mapping.
 *
 * `toDriver` passes bytes through as a Uint8Array: the PGlite driver serialises
 * that natively (`\x…` hex), the Neon HTTP driver hex-encodes it, and node-postgres
 * binds it in binary — so the same value works on every driver we run.
 * `fromDriver` tolerates all three read shapes (Uint8Array, Buffer, `\x…` string).
 */
export const bytea = customType<{ data: Buffer; driverData: Buffer | Uint8Array }>({
  dataType() {
    return "bytea";
  },
  toDriver(value: Buffer): Uint8Array {
    return new Uint8Array(value);
  },
  fromDriver(value: unknown): Buffer {
    if (Buffer.isBuffer(value)) return value;
    if (value instanceof Uint8Array) return Buffer.from(value);
    const s = String(value);
    return Buffer.from(s.startsWith("\\x") ? s.slice(2) : s, "hex");
  },
});

/**
 * Zero-config attachment byte store.
 *
 * The preferred backends for file bytes are S3-compatible object storage
 * (STORAGE_* env vars) and the local filesystem. But on serverless hosts
 * (Vercel & co.) the filesystem is read-only and many deployments have no
 * bucket configured yet — previously every upload then failed with a 500.
 * This table is the always-available fallback: bytes live in Postgres (small
 * files only, see MAX_DB_BACKED_UPLOAD_BYTES) so photos, voice notes and
 * documents work before any cloud storage is wired up.
 */
export const fileBlobs = pgTable("file_blobs", {
  /** Same key used by the object-storage backends (attachments/<kind>/<uuid>.<ext>). */
  key: text("key").primaryKey(),
  data: bytea("data").notNull(),
  contentType: text("content_type").notNull(),
  size: integer("size").notNull(),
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
  createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
  lastMessageAt: timestamp("last_message_at", { withTimezone: true }),
}, (table) => ({
  lastMessageIdx: index("chats_last_message_idx").on(table.lastMessageAt),
}));

export const chatParticipants = pgTable("chat_participants", {
  id: uuid("id").primaryKey().defaultRandom(),
  chatId: uuid("chat_id").notNull().references(() => chats.id, { onDelete: "cascade" }),
  userId: uuid("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
  role: text("role").default("member").notNull(),
  joinedAt: timestamp("joined_at", { withTimezone: true }).defaultNow().notNull(),
  isMuted: boolean("is_muted").default(false),
  isPinned: boolean("is_pinned").default(false),
  lastReadAt: timestamp("last_read_at", { withTimezone: true }),
}, (table) => ({
  chatUserUnique: uniqueIndex("chat_participants_chat_user_idx").on(table.chatId, table.userId),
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
  /** When the message was pinned (null = not pinned). Set by the chat's owner. */
  pinnedAt: timestamp("pinned_at", { withTimezone: true }),
  createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
}, (table) => ({
  chatIdx: index("messages_chat_idx").on(table.chatId),
  createdAtIdx: index("messages_created_at_idx").on(table.createdAt),
  pinnedChatIdx: index("messages_pinned_chat_idx").on(table.chatId, table.pinnedAt),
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
});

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
  createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
});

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
