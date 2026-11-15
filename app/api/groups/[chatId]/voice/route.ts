import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { db } from "@/lib/db";
import { enforceLimit } from "@/lib/rate-limit";
import { notifyChat } from "@/lib/realtime";
import { logger } from "@/lib/log";
import { recordDirectAnswer, recordDirectLeave } from "@/lib/call-history";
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
  assertChatCallAccess,
  buildVoiceIceServers,
  joinOrHeartbeatVoiceRoom,
  leaveVoiceRoom,
  listVoiceRoomParticipants,
  MAX_VOICE_ROOM_PEERS,
} from "@/lib/voice-rooms";

/**
 * Free ($0) Drop-In Group Voice Lounge presence & ICE configuration:
 * - GET    /api/groups/[chatId]/voice — list active speakers + free STUN servers.
 * - POST   /api/groups/[chatId]/voice — join or heartbeat ({ muted, deafened }).
 * - DELETE /api/groups/[chatId]/voice — leave voice lounge & clean up signals.
 */
export const dynamic = "force-dynamic";

const joinSchema = z.object({
  muted: z.boolean().optional(),
  deafened: z.boolean().optional(),
  screenSharing: z.boolean().optional(),
  djMode: z.boolean().optional(),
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

  const access = await assertChatCallAccess(db, chatId, user.id);
  if (access === "not-found") return notFound("Chat");
  if (access === "forbidden") return forbidden();

  const participants = await listVoiceRoomParticipants(db, chatId, user.id);
  return NextResponse.json({
    participants,
    iceServers: buildVoiceIceServers(user.id),
    maxPeers: MAX_VOICE_ROOM_PEERS,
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

  const limited = await enforceLimit(db, "voiceRoomOp", `user:${user.id}`);
  if (limited) return limited;

  const chatId = await chatIdParam(await params);
  if (!chatId) return badRequest("Invalid chat id");

  const access = await assertChatCallAccess(db, chatId, user.id);
  if (access === "not-found") return notFound("Chat");
  if (access === "forbidden") return forbidden();

  const parsed = await readBody(req, joinSchema);
  if (!parsed.ok) return parsed.response;

  const res = await joinOrHeartbeatVoiceRoom(db, chatId, user.id, {
    muted: Boolean(parsed.data.muted),
    deafened: Boolean(parsed.data.deafened),
    screenSharing: Boolean(parsed.data.screenSharing),
    djMode: Boolean(parsed.data.djMode),
  });
  if (!res.ok) {
    return badRequest(`Voice lounge is full (max ${MAX_VOICE_ROOM_PEERS} participants)`);
  }

  await recordDirectAnswer(db, chatId, user.id).catch((err: unknown) => logger.warn("call history recording failed", { code: "call_history_record_failed", error: err instanceof Error ? err.message : String(err) }));
  await notifyChat(db, chatId, "chat");
  return NextResponse.json({
    participants: res.participants,
    iceServers: buildVoiceIceServers(user.id),
    maxPeers: MAX_VOICE_ROOM_PEERS,
  });
}

export async function DELETE(
  req: NextRequest,
  { params }: { params: Promise<Record<string, string | string[] | undefined>> }
) {
  const user = await requireUser(req);
  if (!user) return unauthorized();
  const locked = await gateTwoStep(req, user.id);
  if (locked) return locked;

  const limited = await enforceLimit(db, "voiceRoomOp", `user:${user.id}`);
  if (limited) return limited;

  const chatId = await chatIdParam(await params);
  if (!chatId) return badRequest("Invalid chat id");

  const access = await assertChatCallAccess(db, chatId, user.id);
  if (access === "not-found") return notFound("Chat");
  if (access === "forbidden") return forbidden();

  await recordDirectLeave(db, chatId, user.id).catch((err: unknown) => logger.warn("call history recording failed", { code: "call_history_record_failed", error: err instanceof Error ? err.message : String(err) }));
  await leaveVoiceRoom(db, chatId, user.id);
  await notifyChat(db, chatId, "chat");
  return NextResponse.json({ ok: true });
}
