"use client";
import React, { useState } from "react";
import { initials } from "@/lib/chat-format";

/** A deterministic palette so the same person always gets the same hue. */
const PALETTES: string[][] = [
  ["#10B981", "#7C3AED"],
  ["#0fb9b1", "#14B8A6"],
  ["#f97316", "#fb923c"],
  ["#f59e0b", "#fbbf24"],
  ["#8b5cf6", "#a78bfa"],
  ["#06b6d4", "#22d3ee"],
  ["#ec4899", "#f472b6"],
  ["#22c55e", "#4ade80"],
  ["#f97316", "#ea580c"],
  ["#6366f1", "#818cf8"],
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
        style={{ backgroundImage: `linear-gradient(145deg, ${a}, ${b})`, fontSize: font }}
      >
        {initials(label)}
      </span>
      {/* Subtle shine overlay for depth */}
      <span
        className="pointer-events-none absolute inset-0"
        style={{
          background: "linear-gradient(135deg, rgba(255,255,255,0.15) 0%, transparent 50%)",
          borderRadius: "inherit",
        }}
      />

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
