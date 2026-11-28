"use client";
import { useEffect, useMemo, useState } from "react";
import { getPlaybackPositionMs, seek, unlockAudio, type MusicTrack } from "@/lib/player";
import { formatDuration } from "@/components/chat/uploads";
import { inferSongMeta } from "@/lib/music/song-track";
import { CustomEmojiInline } from "@/components/chat/CustomEmoji";
import { CommentBubbleIcon, FlameDropIcon } from "@/components/ui/AppIcons";

export type TimedWaveformComment = {
  id: string;
  userId: string;
  authorName: string;
  authorImage: string | null;
  timestampMs: number;
  emoji: string | null;
  comment: string | null;
  createdAt: string;
};

const QUICK_TIMED_REACTIONS = [
  { token: ":nitro_fire:", label: "Fire" },
  { token: ":nitro_bolt:", label: "Hype" },
  { token: ":tg_heart_pink:", label: "Love" },
  { token: ":vibe_notes:", label: "Groove" },
] as const;

function renderReactionBadge(emoji: string | null | undefined, size = 14) {
  if (!emoji) return <CommentBubbleIcon size={size} className="text-fuchsia-300" />;
  const trimmed = emoji.trim();
  if (trimmed.startsWith(":") && trimmed.endsWith(":")) {
    return <CustomEmojiInline shortcode={trimmed.slice(1, -1)} size={size} />;
  }
  return <span className="text-[11px] leading-none">{trimmed}</span>;
}

export function PlayerScrubber({
  positionMs,
  durationMs,
  bufferedAheadSec,
  playing,
  track,
}: {
  positionMs: number;
  durationMs: number;
  bufferedAheadSec: number;
  playing: boolean;
  track?: MusicTrack | null;
}) {
  const [scrubMs, setScrubMs] = useState<number | null>(null);
  const [loadedComments, setLoadedComments] = useState<{
    key: string;
    items: TimedWaveformComment[];
  } | null>(null);
  const [composerOpen, setComposerOpen] = useState(false);
  const [noteText, setNoteText] = useState("");
  const [noteEmoji, setNoteEmoji] = useState<string>(QUICK_TIMED_REACTIONS[0].token);
  const [busy, setBusy] = useState(false);

  const trackKey = track ? `${track.provider}:${track.trackId}` : null;
  const comments = useMemo(
    () => (trackKey && loadedComments?.key === trackKey ? loadedComments.items : []),
    [trackKey, loadedComments]
  );

  const effectivePos = scrubMs ?? positionMs;
  const dur = durationMs || track?.durationMs || 0;
  const progress = dur > 0 ? Math.min(1, effectivePos / dur) : 0;

  const meta = useMemo(() => {
    if (!track) return null;
    return inferSongMeta({
      id: track.trackId,
      title: track.title,
      durationMs: dur || 150_000,
      bpm: track.bpm,
      musicalKey: track.musicalKey,
      mood: track.mood,
      chorusStartMs: track.chorusStartMs,
      waveformPeaks: track.waveformPeaks,
    });
  }, [track, dur]);

  const peaks = meta?.waveformPeaks ?? [];
  const dropMs = track?.chorusStartMs ?? meta?.chorusStartMs ?? 0;
  const dropRatio = dur > 10_000 && dropMs > 0 && dropMs < dur ? dropMs / dur : null;

  useEffect(() => {
    if (!track || !trackKey) return;
    let cancelled = false;
    void fetch(
      `/api/music/comments?provider=${encodeURIComponent(track.provider)}&trackId=${encodeURIComponent(track.trackId)}`
    )
      .then((r) => (r.ok ? r.json() : null))
      .then((d: { items?: TimedWaveformComment[] } | null) => {
        if (!cancelled && d?.items) {
          setLoadedComments({ key: trackKey, items: d.items });
        }
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [track, trackKey]);

  const activeTimedComment = useMemo(() => {
    if (comments.length === 0) return null;
    return comments.find((c) => Math.abs(c.timestampMs - effectivePos) <= 2200) ?? null;
  }, [comments, effectivePos]);

  const postTimedReaction = async (quickToken?: string) => {
    if (!track || !trackKey || busy) return;
    setBusy(true);
    const stamp = Math.max(0, Math.round(getPlaybackPositionMs() || effectivePos));
    try {
      const res = await fetch("/api/music/comments", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          provider: track.provider,
          trackId: track.trackId,
          timestampMs: stamp,
          emoji: quickToken ?? noteEmoji,
          comment: quickToken ? null : noteText.trim() || null,
        }),
      });
      if (res.ok) {
        const d = (await res.json()) as { item: TimedWaveformComment };
        setLoadedComments((prev) => {
          const base = prev?.key === trackKey ? prev.items : [];
          return {
            key: trackKey,
            items: [...base, d.item].sort((a, b) => a.timestampMs - b.timestampMs),
          };
        });
        if (!quickToken) {
          setNoteText("");
          setComposerOpen(false);
        }
      }
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="mt-4 w-full" data-waveform-scrubber="">
      {/* Subtle Top Action Strip: Drop Jump + Live Timed Bubble + Stamp Trigger */}
      {track && dur > 0 && (
        <div className="mb-2 flex min-h-6 flex-wrap items-center justify-between gap-1.5 text-[11px]">
          <div className="flex min-w-0 items-center gap-1.5">
            {dropRatio !== null && (
              <button
                type="button"
                onClick={() => {
                  unlockAudio();
                  seek(dropMs);
                }}
                title="Jump to Chorus / Drop"
                className="mc-press inline-flex items-center gap-1 rounded-full border border-amber-400/35 bg-amber-500/12 px-2.5 py-0.5 text-[10px] font-bold tracking-wide text-amber-300 transition hover:bg-amber-500/22"
              >
                <FlameDropIcon size={12} className="text-amber-300" />
                <span>Drop · {formatDuration(dropMs)}</span>
              </button>
            )}
            {activeTimedComment && (
              <span className="inline-flex max-w-[190px] items-center gap-1.5 truncate rounded-full border border-white/10 bg-white/8 px-2.5 py-0.5 text-[10px] font-medium text-ink backdrop-blur-sm">
                {renderReactionBadge(activeTimedComment.emoji, 14)}
                <span className="truncate">
                  <strong className="font-semibold">{activeTimedComment.authorName}</strong>
                  {activeTimedComment.comment ? ` · ${activeTimedComment.comment}` : ""}
                </span>
              </span>
            )}
          </div>

          <div className="flex items-center gap-1">
            <div className="flex items-center gap-0.5 rounded-full border border-white/8 bg-white/5 p-0.5">
              {QUICK_TIMED_REACTIONS.slice(0, 3).map((item) => (
                <button
                  key={item.token}
                  type="button"
                  disabled={busy}
                  onClick={() => void postTimedReaction(item.token)}
                  title={`React ${item.label} at ${formatDuration(effectivePos)}`}
                  className="mc-press flex h-5 w-5 items-center justify-center rounded-full transition hover:scale-110 hover:bg-white/10"
                >
                  <CustomEmojiInline shortcode={item.token.slice(1, -1)} size={14} />
                </button>
              ))}
            </div>
            <button
              type="button"
              onClick={() => setComposerOpen((v) => !v)}
              className={`mc-press inline-flex items-center gap-1 rounded-full border px-2.5 py-0.5 text-[10px] font-semibold transition ${
                composerOpen
                  ? "border-accent/50 bg-accent/15 text-accent"
                  : "border-white/10 bg-white/5 text-mist hover:bg-white/10 hover:text-ink"
              }`}
            >
              <CommentBubbleIcon size={11} />
              <span>{formatDuration(effectivePos)}</span>
            </button>
          </div>
        </div>
      )}

      {composerOpen && track && (
        <div className="mb-2.5 flex items-center gap-1.5 rounded-2xl border border-white/12 bg-inset/80 p-1.5 backdrop-blur-sm">
          <div className="flex items-center gap-0.5 rounded-xl bg-panel/80 p-0.5">
            {QUICK_TIMED_REACTIONS.map((item) => (
              <button
                key={item.token}
                type="button"
                onClick={() => setNoteEmoji(item.token)}
                title={item.label}
                className={`flex h-6 w-6 items-center justify-center rounded-lg transition ${
                  noteEmoji === item.token ? "bg-accent/20 ring-1 ring-accent/50" : "opacity-70 hover:opacity-100"
                }`}
              >
                <CustomEmojiInline shortcode={item.token.slice(1, -1)} size={16} />
              </button>
            ))}
          </div>
          <input
            value={noteText}
            onChange={(e) => setNoteText(e.target.value.slice(0, 120))}
            placeholder={`Pin note at ${formatDuration(effectivePos)}…`}
            className="min-w-0 flex-1 rounded-xl border border-line/60 bg-panel/90 px-2.5 py-1 text-xs text-ink outline-none focus:border-accent/60"
          />
          <button
            type="button"
            disabled={busy}
            onClick={() => void postTimedReaction()}
            className="mc-press rounded-xl bg-accent px-3 py-1 text-xs font-bold text-white shadow-sm hover:brightness-110 disabled:opacity-50"
          >
            Pin
          </button>
        </div>
      )}

      {/* Sculpted Waveform Canvas + Playhead Needle + Timed Pins */}
      {peaks.length > 0 && dur > 0 ? (
        <div
          className="group relative flex h-12 w-full cursor-pointer items-center gap-[2.5px] px-0.5 select-none"
          role="slider"
          tabIndex={0}
          aria-label="Waveform"
          aria-valuemin={0}
          aria-valuemax={Math.round(dur)}
          aria-valuenow={Math.round(effectivePos)}
          onClick={(e) => {
            const rect = e.currentTarget.getBoundingClientRect();
            const ratio = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width));
            unlockAudio();
            seek(ratio * dur);
          }}
          onKeyDown={(e) => {
            // Arrow keys seek 5s — keyboard parity for click-to-seek.
            if (e.key === "ArrowLeft" || e.key === "ArrowRight") {
              e.preventDefault();
              unlockAudio();
              seek(Math.max(0, Math.min(dur, effectivePos + (e.key === "ArrowRight" ? 5000 : -5000))));
            }
          }}
        >
          {peaks.map((pk, idx) => {
            const barRatio = (idx + 0.5) / peaks.length;
            const passed = barRatio <= progress;
            const nearDrop = dropRatio !== null && Math.abs(barRatio - dropRatio) < 0.055;
            return (
              <span
                key={idx}
                style={{ height: `${Math.max(18, Math.round(pk * 100))}%` }}
                className={`flex-1 rounded-full transition-colors duration-150 ${
                  passed
                    ? nearDrop
                      ? "bg-gradient-to-t from-amber-500 to-amber-300 shadow-[0_0_8px_rgba(251,191,36,0.55)]"
                      : "bg-gradient-to-t from-accent to-emerald-300"
                    : nearDrop
                      ? "bg-amber-400/35 group-hover:bg-amber-400/55"
                      : "bg-white/15 group-hover:bg-white/28"
                }`}
              />
            );
          })}

          {/* Luminous Playhead Needle */}
          <span
            aria-hidden
            style={{ insetInlineStart: `${progress * 100}%` }}
            className="pointer-events-none absolute top-0.5 bottom-0.5 w-[2px] rounded-full bg-white shadow-[0_0_8px_rgba(255,255,255,0.9)]"
          />

          {/* Drop Marker Line */}
          {dropRatio !== null && (
            <span
              aria-hidden
              style={{ insetInlineStart: `${dropRatio * 100}%` }}
              className="pointer-events-none absolute top-1 bottom-1 w-[1.5px] rounded-full bg-amber-400/75"
            />
          )}

          {/* Timed Comment Pins */}
          {comments.slice(0, 20).map((c) => {
            const pct = Math.max(2, Math.min(98, (c.timestampMs / dur) * 100));
            return (
              <button
                key={c.id}
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  unlockAudio();
                  seek(c.timestampMs);
                }}
                title={`${c.authorName} @ ${formatDuration(c.timestampMs)}${c.comment ? ` — ${c.comment}` : ""}`}
                style={{ insetInlineStart: `${pct}%` }}
                className="absolute -top-2 flex h-4 w-4 -translate-x-1/2 items-center justify-center rounded-full bg-panel/90 ring-1 ring-white/20 drop-shadow transition-transform hover:scale-125"
              >
                {renderReactionBadge(c.emoji, 12)}
              </button>
            );
          })}
        </div>
      ) : null}

      {/* Accessible Precision Seek Slider */}
      <input
        type="range"
        min={0}
        max={dur || 1}
        step={250}
        value={effectivePos}
        disabled={!dur}
        aria-label="Seek"
        onPointerDown={() => {
          unlockAudio();
          setScrubMs(getPlaybackPositionMs() || positionMs);
        }}
        onChange={(e) => {
          const nextMs = Number(e.target.value);
          if (scrubMs !== null) setScrubMs(nextMs);
          else seek(nextMs);
        }}
        onPointerUp={(e) => {
          if (scrubMs === null) return;
          const nextMs = Number((e.target as HTMLInputElement).value);
          setScrubMs(null);
          seek(nextMs);
        }}
        onPointerCancel={() => setScrubMs(null)}
        className="player-seek mt-1 h-1.5 w-full cursor-pointer appearance-none rounded-full disabled:cursor-default touch-manipulation"
        style={{
          background: `linear-gradient(to right, var(--color-accent, #10B981) 0%, color-mix(in srgb, var(--color-accent) 70%, #34d399) ${progress * 100}%, rgba(255,255,255,0.12) ${progress * 100}%)`,
        }}
      />
      <div className="mt-1.5 flex items-center justify-between text-[11px] font-medium tabular-nums text-fog">
        <span>{formatDuration(effectivePos)}</span>
        <span className="text-[10px] text-fog/75">
          {bufferedAheadSec > 1 && playing ? `HD · +${Math.round(bufferedAheadSec)}s` : ""}
        </span>
        <span>{dur ? formatDuration(dur) : "--:--"}</span>
      </div>
    </div>
  );
}
