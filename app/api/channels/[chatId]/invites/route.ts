import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { db } from "@/lib/db";
import { enforceLimit } from "@/lib/rate-limit";
import { createChatInvite, getGroupDetail, listChatInvites } from "@/lib/queries";
import { createInviteSchema } from "@/lib/validation";
import { badRequest, forbidden, notFound, readBody, gateTwoStep, requireUser, unauthorized } from "@/lib/api";

async function chatIdParam(
  params: Record<string, string | string[] | undefined>
): Promise<string | null> {
  const raw = Array.isArray(params.chatId) ? params.chatId[0] : params.chatId;
  const parsed = z.uuid().safeParse(raw);
  return parsed.success ? parsed.data : null;
}

/**
 * GET /api/channels/[chatId]/invites — list the channel's live invite links.
 *
 * Moderators only: a link is a bearer credential for the channel, so an ordinary
 * subscriber must not be able to read one out and pass it on.
 */
export async function GET(
  req: NextRequest,
  { params }: { params: Promise<Record<string, string | string[] | undefined>> }
) {
  const user = await requireUser(req);
  if (!user) return unauthorized();
  const locked = await gateTwoStep(req, user.id);
  if (locked) return locked;

  const chatId = await chatIdParam(await params);
  if (!chatId) return badRequest("Invalid channel id");

  const detail = await getGroupDetail(db, chatId, user.id, "channel");
  if (!detail) return notFound("Channel");
  if (detail.myRole !== "owner" && detail.myRole !== "admin") return forbidden();

  return NextResponse.json({ invites: await listChatInvites(db, chatId) });
}

/** POST /api/channels/[chatId]/invites — mint a new channel invite link (moderators). */
export async function POST(
  req: NextRequest,
  { params }: { params: Promise<Record<string, string | string[] | undefined>> }
) {
  const user = await requireUser(req);
  if (!user) return unauthorized();
  const locked = await gateTwoStep(req, user.id);
  if (locked) return locked;

  // One bucket per user: inviteCreate. See LIMITS in lib/rate-limit.ts for why
  // this operation is metered at all.
  const limited = await enforceLimit(db, "inviteCreate", `user:${user.id}`);
  if (limited) return limited;

  const chatId = await chatIdParam(await params);
  if (!chatId) return badRequest("Invalid channel id");

  const parsed = await readBody(req, createInviteSchema);
  if (!parsed.ok) return parsed.response;

  const { expiresInMinutes, maxUses } = parsed.data;
  const outcome = await createChatInvite(db, chatId, user.id, {
    expiresAt: expiresInMinutes ? new Date(Date.now() + expiresInMinutes * 60_000) : null,
    maxUses: maxUses ?? null,
  });

  if (!outcome.ok) {
    if (outcome.reason === "not-found") return notFound("Channel");
    if (outcome.reason === "forbidden") return forbidden();
    return badRequest("This channel already has the maximum number of invite links");
  }

  return NextResponse.json({ invite: outcome.invite }, { status: 201 });
}
