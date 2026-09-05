import { NextRequest, NextResponse } from "next/server";
import { db } from "@/lib/db";
import { emailTaken, usernameTaken } from "@/lib/queries";
import { requireUser } from "@/lib/api";

/** GET /api/users/availability?username=&email= */
export async function GET(req: NextRequest) {
  const user = await requireUser(req);
  const url = req.nextUrl;
  const username = url.searchParams.get("username")?.trim() ?? "";
  const email = url.searchParams.get("email")?.trim() ?? "";

  const result: { username?: { available: boolean }; email?: { available: boolean } } = {};
  if (username) {
    result.username = { available: !(await usernameTaken(db, username, user?.id)) };
  }
  if (email) {
    result.email = { available: !(await emailTaken(db, email, user?.id)) };
  }
  return NextResponse.json(result);
}
