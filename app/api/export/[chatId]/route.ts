import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { db } from "@/lib/db";
import { badRequest, forbidden, readQuery, requireUnlockedUser } from "@/lib/api";
import { enforceLimit } from "@/lib/rate-limit";
import { isParticipant } from "@/lib/queries";
import { collectExport, exportFilename, renderExportText } from "@/lib/export";
import { logger } from "@/lib/log";

/**
 * GET /api/export/[chatId]?format=json|txt — this chat, as a file.
 *
 * Authorization is one check and it is the same one the thread uses
 * (`isParticipant`), run before any message is read. That is the whole design:
 * an export is not a privileged view, it is the view you already have, written to
 * disk. Nothing here bypasses a private scope, an unopened timed message, or a
 * block — those decisions live in the hydrator the export calls.
 *
 * `Content-Disposition` uses a filename built from the chat title, so the title is
 * filtered to a safe alphabet first (see exportFilename): a `"` or a CRLF in a
 * group called `x"` would otherwise let a chat name inject headers into the
 * response that its members download.
 */
const exportQuerySchema = z.object({
  format: z.enum(["json", "txt"]).default("json"),
});

export async function GET(req: NextRequest, ctx: { params: Promise<{ chatId: string }> }) {
  const gate = await requireUnlockedUser(req);
  if (!gate.ok) return gate.response;
  const user = gate.user;

  const resolved = await ctx.params;
  const raw = Array.isArray(resolved.chatId) ? resolved.chatId[0] : resolved.chatId;
  const chatParse = z.uuid().safeParse(raw);
  if (!chatParse.success) return badRequest("Invalid chat id");
  const chatId = chatParse.data;

  const limited = await enforceLimit(db, "chatExport", `user:${user.id}`);
  if (limited) return limited;

  const parsed = readQuery(req, exportQuerySchema);
  if (!parsed.ok) return parsed.response;
  const { format } = parsed.data;

  if (!(await isParticipant(db, chatId, user.id))) return forbidden();

  const data = await collectExport(db, chatId, user.id);
  if (!data) return NextResponse.json({ error: "Chat not found" }, { status: 404 });

  const filename = exportFilename(data.chat.title, format);
  const headers = {
    "Content-Disposition": `attachment; filename="${filename}"`,
    // A file you asked for once is not a file to revalidate: no-store keeps it out
    // of any shared cache, where a whole conversation would sit waiting for someone
    // else with the same URL.
    "Cache-Control": "no-store",
  };

  logger.info("chat exported", {
    code: "chat_exported",
    chatId,
    format,
    messages: data.messages.length,
    truncated: data.truncated ? 1 : 0,
  });

  if (format === "txt") {
    return new NextResponse(renderExportText(data), {
      headers: { ...headers, "Content-Type": "text/plain; charset=utf-8" },
    });
  }
  return new NextResponse(JSON.stringify(data, null, 2), {
    headers: { ...headers, "Content-Type": "application/json; charset=utf-8" },
  });
}
