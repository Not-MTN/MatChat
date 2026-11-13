"use client";
import React from "react";

/**
 * One empty state, and a small set of drawings for it (4.22).
 *
 * ── WHY A COMPONENT AND NOT FIFTEEN MORE `No X yet` PARAGRAPHS ─────────────
 * Every screen that can have nothing in it had written its own version: a
 * different gap, a different weight, sometimes a button, sometimes a ghost. They
 * were not wrong individually; together they read as a product that had never
 * decided what an empty screen looks like. This is the decision, in one place.
 *
 * ── WHY NOT ILLUSTRATIONS IN THE USUAL SENSE ───────────────────────────────
 * A bespoke vector scene per state is 15 assets, 15 chances to look dated, and a
 * download for the one screen where the app has nothing to show. These are
 * LINE drawings — one path each, currentColor, 2 px — drawn on the same grid as
 * the rest of the icon set, so they read as the app's own hand rather than as a
 * sticker, and they cost nothing: no request, no image decode, and they inherit
 * the theme colour automatically.
 *
 * ── WHAT AN EMPTY STATE OWES THE READER ────────────────────────────────────
 * Three things, in this order: what is not here, why it might not be here, and
 * the one thing to do about it. The `action` is optional because a dead end
 * pretending to have a next step is worse than an honest one; when it is absent
 * the guidance line carries the whole message.
 */
export type EmptyArt = "chats" | "search" | "media" | "music" | "games" | "people" | "error";

export function EmptyState({
  art = "chats",
  title,
  body,
  action,
  secondary,
  compact = false,
  className = "",
}: {
  art?: EmptyArt;
  title: string;
  /** One sentence of why. Kept short: this is a placeholder, not an essay. */
  body?: string;
  action?: { label: string; onClick: () => void };
  /** A quieter second path (e.g. "Find people in Contacts"). */
  secondary?: { label: string; onClick: () => void };
  /** Tighter spacing for an empty state inside a sheet or a list. */
  compact?: boolean;
  className?: string;
}) {
  return (
    <div
      data-empty-state={art}
      className={`flex flex-col items-center justify-center text-center ${
        compact ? "gap-2 px-5 py-8" : "gap-3 px-6 py-12"
      } ${className}`}
    >
      <span
        aria-hidden="true"
        className={`grid place-items-center rounded-2xl bg-gradient-to-br from-accent/12 to-accent/4 text-accent ${
          compact ? "size-11" : "size-16"
        }`}
      >
        <EmptyArtwork art={art} size={compact ? 22 : 30} />
      </span>
      <p className={`font-semibold text-ink ${compact ? "text-[13.5px]" : "text-[15px]"}`}>{title}</p>
      {body ? (
        <p className={`max-w-[34ch] leading-relaxed text-fog ${compact ? "text-[12px]" : "text-[13px]"}`}>
          {body}
        </p>
      ) : null}
      {action ? (
        <button
          type="button"
          onClick={action.onClick}
          className="mc-press mt-2 rounded-full bg-accent px-5 py-2 text-[13px] font-semibold text-white transition-colors hover:bg-accent-strong"
        >
          {action.label}
        </button>
      ) : null}
      {secondary ? (
        <button
          type="button"
          onClick={secondary.onClick}
          className="rounded-full px-4 py-1.5 text-[13px] font-semibold text-accent transition-colors hover:bg-accent/10"
        >
          {secondary.label}
        </button>
      ) : null}
    </div>
  );
}

/**
 * The drawings. One path each, on a 24-unit grid, stroked in currentColor so
 * they take the theme's accent (including day mode) without a second palette.
 */
function EmptyArtwork({ art, size }: { art: EmptyArt; size: number }) {
  const common = {
    width: size,
    height: size,
    viewBox: "0 0 24 24",
    fill: "none",
    stroke: "currentColor",
    strokeWidth: 1.6,
    strokeLinecap: "round" as const,
    strokeLinejoin: "round" as const,
  };
  switch (art) {
    case "search":
      return (
        <svg {...common}>
          <circle cx="10.5" cy="10.5" r="6" />
          <path d="m15 15 4 4" />
          <path d="M8 10.5h5" />
        </svg>
      );
    case "media":
      return (
        <svg {...common}>
          <rect x="3" y="5" width="18" height="14" rx="2.5" />
          <circle cx="8.5" cy="10" r="1.4" />
          <path d="m4 17 4.5-4.5 3 3 3-2.5L20 17" />
        </svg>
      );
    case "music":
      return (
        <svg {...common}>
          <path d="M9 17V6l9-2v11" />
          <circle cx="7" cy="17" r="2" />
          <circle cx="16" cy="15" r="2" />
        </svg>
      );
    case "games":
      return (
        <svg {...common}>
          <rect x="3" y="7" width="18" height="10" rx="4" />
          <path d="M8 10.5v3M6.5 12h3" />
          <circle cx="16" cy="11" r=".9" fill="currentColor" stroke="none" />
          <circle cx="17.6" cy="13.4" r=".9" fill="currentColor" stroke="none" />
        </svg>
      );
    case "people":
      return (
        <svg {...common}>
          <circle cx="9" cy="9" r="3" />
          <path d="M3.5 19c.6-3 2.8-4.6 5.5-4.6S13.9 16 14.5 19" />
          <path d="M16 6.4a3 3 0 0 1 0 5.2M17.4 14.8c1.7.5 2.8 1.9 3.1 4.2" />
        </svg>
      );
    case "error":
      return (
        <svg {...common}>
          <circle cx="12" cy="12" r="8.5" />
          <path d="M12 8v4.5" />
          <circle cx="12" cy="16" r=".9" fill="currentColor" stroke="none" />
        </svg>
      );
    case "chats":
    default:
      return (
        <svg {...common}>
          <path d="M21 11.5a8.4 8.4 0 0 1-8.9 8.4 9 9 0 0 1-3.6-.7L3 21l1.8-5.1a8.5 8.5 0 0 1-.8-3.7 8.4 8.4 0 0 1 8.4-9 8.4 8.4 0 0 1 8.6 8.3Z" />
          <path d="M8.5 11h7" />
          <path d="M8.5 14h4" />
        </svg>
      );
  }
}
