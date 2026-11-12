import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { db } from "@/lib/db";
import { badRequest, gateTwoStep, notFound, requireUser, unauthorized } from "@/lib/api";
import { spectateGameForChatMember } from "@/lib/games-arena";

export const dynamic = "force-dynamic";

export async function GET(
  req: NextRequest,
  ctx: { params: Promise<{ id: string }> }
) {
  const user = await requireUser(req);
  if (!user) return unauthorized();
  const locked = await gateTwoStep(req, user.id);
  if (locked) return locked;

  const { id: rawId } = await ctx.params;
  const id = z.uuid().safeParse(rawId).data;
  if (!id) return badRequest("Invalid game id");

  const view = await spectateGameForChatMember(db, id, user.id);
  if (!view) return notFound("Game");

  return NextResponse.json(view, {
    headers: { "Cache-Control": "private, no-store" },
  });
}
