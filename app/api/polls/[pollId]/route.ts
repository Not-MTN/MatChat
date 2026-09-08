import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { db } from "@/lib/db";
import { badRequest, forbidden, requireUnlockedUser } from "@/lib/api";
import { isParticipant } from "@/lib/queries";
import { getPollView } from "@/lib/polls";

/**
 * GET /api/polls/[pollId] — one poll with its tally and the viewer's own ballot.
 *
 * Read authorization is the CHAT's, not the poll's: a poll belongs to a message,
 * the message belongs to a chat, and only participants of that chat may see any of
 * it — including whether it exists. `isParticipant` runs before the poll is looked
 * up at all, so a probe for a stranger's poll costs one indexed read and answers
 * 403 with no information about what is on the other side.
 */
export async function GET(req: NextRequest, ctx: { params: Promise<{ pollId: string }> }) {
  const gate = await requireUnlockedUser(req);
  if (!gate.ok) return gate.response;

  const resolved = await ctx.params;
  const raw = Array.isArray(resolved.pollId) ? resolved.pollId[0] : resolved.pollId;
  const parsed = z.uuid().safeParse(raw);
  if (!parsed.success) return badRequest("Invalid poll id");

  const view = await getPollView(db, parsed.data, gate.user.id);
  if (!view) return NextResponse.json({ error: "Poll not found" }, { status: 404 });
  if (!(await isParticipant(db, view.chatId, gate.user.id))) return forbidden();

  return NextResponse.json({ poll: view });
}
