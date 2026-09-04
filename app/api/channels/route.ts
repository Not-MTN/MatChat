import { NextRequest, NextResponse } from "next/server";
import { db } from "@/lib/db";
import { createGroupChat, existingActiveUsers } from "@/lib/queries";
import { createChannelSchema } from "@/lib/validation";
import { readBody, requireUser, unauthorized } from "@/lib/api";

/**
 * POST /api/channels — create a broadcast channel. The caller becomes the
 * owner (the only one who can post). A channel may start with just the owner
 * and optional initial subscribers.
 */
export async function POST(req: NextRequest) {
  const user = await requireUser(req);
  if (!user) return unauthorized();

  const parsed = await readBody(req, createChannelSchema);
  if (!parsed.ok) return parsed.response;
  const { name, description, memberIds } = parsed.data;

  const others = Array.from(new Set((memberIds ?? []).filter((id) => id !== user.id)));
  let toInvite: string[] = [];
  if (others.length > 0) {
    const valid = await existingActiveUsers(db, others);
    toInvite = others.filter((id) => valid.has(id));
  }

  const id = await createGroupChat(db, user.id, name, toInvite, "channel", description);
  return NextResponse.json({ id }, { status: 201 });
}
