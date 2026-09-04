import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { db } from "@/lib/db";
import { deleteChat, getGroupDetail, renameGroup } from "@/lib/queries";
import { renameGroupSchema } from "@/lib/validation";
import { badRequest, forbidden, notFound, readBody, requireUser, unauthorized } from "@/lib/api";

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

  const chatId = await chatIdParam(await params);
  if (!chatId) return badRequest("Invalid chat id");

  const detail = await getGroupDetail(db, chatId, user.id);
  if (!detail) return notFound("Group");
  return NextResponse.json(detail);
}

/**
 * PATCH /api/groups/[chatId] — rename a group (owner or admin, i.e. any
 * moderator; enforced in renameGroup).
 */
export async function PATCH(req: NextRequest, { params }: { params: Promise<Record<string, string | string[] | undefined>> }) {
  const user = await requireUser(req);
  if (!user) return unauthorized();

  const chatId = await chatIdParam(await params);
  if (!chatId) return badRequest("Invalid chat id");

  const parsed = await readBody(req, renameGroupSchema);
  if (!parsed.ok) return parsed.response;

  const outcome = await renameGroup(db, chatId, user.id, parsed.data.name);
  if (outcome === "not-found") return notFound("Group");
  if (outcome === "forbidden") return forbidden();

  const detail = await getGroupDetail(db, chatId, user.id);
  if (!detail) return notFound("Group");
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

  const chatId = await chatIdParam(await params);
  if (!chatId) return badRequest("Invalid chat id");

  const outcome = await deleteChat(db, chatId, user.id);
  if (outcome === "not-found") return notFound("Group");
  if (outcome === "forbidden") return forbidden();
  return NextResponse.json({ ok: true, deleted: chatId });
}
