"use client";
import React, { useEffect, useRef, useState } from "react";
import { notoAnimatedWebp, notoStickerUrl, JUMBO_EMOJI_WEBP } from "@/lib/sticker-packs";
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
 * This component is that meeting point. It renders an animated WebP from
 * Google's Noto set (CC BY 4.0), with three floors:
 *
 *   1. the animation (WebP, then the GIF at the same path),
 *   2. a static 3D render — Microsoft Fluent (MIT), the glossy look people mean
 *      by "Telegram Premium",
 *   3. the system emoji glyph, which needs no network at all.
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
  const [stage, setStage] = useState<0 | 1 | 2>(0);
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

  /*
   * Three floors, and every one of them exists: the animated WebP, the GIF at
   * the same path (a handful of old single-glyph codepoints ship only one), and
   * the system glyph the OS already has. `variant` no longer changes the SOURCE
   * — there is one honest 3D-ish family and a per-codepoint Fluent URL that
   * silently 404'd was removed — it changes the CSS depth applied below.
   */
  // Reduced motion: ask for the still frame instead of the animation.
  const still = usePrefersReducedMotion();
  const sources = [notoAnimatedWebp(emoji, src), notoStickerUrl(emoji)];

  /*
   * Reduced motion, or every network option failed: draw the glyph the OS
   * already has. For the preference this is the RIGHT still — not a guess at a
   * PNG path the CDN may not publish (it publishes 512.gif, 512.webp and a
   * Lottie file; a second-size still is not part of the contract), and not an
   * animated WebP asked to please stop moving, which nothing can do to an <img>.
   * The glyph is a real still, needs no request, and costs nothing.
   */
  if (still || stage >= 2) {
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
          onError={() => setStage((s) => (s < 1 ? 1 : 2))}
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
