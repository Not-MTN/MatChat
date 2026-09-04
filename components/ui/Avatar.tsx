"use client";
import React, { useState } from "react";
import { initials } from "@/lib/chat-format";

/** A deterministic palette so the same person always gets the same hue. */
const PALETTES: string[][] = [
  ["#3a7afe", "#5f4dff"],
  ["#0fb9b1", "#25c2a0"],
  ["#ff7849", "#ff5188"],
  ["#f3a952", "#ef7d00"],
  ["#8f6ef6", "#5c3dff"],
  ["#2f9bff", "#00b3e6"],
  ["#e35d9a", "#c7448a"],
  ["#43b05c", "#2f9e44"],
  ["#ff9f1c", "#f78c2b"],
  ["#6a5cff", "#8a4dff"],
];

function hash(s: string): number {
  let h = 0;
  for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) >>> 0;
  return h;
}

/**
 * A rounded avatar that renders a remote image when available and otherwise
 * falls back to a deterministic gradient tile with the person's initials. An
 * optional green presence dot can be shown in the corner.
 */
export function Avatar({
  label,
  src,
  size = 40,
  online,
  rounded = "full",
  className = "",
}: {
  label: string;
  src?: string | null;
  size?: number;
  online?: boolean;
  rounded?: "full" | "2xl";
  className?: string;
}) {
  const [a, b] = PALETTES[hash(label) % PALETTES.length];
  const [broken, setBroken] = useState(false);
  const radius = rounded === "full" ? "9999px" : "18%";
  const font = Math.max(10, size * 0.38);

  return (
    <span
      className={`relative inline-flex shrink-0 select-none overflow-hidden align-middle ${className}`}
      style={{ width: size, height: size, borderRadius: radius }}
      aria-hidden
    >
      <span
        className="absolute inset-0 flex items-center justify-center font-semibold text-white/95"
        style={{ backgroundImage: `linear-gradient(135deg, ${a}, ${b})`, fontSize: font }}
      >
        {initials(label)}
      </span>

      {src && !broken && (
        // eslint-disable-next-line @next/next/no-img-element -- dynamic remote avatars aren't optimized through next/image
        <img
          src={src}
          alt=""
          referrerPolicy="no-referrer"
          loading="lazy"
          draggable={false}
          onError={() => setBroken(true)}
          className="absolute inset-0 h-full w-full object-cover"
        />
      )}

      {online && (
        <span
          className="absolute rounded-full bg-online"
          style={{
            width: Math.max(10, size * 0.3),
            height: Math.max(10, size * 0.3),
            right: size * 0.02,
            bottom: size * 0.02,
            boxShadow: "0 0 0 2.5px var(--color-panel)",
          }}
        />
      )}
    </span>
  );
}
