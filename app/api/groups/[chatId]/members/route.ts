import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { db } from "@/lib/db";
import { enforceLimit } from "@/lib/rate-limit";
import { addGroupMembers, blockedUserIds, existingActiveUsers, getGroupDetail } from "@/lib/queries";
import { addMembersSchema } from "@/lib/validation";
import { notifyChat } from "@/lib/realtime";
import { badRequest, forbidden, notFound, readBody, gateTwoStep, requireUser, unauthorized } from "@/lib/api";

async function chatIdParam(params: Record<string, string | string[] | undefined>): Promise<string | null> {
  const raw = Array.isArray(params.chatId) ? params.chatId[0] : params.chatId;
  const parsed = z.uuid().safeParse(raw);
  return parsed.success ? parsed.data : null;
}

/**
 * POST /api/groups/[chatId]/members — owner adds members to a group.
 */
export async function POST(req: NextRequest, { params }: { params: Promise<Record<string, string | string[] | undefined>> }) {
  const user = await requireUser(req);
  if (!user) return unauthorized();
  const locked = await gateTwoStep(req, user.id);
  if (locked) return locked;

  // One bucket per user: membershipOp. See LIMITS in lib/rate-limit.ts for why
  // this operation is metered at all.
  const limited = await enforceLimit(db, "membershipOp", `user:${user.id}`);
  if (limited) return limited;

  const chatId = await chatIdParam(await params);
  if (!chatId) return badRequest("Invalid chat id");

  const parsed = await readBody(req, addMembersSchema);
  if (!parsed.ok) return parsed.response;

  const others = Array.from(new Set(parsed.data.memberIds.filter((id) => id !== user.id)));
  if (others.length === 0) return badRequest("Choose at least one other person");

  const valid = await existingActiveUsers(db, others);
  // Someone you blocked (or who blocked you) cannot be pulled into a room by
  // you — otherwise "add to group" becomes a trivial way to route around a
  // block. Resolved in one query for the whole batch.
  const barred = await blockedUserIds(db, user.id);
  const toInvite = others.filter((id) => valid.has(id) && !barred.has(id));
  if (toInvite.length === 0) return badRequest("None of the selected people are available");

  const outcome = await addGroupMembers(db, chatId, user.id, toInvite);
  if (outcome === "not-found") return notFound("Group");
  if (outcome === "forbidden") return forbidden();
  if (outcome === "full") return badRequest("This group has reached its member limit");
  // "no-op" and "ok" both just return the refreshed detail.

  const detail = await getGroupDetail(db, chatId, user.id);
  if (!detail) return notFound("Group");
  // New members plus the "added" notice: refresh both the roster and history.
  await notifyChat(db, chatId, "message");
  await notifyChat(db, chatId, "chat");
  return NextResponse.json(detail);
}
