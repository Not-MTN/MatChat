"use client";
import React, { useCallback, useEffect, useRef, useState } from "react";
import type { MessageAttachment } from "@/lib/chat-format";
import { formatBytes } from "./uploads";

/**
 * Full-screen viewer for photos and videos.
 *
 * Before this, tapping a photo opened its raw storage URL in a new tab, which
 * left the app entirely and showed the bare file — no caption, no way to step
 * through an album, and on the local/DB backends a URL that only works while
 * the session cookie is attached.
 *
 * Keyboard: ← → to move between items, Escape to close. The dialog takes focus
 * on open so those keys work without clicking first, and returns it afterwards.
 */
export function MediaViewer({
  items,
  index,
  onIndexChange,
  onClose,
  caption,
}: {
  items: MessageAttachment[];
  index: number;
  onIndexChange: (next: number) => void;
  onClose: () => void;
  /** The message's text, shown under the image like a photo caption. */
  caption?: string | null;
}) {
  const dialogRef = useRef<HTMLDivElement>(null);
  const restoreFocusRef = useRef<Element | null>(null);
  const [zoomed, setZoomed] = useState(false);

  const count = items.length;
  const current = items[index];

  const go = useCallback(
    (delta: number) => {
      if (count < 2) return;
      setZoomed(false);
      onIndexChange((index + delta + count) % count);
    },
    [count, index, onIndexChange]
  );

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

  if (!current) return null;

  const isVideo = current.type === "video" || current.type === "video_message";

  return (
    <div
      ref={dialogRef}
      role="dialog"
      aria-modal="true"
      aria-label="Media viewer"
      tabIndex={-1}
      onClick={onClose}
      className="fixed inset-0 z-[100] flex flex-col bg-black/92 outline-none backdrop-blur-sm"
    >
      {/* Toolbar */}
      <div
        className="flex items-center gap-2 px-3 py-2 text-white/90"
        onClick={(e) => e.stopPropagation()}
      >
        <span className="min-w-0 flex-1 truncate text-[13px]">
          {current.filename || (isVideo ? "Video" : "Photo")}
          {current.size ? (
            <span className="ml-2 text-white/50">{formatBytes(current.size)}</span>
          ) : null}
        </span>
        {count > 1 && (
          <span className="shrink-0 text-[13px] tabular-nums text-white/60">
            {index + 1} / {count}
          </span>
        )}
        <a
          href={current.url}
          download={current.filename || ""}
          onClick={(e) => e.stopPropagation()}
          aria-label="Download"
          className="flex h-9 w-9 items-center justify-center rounded-full text-white/80 transition-colors hover:bg-white/10 hover:text-white"
        >
          <DownloadGlyph />
        </a>
        <button
          onClick={onClose}
          aria-label="Close viewer"
          className="flex h-9 w-9 items-center justify-center rounded-full text-white/80 transition-colors hover:bg-white/10 hover:text-white"
        >
          <CloseGlyph />
        </button>
      </div>

      {/* Stage */}
      <div className="relative flex min-h-0 flex-1 items-center justify-center px-2 pb-2">
        {count > 1 && (
          <button
            onClick={(e) => {
              e.stopPropagation();
              go(-1);
            }}
            aria-label="Previous"
            className="absolute left-2 z-10 flex h-11 w-11 items-center justify-center rounded-full bg-black/40 text-white/80 transition-colors hover:bg-black/60 hover:text-white"
          >
            <ChevronGlyph dir="left" />
          </button>
        )}

        {isVideo ? (
          <video
            src={current.url}
            controls
            autoPlay
            playsInline
            onClick={(e) => e.stopPropagation()}
            className="max-h-full max-w-full rounded-lg"
          />
        ) : (
          /* eslint-disable-next-line @next/next/no-img-element */
          <img
            src={current.url}
            alt={current.filename ?? "Photo"}
            onClick={(e) => {
              // Click-to-zoom, but the backdrop still closes: only the image
              // itself swallows the event.
              e.stopPropagation();
              setZoomed((z) => !z);
            }}
            className={
              zoomed
                ? "max-h-none max-w-none cursor-zoom-out"
                : "max-h-full max-w-full cursor-zoom-in object-contain"
            }
          />
        )}

        {count > 1 && (
          <button
            onClick={(e) => {
              e.stopPropagation();
              go(1);
            }}
            aria-label="Next"
            className="absolute right-2 z-10 flex h-11 w-11 items-center justify-center rounded-full bg-black/40 text-white/80 transition-colors hover:bg-black/60 hover:text-white"
          >
            <ChevronGlyph dir="right" />
          </button>
        )}
      </div>

      {caption ? (
        <p
          onClick={(e) => e.stopPropagation()}
          className="max-h-[22vh] shrink-0 overflow-y-auto whitespace-pre-wrap break-words px-4 pb-4 text-center text-[14px] leading-snug text-white/85"
        >
          {caption}
        </p>
      ) : null}
    </div>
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
    <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
      <path d={dir === "left" ? "m15 18-6-6 6-6" : "m9 18 6-6-6-6"} />
    </svg>
  );
}
