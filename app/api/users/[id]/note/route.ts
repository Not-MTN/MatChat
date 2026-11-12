import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { db } from "@/lib/db";
import { setUserProfileNote } from "@/lib/discord-profile-queries";
import { userExists } from "@/lib/queries";
import { enforceLimit } from "@/lib/rate-limit";
import { userProfileNoteSchema } from "@/lib/validation";
import { notFound, readBody, requireUnlockedUser } from "@/lib/api";

export const dynamic = "force-dynamic";

/**
 * PUT /api/users/[id]/note — save or clear the signed-in viewer's private
 * Discord-style note about another user. Strictly private to the author.
 */
export async function PUT(
  req: NextRequest,
  ctx: { params: Promise<{ id: string }> }
) {
  const gate = await requireUnlockedUser(req);
  if (!gate.ok) return gate.response;

  const limited = await enforceLimit(db, "profileEdit", `user:${gate.user.id}`);
  if (limited) return limited;

  const { id } = await ctx.params;
  const validId = z.uuid().safeParse(id);
  if (!validId.success) return notFound("User");
  if (id === gate.user.id) {
    return NextResponse.json({ error: "Cannot save a profile note on yourself" }, { status: 400 });
  }
  if (!(await userExists(db, id))) return notFound("User");

  const parsed = await readBody(req, userProfileNoteSchema);
  if (!parsed.ok) return parsed.response;

  const saved = await setUserProfileNote(db, gate.user.id, id, parsed.data.note);
  return NextResponse.json({ ok: true, note: saved });
}
