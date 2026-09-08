import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { db } from "@/lib/db";
import { enforceLimit } from "@/lib/rate-limit";
import { revokeChatInvite } from "@/lib/queries";
import { badRequest, forbidden, notFound, gateTwoStep, requireUser, unauthorized } from "@/lib/api";

async function uuidParam(
  params: Record<string, string | string[] | undefined>,
  key: string
): Promise<string | null> {
  const raw = Array.isArray(params[key]) ? params[key][0] : params[key];
  const parsed = z.uuid().safeParse(raw);
  return parsed.success ? parsed.data : null;
}

/**
 * DELETE /api/groups/[chatId]/invites/[inviteId] — revoke a link.
 *
 * Revocation is permanent and immediate: the code stops resolving for both the
 * preview and the join path, which is the whole point of a link that leaked.
 */
export async function DELETE(
  req: NextRequest,
  { params }: { params: Promise<Record<string, string | string[] | undefined>> }
) {
  const user = await requireUser(req);
  if (!user) return unauthorized();
  const locked = await gateTwoStep(req, user.id);
  if (locked) return locked;

  // One bucket per user: inviteRevoke. See LIMITS in lib/rate-limit.ts for why
  // this operation is metered at all.
  const limited = await enforceLimit(db, "inviteRevoke", `user:${user.id}`);
  if (limited) return limited;

  const resolved = await params;
  const chatId = await uuidParam(resolved, "chatId");
  const inviteId = await uuidParam(resolved, "inviteId");
  if (!chatId || !inviteId) return badRequest("Invalid id");

  const outcome = await revokeChatInvite(db, chatId, user.id, inviteId);
  if (outcome === "not-found") return notFound("Invite");
  if (outcome === "forbidden") return forbidden();
  return NextResponse.json({ ok: true, revoked: inviteId });
}
