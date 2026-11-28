"use client";
import { useT as useUiText } from "@/lib/i18n";
import { Trans as PersianText, useT as usePersianText } from "@/lib/i18n";
import React, { useEffect, useRef, useState } from "react";
import { captureHeroFrom, type HeroFrom } from "@/components/motion/hero";
import { toastInfo } from "@/lib/ui-toast";
import type { MessageAttachment } from "@/lib/chat-format";
import {
  matchatTrackFromAttachment,
  pause,
  play,
  releaseExclusive,
  requestExclusive,
  resume,
  seek,
  unlockAudio,
  usePlayerPosition,
  usePlayerState,
} from "@/lib/player";
import { formatBytes, formatDuration } from "./uploads";
import { MediaViewer } from "./MediaViewer";
import { Modal } from "@/components/ui/Modal";
import {
  audioPeaks,
  mayStreamFallback,
  progressBytesLabel,
  progressFraction,
} from "./media-loader";
import { isEncryptedAttachment, useAttachmentMedia, useSecretChatId } from "./secret-media";
import { useScreenshotGuard } from "./screenshot-guard";


/** play() that tolerates engines returning undefined (jsdom) or rejecting. */
function safePlay(el: HTMLMediaElement | null): Promise<void> {
  if (!el) return Promise.resolve();
  try {
    const p = el.play() as unknown as Promise<void> | undefined;
    return p && typeof p.then === "function" ? p : Promise.resolve();
  } catch {
    return Promise.resolve();
  }
}

/**
 * Renders a message's attachments inside its bubble. Bytes never touch the DB —
 * every src here is the object-storage URL that /api/messages resolved for us.
 *
 * Download-before-open applies to EVERY kind of file: audio and video are
 * fetched to a local Blob (progress shown) before a single frame plays, photos
 * preload in the full-screen viewer, and documents download fully before they
 * are opened or saved. Timed media (`timed`) goes further — its bytes are
 * pulled locally before anything renders at all, and the usual save affordances
 * (context menu, drag-out, native download controls) are blocked on top.
 */

export function MessageAttachments({
  attachments,
  mine,
  caption,
  timed = false,
}: {
  attachments: MessageAttachment[];
  mine: boolean;
  /** The message's text, shown under the image in the full-screen viewer. */
  caption?: string | null;
  /** Timed/self-destructing media: block saving, conceal on capture attempts. */
  timed?: boolean;
}) {
  const translateStaticLabel = usePersianText();
  const [idx, setIdx] = useState(0);
  /** Index currently open in the viewer, or null when it is closed. */
  const [viewing, setViewing] = useState<number | null>(null);
  /** The tapped tile's rect — the viewer grows out of it (7.3). */
  const [heroFrom, setHeroFrom] = useState<HeroFrom | null>(null);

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
  const openViewer = (a: MessageAttachment, from?: HeroFrom | null) => {
    const at = viewable.findIndex((v) => v.id === a.id);
    if (at >= 0) {
      setHeroFrom(from ?? null);
      setViewing(at);
    }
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
        protectedView={timed}
        heroFrom={heroFrom}
      />
    ) : null;

  if (attachments.length === 1) {
    return (
      <>
        <AttachmentView a={attachments[0]} mine={mine} onOpen={openViewer} timed={timed} caption={caption} />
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
          <AttachmentView a={a} mine={mine} onOpen={openViewer} timed={timed} caption={caption} />
          <button
            type="button"
            onClick={() => setIdx((n) => (n + 1) % attachments.length)}
            aria-label={translateStaticLabel("Show next attachment")}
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
        {/*
          4.14 — albums had a 4px gap, a 6px radius and no ring, while a single
          photo had a 12px radius and a ring, and stickers and GIFs had their own
          third and fourth language. One geometry now: 6px gap, the media radius
          token, and the same hairline ring on every tile — so a two-photo album
          and a one-photo message read as the same object at different sizes.
        */}
        <div className="mt-1.5 grid gap-1.5" style={{ gridTemplateColumns: `repeat(${cols}, minmax(0, 1fr))` }}>
          {attachments.map((a) => (
            <button
              key={a.id}
              type="button"
              onClick={() => openViewer(a)}
              aria-label={`Open ${a.filename ?? "photo"}`}
              className="media-ring block overflow-hidden rounded-[var(--radius-md)] bg-black/20 ring-1 ring-white/10"
            >
              <AttachmentImage
                a={a}
                alt={a.filename ?? "photo"}
                className="aspect-square w-full object-cover"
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
          <AttachmentView key={a.id} a={a} mine={mine} onOpen={openViewer} timed={timed} caption={caption} />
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
  timed = false,
  caption,
}: {
  a: MessageAttachment;
  mine: boolean;
  onOpen?: (a: MessageAttachment, heroFrom?: HeroFrom | null) => void;
  timed?: boolean;
  caption?: string | null;
}) {
  const translateStaticLabel = usePersianText();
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
            onClick={(e) => onOpen?.(a, captureHeroFrom(e.currentTarget))}
            aria-label={translateStaticLabel("Open GIF")}
            className="media-ring relative block overflow-hidden rounded-[var(--radius-md)] bg-black/20 ring-1 ring-white/10"
            style={{ aspectRatio: String(ratio), width: "min(280px, 100%)" }}
          >
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img
              src={a.url}
              alt={a.filename ?? "GIF"}
              loading="lazy"
              className="h-full w-full object-cover"
            />
            <span className="pointer-events-none absolute start-1.5 top-1.5 rounded-md bg-black/55 px-1.5 py-0.5 text-[10px] font-bold tracking-wider text-white">
              GIF
            </span>
          </button>
        </div>
      );
    }
    case "photo":
      return <PhotoBubble a={a} timed={timed} onOpen={onOpen} caption={caption} />;
    case "video":
      return <VideoBubble a={a} timed={timed} onOpen={onOpen} />;
    case "video_message":
      return <VideoMessageCircle a={a} timed={timed} onOpen={onOpen} />;
    case "voice":
      return <VoicePlayer a={a} mine={mine} timed={timed} />;
    case "audio":
      return <AudioCard a={a} mine={mine} />;
    default:
      return <FileCard a={a} mine={mine} />;
  }
}

/* ── shared pieces ─────────────────────────────────────────────────────────── */

/** Overlay shown while a download-before-open is in progress or has failed. */
function DownloadOverlay({
  progress,
  error,
  onRetry,
  label = "Downloading",
  variant = "bar",
}: {
  progress: { loaded: number; total: number | null } | null;
  error: boolean;
  onRetry: () => void;
  label?: string;
  variant?: "bar" | "ring";
}) {
  if (error) {
    return (
      <div className="absolute inset-0 z-10 flex flex-col items-center justify-center gap-2 bg-black/60 text-center backdrop-blur-sm">
        <p className="px-3 text-[12px] font-semibold text-white"><PersianText text={"Couldn't download"} /></p>
        <button
          type="button"
          onClick={(e) => {
            e.stopPropagation();
            onRetry();
          }}
          className="rounded-full bg-accent px-3 py-1 text-[11px] font-semibold text-white"
        >
          <PersianText text={"Retry"} />
        </button>
      </div>
    );
  }
  const fraction = progressFraction(progress);
  if (variant === "ring") {
    // 2πr ring around the play affordance.
    const r = 26;
    const c = 2 * Math.PI * r;
    const filled = fraction === null ? 0.25 : Math.max(0.04, fraction);
    return (
      <span
        data-download-progress=""
        className="absolute inset-0 z-10 flex flex-col items-center justify-center gap-1.5 bg-black/45 backdrop-blur-[2px]"
      >
        <svg width="64" height="64" viewBox="0 0 64 64" className="-rotate-90" aria-hidden="true">
          <circle cx="32" cy="32" r={r} fill="none" stroke="rgba(255,255,255,0.25)" strokeWidth="4" />
          <circle
            cx="32"
            cy="32"
            r={r}
            fill="none"
            stroke="rgba(255,255,255,0.95)"
            strokeWidth="4"
            strokeLinecap="round"
            strokeDasharray={String(c)}
            strokeDashoffset={String(c * (1 - filled))}
            className={fraction === null ? "animate-pulse" : ""}
          />
        </svg>
        <span className="text-[10px] font-semibold tabular-nums text-white/90">
          {fraction === null ? progressBytesLabel(progress) : `${Math.round(fraction * 100)}%`}
        </span>
      </span>
    );
  }
  return (
    <div
      data-download-progress=""
      className="absolute inset-x-2 bottom-2 z-10 flex items-center gap-2 rounded-lg bg-black/55 px-2 py-1.5 backdrop-blur-sm"
    >
      <span className="h-1.5 w-1.5 shrink-0 animate-pulse rounded-full bg-white/80" />
      <span className="shrink-0 text-[10px] font-semibold text-white/90">{label}</span>
      <span className="min-w-0 flex-1">
        <span className="block h-1 overflow-hidden rounded-full bg-white/25">
          <span
            className={`block h-full rounded-full bg-white/90 ${fraction === null ? "w-2/5 animate-pulse" : ""}`}
            style={fraction === null ? undefined : { width: `${Math.max(6, fraction * 100)}%` }}
          />
        </span>
      </span>
      <span className="shrink-0 text-[10px] tabular-nums text-white/75">
        {fraction === null ? progressBytesLabel(progress) : `${Math.round(fraction * 100)}%`}
      </span>
    </div>
  );
}

/** Blur-veil over timed media while the window is unfocused / capture-guarded. */
function ConcealedVeil() {
  return (
    <div
      data-timed-concealed=""
      className="pointer-events-none absolute inset-0 z-20 flex items-center justify-center rounded-xl bg-canvas/80 backdrop-blur-sm"
    >
      <span className="flex items-center gap-1.5 rounded-full bg-panel/90 px-3 py-1.5 text-[10px] font-semibold text-mist ring-1 ring-line">
        <ShieldGlyph />
        <PersianText text={"Hidden while unfocused"} />
      </span>
    </div>
  );
}

function ShieldGlyph() {
  return (
    <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z" />
    </svg>
  );
}

/**
 * A photo whose bytes may be encrypted.
 *
 * An ordinary photo renders straight from its storage URL — the network fetch is
 * the browser's business and the image is the preview. A SECRET photo cannot: the
 * URL serves ciphertext, so pointing an <img> at it produces a broken tile and a
 * pointless download of bytes nothing can read. This downloads first, opens the
 * bytes on the device, and only then hands a local object URL to the <img>.
 *
 * One component rather than a branch at each of the three places a photo is drawn,
 * because "never render a ciphertext URL" is a rule that has to hold in all of
 * them, and a rule repeated three times is a rule that gets missed in the fourth.
 */
function AttachmentImage({
  a,
  alt,
  className,
}: {
  a: MessageAttachment;
  alt: string;
  className: string;
}) {
  const encrypted = isEncryptedAttachment(a);
  const { blobUrl, progress, error, load } = useAttachmentMedia(a, { immediate: encrypted });

  if (!encrypted) {
    return (
      // eslint-disable-next-line @next/next/no-img-element
      <img
        // The generated thumbnail is the row's preview (DESIGN_BACKLOG 6.5);
        // the viewer alone loads the original. Legacy rows without variants
        // fall back to the full image — the old behaviour, not a blank.
        src={a.thumbUrl ?? a.url}
        alt={alt}
        loading="lazy"
        draggable={false}
        className={className}
        // The dominant colour paints behind the thumb the instant the row
        // renders — colour before even a few kilobytes arrive.
        style={a.dominantColor ? { backgroundColor: a.dominantColor } : undefined}
      />
    );
  }
  if (blobUrl) {
    return (
      // eslint-disable-next-line @next/next/no-img-element
      <img src={blobUrl} alt={alt} draggable={false} className={className} loading="lazy" decoding="async" />
    );
  }
  // Still downloading, or this device could not open it. Either way the tile says
  // so instead of showing a broken-image glyph over a file that is perfectly
  // fine on the sender's device.
  //
  // A span, not a button: every caller wraps this in one, and a nested button is
  // invalid HTML that browsers resolve by moving elements around. The retry is a
  // tap on the label with the click swallowed, so it re-attempts the download
  // instead of opening the viewer.
  return (
    <span
      className={`flex items-center justify-center bg-black/25 text-[11px] font-semibold text-white/85 ${className}`}
      role="status"
      aria-label={error ? "Couldn't open this photo" : "Downloading photo"}
      onClick={
        error
          ? (e) => {
              e.stopPropagation();
              void load();
            }
          : undefined
      }
      onKeyDown={
        error
          ? (e) => {
              if (e.key === "Enter" || e.key === " ") {
                e.preventDefault();
                e.stopPropagation();
                void load();
              }
            }
          : undefined
      }
    >
      {error ? "Couldn't open — tap to retry" : progress ? progressBytesLabel(progress) : "…"}
    </span>
  );
}

/* ── photos ────────────────────────────────────────────────────────────────── */

/**
 * Photo bubble. Ordinary photos render straight away (they ARE the preview);
 * opening one downloads the full file in the viewer first.
 *
 * TIMED photos are stricter: nothing renders until the whole file is local —
 * a self-destructing photo must never be a half-loaded stream burning its own
 * countdown — and the capture guard (context menu, drag, blur-conceal, print)
 * applies to the bubble itself.
 */
function PhotoBubble({
  a,
  timed,
  onOpen,
  caption,
}: {
  a: MessageAttachment;
  timed: boolean;
  onOpen?: (a: MessageAttachment, heroFrom?: HeroFrom | null) => void;
  caption?: string | null;
}) {
  const translateStaticLabel = usePersianText();
  const { blobUrl, progress, error, load } = useAttachmentMedia(a, { immediate: timed });
  const concealed = useScreenshotGuard(timed && !!blobUrl);
  const isSpoiler =
    Boolean(a.filename?.toUpperCase().startsWith("SPOILER_")) ||
    Boolean(caption && (/#spoiler\b/i.test(caption) || caption.includes("||")));
  const [spoilerRevealed, setSpoilerRevealed] = useState(false);

  if (timed) {
    return (
      <div
        className="media-ring relative mt-1.5 select-none overflow-hidden rounded-xl ring-1 ring-white/10 no-print"
        role="presentation"
        onContextMenu={(e) => e.preventDefault()}
        onDragStart={(e) => e.preventDefault()}
      >
        {blobUrl ? (
          <button
            type="button"
            onClick={(e) => onOpen?.(a, captureHeroFrom(e.currentTarget))}
            aria-label={`Open ${a.filename ?? "photo"}`}
            className="block"
          >
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img
              src={blobUrl}
              alt={a.filename ?? "Photo"}
              draggable={false}
              className="max-h-[340px] w-auto max-w-full object-cover" loading="lazy" decoding="async" />
          </button>
        ) : (
          <div
            className="flex aspect-square w-[min(280px,100%)] items-center justify-center bg-black/25"
            role="status"
            aria-label={translateStaticLabel("Downloading timed photo")}
          >
            <div className="w-full max-w-[220px] px-4">
              <p className="text-center text-[12px] font-semibold text-white/85">
                {error ? "Couldn't load" : "Downloading"}
              </p>
              <div className="mt-2 h-1 overflow-hidden rounded-full bg-white/20">
                <div
                  className={`h-full rounded-full bg-white/85 ${
                    progressFraction(progress) === null ? "w-2/5 animate-pulse" : ""
                  }`}
                  style={
                    progressFraction(progress) === null
                      ? undefined
                      : { width: `${Math.max(6, (progressFraction(progress) ?? 0) * 100)}%` }
                  }
                />
              </div>
              {error && (
                <button
                  type="button"
                  onClick={load}
                  className="mx-auto mt-2 block rounded-full bg-accent px-3 py-1 text-[11px] font-semibold text-white"
                >
                  <PersianText text={"Retry"} />
                </button>
              )}
            </div>
          </div>
        )}
        {concealed && <ConcealedVeil />}
      </div>
    );
  }

  return (
    <div className="mt-1.5">
      <button
        type="button"
        onClick={(e) => {
          if (isSpoiler && !spoilerRevealed) {
            setSpoilerRevealed(true);
            return;
          }
          onOpen?.(a, captureHeroFrom(e.currentTarget));
        }}
        aria-label={`Open ${a.filename ?? "photo"}`}
        className="media-ring relative block overflow-hidden rounded-xl ring-1 ring-white/10"
      >
        <AttachmentImage
          a={a}
          alt={a.filename ?? "Photo"}
          className={`max-h-[340px] w-auto max-w-full object-cover transition duration-300 ${
            isSpoiler && !spoilerRevealed ? "scale-105 blur-2xl brightness-75" : ""
          }`}
        />
        {isSpoiler && !spoilerRevealed && (
          <span
            data-spoiler-veil=""
            className="absolute inset-0 flex items-center justify-center bg-black/35"
          >
            <span className="rounded-full border border-white/25 bg-black/70 px-3 py-1 text-[11px] font-extrabold uppercase tracking-wider text-white shadow backdrop-blur-sm">
              SPOILER · Tap to reveal
            </span>
          </span>
        )}
      </button>
    </div>
  );
}

/* ── videos ────────────────────────────────────────────────────────────────── */

/**
 * Video bubble: the file downloads completely BEFORE playback starts. Until the
 * local copy exists the frame shows a poster-style cover with a play button
 * that doubles as the download trigger — so a slow connection shows honest
 * progress instead of a stalled spinner, and a timed video never spends its
 * countdown buffering. Timed videos also preload immediately (they arrive via
 * the open flow's completed download, so this is usually an instant cache hit).
 */
function VideoBubble({
  a,
  timed,
  onOpen,
}: {
  a: MessageAttachment;
  timed: boolean;
  onOpen?: (a: MessageAttachment, heroFrom?: HeroFrom | null) => void;
}) {
  const translateStaticLabel = usePersianText();
  const { blobUrl, progress, error, load } = useAttachmentMedia(a, { immediate: timed });
  const videoRef = useRef<HTMLVideoElement>(null);
  const wantPlay = useRef(false);
  const concealed = useScreenshotGuard(timed && !!blobUrl);

  // Download failed (e.g. a store that won't serve CORS to fetch): ordinary
  // videos fall back to streaming; a timed video keeps trying via Retry —
  // its bytes must be local before anything plays — unless the open flow
  // already marked this URL as undownloadable.
  // An encrypted file has no streamable form: the URL serves ciphertext, so a
  // failed download is a retry, never a fallback to the original.
  const src =
    blobUrl ??
    (error && !isEncryptedAttachment(a) && (!timed || mayStreamFallback(a.url)) ? a.url : null);

  const startPlayback = async () => {
    if (src) return;
    wantPlay.current = true;
    const local = await load();
    if (local && wantPlay.current) {
      wantPlay.current = false;
      // Give React a tick to commit the src before asking it to play.
      requestAnimationFrame(() => void safePlay(videoRef.current));
    }
  };

  return (
    <div
      className={`media-ring relative mt-1.5 max-w-[320px] overflow-hidden rounded-xl ring-1 ring-white/10 ${
        timed ? "select-none no-print" : ""
      }`}
      role="presentation"
      onContextMenu={timed ? (e) => e.preventDefault() : undefined}
      onDragStart={timed ? (e) => e.preventDefault() : undefined}
    >
      <div
        className="relative bg-black/25"
        style={{ aspectRatio: a.width && a.height ? `${a.width}/${a.height}` : "16/9" }}
      >
        {src ? (
          <video
            ref={videoRef}
            src={src}
            controls
            playsInline
            preload="metadata"
            onContextMenu={timed ? (e) => e.preventDefault() : undefined}
            // Chrome's overflow menu offers "Download" on any <video controls>.
            controlsList={timed ? "nodownload noplaybackrate" : undefined}
            disablePictureInPicture={timed}
            draggable={false}
            className="absolute inset-0 h-full w-full"
          />
        ) : (
          <button
            type="button"
            onClick={() => void startPlayback()}
            aria-label={translateStaticLabel("Download and play video")}
            className="absolute inset-0 flex items-center justify-center text-white"
          >
            <span className="flex h-14 w-14 items-center justify-center rounded-full bg-black/45 backdrop-blur-[2px]">
              <Play />
            </span>
          </button>
        )}
        {/* Progress only once a download actually exists — before the first
            tap this is a clean poster, not a spinner that implies work. */}
        {!src && !error && progress !== null && (
          <DownloadOverlay progress={progress} error={false} onRetry={load} />
        )}
        {!src && error && (
          <DownloadOverlay progress={null} error onRetry={() => void startPlayback()} />
        )}
        {concealed && <ConcealedVeil />}
      </div>
      {/* A video already has its own controls, so "expand" is a separate,
          explicitly-labelled affordance rather than a click on the frame. */}
      {onOpen && (
        <button
          type="button"
          onClick={(e) => onOpen(a, captureHeroFrom(e.currentTarget.parentElement))}
          aria-label={translateStaticLabel("Open video full screen")}
          className="absolute end-1.5 top-1.5 flex h-7 w-7 items-center justify-center rounded-full bg-black/50 text-white/85 transition-colors hover:bg-black/70 hover:text-white"
        >
          <ExpandGlyph />
        </button>
      )}
    </div>
  );
}

/**
 * Video-message bubble: a PERFECT CIRCLE — the clip is cover-cropped to fill
 * the circle (no stretching), the preview mirrors nothing (the sender's flip
 * decision is already baked into the file), playback is a tap on the circle and
 * progress draws as a ring. The clip downloads fully before the first frame —
 * the ring shows download progress until then — and the dedicated expand
 * button opens the full-screen viewer, which handles the clip like any video.
 */
function VideoMessageCircle({
  a,
  timed,
  onOpen,
}: {
  a: MessageAttachment;
  timed: boolean;
  onOpen?: (a: MessageAttachment, heroFrom?: HeroFrom | null) => void;
}) {
  const translateStaticLabel = usePersianText();
  const videoRef = useRef<HTMLVideoElement>(null);
  const [playing, setPlaying] = useState(false);
  const [progress, setProgress] = useState(0);
  const [circleSpeed, setCircleSpeed] = useState<1 | 1.5 | 2>(1);
  const [circleMuted, setCircleMuted] = useState(false);
  const { blobUrl, progress: dlProgress, error, load } = useAttachmentMedia(a, { immediate: timed });
  const wantPlay = useRef(false);
  const concealed = useScreenshotGuard(timed && !!blobUrl);
  const duration = a.duration ?? 0;
  const radius = 52;
  const circumference = 2 * Math.PI * radius;

  // The clip is local → honour a play tap that started the download.
  useEffect(() => {
    if (blobUrl && wantPlay.current) {
      wantPlay.current = false;
      void safePlay(videoRef.current).then(() => setPlaying(true)).catch(() => setPlaying(false));
    }
  }, [blobUrl]);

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
  }, [blobUrl]);

  const toggle = async (e?: React.MouseEvent) => {
    e?.stopPropagation();
    const el = videoRef.current;
    if (!el || !blobUrl) {
      if (!blobUrl) {
        // First tap: download fully, then play from the local copy.
        wantPlay.current = true;
        await load();
      }
      return;
    }
    if (playing) {
      el.pause();
      setPlaying(false);
    } else {
      void safePlay(el).then(() => setPlaying(true)).catch(() => setPlaying(false));
    }
  };

  return (
    <div className="mt-1.5">
      <div className={`relative select-none ${timed ? "no-print" : ""}`} style={{ width: "min(46vw, 220px)" }}>
        <div
          role="button"
          tabIndex={0}
          aria-label={playing ? "Pause video message" : "Download and play video message"}
          onClick={() => void toggle()}
          onKeyDown={(e) => {
            if (e.key === "Enter" || e.key === " ") {
              e.preventDefault();
              void toggle();
            }
          }}
          onContextMenu={timed ? (e) => e.preventDefault() : undefined}
          className="media-ring relative block aspect-square w-full cursor-pointer overflow-hidden rounded-full bg-black ring-1 ring-white/10 focus:outline-none focus-visible:ring-2 focus-visible:ring-accent"
        >
          <video
            ref={videoRef}
            src={blobUrl ?? undefined}
            playsInline
            preload="metadata"
            muted={circleMuted}
            draggable={false}
            onContextMenu={timed ? (e) => e.preventDefault() : undefined}
            disablePictureInPicture={timed}
            className="pointer-events-none h-full w-full object-cover"
          />
          {/* Playback progress ring (only meaningful once playback starts). */}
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
          {/* Center play/pause affordance; a download ring replaces it while
              the file is being fetched. */}
          <span
            className={`pointer-events-none absolute inset-0 flex items-center justify-center transition-opacity ${
              playing || (!blobUrl && !error) ? "opacity-0" : "opacity-100"
            }`}
          >
            <span className="flex h-14 w-14 items-center justify-center rounded-full bg-black/40 text-white backdrop-blur-[2px]">
              {error ? <RetryGlyph /> : <Play />}
            </span>
          </span>
          {!blobUrl && !error && dlProgress !== null && (
            <DownloadOverlay progress={dlProgress} error={false} onRetry={load} variant="ring" />
          )}
          {!blobUrl && error && (
            <DownloadOverlay progress={null} error onRetry={() => void toggle()} variant="ring" />
          )}
          {/* Duration chip, shown while paused. */}
          {!playing && blobUrl && (
            <span className="pointer-events-none absolute inset-x-0 bottom-2 flex justify-center">
              <span className="rounded-full bg-black/55 px-2 py-0.5 text-[11px] font-semibold tabular-nums text-white">
                {formatDuration(duration)}
              </span>
            </span>
          )}
          {concealed && <ConcealedVeil />}
        </div>
        {/* Telegram Circle 2.0: Speed & Mute floating pills while playing */}
        {playing && blobUrl && (
          <div className="mt-1.5 flex items-center justify-center gap-1.5">
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                const next: 1 | 1.5 | 2 =
                  circleSpeed === 1 ? 1.5 : circleSpeed === 1.5 ? 2 : 1;
                setCircleSpeed(next);
                if (videoRef.current) {
                  try {
                    videoRef.current.playbackRate = next;
                  } catch {}
                }
              }}
              className="rounded-full bg-panel/90 px-2 py-0.5 text-[10px] font-extrabold tabular-nums text-ink ring-1 ring-line hover:bg-hover"
            >
              {circleSpeed}x
            </button>
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                setCircleMuted((m) => !m);
              }}
              className="rounded-full bg-panel/90 px-2 py-0.5 text-[10px] font-bold text-mist ring-1 ring-line hover:text-ink"
            >
              {circleMuted ? "Unmute" : "Mute"}
            </button>
          </div>
        )}
        {onOpen && (
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              onOpen(a, captureHeroFrom(e.currentTarget.parentElement));
            }}
            aria-label={translateStaticLabel("Open video message full screen")}
            className="absolute -end-1.5 -top-1.5 flex h-7 w-7 items-center justify-center rounded-full bg-panel text-mist shadow-lg ring-1 ring-line transition-colors hover:text-ink"
          >
            <ExpandGlyph />
          </button>
        )}
      </div>
    </div>
  );
}

/* ── audio ─────────────────────────────────────────────────────────────────── */

/**
 * Voice-message bubble: circular play button + a growing progress bar.
 *
 * Playback is delegated to the global player singleton (lib/player.ts). There is
 * NO per-bubble <audio> — exactly one element app-wide. While a voice note is
 * playing we hold an exclusive lock so music pauses per the pauseMusicMedia pref;
 * releasing it on end/pause lets music resume.
 */
function VoicePlayer({ a, mine, timed }: { a: MessageAttachment; mine: boolean; timed: boolean }) {
  const secretChatId = useSecretChatId();
  const t = usePersianText();
  const { blobUrl, progress, error, load } = useAttachmentMedia(a);
  const wantPlay = useRef(false);
  const duration = a.duration ?? 0;
  const holding = useRef(false);

  // Coarse state only — position ticks live in VoiceFill/VoiceTime leaves under us.
  const player = usePlayerState();
  // Attachment ids are unique across the app, so (matchat, a.id) is enough.
  const isMine = player.current?.provider === "matchat" && player.current?.trackId === a.id;
  const playing = isMine && (player.status === "playing" || player.status === "loading");

  // Hold exclusive only while THIS voice note is actively playing. User pause or
  // a different track taking over releases so music can resume (pref-honouring).
  useEffect(() => {
    if (holding.current && (!isMine || player.status === "paused" || player.status === "idle" || player.status === "error")) {
      // Still playing loading counts as holding; paused/idle/error release.
      if (!(isMine && (player.status === "playing" || player.status === "loading"))) {
        releaseExclusive("voice");
        holding.current = false;
      }
    }
    return () => {
      if (holding.current) {
        releaseExclusive("voice");
        holding.current = false;
      }
    };
  }, [isMine, player.status]);

  // The clip finished downloading after a play tap: start it now.
  useEffect(() => {
    if (!blobUrl || !wantPlay.current) return;
    wantPlay.current = false;
    const track = matchatTrackFromAttachment(
      { id: a.id, filename: "Voice message", duration: a.duration },
      blobUrl
    );
    track.title = "Voice message";
    track.artist = "Voice message";
    // Exclusive BEFORE play so music yields without this clip pausing itself.
    if (!holding.current) {
      requestExclusive("voice");
      holding.current = true;
    }
    void play(track, undefined, "chat");
  }, [blobUrl, a.id, a.duration]);

  const toggle = async () => {
    if (!blobUrl) {
      wantPlay.current = true;
      await load();
      return;
    }
    if (playing) {
      pause();
      return;
    }
    // Same voice note paused mid-way → resume; otherwise start fresh.
    if (isMine && player.status === "paused") {
      await resume();
      return;
    }
    const track = matchatTrackFromAttachment(
      { id: a.id, filename: "Voice message", duration: a.duration },
      blobUrl
    );
    track.title = "Voice message";
    track.artist = "Voice message";
    // Pause music first (exclusive), then start the voice clip as current.
    if (!holding.current) {
      requestExclusive("voice");
      holding.current = true;
    }
    await play(track, undefined, "chat");
  };

  const fraction = progressFraction(progress);
  const [speed, setSpeed] = useState<1 | 1.5 | 2>(1);
  const [captionText, setCaptionText] = useState<string | null>(null);
  const [transcribing, setTranscribing] = useState(false);
  const [captionOpen, setCaptionOpen] = useState(false);
  const [captionError, setCaptionError] = useState<string | null>(null);

  const cycleSpeed = () => {
    const nextSpeed: 1 | 1.5 | 2 = speed === 1 ? 1.5 : speed === 1.5 ? 2 : 1;
    setSpeed(nextSpeed);
    if (typeof document !== "undefined") {
      document.querySelectorAll("audio").forEach((el) => {
        try {
          el.playbackRate = nextSpeed;
        } catch {}
      });
    }
  };

  const transcribe = async () => {
    setCaptionError(null);
    setTranscribing(true);
    try {
      const response = await fetch("/api/voice-transcription", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ attachmentId: a.id, consent: true }),
      });
      const data = await response.json();
      if (!response.ok || typeof data.text !== "string") throw new Error(data.error || "Transcription failed.");
      setCaptionText(data.text || "No speech was detected.");
    } catch (err) {
      setCaptionError(err instanceof Error ? err.message : "Transcription failed.");
    } finally {
      setTranscribing(false);
    }
  };

  const scrubVoice = async (frac: number) => {
    const clamped = Math.max(0, Math.min(1, frac));
    if (!blobUrl) {
      wantPlay.current = true;
      await load();
      return;
    }
    const targetMs = duration > 0 ? Math.round(clamped * duration) : 0;
    if (isMine) {
      seek(targetMs);
      if (player.status === "paused") await resume();
      return;
    }
    const track = matchatTrackFromAttachment(
      { id: a.id, filename: "Voice message", duration: a.duration },
      blobUrl
    );
    track.title = "Voice message";
    track.artist = "Voice message";
    if (!holding.current) {
      requestExclusive("voice");
      holding.current = true;
    }
    await play(track, targetMs, "chat");
  };

  return (
    <div className="mt-1.5 max-w-full">
      <div className="flex w-[min(272px,76vw)] max-w-full items-center gap-1.5 sm:gap-2">
        <button
          onClick={() => void toggle()}
          onPointerDown={() => unlockAudio()}
          aria-label={playing ? "Pause" : "Play voice message"}
          className={`media-btn relative flex h-10 w-10 shrink-0 items-center justify-center rounded-full transition-transform hover:scale-105 touch-manipulation ${
            mine ? "bg-white/20 text-white" : "bg-accent text-white"
          }`}
        >
          {playing ? <Pause /> : <Play />}
          {!blobUrl && !error && (
            <span className="absolute -inset-0.5 rounded-full border-2 border-transparent border-t-current opacity-70 animate-spin" />
          )}
        </button>
        <div className="media-track relative flex h-7 min-w-0 flex-1 items-center rounded-lg px-1">
          {!blobUrl && !error ? (
            <div className="relative h-1.5 w-full overflow-hidden rounded-full bg-black/20">
              <div
                className={`absolute inset-y-0 start-0 rounded-full ${mine ? "bg-white/50" : "bg-accent/60"}`}
                style={{ width: fraction === null ? "35%" : `${Math.max(6, fraction * 100)}%` }}
              />
            </div>
          ) : !blobUrl && error ? (
            <button
              type="button"
              onClick={() => void toggle()}
              className="absolute inset-0 flex items-center justify-center text-[9px] font-semibold text-danger"
            >
              <PersianText text={"retry download"} />
            </button>
          ) : (
            <VoiceWaveform
              blobUrl={blobUrl ?? ""}
              active={isMine}
              mine={mine}
              duration={duration}
              onScrub={(f) => void scrubVoice(f)}
            />
          )}
        </div>
        <VoiceTime active={isMine} playing={playing} duration={duration} mine={mine} />
        <button
          type="button"
          onClick={cycleSpeed}
          className={`shrink-0 rounded-md px-1.5 py-0.5 text-[10px] font-extrabold tabular-nums ${
            mine ? "bg-white/20 text-white" : "bg-hover-2 text-ink"
          }`}
          title="Playback speed"
        >
          {speed}x
        </button>
        {!secretChatId && !timed && !isEncryptedAttachment(a) && (
          <button type="button" onClick={() => setCaptionOpen(true)}
            className={`shrink-0 rounded-md px-1.5 py-0.5 text-[10px] font-extrabold ${mine ? "bg-white/15 text-white/90" : "bg-hover-2 text-mist"}`}
            aria-label={t("Open voice transcript")} title={t("Voice transcript")}>CC</button>
        )}
      </div>
      <Modal open={captionOpen} onClose={() => setCaptionOpen(false)} size="sm" label={t("Voice transcript")}>
        <div className="p-4 text-ink">
          <h2 className="text-base font-semibold"><PersianText text="Voice transcript" /></h2>
          {captionText ? (
            <p className="mt-3 max-h-48 overflow-y-auto whitespace-pre-wrap text-sm" dir="auto">{captionText}</p>
          ) : (
            <>
              <p className="mt-2 text-sm text-mist"><PersianText text="With your permission, this voice message will be sent to OpenAI for transcription. OpenAI's data handling policies apply. Secret and timed messages are not supported." /></p>
              {captionError && <p role="alert" className="mt-2 text-sm text-danger">{captionError}</p>}
              <button type="button" disabled={transcribing} onClick={() => void transcribe()} className="mt-3 rounded-lg bg-accent px-3 py-2 text-sm font-semibold text-white disabled:opacity-50">
                <PersianText text={transcribing ? "Transcribing…" : "Send to OpenAI and transcribe"} />
              </button>
            </>
          )}
          <button type="button" onClick={() => setCaptionOpen(false)} className="mt-3 block rounded-lg px-2 py-1 text-sm text-mist hover:text-ink"><PersianText text="Close" /></button>
        </div>
      </Modal>
    </div>
  );
}

function VoiceWaveform({
  blobUrl,
  active,
  mine,
  duration,
  onScrub,
}: {
  blobUrl: string;
  active: boolean;
  mine: boolean;
  duration: number;
  onScrub?: (fraction: number) => void;
}) {
  const { positionMs } = usePlayerPosition();
  const pos = active ? positionMs : 0;
  const pct = duration ? Math.min(100, (pos / duration) * 100) : 0;
  const [decoded, setDecoded] = useState<{ url: string; peaks: number[] } | null>(null);
  const [hover, setHover] = useState<number | null>(null);
  useEffect(() => {
    let cancelled = false;
    const controller = new AbortController();
    void (async () => {
      let context: AudioContext | undefined;
      try {
        // Only local, already-downloaded blobs are decoded. No extra server
        // request and no persistent copy of voice or secret-chat audio.
        if (!blobUrl.startsWith("blob:")) return;
        const blob = await (await fetch(blobUrl, { signal: controller.signal })).blob();
        if (blob.size > 20 * 1024 * 1024 || cancelled) return;
        const bytes = await blob.arrayBuffer();
        context = new AudioContext();
        const audio = await context.decodeAudioData(bytes);
        const channels = Array.from({ length: audio.numberOfChannels }, (_, i) => audio.getChannelData(i));
        if (!cancelled) setDecoded({ url: blobUrl, peaks: audioPeaks(channels) });
      } catch {
        // Unsupported codec or revoked URL: the neutral bars still allow seek.
      } finally {
        if (context) void context.close().catch(() => {});
      }
    })();
    return () => { cancelled = true; controller.abort(); };
  }, [blobUrl]);
  const peaks = decoded?.url === blobUrl ? decoded.peaks : Array(22).fill(0);
  const displayTime = (fraction: number) => formatDuration(Math.round(fraction * duration));
  return (
    <div className="relative flex h-6 w-full items-center justify-between gap-[2px] select-none rounded focus-within:ring-2 focus-within:ring-accent" data-voice-waveform="">
      {peaks.map((peak, idx) => (
        <span key={idx} aria-hidden="true" className={`w-[3px] rounded-full transition-colors ${
          (idx / peaks.length) * 100 <= pct
            ? mine ? "bg-white" : "bg-accent"
            : mine ? "bg-white/35" : "bg-mist/35"
        }`} style={{ height: `${Math.max(12, peak * 100)}%` }} />
      ))}
      <input
        type="range" min={0} max={1000} step={1} value={Math.round(pct * 10)}
        aria-label="Seek voice message" aria-valuetext={displayTime(pct / 100)}
        className="absolute inset-0 h-full w-full cursor-pointer opacity-0"
        onChange={(e) => onScrub?.(Number(e.target.value) / 1000)}
        onPointerMove={(e) => {
          const rect = e.currentTarget.getBoundingClientRect();
          if (!rect.width) return;
          const raw = Math.min(1, Math.max(0, (e.clientX - rect.left) / rect.width));
          setHover(document.documentElement.dir === "rtl" ? 1 - raw : raw);
        }}
        onPointerLeave={() => setHover(null)}
      />
      {hover !== null && duration > 0 && <span className="pointer-events-none absolute bottom-full start-1/2 z-10 -translate-x-1/2 rounded bg-pop px-1 text-[10px] text-ink shadow-pop">{displayTime(hover)}</span>}
    </div>
  );
}

function VoiceTime({
  active,
  playing,
  duration,
  mine,
}: {
  active: boolean;
  playing: boolean;
  duration: number;
  mine: boolean;
}) {
  const { positionMs } = usePlayerPosition();
  const t = active && playing ? positionMs : duration;
  return (
    <span className={`shrink-0 text-[11px] font-medium tabular-nums ${mine ? "text-out-meta" : "text-mist/80"}`}>
      {formatDuration(playing && active ? positionMs : t)}
    </span>
  );
}

/**
 * Song / audio-file card. Play delegates to the global player — no per-card
 * <audio>. Cards for the currently-playing ref show the pause glyph.
 */
function AudioCard({ a, mine }: { a: MessageAttachment; mine: boolean }) {
  const { blobUrl, progress, error, load } = useAttachmentMedia(a);
  const wantPlay = useRef(false);
  const player = usePlayerState();
  const isMine = player.current?.provider === "matchat" && player.current?.trackId === a.id;
  const playing = isMine && (player.status === "playing" || player.status === "loading");

  useEffect(() => {
    if (!blobUrl || !wantPlay.current) return;
    wantPlay.current = false;
    const track = matchatTrackFromAttachment(
      { id: a.id, filename: a.filename, duration: a.duration },
      blobUrl
    );
    void play(track, undefined, "chat");
  }, [blobUrl, a.id, a.filename, a.duration]);

  const toggle = async () => {
    if (!blobUrl) {
      wantPlay.current = true;
      await load();
      return;
    }
    if (playing) {
      pause();
      return;
    }
    if (isMine && player.status === "paused") {
      await resume();
      return;
    }
    const track = matchatTrackFromAttachment(
      { id: a.id, filename: a.filename, duration: a.duration },
      blobUrl
    );
    await play(track, undefined, "chat");
  };

  const fraction = progressFraction(progress);
  return (
    <div
      className={`media-well mt-1.5 flex w-[min(280px,100%)] items-center gap-3 rounded-xl border px-2.5 py-2 ${
        mine ? "border-white/15 bg-black/10" : "border-line bg-black/10"
      }`}
    >
      <button
        onClick={() => void toggle()}
        onPointerDown={() => unlockAudio()}
        aria-label={playing ? "Pause" : "Play"}
        className={`media-btn relative flex h-11 w-11 shrink-0 items-center justify-center rounded-full touch-manipulation sm:h-9 sm:w-9 ${
          mine ? "bg-white/20 text-white" : "bg-accent text-white"
        }`}
      >
        {playing ? <Pause /> : <Play />}
        {!blobUrl && !error && (
          <span className="absolute -inset-0.5 rounded-full border-2 border-transparent border-t-current opacity-70 animate-spin" />
        )}
      </button>
      <span className="min-w-0 flex-1">
        <span className="block truncate text-sm font-semibold text-ink">{a.filename || "Audio"}</span>
        {blobUrl ? (
          <span className="block text-xs text-mist/80">
            {a.duration ? formatDuration(a.duration) : formatBytes(a.size)}
            {a.mimeType ? ` · ${a.mimeType}` : ""}
          </span>
        ) : error ? (
          <button type="button" onClick={() => void toggle()} className="text-xs font-semibold text-danger">
            <PersianText text={"Couldn't download — retry"} />
          </button>
        ) : (
          <span className="mt-1 flex items-center gap-1.5">
            <span className="block h-1 flex-1 overflow-hidden rounded-full bg-black/20">
              <span
                className={`block h-full rounded-full bg-accent ${fraction === null ? "w-2/5 animate-pulse" : ""}`}
                style={fraction === null ? undefined : { width: `${Math.max(6, fraction * 100)}%` }}
              />
            </span>
            <span className="shrink-0 text-[10px] tabular-nums text-mist/70">
              {fraction === null ? progressBytesLabel(progress) : `${Math.round(fraction * 100)}%`}
            </span>
          </span>
        )}
      </span>
      <MusicGlyph className="shrink-0 text-current opacity-40" />
    </div>
  );
}

/* ── documents ─────────────────────────────────────────────────────────────── */

/**
 * Document card: the whole file is downloaded (progress on the card) BEFORE it
 * is opened — either in a new tab for types a browser can preview, or saved to
 * disk. No more half-loaded PDFs and no "open" that streams straight from the
 * storage backend.
 */
function FileCard({ a, mine }: { a: MessageAttachment; mine: boolean }) {
  const localizedUi = useUiText();
  const { blobUrl, progress, error, load } = useAttachmentMedia(a);
  const [opening, setOpening] = useState(false);
  const fraction = progressFraction(progress);

  const previewable = (() => {
    const mime = (a.mimeType || "").toLowerCase();
    return (
      mime.startsWith("image/") ||
      mime.startsWith("video/") ||
      mime.startsWith("audio/") ||
      mime.startsWith("text/") ||
      mime === "application/pdf"
    );
  })();

  const open = async () => {
    if (opening) return;
    setOpening(true);
    try {
      const local = blobUrl ?? (await load());
      if (!local) return; // the card shows its own retry state
      if (previewable) {
        const win = window.open(local, "_blank", "noopener");
        // Popup blockers can refuse a window.open that follows an async
        // download; fall back to a real download so the file is never lost.
        if (!win) {
          saveLocal(local);
          toastInfo("File downloaded", { description: `${a.filename || "File"} — saved to your device.` });
        }
      } else {
        saveLocal(local);
        toastInfo("File downloaded", { description: `${a.filename || "File"} — saved to your device.` });
      }
    } finally {
      setOpening(false);
    }
  };

  const saveLocal = (local: string) => {
    const link = document.createElement("a");
    link.href = local;
    link.download = a.filename || "file";
    document.body.appendChild(link);
    link.click();
    link.remove();
  };

  return (
    <button
      type="button"
      onClick={() => void open()}
      aria-label={`Download and open ${a.filename || "file"}`}
      className={`media-well mt-1.5 flex w-[min(280px,100%)] items-center gap-3 rounded-xl border px-2.5 py-2 text-start transition-colors ${
        mine
          ? "border-white/15 bg-black/10 hover:bg-black/20"
          : "border-line bg-black/10 hover:bg-black/20"
      }`}
    >
      <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-accent/15 text-accent">
        <FileGlyph />
      </span>
      <span className="min-w-0 flex-1">
        <span className="block truncate text-sm font-semibold text-ink">{a.filename || localizedUi("File")}</span>
        {blobUrl ? (
          <span className="block text-xs text-mist/80">
            {formatBytes(a.size) || a.mimeType || "Attachment"} · ready
          </span>
        ) : error ? (
          <span className="block text-xs font-semibold text-danger"><PersianText text={"Couldn't download — tap to retry"} /></span>
        ) : progress ? (
          <span className="mt-1 flex items-center gap-1.5">
            <span className="block h-1 flex-1 overflow-hidden rounded-full bg-black/20">
              <span
                className={`block h-full rounded-full bg-accent ${fraction === null ? "w-2/5 animate-pulse" : ""}`}
                style={fraction === null ? undefined : { width: `${Math.max(6, fraction * 100)}%` }}
              />
            </span>
            <span className="shrink-0 text-[10px] tabular-nums text-mist/70">
              {fraction === null ? progressBytesLabel(progress) : `${Math.round(fraction * 100)}%`}
            </span>
          </span>
        ) : (
          <span className="block text-xs text-mist/80">{formatBytes(a.size) || a.mimeType || "Attachment"}</span>
        )}
      </span>
      {error ? (
        <RetryGlyph className="shrink-0 text-current opacity-50" />
      ) : (
        <DownloadGlyph className={`shrink-0 text-current opacity-40 ${opening || progress ? "animate-pulse" : ""}`} />
      )}
    </button>
  );
}

/* ── glyphs ────────────────────────────────────────────────────────────────── */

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
function RetryGlyph({ className }: { className?: string }) {
  return (
    <svg className={className} width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M21 12a9 9 0 1 1-2.64-6.36" />
      <path d="M21 3v6h-6" />
    </svg>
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
