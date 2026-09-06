import { NextRequest, NextResponse } from "next/server";
import { db } from "@/lib/db";
import { emailTaken, usernameTaken } from "@/lib/queries";
import { requireUser, unauthorized } from "@/lib/api";
import { enforceLimit } from "@/lib/rate-limit";

/**
 * GET /api/users/availability?username=&email=
 *
 * Tells the signed-in user whether a username/email they are considering is
 * free. Used by Settings when changing your own identity.
 *
 * AUTHENTICATION IS REQUIRED even though this returns only a boolean. The route
 * previously treated the session as optional, which turned it into an anonymous
 * oracle: anyone could ask "is alice@example.com registered here?" and get a
 * definitive yes/no for any address, one request at a time. That is a privacy
 * leak (it discloses who has an account) and a pre-attack enumeration step for
 * the credential endpoints. Signed-in callers are additionally throttled on the
 * shared user-search bucket, since this is the same enumeration primitive.
 *
 * Note that `usernameTaken`/`emailTaken` receive the caller's own id, so your
 * current username and email still read as "available" to you.
 */
export async function GET(req: NextRequest) {
  const user = await requireUser(req);
  if (!user) return unauthorized();

  // Deliberately NOT behind gateTwoStep: Settings needs this while the account
  // is usable, and it exposes nothing the directory search does not.
  const limited = await enforceLimit(db, "userSearch", `user:${user.id}`);
  if (limited) return limited;

  const url = req.nextUrl;
  const username = url.searchParams.get("username")?.trim() ?? "";
  const email = url.searchParams.get("email")?.trim() ?? "";

  const result: { username?: { available: boolean }; email?: { available: boolean } } = {};
  if (username) {
    result.username = { available: !(await usernameTaken(db, username, user.id)) };
  }
  if (email) {
    result.email = { available: !(await emailTaken(db, email, user.id)) };
  }
  return NextResponse.json(result);
}
