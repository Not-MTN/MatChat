import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { db } from "@/lib/db";
import { listProfileMutuals } from "@/lib/discord-profile-queries";
import { userExists } from "@/lib/queries";
import { gateTwoStep, notFound, requireUser, unauthorized } from "@/lib/api";

export const dynamic = "force-dynamic";

/**
 * GET /api/users/[id]/mutuals — shared groups/channels and mutual saved contacts
 * between the signed-in viewer and target user, for Discord-style Mutuals tabs.
 */
export async function GET(
  req: NextRequest,
  ctx: { params: Promise<{ id: string }> }
) {
  const user = await requireUser(req);
  if (!user) return unauthorized();
  const locked = await gateTwoStep(req, user.id);
  if (locked) return locked;

  const { id } = await ctx.params;
  const parsed = z.uuid().safeParse(id);
  if (!parsed.success) return notFound("User");

  if (!(await userExists(db, id))) return notFound("User");

  const mutuals = await listProfileMutuals(db, id, user.id);
  return NextResponse.json(mutuals, { headers: { "Cache-Control": "no-store" } });
}
