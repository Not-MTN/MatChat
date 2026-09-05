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
export const MAX_SEARCH_RESULTS = 20;
export const DEFAULT_SEARCH_RESULTS = 10;

/** Hard cap on a single message body. Stored in a `text` column, so this is a
 *  product/abuse limit rather than a database one. */
export const MAX_MESSAGE_LENGTH = 4000;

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

/** The kind an uploaded file maps to (mirrors message/attachment kinds). */
export type AttachmentKind =
  | "photo"
  | "video"
  | "audio"
  | "document"
  | "voice"
  | "video_message"
  /** A profile picture. Counted against the image ceiling. */
  | "avatar";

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
    case "video": return MAX_UPLOAD_BYTES.video;
    case "audio": return MAX_UPLOAD_BYTES.audio;
    case "voice": return MAX_UPLOAD_BYTES.voice;
    case "video_message": return MAX_UPLOAD_BYTES.videoMessage;
    default: return MAX_UPLOAD_BYTES.document;
  }
}

/**
 * Polling intervals. These are what make conversations feel live: there is no
 * push transport yet, so an open thread asks for anything new every couple of
 * seconds and the chat list refreshes more lazily.
 *
 * Polling pauses automatically when the tab is backgrounded
 * (refetchIntervalInBackground: false), so idle clients cost nothing.
 */
export const MESSAGES_POLL_MS = 2000;
export const CHATS_POLL_MS = 5000;
export const SEARCH_DEBOUNCE_MS = 250;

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
