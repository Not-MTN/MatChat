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
   Bytes prefer to live outside the database — in S3-compatible object storage
   or on the local disk. When neither is available (e.g. Vercel without bucket
   credentials), the Postgres file_blobs fallback takes over, and uploads are
   capped much lower so giant files can't bloat the database. Values are bytes. */
export const MAX_UPLOAD_BYTES = {
  image: 20 * 1024 * 1024,
  video: 200 * 1024 * 1024,
  audio: 60 * 1024 * 1024,
  document: 30 * 1024 * 1024,
  voice: 12 * 1024 * 1024,
  videoMessage: 100 * 1024 * 1024,
} as const;

/**
 * Ceiling for uploads stored in the Postgres fallback (no S3 config and a
 * read-only filesystem). Covers photos, voice notes, songs and documents
 * comfortably; large videos need object storage — see docs/FILE_STORAGE_SETUP.md.
 */
export const MAX_DB_BACKED_UPLOAD_BYTES = 25 * 1024 * 1024;

/** The kind an uploaded file maps to (mirrors message/attachment kinds). */
export type AttachmentKind =
  | "photo"
  | "video"
  | "audio"
  | "document"
  | "voice"
  | "video_message";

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
