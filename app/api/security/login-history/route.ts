import { NextRequest, NextResponse } from "next/server";
import { db } from "@/lib/db";
import { listLoginEvents } from "@/lib/queries";
import { gateTwoStep, requireUser, unauthorized } from "@/lib/api";

/** GET /api/security/login-history — the signed-in user's recent sign-ins. */
export async function GET(req: NextRequest) {
  const user = await requireUser(req);
  if (!user) return unauthorized();
  const locked = await gateTwoStep(req, user.id);
  if (locked) return locked;

  const history = await listLoginEvents(db, user.id);
  return NextResponse.json(history);
}
