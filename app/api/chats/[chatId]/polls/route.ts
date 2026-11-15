import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { db } from "@/lib/db";
import { enforceLimit } from "@/lib/rate-limit";
import { increment } from "@/lib/log";
import { createPollSchema } from "@/lib/validation";
import {
  createPollMessage,
  findMessageByClientKey,
  getMessageForUser,
  isSecretChat,
  isUniqueViolation,
  mayPostInChat,
  pollIdForMessage,
} from "@/lib/queries";
import { badRequest, forbidden, readBody, requireUnlockedUser } from "@/lib/api";
import { announceMessage } from "@/lib/send";

/**
 * POST /api/chats/[chatId]/polls — create a poll in a chat the caller may post in.
 *
 * A poll is a message, so it goes through the same doors a message does: the same
 * membership/block/read-only-channel check, the same reply-target validation, the
 * same idempotency key and the same fan-out (announceMessage). Anything less and a
 * poll would be a way to post into a channel you are only subscribed to, or to
 * notify everyone twice from a retried tap.
 *
 * The answer is deliberately small — `{ ok, pollId, messageId, message }` — because
 * the bubble reads its tally from /api/polls/[pollId]: the create response carries
 * the message row so the sender's thread can splice it in without a refetch, and
 * nothing else.
 */

/** The sender's own request may name the message it replies to; see mayPostInChat. */
export async function POST(req: NextRequest, ctx: { params: Promise<{ chatId: string }> }) {
  const gate = await requireUnlockedUser(req);
  if (!gate.ok) return gate.response;
  const user = gate.user;

  const { chatId: rawChatId } = await ctx.params;
  // A route parameter is attacker-controlled text: it is checked as a uuid here
  // rather than handed to Postgres, where a malformed id is a 500 with a driver
  // error in it instead of a 404 the client can act on.
  const chatId = z.uuid().safeParse(rawChatId).data;
  if (!chatId) return badRequest("Invalid chat id");

  // Per-user ceiling. A poll writes a message, fans out a realtime frame and fans
  // out push notifications, so it is metered like the send it is.
  const limited = await enforceLimit(db, "pollCreate", `user:${user.id}`);
  if (limited) return limited;

  const parsed = await readBody(req, createPollSchema);
  if (!parsed.ok) return parsed.response;
  const { question, options, allowMultiple, anonymous, closesAt, replyToId, clientKey } = parsed.data;

  // Same three refusals the send path makes, with the same wording: a poll in a
  // channel you cannot post in would otherwise be a broadcast primitive.
  const post = await mayPostInChat(db, chatId, user.id);
  if (post === "blocked") {
    return NextResponse.json(
      { error: "You have blocked this person. Unblock them to send a poll." },
      { status: 403 }
    );
  }
  if (post === "blocked-by") {
    return NextResponse.json({ error: "You can't send polls to this person." }, { status: 403 });
  }
  if (post !== "ok") return forbidden();

  /*
   * Secret chats refuse polls, and the reason is the same one that refuses
   * hosted stickers and provider music: the question and every option would sit
   * in the clear in `polls.options`, outside the end-to-end envelope, and every
   * vote would be a server-side write. A poll that is not encrypted is a hole in
   * a chat whose only promise is that the server cannot read it — so the honest
   * answer is no, rather than a poll whose text is silently plaintext.
   */
  if (await isSecretChat(db, chatId)) {
    return badRequest("Polls aren't available in secret chats");
  }

  /*
   * A replay is not a second poll. The lookup and the conflict branch below are
   * the same pair the message route uses: the first answers a retry after a lost
   * response, the second answers two retries racing each other, and both return
   * the poll the winner created instead of filling the chat with duplicates.
   */
  if (clientKey) {
    const prior = await findMessageByClientKey(db, chatId, user.id, clientKey);
    if (prior) {
      const pollId = await pollIdForMessage(db, prior.id);
      if (pollId) {
        increment("polls.replayed");
        return NextResponse.json({ ok: true, pollId, messageId: prior.id, message: prior }, { headers: { "x-matchat-replay": "1" } });
      }
    }
  }

  if (replyToId) {
    const replied = await getMessageForUser(db, replyToId, user.id);
    if (!replied || replied.chatId !== chatId) {
      return NextResponse.json({ error: "Reply target not found" }, { status: 404 });
    }
  }

  let created: Awaited<ReturnType<typeof createPollMessage>>;
  try {
    created = await createPollMessage(db, {
      chatId,
      creatorId: user.id,
      question,
      options,
      allowMultiple,
      anonymous,
      closesAt: closesAt ? new Date(closesAt) : null,
      replyToId: replyToId ?? null,
      clientKey,
    });
  } catch (err) {
    if (!clientKey || !isUniqueViolation(err)) throw err;
    // A racing retry hit the client-key index: the message that won is the poll.
    const winner = await findMessageByClientKey(db, chatId, user.id, clientKey);
    const pollId = winner ? await pollIdForMessage(db, winner.id) : null;
    if (!winner || !pollId) throw err;
    increment("polls.replayed_conflict");
    return NextResponse.json({ ok: true, pollId, messageId: winner.id, message: winner }, { headers: { "x-matchat-replay": "1" } });
  }

  // The same fan-out a normal send gets: realtime frame plus push. `content` is
  // the question — a poll's message text IS its question — so a @mention inside
  // it resolves and the notification preview reads as the question rather than
  // as the word "poll". The type on the row ("poll") still tells the client what
  // it is drawing, which is the half a preview cannot carry.
  await announceMessage(db, {
    chatId,
    message: created.message,
    sender: user,
    content: question,
  });

  return NextResponse.json(
    { ok: true, pollId: created.pollId, messageId: created.message.id, message: created.message },
    { status: 201 }
  );
}
