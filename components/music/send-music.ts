import type { MusicTrack } from "@/lib/player";
import type { SendMessageInput } from "@/lib/chat-queries";

/** Build the wire payload for a provider music share (with optional Hook Snippet & Song Dedication). */
export function musicSharePayload(
  track: MusicTrack,
  opts: {
    replyToId?: string | null;
    listenInvite?: boolean;
    clipStartMs?: number;
    clipEndMs?: number;
    dedication?: { note: string; style: "vinyl" | "cassette" | "gift" } | null;
  } = {}
): Extract<SendMessageInput, object> {
  return {
    type: "music",
    content: "",
    music: {
      provider: track.provider,
      trackId: track.trackId,
      title: track.title,
      artist: track.artist,
      album: track.album,
      artworkUrl: track.artworkUrl,
      previewUrl: track.previewUrl,
      sourceUrl: track.sourceUrl,
      durationMs: track.durationMs,
      license: track.license,
      ...(opts.listenInvite ? { listenInvite: true } : {}),
      ...(typeof opts.clipStartMs === "number" && typeof opts.clipEndMs === "number"
        ? { clipStartMs: opts.clipStartMs, clipEndMs: opts.clipEndMs }
        : {}),
      ...(opts.dedication && opts.dedication.note.trim()
        ? {
            dedication: {
              note: opts.dedication.note.trim().slice(0, 240),
              style: opts.dedication.style,
            },
          }
        : {}),
    },
    replyToId: opts.replyToId ?? null,
    clientKey: crypto.randomUUID(),
    noUndo: true,
  };
}

export const SECRET_MUSIC_REFUSE =
  "Secret chats can't send hosted music — send the file instead";
