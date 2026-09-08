import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { db } from "@/lib/db";
import { enforceLimit } from "@/lib/rate-limit";
import { isParticipant } from "@/lib/queries";
import { badRequest, forbidden, readBody, requireUnlockedUser } from "@/lib/api";
import { notifyTyping } from "@/lib/realtime";
import { userLabel } from "@/lib/chat-format";

const typingSchema = z.object({
  /** true = still active, false = stopped/sent. */
  active: z.boolean(),
  /** Whether the user is typing or recording a voice/video note. */
  kind: z.enum(["typing", "recording"]).optional().default("typing"),
});

/**
 * POST /api/chats/[chatId]/typing — tell the other participants you are typing
 * (or recording a voice/video note).
 *
 * Writes nothing. The signal is fanned out over the in-process realtime bus and
 * expires on its own in the client (see TYPING_TTL_MS); there is no state to
 * store and nothing to clean up if a browser disappears mid-keystroke.
 *
 * Still fully authorized: a non-participant must not be able to make an
 * activity indicator appear in a conversation they are not part of.
 */
export async function POST(req: NextRequest, ctx: { params: Promise<{ chatId: string }> }) {
  const gate = await requireUnlockedUser(req);
  if (!gate.ok) return gate.response;
  const user = gate.user;

  // One bucket per user: typing. See LIMITS in lib/rate-limit.ts for why
  // this operation is metered at all.
  const limited = await enforceLimit(db, "typing", `user:${user.id}`);
  if (limited) return limited;

  const resolved = await ctx.params;
  const raw = Array.isArray(resolved.chatId) ? resolved.chatId[0] : resolved.chatId;
  const parsedId = z.uuid().safeParse(raw);
  if (!parsedId.success) return badRequest("Invalid chat id");

  const body = await readBody(req, typingSchema);
  if (!body.ok) return body.response;

  if (!(await isParticipant(db, parsedId.data, user.id))) return forbidden();

  await notifyTyping(
    db,
    parsedId.data,
    {
      id: user.id,
      name: userLabel({
        name: user.name ?? null,
        displayName: user.displayName ?? null,
        username: user.username ?? "",
      }),
    },
    body.data.active,
    body.data.kind
  );

  return NextResponse.json({ ok: true });
}
