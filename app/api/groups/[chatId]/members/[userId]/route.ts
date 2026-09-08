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
 * DELETE /api/groups/[chatId]/members/[userId] — remove a member, or leave the
 * group when userId is the caller. The owner can remove members; anyone can
 * leave. Returns the refreshed group detail (or {ok:true} after leaving, since
 * the caller is no longer a member to view detail for).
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

  const outcome = await removeGroupMember(db, chatId, user.id, memberId);
  if (outcome === "not-found") return notFound("Group");
  if (outcome === "forbidden") return forbidden();

  await notifyChat(db, chatId, "message");
  await notifyChat(db, chatId, "chat");

  const detail = await getGroupDetail(db, chatId, user.id);
  if (!detail) return NextResponse.json({ ok: true, left: user.id === memberId });
  return NextResponse.json(detail);
}

/**
 * PATCH /api/groups/[chatId]/members/[userId] — the owner promotes a member to
 * admin, or demotes an admin back to member. Returns the refreshed detail.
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

  const outcome = await setMemberRole(db, chatId, user.id, memberId, parsed.data.role);
  if (outcome === "not-found") return notFound("Group");
  if (outcome === "forbidden") return forbidden();
  if (outcome === "invalid") return badRequest("That role change isn't allowed");

  const detail = await getGroupDetail(db, chatId, user.id);
  if (!detail) return notFound("Group");
  await notifyChat(db, chatId, "chat");
  return NextResponse.json(detail);
}
