import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { db } from "@/lib/db";
import { enforceLimit } from "@/lib/rate-limit";
import {
  badRequest,
  gateTwoStep,
  readBody,
  requireUser,
  unauthorized,
} from "@/lib/api";
import { createFriendBlend } from "@/lib/music/blend";

export const dynamic = "force-dynamic";

const blendSchema = z.object({
  peerId: z.uuid(),
});

export async function POST(req: NextRequest) {
  const user = await requireUser(req);
  if (!user) return unauthorized();
  const locked = await gateTwoStep(req, user.id);
  if (locked) return locked;

  const limited = await enforceLimit(db, "musicBlend", `user:${user.id}`);
  if (limited) return limited;

  const parsed = await readBody(req, blendSchema);
  if (!parsed.ok) return parsed.response;

  const res = await createFriendBlend(db, user.id, parsed.data.peerId);
  if (!res.ok) return badRequest(res.error);

  return NextResponse.json({ blend: res.blend }, { status: 201 });
}
