import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { db } from "@/lib/db";
import { enforceLimit } from "@/lib/rate-limit";
import { notifyChat } from "@/lib/realtime";
import {
  badRequest,
  forbidden,
  gateTwoStep,
  notFound,
  readBody,
  requireUser,
  unauthorized,
} from "@/lib/api";
import {
  getGroupModerationConfig,
  getGroupParticipantRole,
  updateGroupModerationConfig,
} from "@/lib/group-platform";

export const dynamic = "force-dynamic";

const patchModerationSchema = z.object({
  slowmodeSeconds: z.number().int().min(0).max(3600).optional(),
  automodWords: z.array(z.string().trim().max(40)).max(50).optional(),
});

async function chatIdParam(
  params: Record<string, string | string[] | undefined>
): Promise<string | null> {
  const raw = Array.isArray(params.chatId) ? params.chatId[0] : params.chatId;
  const parsed = z.uuid().safeParse(raw);
  return parsed.success ? parsed.data : null;
}

export async function GET(
  req: NextRequest,
  { params }: { params: Promise<Record<string, string | string[] | undefined>> }
) {
  const user = await requireUser(req);
  if (!user) return unauthorized();
  const locked = await gateTwoStep(req, user.id);
  if (locked) return locked;

  const chatId = await chatIdParam(await params);
  if (!chatId) return badRequest("Invalid chat id");

  const role = await getGroupParticipantRole(db, chatId, user.id);
  if (!role) return notFound("Group");

  const config = await getGroupModerationConfig(db, chatId);
  if (!config) return notFound("Group");
  const canManage = role === "owner" || role === "admin";
  return NextResponse.json({
    slowmodeSeconds: config.slowmodeSeconds,
    automodWords: canManage ? config.automodWords : [],
    canManage,
  });
}

export async function PATCH(
  req: NextRequest,
  { params }: { params: Promise<Record<string, string | string[] | undefined>> }
) {
  const user = await requireUser(req);
  if (!user) return unauthorized();
  const locked = await gateTwoStep(req, user.id);
  if (locked) return locked;

  const limited = await enforceLimit(db, "groupTopicOp", `user:${user.id}`);
  if (limited) return limited;

  const chatId = await chatIdParam(await params);
  if (!chatId) return badRequest("Invalid chat id");

  const role = await getGroupParticipantRole(db, chatId, user.id);
  if (!role) return notFound("Group");
  if (role !== "owner" && role !== "admin") return forbidden();

  const parsed = await readBody(req, patchModerationSchema);
  if (!parsed.ok) return parsed.response;

  const updated = await updateGroupModerationConfig(db, chatId, parsed.data);
  await notifyChat(db, chatId, "chat");
  return NextResponse.json({
    ...updated,
    canManage: true,
  });
}
