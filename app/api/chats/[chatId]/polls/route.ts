import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { db } from "@/lib/db";
import { badRequest, forbidden, readBody, requireUnlockedUser } from "@/lib/api";
import { enforceLimit } from "@/lib/rate-limit";
import { getMessageForUser, mayPostInChat } from "@/lib/queries";
import { createPollSchema } from "@/lib/validation";
import { createPoll } from "@/lib/polls";
import { announceMessage } from "@/lib/send";

/**
 * POST /api/chats/[chatId]/polls — ask a question with options.
 *
 * A poll IS a message: one row in `messages` (type `poll`, the question as its
 * content) plus the ballot table. That is what makes it appear in the thread,
 * count as the chat's last message, survive a reconnect replay, and get pushed to
 * devices with no tab open, without a single special case in those paths — the
 * announcement here is the same `announceMessage` a plain text send calls.
 *
 * Posting rights are checked exactly as a text send checks them, so a member who
 * cannot talk in a broadcast channel cannot start a vote there either.
 */
export async function POST(req: NextRequest, ctx: { params: Promise<{ chatId: string }> }) {
  const gate = await requireUnlockedUser(req);
  if (!gate.ok) return gate.response;
  const user = gate.user;

  const resolved = await ctx.params;
  const rawChatId = Array.isArray(resolved.chatId) ? resolved.chatId[0] : resolved.chatId;
  const chat = z.uuid().safeParse(rawChatId);
  if (!chat.success) return badRequest("Invalid chat id");
  const chatId = chat.data;

  const limited = await enforceLimit(db, "pollCreate", `user:${user.id}`);
  if (limited) return limited;

  const parsed = await readBody(req, createPollSchema);
  if (!parsed.ok) return parsed.response;
  const { question, options, allowMultiple, replyToId, clientKey } = parsed.data;

  const post = await mayPostInChat(db, chatId, user.id);
  if (post !== "ok") return forbidden();

  // A poll that replies to a message the sender cannot see would be a way to
  // confirm that message exists, so the target goes through the same viewer-scoped
  // read the ordinary reply path uses.
  if (replyToId) {
    const replied = await getMessageForUser(db, replyToId, user.id);
    if (!replied || replied.chatId !== chatId) {
      return NextResponse.json({ error: "Reply target not found" }, { status: 404 });
    }
  }

  const created = await createPoll(db, {
    chatId,
    senderId: user.id,
    question,
    options,
    allowMultiple: allowMultiple ?? false,
    replyToId: replyToId ?? null,
    clientKey: clientKey ?? null,
  });

  // A replay is not a new question: no second event, no second notification.
  if (created.replayed) {
    return NextResponse.json({
      ok: true,
      replayed: true,
      pollId: created.pollId,
      messageId: created.messageId,
    });
  }

  await announceMessage(db, {
    chatId,
    message: created.message,
    sender: user,
    content: question,
    // "New poll: …" beats the question alone: a lock screen should say what the
    // notification is, not pretend to be a sentence.
    previewOverride: `New poll: ${question.slice(0, 90)}`,
  });

  return NextResponse.json(
    { ok: true, message: created.message, pollId: created.pollId },
    { status: 201 }
  );
}
