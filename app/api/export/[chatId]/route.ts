import { eq } from "drizzle-orm";
import { NextResponse } from "next/server";
import { z } from "zod";
import { db, type Db } from "@/lib/db";
import { users } from "@/db/schema";
import { enforceLimit } from "@/lib/rate-limit";
import { directChatPeer, expireTimedMedia, getChatBrief, isParticipant, isSecretChat } from "@/lib/queries";
import { chatTitle } from "@/lib/chat-format";
import { badRequest, forbidden, requireUnlockedUser } from "@/lib/api";
import {
  EXPORT_PAGE_SIZE,
  exportChatPages,
  exportMessageJson,
  messageTextLine,
  safeDownloadFilename,
} from "@/lib/export";

/**
 * GET /api/export/[chatId]?format=json|txt — download the whole chat.
 *
 * The two properties that define it, and that this route must never lose:
 *
 *   1. Membership before bytes. Every row passes through `listMessagesSince`,
 *      the same reader the thread polls with, and that reader already withholds
 *      what a participant must not see: the caption of a timed message that
 *      nobody has opened yet, the content of a deleted message, and spoiler
 *      text (the serializer seals it — an export is a forwarded file, and
 *      spoilers stay sealed in anything that can be forwarded). Exporting is
 *      only ever as powerful as reading, because it literally reuses reading.
 *
 *   2. An export is a file you forward. Attachments are written as metadata
 *      (type, filename, size, mime type) and never as storage keys or signed
 *      URLs, which would hand the recipient — and everyone they forward to —
 *      access to files in a chat they are not part of.
 *
 * The download is streamed page by page, so a 20,000-message chat does not
 * have to fit in memory to be saved; the `chatExport` limit is the trip wire
 * against someone scripting bulk dumps of every chat they belong to.
 */

async function exportTitle(db: Db, chatId: string, userId: string): Promise<string> {
  const brief = await getChatBrief(db, chatId);
  if (!brief) return "chat";
  const peer =
    brief.type === "direct" ? await directChatPeer(db, chatId, userId) : null;
  if (!peer) return chatTitle({ name: brief.name, peer: null });
  const [row] = await db
    .select({ id: users.id, username: users.username, name: users.name, displayName: users.displayName })
    .from(users)
    .where(eq(users.id, peer))
    .limit(1);
  if (!row) return chatTitle({ name: brief.name, peer: null });
  return chatTitle({
    name: brief.name,
    peer: {
      id: row.id,
      username: row.username,
      name: row.name,
      displayName: row.displayName,
      image: null,
      bio: null,
      isOnline: false,
      lastSeen: null,
    },
  });
}

export async function GET(req: Request, ctx: { params: Promise<{ chatId: string }> }) {
  const gate = await requireUnlockedUser(req);
  if (!gate.ok) return gate.response;
  const user = gate.user;

  const limited = await enforceLimit(db, "chatExport", `user:${user.id}`);
  if (limited) return limited;

  const { chatId } = await ctx.params;
  if (!z.uuid().safeParse(chatId).success) return badRequest("Invalid chat id");

  if (!(await isParticipant(db, chatId, user.id))) {
    // A chat that exists but is not yours reads as forbidden; one that does not
    // exist is indistinguishable from it, so a stranger cannot even probe ids.
    return forbidden();
  }

  // A secret chat's export would be a dump of ciphertext — the server cannot
  // decrypt it, and there is nothing useful or honest to write. Refused flatly
  // rather than emitting a file full of envelopes.
  if (await isSecretChat(db, chatId)) {
    return NextResponse.json(
      { error: "Secret chats can't be exported — the server never sees their contents" },
      { status: 403 }
    );
  }

  const format = new URL(req.url).searchParams.get("format") ?? "json";
  if (format !== "json" && format !== "txt") {
    return badRequest("Unknown export format (use \"json\" or \"txt\")");
  }

  // Same sweep the thread reader runs: an expired timed message must not ride
  // an export out of the chat after its viewing window has closed.
  await expireTimedMedia(db, chatId);

  const title = await exportTitle(db, chatId, user.id);
  const filename = safeDownloadFilename(title, format);
  const contentType = format === "json" ? "application/json; charset=utf-8" : "text/plain; charset=utf-8";

  const encoder = new TextEncoder();
  const stream = new ReadableStream<Uint8Array>({
    async start(controller) {
      const write = (s: string) => controller.enqueue(encoder.encode(s));
      try {
        if (format === "json") {
          write(`{"chatId":${JSON.stringify(chatId)},"exportedAt":${JSON.stringify(new Date().toISOString())},"messages":[`);
          let first = true;
          for await (const page of exportChatPages(db, chatId, user.id, EXPORT_PAGE_SIZE)) {
            for (const row of page) {
              write(`${first ? "" : ","}${JSON.stringify(exportMessageJson(row))}`);
              first = false;
            }
          }
          write("]}");
        } else {
          for await (const page of exportChatPages(db, chatId, user.id, EXPORT_PAGE_SIZE)) {
            for (const row of page) write(`${messageTextLine(row, user.id)}\n`);
          }
        }
        controller.close();
      } catch (err) {
        controller.error(err);
      }
    },
  });

  return new Response(stream, {
    headers: {
      "Content-Type": contentType,
      "Content-Disposition": `attachment; filename="${filename}"`,
      "Cache-Control": "no-store",
    },
  });
}
