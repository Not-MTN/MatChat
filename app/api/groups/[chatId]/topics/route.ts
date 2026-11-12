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
  createGroupTopic,
  deleteGroupTopic,
  getGroupParticipantRole,
  listGroupTopics,
} from "@/lib/group-platform";

export const dynamic = "force-dynamic";

const createTopicSchema = z.object({
  name: z.string().trim().min(1).max(36),
  icon: z.string().trim().max(6).optional(),
  category: z.string().trim().max(32).optional(),
  adminOnly: z.boolean().optional(),
  allowedRoleIds: z.array(z.uuid()).max(10).optional(),
});

const deleteTopicSchema = z.object({
  topicId: z.uuid(),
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

  const data = await listGroupTopics(db, chatId, user.id);
  if (!data) return notFound("Group");
  return NextResponse.json(data);
}

export async function POST(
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

  const parsed = await readBody(req, createTopicSchema);
  if (!parsed.ok) return parsed.response;

  try {
    const topic = await createGroupTopic(db, chatId, parsed.data);
    await notifyChat(db, chatId, "chat");
    return NextResponse.json({ topic }, { status: 201 });
  } catch (err) {
    return badRequest((err as Error).message || "Could not create topic");
  }
}

export async function DELETE(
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

  const parsed = await readBody(req, deleteTopicSchema);
  if (!parsed.ok) return parsed.response;

  const ok = await deleteGroupTopic(db, chatId, parsed.data.topicId);
  if (!ok) return notFound("Topic");
  await notifyChat(db, chatId, "chat");
  return NextResponse.json({ ok: true });
}
