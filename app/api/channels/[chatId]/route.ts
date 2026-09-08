import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { db } from "@/lib/db";
import { enforceLimit } from "@/lib/rate-limit";
import { deleteChat, getGroupDetail, renameGroup, updateGroupInfo } from "@/lib/queries";
import { renameGroupSchema, updateChannelSchema } from "@/lib/validation";
import { notifyChat } from "@/lib/realtime";
import { badRequest, forbidden, notFound, readBody, gateTwoStep, requireUser, unauthorized } from "@/lib/api";

async function chatIdParam(params: Record<string, string | string[] | undefined>): Promise<string | null> {
  const raw = Array.isArray(params.chatId) ? params.chatId[0] : params.chatId;
  const parsed = z.uuid().safeParse(raw);
  return parsed.success ? parsed.data : null;
}

/** Channel detail (subscribers + roles) for members only. 404 for non-channels. */
export async function GET(req: NextRequest, { params }: { params: Promise<Record<string, string | string[] | undefined>> }) {
  const user = await requireUser(req);
  if (!user) return unauthorized();
  const locked = await gateTwoStep(req, user.id);
  if (locked) return locked;

  const chatId = await chatIdParam(await params);
  if (!chatId) return badRequest("Invalid channel id");

  const detail = await getGroupDetail(db, chatId, user.id, "channel");
  if (!detail) return notFound("Channel");
  return NextResponse.json(detail);
}

/** Rename a channel (owner or admin, i.e. any moderator; see renameGroup). */
export async function PATCH(req: NextRequest, { params }: { params: Promise<Record<string, string | string[] | undefined>> }) {
  const user = await requireUser(req);
  if (!user) return unauthorized();
  const locked = await gateTwoStep(req, user.id);
  if (locked) return locked;

  // One bucket per user: chatEdit. See LIMITS in lib/rate-limit.ts for why
  // this operation is metered at all.
  const limited = await enforceLimit(db, "chatEdit", `user:${user.id}`);
  if (limited) return limited;

  const chatId = await chatIdParam(await params);
  if (!chatId) return badRequest("Invalid channel id");

  const parsed = await readBody(req, renameGroupSchema);
  if (!parsed.ok) return parsed.response;

  const outcome = await renameGroup(db, chatId, user.id, parsed.data.name, "channel");
  if (outcome === "not-found") return notFound("Channel");
  if (outcome === "forbidden") return forbidden();

  const detail = await getGroupDetail(db, chatId, user.id, "channel");
  if (!detail) return notFound("Channel");
  await notifyChat(db, chatId, "chat");
  return NextResponse.json(detail);
}

/**
 * PUT /api/channels/[chatId] — update description, photo and/or visibility.
 *
 * Visibility is the owner's alone; description and photo are open to any
 * moderator. Both rules live in updateGroupInfo so every caller inherits them.
 */
export async function PUT(
  req: NextRequest,
  { params }: { params: Promise<Record<string, string | string[] | undefined>> }
) {
  const user = await requireUser(req);
  if (!user) return unauthorized();
  const locked = await gateTwoStep(req, user.id);
  if (locked) return locked;

  // One bucket per user: chatEdit. See LIMITS in lib/rate-limit.ts for why
  // this operation is metered at all.
  const limited = await enforceLimit(db, "chatEdit", `user:${user.id}`);
  if (limited) return limited;

  const chatId = await chatIdParam(await params);
  if (!chatId) return badRequest("Invalid channel id");

  const parsed = await readBody(req, updateChannelSchema);
  if (!parsed.ok) return parsed.response;

  const outcome = await updateGroupInfo(db, chatId, user.id, parsed.data, "channel");
  if (outcome === "not-found") return notFound("Channel");
  if (outcome === "forbidden") return forbidden();

  const detail = await getGroupDetail(db, chatId, user.id, "channel");
  if (!detail) return notFound("Channel");
  await notifyChat(db, chatId, "chat");
  return NextResponse.json(detail);
}

/**
 * DELETE /api/channels/[chatId] — the owner permanently deletes the channel.
 * All subscribers lose access; there is no undo.
 */
export async function DELETE(
  req: NextRequest,
  { params }: { params: Promise<Record<string, string | string[] | undefined>> }
) {
  const user = await requireUser(req);
  if (!user) return unauthorized();
  const locked = await gateTwoStep(req, user.id);
  if (locked) return locked;

  // One bucket per user: chatEdit. See LIMITS in lib/rate-limit.ts for why
  // this operation is metered at all.
  const limited = await enforceLimit(db, "chatEdit", `user:${user.id}`);
  if (limited) return limited;

  const chatId = await chatIdParam(await params);
  if (!chatId) return badRequest("Invalid channel id");

  const outcome = await deleteChat(db, chatId, user.id, "channel");
  if (outcome === "not-found") return notFound("Channel");
  if (outcome === "forbidden") return forbidden();
  return NextResponse.json({ ok: true, deleted: chatId });
}
