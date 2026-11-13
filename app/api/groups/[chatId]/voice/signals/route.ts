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
  assertChatCallAccess,
  broadcastVoiceRoomEffect,
  pollVoiceSignals,
  sendVoiceSignal,
} from "@/lib/voice-rooms";

/**
 * Ephemeral SDP/ICE signaling mailbox + ring/camera/soundboard/reaction broadcasts for P2P calls:
 * - GET  /api/groups/[chatId]/voice/signals?after=<id> — read signals addressed to caller.
 * - POST /api/groups/[chatId]/voice/signals — send offer/answer/ice/ring/decline to a peer OR broadcast camera/soundboard/reaction.
 */
export const dynamic = "force-dynamic";

const signalBodySchema = z.object({
  recipientId: z.uuid().optional(),
  kind: z.enum([
    "offer",
    "answer",
    "ice",
    "soundboard",
    "reaction",
    "ring",
    "decline",
    "camera",
  ]),
  payload: z
    .record(z.string(), z.unknown())
    .refine(
      (obj) => JSON.stringify(obj).length <= 24_000,
      "Signal payload exceeds maximum size"
    ),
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

  const rawAfter = Number(req.nextUrl.searchParams.get("after") ?? "0");
  const afterId = Number.isFinite(rawAfter) && rawAfter >= 0 ? Math.floor(rawAfter) : 0;

  const { signals, cursor } = await pollVoiceSignals(db, chatId, user.id, afterId);
  return NextResponse.json({ signals, cursor });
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

  const parsed = await readBody(req, signalBodySchema);
  if (!parsed.ok) return parsed.response;

  if (
    parsed.data.kind === "soundboard" ||
    parsed.data.kind === "reaction" ||
    parsed.data.kind === "camera"
  ) {
    const res = await broadcastVoiceRoomEffect(db, {
      chatId,
      senderId: user.id,
      kind: parsed.data.kind,
      payload: parsed.data.payload,
    });
    if (!res.ok) return badRequest(res.reason);
    await notifyChat(db, chatId, "chat");
    return NextResponse.json({ ok: true, sent: res.sent }, { status: 201 });
  }

  if (!parsed.data.recipientId) {
    return badRequest("recipientId is required for WebRTC peer signals");
  }

  const res = await sendVoiceSignal(db, {
    chatId,
    senderId: user.id,
    recipientId: parsed.data.recipientId,
    kind: parsed.data.kind,
    payload: parsed.data.payload,
  });
  if (!res.ok) return badRequest(res.reason);

  await notifyChat(db, chatId, "chat");
  return NextResponse.json({ ok: true, id: res.id }, { status: 201 });
}
