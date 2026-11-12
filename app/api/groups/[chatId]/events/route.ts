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
  createGroupEvent,
  deleteGroupEvent,
  getGroupParticipantRole,
  listGroupEvents,
  setGroupEventRsvp,
} from "@/lib/group-platform";

export const dynamic = "force-dynamic";

const createEventSchema = z.object({
  title: z.string().trim().min(1).max(100),
  description: z.string().trim().max(400).optional(),
  kind: z.enum(["hangout", "voice", "listening", "game"]).default("hangout"),
  startsAt: z.iso.datetime(),
  endsAt: z.iso.datetime().optional(),
});

const rsvpSchema = z.object({
  eventId: z.uuid(),
  status: z.enum(["going", "interested", "none"]),
});

const deleteEventSchema = z.object({
  eventId: z.uuid(),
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

  const events = await listGroupEvents(db, chatId, user.id);
  return NextResponse.json({
    events,
    canManage: role === "owner" || role === "admin",
  });
}

export async function POST(
  req: NextRequest,
  { params }: { params: Promise<Record<string, string | string[] | undefined>> }
) {
  const user = await requireUser(req);
  if (!user) return unauthorized();
  const locked = await gateTwoStep(req, user.id);
  if (locked) return locked;

  const limited = await enforceLimit(db, "groupEventOp", `user:${user.id}`);
  if (limited) return limited;

  const chatId = await chatIdParam(await params);
  if (!chatId) return badRequest("Invalid chat id");

  const role = await getGroupParticipantRole(db, chatId, user.id);
  if (!role) return notFound("Group");

  const parsed = await readBody(req, createEventSchema);
  if (!parsed.ok) return parsed.response;

  const event = await createGroupEvent(db, {
    chatId,
    creatorId: user.id,
    title: parsed.data.title,
    description: parsed.data.description,
    kind: parsed.data.kind,
    startsAt: new Date(parsed.data.startsAt),
    endsAt: parsed.data.endsAt ? new Date(parsed.data.endsAt) : null,
  });

  await notifyChat(db, chatId, "chat");
  return NextResponse.json({ event }, { status: 201 });
}

export async function PATCH(
  req: NextRequest,
  { params }: { params: Promise<Record<string, string | string[] | undefined>> }
) {
  const user = await requireUser(req);
  if (!user) return unauthorized();
  const locked = await gateTwoStep(req, user.id);
  if (locked) return locked;

  const limited = await enforceLimit(db, "groupEventOp", `user:${user.id}`);
  if (limited) return limited;

  const chatId = await chatIdParam(await params);
  if (!chatId) return badRequest("Invalid chat id");

  const role = await getGroupParticipantRole(db, chatId, user.id);
  if (!role) return notFound("Group");

  const parsed = await readBody(req, rsvpSchema);
  if (!parsed.ok) return parsed.response;

  const ok = await setGroupEventRsvp(
    db,
    parsed.data.eventId,
    user.id,
    parsed.data.status,
    chatId
  );
  if (!ok) return notFound("Event");
  await notifyChat(db, chatId, "chat");
  return NextResponse.json({ ok: true });
}

export async function DELETE(
  req: NextRequest,
  { params }: { params: Promise<Record<string, string | string[] | undefined>> }
) {
  const user = await requireUser(req);
  if (!user) return unauthorized();
  const locked = await gateTwoStep(req, user.id);
  if (locked) return locked;

  const limited = await enforceLimit(db, "groupEventOp", `user:${user.id}`);
  if (limited) return limited;

  const chatId = await chatIdParam(await params);
  if (!chatId) return badRequest("Invalid chat id");

  const role = await getGroupParticipantRole(db, chatId, user.id);
  if (!role) return notFound("Group");

  const parsed = await readBody(req, deleteEventSchema);
  if (!parsed.ok) return parsed.response;

  const ok = await deleteGroupEvent(
    db,
    chatId,
    parsed.data.eventId,
    user.id,
    role === "owner" || role === "admin"
  );
  if (!ok) return forbidden();
  await notifyChat(db, chatId, "chat");
  return NextResponse.json({ ok: true });
}
