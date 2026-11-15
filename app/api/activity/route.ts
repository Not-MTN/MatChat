import { NextRequest, NextResponse } from "next/server";
import { requireUnlockedUser } from "@/lib/api";
import { recentActivity } from "@/lib/activity";
import { db } from "@/lib/db";
export async function GET(req: NextRequest) {
  const gate = await requireUnlockedUser(req);
  if (!gate.ok) return gate.response;
  const result = await recentActivity(db, gate.user.id, gate.user.username ?? "");
  return NextResponse.json(result, { headers: { "Cache-Control": "no-store" } });
}
