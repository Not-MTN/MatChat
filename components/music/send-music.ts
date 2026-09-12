import type { MusicTrack } from "@/lib/player";
import type { SendMessageInput } from "@/lib/chat-queries";

/** Build the wire payload for a provider music share. */
export function musicSharePayload(
  track: MusicTrack,
  opts: { replyToId?: string | null; listenInvite?: boolean } = {}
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
    },
    replyToId: opts.replyToId ?? null,
    clientKey: crypto.randomUUID(),
    // Share-from-picker should go out immediately; the undo window is for typed
    // thoughts, not a deliberate pick from a search result.
    noUndo: true,
  };
}

export const SECRET_MUSIC_REFUSE =
  "Secret chats can't send hosted music — send the file instead";
