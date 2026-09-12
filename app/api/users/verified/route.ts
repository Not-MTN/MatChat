import { NextRequest, NextResponse } from "next/server";
import { db } from "@/lib/db";
import { requireUser, unauthorized } from "@/lib/api";
import { verifiedAccounts } from "@/lib/permissions";
import { VERIFIED_ROLE } from "@/lib/platform-roles";

/**
 * GET /api/users/verified — the accounts that wear the official tick.
 *
 * One endpoint, fetched once per session and cached client-side, rather than a
 * `verified` boolean threaded through every payload that can name a person
 * (message rows, chat-list previews, search hits, member lists, forwards). Both
 * answers are true; this one is the one that cannot go stale. A tick stamped into
 * a message row at send time is a tick that outlives the revocation — the exact
 * "cookie that says admin for thirty days after the demotion" bug this repo
 * already refused in lib/permissions.ts, relocated to the chat log. Reading the
 * live set means a revoked owner loses the badge on the next render, everywhere,
 * including in messages they sent years ago.
 *
 * It returns owners and only owners (VERIFIED_ROLE), by construction: the query
 * has no other term, so this cannot widen into a staff roster by accident. The
 * roster is a different read with a different gate — see /api/admin/roles.
 *
 * NOT two-step gated, on purpose: this is a harmless identity read, in the same
 * class as /api/me and user search, which stay reachable while a locked session
 * is unlocking itself (see the "WHAT IS DELIBERATELY *NOT* GATED" note in
 * lib/api.ts). A locked screen still has to know whose name to tick.
 */
export const dynamic = "force-dynamic";

export async function GET(req: NextRequest) {
  const user = await requireUser(req);
  if (!user) return unauthorized();

  const accounts = await verifiedAccounts(db);
  return NextResponse.json({ role: VERIFIED_ROLE, accounts });
}
