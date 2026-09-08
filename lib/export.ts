import type { Db } from "@/lib/db";
import { MAX_MESSAGES_PER_PAGE } from "@/lib/constants";
import { getChatBrief, listMessagesBefore } from "@/lib/queries";
import type { MessageRow } from "@/lib/chat-format";
import { mediaLabel } from "@/lib/chat-format";

/**
 * "Give me my messages back."
 *
 * WHY A QUERY-PAGE EXPORT AND NOT ONE BIG SELECT — the thread already has a
 * keyset walker (`listMessagesBefore`), and reusing it means the export can
 * literally never see a row the reader could not see in the app: the same hydrator
 * applies the same per-viewer rules (timed media withheld, private scopes
 * respected, attachments signed for THIS user). A dedicated export query would be
 * faster by one round trip and would have to re-derive all of that correctly, in
 * the one place where getting it wrong is a leak rather than a glitch.
 *
 * The paging is capped. An export of a chat with 400,000 messages is a request that
 * dies in the middle, and a partial file that looks complete is worse than a
 * refusal — so `truncated` is reported in the payload itself, not only in a header.
 */
/*
 * The page size is not a performance knob — it is the largest page the data layer
 * will hand back. `listMessagesBefore` runs its limit through `normalizeLimit`, so
 * asking for 500 here RECEIVES 100, and the loop below stops as soon as a page
 * comes back short. Ask for more than the cap and you get a "complete" export of
 * the newest 100 messages: quiet, plausible, and wrong.
 */
export const EXPORT_PAGE_SIZE = MAX_MESSAGES_PER_PAGE;

/** The greatest uuid whose text form sorts after every real id: the keyset's "+∞". */
const MAX_UUID = "ffffffff-ffff-ffff-ffff-ffffffffffff";
export const EXPORT_MAX_ROWS = 20_000;

export type ChatExport = {
  chat: { id: string; title: string; type: string };
  exportedAt: string;
  /** Messages in the export, oldest first, after deleted rows are dropped. */
  messages: ExportEntry[];
  /** Rows that exist but were not written out, and why. */
  omitted: { deleted: number; timedMedia: number };
  truncated: boolean;
};

export type ExportEntry = {
  id: string;
  at: string;
  sender: string;
  type: string;
  text: string | null;
  replyToId: string | null;
  editedAt: string | null;
  attachments: { type: string; filename: string | null; size: number | null; mimeType: string | null }[];
};

export async function collectExport(
  db: Db,
  chatId: string,
  userId: string
): Promise<ChatExport | null> {
  const chat = await getChatBrief(db, chatId);
  if (!chat) return null;

  let collected = 0;
  let deleted = 0;
  let timed = 0;
  let truncated = false;
  // The first page asks for "everything older than", and the keyset's upper bound
  // is supplied by construction: (createdAt, id) < (one ms ahead, the largest
  // possible uuid) is every row in the chat. A plain `now` here would drop rows
  // created in the same millisecond as the export started — the newest message,
  // which is the one row nobody forgives an export for losing.
  let cursor = { createdAt: new Date(Date.now() + 1).toISOString(), id: MAX_UUID };

  /*
   * Pages arrive newest-page-first, and WITHIN a page rows are oldest-first (that
   * is what `listMessagesBefore` returns — the thread prepends them when you scroll
   * up). So each older page is *unshifted* in front of the ones already collected,
   * and the next cursor is the FIRST row of the page, not the last.
   *
   * Reading that backwards is the trap: walking the cursor off `page[page.length
   * - 1]` asks for "older than the newest thing I just read", which returns the
   * same page forever. It looks fine until a chat exceeds one page, and then it
   * looks like a slow request rather than the loop it is.
   */
  const pages: MessageRow[][] = [];
  const maxPages = Math.ceil(EXPORT_MAX_ROWS / EXPORT_PAGE_SIZE);

  for (let guard = 0; guard < maxPages; guard += 1) {
    const page = await listMessagesBefore(db, chatId, userId, cursor, EXPORT_PAGE_SIZE);
    if (page.length === 0) break;

    const kept: MessageRow[] = [];
    for (const row of page) {
      if (row.deletedAt) {
        deleted += 1;
        continue;
      }
      // A timed message nobody opened has no content to export — its body is
      // withheld from the reader too, so writing an empty stub would be a file
      // that lies about what the chat contained.
      if (row.timedSeconds && !row.timedOpenedAt && row.attachments.length === 0) {
        timed += 1;
        continue;
      }
      kept.push(row);
    }
    pages.unshift(kept);
    collected += page.length;

    cursor = { createdAt: page[0].createdAt, id: page[0].id };
    if (page.length < EXPORT_PAGE_SIZE) break;
    if (collected >= EXPORT_MAX_ROWS) {
      truncated = true;
      break;
    }
  }

  const entries: ExportEntry[] = pages
    .flat()
    .slice(0, EXPORT_MAX_ROWS)
    .map(
      (row): ExportEntry => ({
        id: row.id,
        at: row.createdAt,
        sender: row.senderName || row.senderUsername || "Unknown",
        type: row.type,
        text: row.content,
        replyToId: row.replyToId,
        editedAt: row.editedAt,
        attachments: row.attachments.map((a) => ({
          type: a.type,
          filename: a.filename ?? null,
          size: a.size ?? null,
          mimeType: a.mimeType ?? null,
        })),
      })
    );

  return {
    chat: {
      id: chat.id,
      // A direct chat has no name of its own, and putting a stranger's id in the
      // header of the file nobody asked for is worse than a plain label.
      title: chat.name ?? (chat.type === "direct" ? "Direct messages" : "Untitled"),
      type: chat.type,
    },
    exportedAt: new Date().toISOString(),
    messages: entries,
    omitted: { deleted, timedMedia: timed },
    truncated,
  };
}

/**
 * Plain text, because that is the format that still opens in 2040.
 *
 * One line per message with the timestamp in square brackets — a shape a person
 * can grep, diff and read in Notepad. Attachment rows keep their filename and
 * size; the bytes themselves are deliberately not fetched and inlined, because an
 * export that downloads 200 MB of video through a request would be an outage
 * dressed up as a feature.
 */
export function renderExportText(export_: ChatExport): string {
  const lines: string[] = [
    `MatChat export — ${export_.chat.title}`,
    `${export_.chat.type} · ${export_.messages.length} messages · exported ${export_.exportedAt}`,
    ...(export_.omitted.deleted > 0 ? [`${export_.omitted.deleted} deleted message(s) are not included`] : []),
    ...(export_.omitted.timedMedia > 0 ? [`${export_.omitted.timedMedia} unopened timed message(s) are not included`] : []),
    ...(export_.truncated ? [`TRUNCATED at ${EXPORT_MAX_ROWS} messages — this file is not the whole chat`] : []),
    "",
  ];

  for (const entry of export_.messages) {
    const when = entry.at.slice(0, 16).replace("T", " ");
    const body = entry.text?.trim() || mediaLabel(entry.type) || (entry.attachments[0]?.filename ?? "Attachment");
    lines.push(`[${when}] ${entry.sender}: ${body}`);
    for (const a of entry.attachments) {
      const size = a.size ? ` · ${Math.round(a.size / 1024)} KB` : "";
      lines.push(`           ↳ ${a.type}${a.filename ? ` ${a.filename}` : ""}${size}`);
    }
  }

  return lines.join("\n") + "\n";
}

/**
 * A download name that cannot become a header.
 *
 * The chat title is user text, and this function's output goes into
 * `Content-Disposition`, where a `"` ends the filename and a CR/LF ends the header
 * and starts whatever comes next. So: everything that is not a letter, digit, dash
 * or dot is dropped (not escaped — a filter you can reason about beats a quoting
 * rule you have to remember), the run is capped, and an empty result is a fixed
 * word rather than an empty filename.
 */
export function exportFilename(title: string, format: "json" | "txt", when = new Date()): string {
  const slug = title
    .normalize("NFKD")
    .replace(/[^A-Za-z0-9._-]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 40);
  const day = when.toISOString().slice(0, 10);
  return `matchat-${slug || "chat"}-${day}.${format}`;
}
