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
  actInPartyGameRoom,
  createPartyGameRoom,
  listActivePartyRooms,
} from "@/lib/games-arena";

export const dynamic = "force-dynamic";

const createSchema = z.object({
  chatId: z.uuid(),
  kind: z.enum(["music_quiz", "word_duel", "sketch_guess"]),
  totalRounds: z.number().int().min(3).max(10).optional(),
});

const actSchema = z.object({
  roomId: z.uuid(),
  chatId: z.uuid(),
  action: z.enum(["join", "guess", "draw", "clear_canvas", "next_round"]),
  guess: z.string().trim().max(80).optional(),
  stroke: z
    .object({
      color: z.string().trim().max(24),
      width: z.number().min(1).max(24),
      points: z.array(z.tuple([z.number(), z.number()])).min(1).max(200),
    })
    .optional(),
});

export async function GET(req: NextRequest) {
  const user = await requireUser(req);
  if (!user) return unauthorized();
  const locked = await gateTwoStep(req, user.id);
  if (locked) return locked;

  const rawChatId = req.nextUrl.searchParams.get("chatId");
  const chatId = z.uuid().safeParse(rawChatId).data;
  if (!chatId) return badRequest("Valid chatId is required");
  if (!(await isParticipant(db, chatId, user.id))) return forbidden();

  const rooms = await listActivePartyRooms(db, chatId, user.id);
  return NextResponse.json({ rooms });
}

export async function POST(req: NextRequest) {
  const user = await requireUser(req);
  if (!user) return unauthorized();
  const locked = await gateTwoStep(req, user.id);
  if (locked) return locked;

  const limited = await enforceLimit(db, "partyGameOp", `user:${user.id}`);
  if (limited) return limited;

  const parsed = await readBody(req, createSchema);
  if (!parsed.ok) return parsed.response;

  if (await isSecretChat(db, parsed.data.chatId)) {
    return badRequest("Party Arcade games are unavailable in secret chats");
  }
  if ((await mayPostInChat(db, parsed.data.chatId, user.id)) !== "ok") {
    return forbidden();
  }

  const room = await createPartyGameRoom(db, {
    chatId: parsed.data.chatId,
    hostId: user.id,
    hostName: user.name || user.email?.split("@")[0] || "Player",
    kind: parsed.data.kind,
    totalRounds: parsed.data.totalRounds,
  });

  await notifyChat(db, parsed.data.chatId, "chat");
  return NextResponse.json({ room }, { status: 201 });
}

export async function PATCH(req: NextRequest) {
  const user = await requireUser(req);
  if (!user) return unauthorized();
  const locked = await gateTwoStep(req, user.id);
  if (locked) return locked;

  const limited = await enforceLimit(db, "partyGameOp", `user:${user.id}`);
  if (limited) return limited;

  const parsed = await readBody(req, actSchema);
  if (!parsed.ok) return parsed.response;

  if ((await mayPostInChat(db, parsed.data.chatId, user.id)) !== "ok") {
    return forbidden();
  }

  const updated = await actInPartyGameRoom(db, {
    roomId: parsed.data.roomId,
    chatId: parsed.data.chatId,
    userId: user.id,
    userName: user.name || user.email?.split("@")[0] || "Player",
    action: parsed.data.action,
    guess: parsed.data.guess,
    stroke: parsed.data.stroke,
  });
  if (!updated) return notFound("Party room");

  await notifyChat(db, updated.chatId, "chat");
  return NextResponse.json({ room: updated.room });
}
