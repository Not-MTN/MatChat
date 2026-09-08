import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { db } from "@/lib/db";
import { badRequest, forbidden, requireUnlockedUser } from "@/lib/api";
import { enforceLimit } from "@/lib/rate-limit";
import { getPollView, closePoll } from "@/lib/polls";
import { notifyChat } from "@/lib/realtime";

/**
 * POST /api/polls/[pollId]/close — end a poll early.
 *
 * Creator only, and there is no reopen. The check is `creatorId === user.id`
 * rather than "chat admin", because the person who asked the question is the only
 * person whose authority over its outcome is obvious — and in a direct chat there
 * is no admin at all, so an admin rule would make closing a poll in a DM
 * impossible while making it possible for the wrong person in a group.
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

  const view = await getPollView(db, parsed.data, user.id);
  if (!view) return NextResponse.json({ error: "Poll not found" }, { status: 404 });
  if (view.creatorId !== user.id) return forbidden();

  const result = await closePoll(db, parsed.data, user.id);
  if (!result.ok) return badRequest(result.error);

  await notifyChat(db, view.chatId, "message-update").catch(() => {});
  return NextResponse.json({ ok: true, poll: result.view });
}
