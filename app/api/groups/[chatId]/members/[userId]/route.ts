import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { db } from "@/lib/db";
import { getGroupDetail, removeGroupMember } from "@/lib/queries";
import { badRequest, forbidden, notFound, requireUser, unauthorized } from "@/lib/api";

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

  const resolved = await params;
  const chatId = await uuidParam(resolved, "chatId");
  const memberId = await uuidParam(resolved, "userId");
  if (!chatId || !memberId) return badRequest("Invalid id");

  const outcome = await removeGroupMember(db, chatId, user.id, memberId);
  if (outcome === "not-found") return notFound("Group");
  if (outcome === "forbidden") return forbidden();

  const detail = await getGroupDetail(db, chatId, user.id);
  if (!detail) return NextResponse.json({ ok: true, left: user.id === memberId });
  return NextResponse.json(detail);
}
