import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { db } from "@/lib/db";
import { badRequest, forbidden, readBody, requireUnlockedUser } from "@/lib/api";
import { enforceLimit } from "@/lib/rate-limit";
import { isParticipant } from "@/lib/queries";
import { notifyChat } from "@/lib/realtime";
import { getPollView, setPollVotes } from "@/lib/polls";
import { pollVoteSchema } from "@/lib/validation";

/**
 * POST /api/polls/[pollId]/vote — cast or retract a ballot.
 *
 * The body is the voter's full set of choices, not a delta ("replace", not
 * "toggle"): a client that lost its previous response cannot end up holding a vote
 * the server never recorded, which is what a delta-shaped endpoint invites when a
 * retry double-applies. An empty array retracts.
 *
 * `pollVote` is metered per user because the write is tiny — without a limit the
 * only thing stopping a script from rewriting a poll's outcome every 20ms is
 * politeness.
 */
export async function POST(req: NextRequest, ctx: { params: Promise<{ pollId: string }> }) {
  const gate = await requireUnlockedUser(req);
  if (!gate.ok) return gate.response;
  const user = gate.user;

  const resolved = await ctx.params;
  const raw = Array.isArray(resolved.pollId) ? resolved.pollId[0] : resolved.pollId;
  const parsed = z.uuid().safeParse(raw);
  if (!parsed.success) return badRequest("Invalid poll id");

  const limited = await enforceLimit(db, "pollVote", `user:${user.id}`);
  if (limited) return limited;

  const body = await readBody(req, pollVoteSchema);
  if (!body.ok) return body.response;

  // Which chat is this poll in, and is the voter a member of it? Both before any
  // write: the poll's own row does not carry a user id, so membership is the only
  // thing that can authorize a ballot.
  const before = await getPollView(db, parsed.data, user.id);
  if (!before) return NextResponse.json({ error: "Poll not found" }, { status: 404 });
  if (!(await isParticipant(db, before.chatId, user.id))) return forbidden();

  const result = await setPollVotes(db, parsed.data, user.id, body.data.options);
  if (!result.ok) {
    // 400 for every refusal here — "closed", "not your option", "one choice only"
    // are all the client's business, and none of them leaks anything about
    // anyone else's ballot.
    return badRequest(result.error);
  }

  // A lightweight nudge, not a payload: the poll bubble owns its own query, so
  // everyone else in the chat invalidates that one key rather than refetching the
  // thread page because a number changed.
  await notifyChat(db, before.chatId, "message-update").catch(() => {});

  return NextResponse.json({ ok: true, poll: result.view });
}
