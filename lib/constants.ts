/**
 * Limits shared by the server query layer, request validation, and client code.
 *
 * This module must stay dependency-free: lib/queries.ts imports Drizzle and the
 * database schema, so client components cannot import it. Anything both sides
 * need to agree on belongs here instead of being duplicated.
 */

/** Messages returned per thread load / poll. */
export const MAX_MESSAGES_PER_PAGE = 100;
export const DEFAULT_MESSAGES_PER_PAGE = 50;

/** User search. */
export const MIN_SEARCH_QUERY = 2;

/**
 * How much of a message body travels in a chat-list preview.
 *
 * The sidebar shows one clamped line, so anything beyond this is paid for on
 * every poll and then thrown away by the renderer. Deliberately generous: it is
 * a payload guard against pathological messages, not a display limit.
 */
export const LAST_MESSAGE_PREVIEW_CHARS = 160;
export const MAX_SEARCH_RESULTS = 20;
export const DEFAULT_SEARCH_RESULTS = 10;

/**
 * How many chats a user may pin. Telegram-style ceiling: beyond this a new pin
 * is refused (server-side, not just hidden in the UI) until one is unpinned.
 */
export const MAX_PINNED_CHATS = 5;
/** Durations (seconds) a timed/self-destructing photo or video may use. */
export const TIMED_MEDIA_OPTIONS = [5, 10, 30, 60] as const;
/** Message kinds that may carry a timed/self-destruct timer. */
export const TIMED_MEDIA_KINDS = ["photo", "video", "video_message"] as const;

/** A single message can notify at most this many mentioned people. */
export const MAX_MENTIONS_PER_MESSAGE = 20;
/** How many chats one forward action may target at once. */
export const MAX_FORWARD_TARGETS = 10;

/** The special self-chat every user gets: notes, links and forwarded media. */
export const SAVED_CHAT_TYPE = "saved";
export const SAVED_CHAT_NAME = "Saved Messages";

/** End-to-end encrypted one-to-one chat type. */
export const SECRET_CHAT_TYPE = "secret";

/**
 * Hard cap on a single message body. Stored in a `text` column, so this is a
 *  product/abuse limit rather than a database one.
 *
 * This is the PLAINTEXT cap. In a secret chat the same 4000 characters travel
 * as an AES-GCM envelope (base64 of the ciphertext, plus a 12-byte IV and the
 * JSON wrapper), which is necessarily longer than the text it protects — so the
 * wire cap for secret-chat content is `MAX_SECRET_CONTENT_LENGTH` below, and
 * this constant remains the cap on what a human may type.
 */
export const MAX_MESSAGE_LENGTH = 4000;

/**
 * The largest a secret-chat `content` field may be on the wire.
 *
 * It is the envelope size for a worst-case `MAX_MESSAGE_LENGTH` message:
 * 4000 × 4 UTF-8 bytes of ciphertext base64 (~21336 chars) plus the IV and the
 * JSON wrapper. The server can only ever see the envelope, so this — not
 * `MAX_MESSAGE_LENGTH` — is what it enforces on the stored column.
 */
export const MAX_SECRET_CONTENT_LENGTH = 22_000;

/**
 * The lock-screen / chat-list preview for a message whose plaintext the server
 * never saw.
 *
 * Why it is a fixed label and not an encrypted preview. The idea was tried on
 * paper and rejected, for five reasons that all have to be solved at once:
 *
 *   1. Only a device can build the preview. The server holds the envelope, so
 *      the sender's client would have to seal a SECOND ciphertext — one for the
 *      message, one for its preview — and send both.
 *   2. It could only ever work in a 1:1 chat. A push body is the same bytes for
 *      every subscriber, so one ciphertext cannot be addressed to several
 *      recipients with different keys.
 *   3. The service worker would have to hold the private key. Decrypting in the
 *      SW means giving a background process — with no UI, no verification prompt
 *      and no way to notice a changed key — read access to
 *      `matchat.secretChatKeys.v1` and the whole ratchet: the chain position, the
 *      epoch, the checkpoint walk. public/sw.js is deliberately inert today
 *      (no fetch interception, no storage, no crypto) and scripts/verify.ts
 *      asserts it stays that way. That is the invariant this would break.
 *   4. Push payloads are truncated to fit a byte budget (see `fitPushPayload`),
 *      which cuts the body mid-string and appends an ellipsis — silently
 *      destroying a ciphertext. The budget logic would have to learn that an
 *      opaque field cannot be shortened, only dropped.
 *   5. It puts secret text on a lock screen, which is where a message that
 *      "the server cannot read" is least wanted.
 *
 * The cost of all five is a standing key-holder in the background; the benefit
 * is a nicer lock screen. So the label stays a label. If this is ever revisited,
 * the shape that survives 1–4 is a per-recipient preview blob sealed by the
 * sender and decrypted by the PAGE on notification click, not by the SW — which
 * is a different feature (a preview after unlock) and not this one.
 */
export const SECRET_MESSAGE_PREVIEW = "\u{1F512} Secret message";

/* ── Groups ──────────────────────────────────────────────────────────────── */
/** Maximum group name length. */
export const MAX_GROUP_NAME = 64;
/** Hard cap on group members (including the creator/owner). */
export const MAX_GROUP_MEMBERS = 50;
/** Group name minimum (must be non-empty after trimming). */
export const MIN_GROUP_NAME = 1;

/* ── Attachments ────────────────────────────────────────────────────────────
   Bytes are never stored in the database — only small metadata rows. Per-type
   ceilings keep a single request (and its body held in memory / handed to
   object storage) from running away. Values are bytes. */
export const MAX_UPLOAD_BYTES = {
  image: 20 * 1024 * 1024,
  video: 200 * 1024 * 1024,
  audio: 60 * 1024 * 1024,
  document: 30 * 1024 * 1024,
  voice: 12 * 1024 * 1024,
  videoMessage: 100 * 1024 * 1024,
} as const;

/**
 * The largest upload any kind permits. Used as a cheap pre-flight bound on a
 * request body before it is parsed; the per-kind limit still applies after.
 */
export const MAX_ANY_UPLOAD_BYTES = Math.max(
  ...Object.values(MAX_UPLOAD_BYTES)
);

/** The kind an uploaded file maps to (mirrors message/attachment kinds). */
export type AttachmentKind =
  | "photo"
  | "video"
  | "audio"
  | "document"
  | "voice"
  | "video_message"
  /** A profile picture. Counted against the image ceiling. */
  | "avatar"
  /** Hosted stickers/GIFs: never uploaded, but share the image ceiling if they ever are. */
  | "sticker"
  | "gif";

/** Maps a browser File to the attachment kind we treat it as. */
export function classifyFile(mime: string, isVoice?: boolean): AttachmentKind {
  if (isVoice) return "voice";
  if (mime.startsWith("image/")) return "photo";
  if (mime.startsWith("video/")) return "video";
  if (mime.startsWith("audio/")) return "audio";
  return "document";
}

export function maxBytesFor(kind: AttachmentKind): number {
  switch (kind) {
    case "photo": return MAX_UPLOAD_BYTES.image;
    case "avatar": return MAX_UPLOAD_BYTES.image;
    case "sticker": return MAX_UPLOAD_BYTES.image;
    case "gif": return MAX_UPLOAD_BYTES.image;
    case "video": return MAX_UPLOAD_BYTES.video;
    case "audio": return MAX_UPLOAD_BYTES.audio;
    case "voice": return MAX_UPLOAD_BYTES.voice;
    case "video_message": return MAX_UPLOAD_BYTES.videoMessage;
    default: return MAX_UPLOAD_BYTES.document;
  }
}

/**
 * Polling intervals — the FALLBACK path.
 *
 * Realtime now arrives over SSE (/api/events). Polling is kept, not deleted,
 * because a stream can fail for reasons the app does not control: a corporate
 * proxy that buffers text/event-stream, a browser at its per-origin connection
 * limit, or a platform that refuses long responses. When the stream is healthy
 * the client backs these intervals off to the "idle" values below; when it is
 * not, it falls back to these, and the app behaves exactly as it did before.
 *
 * Polling pauses automatically when the tab is backgrounded
 * (refetchIntervalInBackground: false), so idle clients cost nothing.
 */
export const MESSAGES_POLL_MS = 900;
export const CHATS_POLL_MS = 2500;

/**
 * Intervals used WHILE the SSE stream is connected.
 *
 * Not zero, deliberately. The stream tells us "something changed", and a missed
 * event is invisible to the user until something else triggers a refetch, so a
 * slow background reconcile is cheap insurance against a permanently stale
 * thread. At these rates it is a correctness backstop, not the update path.
 *
 * They were raised from 12s/20s to 20s/30s once the app was confirmed to be
 * live-streamed end to end: with a stream that replays from a cursor on
 * reconnect, three reconcile passes a minute is already more insurance than the
 * failure it insures against.
 */
export const MESSAGES_IDLE_POLL_MS = 20_000;
export const CHATS_IDLE_POLL_MS = 30_000;

/* ── Realtime (SSE) ──────────────────────────────────────────────────────── */

/**
 * How often an open stream re-checks the database for changes made by *another*
 * server instance (see lib/realtime.ts: the Neon HTTP driver rules out
 * LISTEN/NOTIFY, so cross-instance fan-out is polled server-side).
 *
 * This runs per connected client, so it is the main cost of the design. Kept
 * well above the old 2s client poll: the in-process bus already covers the
 * common case instantly, and moving the check server-side means one small
 * indexed aggregate instead of a full message fetch over the network.
 */
export const SSE_DB_TICK_MS = 1_500;

/**
 * Rows a stream will deliver in one catch-up burst after a reconnect.
 *
 * Bounded deliberately: a client that was offline for a day should get its
 * recent events and then move on, not have a megabyte of JSON pushed at it while
 * react-query is refetching the same chats anyway. The caller loops, so nothing
 * is lost — only the pacing changes.
 */
export const SSE_REPLAY_PAGE = 200;

/** Keep-alive comment interval; must stay below typical 60s proxy idle timeouts. */
export const SSE_HEARTBEAT_MS = 12_000;

/**
 * How often an open stream asks whether any scheduled message has come due.
 *
 * This is the delivery trigger for a deployment with no scheduler of its own —
 * a Vercel Hobby app, where `vercel.json` cannot carry a sub-daily cron. An open
 * stream means somebody is using the app, which is precisely when a message
 * promised for 09:00 needs to arrive; the flush itself is one indexed read when
 * the queue is empty (see flushDueScheduled), so an idle stream costs almost
 * nothing and a busy one is throttled per process.
 *
 * Kept above SSE_DB_TICK_MS on purpose: this is a delivery cadence, not a
 * latency requirement, and "up to a quarter of a minute late" is inside what the
 * queue already tells the user to expect.
 */
export const SCHEDULED_FLUSH_TICK_MS = 15_000;

/**
 * Self-imposed stream lifetime. Serverless functions are killed at a hard limit;
 * closing first turns a truncated response into a clean EventSource reconnect.
 * Comfortably under the route's maxDuration of 300s.
 */
export const SSE_MAX_STREAM_MS = 240_000;
export const SEARCH_DEBOUNCE_MS = 250;

/* ── Typing indicators ───────────────────────────────────────────────────── */

/**
 * How often a continuously-typing client re-announces itself.
 *
 * Typing is a heartbeat, not a toggle: a browser that crashes mid-sentence
 * sends no "stopped", so the indicator has to expire on its own. Re-announcing
 * at this rate keeps it alive while someone is actually typing.
 */
export const TYPING_PING_MS = 2_000;

/**
 * How long a typing indicator survives without a refresh.
 *
 * Comfortably more than one ping interval so a slow request does not make the
 * indicator flicker, and short enough that a dead tab stops "typing" quickly.
 */
export const TYPING_TTL_MS = 5_500;

/**
 * How often the client reconciles typing against GET /api/typing.
 *
 * SSE is the instant path. This poll runs only while the realtime stream is
 * unavailable; it reconciles against the same in-process map the publisher
 * writes, never a database column.
 */
export const TYPING_POLL_MS = 1_200;

/* ── Presence ────────────────────────────────────────────────────────────── */

/**
 * How often an open client pings POST /api/presence.
 *
 * Shared with lib/chat-queries.ts (the heartbeat) so the threshold below can be
 * expressed as a multiple of it instead of being guessed in two places.
 */
export const PRESENCE_HEARTBEAT_MS = 25_000;

/**
 * How recent `users.last_seen` must be for a user to count as online.
 *
 * Presence is DERIVED from this timestamp, never from a stored boolean: a
 * browser that is closed, crashes, or loses its network sends no "goodbye", so
 * any flag-based model leaves people online forever (which is exactly the bug
 * this replaces). A timestamp comparison self-heals, needs no background job,
 * and gives every server instance the same answer.
 *
 * Two missed heartbeats plus a margin — long enough that a slow request or a
 * brief tab freeze does not flicker someone offline, short enough that closing
 * a tab clears presence in about a minute.
 */
export const PRESENCE_ONLINE_THRESHOLD_MS = PRESENCE_HEARTBEAT_MS * 2 + 10_000;

/**
 * How long a service message ("Ana added Ben", "Ben left") stays in the
 * transcript. These are useful immediately after the fact and only clutter
 * history afterwards, so they are pruned rather than kept forever.
 */
export const SYSTEM_MESSAGE_TTL_MS = 7 * 24 * 60 * 60 * 1000;

/** Length of the random half of an invite code. */
export const INVITE_CODE_BYTES = 12;

/** Cap on live (unrevoked) invite links per group. */
export const MAX_INVITES_PER_CHAT = 5;

/** Longest group description we accept. */
export const MAX_GROUP_DESCRIPTION = 500;

/**
 * Subscriber ceiling for a broadcast channel.
 *
 * Much higher than MAX_GROUP_MEMBERS: a group is a room where everyone talks
 * and 50 is already unwieldy, whereas a channel is an audience, and capping an
 * audience at 50 would defeat the point of having channels at all.
 */
export const MAX_CHANNEL_MEMBERS = 5000;

/*
 * Realtime event stream retention (lib/events.ts).
 *
 * Two windows because the rows age differently: a typing indicator describes a
 * moment and is worthless after a few seconds, while a message event has to stay
 * readable long enough that a client which was offline overnight can still catch
 * up on reconnect instead of refetching every chat. The typing window is the one
 * that keeps the table small on a busy instance; the message window is the one
 * that decides how long a disconnect may last before it costs a refetch.
 */
export const TYPING_EVENT_RETENTION_MS = 60 * 1000;
export const CHAT_EVENT_RETENTION_MS = 24 * 60 * 60 * 1000;

/**
 * How long an unfinished direct upload may sit before the cleanup job removes
 * the object. Must comfortably exceed the time a 200 MB file takes to upload on
 * a bad mobile connection — too short and the job starts deleting files that are
 * still in flight.
 */
export const UPLOAD_INTENT_TTL_MS = 60 * 60 * 1000;

/** Poll interval for a client that has lost its realtime stream and is catching up. */
export const EVENT_CATCHUP_MS = 2500;

/**
 * Retention windows for the maintenance job (lib/jobs.ts).
 *
 * Each is a judgement about *when a row stops being evidence and starts being
 * weight*, so they live next to the job that applies them rather than scattered
 * across the sweeps.
 */
/** Sign-in history: long enough to notice a slow credential-stuffing campaign. */
export const LOGIN_EVENT_RETENTION_MS = 90 * 24 * 60 * 60 * 1000;
/** Wider than the widest LIMITS window (1 h), so no decision can miss a bucket. */
export const RATE_LIMIT_RETENTION_MS = 6 * 60 * 60 * 1000;
/** Cached link previews: pages change, so this is a freshness choice, not a size one. */
export const LINK_PREVIEW_TTL_MS = 7 * 24 * 60 * 60 * 1000;

/**
 * How long a row is kept before the maintenance job removes it.
 *
 * Equal to the freshness window by design: the read path will not serve a preview
 * older than the TTL, so a row past that point is unreachable, and keeping it
 * would only grow the table. If a future change ever separates "serve" from
 * "keep" (say, showing a stale preview with a "cached" note), this is the constant
 * to change, not the read path.
 */
export const LINK_PREVIEW_RETENTION_MS = LINK_PREVIEW_TTL_MS;

/**
 * Message reminders that have already fired.
 *
 * The row is what the activity sheet lists, so it outlives the notification it
 * produced — but not forever: a reminder for a message nobody can scroll back to
 * is a row that only makes the due-scan slower. Thirty days is long enough to
 * come back from a holiday and still find what you meant to read.
 */
export const REMINDER_RETENTION_MS = 30 * 24 * 60 * 60 * 1000;

/**
 * Direct-call history.
 *
 * This is a "who called me and did I answer" list, not a call archive: the rows
 * are read as a recent inbox (the API returns the last 100), so the retention
 * only has to be longer than anyone's memory of a missed call.
 */
export const CALL_HISTORY_RETENTION_MS = 90 * 24 * 60 * 60 * 1000;
