import { NextRequest, NextResponse } from "next/server";
import { db } from "@/lib/db";
import { createGroupChat, existingActiveUsers } from "@/lib/queries";
import { createGroupSchema } from "@/lib/validation";
import { badRequest, readBody, requireUser, unauthorized } from "@/lib/api";

/**
 * POST /api/groups — create a group chat with a name and the people to invite.
 * The caller becomes the owner; invited people become members.
 */
export async function POST(req: NextRequest) {
  const user = await requireUser(req);
  if (!user) return unauthorized();

  const parsed = await readBody(req, createGroupSchema);
  if (!parsed.ok) return parsed.response;
  const { name, memberIds } = parsed.data;

  // Exclude the caller (they're the owner) and collapse duplicates.
  const others = Array.from(new Set(memberIds.filter((id) => id !== user.id)));
  if (others.length === 0) return badRequest("Choose at least one other person");

  // Only invite existing, active users (a stale/disabled id must be a 4xx, not
  // an FK 500 from the participant insert).
  const valid = await existingActiveUsers(db, others);
  const toInvite = others.filter((id) => valid.has(id));
  if (toInvite.length === 0) return badRequest("None of the selected people are available");

  const id = await createGroupChat(db, user.id, name, toInvite);
  return NextResponse.json({ id }, { status: 201 });
}
