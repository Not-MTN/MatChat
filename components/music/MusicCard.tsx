"use client";
import { useT as useUiText } from "@/lib/i18n";
import { useT as usePersianText } from "@/lib/i18n";
import { useT } from "@/lib/i18n";
import React, { useEffect } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { subscribeRealtime } from "@/lib/realtime-client";
import {
  musicFromMessage,
  type MusicShare,
} from "@/lib/chat-format";
import {
  addToQueue,
  pause,
  resume,
  unlockAudio,
  usePlayerState,
  type MusicTrack,
} from "@/lib/player";
import { playMusicTrack } from "@/lib/music/client";
import { formatDuration } from "@/components/chat/uploads";
import { toast } from "sonner";

/**
 * In-chat music bubble. Artwork + title/artist + play button that drives the
 * SAME global player as everywhere else. No per-card audio element — cards for the
 * currently-playing ref show the pause glyph via usePlayerState.
 */
export function MusicCard({
  message,
  mine,
}: {
  message: { type: string; chatId: string; senderId: string; metadata?: unknown; attachments?: Array<{ id: string; type: string; url: string; filename?: string | null; duration?: number | null }> };
  mine: boolean;
}) {
  const share = musicFromMessage(message);
  // File-backed matchat music may only have one attachment of kind audio (no metadata
  // snapshot on older rows); build a synthetic share from the attachment.
  const fileShare: MusicShare | null =
    !share && message.type === "music" && message.attachments?.length === 1
      ? {
          provider: "matchat",
          trackId: message.attachments[0].id,
          title: (message.attachments[0].filename || "Audio").replace(/\.[a-z0-9]{2,5}$/i, "") || "Audio",
          artist: "Shared file",
          sourceUrl: message.attachments[0].url,
          durationMs: message.attachments[0].duration ?? undefined,
        }
      : null;
  const trackShare = share ?? fileShare;
  if (!trackShare) return null;

  return <MusicCardInner share={trackShare} mine={mine} chatId={message.chatId} senderId={message.senderId} />;
}

function MusicCardInner({ share, mine, chatId, senderId }: { share: MusicShare; mine: boolean; chatId: string; senderId: string }) {
  const localizedUi = useUiText();
  const translateStaticLabel = usePersianText();
  const t = useT();
  const player = usePlayerState();
  const qc = useQueryClient();
  const liveKey = ["live-listening", chatId, senderId] as const;
  const live = useQuery({
    queryKey: liveKey,
    enabled: !!share.listenInvite && !mine,
    staleTime: 10_000,
    queryFn: async () => {
      const params = new URLSearchParams({ chatId, hostId: senderId });
      const response = await fetch(`/api/music/listening?${params}`);
      if (!response.ok) throw new Error("Live listening unavailable");
      return response.json() as Promise<{ session: { track: MusicTrack; playing: boolean; updatedAt: number } | null; serverNow: number }>;
    },
  });
  useEffect(() => {
    if (!share.listenInvite || mine) return;
    return subscribeRealtime((frame) => { if (frame.type === "music" && frame.chatId === chatId) void qc.invalidateQueries({ queryKey: ["live-listening", chatId, senderId] }); });
  }, [share.listenInvite, mine, chatId, senderId, qc]);
  useEffect(() => {
    if (!live.data?.session) return;
    const delay = Math.max(1000, live.data.session.updatedAt + 46_000 - live.data.serverNow);
    const timer = window.setTimeout(() => { void qc.invalidateQueries({ queryKey: ["live-listening", chatId, senderId] }); }, delay);
    return () => window.clearTimeout(timer);
  }, [live.data, chatId, senderId, qc]);
  const isCurrent =
    player.current?.provider === share.provider && player.current?.trackId === share.trackId;
  const playing = isCurrent && (player.status === "playing" || player.status === "loading");
  const noPreview =
    share.provider === "itunes" && !share.previewUrl && !share.sourceUrl;

  const asTrack = (): MusicTrack => ({
    provider: share.provider,
    trackId: share.trackId,
    title: share.title,
    artist: share.artist,
    album: share.album,
    artworkUrl: share.artworkUrl,
    previewUrl: share.previewUrl,
    sourceUrl: share.sourceUrl,
    durationMs: share.durationMs,
    license: share.license,
    attribution: share.attribution,
  });

  const onPlay = async () => {
    if (noPreview) return;
    if (playing) {
      pause();
      return;
    }
    if (isCurrent && player.status === "paused") {
      await resume();
      return;
    }
    await playMusicTrack(asTrack(), "chat");
  };

  const art = share.artworkUrl;
  const attribution =
    share.provider === "itunes"
      ? "Provided courtesy of iTunes"
      : share.provider === "archive"
        ? share.license
          ? `Internet Archive · ${share.license}`
          : "Internet Archive"
        : share.provider === "jamendo"
          ? share.license
            ? `Jamendo · ${share.license}`
            : "Jamendo"
          : share.attribution || "Shared file";

  return (
    <div
      data-music-card=""
      data-listen-invite={share.listenInvite ? "1" : undefined}
      className={`music-card-glow media-well mt-1.5 flex w-[min(300px,100%)] flex-col gap-1.5 rounded-xl border px-2.5 py-2 transition-all ${
        mine ? "border-white/15 bg-black/10" : "border-line/60 bg-black/[0.06]"
      }`}
    >
      {share.listenInvite ? (
        <span className={`text-[10px] font-bold uppercase tracking-wider ${mine ? "text-out-meta" : "text-accent"}`}>
          {t("Listen together invitation")}
        </span>
      ) : null}
      {live.data?.session && <span className="text-xs text-mist" dir="auto">{t(live.data.session.playing ? "Now playing" : "Paused")} · {live.data.session.track.title} — {live.data.session.track.artist}</span>}
      {share.listenInvite && !mine && <button type="button" className="self-start rounded-full bg-accent px-3 py-1 text-xs font-bold text-white" onPointerDown={() => unlockAudio()} onClick={() => window.dispatchEvent(new CustomEvent("matchat:listen-join", { detail: { chatId, hostId: senderId } }))}>{t("Join live listening")}</button>}
      <div className="flex items-center gap-3">
      <button
        type="button"
        onClick={() => void onPlay()}
        onPointerDown={() => unlockAudio()}
        disabled={noPreview}
        aria-label={
          playing ? "Pause" : noPreview ? localizedUi("No preview available") : `Play ${share.title}`
        }
        className={`relative h-[56px] w-[56px] shrink-0 overflow-hidden rounded-lg bg-inset touch-manipulation transition-shadow ${
          playing ? "now-playing-ring" : ""
        }`}
      >
        {art ? (
          // eslint-disable-next-line @next/next/no-img-element
          <img
            src={art}
            alt=""
            width={56}
            height={56}
            loading="lazy"
            decoding="async"
            draggable={false}
            className="h-full w-full object-cover"
          />
        ) : (
          <span className="flex h-full w-full items-center justify-center text-accent/60">
            <MusicGlyph />
          </span>
        )}
        <span className="absolute inset-0 flex items-center justify-center bg-black/35 text-white">
          {playing ? <PauseGlyph /> : <PlayGlyph />}
        </span>
      </button>
      <span className="min-w-0 flex-1">
        <span className={`block truncate text-sm font-semibold ${isCurrent ? "text-accent" : "text-ink"}`}>
          {share.title}
        </span>
        <span className="block truncate text-xs text-mist/80">
          {share.artist}
          {share.durationMs != null ? ` · ${formatDuration(share.durationMs)}` : ""}
          {noPreview ? " · no preview" : share.provider === "itunes" ? " · preview" : ""}
        </span>
        <span className="mt-0.5 block truncate text-[10px] text-fog">{attribution}</span>
      </span>
        {share.provider !== "matchat" ? (
          <button
            type="button"
            onClick={() => {
              const t = asTrack();
              toast(addToQueue(t) ? "Added to queue" : "Already in queue");
            }}
            aria-label={`Add ${share.title} to queue`}
            className={`flex h-8 w-8 shrink-0 items-center justify-center rounded-full text-[11px] font-bold ${
              mine ? "text-out-meta hover:bg-white/10" : "text-mist hover:bg-black/10"
            }`}
            title={translateStaticLabel("Add to queue")}
            data-add-queue-card=""
          >
            +
          </button>
        ) : null}
      </div>
    </div>
  );
}

function PlayGlyph() {
  return (
    <svg width="18" height="18" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
      <path d="M8 5v14l11-7z" />
    </svg>
  );
}
function PauseGlyph() {
  return (
    <svg width="18" height="18" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
      <path d="M6 5h4v14H6zM14 5h4v14h-4z" />
    </svg>
  );
}
function MusicGlyph() {
  return (
    <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round">
      <path d="M9 18V5l12-2v13" />
      <circle cx="6" cy="18" r="3" />
      <circle cx="18" cy="16" r="3" />
    </svg>
  );
}
