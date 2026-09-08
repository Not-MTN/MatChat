import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { db } from "@/lib/db";
import { enforceLimit } from "@/lib/rate-limit";
import { addGroupMembers, existingActiveUsers, getGroupDetail } from "@/lib/queries";
import { addMembersSchema } from "@/lib/validation";
import { badRequest, forbidden, notFound, readBody, gateTwoStep, requireUser, unauthorized } from "@/lib/api";

async function chatIdParam(params: Record<string, string | string[] | undefined>): Promise<string | null> {
  const raw = Array.isArray(params.chatId) ? params.chatId[0] : params.chatId;
  const parsed = z.uuid().safeParse(raw);
  return parsed.success ? parsed.data : null;
}

/** POST /api/channels/[chatId]/members — owner adds subscribers to a channel. */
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
  if (!chatId) return badRequest("Invalid channel id");

  const parsed = await readBody(req, addMembersSchema);
  if (!parsed.ok) return parsed.response;

  const others = Array.from(new Set(parsed.data.memberIds.filter((id) => id !== user.id)));
  if (others.length === 0) return badRequest("Choose at least one other person");

  const valid = await existingActiveUsers(db, others);
  const toInvite = others.filter((id) => valid.has(id));
  if (toInvite.length === 0) return badRequest("None of the selected people are available");

  const outcome = await addGroupMembers(db, chatId, user.id, toInvite, "channel");
  if (outcome === "not-found") return notFound("Channel");
  if (outcome === "forbidden") return forbidden();
  if (outcome === "full") return badRequest("This channel has reached its subscriber limit");

  const detail = await getGroupDetail(db, chatId, user.id, "channel");
  if (!detail) return notFound("Channel");
  return NextResponse.json(detail);
}
