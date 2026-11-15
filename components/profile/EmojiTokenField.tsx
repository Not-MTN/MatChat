"use client";

import React from "react";
import { useT } from "@/lib/i18n";
import { AnimatedEmoji } from "@/components/chat/AnimatedEmoji";
import { CustomEmojiInline, useCustomEmojiPacks } from "@/components/chat/CustomEmoji";
import { resolveCustomEmoji } from "@/lib/premium-emojis";

/**
 * A field for "an emoji, or the code of a custom one".
 *
 * The profile editor used to offer this as a bare text box whose placeholder
 * was a raw `:nitro_boost:` — so the first thing you saw under "Emoji status"
 * was a code, and whatever you typed stayed a code: nothing told you whether
 * `:nitro_fier:` was a real emoji or a typo until you saved and looked at your
 * profile. This shows what the value actually IS, as you type:
 *
 *   • a custom emoji code that exists  → its artwork, and its name underneath;
 *   • a normal emoji                   → that emoji, animated like everywhere else;
 *   • a code that matches nothing      → a plain "no emoji with this code" note.
 *
 * The value is still the same string the API takes; only the presentation changed.
 */
export function EmojiTokenField({
  value,
  onChange,
  maxLength,
  ariaLabel,
  className = "",
}: {
  value: string;
  onChange: (next: string) => void;
  maxLength: number;
  ariaLabel: string;
  className?: string;
}) {
  const t = useT();
  // Subscribes to the pack registry: a code typed before the user's own packs
  // have loaded resolves as soon as they arrive.
  useCustomEmojiPacks();

  const trimmed = value.trim();
  const looksLikeCode = /^:[^:\s]*:?$/.test(trimmed) && trimmed.length > 1;
  const custom = trimmed ? resolveCustomEmoji(trimmed) : null;
  const unknownCode = looksLikeCode && !custom && /^:[^:\s]+:$/.test(trimmed);

  return (
    <div className={`min-w-0 ${className}`} data-emoji-token-field="">
      <div className="flex h-9 items-center gap-2 rounded-[var(--radius-sm)] border border-line bg-panel ps-2 pe-1 focus-within:border-accent">
        <span
          className="flex h-6 w-6 shrink-0 items-center justify-center text-fog"
          aria-hidden="true"
          data-emoji-token-preview={custom ? "custom" : trimmed && !looksLikeCode ? "emoji" : "empty"}
        >
          {custom ? (
            <CustomEmojiInline shortcode={custom.shortcode} size={20} />
          ) : trimmed && !looksLikeCode ? (
            <AnimatedEmoji emoji={trimmed} size={20} />
          ) : (
            <SmileGlyph />
          )}
        </span>
        <input
          value={value}
          onChange={(e) => onChange(e.target.value.slice(0, maxLength))}
          placeholder={t("Emoji or :code:")}
          aria-label={ariaLabel}
          aria-invalid={unknownCode || undefined}
          autoComplete="off"
          spellCheck={false}
          className="h-full min-w-0 flex-1 bg-transparent text-xs text-ink placeholder:text-fog focus:outline-none"
        />
      </div>
      {custom ? (
        <p className="mt-1 truncate text-[11px] text-fog">{custom.label}</p>
      ) : unknownCode ? (
        <p className="mt-1 text-[11px] text-danger" role="status">
          {t("No emoji with this code")}
        </p>
      ) : null}
    </div>
  );
}

function SmileGlyph() {
  return (
    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
      <circle cx="12" cy="12" r="9" />
      <path d="M8.5 14.5a4.5 4.5 0 0 0 7 0M9 9.5h.01M15 9.5h.01" />
    </svg>
  );
}
