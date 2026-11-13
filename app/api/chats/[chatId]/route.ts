import { NextRequest, NextResponse } from "next/server";
import { db } from "@/lib/db";
import { enforceLimit } from "@/lib/rate-limit";
import { leaveChat, setChatArchived, setChatFolder, setChatMuted, setChatPinned } from "@/lib/queries";
import { badRequest, requireUnlockedUser, notFound, readBody } from "@/lib/api";
import { MAX_PINNED_CHATS } from "@/lib/constants";
import { z } from "zod";

/**
 * Route params are user input just like a body is. Without this, a non-UUID
 * chat id reached Postgres and blew up as an unhandled `invalid input syntax
 * for type uuid` — a 500 that leaks the driver error shape for what is simply a
 * malformed request. Validated up front, it is a clean 400.
 */
async function readChatId(ctx: { params: Promise<{ chatId: string }> }): Promise<string | null> {
  const { chatId } = await ctx.params;
  return z.uuid().safeParse(chatId).success ? chatId : null;
}

const patchSchema = z.object({
  pinned: z.boolean().optional(),
  muted: z.boolean().optional(),
  /**
   * Snooze (7.11): mute now, un-mute at that instant. Seconds, not a preset
   * name — the preset→instant maths lives in `snoozeUntil` on the client, and
   * a name like "tomorrow" is meaningless to a server in another timezone.
   * Clamped to a week: a "snooze" longer than that is a mute, and saying so is
   * clearer than silently accepting year 3000.
   */
  snoozeSeconds: z.number().int().min(1).max(7 * 24 * 60 * 60).optional(),
  archived: z.boolean().optional(),
  folder: z.union([z.string().trim().min(1).max(40), z.null()]).optional(),
});

export async function PATCH(
  req: NextRequest,
  ctx: { params: Promise<{ chatId: string }> }
) {
  const gate = await requireUnlockedUser(req);
  if (!gate.ok) return gate.response;
  const user = gate.user;

  // One bucket per user: chatEdit. See LIMITS in lib/rate-limit.ts for why
  // this operation is metered at all.
  const limited = await enforceLimit(db, "chatEdit", `user:${user.id}`);
  if (limited) return limited;
  const chatId = await readChatId(ctx);
  if (!chatId) return badRequest("Invalid chat id");
  // `reportUnknownKeys` exists because `{"isPinned":true}` (the field is
  // `pinned`) used to answer a silent 200 with nothing pinned — a client bug
  // that should be a log line. The response stays compatible (see readBody).
  const parsed = await readBody(req, patchSchema, { reportUnknownKeys: true });
  if (!parsed.ok) return parsed.response;
  if (parsed.data.pinned !== undefined) {
    const result = await setChatPinned(db, chatId, user.id, parsed.data.pinned);
    if (result === "not-found") return notFound("Chat");
    if (result === "limit") {
      return NextResponse.json(
        {
          error: `You can pin up to ${MAX_PINNED_CHATS} chats`,
          detail: "Unpin one first, then pin this chat.",
        },
        { status: 409 }
      );
    }
  }
  if (parsed.data.snoozeSeconds !== undefined) {
    // A snooze is a mute with a deadline, so it writes the same two columns.
    // It wins over `muted` in the same payload rather than fighting it: the
    // specific instruction is the one the user just picked from the menu.
    const until = new Date(Date.now() + parsed.data.snoozeSeconds * 1000);
    const ok = await setChatMuted(db, chatId, user.id, true, until);
    if (!ok) return notFound("Chat");
  } else if (parsed.data.muted !== undefined) {
    const ok = await setChatMuted(db, chatId, user.id, parsed.data.muted);
    if (!ok) return notFound("Chat");
  }
  if (parsed.data.archived !== undefined) {
    const ok = await setChatArchived(db, chatId, user.id, parsed.data.archived);
    if (!ok) return notFound("Chat");
  }
  if (parsed.data.folder !== undefined) {
    const ok = await setChatFolder(db, chatId, user.id, parsed.data.folder);
    if (!ok) return notFound("Chat");
  }
  return NextResponse.json({ ok: true });
}

export async function DELETE(
  req: NextRequest,
  ctx: { params: Promise<{ chatId: string }> }
) {
  const gate = await requireUnlockedUser(req);
  if (!gate.ok) return gate.response;
  const user = gate.user;

  // One bucket per user: chatEdit. See LIMITS in lib/rate-limit.ts for why
  // this operation is metered at all.
  const limited = await enforceLimit(db, "chatEdit", `user:${user.id}`);
  if (limited) return limited;
  const chatId = await readChatId(ctx);
  if (!chatId) return badRequest("Invalid chat id");
  const ok = await leaveChat(db, chatId, user.id);
  if (!ok) return notFound("Chat");
  return NextResponse.json({ ok: true });
}
