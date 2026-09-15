import type { Db } from "@/lib/db";
import { getChatBrief, resolveMentions } from "@/lib/queries";
import { notifyChat } from "@/lib/realtime";
import { pushNewMessage } from "@/lib/push";
import { lastMessagePreview, userLabel } from "@/lib/chat-format";
import type { MessageRow } from "@/lib/chat-format";
import { mentionedUsernames } from "@/lib/message-entities";

/**
 * Everything that happens AFTER a message row exists.
 *
 * WHY THIS IS A MODULE — the send path used to be one block inside
 * `POST /api/messages`, and every later feature that writes a message (a poll, a
 * location pin, a scheduled send that fires at 07:00 from a cron job) would
 * otherwise have to copy ~40 lines of subtle behaviour: the timed-media rule that
 * withholds the payload from the realtime event, the mention resolution scoped to
 * THIS chat, the DM-versus-group title, the lock-screen preview of a caption that
 * nobody has opened yet. Copying it is how a feature ships without push
 * notifications, or worse, with a leak.
 *
 * Two rules hold here:
 *
 *   • The realtime fan-out is awaited, the push fan-out is not. Resolving the
 *     participant list is fast and local; waiting on third-party push services
 *     would add their latency to every send, and a notification that fails is not
 *     a message that failed.
 *   • Nothing in here can throw at the caller. A message that exists in the
 *     database is delivered; a broken notification does not un-send it, and a
 *     route that answers 500 after the INSERT invites the client to retry and
 *     duplicate.
 */
export async function announceMessage(
  db: Db,
  args: {
    chatId: string;
    /** The row as the sender sees it — already authorized, already hydrated. */
    message: MessageRow;
    sender: { id: string; name?: string | null; displayName?: string | null; username?: string | null };
    /** Message text, for mentions and for the preview. */
    content: string | null;
    /** Timed media withholds the payload: see the comment on the notifyChat call. */
    timedSeconds?: number | null;
    /** Where the bubble says more than a preview can ("Poll: …"). */
    previewOverride?: string;
  }
): Promise<void> {
  const { chatId, message, sender, content } = args;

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
  await notifyChat(db, chatId, "message", args.timedSeconds ? undefined : { message }).catch(() => {});

  void (async () => {
    const chat = await getChatBrief(db, chatId).catch(() => null);
    // @mentions are resolved against this chat's actual membership, so message
    // text can only ever ping someone already in the room.
    const mentioned = await resolveMentions(db, chatId, sender.id, mentionedUsernames(content)).catch(() => []);
    const label = userLabel({
      name: sender.name ?? null,
      displayName: sender.displayName ?? null,
      username: sender.username ?? "",
    });
    // In a DM the sender IS the subject; a group needs both names.
    const isDirect = (chat?.type ?? "direct") === "direct";
    const title = isDirect ? label : chat?.name || "New message";
    // An unopened timed message hides its caption from everyone — including
    // push previews, which would otherwise leak it on the lock screen.
    const isTimed = !!args.timedSeconds;
    // Music shares: prefer the verified "🎵 Title — Artist" label over a bare type.
    let musicLabel: string | null = null;
    if (message.type === "music" && message.metadata && typeof message.metadata === "object") {
      const m = (message.metadata as { music?: { title?: unknown; artist?: unknown } }).music;
      if (m && typeof m.title === "string" && typeof m.artist === "string") {
        musicLabel = `${m.title.trim().slice(0, 200)} — ${m.artist.trim().slice(0, 200)}`;
      }
    }
    // A game card's push says which game arrived, not just "Game".
    let gameLabel: string | null = null;
    if (message.type === "game" && message.metadata && typeof message.metadata === "object") {
      const g = (message.metadata as { game?: { label?: unknown } }).game;
      if (g && typeof g.label === "string" && g.label.trim()) {
        gameLabel = g.label.trim().slice(0, 200);
      }
    }
    const preview =
      args.previewOverride ??
      lastMessagePreview(
        {
          id: message.id,
          content: isTimed ? null : content?.trim() || null,
          type: message.type,
          createdAt: message.createdAt,
          senderId: sender.id,
          senderName: label,
          isMine: false,
          deletedAt: null,
          isTimed,
          musicLabel,
          gameLabel,
        },
        isDirect ? "direct" : "group"
      ) ??
      "New message";

    await pushNewMessage(db, {
      chatId,
      senderId: sender.id,
      title,
      body: preview,
      mentionedUserIds: mentioned.map((m) => m.userId),
    });
  })().catch(() => {});
}
