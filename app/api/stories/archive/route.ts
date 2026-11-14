import { NextRequest, NextResponse } from "next/server";
import { db } from "@/lib/db";
import { gateTwoStep, requireUser, unauthorized } from "@/lib/api";
import { listStoryArchive } from "@/lib/stories";

export const dynamic = "force-dynamic";
export async function GET(req: NextRequest) {
  const user = await requireUser(req);
  if (!user) return unauthorized();
  const locked = await gateTwoStep(req, user.id);
  if (locked) return locked;
  return NextResponse.json({ stories: await listStoryArchive(db, user.id) }, { headers: { "Cache-Control": "private, no-store" } });
}
