import { NextRequest, NextResponse } from "next/server";
import { increment, logger } from "@/lib/log";
import { db } from "@/lib/db";
import { enforceLimit } from "@/lib/rate-limit";
import {
  DEFAULT_MESSAGES_PER_PAGE,
  findMessageByClientKey,
  isUniqueViolation,
  createMessage,
  expireTimedMedia,
  getChatBrief,
  getMessageForUser,
  isParticipant,
  listMessages,
  resolveMentions,
  listMessagesBefore,
  listMessagesSince,
  mayPostInChat,
} from "@/lib/queries";
import { listMessagesQuerySchema, sendMessageSchema } from "@/lib/validation";
import { forbidden, readBody, readQuery, requireUnlockedUser } from "@/lib/api";
import { notifyChat } from "@/lib/realtime";
import { pushNewMessage } from "@/lib/push";
import { lastMessagePreview, userLabel } from "@/lib/chat-format";
import { assertAttachmentsReferenceable, markIntentsAttached, UploadError } from "@/lib/uploads";
import { mentionedUsernames } from "@/lib/message-entities";

/**
 * GET /api/messages?chatId=… — messages of a chat, oldest-first.
 *
 * Two modes:
 *   • no cursor  → the most recent `limit` messages (initial thread load)
 *   • after + afterId → only messages newer than that keyset cursor (polling)
 *   • before + beforeId → the page of messages OLDER than that cursor, which is
 *     how the thread loads earlier history when you scroll up
 *
 * Authorization is a participant check before any read: a valid-looking chatId
 * belonging to someone else must not leak history.
 */
export async function GET(req: NextRequest) {
  const gate = await requireUnlockedUser(req);
  if (!gate.ok) return gate.response;
  const user = gate.user;

  const parsed = readQuery(req, listMessagesQuerySchema);
  if (!parsed.ok) return parsed.response;

  const { chatId, limit, after, afterId, before, beforeId } = parsed.data;

  if (!(await isParticipant(db, chatId, user.id))) return forbidden();

  // Timed media past its viewing window is removed here, server-side, before
  // the page is read — an expired row can never ride a poll back into a cache.
  // Anyone else online is told to re-fetch, so their countdown bubble vanishes
  // in realtime instead of lingering until their next poll.
  const expired = await expireTimedMedia(db, chatId);
  if (expired.removed > 0) {
    void Promise.all(expired.chatIds.map((cid) => notifyChat(db, cid, "message-update")));
  }

  const rows =
    after && afterId
      ? await listMessagesSince(db, chatId, user.id, { createdAt: after, id: afterId }, limit)
      : before && beforeId
        ? await listMessagesBefore(db, chatId, user.id, { createdAt: before, id: beforeId }, limit)
        : await listMessages(db, chatId, user.id, limit ?? DEFAULT_MESSAGES_PER_PAGE);

  return NextResponse.json(rows);
}

/**
 * POST /api/messages — send a message into a chat the caller belongs to.
 */
export async function POST(req: NextRequest) {
  const gate = await requireUnlockedUser(req);
  if (!gate.ok) return gate.response;
  const user = gate.user;

  // Per-user send ceiling: comfortably above human typing speed, far below what
  // a script needs to flood a chat.
  const limited = await enforceLimit(db, "messageSend", `user:${user.id}`);
  if (limited) return limited;

  const parsed = await readBody(req, sendMessageSchema);
  if (!parsed.ok) return parsed.response;

  const { chatId, content, type, replyToId, attachments, timedSeconds, clientKey } = parsed.data;

  // Members of a DM/group may post; in a broadcast channel only the owner may;
  // a DM where either side has blocked the other accepts nothing from either.
  const post = await mayPostInChat(db, chatId, user.id);
  if (post === "blocked") {
    return NextResponse.json(
      { error: "You have blocked this person. Unblock them to send a message." },
      { status: 403 }
    );
  }
  if (post === "blocked-by") {
    // Deliberately vague: confirming "they blocked you" is information the
    // blocker did not choose to share.
    return NextResponse.json(
      { error: "You can't send messages to this person." },
      { status: 403 }
    );
  }
  if (post !== "ok") return forbidden();
  if (replyToId) {
    const replied = await getMessageForUser(db, replyToId, user.id);
    if (!replied || replied.chatId !== chatId) {
      return NextResponse.json({ error: "Reply target not found" }, { status: 404 });
    }
  }

  /*
   * Idempotent send. The lookup runs BEFORE the attachment assertion, because a
   * replay is not a new send: its upload intents were already claimed by the
   * first attempt, and validating them again would fail a request for a message
   * that is already delivered. Replaying returns the original answer — same row,
   * same status — and deliberately does none of the side effects: no second event,
   * no second fan-out, no second push notification.
   *
   * This is the whole point of the key. "The request failed" is not evidence that
   * the message was not sent; on a flaky connection the usual truth is that the
   * POST landed and the RESPONSE died, and a retry without a key is then a
   * duplicate message in a group chat.
   */
  if (clientKey) {
    const prior = await findMessageByClientKey(db, chatId, user.id, clientKey);
    if (prior) {
      // Counted, not logged: a replay is normal and correct, and the number that
      // matters is "are replays common", which is a rate — not one line per retry
      // of a message on a bad connection.
      increment("messages.replayed");
      return NextResponse.json(prior, { headers: { "x-matchat-replay": "1" } });
    }
  }

  /*
   * Every attachment key must be one this user is entitled to reference.
   *
   * Without this, the read-authorization chain (key → attachment → message →
   * chat → participant) could be *created* by the attacker: attach a key learned
   * elsewhere to a message in a chat you are in, and you have just made yourself
   * a participant of a chat that references the victim's object — which is
   * exactly what canReadObjectKey then checks. The intent table is the allowlist
   * that closes that loop, and it also refuses an object that was never verified
   * (or has since expired), so a message can never point at garbage.
   */
  try {
    await assertAttachmentsReferenceable(db, user.id, attachments ?? []);
  } catch (err) {
    if (err instanceof UploadError) {
      return NextResponse.json({ error: err.message, code: err.code }, { status: err.status });
    }
    throw err;
  }

  let message: Awaited<ReturnType<typeof createMessage>>;
  try {
    message = await createMessage(db, chatId, user.id, content?.trim() || null, {
      type: type ?? (attachments && attachments.length ? attachments[0].type : "text"),
      replyToId,
      attachments: attachments?.length ? attachments : undefined,
      timedSeconds: timedSeconds ?? null,
      clientKey: clientKey ?? null,
    });
  } catch (err) {
    // Two retries in flight at once (double tap, or a retry racing the poll that
    // was about to reconcile it): the loser hits the unique index. That is a
    // success with a different answer, so it is turned into the row that won
    // rather than a 500 — from the client's side there is nothing to retry.
    if (!clientKey || !isUniqueViolation(err)) throw err;
    const winner = await findMessageByClientKey(db, chatId, user.id, clientKey);
    if (!winner) throw err;
    increment("messages.replayed_conflict");
    return NextResponse.json(winner, { headers: { "x-matchat-replay": "1" } });
  }

  // Claim the intent rows so the cleanup job leaves these objects alone. Awaited
  // on purpose: a row still marked `completed` past its TTL would be swept, and
  // the message would lose its media. The catch keeps a bookkeeping failure from
  // turning a sent message into a 500.
  await markIntentsAttached(
    db,
    user.id,
    (attachments ?? []).map((a) => a.key).filter((k): k is string => typeof k === "string" && k.length > 0)
  ).catch((err) => logger.error("upload intent marking failed", err, { code: "upload_intent_marking_failed" }));

  // Push to everyone in the chat who is streaming from this instance. Awaited
  // (it only resolves the participant list) but never able to throw, so a
  // fan-out problem cannot turn a delivered message into an error response.
  //
  // A timed message is the one case that must NOT carry its snapshot: the row
  // is hydrated for the SENDER, and a sender may always see their own unopened
  // media — so the row holds exactly the caption and attachment the recipients
  // are not entitled to yet. Sending the event without a payload makes every
  // client refetch instead, and each of them gets its own per-viewer row
  // (sender: the media; recipients: the locked tile).
  await notifyChat(db, chatId, "message", timedSeconds ? undefined : { message });

  // Web Push for devices with no tab open. Fire-and-forget on purpose: waiting
  // on third-party push services would add their latency to every send, and a
  // notification that fails is not a message that failed. pushNewMessage never
  // throws and enforces mute / notifications-off / blocking itself.
  void (async () => {
    const chat = await getChatBrief(db, chatId).catch(() => null);
    // @mentions are resolved against this chat's actual membership, so message
    // text can only ever ping someone already in the room.
    const mentioned = await resolveMentions(
      db,
      chatId,
      user.id,
      mentionedUsernames(content)
    ).catch(() => []);
    const sender = userLabel({
      name: user.name ?? null,
      displayName: user.displayName ?? null,
      username: user.username ?? "",
    });
    // In a DM the sender IS the subject; a group needs both names.
    const isDirect = (chat?.type ?? "direct") === "direct";
    const title = isDirect ? sender : chat?.name || "New message";
    // An unopened timed message hides its caption from everyone — including
    // push previews, which would otherwise leak it on the lock screen.
    const isTimed = !!timedSeconds;
    const preview =
      lastMessagePreview(
        {
          id: message.id,
          content: isTimed ? null : content?.trim() || null,
          type: message.type,
          createdAt: message.createdAt,
          senderId: user.id,
          senderName: sender,
          isMine: false,
          deletedAt: null,
          isTimed,
        },
        isDirect ? "direct" : "group"
      ) ?? "New message";

    await pushNewMessage(db, {
      chatId,
      senderId: user.id,
      title,
      body: preview,
      mentionedUserIds: mentioned.map((m) => m.userId),
    });
  })();

  return NextResponse.json(message, { status: 201 });
}
