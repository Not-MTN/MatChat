import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { db } from "@/lib/db";
import { enforceLimit } from "@/lib/rate-limit";
import { joinChat } from "@/lib/queries";
import { badRequest, notFound, gateTwoStep, requireUser, unauthorized } from "@/lib/api";

/**
 * POST /api/channels/[chatId]/join — subscribe the caller to a public channel
 * they're not already in. The caller becomes a regular member (subscriber).
 */
export async function POST(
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
  const raw = Array.isArray(resolved.chatId) ? resolved.chatId[0] : resolved.chatId;
  const parsed = z.uuid().safeParse(raw);
  if (!parsed.success) return badRequest("Invalid channel id");

  const outcome = await joinChat(db, parsed.data, user.id);
  if (outcome === "not-found") return notFound("Channel");
  return NextResponse.json({ joined: true, id: parsed.data, already: outcome === "already" });
}
