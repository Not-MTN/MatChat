import { z } from "zod";
import { musicTrackRefSchema, musicTrackSchema } from "@/lib/music/track-schema";
import { AVATAR_DECORATION_IDS, PRESENCE_MODES, profileStyleSchema } from "@/lib/discord-profile";
import {
  MAX_FORWARD_TARGETS,
  MAX_GROUP_MEMBERS,
  MAX_GROUP_NAME,
  MAX_MESSAGE_LENGTH,
  MAX_MESSAGES_PER_PAGE,
  MAX_SEARCH_RESULTS,
  MAX_SECRET_CONTENT_LENGTH,
  MIN_GROUP_NAME,
  MAX_GROUP_DESCRIPTION,
  TIMED_MEDIA_KINDS,
  TIMED_MEDIA_OPTIONS,
} from "@/lib/constants";

/**
 * Request validation schemas.
 *
 * Every id in this schema is a Postgres `uuid` column, so an unvalidated id
 * reaching a query fails as "invalid input syntax for type uuid" — a 500.
 * Validating here turns that into a 400 with a useful message.
 */
export { MAX_MESSAGE_LENGTH };

export const createChatSchema = z.object({
  userId: z.uuid("userId must be a valid user id"),
});

/** Start (or resume) a secret chat with another user. */
export const secretChatCreateSchema = z.object({
  userId: z.uuid("userId must be a valid user id"),
});

/**
 * The body of a secret-chat key publication.
 *
 * An X25519 public key is always exactly 32 raw bytes, which base64-encodes to
 * 44 characters ending in one `=` pad. The server stores it verbatim — it is a
 * public key, and the point of publishing it is for the other side to read it.
 */
export const secretKeySchema = z.object({
  publicKey: z
    .string()
    .regex(/^[A-Za-z0-9+/]{43}=$/, "publicKey must be a base64-encoded 32-byte X25519 public key"),
  /**
   * Which device this key belongs to. Optional, so a client that predates
   * devices keeps working and the server stores the empty string, read as "the
   * one device this person had".
   *
   * Bounded because it is echoed back to the other participant in their
   * verification list, and an unbounded string there is a way to put arbitrary
   * text on somebody else's screen.
   */
  deviceId: z.string().trim().max(64).optional(),
  deviceLabel: z.string().trim().max(60).optional(),
});

/**
 * Attachment URLs are rendered straight into the DOM as `<a href>` / `<img
 * src>` / `<video src>` (see components/chat/MessageMedia.tsx). The upload
 * flow only ever produces `https://…` (S3-compatible object storage) or a
 * same-origin relative `/api/files/…` URL, so anything else is suspicious.
 * Without a guard, a message participant could post a `javascript:`/`data:`
 * URL that executes in a recipient's browser when the file/photo link is
 * clicked — a cross-user stored-XSS vector. Accept only those two shapes.
 */
export function isSafeMediaUrl(url: string): boolean {
  // Same-origin relative (local dev backend): /api/files/…
  if (url.startsWith("/") && !url.startsWith("//")) return true;
  try {
    const parsed = new URL(url);
    return parsed.protocol === "https:" || parsed.protocol === "http:";
  } catch {
    return false;
  }
}

const attachmentMetaSchema = z.object({
  type: z.enum(["photo", "video", "audio", "voice", "video_message", "document", "sticker", "gif"]),
  /** Object-storage key (null for legacy rows / when unavailable). */
  key: z.string().max(300).nullable().optional(),
  /** Browser-loadable URL (may be relative for the local dev backend). */
  url: z
    .string()
    .min(1)
    .max(2000)
    .refine(isSafeMediaUrl, "Attachment URL must be http(s) or same-origin"),
  filename: z.string().max(255).nullable().optional(),
  mimeType: z.string().max(120).nullable().optional(),
  /** Generated thumbnail URL + dominant colour (from the upload's variant pass). */
  thumbUrl: z.string().max(2000).nullable().optional(),
  dominantColor: z
    .string()
    .regex(/^#[0-9a-fA-F]{6}$/, "dominantColor must be #rrggbb")
    .nullable()
    .optional(),
  size: z.number().int().min(0).nullable().optional(),
  width: z.number().int().min(1).max(20000).nullable().optional(),
  height: z.number().int().min(1).max(20000).nullable().optional(),
  /**
   * Milliseconds, NORMALIZED not policed. The browser reports a container's
   * duration as a double in seconds, and `probeFile`'s `* 1000` lands on a
   * fraction for almost every real video; a client that ships that fraction
   * raw used to fail the `.int()` check here and the WHOLE message was
   * rejected with 400 "Invalid request body" — every video send on the
   * direct-to-storage path, while photos sailed through. The proxied upload
   * path has always rounded this same field (`parseInt` on the form value),
   * so rejecting the JSON path for the same input was a shape the client
   * could not even be consistent about. Accept any finite value in range and
   * round to the integer the attachments column stores.
   */
  duration: z
    .number()
    .min(0)
    .max(86_400_000)
    .transform((v) => Math.round(v))
    .nullable()
    .optional(),
  /**
   * End-to-end encryption marker, present only on a secret chat's attachment.
   *
   * The server cannot read the bytes, so this is the only evidence it has that a
   * file was encrypted before it was uploaded — and the reason a secret chat can
   * refuse the plaintext-shaped ones (see lib/secret-attachment.ts). Shape is
   * validated here; the refusal rule lives in the send route, where the chat type
   * is known.
   */
  enc: z
    .union([
      // Group-key wrapped file key.
      z.object({
        v: z.literal(3),
        g: z.number().int().min(0),
        gk: z.object({
          iv: z.string().regex(/^[A-Za-z0-9+/]{16}$/),
          ct: z.string().min(1).max(512),
        }),
        iv: z.string().regex(/^[A-Za-z0-9+/]{16}$/),
        len: z.number().int().min(16),
      }),
      // One wrapped file key per recipient device.
      z.object({
        v: z.literal(4),
        d: z.string().min(1).max(128),
        k: z.record(z.string().min(1).max(128), z.object({
          e: z.string().regex(/^[A-Za-z0-9+/]{16}$/),
          n: z.number().int().min(0),
          iv: z.string().regex(/^[A-Za-z0-9+/]{16}$/),
          ct: z.string().min(1).max(512),
        })).refine((entries) => Object.keys(entries).length > 0 && Object.keys(entries).length <= 100, "Invalid device keys"),
        iv: z.string().regex(/^[A-Za-z0-9+/]{16}$/),
        len: z.number().int().min(16),
      }),
      // Version 2: sealed with a one-per-file key from the sender's ratchet, so
      // the marker has to say where in the chain that key sits — a chain only
      // walks forward, and the recipient cannot guess the position.
      z.object({
        v: z.literal(2),
        e: z.string().regex(/^[A-Za-z0-9+/]{16}$/, "e must be a base64-encoded 12-byte epoch"),
        n: z.number().int().min(0),
        iv: z.string().regex(/^[A-Za-z0-9+/]{16}$/, "iv must be a base64-encoded 12-byte nonce"),
        len: z.number().int().min(16),
      }),
      // Version 1: sealed with the chat's long-lived session key. Still accepted
      // so a file uploaded before the chain existed keeps opening; nothing new
      // writes one.
      z.object({
        v: z.literal(1),
        iv: z.string().regex(/^[A-Za-z0-9+/]{16}$/, "iv must be a base64-encoded 12-byte nonce"),
        len: z.number().int().min(16),
      }),
    ])
    .optional(),
});

/**
 * Provider-reference music share. Identity is (provider, trackId); everything
 * else is a render snapshot the server overwrites from the provider at send
 * time (anti-forgery). Matchat file-backed music uses an ordinary audio
 * attachment instead and leaves this field off.
 */
export const musicSchema = z.object({
  provider: z.enum(["itunes", "archive", "jamendo", "matchat"]),
  trackId: z.string().trim().min(1).max(64),
  title: z.string().trim().min(1).max(200),
  artist: z.string().trim().min(1).max(200),
  album: z.string().trim().max(200).optional(),
  artworkUrl: z
    .string()
    .trim()
    .max(2000)
    .refine((u) => !u || isSafeMediaUrl(u), "artworkUrl must be http(s) or same-origin")
    .optional(),
  previewUrl: z
    .string()
    .trim()
    .max(2000)
    .refine((u) => !u || isSafeMediaUrl(u), "previewUrl must be http(s) or same-origin")
    .optional(),
  sourceUrl: z
    .string()
    .trim()
    .max(2000)
    .refine((u) => !u || isSafeMediaUrl(u), "sourceUrl must be http(s) or same-origin")
    .optional(),
  durationMs: z
    .number()
    .min(0)
    .max(86_400_000)
    .optional()
    .transform((v) => (v == null ? undefined : Math.round(v))),
  license: z.string().trim().max(80).optional(),
  /**
   * An explicit invitation to opt into the sender's chat-scoped listening session.
   * The invite alone never starts synchronized playback on the recipient device.
   */
  listenInvite: z.boolean().optional(),
  /** Shareable 15–30s Hook Card window (milliseconds). */
  clipStartMs: z.number().int().min(0).max(3_600_000).optional(),
  clipEndMs: z.number().int().min(0).max(3_600_000).optional(),
  /** Wrapped Song Dedication card ("vinyl" | "cassette" | "gift"). */
  dedication: z
    .object({
      style: z.enum(["vinyl", "cassette", "gift"]),
      note: z.string().trim().max(220).optional(),
    })
    .optional(),
});

/**
 * A message is either plain text (`content`) or carries media/file metadata
 * (`attachments`, with optional caption in `content`). This covers both.
 */
export const sendMessageSchema = z
  .object({
    chatId: z.uuid("chatId must be a valid chat id"),
    // The wire cap is the ENVELOPE cap: in a secret chat the same plaintext
    // travels as base64 ciphertext, which is necessarily longer. The plaintext
    // limit (`MAX_MESSAGE_LENGTH`) is enforced in the route once the chat type
    // is known, so ordinary chats keep their old ceiling and secret chats get
    // the room their envelopes need.
    content: z
      .string()
      .trim()
      .max(MAX_SECRET_CONTENT_LENGTH, `Message cannot exceed ${MAX_MESSAGE_LENGTH} characters`)
      .optional(),
    type: z.enum(["text", "photo", "video", "audio", "voice", "video_message", "document", "sticker", "gif", "music"]).optional(),
    topicId: z.uuid("topicId must be a valid topic id").nullable().optional(),
    replyToId: z.uuid("replyToId must be a valid message id").nullable().optional(),
    /**
     * Post this message inside a thread. Any message id in the thread works — the
     * server flattens a nested target to its root (see `resolveThreadRoot`) — so the
     * client never has to track which message opened the conversation, and a stale
     * or hand-edited payload cannot create a thread within a thread.
     */
    parentMessageId: z.uuid("parentMessageId must be a valid message id").nullable().optional(),
    attachments: z.array(attachmentMetaSchema).max(30).optional(),
    /**
     * Timed / self-destructing media: how long the content stays viewable once
     * a participant opens it. Only meaningful for a SINGLE photo/video/video
     * message — the refine below ties it to that shape.
     *
     * Nullable on purpose: the composer sends this field on EVERY media
     * message and passes `null` for ordinary ones (the default parameter of
     * sendMedia). Before `null` was accepted here, that null failed validation
     * and every sticker, GIF, photo, voice note and video message was rejected
     * with a 400 — only plain text got through.
     */
    timedSeconds: z
      .number()
      .int("Timer must be whole seconds")
      .nullable()
      .refine((v) => v == null || (TIMED_MEDIA_OPTIONS as readonly number[]).includes(v), {
        message: "Unsupported timer length",
      })
      .optional(),
  /**
   * Idempotency key for THIS attempt (see db/schema.ts → messages.client_key).
   *
   * A uuid and nothing else: it is looked up inside the caller's own scope, so a
   * guessable or attacker-chosen value could not reach another user's row — but a
   * format check still keeps the column from becoming a place to stash text.
   */
  clientKey: z.uuid("clientKey must be a valid uuid").optional(),
  /**
   * Music share payload. For provider tracks there is no attachment; the server
   * re-resolves (provider, trackId) and overwrites the snapshot. Matchat
   * file-backed music uses attachments of kind "audio" and leaves this off.
   */
  music: musicSchema.optional(),
})
  .refine(
    (d) =>
      (d.content?.trim()?.length ?? 0) > 0 ||
      (d.attachments?.length ?? 0) > 0 ||
      d.music != null,
    {
      message: "Nothing to send",
      path: ["content"],
    }
  )
  .refine(
    (d) => {
      if (!d.music) return true;
      if (d.music.provider === "matchat") {
        // A file needs one sealed audio attachment; a UUID with no bytes is
        // only a catalog reference and the send route revalidates it in the DB.
        return ((d.attachments?.length ?? 0) === 1 && d.attachments![0].type === "audio") ||
          ((d.attachments?.length ?? 0) === 0 && z.uuid().safeParse(d.music.trackId).success);
      }
      // Provider ref: no attachment bytes — only the verified identity.
      return (d.attachments?.length ?? 0) === 0;
    },
    {
      message: "Provider music carries no attachment; file music needs exactly one audio attachment",
      path: ["music"],
    }
  )
  .refine(
    (d) => !d.music || d.type === "music" || d.type == null,
    {
      message: "music payload requires type \"music\"",
      path: ["type"],
    }
  )
  .refine(
    (d) =>
      d.timedSeconds == null ||
      // A single photo or video, as always…
      (d.attachments?.length === 1 &&
        TIMED_MEDIA_KINDS.includes(d.attachments[0].type as (typeof TIMED_MEDIA_KINDS)[number])) ||
      // …or plain text. A secret chat can set a timer on the words themselves:
      // the clock is the server's, the row is swept like timed media, and the
      // route below refuses this shape in any chat that is not secret (it cannot
      // tell from here — the chat's kind is a row, not a request field).
      (d.attachments?.length ?? 0) === 0,
    {
      message: "Timed media can only be a single photo or video",
      path: ["timedSeconds"],
    }
  );

export const updateMessageSchema = z.object({
  content: z
    .string()
    .trim()
    .min(1, "Message cannot be empty")
    .max(MAX_MESSAGE_LENGTH, `Message cannot exceed ${MAX_MESSAGE_LENGTH} characters`),
});

/**
 * Undoing a delete restores the sender's own text. A delete blanks `content`,
 * so the client hands it back here; the same length cap as a normal message
 * applies (an empty body would restore an empty bubble).
 */
export const restoreMessageSchema = z.object({
  content: z
    .string()
    .trim()
    .min(1, "Nothing to restore")
    .max(MAX_MESSAGE_LENGTH, `Message cannot exceed ${MAX_MESSAGE_LENGTH} characters`),
});

export const reactionSchema = z.object({
  emoji: z.string().trim().min(1, "Emoji is required").max(40, "Emoji is too long"),
  isSuper: z.boolean().optional(),
});

export const listMessagesQuerySchema = z
  .object({
    chatId: z.uuid("chatId must be a valid chat id"),
    topicId: z.uuid("topicId must be a valid topic id").optional(),
    limit: z.coerce.number().int().min(1).max(MAX_MESSAGES_PER_PAGE).optional(),
    /**
     * `rootOnly=1` returns the chat's line of top-level messages only: the bubbles
     * the thread panel shows. Without it a page includes thread replies inline,
     * which is what the export and the unread-badge paths need.
     */
    rootOnly: z
      .union([z.literal("1"), z.literal("0"), z.boolean()])
      .optional()
      .transform((v) => v === "1" || v === true),
    /** Keyset cursor for polling: only messages newer than this are returned. */
    after: z.iso.datetime("after must be an ISO-8601 timestamp").optional(),
    /** Id of the cursor message; breaks ties when timestamps are identical. */
    afterId: z.uuid("afterId must be a valid message id").optional(),
    /** Keyset cursor for history: only messages OLDER than this are returned. */
    before: z.iso.datetime("before must be an ISO-8601 timestamp").optional(),
    /** Id of the history cursor; breaks ties when timestamps are identical. */
    beforeId: z.uuid("beforeId must be a valid message id").optional(),
  })
  // A half-supplied cursor would silently fall back to a full reload, so reject
  // it rather than guessing.
  .refine((v) => (v.after == null) === (v.afterId == null), {
    message: "after and afterId must be provided together",
    path: ["after"],
  })
  .refine((v) => (v.before == null) === (v.beforeId == null), {
    message: "before and beforeId must be provided together",
    path: ["before"],
  })
  // Paging forwards and backwards at once is a caller bug, and guessing which
  // one they meant would silently return the wrong page.
  .refine((v) => !(v.after != null && v.before != null), {
    message: "Provide either after or before, not both",
    path: ["before"],
  });

/** Query for GET /api/search/messages. */
export const searchMessagesQuerySchema = z.object({
  q: z.string().max(200).optional().default(""),
  limit: z.coerce.number().int().min(1).max(MAX_SEARCH_RESULTS).optional(),
  /**
   * Restrict the search to one chat — the in-chat search box.
   *
   * A uuid and nothing else, and it is applied as an extra condition *on top of*
   * the membership join in searchMessages rather than replacing it, so naming
   * somebody else's chat returns an empty list instead of their messages. The
   * parameter narrows; it never widens.
   */
  chatId: z.uuid("chatId must be a valid chat id").optional(),
  /** Sender filter: username, name or display name substring. */
  from: z.string().max(100).optional(),
  /** Attachment-kind filter. */
  has: z.enum(["photo", "video", "voice", "file", "link"]).optional(),
  /** Search attachment filenames rather than message bodies. */
  filenames: z.enum(["1"]).optional(),
  /** Inclusive lower bound on sent-at (ISO date or datetime). */
  after: z
    .string()
    .max(64)
    .refine((s) => !Number.isNaN(new Date(s).getTime()), "expected a valid date")
    .optional(),
  /** Inclusive upper bound on sent-at (ISO date or datetime). */
  before: z
    .string()
    .max(64)
    .refine((s) => !Number.isNaN(new Date(s).getTime()), "expected a valid date")
    .optional(),
});

/**
 * Deliberately lenient: a too-short `q` yields an empty result rather than a
 * 400, because the client searches on every keystroke.
 */
export const searchUsersQuerySchema = z.object({
  q: z.string().max(100).optional().default(""),
  limit: z.coerce.number().int().min(1).max(MAX_SEARCH_RESULTS).optional(),
});

export const updateSettingsSchema = z.object({
  lastSeen: z.enum(["everyone", "contacts", "nobody"]).optional(),
  readReceipts: z.boolean().optional(),
  notificationsEnabled: z.boolean().optional(),
  /**
   * Quiet hours, enforced server-side where pushes are decided (see
   * lib/quiet-hours.ts for why this is not a client preference). Validated here
   * rather than stored and checked on read: a nonsense time zone that reaches the
   * database is a rule that silently never fires, which is the worst of both.
   */
  quietHours: z
    .object({
      enabled: z.boolean(),
      start: z.string().regex(/^([01]\d|2[0-3]):([0-5]\d)$/, "Use 24-hour HH:MM"),
      end: z.string().regex(/^([01]\d|2[0-3]):([0-5]\d)$/, "Use 24-hour HH:MM"),
      timeZone: z.string().trim().min(1).max(64),
    })
    .nullable()
    .optional(),
  /**
   * Extra per-field privacy scopes. The key set is closed: an open record let
   * a client write arbitrary keys into the stored privacy JSON, which nothing
   * would ever read — silently accepting a setting that cannot be enforced.
   * These are exactly the fields the server gates.
   */
  //
  // NOTE: z.record() with an enum key requires EVERY key to be present in Zod
  // v4, which would reject the single-key patches the settings UI sends. A
  // partial object is the shape that actually matches the request.
  privacyExtra: z
    .object({
      photo: z.enum(["everyone", "contacts", "nobody"]),
      bio: z.enum(["everyone", "contacts", "nobody"]),
      phone: z.enum(["everyone", "contacts", "nobody"]),
      birthday: z.enum(["everyone", "contacts", "nobody"]),
      forwards: z.enum(["everyone", "contacts", "nobody"]),
      invites: z.enum(["everyone", "contacts", "nobody"]),
    })
    .partial()
    .strict()
    .optional(),
  prefs: z.record(z.string(), z.unknown()).optional(),
});

/**
 * A Web Push subscription as produced by PushManager.subscribe().
 *
 * The endpoint must be an https URL: it is a URL this server will POST to, so
 * accepting an arbitrary string would let a caller aim our sender at anything
 * (SSRF). Lengths are bounded because these strings are stored verbatim.
 */
export const pushSubscriptionSchema = z.object({
  endpoint: z
    .string()
    .trim()
    .min(1)
    .max(2048)
    .refine((v) => {
      try {
        return new URL(v).protocol === "https:";
      } catch {
        return false;
      }
    }, "Endpoint must be an https URL"),
  keys: z.object({
    p256dh: z.string().trim().min(1).max(512),
    auth: z.string().trim().min(1).max(512),
  }),
});

/** Unsubscribing needs only the endpoint; ownership is checked server-side. */
export const pushUnsubscribeSchema = z.object({
  endpoint: z.string().trim().min(1).max(2048),
});

/** Minimum password length (must match Better Auth's default of 8). */
export const PASSWORD_MIN_LENGTH = 8;
/** Maximum password length (must match Better Auth's default of 128). */
export const PASSWORD_MAX_LENGTH = 128;

export const changePasswordSchema = z
  .object({
    currentPassword: z.string().min(1, "Enter your current password"),
    newPassword: z
      .string()
      .min(PASSWORD_MIN_LENGTH, `Password must be at least ${PASSWORD_MIN_LENGTH} characters`)
      .max(PASSWORD_MAX_LENGTH, `Password cannot exceed ${PASSWORD_MAX_LENGTH} characters`),
  })
  .refine((d) => d.newPassword !== d.currentPassword, {
    message: "New password must be different from the current one",
    path: ["newPassword"],
  });

export const revokeSessionSchema = z.object({
  sessionId: z.string().min(1, "sessionId is required").max(200),
});

/**
 * Requesting an email change.
 *
 * The login email is a credential, not a profile field, so the request carries
 * the current password — re-verified server-side against the stored hash — and
 * nothing moves until the NEW address proves itself by opening the mailed link.
 * Normalised here (trim + lowercase) so `Me@Example.com` and `me@example.com`
 * are the same request everywhere downstream, including the uniqueness check.
 */
export const changeEmailSchema = z.object({
  newEmail: z
    .string()
    .trim()
    .toLowerCase()
    .email("Enter a valid email address")
    .max(254, "That email address is too long"),
  currentPassword: z
    .string()
    .min(1, "Enter your current password")
    .max(PASSWORD_MAX_LENGTH, "Password cannot exceed " + PASSWORD_MAX_LENGTH + " characters"),
});

export const twoStepEnableSchema = z.object({
  password: z
    .string()
    .min(PASSWORD_MIN_LENGTH, `Password must be at least ${PASSWORD_MIN_LENGTH} characters`)
    .max(PASSWORD_MAX_LENGTH),
});

export const twoStepDisableSchema = z.object({
  password: z.string().min(1, "Enter your two-step password").max(PASSWORD_MAX_LENGTH),
});

export const twoStepVerifySchema = z.object({
  password: z.string().min(1, "Enter your two-step password").max(PASSWORD_MAX_LENGTH),
});

/**
 * Deleting an account is irreversible and a prized target for an attacker who
 * has stolen a session cookie. Require the account's current password (typed,
 * never stored) in addition to echoing the email. The server re-verifies it
 * against the DB hash via Better Auth's verifyPassword — see the route.
 */
export const deleteAccountSchema = z.object({
  confirmation: z
    .string()
    .trim()
    .min(3, "Type your email to confirm deletion")
    .max(254),
  password: z
    .string()
    .min(1, "Enter your password to confirm deletion")
    .max(PASSWORD_MAX_LENGTH, "Password cannot exceed " + PASSWORD_MAX_LENGTH + " characters"),
});

/** One user id for group-membership operations. */
const memberIdsSchema = (max: number) =>
  z
    .array(z.uuid("Each member must be a valid user id"))
    .min(1, "Choose at least one person")
    .max(max, `Cannot add more than ${max} members at once`);

/** Create a group: a name plus the people to invite. */
export const createGroupSchema = z
  .object({
    name: z
      .string()
      .trim()
      .min(MIN_GROUP_NAME, "Give your group a name")
      .max(MAX_GROUP_NAME, `Group name cannot exceed ${MAX_GROUP_NAME} characters`),
    memberIds: memberIdsSchema(MAX_GROUP_MEMBERS - 1),
    /**
     * End-to-end encrypt the group.
     *
     * Off by default, and the UI has to say why when it is offered: a secret group
     * cannot be searched by the server, cannot be previewed in a notification, and
     * loses its history for anyone who joins later — because the key is rotated
     * when membership changes and a newcomer is not handed the old ones.
     */
    secret: z.boolean().optional(),
  })
  // The unique set must not be empty after dropping the creator themselves
  // (defence in depth — the route also rejects this).
  .refine((d) => new Set(d.memberIds).size >= 1, {
    message: "Choose at least one other person",
    path: ["memberIds"],
  });

/** Promote/demote a member's role (owner only). */
export const setRoleSchema = z.object({
  role: z.enum(["admin", "member"]),
});

/** Rename a group. */
export const renameGroupSchema = z.object({
  name: z
    .string()
    .trim()
    .min(MIN_GROUP_NAME, "Group name cannot be empty")
    .max(MAX_GROUP_NAME, `Group name cannot exceed ${MAX_GROUP_NAME} characters`),
});

/** Add members to an existing group. */
export const addMembersSchema = z.object({
  memberIds: memberIdsSchema(MAX_GROUP_MEMBERS),
});

/**
 * Create a broadcast channel. Only the owner posts; subscribers read/react.
 * Unlike a group, a channel may start with just the owner (no initial
 * subscribers) and grow over time.
 */
export const createChannelSchema = z.object({
  name: z
    .string()
    .trim()
    .min(MIN_GROUP_NAME, "Give your channel a name")
    .max(MAX_GROUP_NAME, `Channel name cannot exceed ${MAX_GROUP_NAME} characters`),
  description: z
    .string()
    .trim()
    .max(200, "Channel description cannot exceed 200 characters")
    .optional(),
  memberIds: z
    .array(z.uuid("Each subscriber must be a valid user id"))
    .max(MAX_GROUP_MEMBERS - 1, `Cannot add more than ${MAX_GROUP_MEMBERS - 1} people at once`)
    .optional(),
});

const hexColorOrNull = z
  .union([
    z
      .string()
      .trim()
      .regex(/^#[0-9a-fA-F]{6}$/, "Color must be a 6-digit hex code like #5865f2"),
    z.literal("").transform(() => null),
    z.null(),
  ])
  .optional();

export const updateProfileSchema = z
  .object({
    displayName: z
      .union([z.string().trim().max(64, "Display name cannot exceed 64 characters"), z.null()])
      .optional(),
    bio: z
      .union([z.string().trim().max(320, "Bio cannot exceed 320 characters"), z.null()])
      .optional(),
    image: z
      .union([
        z.string().trim().max(2048),
        z.literal("").transform(() => null),
        z.null(),
      ])
      .optional(),
    bannerImage: z
      .union([
        z.string().trim().max(2048),
        z.literal("").transform(() => null),
        z.null(),
      ])
      .optional(),
    bannerColor: hexColorOrNull,
    themePrimary: hexColorOrNull,
    themeAccent: hexColorOrNull,
    avatarDecoration: z
      .union([
        z.enum(AVATAR_DECORATION_IDS),
        z.literal("").transform(() => null),
        z.null(),
      ])
      .optional(),
    presenceStatus: z.enum(PRESENCE_MODES).optional(),
    anthemTrack: z.union([musicTrackSchema, musicTrackRefSchema, z.null()]).optional(),
    pinnedPlaylistId: z
      .union([
        z.uuid(),
        z.literal("").transform(() => null),
        z.null(),
      ])
      .optional(),
    /** Short current-status line shown in the Discord thought bubble / under your name. */
    status: z
      .union([z.string().trim().max(80, "Status cannot exceed 80 characters"), z.null()])
      .optional(),
    statusEmoji: z
      .union([
        z.string().trim().max(40, "Status emoji is too long"),
        z.literal("").transform(() => null),
        z.null(),
      ])
      .optional(),
    emojiStatus: z
      .union([
        z.string().trim().max(40, "Emoji status is too long"),
        z.literal("").transform(() => null),
        z.null(),
      ])
      .optional(),
    profileStyle: z.union([profileStyleSchema, z.null()]).optional(),
    statusExpiresAt: z
      .union([
        z
          .string()
          .trim()
          .refine((val) => !Number.isNaN(Date.parse(val)), "Invalid status expiry timestamp"),
        z.literal("").transform(() => null),
        z.null(),
      ])
      .optional(),
    /** Free-text pronouns, e.g. "she/her". */
    pronouns: z
      .union([z.string().trim().max(40, "Pronouns cannot exceed 40 characters"), z.null()])
      .optional(),
    /** A free-text location. */
    location: z
      .union([z.string().trim().max(120, "Location cannot exceed 120 characters"), z.null()])
      .optional(),
    /** A public website; empty clears it. Kept permissive, the UI validates the URL. */
    website: z
      .union([
        z.string().trim().max(200, "Website cannot exceed 200 characters"),
        z.literal("").transform(() => null),
        z.null(),
      ])
      .optional(),
    phone: z.union([z.string().trim().max(32, "Phone number is too long"), z.null()]).optional(),
    firstName: z.union([z.string().trim().max(64), z.null()]).optional(),
    lastName: z.union([z.string().trim().max(64), z.null()]).optional(),
    birthday: z.union([z.string().trim().max(32), z.null()]).optional(),
    username: z
      .string()
      .trim()
      .min(3, "Username must be at least 3 characters")
      .max(32, "Username cannot exceed 32 characters")
      .regex(/^[a-zA-Z0-9_.]+$/, "Usernames can only use letters, numbers, _ and .")
      .optional(),
    personalChannelId: z
      .union([z.uuid(), z.literal("").transform(() => null), z.null()])
      .optional(),
  })
  /**
   * `image` and `bannerImage` are rendered straight into <img src> everywhere
   * the profile appears. An upload produces a same-origin /api/files/… path or
   * an https object-store URL; anything else (javascript:, data:) is rejected.
   */
  .refine((v) => v.image == null || v.image === "" || isSafeMediaUrl(v.image), {
    message: "Profile photo must be an http(s) URL or an uploaded file",
    path: ["image"],
  })
  .refine((v) => v.bannerImage == null || v.bannerImage === "" || isSafeMediaUrl(v.bannerImage), {
    message: "Profile banner must be an http(s) URL or an uploaded file",
    path: ["bannerImage"],
  });

export const userProfileNoteSchema = z.object({
  note: z.string().max(500, "Note cannot exceed 500 characters"),
});

/* ── Contacts ────────────────────────────────────────────────────────────── */

/** Add a single person to your saved contacts by their user id. */
export const addContactSchema = z.object({
  userId: z.uuid("userId must be a valid user id"),
});

/** One imported address-book entry, matched against MatChat by email/username. */
export const importContactSchema = z
  .object({
    email: z
      .union([
        z.string().trim().email("Not a valid email").max(254),
        z.literal("").transform(() => undefined),
      ])
      .optional(),
    username: z.string().trim().max(64).optional(),
  })
  .refine((d) => d.email || d.username, {
    message: "Each contact needs an email or username",
    path: ["_"],
  });

/** Cap a single import (address books can be large, but stay bounded). */
export const MAX_IMPORT_CONTACTS = 500;

/** Import an address book (vCard/CSV) and save the people who are on MatChat. */
export const importContactsSchema = z.object({
  people: z.array(importContactSchema).min(1, "No contacts to import").max(MAX_IMPORT_CONTACTS),
});

/**
 * Forward a message into other chats.
 *
 * Targets are uuids and capped; the route still checks membership on every one
 * of them — this only rejects the obviously malformed before touching the DB.
 */
export const forwardMessageSchema = z.object({
  chatIds: z
    .array(z.uuid("Each target must be a valid chat id"))
    .min(1, "Pick at least one chat")
    .max(MAX_FORWARD_TARGETS, `You can forward to at most ${MAX_FORWARD_TARGETS} chats at once`),
});

/** Query for the window of messages surrounding one message (jump-to). */
export const messageContextQuerySchema = z.object({
  chatId: z.uuid("chatId must be a valid chat id"),
  messageId: z.uuid("messageId must be a valid message id"),
  radius: z.coerce.number().int().min(1).max(MAX_MESSAGES_PER_PAGE).optional(),
});

/**
 * GET /api/messages/thread — one thread: its root, a page of replies, the total.
 *
 * `limit` bounds the reply page; the root is always returned even when the page is
 * empty, because "there are no replies yet" is a state the panel has to render (the
 * composer is inside it) rather than an error.
 */
export const threadQuerySchema = z.object({
  rootId: z.uuid("rootId must be a valid message id"),
  limit: z.coerce.number().int().min(1).max(MAX_MESSAGES_PER_PAGE).optional(),
  /** Keyset cursor for older replies inside the thread. */
  before: z.iso.datetime("before must be an ISO-8601 timestamp").optional(),
  beforeId: z.uuid("beforeId must be a valid message id").optional(),
}).refine((v) => (v.before == null) === (v.beforeId == null), {
  message: "before and beforeId must be provided together",
  path: ["before"],
});

/** Edit a saved contact's private nickname/note. */
export const updateContactSchema = z.object({
  nickname: z.string().trim().max(64, "Nickname cannot exceed 64 characters").optional(),
  note: z.string().trim().max(500, "Note cannot exceed 500 characters").optional(),
});

/**
 * Update a group's description, photo and/or permissions. Every field is
 * optional; at least one must be present so an empty PATCH is a clear 400
 * rather than a silent no-op.
 */
export const updateGroupSchema = z
  .object({
    description: z
      .string()
      .trim()
      .max(MAX_GROUP_DESCRIPTION, `Description cannot exceed ${MAX_GROUP_DESCRIPTION} characters`)
      .nullable()
      .optional(),
    // An object-storage key produced by /api/uploads, or null to clear it.
    image: z.string().trim().max(512).nullable().optional(),
    onlyAdminsPost: z.boolean().optional(),
    allowMembersEdit: z.boolean().optional(),
  })
  .refine((d) => Object.keys(d).length > 0, { message: "Nothing to update" });

/** Mint an invite link. Both limits are optional (null = unlimited/never). */
export const createInviteSchema = z.object({
  /** Minutes from now until the link stops working. */
  expiresInMinutes: z.number().int().positive().max(60 * 24 * 365).nullable().optional(),
  maxUses: z.number().int().positive().max(1000).nullable().optional(),
});

/** An invite code as it appears in a link. */
export const inviteCodeSchema = z
  .string()
  .trim()
  .min(8, "Invalid invite code")
  .max(64, "Invalid invite code")
  .regex(/^[A-Za-z0-9_-]+$/, "Invalid invite code");

/**
 * Update a channel's description, photo and/or visibility. Mirrors
 * updateGroupSchema but swaps the group permissions for the public/private
 * flag, which is the only setting a broadcast channel has.
 */
export const updateChannelSchema = z
  .object({
    description: z
      .string()
      .trim()
      .max(MAX_GROUP_DESCRIPTION, `Description cannot exceed ${MAX_GROUP_DESCRIPTION} characters`)
      .nullable()
      .optional(),
    image: z.string().trim().max(512).nullable().optional(),
    isPublic: z.boolean().optional(),
  })
  .refine((d) => Object.keys(d).length > 0, { message: "Nothing to update" });

/** Report which channel posts the reader has seen. */
export const recordViewsSchema = z.object({
  messageIds: z
    .array(z.uuid("Each message must be a valid id"))
    .min(1, "Nothing to record")
    .max(MAX_MESSAGES_PER_PAGE, "Too many messages in one report"),
});

/**
 * Redeeming a recovery code to set a new two-step passcode.
 *
 * The code is accepted in whatever shape it was pasted from (see
 * `normalizeRecoveryCode` in lib/recovery-codes.ts), so the bound here is on the
 * *input*, not the canonical form: allow a few stray characters, refuse a blob.
 */
export const twoStepRecoverSchema = z.object({
  code: z.string().trim().min(10, "Recovery codes are 15 characters").max(24),
  password: z
    .string()
    .min(PASSWORD_MIN_LENGTH, `Password must be at least ${PASSWORD_MIN_LENGTH} characters`)
    .max(PASSWORD_MAX_LENGTH),
});

/** Body of `POST /api/security/two-step/recovery` — regenerate the code set. */
export const recoveryCodesRegenerateSchema = z.object({
  /** How many to mint, so a user printing them on paper can ask for more. */
  count: z.coerce.number().int().min(5).max(20).optional(),
});

/**
 * Creating a poll in a chat.
 *
 * WHY THE OPTION COUNT IS BOUNDED BOTH WAYS — a 2-option minimum is obvious; the
 * 10-option ceiling is what keeps a poll inside one bubble on a phone, and it is
 * also the number that makes `pollSummariesForMessages` and the per-vote tally a
 * fixed-size job instead of something a curious attacker can grow.
 *
 * `allowMultiple` is the only voting rule stored: with it false, `setPollVotes`
 * refuses a ballot of two options, so the rule is enforced where the write
 * happens and not in whatever the composer rendered.
 */
export const createPollSchema = z
  .object({
    question: z.string().trim().min(3, "Ask a real question").max(200, "A poll question is 200 characters at most"),
    options: z
      .array(z.string().trim().min(1, "Empty option").max(100, "Options are 100 characters at most"))
      .min(2, "A poll needs at least two options")
      .max(10, "A poll has at most 10 options"),
    allowMultiple: z.boolean().optional(),
    anonymous: z.boolean().optional(),
    closesAt: z.iso.datetime({ offset: true }).nullable().optional().refine((value) => !value || (new Date(value).getTime() > Date.now() + 30_000 && new Date(value).getTime() < Date.now() + 366 * 86400_000), "Choose a closing time between 30 seconds and one year from now"),
    replyToId: z.uuid("replyToId must be a valid message id").nullable().optional(),
    clientKey: z.uuid("clientKey must be a valid uuid").optional(),
  })
  .refine((d) => new Set(d.options.map((o) => o.toLowerCase())).size === d.options.length, {
    message: "Options must be different from each other",
  });

/** One ballot. An empty array retracts the vote. */
export const pollVoteSchema = z.object({
  options: z
    .array(z.number().int("Option indexes are whole numbers").min(0).max(9))
    .max(10, "A poll has at most 10 options"),
});

/**
 * A pin drop. Coordinates are checked, not trusted: they are stored as numbers
 * and rendered as a link, and an out-of-range latitude is a client bug we would
 * rather see fail loudly than a marker plotted in the Pacific.
 */
export const sendLocationSchema = z.object({
  chatId: z.uuid("chatId must be a valid chat id"),
  latitude: z.number().min(-90).max(90, "Latitude must be between -90 and 90"),
  longitude: z.number().min(-180).max(180, "Longitude must be between -180 and 180"),
  label: z.string().trim().max(120, "A place name is 120 characters at most").optional(),
  replyToId: z.uuid("replyToId must be a valid message id").nullable().optional(),
  clientKey: z.uuid("clientKey must be a valid uuid").optional(),
});

/** Filing an abuse report. */
export const createReportSchema = z.object({
  targetType: z.enum(["user", "message", "chat"]),
  targetId: z.uuid("targetId must be a valid id"),
  /**
   * A fixed list, never free text in this field: it is what the queue is sorted
   * and counted by. Anything the reporter wants to add goes in `details`, which is
   * never rendered to anyone but an operator.
   */
  reason: z.enum(["spam", "harassment", "hate", "violence", "sexual_content", "scam", "other"]),
  details: z.string().trim().max(500, "Please keep the details under 500 characters").optional(),
});

/** Queue a send for later. */
export const scheduleMessageSchema = z.object({
  chatId: z.uuid("chatId must be a valid chat id"),
  content: z.string().trim().min(1, "Nothing to send").max(MAX_MESSAGE_LENGTH),
  /*
   * `offset: true` on purpose. Without it zod insists on a `Z` suffix, so
   * `…T09:00:00+02:00` — a perfectly ordinary ISO-8601 instant, and what an API
   * client or a curl user writes by hand — was refused with "Invalid request
   * body". The instant is the same moment either way; the route parses it with
   * `new Date(...)` and stores an absolute timestamp.
   */
  scheduledAt: z.iso.datetime({
    offset: true,
    error: "scheduledAt must be an ISO-8601 timestamp",
  }),
  replyToId: z.uuid("replyToId must be a valid message id").nullable().optional(),
})
  .refine((d) => new Date(d.scheduledAt).getTime() - Date.now() > 30_000, {
    message: "Schedule at least 30 seconds ahead",
  })
  .refine((d) => new Date(d.scheduledAt).getTime() - Date.now() < 1000 * 60 * 60 * 24 * 366, {
    message: "That is too far in the future",
  });

/**
 * Save a composer draft. The content is deliberately NOT trimmed: a draft is the
 * user's un-sent text, and dropping their indentation or trailing newlines before
 * they come back to it would be its own kind of data loss. The emptiness check —
 * and therefore the row clear — happens in the query layer.
 */
/**
 * A draft is a message the user has not committed to, so its parts are the same
 * parts a message has — text, a reply quote, attachments — minus anything that
 * only exists once the message does (an idempotency key, a timer). Content is
 * deliberately not trimmed here: a draft's leading whitespace and newlines are
 * the user's, and `saveDraft` alone decides what counts as "empty".
 */
export const draftSchema = z.object({
  content: z.string().max(MAX_MESSAGE_LENGTH, `A draft is at most ${MAX_MESSAGE_LENGTH} characters`),
  replyToId: z.uuid("replyToId must be a valid message id").nullable().optional(),
  attachments: z.array(attachmentMetaSchema).max(30).optional(),
});

/**
 * Admin resolution of a report — and the only thing an operator may do through the
 * API: record the decision and who made it.
 *
 * There is deliberately no `suspend`, no `delete`, no `mute` field here, and that is
 * not modesty, it is honesty. `users.account_status` is read in exactly one place in
 * this app — when listing people in search — so an admin "suspend" button would flip
 * a column that changes nothing the suspended person's client notices: their session
 * still resolves, their sends still post. A control that lies is worse than no
 * control, because the operator believes they acted. Real enforcement needs a status
 * check in session resolution plus a sign-in refusal, which is a change to the auth
 * core rather than to this endpoint, and is recorded as the remaining work for it.
 */
export const resolveReportSchema = z.object({
  status: z.enum(["dismissed", "actioned"]),
});
