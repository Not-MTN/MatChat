import { NextRequest, NextResponse } from "next/server";
import { db } from "@/lib/db";
import { gateTwoStep, requireUser, unauthorized } from "@/lib/api";
import { getFriendsGameLeaderboard } from "@/lib/discord-profile-queries";

export const dynamic = "force-dynamic";

export async function GET(req: NextRequest) {
  const user = await requireUser(req);
  if (!user) return unauthorized();
  const locked = await gateTwoStep(req, user.id);
  if (locked) return locked;

  const result = await getFriendsGameLeaderboard(db, user.id);
  return NextResponse.json(result, {
    headers: { "Cache-Control": "private, no-store" },
  });
}
