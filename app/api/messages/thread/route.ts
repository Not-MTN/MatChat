import { NextRequest, NextResponse } from "next/server";
import { db } from "@/lib/db";
import { listThread } from "@/lib/queries";
import { threadQuerySchema } from "@/lib/validation";
import { notFound, readQuery, requireUnlockedUser } from "@/lib/api";

/**
 * GET /api/messages/thread?rootId=… — one thread: its root, a page of replies
 * (oldest-first) and the reply total.
 *
 * This route existed in the client (useThread), the schema (threadQuerySchema)
 * and the query layer (listThread) before it existed here — the audit's
 * KNOWN_GAPS map recorded that half-finished state until the e2e thread
 * section forced the issue. The panel UI has been calling this URL; a 405 is
 * what it got.
 *
 * Authorization is the participant join inside listThread: a thread is a slice
 * of a chat, so membership of the chat is exactly the right scope. A miss for
 * ANY reason — the id does not exist, or the caller is not in its chat — is
 * the same byte-identical 404 (`notFound("Thread")`), because whether a
 * message id exists at all is something a stranger is not entitled to learn.
 * A malformed rootId is a 400 that says so, before it can become a Postgres
 * cast error.
 */
export async function GET(req: NextRequest) {
  const gate = await requireUnlockedUser(req);
  if (!gate.ok) return gate.response;
  const user = gate.user;

  const parsed = readQuery(req, threadQuerySchema);
  if (!parsed.ok) return parsed.response;

  const { rootId, limit, before, beforeId } = parsed.data;

  const thread = await listThread(db, rootId, user.id, {
    limit,
    before: before && beforeId ? { createdAt: before, id: beforeId } : null,
  });
  if (!thread) return notFound("Thread");

  return NextResponse.json(thread);
}
