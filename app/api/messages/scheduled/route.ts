import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { db } from "@/lib/db";
import { enforceLimit } from "@/lib/rate-limit";
import { isSecretChat, mayPostInChat } from "@/lib/queries";
import { createScheduledMessage, listScheduledMessages } from "@/lib/scheduled";
import { badRequest, forbidden, notFound, readBody, requireUnlockedUser } from "@/lib/api";
import { scheduleMessageSchema } from "@/lib/validation";

/**
 * /api/messages/scheduled — the queue of messages this user has asked to be sent
 * later.
 *
 * GET  ?chatId=…  → `{ scheduled: […] }`, the caller's own pending and failed rows.
 * POST            → queue one.
 *
 * A queued row is not a message: it does not appear in the thread, notifies
 * nobody, and is not searchable or forwardable. It becomes an ordinary message
 * only when the cron job delivers it (see lib/scheduled.ts for why the
 * authorization is re-checked at that point rather than trusted from here).
 *
 * ── SECRET CHATS ARE REFUSED ─────────────────────────────────────────────────
 * A secret chat's text is encrypted on the device at the moment of sending. A
 * row waiting in this table would have to hold that text in the clear until its
 * time came — which is exactly what a secret chat promises not to do. So
 * queueing one is a 400, and the composer does not offer the option. The
 * alternative would be a "secret" message sitting readable in a server-side
 * table, and no amount of UI could make that honest.
 */

export async function GET(req: NextRequest) {
  const gate = await requireUnlockedUser(req);
  if (!gate.ok) return gate.response;

  const chatId = new URL(req.url).searchParams.get("chatId");
  if (chatId && !z.uuid().safeParse(chatId).success) return badRequest("Invalid chat id");

  const scheduled = await listScheduledMessages(db, gate.user.id, chatId);
  return NextResponse.json({ scheduled });
}

export async function POST(req: NextRequest) {
  const gate = await requireUnlockedUser(req);
  if (!gate.ok) return gate.response;
  const user = gate.user;

  const limited = await enforceLimit(db, "messageSchedule", `user:${user.id}`);
  if (limited) return limited;

  const body = await readBody(req, scheduleMessageSchema);
  if (!body.ok) return body.response;
  const { chatId, content, scheduledAt, replyToId } = body.data;

  // Same participant gate an ordinary send goes through: queueing is not a way to
  // discover a chat you are not in, and a stranger gets the same 404.
  const allowed = await mayPostInChat(db, chatId, user.id);
  if (allowed === "no-member") return notFound("Chat");
  if (allowed !== "ok") return forbidden();

  if (await isSecretChat(db, chatId)) {
    return badRequest("Secret chats cannot queue a message — the text would wait here unencrypted");
  }

  const scheduled = await createScheduledMessage(db, {
    userId: user.id,
    chatId,
    content,
    scheduledAt: new Date(scheduledAt),
    replyToId: replyToId ?? null,
  });
  return NextResponse.json({ ok: true, scheduled });
}
