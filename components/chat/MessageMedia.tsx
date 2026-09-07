"use client";
import React, { useEffect, useRef, useState } from "react";
import type { MessageAttachment } from "@/lib/chat-format";
import { formatBytes, formatDuration } from "./uploads";
import { MediaViewer } from "./MediaViewer";

/**
 * Renders a message's attachments inside its bubble. Bytes never touch the DB —
 * every src here is the object-storage URL that /api/messages resolved for us.
 */

export function MessageAttachments({
  attachments,
  mine,
  caption,
}: {
  attachments: MessageAttachment[];
  mine: boolean;
  /** The message text, shown under the image in the full-screen viewer. */
  caption?: string | null;
}) {
  const [idx, setIdx] = useState(0);
  /** Index currently open in the viewer, or null when it is closed. */
  const [viewing, setViewing] = useState<number | null>(null);

  // Only photos and videos are viewable; audio and documents keep their own
  // affordances. The viewer pages through THIS message's viewable items, so the
  // indices it works with are indices into this list, not into `attachments`.
  const viewable = attachments.filter(
    (a) =>
      a.type === "photo" ||
      a.type === "video" ||
      a.type === "video_message" ||
      a.type === "gif"
  );
  const openViewer = (a: MessageAttachment) => {
    const at = viewable.findIndex((v) => v.id === a.id);
    if (at >= 0) setViewing(at);
  };

  if (attachments.length === 0) return null;

  const viewer =
    viewing !== null && viewable.length > 0 ? (
      <MediaViewer
        items={viewable}
        index={viewing}
        onIndexChange={setViewing}
        onClose={() => setViewing(null)}
        caption={caption}
      />
    ) : null;

  if (attachments.length === 1) {
    return (
      <>
        <AttachmentView a={attachments[0]} mine={mine} onOpen={openViewer} />
        {viewer}
      </>
    );
  }

  const tapNext = typeof document !== "undefined" && document.documentElement.dataset.tapNext !== "0";
  if (tapNext && attachments.every((a) => a.type === "photo" || a.type === "video")) {
    const a = attachments[idx % attachments.length];
    return (
      <>
        <div className="w-full">
          <AttachmentView a={a} mine={mine} onOpen={openViewer} />
          <button
            type="button"
            onClick={() => setIdx((n) => (n + 1) % attachments.length)}
            aria-label="Show next attachment"
            className="mt-1 block w-full text-center text-[11px] opacity-70 transition-opacity hover:opacity-100"
          >
            {idx + 1}/{attachments.length} · tap for next
          </button>
        </div>
        {viewer}
      </>
    );
  }

  const allImages = attachments.every((a) => a.type === "photo");
  if (allImages && attachments.length <= 4) {
    const cols = 2;
    return (
      <>
        <div className="mt-1.5 grid gap-1" style={{ gridTemplateColumns: `repeat(${cols}, minmax(0, 1fr))` }}>
          {attachments.map((a) => (
            <button
              key={a.id}
              type="button"
              onClick={() => openViewer(a)}
              aria-label={`Open ${a.filename ?? "photo"}`}
              className="block overflow-hidden"
            >
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img
                src={a.url}
                alt={a.filename ?? "photo"}
                loading="lazy"
                className="aspect-square w-full rounded-md object-cover"
              />
            </button>
          ))}
        </div>
        {viewer}
      </>
    );
  }

  return (
    <>
      <div className="mt-1.5 flex flex-col gap-1.5">
        {attachments.map((a) => (
          <AttachmentView key={a.id} a={a} mine={mine} onOpen={openViewer} />
        ))}
      </div>
      {viewer}
    </>
  );
}

function AttachmentView({
  a,
  mine,
  onOpen,
}: {
  a: MessageAttachment;
  mine: boolean;
  onOpen?: (a: MessageAttachment) => void;
}) {
  switch (a.type) {
    case "sticker":
      // Stickers float on the wallpaper with no frame — the artwork IS the message.
      return (
        <div className="sticker-media">
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img
            src={a.url}
            alt={a.filename ?? "Sticker"}
            loading="lazy"
            draggable={false}
            className="h-[160px] w-[160px] select-none object-contain sm:h-[180px] sm:w-[180px]"
          />
        </div>
      );
    case "gif": {
      const ratio = a.width && a.height ? a.width / a.height : 16 / 9;
      return (
        <div className="mt-1.5">
          <button
            type="button"
            onClick={() => onOpen?.(a)}
            aria-label="Open GIF"
            className="media-ring relative block overflow-hidden rounded-xl bg-black/20 ring-1 ring-white/10"
            style={{ aspectRatio: String(ratio), width: "min(280px, 100%)" }}
          >
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img
              src={a.url}
              alt={a.filename ?? "GIF"}
              loading="lazy"
              className="h-full w-full object-cover"
            />
            <span className="pointer-events-none absolute left-1.5 top-1.5 rounded-md bg-black/55 px-1.5 py-0.5 text-[10px] font-bold tracking-wider text-white">
              GIF
            </span>
          </button>
        </div>
      );
    }
    case "photo":
      return (
        <div className="mt-1.5">
          <button
            type="button"
            onClick={() => onOpen?.(a)}
            aria-label={`Open ${a.filename ?? "photo"}`}
            className="media-ring block overflow-hidden rounded-xl ring-1 ring-white/10"
          >
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img
              src={a.url}
              alt={a.filename ?? "Photo"}
              loading="lazy"
              className="max-h-[340px] w-auto max-w-full object-cover"
            />
          </button>
        </div>
      );
    case "video":
      return (
        <div className="media-ring relative mt-1.5 max-w-[320px] overflow-hidden rounded-xl ring-1 ring-white/10">
          <video
            src={a.url}
            controls
            playsInline
            preload="metadata"
            className="max-h-[360px] w-full"
          />
          {/* A video already has its own controls, so "expand" is a separate,
              explicitly-labelled affordance rather than a click on the frame. */}
          {onOpen && (
            <button
              type="button"
              onClick={() => onOpen(a)}
              aria-label="Open video full screen"
              className="absolute right-1.5 top-1.5 flex h-7 w-7 items-center justify-center rounded-full bg-black/50 text-white/85 transition-colors hover:bg-black/70 hover:text-white"
            >
              <ExpandGlyph />
            </button>
          )}
        </div>
      );
    case "video_message":
      return <VideoMessageCircle a={a} onOpen={onOpen} />;
    case "voice":
      return <VoicePlayer a={a} mine={mine} />;
    case "audio":
      return <AudioCard a={a} mine={mine} />;
    default:
      return <FileCard a={a} mine={mine} />;
  }
}

/**
 * Video-message bubble: a PERFECT CIRCLE — the clip is cover-cropped to fill
 * the circle (no stretching), the preview mirrors nothing (the sender's flip
 * decision is already baked into the file), playback is a tap on the circle and
 * progress draws as a ring. The dedicated expand button opens the full-screen
 * viewer, which handles the clip like any video.
 */
function VideoMessageCircle({
  a,
  onOpen,
}: {
  a: MessageAttachment;
  onOpen?: (a: MessageAttachment) => void;
}) {
  const videoRef = useRef<HTMLVideoElement>(null);
  const [playing, setPlaying] = useState(false);
  const [progress, setProgress] = useState(0);
  const duration = a.duration ?? 0;
  const radius = 52;
  const circumference = 2 * Math.PI * radius;

  useEffect(() => {
    const el = videoRef.current;
    if (!el) return;
    const onTime = () => {
      const d = el.duration;
      setProgress(d && isFinite(d) ? el.currentTime / d : 0);
    };
    const onEnd = () => {
      setPlaying(false);
      setProgress(0);
      try {
        el.currentTime = 0;
      } catch {
        /* ignore */
      }
    };
    el.addEventListener("timeupdate", onTime);
    el.addEventListener("ended", onEnd);
    return () => {
      el.removeEventListener("timeupdate", onTime);
      el.removeEventListener("ended", onEnd);
    };
  }, [a.url]);

  const toggle = (e?: React.MouseEvent) => {
    e?.stopPropagation();
    const el = videoRef.current;
    if (!el) return;
    if (playing) {
      el.pause();
      setPlaying(false);
    } else {
      void el.play().then(() => setPlaying(true)).catch(() => setPlaying(false));
    }
  };

  return (
    <div className="mt-1.5">
      <div className="relative select-none" style={{ width: "min(46vw, 220px)" }}>
        <div
          role="button"
          tabIndex={0}
          aria-label={playing ? "Pause video message" : "Play video message"}
          onClick={toggle}
          onKeyDown={(e) => {
            if (e.key === "Enter" || e.key === " ") {
              e.preventDefault();
              toggle();
            }
          }}
          className="media-ring relative block aspect-square w-full cursor-pointer overflow-hidden rounded-full bg-black ring-1 ring-white/10 focus:outline-none focus-visible:ring-2 focus-visible:ring-accent"
        >
          <video
            ref={videoRef}
            src={a.url}
            playsInline
            preload="metadata"
            muted={false}
            className="pointer-events-none h-full w-full object-cover"
          />
          {/* Progress ring (only meaningful once playback starts). */}
          {playing && (
            <svg
              className="pointer-events-none absolute inset-0 h-full w-full -rotate-90"
              viewBox="0 0 120 120"
              aria-hidden="true"
            >
              <circle
                cx="60"
                cy="60"
                r={radius}
                fill="none"
                stroke="rgba(255,255,255,0.28)"
                strokeWidth="3"
              />
              <circle
                cx="60"
                cy="60"
                r={radius}
                fill="none"
                stroke="rgba(255,255,255,0.95)"
                strokeWidth="3"
                strokeLinecap="round"
                strokeDasharray={String(circumference)}
                strokeDashoffset={String(circumference * (1 - Math.max(0, Math.min(1, progress))))}
              />
            </svg>
          )}
          {/* Center play/pause affordance. */}
          <span
            className={`pointer-events-none absolute inset-0 flex items-center justify-center transition-opacity ${
              playing ? "opacity-0" : "opacity-100"
            }`}
          >
            <span className="flex h-14 w-14 items-center justify-center rounded-full bg-black/40 text-white backdrop-blur-[2px]">
              <Play />
            </span>
          </span>
          {/* Duration chip, shown while paused. */}
          {!playing && (
            <span className="pointer-events-none absolute inset-x-0 bottom-2 flex justify-center">
              <span className="rounded-full bg-black/55 px-2 py-0.5 text-[11px] font-semibold tabular-nums text-white">
                {formatDuration(duration)}
              </span>
            </span>
          )}
        </div>
        {onOpen && (
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              onOpen(a);
            }}
            aria-label="Open video message full screen"
            className="absolute -right-1.5 -top-1.5 flex h-7 w-7 items-center justify-center rounded-full bg-panel text-mist shadow-lg ring-1 ring-line transition-colors hover:text-ink"
          >
            <ExpandGlyph />
          </button>
        )}
      </div>
    </div>
  );
}

/** Voice-message bubble: circular play button + a growing progress bar. */
function VoicePlayer({ a, mine }: { a: MessageAttachment; mine: boolean }) {
  const audioRef = useRef<HTMLAudioElement>(null);
  const [playing, setPlaying] = useState(false);
  const [t, setT] = useState(0);
  const duration = a.duration ?? 0;

  useEffect(() => {
    const el = audioRef.current;
    if (!el) return;
    const onTime = () => setT(el.currentTime * 1000);
    const onEnd = () => {
      setPlaying(false);
      setT(0);
    };
    el.addEventListener("timeupdate", onTime);
    el.addEventListener("ended", onEnd);
    return () => {
      el.removeEventListener("timeupdate", onTime);
      el.removeEventListener("ended", onEnd);
    };
  }, [a.url]);

  const toggle = () => {
    const el = audioRef.current;
    if (!el) return;
    if (playing) {
      el.pause();
      setPlaying(false);
    } else {
      if (document.documentElement.dataset.pauseMusicMedia === "1") {
        document.querySelectorAll("audio").forEach((other) => {
          if (other !== el) other.pause();
        });
      }
      void el.play().then(() => setPlaying(true)).catch(() => setPlaying(false));
    }
  };

  const pct = duration ? Math.min(100, (t / duration) * 100) : 0;

  return (
    <div className="mt-1.5">
      <audio ref={audioRef} src={a.url} preload="metadata" />
      <div className="flex w-[min(240px,100%)] items-center gap-2">
        <button
          onClick={toggle}
          aria-label={playing ? "Pause" : "Play voice message"}
          className={`media-btn flex h-10 w-10 shrink-0 items-center justify-center rounded-full transition-transform hover:scale-105 ${
            mine ? "bg-white/20 text-white" : "bg-accent text-white"
          }`}
        >
          {playing ? <Pause /> : <Play />}
        </button>
        <div className="media-track relative h-1.5 flex-1 overflow-hidden rounded-full bg-black/20">
          <div
            className={`media-fill absolute inset-y-0 left-0 rounded-full ${mine ? "bg-white/70" : "bg-accent"}`}
            style={{ width: `${pct}%` }}
          />
        </div>
        <span className={`shrink-0 text-[11px] font-medium tabular-nums ${mine ? "text-out-meta" : "text-mist/80"}`}>
          {playing ? formatDuration(t) : formatDuration(duration)}
        </span>
      </div>
    </div>
  );
}

/** Song / audio-file card with an inline player. */
function AudioCard({ a, mine }: { a: MessageAttachment; mine: boolean }) {
  const [playing, setPlaying] = useState(false);
  const audioRef = useRef<HTMLAudioElement>(null);
  const toggle = () => {
    const el = audioRef.current;
    if (!el) return;
    if (playing) {
      el.pause();
      setPlaying(false);
    } else {
      void el.play().then(() => setPlaying(true)).catch(() => setPlaying(false));
    }
  };
  return (
    <div
      className={`media-well mt-1.5 flex w-[min(280px,100%)] items-center gap-3 rounded-xl border px-2.5 py-2 ${
        mine ? "border-white/15 bg-black/10" : "border-line bg-black/10"
      }`}
    >
      <audio ref={audioRef} src={a.url} preload="metadata" />
      <button
        onClick={toggle}
        aria-label={playing ? "Pause" : "Play"}
        className={`media-btn flex h-9 w-9 shrink-0 items-center justify-center rounded-full ${mine ? "bg-white/20 text-white" : "bg-accent text-white"}`}
      >
        {playing ? <Pause /> : <Play />}
      </button>
      <span className="min-w-0 flex-1">
        <span className="block truncate text-sm font-semibold text-ink">{a.filename || "Audio"}</span>
        <span className="block text-xs text-mist/80">
          {a.duration ? formatDuration(a.duration) : formatBytes(a.size)}
          {a.mimeType ? ` · ${a.mimeType}` : ""}
        </span>
      </span>
      <MusicGlyph className="shrink-0 text-current opacity-40" />
    </div>
  );
}

/** Generic document / any-file card that opens the file in a new tab. */
function FileCard({ a, mine }: { a: MessageAttachment; mine: boolean }) {
  return (
    <a
      href={a.url}
      target="_blank"
      rel="noreferrer"
      className={`media-well mt-1.5 flex w-[min(280px,100%)] items-center gap-3 rounded-xl border px-2.5 py-2 transition-colors ${
        mine ? "border-white/15 bg-black/10 hover:bg-black/20" : "border-line bg-black/10 hover:bg-black/20"
      }`}
    >
      <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-accent/15 text-accent">
        <FileGlyph />
      </span>
      <span className="min-w-0 flex-1">
        <span className="block truncate text-sm font-semibold text-ink">{a.filename || "File"}</span>
        <span className="block text-xs text-mist/80">{formatBytes(a.size) || a.mimeType || "Attachment"}</span>
      </span>
      <DownloadGlyph className="shrink-0 text-current opacity-40" />
    </a>
  );
}

function ExpandGlyph() {
  return (
    <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">
      <path d="M15 3h6v6M9 21H3v-6M21 3l-7 7M3 21l7-7" />
    </svg>
  );
}

function Play() {
  return (
    <svg width="16" height="16" viewBox="0 0 24 24" fill="currentColor"><path d="M8 5v14l11-7z" /></svg>
  );
}
function Pause() {
  return (
    <svg width="16" height="16" viewBox="0 0 24 24" fill="currentColor"><path d="M6 5h4v14H6zM14 5h4v14h-4z" /></svg>
  );
}
function MusicGlyph({ className }: { className?: string }) {
  return (
    <svg className={className} width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round">
      <path d="M9 18V5l12-2v13" /><circle cx="6" cy="18" r="3" /><circle cx="18" cy="16" r="3" />
    </svg>
  );
}
function FileGlyph() {
  return (
    <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
      <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z" />
      <path d="M14 2v6h6" />
    </svg>
  );
}
function DownloadGlyph({ className }: { className?: string }) {
  return (
    <svg className={className} width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
      <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" />
      <path d="m7 10 5 5 5-5M12 15V3" />
    </svg>
  );
}
