"use client";
import React, { useEffect, useRef, useState } from "react";
import { notoAnimatedWebp, notoStickerUrl, JUMBO_EMOJI_WEBP } from "@/lib/sticker-packs";
import { fluentEmojiUrl } from "@/lib/fluent-emoji";
import { usePrefersReducedMotion } from "@/lib/use-reduced-motion";

/**
 * A real animated emoji.
 *
 * ── WHAT WAS WRONG ──────────────────────────────────────────────────────────
 * The "premium" packs claimed to be Telegram-Premium/Discord-Nitro emoji and
 * rendered a hand-drawn SVG badge — a gradient blob picked by keyword — with a
 * CSS keyframe wobbling it (`mc-emoji-pulse`, `-float`, `-spin`). The animation
 * said nothing about the emoji: 🔥 and 🚀 were the same abstract shape in
 * different palettes, and neither showed a fire or a rocket. Meanwhile the
 * *sticker* tab had been serving Google's genuinely animated Noto emoji all
 * along; the two halves of the app had never met.
 *
 * Reactions prefer animated Noto WebP/GIF (CC BY 4.0); built-in packs
 * prefer self-hosted Microsoft Fluent 3D artwork (MIT), then Noto. Both
 * fall back to the system glyph. Reduced motion skips the animated sources.
 *
 * A broken image is never one of the outcomes, which matters because these are
 * inline in message text: one failed request must not leave a hole in a
 * sentence.
 *
 * ── COST ────────────────────────────────────────────────────────────────────
 * Inline size is 128 px, not the 512 px sticker sheet: a 20 px emoji in a
 * sentence asked the CDN for a 512 px image, twenty times per message in a busy
 * chat. `loading="lazy"` and `decoding="async"` keep off-screen ones free, and
 * the animation only starts once the element is on screen (`IntersectionObserver`)
 * — a chat with 300 messages of emoji does not animate 300 GIF decodes at once.
 */

type Variant = "noto" | "fluent";

export function AnimatedEmoji({
  emoji,
  size,
  jumbo = false,
  variant = "noto",
  className = "",
  title,
}: {
  /** The unicode glyph, e.g. "🔥". */
  emoji: string;
  /** Rendered edge length in px. */
  size: number;
  /** Jumbo messages get the larger source so they stay crisp. */
  jumbo?: boolean;
  /** `fluent` prefers the 3D render; `noto` prefers the animation. */
  variant?: Variant;
  className?: string;
  title?: string;
}) {
  const src = jumbo ? JUMBO_EMOJI_WEBP : 128;
  const [failure, setFailure] = useState({ key: "", stage: 0 });
  const [visible, setVisible] = useState(false);
  const ref = useRef<HTMLSpanElement>(null);

  // Animate only what is on screen.
  useEffect(() => {
    const el = ref.current;
    if (!el || typeof IntersectionObserver === "undefined") {
      setVisible(true);
      return;
    }
    const io = new IntersectionObserver(
      (entries) => {
        if (entries.some((e) => e.isIntersecting)) {
          setVisible(true);
          io.disconnect();
        }
      },
      { rootMargin: "120px" }
    );
    io.observe(el);
    return () => io.disconnect();
  }, []);

  const still = usePrefersReducedMotion();
  const fluent = variant === "fluent" ? fluentEmojiUrl(emoji) : null;
  // Fluent art is a still and is safe for reduced-motion users. Noto sources
  // animate, so omit them when reduced motion is requested.
  const sources = [fluent, ...(!still ? [notoAnimatedWebp(emoji, src), notoStickerUrl(emoji)] : [])].filter((url): url is string => !!url);

  const sourceKey = `${emoji}:${variant}:${still}`;
  const stage = failure.key === sourceKey ? failure.stage : 0;

  if (stage >= sources.length) {
    return (
      <span
        ref={ref}
        role="img"
        aria-label={title || emoji}
        title={title}
        className={`inline-flex select-none items-center justify-center leading-none ${className}`}
        style={{ width: size, height: size, fontSize: size * 0.92 }}
      >
        {emoji}
      </span>
    );
  }

  return (
    <span
      ref={ref}
      data-emoji-depth={variant}
      className={`mc-emoji-depth inline-flex select-none items-center justify-center align-text-bottom ${className}`}
      style={{ width: size, height: size }}
    >
      {visible ? (
        // eslint-disable-next-line @next/next/no-img-element -- animated WebP/GIF; the optimizer cannot animate these back
        <img
          key={`${sources[stage]}-${size}`}
          src={sources[stage]}
          alt={title || emoji}
          title={title}
          width={size}
          height={size}
          loading="lazy"
          decoding="async"
          draggable={false}
          onError={() => setFailure({ key: sourceKey, stage: stage + 1 })}
          className="h-full w-full object-contain"
        />
      ) : (
        // Reserve the exact box so nothing jumps when the image lands.
        <span aria-hidden="true" style={{ width: size, height: size }} />
      )}
    </span>
  );
}

/**
 * The same thing for a `:shortcode:` custom emoji, which may point at a
 * user-uploaded GIF/WebP of unknown provenance or at one of the built-in packs.
 * Uploaded art is shown as-is (no Noto fallback behind it — the URL is the
 * user's), and a failure falls back to the pack's glyph.
 */
export function CustomEmojiImage({
  url,
  glyph,
  size,
  label,
  className = "",
}: {
  url: string;
  glyph?: string;
  size: number;
  label: string;
  className?: string;
}) {
  const [failed, setFailed] = useState(false);
  if (failed || !url) {
    return (
      <span
        role="img"
        aria-label={label}
        title={label}
        className={`inline-flex select-none items-center justify-center leading-none ${className}`}
        style={{ width: size, height: size, fontSize: size * 0.9 }}
      >
        {glyph || "✨"}
      </span>
    );
  }
  return (
    // eslint-disable-next-line @next/next/no-img-element -- user-uploaded animated art
    <img
      src={url}
      alt={label}
      title={label}
      width={size}
      height={size}
      loading="lazy"
      decoding="async"
      draggable={false}
      onError={() => setFailed(true)}
      className={`object-contain ${className}`}
      style={{ width: size, height: size }}
    />
  );
}
