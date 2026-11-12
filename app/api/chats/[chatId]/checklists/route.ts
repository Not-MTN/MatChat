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
  notFound,
  readBody,
  requireUser,
  unauthorized,
} from "@/lib/api";
import {
  createChatChecklist,
  deleteChatChecklist,
  listChatChecklists,
  mutateChatChecklist,
} from "@/lib/chat-collab";

export const dynamic = "force-dynamic";

const createSchema = z.object({
  title: z.string().trim().min(1).max(120),
  items: z.array(z.string().trim().min(1).max(160)).min(1).max(30),
});

const patchSchema = z.object({
  checklistId: z.uuid(),
  action: z.enum(["toggle", "add", "remove"]),
  itemId: z.uuid().optional(),
  text: z.string().trim().max(160).optional(),
});

const deleteSchema = z.object({
  checklistId: z.uuid(),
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
  if (await isSecretChat(db, chatId)) return NextResponse.json({ checklists: [] });

  const checklists = await listChatChecklists(db, chatId);
  return NextResponse.json({ checklists });
}

export async function POST(
  req: NextRequest,
  { params }: { params: Promise<Record<string, string | string[] | undefined>> }
) {
  const user = await requireUser(req);
  if (!user) return unauthorized();
  const locked = await gateTwoStep(req, user.id);
  if (locked) return locked;

  const limited = await enforceLimit(db, "checklistOp", `user:${user.id}`);
  if (limited) return limited;

  const chatId = await chatIdParam(await params);
  if (!chatId) return badRequest("Invalid chat id");
  if (await isSecretChat(db, chatId)) {
    return badRequest("Collaborative checklists are unavailable in secret chats");
  }
  if ((await mayPostInChat(db, chatId, user.id)) !== "ok") return forbidden();

  const parsed = await readBody(req, createSchema);
  if (!parsed.ok) return parsed.response;

  const checklist = await createChatChecklist(db, {
    chatId,
    creatorId: user.id,
    title: parsed.data.title,
    items: parsed.data.items,
  });
  await notifyChat(db, chatId, "chat");
  return NextResponse.json({ checklist }, { status: 201 });
}

export async function PATCH(
  req: NextRequest,
  { params }: { params: Promise<Record<string, string | string[] | undefined>> }
) {
  const user = await requireUser(req);
  if (!user) return unauthorized();
  const locked = await gateTwoStep(req, user.id);
  if (locked) return locked;

  const limited = await enforceLimit(db, "checklistOp", `user:${user.id}`);
  if (limited) return limited;

  const chatId = await chatIdParam(await params);
  if (!chatId) return badRequest("Invalid chat id");
  if (await isSecretChat(db, chatId)) {
    return badRequest("Collaborative checklists are unavailable in secret chats");
  }
  if ((await mayPostInChat(db, chatId, user.id)) !== "ok") return forbidden();

  const parsed = await readBody(req, patchSchema);
  if (!parsed.ok) return parsed.response;

  const updated = await mutateChatChecklist(db, {
    chatId,
    checklistId: parsed.data.checklistId,
    actorName: user.name || user.email?.split("@")[0] || "Member",
    action: parsed.data.action,
    itemId: parsed.data.itemId,
    text: parsed.data.text,
  });
  if (!updated) return notFound("Checklist");
  await notifyChat(db, chatId, "chat");
  return NextResponse.json({ checklist: updated });
}

export async function DELETE(
  req: NextRequest,
  { params }: { params: Promise<Record<string, string | string[] | undefined>> }
) {
  const user = await requireUser(req);
  if (!user) return unauthorized();
  const locked = await gateTwoStep(req, user.id);
  if (locked) return locked;

  const limited = await enforceLimit(db, "checklistOp", `user:${user.id}`);
  if (limited) return limited;

  const chatId = await chatIdParam(await params);
  if (!chatId) return badRequest("Invalid chat id");
  if (await isSecretChat(db, chatId)) {
    return badRequest("Collaborative checklists are unavailable in secret chats");
  }
  if ((await mayPostInChat(db, chatId, user.id)) !== "ok") return forbidden();

  const parsed = await readBody(req, deleteSchema);
  if (!parsed.ok) return parsed.response;

  const ok = await deleteChatChecklist(db, chatId, parsed.data.checklistId);
  if (!ok) return notFound("Checklist");
  await notifyChat(db, chatId, "chat");
  return NextResponse.json({ ok: true });
}
