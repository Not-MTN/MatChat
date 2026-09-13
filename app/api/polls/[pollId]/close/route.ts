import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { db } from "@/lib/db";
import { closePoll } from "@/lib/queries";
import { badRequest, forbidden, notFound, requireUnlockedUser } from "@/lib/api";
import { enforceLimit } from "@/lib/rate-limit";
import { notifyChat } from "@/lib/realtime";

/**
 * POST /api/polls/[pollId]/close — end voting on a poll.
 *
 * Only the creator may close it, and closing does NOT delete anything: the tally
 * stays readable forever, which is the point of a result. There is no reopen —
 * a poll that could be reopened after people acted on the result is a poll whose
 * result means nothing.
 *
 * Closing twice is a success with the same body: the common cause is a response
 * that died on the way back, and the second tap is not the user's mistake.
 */
export async function POST(req: NextRequest, ctx: { params: Promise<{ pollId: string }> }) {
  const gate = await requireUnlockedUser(req);
  if (!gate.ok) return gate.response;

  const { pollId: rawPollId } = await ctx.params;
  const pollId = z.uuid().safeParse(rawPollId).data;
  if (!pollId) return badRequest("Invalid poll id");

  // Bounds the retry loop rather than the (single, deliberate) act of closing:
  // each success publishes a realtime frame to the whole chat.
  const limited = await enforceLimit(db, "pollClose", `user:${gate.user.id}`);
  if (limited) return limited;

  const result = await closePoll(db, pollId, gate.user.id);
  if (!result.ok) {
    if (result.reason === "forbidden") {
      return forbidden();
    }
    return notFound("Poll");
  }

  // Everyone in the chat re-reads the tally: the bars stop moving and the vote
  // buttons go away on every open client, not just the creator's.
  await notifyChat(db, result.poll.chatId, "message-update");
  return NextResponse.json({ ok: true, poll: result.poll });
}
