"use client";
import React from "react";
import { locationLabel, mapLinkFor } from "@/lib/chat-format";
import type { LocationPin } from "@/lib/chat-format";

/**
 * A shared pin.
 *
 * Deliberately tiny: no embedded map, no tile layer, no static-image API. MatChat
 * stores two numbers and renders one link, so a pin costs nothing to store, leaks
 * nothing to a third party until the reader chooses to follow the link, and works
 * in a browser that blocks every map vendor on the internet.
 *
 * The link is `rel="noopener noreferrer"` because it leaves the app with the
 * coordinates in the URL: a popup that could read `window.opener.location` would be
 * a second way to leak them, and `noreferrer` also keeps the chat's domain out of
 * the request.
 */
export function LocationBubble({ pin, mine }: { pin: LocationPin; mine: boolean }) {
  return (
    <a
      href={mapLinkFor(pin)}
      target="_blank"
      rel="noopener noreferrer"
      className={`block w-[min(300px,68vw)] overflow-hidden rounded-xl border transition-colors ${
        mine ? "border-white/25 hover:bg-white/10" : "border-line hover:bg-black/5"
      }`}
      aria-label={`Open ${locationLabel(pin)} in a map`}
    >
      <span className="flex items-start gap-2 px-2.5 py-2 text-left">
        <span className="mt-0.5 shrink-0">
          <PinGlyph />
        </span>
        <span className="min-w-0 flex-1">
          <span className="block truncate text-[14px] font-semibold leading-snug">
            {pin.label ?? "Shared location"}
          </span>
          <span className="mt-0.5 block text-[11.5px] tabular-nums opacity-75">
            {pin.latitude.toFixed(3)}, {pin.longitude.toFixed(3)} · ~100 m
          </span>
          <span className="mt-1 block text-[11.5px] font-semibold opacity-90 underline-offset-2 hover:underline">
            Open in map
          </span>
        </span>
      </span>
    </a>
  );
}

function PinGlyph() {
  return (
    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
      <path d="M20 10c0 6-8 12-8 12s-8-6-8-12a8 8 0 0 1 16 0Z" />
      <circle cx="12" cy="10" r="3" />
    </svg>
  );
}
