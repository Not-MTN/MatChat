import { after, NextRequest, NextResponse } from "next/server";
import { pushNewMessage } from "@/lib/push";
import { recordDirectRing, recordDirectDecline } from "@/lib/call-history";
import { z } from "zod";
import { db } from "@/lib/db";
import { enforceLimit } from "@/lib/rate-limit";
import { notifyChat } from "@/lib/realtime";
import { logger } from "@/lib/log";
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
  listIncomingCalls,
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

  if (parsed.data.kind === "ring") await recordDirectRing(db, res.id, parsed.data.recipientId).catch((err: unknown) => logger.warn("call history recording failed", { code: "call_history_record_failed", error: err instanceof Error ? err.message : String(err) }));
  if (parsed.data.kind === "decline") await recordDirectDecline(db, chatId, user.id, parsed.data.recipientId).catch((err: unknown) => logger.warn("call history recording failed", { code: "call_history_record_failed", error: err instanceof Error ? err.message : String(err) }));
  await notifyChat(db, chatId, "chat");
  if (parsed.data.kind === "ring") {
    const recipientId = parsed.data.recipientId;
    // after() lets the ring response return promptly while still giving the
    // serverless runtime a chance to complete push work. Recheck the same inbox
    // eligibility as the UI rather than trusting a client-created ring payload.
    after(async () => {
      const calls = await listIncomingCalls(db, recipientId).catch(() => []);
      const call = calls.find((item) => item.id === res.id);
      if (!call) return;
      const expiresAt = new Date(call.createdAt).getTime() + 40_000;
      if (expiresAt <= Date.now()) return;
      await pushNewMessage(db, {
        chatId, senderId: user.id, callRecipientId: recipientId, callExpiresAt: expiresAt,
        title: "Incoming call", body: "Open MatChat to answer.",
      });
    });
  }
  return NextResponse.json({ ok: true, id: res.id }, { status: 201 });
}
