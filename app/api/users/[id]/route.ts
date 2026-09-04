import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { db } from "@/lib/db";
import { getUserProfile } from "@/lib/queries";
import { notFound, requireUser, unauthorized } from "@/lib/api";

/**
 * GET /api/users/[id] — a user's public profile for the contact drawer.
 */
export async function GET(req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  const user = await requireUser(req);
  if (!user) return unauthorized();

  const { id } = await ctx.params;
  const parsed = z.uuid().safeParse(id);
  if (!parsed.success) return notFound("User");

  const profile = await getUserProfile(db, id);
  if (!profile) return notFound("User");

  return NextResponse.json({ ...profile, isSelf: id === user.id });
}
