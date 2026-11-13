import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { db } from "@/lib/db";
import { getUserProfileForViewer } from "@/lib/queries";
import { notFound, gateTwoStep, requireUser, unauthorized } from "@/lib/api";

/**
 * GET /api/users/[id] — a user's public profile for the contact drawer.
 */
export async function GET(req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  const user = await requireUser(req);
  if (!user) return unauthorized();
  const locked = await gateTwoStep(req, user.id);
  if (locked) return locked;

  const { id } = await ctx.params;
  const parsed = z.uuid().safeParse(id);
  if (!parsed.success) return notFound("User");

  const rawChatId = req.nextUrl.searchParams.get("chatId");
  const chatId = z.uuid().safeParse(rawChatId).data ?? null;

  const profile = await getUserProfileForViewer(db, id, user.id, chatId);
  if (!profile) return notFound("User");

  return NextResponse.json(profile);
}
