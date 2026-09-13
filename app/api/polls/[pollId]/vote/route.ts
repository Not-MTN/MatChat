import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { db } from "@/lib/db";
import { enforceLimit } from "@/lib/rate-limit";
import { pollVoteSchema } from "@/lib/validation";
import { setPollVotes } from "@/lib/queries";
import { badRequest, notFound, readBody, requireUnlockedUser } from "@/lib/api";
import { notifyChat } from "@/lib/realtime";

/**
 * POST /api/polls/[pollId]/vote — replace the caller's ballot.
 *
 * The body is the whole ballot, not a delta: `{ options: [0, 2] }` means "these
 * are my choices now", and `{ options: [] }` retracts them. A delta ("toggle
 * option 2") would make a lost response and a lost vote indistinguishable, and
 * every client would then have to reconcile its own optimistic state against a
 * tally it cannot see the writes for.
 *
 * THE RESPONSE CARRIES THE RECOUNTED TALLY. The vote is written before the push
 * frame is published, so the voter's own client paints the true numbers instead
 * of guessing, and everyone else learns about it through the realtime frame —
 * which for a vote is a `message-update`, the same frame an edit uses, because
 * what changed is a message's content: its tally.
 */
export async function POST(req: NextRequest, ctx: { params: Promise<{ pollId: string }> }) {
  const gate = await requireUnlockedUser(req);
  if (!gate.ok) return gate.response;
  const user = gate.user;

  const { pollId: rawPollId } = await ctx.params;
  const pollId = z.uuid().safeParse(rawPollId).data;
  if (!pollId) return badRequest("Invalid poll id");

  // One bucket per user: pollVote. Re-voting is a write that fans out, and a
  // script toggling a ballot is a cheap way to make the app do work.
  const limited = await enforceLimit(db, "pollVote", `user:${user.id}`);
  if (limited) return limited;

  const parsed = await readBody(req, pollVoteSchema);
  if (!parsed.ok) return parsed.response;

  const result = await setPollVotes(db, pollId, user.id, parsed.data.options);
  if (!result.ok) {
    switch (result.reason) {
      // Not a participant, or no such poll: the same 404 for both, so a caller
      // cannot use the difference to learn which ids exist.
      case "not-found":
        return notFound("Poll");
      // A closed poll is read-only for everyone, the creator included. 409 rather
      // than 403: the request was allowed, the state refused it, and a client can
      // tell that apart from "you may not vote here".
      case "closed":
        return NextResponse.json({ error: "This poll is closed" }, { status: 409 });
      // A ballot naming an option that is not on the poll, or two options on a
      // single-choice poll. The server decides this, not the composer.
      default:
        return badRequest("That isn't a valid ballot for this poll");
    }
  }

  await notifyChat(db, result.poll.chatId, "message-update");
  return NextResponse.json({ ok: true, poll: result.poll });
}
