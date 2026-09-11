import { NextRequest, NextResponse } from "next/server";
import { db } from "@/lib/db";
import { enforceLimit } from "@/lib/rate-limit";
import { blockedUserIds, createGroupChat, existingActiveUsers } from "@/lib/queries";
import { createGroupSchema } from "@/lib/validation";
import { badRequest, readBody, gateTwoStep, requireUser, unauthorized } from "@/lib/api";

/**
 * POST /api/groups — create a group chat. The caller becomes the owner and the
 * chosen people are added as members. Returns the new chat id (201).
 */
export async function POST(req: NextRequest) {
  const user = await requireUser(req);
  if (!user) return unauthorized();
  const locked = await gateTwoStep(req, user.id);
  if (locked) return locked;

  // One bucket per user: groupCreate. See LIMITS in lib/rate-limit.ts for why
  // this operation is metered at all.
  const limited = await enforceLimit(db, "groupCreate", `user:${user.id}`);
  if (limited) return limited;

  const parsed = await readBody(req, createGroupSchema);
  if (!parsed.ok) return parsed.response;
  const { name, memberIds } = parsed.data;

  // Drop the caller (they become owner automatically) and any duplicates.
  const others = Array.from(new Set(memberIds.filter((id) => id !== user.id)));
  if (others.length === 0) return badRequest("Choose at least one other person");

  const valid = await existingActiveUsers(db, others);
  // Blocking is enforced at creation too, not just on later "add member" calls.
  const barred = await blockedUserIds(db, user.id);
  const toInvite = others.filter((id) => valid.has(id) && !barred.has(id));
  if (toInvite.length === 0) return badRequest("None of the selected people are available");

  // A secret group is created like any other and then handed its first key by the
  // creator's device — the server never sees the key and cannot mint one, which is
  // the point. See lib/secret-group.ts.
  const id = await createGroupChat(
    db,
    user.id,
    name,
    toInvite,
    "group",
    null,
    parsed.data.secret === true
  );
  return NextResponse.json({ id }, { status: 201 });
}
