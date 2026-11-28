"use client";
import { toastInfo } from "@/lib/ui-toast";
import { appendDraftAttachments, type SendMessageInput } from "@/lib/chat-queries";
import { encryptSecretText } from "@/lib/secret-chat";
import type { UploadMeta } from "./uploads";

/**
 * Where a finished upload goes when the chat it was started in is no longer on
 * screen.
 *
 * The bug this exists for: pick a file in one conversation, switch to another
 * while it uploads, and the file was sent to the second one. The bytes were
 * always addressed correctly — the upload client was handed the right chat id —
 * but the composer is ONE component instance that the page reuses for every
 * conversation, so the completion ran into whatever chat was on screen by then
 * and the next press of send posted it there.
 *
 * Two facts fix it, and they are the whole rule:
 *
 *   1. an upload is pinned to the chat it STARTED in (the batch below, captured
 *      when the user commits to it, not read when the bytes land)
 *   2. when that chat is no longer on screen, the result is put where it would
 *      have gone had the user stayed — not into the composer that happens to be
 *      showing
 *
 * "Where it would have gone" has exactly two answers, and they are different on
 * purpose:
 *
 *   • a photo or a file waits in the composer for a caption, so it goes to that
 *     chat's DRAFT, which the composer restores — attachments, caption and all —
 *     the moment the user goes back
 *   • a self-destructing message or a voice note is a SEND, not a draft: its timer
 *     (or its nature as a recording) is a property of sending it, so parking the
 *     bytes in a draft would quietly strip the timer. Those are posted straight
 *     into the chat they were made in.
 *
 * Leaving the chat does not cancel anything. It changes who is looking at it.
 */

/** The chat an upload belongs to, captured when it is started. */
export interface UploadBatch {
  chatId: string;
  /** A reply target belongs to the conversation it was chosen in, so it rides along. */
  replyToId: string | null;
}

/**
 * The three places a finished upload can go.
 *
 * Kept as a pure function of the two chat ids and the timer because it is the
 * decision the bug was about, and it should be readable — and testable — without
 * a browser around it.
 */
export function uploadDestination(
  batch: UploadBatch,
  currentChatId: string,
  timedSeconds: number | null
): "composer" | "draft" | "send" {
  if (batch.chatId === currentChatId) return "composer";
  return timedSeconds == null ? "draft" : "send";
}

/**
 * Park attachments in the chat they were uploaded for.
 *
 * Read-then-write inside `appendDraftAttachments`, because that chat usually has
 * a draft of its own by now and a blind PUT would delete its text, its quote and
 * its other staged files.
 */
export async function parkUploadInOwnerChat(
  batch: UploadBatch,
  attachments: UploadMeta[],
  caption: string
): Promise<void> {
  try {
    await appendDraftAttachments(batch.chatId, attachments, caption);
    toastInfo("Upload finished in the background", {
      description: "The file is waiting in that chat's draft, where you started it.",
    });
  } catch (err) {
    toastInfo("Couldn't save that upload", { description: (err as Error)?.message });
  }
}

/**
 * Post bytes that have already been uploaded into the chat they were made in.
 *
 * `post` is the composer's explicit-chat send (see usePostMessageToChat) rather
 * than the chat-bound mutation, because the whole point is that the destination
 * is named here instead of being whatever is on screen.
 */
export async function sendUploadToOwnerChat(params: {
  batch: UploadBatch;
  attachments: UploadMeta[];
  caption: string;
  timedSeconds: number | null;
  isSecret: boolean;
  isSecretGroup: boolean;
  post: (chatId: string, input: SendMessageInput) => Promise<unknown>;
}): Promise<void> {
  const { batch, attachments, caption, timedSeconds, isSecret, isSecretGroup, post } = params;
  try {
    const words = caption.trim();
    // The BYTES were sealed with this chat's key at upload time; the caption is
    // sealed here, on the device, exactly as it would have been had the user
    // stayed in the conversation.
    const envelope =
      isSecret && words
        ? await encryptSecretText(batch.chatId, words, isSecretGroup ? "group" : "direct")
        : null;
    await post(batch.chatId, {
      ...(envelope ? { content: envelope, secretText: words } : { content: words }),
      replyToId: batch.replyToId,
      type: attachments[0].type,
      attachments,
      ...(timedSeconds != null ? { timedSeconds } : {}),
      clientKey: crypto.randomUUID(),
    });
    toastInfo("Sent to the chat you started it in");
  } catch (err) {
    console.error("cross-chat media send failed:", err);
    toastInfo("Couldn't send that", { description: (err as Error)?.message });
  }
}
