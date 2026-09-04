import { NextRequest, NextResponse } from "next/server";
import { db } from "@/lib/db";
import { isParticipant, markChatRead, setChatFlags } from "@/lib/queries";
import { chatFlagsSchema } from "@/lib/validation";
import { badRequest, forbidden, readBody, requireUser, unauthorized } from "@/lib/api";
import { z } from "zod";

const paramsSchema = z.object({ id: z.uuid("Invalid chat id") });

/**
 * PATCH /api/chats/:id — per-participant chat preferences.
 *
 * Handles pinning, muting and marking-as-read in one endpoint because all three
 * write to the same chat_participants row — and all three are *per participant*:
 * muting a conversation must never mute it for the other person.
 */
export async function PATCH(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const user = await requireUser(req);
  if (!user) return unauthorized();

  const parsedParams = paramsSchema.safeParse(await params);
  if (!parsedParams.success) return badRequest("Invalid chat id");
  const chatId = parsedParams.data.id;

  const parsed = await readBody(req, chatFlagsSchema);
  if (!parsed.ok) return parsed.response;

  if (!(await isParticipant(db, chatId, user.id))) return forbidden();

  const { read, ...flags } = parsed.data;

  if (Object.keys(flags).length > 0) {
    await setChatFlags(db, chatId, user.id, flags);
  }
  if (read) {
    await markChatRead(db, chatId, user.id);
  }

  return NextResponse.json({ ok: true });
}
