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
  getMessageForUser,
  isParticipant,
  isSecretChat,
  secretPeerDeviceIds,
  listMessages,
  resolveThreadRoot,
  listMessagesBefore,
  listMessagesSince,
  mayPostInChat,
} from "@/lib/queries";
import { listMessagesQuerySchema, sendMessageSchema } from "@/lib/validation";
import { forbidden, readBody, readQuery, requireUnlockedUser } from "@/lib/api";
import { envelopeMissingDevices, isSecretEnvelope, SECRET_DEVICES_CHANGED } from "@/lib/secret-envelope";
import { secretAttachmentViolation } from "@/lib/secret-attachment";
import { MAX_MESSAGE_LENGTH, SECRET_MESSAGE_PREVIEW } from "@/lib/constants";
import { notifyChat } from "@/lib/realtime";
import { announceMessage } from "@/lib/send";
import { songById, songToTrack } from "@/lib/music/catalog";
import { authoritativeTrack, trackToSnapshot } from "@/lib/music/providers";
import { assertAttachmentsReferenceable, markIntentsAttached, UploadError } from "@/lib/uploads";
import { enforceChatModerationAndSlowmode } from "@/lib/group-platform";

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

  const { chatId, topicId, limit, after, afterId, before, beforeId, rootOnly } = parsed.data;

  if (!(await isParticipant(db, chatId, user.id))) return forbidden();

  // Timed media past its viewing window is removed here, server-side, before
  // the page is read — an expired row can never ride a poll back into a cache.
  // Anyone else online is told to re-fetch, so their countdown bubble vanishes
  // in realtime instead of lingering until their next poll.
  const expired = await expireTimedMedia(db, chatId);
  if (expired.removed > 0) {
    void Promise.all(expired.chatIds.map((cid) => notifyChat(db, cid, "message-update")));
  }

  // `rootOnly` is the chat line's view: top-level messages, with each root carrying
  // the count of replies the thread panel will show. Every other reader of these
  // three queries — the export above all — leaves the flag off and still sees the
  // replies, because they are messages in the chat and an export that quietly
  // dropped them would be a smaller lie than an empty thread.
  const scope = { rootOnly, ...(topicId ? { topicId } : {}) };
  const rows =
    after && afterId
      ? await listMessagesSince(db, chatId, user.id, { createdAt: after, id: afterId }, limit, scope)
      : before && beforeId
        ? await listMessagesBefore(db, chatId, user.id, { createdAt: before, id: beforeId }, limit, scope)
        : await listMessages(db, chatId, user.id, limit ?? DEFAULT_MESSAGES_PER_PAGE, scope);

  return NextResponse.json(rows);
}

/**
 * POST /api/messages — send a message into a chat the caller belongs to.
 */
export async function POST(req: NextRequest) {
  const gate = await requireUnlockedUser(req);
  if (!gate.ok) return gate.response;
  const user = gate.user;

  // A durable offline send belongs to the account that composed it. Cookies
  // can change in another tab between reconnect and replay; never post that
  // account's queued text under the newly signed-in account.
  const expectedUser = req.headers.get("x-matchat-expected-user");
  if (expectedUser && expectedUser !== user.id) {
    return NextResponse.json({ error: "The signed-in account changed; this queued message was not sent." }, { status: 409 });
  }

  // Per-user send ceiling: comfortably above human typing speed, far below what
  // a script needs to flood a chat.
  const limited = await enforceLimit(db, "messageSend", `user:${user.id}`);
  if (limited) return limited;

  const parsed = await readBody(req, sendMessageSchema);
  if (!parsed.ok) return parsed.response;

  const { chatId, content, type, topicId, replyToId, parentMessageId, attachments, timedSeconds, clientKey, music } =
    parsed.data;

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

  const modGate = await enforceChatModerationAndSlowmode(db, {
    chatId,
    senderId: user.id,
    content,
    topicId: topicId ?? null,
  });
  if (!modGate.ok) {
    return NextResponse.json({ error: modGate.error }, { status: modGate.status });
  }
  if (replyToId) {
    const replied = await getMessageForUser(db, replyToId, user.id);
    if (!replied || replied.chatId !== chatId) {
      return NextResponse.json({ error: "Reply target not found" }, { status: 404 });
    }
  }

  /*
   * Secret chats only ever accept ciphertext — words AND bytes.
   *
   * The server cannot verify the ciphertext — that is the point of E2EE — but it
   * can refuse the shapes that would turn the chat into a plaintext channel by
   * accident. A body that is not a well-formed envelope is one. An attachment
   * with no encryption marker is the other, and it is the one that matters now
   * that files are allowed: the marker (lib/secret-attachment.ts) is the only
   * evidence the server has that a client encrypted the bytes before uploading
   * them, so a missing one means the object in storage is readable by anyone who
   * can reach the bucket. Refusing is what keeps a buggy client from silently
   * downgrading the chat.
   *
   * Hosted media stays refused on its own terms: a sticker or GIF is a URL to
   * somebody else's CDN, so there are no bytes here to encrypt and the recipient
   * would fetch it in the clear.
   *
   * The plaintext length cap is applied the other way round: secret chats get the
   * envelope room, ordinary chats keep MAX_MESSAGE_LENGTH.
   */
  const secret = await isSecretChat(db, chatId);
  if (secret) {
    const violation = secretAttachmentViolation(attachments);
    if (violation) return NextResponse.json({ error: violation }, { status: 400 });
    if (attachments?.some((a) => a.type === "sticker" || a.type === "gif")) {
      return NextResponse.json(
        { error: "Secret chats can't send hosted stickers or GIFs" },
        { status: 400 }
      );
    }
    // Provider-reference music is somebody else's URL with no bytes to encrypt —
    // same policy as hosted stickers/GIFs. File-backed matchat music is allowed
    // through the existing uploadSecretFile sealing path (one audio attachment).
    if (music && (music.provider !== "matchat" || (attachments?.length ?? 0) === 0)) {
      return NextResponse.json(
        { error: "Secret chats can't send hosted music — send the file instead" },
        { status: 400 }
      );
    }
    // A media message names its type; a text message may omit it. What is refused
    // is a media type with nothing attached — a bubble pointing at no bytes.
    // Music is the deliberate exception: provider tracks carry metadata only.
    if (type && type !== "text" && type !== "music" && (attachments?.length ?? 0) === 0) {
      return NextResponse.json({ error: "Secret chats only support text messages" }, { status: 400 });
    }
    // A caption is optional (a photo needs none); when there is one, it is an
    // envelope. The send schema already refuses a message with neither.
    if (content && !isSecretEnvelope(content)) {
      return NextResponse.json(
        { error: "Secret chats require end-to-end encrypted content" },
        { status: 400 }
      );
    }
    /*
     * A one-to-one message has to be sealed for every device the other person
     * has. The server cannot read the envelope, but it can read WHO it is for,
     * and a sender working from a stale list — a tab open since before the other
     * person moved to a new phone — would otherwise have every message stored
     * and none of them readable where they are now being read.
     *
     * 409 rather than 400: nothing is wrong with the request, the list it was
     * built from has moved on. The code is what the client acts on — it seals
     * again for the current devices and resends — so the person sending never
     * sees this unless that also fails.
     */
    const required = await secretPeerDeviceIds(db, chatId, user.id);
    // Uploaded ciphertext cannot be resealed by retrying the caption. Refuse an
    // outdated v4 marker separately so the user can reselect and encrypt the
    // file for the new roster rather than sending an unreadable attachment.
    if (required && attachments?.some((attachment) => {
      const marker = attachment.enc;
      return marker?.v === 4 && required.some((id) => !Object.prototype.hasOwnProperty.call(marker.k, id));
    })) {
      increment("secret.attachment_devices_changed");
      return NextResponse.json({
        error: "The recipient's devices changed. Remove the attachment, reopen the chat, and attach it again.",
        code: "secret_attachment_devices_changed",
      }, { status: 409 });
    }
    if (content) {
      if (required && envelopeMissingDevices(content, required).length > 0) {
        increment("secret.devices_changed");
        return NextResponse.json(
          {
            error:
              "The other person is using a device this message was not encrypted for. Reopen the chat and send it again.",
            code: SECRET_DEVICES_CHANGED,
          },
          { status: 409 }
        );
      }
    }
  } else {
    if (content && content.length > MAX_MESSAGE_LENGTH) {
      return NextResponse.json(
        { error: `Message cannot exceed ${MAX_MESSAGE_LENGTH} characters` },
        { status: 400 }
      );
    }
    /*
     * A timer on the WORDS is a secret-chat feature, and only a secret chat gets
     * one. In an ordinary chat the text sits in the database in the clear, so a
     * countdown would be a promise the server cannot keep to anybody but the two
     * people looking at the screen — the row is still readable from a backup, a
     * replica, or the admin console. The wire schema cannot tell the two apart
     * (whether a chat is secret is a row, not a request field), so the refusal
     * lives here, next to the row it just read.
     */
    if (timedSeconds != null && (attachments?.length ?? 0) === 0) {
      return NextResponse.json(
        { error: "Self-destructing messages are only available in secret chats" },
        { status: 400 }
      );
    }
  }

  /*
   * "Reply in thread" is a claim about a message in THIS chat, so it is checked as
   * one: an id from a chat the sender is not in must not be able to attach their
   * words to somebody else's conversation (or learn, by trial, that the id exists).
   *
   * The id is then flattened to the thread's root, and the reply lands in the chat
   * the root lives in — not the chat id in the body, if they disagree. Silently
   * correcting the chat would be its own bug, so a mismatch is a plain 400.
   */
  let threadRootId: string | null = null;
  if (parentMessageId) {
    const root = await resolveThreadRoot(db, parentMessageId, user.id);
    if (!root) return NextResponse.json({ error: "Thread target not found" }, { status: 404 });
    if (root.chatId !== chatId) {
      return NextResponse.json({ error: "That message is in a different chat" }, { status: 400 });
    }
    threadRootId = root.rootId;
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

  /*
   * Music anti-forgery: when provider ≠ matchat, re-resolve (provider, trackId)
   * through the provider cache and OVERWRITE title/artist/album/artwork/preview
   * with authoritative values. Fail closed if re-resolution fails — consistent
   * with repo culture ("Can't verify that track right now — send the file instead").
   * Forwards copy the stored snapshot without re-resolve (forwardedFromName precedent).
   */
  let musicMetadata: Record<string, unknown> | null = null;
  let resolvedType =
    type ?? (music ? "music" : attachments && attachments.length ? attachments[0].type : "text");
  if (music) {
    const shareExtras = {
      ...(music.listenInvite ? { listenInvite: true } : {}),
      ...(typeof music.clipStartMs === "number" ? { clipStartMs: music.clipStartMs } : {}),
      ...(typeof music.clipEndMs === "number" ? { clipEndMs: music.clipEndMs } : {}),
      ...(music.dedication ? { dedication: music.dedication } : {}),
    };
    if (music.provider === "matchat") {
      if ((attachments?.length ?? 0) === 0) {
        const song = await songById(db, music.trackId);
        if (!song) return NextResponse.json({ error: "That song is not in the catalog" }, { status: 400 });
        musicMetadata = { music: { ...songToTrack(song), ...shareExtras } };
      } else {
        musicMetadata = { music: { ...music, ...shareExtras } };
      }
      resolvedType = "music";
    } else {
      const authoritative = await authoritativeTrack(music.provider, music.trackId);
      if (!authoritative) {
        return NextResponse.json(
          { error: "Can't verify that track right now — send the file instead" },
          { status: 400 }
        );
      }
      musicMetadata = {
        music: {
          provider: authoritative.provider,
          trackId: authoritative.trackId,
          ...trackToSnapshot(authoritative),
          // The invitation is consent to offer a chat-scoped live session;
          // recipients must opt in and the session endpoint rechecks membership.
          ...shareExtras,
        },
      };
      resolvedType = "music";
    }
  }

  let message: Awaited<ReturnType<typeof createMessage>>;
  try {
    message = await createMessage(db, chatId, user.id, content?.trim() || null, {
      type: resolvedType,
      topicId: topicId ?? null,
      replyToId,
      parentMessageId: threadRootId,
      attachments: attachments?.length ? attachments : undefined,
      timedSeconds: timedSeconds ?? null,
      clientKey: clientKey ?? null,
      metadata: musicMetadata,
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

  /*
   * Realtime + push fan-out lives in announceMessage so that every later writer
   * of a message row — a poll, a pin, a scheduled send fired by the cron job —
   * delivers exactly what a normal send delivers.
   */
  await announceMessage(db, {
    chatId,
    message,
    sender: user,
    // A secret chat's content is ciphertext: mention resolution and previews
    // must never be fed it, so the preview is a fixed lock label instead. The
    // realtime snapshot below still carries the row (ciphertext) so the
    // recipient's client can decrypt it instantly.
    content: secret ? null : content ?? null,
    timedSeconds: timedSeconds ?? null,
    previewOverride: secret ? SECRET_MESSAGE_PREVIEW : undefined,
  });

  return NextResponse.json(message, { status: 201 });
}
