import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { db } from "@/lib/db";
import { enforceLimit } from "@/lib/rate-limit";
import { markChatRead } from "@/lib/queries";
import { badRequest, notFound, requireUnlockedUser } from "@/lib/api";
import { notifyChat } from "@/lib/realtime";

/**
 * POST /api/chats/[chatId]/read — move the caller's read marker forward.
 *
 * The marker lives on the caller's own `chat_participants` row, so this can
 * only ever affect their unread state, never anyone else's. Membership is
 * verified inside markChatRead (a non-participant gets a 404, not a silent
 * success), and the marker only ever moves forward — see the reasoning there.
 *
 * Body is optional: `{}` means "read as of now", which is what the client sends
 * when a thread is open and scrolled to the bottom. An explicit `readAt` is
 * accepted so the client can mark up to the newest message it has actually
 * rendered rather than to wall-clock now.
 */
const readSchema = z.object({
  /** ISO-8601 timestamp. Clamped server-side so it can never be in the future. */
  readAt: z.iso.datetime({ offset: true }).optional(),
});

export async function POST(req: NextRequest, ctx: { params: Promise<{ chatId: string }> }) {
  const gate = await requireUnlockedUser(req);
  if (!gate.ok) return gate.response;
  const user = gate.user;

  // One bucket per user: readReceipt. See LIMITS in lib/rate-limit.ts for why
  // this operation is metered at all.
  const limited = await enforceLimit(db, "readReceipt", `user:${user.id}`);
  if (limited) return limited;

  const { chatId } = await ctx.params;
  if (!z.uuid().safeParse(chatId).success) return badRequest("Invalid chat id");

  // An empty body is normal here ("read as of now"), so a missing or blank
  // body is not an error — only a present-but-invalid one is.
  let readAt: Date | undefined;
  const raw = (await req.text()).trim();
  if (raw) {
    const parsed = readSchema.safeParse(safeJson(raw));
    if (!parsed.success) return badRequest("Invalid request body");
    if (parsed.data.readAt) readAt = new Date(parsed.data.readAt);
  }

  const result = await markChatRead(db, chatId, user.id, readAt);
  if (!result) return notFound("Chat");

  // Tell the other participants: their "seen" ticks depend on this marker, and
  // without a push they would not update until the next chat-list poll.
  await notifyChat(db, chatId, "chat");

  return NextResponse.json(result);
}

/** Parse JSON without throwing; an unparseable body is treated as empty. */
function safeJson(raw: string): unknown {
  try {
    return JSON.parse(raw);
  } catch {
    return {};
  }
}
