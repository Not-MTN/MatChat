import { NextRequest, NextResponse } from "next/server";
import { db } from "@/lib/db";
import { listThread } from "@/lib/queries";
import { threadQuerySchema } from "@/lib/validation";
import { notFound, readQuery, requireUnlockedUser } from "@/lib/api";

/**
 * GET /api/messages/thread?rootId=… — one thread: its root, a page of replies, and
 * how many replies there are.
 *
 * The read is authorized by membership of the chat the ROOT lives in, which is the
 * only sensible scope a thread can have: replies are messages in that chat, so
 * whoever can read the chat can read the thread, and whoever cannot must not learn
 * even that the root exists. Hence one 404 for "no such message", "not your chat"
 * and "not signed in as a member" alike — distinguishing them would turn this
 * endpoint into a way to test whether an id is real.
 *
 * Deliberately not part of /api/messages' paging: the chat line and a thread differ
 * in exactly one WHERE clause, and bolting a second shape onto that route has a
 * track record in this codebase of every caller then re-implementing the cursor
 * handling. One route per read shape, both keyed on the same (createdAt, id) tuple.
 */
export async function GET(req: NextRequest) {
  const gate = await requireUnlockedUser(req);
  if (!gate.ok) return gate.response;

  const parsed = readQuery(req, threadQuerySchema);
  if (!parsed.ok) return parsed.response;
  const { rootId, limit, before, beforeId } = parsed.data;

  const thread = await listThread(db, rootId, gate.user.id, {
    before: before && beforeId ? { createdAt: before, id: beforeId } : null,
    limit,
  });
  if (!thread) return notFound("Thread");

  return NextResponse.json(thread, { headers: { "Cache-Control": "no-store" } });
}
