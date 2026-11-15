"use client";
import React, { useState } from "react";
import { initials } from "@/lib/chat-format";
import {
  computeAvatarShapeStyle,
  getAvatarDecoration,
  type AvatarDecorationId,
  type AvatarShape,
  type PresenceMode,
} from "@/lib/discord-profile";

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

export type EffectivePresenceBadge = PresenceMode | "offline";

/**
 * Discord-style presence glyph:
 *  - online: solid emerald circle
 *  - idle: amber crescent moon
 *  - dnd: crimson circle with horizontal minus bar
 *  - invisible / offline: slate hollow ring
 */
export function PresenceGlyph({
  mode,
  size = 12,
  cutoutColor = "var(--color-panel)",
  className = "",
}: {
  mode: EffectivePresenceBadge;
  size?: number;
  cutoutColor?: string;
  className?: string;
}) {
  if (mode === "idle") {
    return (
      <svg
        width={size}
        height={size}
        viewBox="0 0 16 16"
        className={`shrink-0 ${className}`}
        aria-hidden
      >
        <circle cx="8" cy="8" r="7" fill="#f0b232" />
        <circle cx="5.2" cy="5.2" r="5" fill={cutoutColor} />
      </svg>
    );
  }
  if (mode === "dnd") {
    return (
      <svg
        width={size}
        height={size}
        viewBox="0 0 16 16"
        className={`shrink-0 ${className}`}
        aria-hidden
      >
        <circle cx="8" cy="8" r="7" fill="#f23f43" />
        <rect x="3.6" y="6.7" width="8.8" height="2.6" rx="1.3" fill={cutoutColor} />
      </svg>
    );
  }
  if (mode === "invisible" || mode === "offline") {
    return (
      <svg
        width={size}
        height={size}
        viewBox="0 0 16 16"
        className={`shrink-0 ${className}`}
        aria-hidden
      >
        <circle cx="8" cy="8" r="7" fill="#80848e" />
        <circle cx="8" cy="8" r="3.4" fill={cutoutColor} />
      </svg>
    );
  }
  return (
    <span
      className={`inline-block shrink-0 rounded-full bg-online motion-safe:animate-pulse ${className}`}
      style={{ width: size, height: size }}
      aria-hidden
    />
  );
}

/**
 * A rounded avatar that renders a remote image when available and otherwise
 * falls back to a deterministic gradient tile with the person's initials.
 * Supports Discord-style presence badges (Online / Idle / DND / Offline) and
 * Nitro-style avatar decoration rings.
 */
export function Avatar({
  label,
  src,
  size = 40,
  online,
  presence,
  showOfflinePresence = false,
  decoration,
  shape,
  animateDecoration = true,
  cutoutColor = "var(--color-panel)",
  rounded = "full",
  className = "",
}: {
  label: string;
  src?: string | null;
  size?: number;
  online?: boolean;
  presence?: EffectivePresenceBadge | null;
  /** Show the hollow gray ring when offline/invisible (used on profile cards & user bar). */
  showOfflinePresence?: boolean;
  decoration?: AvatarDecorationId | string | null;
  shape?: AvatarShape | null;
  animateDecoration?: boolean;
  cutoutColor?: string;
  rounded?: "full" | "2xl";
  className?: string;
}) {
  const [a, b] = PALETTES[hash(label) % PALETTES.length];
  const [broken, setBroken] = useState(false);
  const shapeStyle = shape && shape !== "circle"
    ? computeAvatarShapeStyle(shape)
    : { borderRadius: rounded === "full" ? "9999px" : "18%" };
  const font = Math.max(10, size * 0.38);

  const deco = getAvatarDecoration(decoration);
  const ringPad = Math.max(2, Math.round(size * 0.065));
  /*
   * A ring that spins only makes sense on a circle — turn a hexagon's or a
   * blob's ring and it stops lining up with the picture inside it. Every other
   * shape gets the brightness shimmer instead.
   */
  const isCircle = !shape || shape === "circle";
  const clipped = Boolean((shapeStyle as { clipPath?: string }).clipPath);
  const decoAnimClass = !deco || !animateDecoration
    ? ""
    : clipped || (!isCircle && deco.animType === "spin")
      ? "mc-deco-shimmer"
      : `mc-deco-${deco.animType}`;

  const resolvedPresence: EffectivePresenceBadge | null = (() => {
    if (online === false) {
      return showOfflinePresence ? "offline" : null;
    }
    if (presence === "idle" || presence === "dnd") {
      return online || showOfflinePresence ? presence : null;
    }
    if (presence === "invisible" || presence === "offline") {
      return showOfflinePresence ? presence : null;
    }
    if (online || presence === "online") {
      return "online";
    }
    return showOfflinePresence ? "offline" : null;
  })();

  const dotSize = Math.max(10, Math.round(size * 0.28));

  return (
    <span
      className={`relative inline-flex shrink-0 select-none align-middle ${className}`}
      style={{ width: size, height: size, borderRadius: shapeStyle.borderRadius }}
      data-avatar=""
      aria-hidden
    >
      {/* Avatar Decoration Ring */}
      {deco && (
        <span
          data-avatar-decoration={deco.id}
          // A clipped shape cannot be hollowed into a ring with a mask, so its
          // decoration is the same shape, slightly larger, BEHIND the picture
          // (it used to sit on top and cover the avatar completely).
          className={`pointer-events-none absolute ${clipped ? "z-0" : "z-10"} ${decoAnimClass}`}
          style={{
            inset: -ringPad,
            padding: Math.max(2, Math.round(ringPad * 0.85)),
            borderRadius: shapeStyle.borderRadius ?? "9999px",
            clipPath: (shapeStyle as { clipPath?: string }).clipPath,
            background: deco.gradient,
            boxShadow: deco.glow,
            ...(clipped
              ? {}
              : {
                  WebkitMask:
                    "linear-gradient(#000 0 0) content-box, linear-gradient(#000 0 0)",
                  WebkitMaskComposite: "xor",
                  maskComposite: "exclude",
                }),
          }}
        />
      )}

      {/* Inner clipped shape */}
      <span
        className={`relative inline-flex h-full w-full overflow-hidden ${clipped ? "z-[1]" : ""}`}
        style={shapeStyle}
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
      </span>

      {/* Presence badge */}
      {resolvedPresence && (
        <span
          data-presence-badge={resolvedPresence}
          className="pointer-events-none absolute z-20 flex items-center justify-center rounded-full"
          style={{
            width: dotSize,
            height: dotSize,
            right: -Math.round(dotSize * 0.06),
            bottom: -Math.round(dotSize * 0.06),
            backgroundColor: cutoutColor,
            boxShadow: `0 0 0 ${Math.max(2, Math.round(size * 0.05))}px ${cutoutColor}`,
          }}
        >
          <PresenceGlyph mode={resolvedPresence} size={dotSize} cutoutColor={cutoutColor} />
        </span>
      )}
    </span>
  );
}
