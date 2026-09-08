import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { db } from "@/lib/db";
import { enforceLimit } from "@/lib/rate-limit";
import { getGroupDetail, removeGroupMember, setMemberRole } from "@/lib/queries";
import { setRoleSchema } from "@/lib/validation";
import { notifyChat } from "@/lib/realtime";
import { badRequest, forbidden, notFound, readBody, gateTwoStep, requireUser, unauthorized } from "@/lib/api";

async function uuidParam(
  params: Record<string, string | string[] | undefined>,
  key: string
): Promise<string | null> {
  const raw = Array.isArray(params[key]) ? params[key][0] : params[key];
  const parsed = z.uuid().safeParse(raw);
  return parsed.success ? parsed.data : null;
}

/**
 * DELETE /api/channels/[chatId]/members/[userId] — owner removes a subscriber,
 * or the subscriber unsubscribes (userId = caller). Returns refreshed detail,
 * or {ok:true} when the caller left.
 */
export async function DELETE(
  req: NextRequest,
  { params }: { params: Promise<Record<string, string | string[] | undefined>> }
) {
  const user = await requireUser(req);
  if (!user) return unauthorized();
  const locked = await gateTwoStep(req, user.id);
  if (locked) return locked;

  // One bucket per user: membershipOp. See LIMITS in lib/rate-limit.ts for why
  // this operation is metered at all.
  const limited = await enforceLimit(db, "membershipOp", `user:${user.id}`);
  if (limited) return limited;

  const resolved = await params;
  const chatId = await uuidParam(resolved, "chatId");
  const memberId = await uuidParam(resolved, "userId");
  if (!chatId || !memberId) return badRequest("Invalid id");

  const outcome = await removeGroupMember(db, chatId, user.id, memberId, "channel");
  if (outcome === "not-found") return notFound("Channel");
  if (outcome === "forbidden") return forbidden();

  const detail = await getGroupDetail(db, chatId, user.id, "channel");
  if (!detail) return NextResponse.json({ ok: true, left: user.id === memberId });
  return NextResponse.json(detail);
}

/**
 * PATCH /api/channels/[chatId]/members/[userId] — the owner promotes a
 * subscriber to admin, or demotes one back.
 *
 * A channel admin may broadcast alongside the owner, so this is the only way to
 * grant posting rights to anyone else. Owner-only, enforced in setMemberRole.
 */
export async function PATCH(
  req: NextRequest,
  { params }: { params: Promise<Record<string, string | string[] | undefined>> }
) {
  const user = await requireUser(req);
  if (!user) return unauthorized();
  const locked = await gateTwoStep(req, user.id);
  if (locked) return locked;

  // One bucket per user: membershipOp. See LIMITS in lib/rate-limit.ts for why
  // this operation is metered at all.
  const limited = await enforceLimit(db, "membershipOp", `user:${user.id}`);
  if (limited) return limited;

  const resolved = await params;
  const chatId = await uuidParam(resolved, "chatId");
  const memberId = await uuidParam(resolved, "userId");
  if (!chatId || !memberId) return badRequest("Invalid id");

  const parsed = await readBody(req, setRoleSchema);
  if (!parsed.ok) return parsed.response;

  const outcome = await setMemberRole(
    db,
    chatId,
    user.id,
    memberId,
    parsed.data.role,
    "channel"
  );
  if (outcome === "not-found") return notFound("Channel");
  if (outcome === "forbidden") return forbidden();
  if (outcome === "invalid") return badRequest("That role change isn't allowed");

  const detail = await getGroupDetail(db, chatId, user.id, "channel");
  if (!detail) return notFound("Channel");
  await notifyChat(db, chatId, "chat");
  return NextResponse.json(detail);
}
