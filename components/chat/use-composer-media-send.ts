"use client";
import { useCallback } from "react";
import { toastBad, toastInfo } from "@/lib/ui-toast";
import type { MusicTrack } from "@/lib/player";
import type { GifPick, StickerPick } from "./StickerGifPanels";
import type { UploadMeta } from "./uploads";
import {
  musicSharePayload,
  SECRET_MUSIC_REFUSE,
} from "@/components/music/send-music";
import type { SendMessageInput } from "@/lib/chat-queries";

type MutateSend = {
  mutate: (
    input: SendMessageInput,
    opts?: {
      onSuccess?: () => void;
      onError?: (err: Error) => void;
    }
  ) => void;
};

/**
 * Sticker / GIF / catalog-music share helpers for the composer.
 * Hosted media has nothing to upload — the message carries a URL (or a music
 * identity). Secret chats refuse all three: there are no bytes to encrypt.
 */
export function useComposerMediaSend(args: {
  isSecret: boolean;
  sendMedia: (items: UploadMeta[]) => void;
  sendMessage: MutateSend;
  replyToId: string | null;
  onSent: () => void;
}) {
  const { isSecret, sendMedia, sendMessage, replyToId, onSent } = args;

  const refuseHosted = useCallback(() => {
    toastInfo("Secret chats can't send hosted stickers or GIFs");
  }, []);

  const sendSticker = useCallback(
    (pick: StickerPick) => {
      if (isSecret) return refuseHosted();
      sendMedia([
        {
          key: "",
          url: pick.url,
          type: "sticker",
          filename: pick.label,
          size: 0,
          mimeType: "image/gif",
          width: pick.width,
          height: pick.height,
        },
      ]);
    },
    [sendMedia, isSecret, refuseHosted]
  );

  const sendGif = useCallback(
    (pick: GifPick) => {
      if (isSecret) return refuseHosted();
      sendMedia([
        {
          key: "",
          url: pick.url,
          type: "gif",
          filename: pick.label,
          size: 0,
          mimeType: "image/gif",
          width: pick.width,
          height: pick.height,
        },
      ]);
    },
    [sendMedia, isSecret, refuseHosted]
  );

  const sendMusicTrack = useCallback(
    (track: MusicTrack) => {
      if (isSecret) {
        toastInfo(SECRET_MUSIC_REFUSE);
        return;
      }
      sendMessage.mutate(musicSharePayload(track, { replyToId }), {
        onSuccess: onSent,
        onError: (err: Error) => toastBad(err?.message || "Couldn't share that track"),
      });
    },
    [sendMessage, replyToId, isSecret, onSent]
  );

  return { sendSticker, sendGif, sendMusicTrack };
}
