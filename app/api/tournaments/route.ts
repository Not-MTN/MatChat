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
  createGroupTournament,
  joinOrAdvanceTournament,
  listChatTournaments,
} from "@/lib/games-arena";

export const dynamic = "force-dynamic";

const createSchema = z.object({
  chatId: z.uuid(),
  title: z.string().trim().min(1).max(80),
  gameKind: z.string().trim().min(1).max(24),
  size: z.union([z.literal(4), z.literal(8)]).default(4),
});

const patchSchema = z.object({
  tournamentId: z.uuid(),
  chatId: z.uuid(),
  action: z.enum(["join", "start", "report_winner"]),
  matchId: z.string().max(20).optional(),
  winnerId: z.uuid().optional(),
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

  const tournaments = await listChatTournaments(db, chatId);
  return NextResponse.json({ tournaments });
}

export async function POST(req: NextRequest) {
  const user = await requireUser(req);
  if (!user) return unauthorized();
  const locked = await gateTwoStep(req, user.id);
  if (locked) return locked;

  const limited = await enforceLimit(db, "tournamentOp", `user:${user.id}`);
  if (limited) return limited;

  const parsed = await readBody(req, createSchema);
  if (!parsed.ok) return parsed.response;

  if (await isSecretChat(db, parsed.data.chatId)) {
    return badRequest("Tournaments are unavailable in secret chats");
  }
  if ((await mayPostInChat(db, parsed.data.chatId, user.id)) !== "ok") {
    return forbidden();
  }

  const tournament = await createGroupTournament(db, {
    chatId: parsed.data.chatId,
    creatorId: user.id,
    creatorName: user.name || user.email?.split("@")[0] || "Player",
    title: parsed.data.title,
    gameKind: parsed.data.gameKind,
    size: parsed.data.size,
  });

  await notifyChat(db, parsed.data.chatId, "chat");
  return NextResponse.json({ tournament }, { status: 201 });
}

export async function PATCH(req: NextRequest) {
  const user = await requireUser(req);
  if (!user) return unauthorized();
  const locked = await gateTwoStep(req, user.id);
  if (locked) return locked;

  const limited = await enforceLimit(db, "tournamentOp", `user:${user.id}`);
  if (limited) return limited;

  const parsed = await readBody(req, patchSchema);
  if (!parsed.ok) return parsed.response;

  if ((await mayPostInChat(db, parsed.data.chatId, user.id)) !== "ok") {
    return forbidden();
  }

  try {
    const tournament = await joinOrAdvanceTournament(db, {
      tournamentId: parsed.data.tournamentId,
      chatId: parsed.data.chatId,
      actorId: user.id,
      actorName: user.name || user.email?.split("@")[0] || "Player",
      action: parsed.data.action,
      matchId: parsed.data.matchId,
      winnerId: parsed.data.winnerId,
    });
    if (!tournament) return notFound("Tournament");
    await notifyChat(db, parsed.data.chatId, "chat");
    return NextResponse.json({ tournament });
  } catch (err) {
    return badRequest((err as Error).message || "Could not update tournament");
  }
}
