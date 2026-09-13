import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { db } from "@/lib/db";
import { pollViewForUser } from "@/lib/queries";
import { badRequest, notFound, requireUnlockedUser } from "@/lib/api";

/**
 * GET /api/polls/[pollId] — the tally of one poll, for a participant.
 *
 * The bubble draws its question and option labels from the message row it already
 * has, and calls this only for the part that changes after the send: the counts,
 * who voted for what (the viewer's own ballot only) and whether the poll is
 * closed. That split is why a vote never invalidates a thread page.
 *
 * A non-participant and a nonexistent poll answer identically (404), so the
 * endpoint cannot be walked as an id oracle.
 */
export async function GET(req: NextRequest, ctx: { params: Promise<{ pollId: string }> }) {
  const gate = await requireUnlockedUser(req);
  if (!gate.ok) return gate.response;

  const { pollId: rawPollId } = await ctx.params;
  const pollId = z.uuid().safeParse(rawPollId).data;
  if (!pollId) return badRequest("Invalid poll id");

  const poll = await pollViewForUser(db, pollId, gate.user.id);
  if (!poll) return notFound("Poll");
  return NextResponse.json({ poll });
}
