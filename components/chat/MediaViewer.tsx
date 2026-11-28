"use client";
import { Trans as PersianText, useT as usePersianText } from "@/lib/i18n";
import React, { useCallback, useEffect, useRef, useState } from "react";
import type { MessageAttachment } from "@/lib/chat-format";
import { formatBytes } from "./uploads";
import { mayStreamFallback, progressBytesLabel, progressFraction } from "./media-loader";
import {
  isEncryptedAttachment,
  useAttachmentMedia,
  useSecretChatId,
  warmAttachment,
} from "./secret-media";
import { useScreenshotGuard } from "./screenshot-guard";
import { useHeroFlight, type HeroFrom } from "@/components/motion/hero";

/**
 * Full-screen viewer for photos and videos.
 *
 * Before this, tapping a photo opened its raw storage URL in a new tab, which
 * left the app entirely and showed the bare file — no caption, no way to step
 * through an album, and on the local/DB backends a URL that only works while
 * the session cookie is attached.
 *
 * Downloads before it opens: the item is fetched to a local Blob first (with a
 * real progress bar), so what appears is fully on disk — no buffering spinners,
 * and for timed media the countdown is never spent waiting on the network.
 *
 * And when that download cannot happen, it still opens. A store that serves no
 * CORS headers refuses `fetch()` while happily serving the same URL to an
 * `<img>`/`<video>` `src`, so before this the viewer showed "couldn't download"
 * over a file that was one attribute away from displaying — with a "try again"
 * line and no button to press. Ordinary media now falls back to streaming the
 * original URL (the loader marks it when the download fails), and the error state
 * carries a real Retry. Timed and encrypted media keep the strict rule: their
 * bytes must be local and opened, so a failed download stays a failure.
 *
 * Keyboard: ← → to move between items, Escape to close. The dialog takes focus
 * on open so those keys work without clicking first, and returns it afterwards.
 *
 * `protectedView` is timed/self-destructing media: the save button is gone,
 * right-click/drag are blocked, and the content conceals itself the moment the
 * window loses focus, is hidden, or a print/screenshot attempt is detected
 * (see screenshot-guard.ts for the honest limits of that).
 */
export function MediaViewer({
  items,
  index,
  onIndexChange,
  onClose,
  caption,
  protectedView = false,
  heroFrom = null,
}: {
  items: MessageAttachment[];
  index: number;
  onIndexChange: (next: number) => void;
  onClose: () => void;
  /** The message's text, shown under the image like a photo caption. */
  caption?: string | null;
  /** Timed/self-destructing media: block saving, conceal on capture attempts. */
  protectedView?: boolean;
  /** Where the tapped tile was — the stage grows out of it (7.3). */
  heroFrom?: HeroFrom | null;
}) {
  const translateStaticLabel = usePersianText();
  const dialogRef = useRef<HTMLDivElement>(null);
  const restoreFocusRef = useRef<Element | null>(null);
  const [zoom, setZoom] = useState({ scale: 1, x: 0, y: 0 });
  const zoomRef = useRef(zoom);
  const stageRef = useRef<HTMLDivElement>(null);
  // The open transition: the stage grows from the tapped tile's rect (7.3).
  useHeroFlight(stageRef, heroFrom);
  const imageRef = useRef<HTMLImageElement>(null);
  const gesture = useRef<{ distance: number; scale: number; x: number; y: number; startX: number; startY: number; lastX: number; lastY: number; time: number; vx: number; vy: number; moved: boolean } | null>(null);
  const lastTap = useRef<{ time: number; x: number; y: number } | null>(null);
  const momentum = useRef<number | null>(null);
  const zoomed = zoom.scale > 1;
  const stopMomentum = useCallback(() => {
    if (momentum.current !== null) cancelAnimationFrame(momentum.current);
    momentum.current = null;
  }, []);
  useEffect(() => () => stopMomentum(), [stopMomentum]);
  const applyZoom = useCallback((scale: number, x: number, y: number) => {
    const bounded = Math.max(1, Math.min(4, scale));
    const stage = stageRef.current;
    const image = imageRef.current;
    // Contain movement to the zoomed image's edges, including small images.
    const maxX = stage && image ? Math.max(0, (image.clientWidth * bounded - stage.clientWidth) / 2) : 0;
    const maxY = stage && image ? Math.max(0, (image.clientHeight * bounded - stage.clientHeight) / 2) : 0;
    const next = { scale: bounded, x: Math.max(-maxX, Math.min(maxX, x)), y: Math.max(-maxY, Math.min(maxY, y)) };
    zoomRef.current = next;
    setZoom(next);
  }, []);
  const resetZoom = useCallback(() => { stopMomentum(); gesture.current = null; lastTap.current = null; applyZoom(1, 0, 0); }, [applyZoom, stopMomentum]);
  const swipeStart = useRef<{ x: number; y: number } | null>(null);
  const suppressSwipeClick = useRef(false);

  const count = items.length;
  const current = items[index];

  // The whole file is downloaded before it is shown; progress renders in the
  // stage until the local blob URL is ready. In a secret chat the bytes that
  // arrive are ciphertext and this is where they are opened.
  const secretChatId = useSecretChatId();
  const { blobUrl, progress, error, errorDetail, load } = useAttachmentMedia(current, {
    immediate: true,
  });
  const concealed = useScreenshotGuard(protectedView);

  /*
   * What may go on screen. The local copy always wins. When its download failed,
   * the file may be streamed from its stored URL — but only if the loader marked
   * it streamable, which it does for a cross-origin store that refused `fetch()`
   * (the bytes are fine through an `<img>`; only the CORS answer is missing) and
   * for timed media whose pre-download proved impossible.
   *
   * A same-origin refusal is deliberately not in that set: /api/files answering
   * 403 would fail identically through an `<img>`, and swapping the status for a
   * broken image throws away the one piece of information that says whether this
   * is "you may not read this" or "the object is gone". Encrypted media never
   * stream at all — their bytes have to be opened, not displayed.
   */
  const streaming =
    !blobUrl && error && !isEncryptedAttachment(current) && mayStreamFallback(current?.url ?? "");
  const src = blobUrl ?? (streaming && current ? current.url : null);

  const go = useCallback(
    (delta: number) => {
      if (count < 2) return;
      resetZoom();
      onIndexChange((index + delta + count) % count);
    },
    [count, index, onIndexChange, resetZoom]
  );

  // Once the current item is local, quietly warm the neighbours so stepping
  // through an album is instant instead of a progress bar on every arrow.
  useEffect(() => {
    if (!blobUrl || count < 2) return;
    const prev = items[(index - 1 + count) % count];
    const next = items[(index + 1) % count];
    warmAttachment(secretChatId, prev);
    warmAttachment(secretChatId, next);
  }, [blobUrl, index, items, count, secretChatId]);

  // Focus management: remember what had focus, take it, give it back on close.
  useEffect(() => {
    restoreFocusRef.current = document.activeElement;
    dialogRef.current?.focus();
    const previous = restoreFocusRef.current;
    return () => {
      if (previous instanceof HTMLElement) previous.focus();
    };
  }, []);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        onClose();
      } else if (e.key === "ArrowRight") {
        e.preventDefault();
        go(1);
      } else if (e.key === "ArrowLeft") {
        e.preventDefault();
        go(-1);
      }
    };
    window.addEventListener("keydown", onKey);
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      window.removeEventListener("keydown", onKey);
      document.body.style.overflow = prevOverflow;
    };
  }, [go, onClose]);

  /** Normal (non-timed) media: the file is already local — save it from there. */
  const saveCurrent = () => {
    if (!current || !blobUrl) return;
    const a = document.createElement("a");
    a.href = blobUrl;
    a.download = current.filename || "file";
    document.body.appendChild(a);
    a.click();
    a.remove();
  };

  if (!current) return null;

  const isVideo = current.type === "video" || current.type === "video_message";
  const fraction = progressFraction(progress);

  return (
    <div
      ref={dialogRef}
      role="dialog"
      aria-modal="true"
      aria-label={translateStaticLabel("Media viewer")}
      tabIndex={-1}
      onClick={onClose}
      onKeyDown={(e) => {
        // Enter/Space on the viewer itself mirrors click-to-close; keys aimed
        // at the toolbar or media belong to those controls.
        if (e.target !== e.currentTarget) return;
        if (e.key === "Enter" || e.key === " ") {
          e.preventDefault();
          onClose();
        }
      }}
      onContextMenu={protectedView ? (e) => e.preventDefault() : undefined}
      className="fade-in fixed inset-0 z-[100] flex flex-col bg-black/92 outline-none backdrop-blur-sm"
    >
      {/* Toolbar */}
      <div
        className="flex items-center gap-2 px-3 py-2 text-white/90"
        onClick={(e) => e.stopPropagation()}
        onKeyDown={(e) => e.stopPropagation()}
        role="presentation"
      >
        <span className="min-w-0 flex-1 truncate text-[13px]">
          {current.filename || (isVideo ? "Video" : "Photo")}
          {current.size ? (
            <span className="ms-2 text-white/50">{formatBytes(current.size)}</span>
          ) : null}
        </span>
        {count > 1 && (
          <span className="shrink-0 text-[13px] tabular-nums text-white/60">
            {index + 1} / {count}
          </span>
        )}
        {!protectedView && (
          <button
            onClick={saveCurrent}
            disabled={!blobUrl}
            aria-label={translateStaticLabel("Download")}
            title={protectedView ? undefined : "Download"}
            className="flex h-9 w-9 items-center justify-center rounded-full text-white/80 transition-colors hover:bg-hover-2 hover:text-white disabled:opacity-40"
          >
            <DownloadGlyph />
          </button>
        )}
        {protectedView && (
          <span
            className="flex h-9 items-center gap-1.5 rounded-full bg-danger/20 px-3 text-[11px] font-semibold text-danger"
            title={translateStaticLabel("Self-destructing media — saving, forwarding and screenshots are blocked")}
          >
            <TimerGlyph />
            <PersianText text={"Timed media"} />
          </span>
        )}
        <button
          onClick={onClose}
          aria-label={translateStaticLabel("Close viewer")}
          className="flex h-9 w-9 items-center justify-center rounded-full text-white/80 transition-colors hover:bg-hover-2 hover:text-white"
        >
          <CloseGlyph />
        </button>
      </div>

      {/* Stage */}
      <div
        ref={stageRef}
        className="relative flex min-h-0 flex-1 items-center justify-center overflow-hidden px-2 pb-2"
        style={{ touchAction: isVideo ? "auto" : "none" }}
        onTouchStart={(event) => {
          const target = event.target as HTMLElement;
          if (target.closest("button, video")) return;
          stopMomentum();
          const touches = event.touches;
          if (touches.length === 2 && target.closest("img")) {
            const a = touches[0], b = touches[1];
            const cx = (a.clientX + b.clientX) / 2, cy = (a.clientY + b.clientY) / 2;
            gesture.current = { distance: Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY), scale: zoomRef.current.scale, x: zoomRef.current.x, y: zoomRef.current.y, startX: cx, startY: cy, lastX: cx, lastY: cy, time: Date.now(), vx: 0, vy: 0, moved: true };
            swipeStart.current = null;
            lastTap.current = null;
          } else if (touches.length === 1) {
            const touch = touches[0];
            swipeStart.current = { x: touch.clientX, y: touch.clientY };
            suppressSwipeClick.current = false;
            if (zoomRef.current.scale > 1 && target.closest("img")) {
              gesture.current = { distance: 0, scale: zoomRef.current.scale, x: zoomRef.current.x, y: zoomRef.current.y, startX: touch.clientX, startY: touch.clientY, lastX: touch.clientX, lastY: touch.clientY, time: Date.now(), vx: 0, vy: 0, moved: false };
            }
          }
        }}
        onTouchMove={(event) => {
          const g = gesture.current;
          if (!g) { if (event.touches.length !== 1) swipeStart.current = null; return; }
          const a = event.touches[0], b = event.touches[1];
          if (!a || (g.distance > 0 && !b)) return;
          event.preventDefault();
          const cx = b ? (a.clientX + b.clientX) / 2 : a.clientX;
          const cy = b ? (a.clientY + b.clientY) / 2 : a.clientY;
          const now = Date.now(), elapsed = Math.max(1, now - g.time);
          g.vx = (cx - g.lastX) / elapsed; g.vy = (cy - g.lastY) / elapsed;
          g.lastX = cx; g.lastY = cy; g.time = now;
          if (Math.hypot(cx - g.startX, cy - g.startY) > 8) g.moved = true;
          const scale = b && g.distance ? g.scale * Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY) / g.distance : g.scale;
          applyZoom(scale, g.x + cx - g.startX, g.y + cy - g.startY);
        }}
        onTouchCancel={() => { swipeStart.current = null; gesture.current = null; lastTap.current = null; }}
        onTouchEnd={(event) => {
          const g = gesture.current;
          if (g && event.touches.length === 0) {
            gesture.current = null;
            if (g.moved) {
              suppressSwipeClick.current = true;
              window.setTimeout(() => { suppressSwipeClick.current = false; }, 500);
              if (!g.distance && zoomRef.current.scale > 1 && Date.now() - g.time < 100 && !window.matchMedia?.("(prefers-reduced-motion: reduce)").matches) {
                let vx = g.vx * 16, vy = g.vy * 16;
                const coast = () => {
                  vx *= 0.90; vy *= 0.90;
                  if (Math.hypot(vx, vy) < 0.3) { momentum.current = null; return; }
                  const currentZoom = zoomRef.current;
                  applyZoom(currentZoom.scale, currentZoom.x + vx, currentZoom.y + vy);
                  momentum.current = requestAnimationFrame(coast);
                };
                momentum.current = requestAnimationFrame(coast);
              }
              swipeStart.current = null;
              return;
            }
          }
          const start = swipeStart.current;
          swipeStart.current = null;
          if (!start || event.changedTouches.length !== 1) return;
          const touch = event.changedTouches[0];
          const dx = touch.clientX - start.x, dy = touch.clientY - start.y;
          if (Math.abs(dx) >= 60 && Math.abs(dx) >= Math.abs(dy) * 1.5 && count > 1 && !zoomed) {
            suppressSwipeClick.current = true;
            window.setTimeout(() => { suppressSwipeClick.current = false; }, 500);
            go(dx < 0 ? 1 : -1);
            return;
          }
          if (Math.hypot(dx, dy) > 12 || !(event.target as HTMLElement).closest("img")) return;
          event.preventDefault();
          suppressSwipeClick.current = true;
          window.setTimeout(() => { suppressSwipeClick.current = false; }, 500);
          const previous = lastTap.current;
          if (previous && Date.now() - previous.time < 320 && Math.hypot(touch.clientX - previous.x, touch.clientY - previous.y) < 40) {
            applyZoom(zoomRef.current.scale > 1 ? 1 : 2, 0, 0);
            lastTap.current = null;
          } else lastTap.current = { time: Date.now(), x: touch.clientX, y: touch.clientY };
        }}
        onClickCapture={(event) => {
          if (!suppressSwipeClick.current) return;
          suppressSwipeClick.current = false;
          event.preventDefault();
          event.stopPropagation();
        }}
      >
        {count > 1 && (
          <button
            onClick={(e) => {
              e.stopPropagation();
              go(-1);
            }}
            aria-label={translateStaticLabel("Previous")}
            className="absolute start-2 z-10 flex h-11 w-11 items-center justify-center rounded-full bg-black/40 text-white/80 transition-colors hover:bg-black/60 hover:text-white"
          >
            <ChevronGlyph dir="left" />
          </button>
        )}

        {concealed && protectedView ? (
          <ConcealedNotice />
        ) : !src ? (
          <LoadStage
            label={error ? "Couldn't download this file" : "Downloading"}
            detail={
              error
                ? errorDetail ?? "Check your connection, then try again."
                : progressBytesLabel(progress)
            }
            fraction={error ? null : fraction}
            onRetry={error ? () => void load() : undefined}
          />
        ) : isVideo ? (
          <video
            src={src}
            controls
            autoPlay
            playsInline
            onClick={(e) => e.stopPropagation()}
            onKeyDown={(e) => e.stopPropagation()}
            onContextMenu={protectedView ? (e) => e.preventDefault() : undefined}
            // Chrome's overflow menu offers "Download" on any <video controls>;
            // for timed media that control is removed, PiP included.
            controlsList={protectedView ? "nodownload noplaybackrate" : undefined}
            disablePictureInPicture={protectedView}
            draggable={false}
            className={`max-h-full max-w-full rounded-lg ${protectedView ? "no-print select-none" : ""}`}
          />
        ) : (
          /* eslint-disable-next-line @next/next/no-img-element */
          <img
            ref={imageRef}
            src={src}
            alt={current.filename ?? "Photo"}
            role="button"
            tabIndex={0}
            style={{ transform: `translate(${zoom.x}px, ${zoom.y}px) scale(${zoom.scale})` }}
            onClick={(e) => {
              // Click-to-zoom, but the backdrop still closes: only the image
              // itself swallows the event.
              e.stopPropagation();
              stopMomentum();
              applyZoom(zoomRef.current.scale > 1 ? 1 : 2, 0, 0);
            }}
            onKeyDown={(e) => {
              if (e.key === "Enter" || e.key === " ") {
                e.preventDefault();
                e.stopPropagation();
                stopMomentum();
                applyZoom(zoomRef.current.scale > 1 ? 1 : 2, 0, 0);
              }
            }}
            onContextMenu={protectedView ? (e) => e.preventDefault() : undefined}
            draggable={false}
            className={
              `max-h-full max-w-full object-contain ${zoomed ? "cursor-zoom-out" : "cursor-zoom-in"}`
            } loading="lazy" decoding="async" />
        )}

        {count > 1 && (
          <button
            onClick={(e) => {
              e.stopPropagation();
              go(1);
            }}
            aria-label={translateStaticLabel("Next")}
            className="absolute end-2 z-10 flex h-11 w-11 items-center justify-center rounded-full bg-black/40 text-white/80 transition-colors hover:bg-black/60 hover:text-white"
          >
            <ChevronGlyph dir="right" />
          </button>
        )}
      </div>

      {/* Only neighbours are loaded: large albums must not download every file just to build a strip.
          Timed media has no strip, so opening one item never reveals another. */}
      {count > 1 && !protectedView && (
        <div aria-label={translateStaticLabel("Album items")} className="flex shrink-0 justify-center gap-2 overflow-x-auto px-3 pb-3">
          {items.map((item, itemIndex) => Math.abs(itemIndex - index) <= 1 ? (
            <AlbumThumbnail key={item.id} item={item} index={itemIndex} selected={itemIndex === index} onSelect={() => { resetZoom(); onIndexChange(itemIndex); }} />
          ) : null)}
        </div>
      )}

      {caption ? (
        <p
          onClick={(e) => e.stopPropagation()}
          onKeyDown={(e) => e.stopPropagation()}
          className={`max-h-[22vh] shrink-0 overflow-y-auto whitespace-pre-wrap break-words px-4 pb-4 text-center text-[14px] leading-snug ${
            protectedView ? "no-print select-none" : ""
          } text-white/85`}
        >
          {caption}
        </p>
      ) : null}
    </div>
  );
}

/** A small album strip uses the same authenticated/decrypting loader as the viewer. */
function AlbumThumbnail({ item, index, selected, onSelect }: {
  item: MessageAttachment;
  index: number;
  selected: boolean;
  onSelect: () => void;
}) {
  const isPhoto = item.type !== "video" && item.type !== "video_message";
  const { blobUrl } = useAttachmentMedia(isPhoto ? item : null, { immediate: true });
  return (
    <button type="button" onClick={(e) => { e.stopPropagation(); onSelect(); }} aria-label={`${item.filename || "Media"} (${index + 1})`} aria-current={selected ? "true" : undefined}
      className={`flex h-12 w-12 shrink-0 items-center justify-center overflow-hidden rounded-lg border-2 ${selected ? "border-white" : "border-transparent"} bg-white/10 text-white`}>
      {blobUrl && isPhoto ? (
        // eslint-disable-next-line @next/next/no-img-element -- local authenticated/decrypted blob
        <img src={blobUrl} alt="" className="h-full w-full object-cover" loading="lazy" decoding="async" />
      ) : <span aria-hidden="true">{isPhoto ? index + 1 : "▶"}</span>}
    </button>
  );
}

/**
 * Progress / error stage shown while the file downloads (or fails to).
 *
 * `onRetry` is what turns the error state from a dead end into a control. The
 * stage used to print "check your connection and try again" with nothing to
 * press, so the only retry was closing the viewer and reopening it — which, for
 * a file whose download genuinely failed, is indistinguishable from giving up.
 */
function LoadStage({
  label,
  detail,
  fraction,
  onRetry,
}: {
  label: string;
  detail: string;
  fraction: number | null;
  /** Present in the error state; absent while a download is still running. */
  onRetry?: () => void;
}) {
  return (
    <div
      data-media-loading=""
      className="flex w-full max-w-sm flex-col items-center gap-3 px-6 text-center"
    >
      <span className="flex h-12 w-12 items-center justify-center rounded-full bg-white/10 text-white/90">
        {fraction === null ? <SpinnerGlyph /> : <DownloadGlyph />}
      </span>
      <div className="w-full">
        <p className="text-[14px] font-semibold text-white/90">{label}</p>
        {detail ? <p className="mt-0.5 text-[12px] tabular-nums text-white/55">{detail}</p> : null}
        <div className="mt-3 h-1 overflow-hidden rounded-full bg-white/15">
          <div
            className="h-full rounded-full bg-white/85 transition-[width] duration-150 ease-out"
            style={{ width: fraction === null ? "40%" : `${Math.max(4, fraction * 100)}%` }}
          />
        </div>
        {fraction === null && !onRetry && (
          <p className="mt-1 text-[10px] uppercase tracking-wider text-white/40">
            <PersianText text={"size unknown — downloading"} />
          </p>
        )}
        {onRetry ? (
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              onRetry();
            }}
            className="mt-3 rounded-full bg-white/15 px-4 py-1.5 text-[12px] font-semibold text-white transition-colors hover:bg-white/25"
          >
            <PersianText text={"Try again"} />
          </button>
        ) : null}
      </div>
    </div>
  );
}

/** Shown while protected media is concealed (window unfocused / capture attempt). */
function ConcealedNotice() {
  return (
    <div
      data-media-concealed=""
      className="flex flex-col items-center gap-3 px-8 text-center"
    >
      <span className="flex h-14 w-14 items-center justify-center rounded-full bg-danger/20 text-danger">
        <EyeOffGlyph />
      </span>
      <p className="text-[15px] font-semibold text-white/90"><PersianText text={"Content hidden"} /></p>
      <p className="max-w-xs text-[12px] leading-relaxed text-white/55">
        <PersianText text={"Timed media conceals itself while this window isn't focused to block screenshots and capture tools. Click back into the window to keep viewing."} />
      </p>
    </div>
  );
}

function SpinnerGlyph() {
  return (
    <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" className="animate-spin">
      <path d="M21 12a9 9 0 1 1-6.2-8.56" />
    </svg>
  );
}

function CloseGlyph() {
  return (
    <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round">
      <path d="M18 6 6 18M6 6l12 12" />
    </svg>
  );
}

function DownloadGlyph() {
  return (
    <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round">
      <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" />
      <path d="m7 10 5 5 5-5M12 15V3" />
    </svg>
  );
}

function ChevronGlyph({ dir }: { dir: "left" | "right" }) {
  return (
    <svg className="rtl-mirror" width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round">
      <path d={dir === "left" ? "m15 18-6-6 6-6" : "m9 18 6-6-6-6"} />
    </svg>
  );
}

function TimerGlyph() {
  return (
    <svg viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true">
      <circle cx="12" cy="13" r="8" />
      <path d="M12 9v4l2.5 2.5" />
      <path d="M9 2h6" />
    </svg>
  );
}

function EyeOffGlyph() {
  return (
    <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M17.94 17.94A10.07 10.07 0 0 1 12 20c-7 0-11-8-11-8a18.45 18.45 0 0 1 5.06-5.94M9.9 4.24A9.12 9.12 0 0 1 12 4c7 0 11 8 11 8a18.5 18.5 0 0 1-2.16 3.19" />
      <path d="M14.12 14.12a3 3 0 1 1-4.24-4.24" />
      <line x1="1" y1="1" x2="23" y2="23" />
    </svg>
  );
}
