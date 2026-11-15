import { NextRequest, NextResponse } from "next/server";
import { db } from "@/lib/db";
import { gateTwoStep, requireUser, unauthorized } from "@/lib/api";
import { listIncomingCalls } from "@/lib/voice-rooms";

export const dynamic = "force-dynamic";

/** A small authenticated inbox: only live, unanswered direct calls. */
export async function GET(req: NextRequest) {
  const user = await requireUser(req);
  if (!user) return unauthorized();
  const locked = await gateTwoStep(req, user.id);
  if (locked) return locked;
  return NextResponse.json({ calls: await listIncomingCalls(db, user.id) }, {
    headers: { "Cache-Control": "no-store" },
  });
}
