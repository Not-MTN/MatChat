import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { db } from "@/lib/db";
import { enforceLimit } from "@/lib/rate-limit";
import { notifyChat } from "@/lib/realtime";
import { isParticipant, isSecretChat, mayPostInChat } from "@/lib/queries";
import {
  badRequest,
  forbidden,
  gateTwoStep,
  readBody,
  requireUser,
  unauthorized,
} from "@/lib/api";
import { getChatWhiteboard, mutateChatWhiteboard } from "@/lib/chat-collab";

export const dynamic = "force-dynamic";

const whiteboardSchema = z.object({
  action: z.enum(["stroke", "undo", "clear"]),
  stroke: z
    .object({
      color: z.string().trim().max(24),
      width: z.number().min(1).max(24),
      points: z.array(z.tuple([z.number(), z.number()])).min(1).max(240),
    })
    .optional(),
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
  if (!(await isParticipant(db, chatId, user.id))) return forbidden();
  if (await isSecretChat(db, chatId)) {
    return NextResponse.json({ chatId, strokes: [], updatedAt: null });
  }

  const board = await getChatWhiteboard(db, chatId);
  return NextResponse.json(board);
}

export async function POST(
  req: NextRequest,
  { params }: { params: Promise<Record<string, string | string[] | undefined>> }
) {
  const user = await requireUser(req);
  if (!user) return unauthorized();
  const locked = await gateTwoStep(req, user.id);
  if (locked) return locked;

  const limited = await enforceLimit(db, "whiteboardOp", `user:${user.id}`);
  if (limited) return limited;

  const chatId = await chatIdParam(await params);
  if (!chatId) return badRequest("Invalid chat id");
  if (await isSecretChat(db, chatId)) {
    return badRequest("Shared whiteboard is unavailable in secret chats");
  }
  if ((await mayPostInChat(db, chatId, user.id)) !== "ok") return forbidden();

  const parsed = await readBody(req, whiteboardSchema);
  if (!parsed.ok) return parsed.response;

  const board = await mutateChatWhiteboard(db, {
    chatId,
    userId: user.id,
    action: parsed.data.action,
    stroke: parsed.data.stroke,
  });
  await notifyChat(db, chatId, "chat");
  return NextResponse.json(board);
}
