/**
 * Chat export — JSON or plain text, walked through the same paginated reader the
 * thread uses.
 *
 * The one property that matters: an export can never contain a message the
 * person exporting could not already read. That is achieved by NOT writing a
 * second query — `exportChatPages` walks `listMessagesSince`, which is the
 * poll/forward reader (membership is checked by the caller, exactly like the
 * messages route), so a row is exported if and only if the thread would render
 * it. Sealed timed media, deleted text and spoilers are therefore withheld
 * here for free, because the reader already withholds them.
 *
 * Serialization is also a security boundary in its own right: an attachment is
 * rendered as type + filename + size + mime type and NEVER as its storage key or
 * a signed URL — an export is a file the recipient forwards to people who are
 * not in the chat.
 */
import type { Db } from "@/lib/db";
import type { MessageRow, MessageAttachment } from "@/lib/chat-format";
import { attachmentLabel } from "@/lib/chat-format";
import { listMessagesSince } from "@/lib/queries";
import { plainTextOf } from "@/lib/message-entities";

/** How many rows one export page pulls — the thread reader's ceiling. */
export const EXPORT_PAGE_SIZE = 100;

/**
 * The origin keyset cursor: `(createdAt, id) > (Unix epoch, zero uuid)` matches
 * every real row (messages are stamped `now()`), so the first page starts at the
 * very first message.
 */
const EXPORT_CURSOR_ORIGIN = {
  createdAt: "1970-01-01T00:00:00.000Z",
  id: "00000000-0000-0000-0000-000000000000",
};

/**
 * Yield every message of a chat, oldest-first, one page at a time — the walk a
 * streaming response (or a test) can consume without holding the whole history
 * in memory.
 *
 * The caller must have verified membership first; this mirrors `listMessages`
 * and friends, which are membership-unaware and rely on the route for the gate.
 */
export async function* exportChatPages(
  db: Db,
  chatId: string,
  userId: string,
  pageSize: number = EXPORT_PAGE_SIZE
): AsyncGenerator<MessageRow[], void> {
  let after = EXPORT_CURSOR_ORIGIN;
  for (;;) {
    const page = await listMessagesSince(db, chatId, userId, after, pageSize);
    if (page.length === 0) return;
    yield page;
    if (page.length < pageSize) return;
    after = { createdAt: page[page.length - 1].createdAt, id: page[page.length - 1].id };
  }
}

/**
 * The attachment shape an export may carry: no `key`, no `url`, no storage
 * token — only what a person needs to know what was sent.
 */
export type ExportAttachment = {
  type: string;
  filename: string | null;
  size: number | null;
  mimeType: string | null;
};

export function exportAttachment(a: MessageAttachment): ExportAttachment {
  return { type: a.type, filename: a.filename, size: a.size, mimeType: a.mimeType };
}

/** One message as the JSON export writes it. */
export function exportMessageJson(row: MessageRow): Record<string, unknown> {
  // Music: export the (provider, trackId) ref + render snapshot, never a signed
  // stream URL that could be rehosted. sourceUrl/previewUrl are provider CDN
  // paths (or same-origin file refs for matchat) — safe to include as metadata.
  const music =
    row.type === "music" && row.metadata && typeof row.metadata === "object"
      ? (row.metadata as { music?: unknown }).music ?? null
      : null;
  return {
    id: row.id,
    createdAt: row.createdAt,
    sender: { username: row.senderUsername, name: row.senderName },
    type: row.type,
    // Markers stripped, spoiler content sealed: an export is a no-reveal surface.
    content: row.content == null ? null : plainTextOf(row.content),
    editedAt: row.editedAt,
    deleted: row.deletedAt != null,
    isForwarded: row.isForwarded,
    forwardedFromName: row.forwardedFromName,
    attachments: (row.attachments ?? []).map(exportAttachment),
    ...(music ? { music } : {}),
  };
}

/** Human-readable byte size for the text export's attachment notes. */
function humanSize(bytes: number | null): string | null {
  if (bytes == null || bytes < 0) return null;
  if (bytes < 1024) return `${bytes} B`;
  const units = ["KB", "MB", "GB"];
  let value = bytes;
  let unit = "B";
  for (const u of units) {
    if (value < 1024) break;
    value /= 1024;
    unit = u;
  }
  return `${value >= 10 ? value.toFixed(0) : value.toFixed(1)} ${unit}`;
}

/** The attachment clause of a text-export line, e.g. `Photo — IMG_1.jpg (2.3 MB)`. */
function attachmentText(a: MessageAttachment): string {
  const label = attachmentLabel(a);
  const name = a.filename ? ` — ${a.filename}` : "";
  const size = humanSize(a.size);
  return `${label}${name}${size ? ` (${size})` : ""}`;
}

/** One line of the text export for one message. */
export function messageTextLine(row: MessageRow, viewerId: string): string {
  const stamp = new Date(row.createdAt).toISOString().slice(0, 19).replace("T", " ");
  const who =
    row.senderId === viewerId
      ? "You"
      : row.senderName || (row.senderUsername ? `@${row.senderUsername}` : "Someone");

  if (row.deletedAt != null) {
    return `[${stamp}] ${who}: This message was deleted`;
  }

  const parts: string[] = [];
  const body = row.content == null ? "" : plainTextOf(row.content);
  if (body.trim()) parts.push(body);
  if (row.type === "music" && row.metadata && typeof row.metadata === "object") {
    const m = (row.metadata as { music?: { title?: string; artist?: string; provider?: string; trackId?: string } }).music;
    if (m?.title && m?.artist) {
      parts.push(`🎵 ${m.title} — ${m.artist}${m.provider && m.trackId ? ` [${m.provider}:${m.trackId}]` : ""}`);
    } else {
      parts.push("🎵 Music");
    }
  }
  for (const a of row.attachments ?? []) parts.push(attachmentText(a));
  const text = parts.length ? parts.join(" · ") : "(no text)";

  return row.isForwarded
    ? `[${stamp}] ${who} (forwarded from ${row.forwardedFromName ?? "someone"}): ${text}`
    : `[${stamp}] ${who}: ${text}`;
}

/**
 * A `Content-Disposition` filename that cannot inject a header.
 *
 * Everything that is not a letter, digit, underscore or hyphen is folded to `-`
 * (diacritics are decomposed off first, so `Séance` stays readable as `Seance`),
 * which removes the characters a header injection needs — quotes, CR/LF, colons,
 * slashes, spaces — before the value is ever quoted.
 */
export function safeDownloadFilename(title: string | null | undefined, ext: "json" | "txt"): string {
  const base = (title ?? "")
    .normalize("NFKD")
    .replace(/\p{M}+/gu, "")
    .replace(/[^a-zA-Z0-9_-]+/g, "-")
    .replace(/-{2,}/g, "-")
    .replace(/^[-_]+|[-_]+$/g, "")
    .slice(0, 60);
  return `${base || "chat"}.${ext}`;
}
