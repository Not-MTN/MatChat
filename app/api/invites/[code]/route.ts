import { NextRequest, NextResponse } from "next/server";
import { db } from "@/lib/db";
import { previewInvite, redeemInvite } from "@/lib/queries";
import { inviteCodeSchema } from "@/lib/validation";
import { badRequest, notFound, gateTwoStep, requireUser, unauthorized } from "@/lib/api";
import { enforceLimit } from "@/lib/rate-limit";
import { notifyChat } from "@/lib/realtime";

function codeParam(params: Record<string, string | string[] | undefined>): string | null {
  const raw = Array.isArray(params.code) ? params.code[0] : params.code;
  const parsed = inviteCodeSchema.safeParse(raw);
  return parsed.success ? parsed.data : null;
}

/** Human wording for each way an invite can fail to resolve. */
function failureMessage(reason: string): string {
  switch (reason) {
    case "revoked": return "This invite link has been revoked";
    case "expired": return "This invite link has expired";
    case "exhausted": return "This invite link has already been used up";
    case "full": return "This group is full";
    default: return "This invite link is not valid";
  }
}

/**
 * GET /api/invites/[code] — preview the group behind an invite.
 *
 * Requires a session: an anonymous preview would turn invite codes into a way
 * to probe for the existence and size of private groups.
 */
export async function GET(
  req: NextRequest,
  { params }: { params: Promise<Record<string, string | string[] | undefined>> }
) {
  const user = await requireUser(req);
  if (!user) return unauthorized();
  const locked = await gateTwoStep(req, user.id);
  if (locked) return locked;

  const code = codeParam(await params);
  if (!code) return badRequest("Invalid invite code");

  // Codes are unguessable, but rate limiting still denies an attacker the
  // ability to grind through the keyspace from a stolen session.
  const limited = await enforceLimit(db, "userSearch", `invite:${user.id}`);
  if (limited) return limited;

  const outcome = await previewInvite(db, code, user.id);
  if (!outcome.ok) {
    if (outcome.reason === "not-found") return notFound("Invite");
    return NextResponse.json({ error: failureMessage(outcome.reason) }, { status: 410 });
  }
  return NextResponse.json(outcome.preview);
}

/** POST /api/invites/[code] — redeem the invite and join the group. */
export async function POST(
  req: NextRequest,
  { params }: { params: Promise<Record<string, string | string[] | undefined>> }
) {
  const user = await requireUser(req);
  if (!user) return unauthorized();
  const locked = await gateTwoStep(req, user.id);
  if (locked) return locked;

  const code = codeParam(await params);
  if (!code) return badRequest("Invalid invite code");

  const limited = await enforceLimit(db, "userSearch", `invite:${user.id}`);
  if (limited) return limited;

  const outcome = await redeemInvite(db, code, user.id);
  if (!outcome.ok) {
    if (outcome.reason === "not-found") return notFound("Invite");
    return NextResponse.json({ error: failureMessage(outcome.reason) }, { status: 410 });
  }

  if (!outcome.already) {
    // The new member changes the roster and posts a "joined" notice.
    await notifyChat(db, outcome.chatId, "message");
    await notifyChat(db, outcome.chatId, "chat");
  }
  return NextResponse.json({ chatId: outcome.chatId, already: outcome.already });
}
