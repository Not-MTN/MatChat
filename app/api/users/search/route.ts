import { NextRequest, NextResponse } from "next/server";
import { db } from "@/lib/db";
import { searchUsers } from "@/lib/queries";
import { DEFAULT_SEARCH_RESULTS } from "@/lib/constants";
import { searchUsersQuerySchema } from "@/lib/validation";
import { readQuery, requireUser, unauthorized } from "@/lib/api";
import { enforceLimit } from "@/lib/rate-limit";

/**
 * GET /api/users/search?q=…&limit=… — find people to start a chat with.
 *
 * Self-exclusion, the active-account filter and LIKE-metacharacter escaping all
 * happen in SQL now (lib/queries.ts searchUsers). Previously the route fetched
 * up to 10 rows and dropped the caller in JavaScript, so matching yourself
 * silently returned 9 results.
 */
export async function GET(req: NextRequest) {
  const user = await requireUser(req);
  if (!user) return unauthorized();

  // The user directory is the natural enumeration target: one authenticated
  // account can otherwise walk the whole member list with scripted queries.
  const limited = await enforceLimit(db, "userSearch", `user:${user.id}`);
  if (limited) return limited;

  const parsed = readQuery(req, searchUsersQuerySchema);
  if (!parsed.ok) return parsed.response;

  const results = await searchUsers(db, parsed.data.q, user.id, parsed.data.limit ?? DEFAULT_SEARCH_RESULTS);
  return NextResponse.json(results);
}
