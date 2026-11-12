import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { db } from "@/lib/db";
import { enforceLimit } from "@/lib/rate-limit";
import { notifyChat } from "@/lib/realtime";
import {
  badRequest,
  forbidden,
  gateTwoStep,
  notFound,
  readBody,
  requireUser,
  unauthorized,
} from "@/lib/api";
import {
  deleteGroupRole,
  getGroupMemberRoleLevel,
  setMemberRoleAssignment,
  updateGroupRole,
} from "@/lib/group-roles";

export const dynamic = "force-dynamic";

const patchRoleSchema = z.object({
  name: z.string().trim().min(1).max(40).optional(),
  color: z.string().regex(/^#[0-9a-fA-F]{6}$/).optional(),
  position: z.number().int().min(0).max(100).optional(),
});

const assignRoleSchema = z.object({
  userId: z.uuid(),
  assign: z.boolean(),
});

async function parseParams(
  params: Record<string, string | string[] | undefined>
): Promise<{ chatId: string; roleId: string } | null> {
  const rawChat = Array.isArray(params.chatId) ? params.chatId[0] : params.chatId;
  const rawRole = Array.isArray(params.roleId) ? params.roleId[0] : params.roleId;
  const c = z.uuid().safeParse(rawChat);
  const r = z.uuid().safeParse(rawRole);
  if (!c.success || !r.success) return null;
  return { chatId: c.data, roleId: r.data };
}

/**
 * PATCH  /api/groups/[chatId]/roles/[roleId] — Rename / recolor / reorder role.
 * PUT    /api/groups/[chatId]/roles/[roleId] — Assign or unassign role to a member.
 * DELETE /api/groups/[chatId]/roles/[roleId] — Delete role.
 */
export async function PATCH(
  req: NextRequest,
  { params }: { params: Promise<Record<string, string | string[] | undefined>> }
) {
  const user = await requireUser(req);
  if (!user) return unauthorized();
  const locked = await gateTwoStep(req, user.id);
  if (locked) return locked;

  const limited = await enforceLimit(db, "membershipOp", `user:${user.id}`);
  if (limited) return limited;

  const ids = await parseParams(await params);
  if (!ids) return badRequest("Invalid parameters");

  const myRole = await getGroupMemberRoleLevel(db, ids.chatId, user.id);
  if (!myRole) return notFound("Group");
  if (myRole !== "owner" && myRole !== "admin") return forbidden();

  const parsed = await readBody(req, patchRoleSchema);
  if (!parsed.ok) return parsed.response;

  try {
    const ok = await updateGroupRole(db, ids.chatId, ids.roleId, parsed.data);
    if (!ok) return notFound("Role");
    await notifyChat(db, ids.chatId, "chat");
    return NextResponse.json({ ok: true });
  } catch (err) {
    return badRequest((err as Error)?.message || "Could not update role");
  }
}

export async function PUT(
  req: NextRequest,
  { params }: { params: Promise<Record<string, string | string[] | undefined>> }
) {
  const user = await requireUser(req);
  if (!user) return unauthorized();
  const locked = await gateTwoStep(req, user.id);
  if (locked) return locked;

  const limited = await enforceLimit(db, "membershipOp", `user:${user.id}`);
  if (limited) return limited;

  const ids = await parseParams(await params);
  if (!ids) return badRequest("Invalid parameters");

  const myRole = await getGroupMemberRoleLevel(db, ids.chatId, user.id);
  if (!myRole) return notFound("Group");
  if (myRole !== "owner" && myRole !== "admin") return forbidden();

  const parsed = await readBody(req, assignRoleSchema);
  if (!parsed.ok) return parsed.response;

  const ok = await setMemberRoleAssignment(
    db,
    ids.chatId,
    parsed.data.userId,
    ids.roleId,
    parsed.data.assign
  );
  if (!ok) return badRequest("Member or role not found in this group");
  await notifyChat(db, ids.chatId, "chat");
  return NextResponse.json({ ok: true });
}

export async function DELETE(
  req: NextRequest,
  { params }: { params: Promise<Record<string, string | string[] | undefined>> }
) {
  const user = await requireUser(req);
  if (!user) return unauthorized();
  const locked = await gateTwoStep(req, user.id);
  if (locked) return locked;

  const limited = await enforceLimit(db, "membershipOp", `user:${user.id}`);
  if (limited) return limited;

  const ids = await parseParams(await params);
  if (!ids) return badRequest("Invalid parameters");

  const myRole = await getGroupMemberRoleLevel(db, ids.chatId, user.id);
  if (!myRole) return notFound("Group");
  if (myRole !== "owner" && myRole !== "admin") return forbidden();

  const removed = await deleteGroupRole(db, ids.chatId, ids.roleId);
  if (!removed) return notFound("Role");
  await notifyChat(db, ids.chatId, "chat");
  return NextResponse.json({ removed: true });
}
