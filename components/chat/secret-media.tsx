"use client";
import { createContext, useContext, useMemo, type ReactNode } from "react";
import type { MessageAttachment } from "@/lib/chat-format";
import { parseSecretAttachmentEnvelope } from "@/lib/secret-attachment";
import { decryptSecretFile } from "@/lib/secret-chat";
import {
  loadMedia,
  useMediaUrl,
  type MediaTransform,
  type UseMediaUrlState,
} from "./media-loader";

/**
 * Opening a secret chat's attachment.
 *
 * The bytes in storage are ciphertext, and every renderer in this app is written
 * against a URL it can put in a `src` attribute. Rather than teach six bubbles,
 * a player and a full-screen viewer about encryption, the decryption happens
 * where the bytes are already being turned into something renderable: the media
 * loader takes a transform, and a secret attachment supplies one.
 *
 * Two properties make that safe rather than merely convenient:
 *
 *   • The transform runs INSIDE the download, before anything is cached or handed
 *     to a component. There is no intermediate object URL holding ciphertext that
 *     a renderer could reach for, and no path that falls back to the original URL
 *     — a file this device cannot decrypt throws, and the tile stays locked.
 *   • The chat id comes from this provider, not from the message row. The
 *     additional authenticated data is a fact about the conversation the user is
 *     actually looking at, so a row that arrives carrying somebody else's chat id
 *     cannot make this device decrypt against it.
 */
const SecretChatContext = createContext<string | null>(null);

/**
 * Wrap a chat's messages in the secret-chat scope.
 *
 * `chatId` is null for an ordinary chat, which is what makes every attachment in
 * it resolve through the plain loader — the hook below is called unconditionally
 * either way, because a conditional hook is a bug that only shows up when the
 * chat type changes.
 */
export function SecretChatProvider({
  chatId,
  children,
}: {
  /** The chat id when the chat is secret, otherwise null. */
  chatId: string | null;
  children: ReactNode;
}) {
  return <SecretChatContext.Provider value={chatId}>{children}</SecretChatContext.Provider>;
}

/** The chat whose session key opens these attachments, or null in a plain chat. */
export function useSecretChatId(): string | null {
  return useContext(SecretChatContext);
}

/**
 * Is this attachment's stored bytes ciphertext?
 *
 * A presentational question with a security answer: an encrypted attachment must
 * never be handed to a renderer as a URL, because the URL serves ciphertext. Every
 * component that would otherwise write `src={a.url}` asks this first.
 */
export function isEncryptedAttachment(
  a: Pick<MessageAttachment, "enc"> | null | undefined
): boolean {
  return parseSecretAttachmentEnvelope(a?.enc) !== null;
}

/**
 * The transform that opens one attachment, or null when there is nothing to do.
 *
 * Exported separately from the hook because the timed-media pre-download
 * (use-timed-open.ts) fetches bytes outside React and needs the same rule: a
 * secret attachment must be decrypted on the way in, not after the clock starts.
 */
export function secretMediaTransform(
  chatId: string | null,
  a: Pick<MessageAttachment, "enc" | "mimeType"> | null | undefined
): MediaTransform | null {
  if (!chatId || !a) return null;
  const enc = parseSecretAttachmentEnvelope(a.enc);
  if (!enc) return null;
  // The mime type travels in the attachment, not in the stored object: what the
  // server sniffed from random-looking ciphertext is useless to a player.
  const mimeType = a.mimeType || "application/octet-stream";
  return {
    // The cache key names the KEY, not just the bytes: two files could in
    // principle share a nonce and length while being sealed with different
    // chain positions, and a cache hit on the wrong one would show the wrong
    // picture under a plausible-looking filename.
    tag: `secret:${chatId}:${enc.e ?? "-"}:${enc.n ?? "-"}:${enc.iv}:${enc.len}`,
    run: async (blob: Blob): Promise<Blob> => {
      const plain = await decryptSecretFile(chatId, enc, new Uint8Array(await blob.arrayBuffer()));
      // Throwing is the honest failure: the loader rejects, the caller renders
      // the locked tile, and the ciphertext is never handed to a renderer.
      if (!plain) throw new Error("This file can't be opened on this device");
      return new Blob([plain as unknown as BlobPart], { type: mimeType });
    },
  };
}

/**
 * Warm an attachment the way it will actually be opened.
 *
 * Used for the viewer's neighbours: warming a secret file with the plain loader
 * would fill the cache with ciphertext under a key nobody reads, and cost a
 * second download when the file is opened for real.
 */
export function warmAttachment(
  chatId: string | null,
  a: Pick<MessageAttachment, "url" | "enc" | "mimeType"> | null | undefined
): void {
  if (!a) return;
  void loadMedia(a.url, undefined, secretMediaTransform(chatId, a)).catch(() => {
    /* a failed warm-up just means the next open downloads it */
  });
}

/**
 * `useMediaUrl` for an attachment row: the same download, progress and error
 * states, with decryption inserted for the attachments that need it.
 *
 * Swap-in by design — the six call sites in MessageMedia and the one in
 * MediaViewer keep their progress bars, their retry affordances and their
 * timed-media strictness, and gain the ability to open a secret file.
 */
export function useAttachmentMedia(
  a: Pick<MessageAttachment, "url" | "enc" | "mimeType"> | null | undefined,
  opts: { immediate?: boolean } = {}
): UseMediaUrlState {
  const chatId = useSecretChatId();
  // Memoized so the transform's identity is stable across renders: the loader
  // keys its cache and its in-flight dedupe on it, and useMediaUrl lists it as a
  // dependency of the download callback.
  const transform = useMemo(() => secretMediaTransform(chatId, a), [chatId, a]);
  return useMediaUrl(a?.url ?? null, { ...opts, transform });
}
