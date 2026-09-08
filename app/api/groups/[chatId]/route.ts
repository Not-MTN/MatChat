import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { db } from "@/lib/db";
import { enforceLimit } from "@/lib/rate-limit";
import { deleteChat, getGroupDetail, renameGroup, updateGroupInfo } from "@/lib/queries";
import { renameGroupSchema, updateGroupSchema } from "@/lib/validation";
import { notifyChat } from "@/lib/realtime";
import { badRequest, forbidden, notFound, readBody, gateTwoStep, requireUser, unauthorized } from "@/lib/api";

async function chatIdParam(params: Record<string, string | string[] | undefined>): Promise<string | null> {
  const raw = Array.isArray(params.chatId) ? params.chatId[0] : params.chatId;
  const parsed = z.uuid().safeParse(raw);
  return parsed.success ? parsed.data : null;
}

/**
 * GET /api/groups/[chatId] — group detail (name + member list with roles) for
 * members only. 404 for non-groups / non-members.
 */
export async function GET(req: NextRequest, { params }: { params: Promise<Record<string, string | string[] | undefined>> }) {
  const user = await requireUser(req);
  if (!user) return unauthorized();
  const locked = await gateTwoStep(req, user.id);
  if (locked) return locked;

  const chatId = await chatIdParam(await params);
  if (!chatId) return badRequest("Invalid chat id");

  const detail = await getGroupDetail(db, chatId, user.id);
  if (!detail) return notFound("Group");
  return NextResponse.json(detail);
}

/**
 * PATCH /api/groups/[chatId] — rename a group.
 *
 * Kept to renames only so the existing client contract is unchanged; the
 * description, photo and permissions live on PUT below.
 */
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
  if (!chatId) return badRequest("Invalid chat id");

  const parsed = await readBody(req, renameGroupSchema);
  if (!parsed.ok) return parsed.response;

  const outcome = await renameGroup(db, chatId, user.id, parsed.data.name);
  if (outcome === "not-found") return notFound("Group");
  if (outcome === "forbidden") return forbidden();

  const detail = await getGroupDetail(db, chatId, user.id);
  if (!detail) return notFound("Group");
  // The rename posts a service message and changes the header for everyone.
  await notifyChat(db, chatId, "message");
  await notifyChat(db, chatId, "chat");
  return NextResponse.json(detail);
}

/**
 * PUT /api/groups/[chatId] — update description, photo and/or permissions.
 *
 * Permission changes are owner-only; description/photo follow the group's own
 * `allowMembersEdit` setting. Both rules are enforced in updateGroupInfo, not
 * here, so every caller gets them.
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
  if (!chatId) return badRequest("Invalid chat id");

  const parsed = await readBody(req, updateGroupSchema);
  if (!parsed.ok) return parsed.response;

  const outcome = await updateGroupInfo(db, chatId, user.id, parsed.data);
  if (outcome === "not-found") return notFound("Group");
  if (outcome === "forbidden") return forbidden();

  const detail = await getGroupDetail(db, chatId, user.id);
  if (!detail) return notFound("Group");
  await notifyChat(db, chatId, "message");
  await notifyChat(db, chatId, "chat");
  return NextResponse.json(detail);
}

/**
 * DELETE /api/groups/[chatId] — the owner permanently deletes the group. After
 * deletion the chat no longer exists for anyone (cascade removes its messages,
 * attachments and reactions).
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
  if (!chatId) return badRequest("Invalid chat id");

  const outcome = await deleteChat(db, chatId, user.id);
  if (outcome === "not-found") return notFound("Group");
  if (outcome === "forbidden") return forbidden();
  return NextResponse.json({ ok: true, deleted: chatId });
}
