/**
 * Free Telegram Premium + Discord Nitro Custom Emojis, Animated Emoji Status,
 * Jumbo Mode detection, Super Reaction & Interactive Tap Burst presets.
 *
 * Pure TypeScript — safe to import on both server and client.
 */

import { notoAnimatedWebp, notoStickerUrl } from "@/lib/sticker-packs";

export type CustomEmojiAnim =
  | "float"
  | "pulse"
  | "spin"
  | "sparkle"
  | "shake"
  | "glow";

export interface CustomEmojiDef {
  id?: string;
  shortcode: string;
  label: string;
  glyph: string;
  imageUrl?: string | null;
  /**
   * Which artwork family this item belongs to. `noto` animates (Google's
   * animated emoji, CC BY 4.0); `fluent` is Microsoft's glossy 3D render (MIT).
   * The owner's decision was "both": reactions stay animated Noto, the premium
   * packs are 3D Fluent — which is why this is per item rather than global.
   */
  family?: "noto" | "fluent";
  animated?: boolean;
  animStyle: CustomEmojiAnim;
  bgGradient: string;
  packId: string;
  packName?: string;
  packTitle: string;
  isBuiltin?: boolean;
}
export type CustomEmojiSpec = CustomEmojiDef;

export interface CustomEmojiPackDef {
  id: string;
  slug: string;
  name?: string;
  title: string;
  icon: string;
  cover?: string;
  coverUrl?: string | null;
  badge: string;
  kind: "emoji" | "sticker";
  isBuiltin?: boolean;
  isBuiltIn?: boolean;
  isSaved?: boolean;
  savedByMe?: boolean;
  creatorId?: string | null;
  items: CustomEmojiDef[];
}
export type CustomEmojiPackSpec = CustomEmojiPackDef;

/**
 * A built-in premium item.
 *
 * `imageUrl` is now what actually renders. Before this, every built-in item
 * carried a Noto GIF URL that the renderer ignored in favour of a hand-drawn SVG
 * badge — so the packs were "animated" in name only. The URL is the inline-sized
 * WebP (128 px) because these are drawn at ~20 px in text; the jumbo renderer
 * asks for its own size at paint time.
 *
 * `animStyle` is kept as metadata and used for ONE thing now: the entrance pop
 * on a fresh reaction. The looping wobble it used to drive is gone — a looping
 * CSS transform on top of a looping animation is what made the old packs look
 * like a bug.
 */
function builtinItem(
  packId: string,
  packTitle: string,
  shortcode: string,
  emoji: string,
  label: string,
  animStyle: CustomEmojiAnim = "pulse",
  bgGradient = "linear-gradient(135deg, #6366f1 0%, #ec4899 100%)",
  family: "noto" | "fluent" = "fluent"
): CustomEmojiDef {
  return {
    id: `builtin:${shortcode}`,
    shortcode,
    label,
    glyph: emoji,
    // Always the animation: `family` only decides which source the renderer
    // tries first, and the animation is the better fallback of the two.
    imageUrl: notoAnimatedWebp(emoji),
    family,
    animated: true,
    animStyle,
    bgGradient,
    packId,
    packName: packTitle,
    packTitle,
    isBuiltin: true,
  };
}

export const BUILTIN_PREMIUM_EMOJI_PACKS: readonly CustomEmojiPackDef[] = [
  {
    id: "builtin-nitro-animated",
    slug: "nitro-animated",
    name: "Nitro Animated",
    title: "Nitro Animated",
    icon: "⚡",
    cover: "⚡",
    badge: "NITRO FREE",
    kind: "emoji",
    isBuiltin: true,
    isBuiltIn: true,
    isSaved: true,
    savedByMe: true,
    items: [
      builtinItem("builtin-nitro-animated", "Nitro Animated", "nitro_fire", "🔥", "Nitro Fire", "pulse"),
      builtinItem("builtin-nitro-animated", "Nitro Animated", "nitro_boost", "🚀", "Nitro Boost", "float"),
      builtinItem("builtin-nitro-animated", "Nitro Animated", "nitro_party", "🥳", "Nitro Party", "sparkle"),
      builtinItem("builtin-nitro-animated", "Nitro Animated", "nitro_mindblown", "🤯", "Mind Blown", "shake"),
      builtinItem("builtin-nitro-animated", "Nitro Animated", "nitro_sparkles", "✨", "Hyper Sparkles", "sparkle"),
      builtinItem("builtin-nitro-animated", "Nitro Animated", "nitro_heart_fire", "❤️‍🔥", "Blazing Heart", "glow"),
      // 2.6 — this used to be a second 🚀, four rows under `nitro_boost`, so
      // the grid showed the same glyph twice with two names and "pick the
      // rocket" was a coin toss. A booster is an aura, not another launch.
      builtinItem("builtin-nitro-animated", "Nitro Animated", "nitro_rocket", "🛸", "Boost Aura", "glow"),
      builtinItem("builtin-nitro-animated", "Nitro Animated", "nitro_bolt", "⚡", "Volt Zap", "glow"),
      builtinItem("builtin-nitro-animated", "Nitro Animated", "nitro_skull", "💀", "Animated Skull", "shake"),
      builtinItem("builtin-nitro-animated", "Nitro Animated", "nitro_eyes", "👀", "Side Eyes", "float"),
      builtinItem("builtin-nitro-animated", "Nitro Animated", "nitro_100", "💯", "Keep It 100", "pulse"),
      builtinItem("builtin-nitro-animated", "Nitro Animated", "nitro_salute", "🫡", "Respect Salute", "float"),
      builtinItem("builtin-nitro-animated", "Nitro Animated", "nitro_melting", "🫠", "Melting Vibe", "float"),
      builtinItem("builtin-nitro-animated", "Nitro Animated", "nitro_starstruck", "🤩", "Starstruck", "sparkle"),
      builtinItem("builtin-nitro-animated", "Nitro Animated", "nitro_disco", "🪩", "Mirror Ball", "spin"),
      builtinItem("builtin-nitro-animated", "Nitro Animated", "nitro_sob", "😭", "Waterfall Sob", "shake"),
    ],
  },
  {
    id: "builtin-telegram-gems",
    slug: "telegram-gems",
    name: "Telegram 3D Gems",
    title: "Telegram 3D Gems",
    icon: "💎",
    cover: "💎",
    badge: "TG PREMIUM FREE",
    kind: "emoji",
    isBuiltin: true,
    isBuiltIn: true,
    isSaved: true,
    savedByMe: true,
    items: [
      builtinItem("builtin-telegram-gems", "Telegram 3D Gems", "tg_star", "🌟", "Premium Star", "sparkle"),
      builtinItem("builtin-telegram-gems", "Telegram 3D Gems", "tg_crown", "👑", "Royal Crown", "glow"),
      builtinItem("builtin-telegram-gems", "Telegram 3D Gems", "tg_diamond", "💎", "Crystal Gem", "sparkle"),
      builtinItem("builtin-telegram-gems", "Telegram 3D Gems", "tg_heart_pink", "💖", "Sparkle Heart", "pulse"),
      builtinItem("builtin-telegram-gems", "Telegram 3D Gems", "tg_ghost", "👻", "Boo Ghost", "float"),
      builtinItem("builtin-telegram-gems", "Telegram 3D Gems", "tg_alien", "👽", "Cosmic Alien", "float"),
      builtinItem("builtin-telegram-gems", "Telegram 3D Gems", "tg_robot", "🤖", "Cyber Bot", "pulse"),
      builtinItem("builtin-telegram-gems", "Telegram 3D Gems", "tg_unicorn", "🦄", "Neon Unicorn", "sparkle"),
      builtinItem("builtin-telegram-gems", "Telegram 3D Gems", "tg_magic", "🪄", "Magic Wand", "glow"),
      builtinItem("builtin-telegram-gems", "Telegram 3D Gems", "tg_trophy", "🏆", "Champion Cup", "glow"),
      builtinItem("builtin-telegram-gems", "Telegram 3D Gems", "tg_cool", "😎", "Shades On", "float"),
      builtinItem("builtin-telegram-gems", "Telegram 3D Gems", "tg_devil", "😈", "Mischief", "pulse"),
    ],
  },
  {
    id: "builtin-vibe-club",
    slug: "vibe-club",
    name: "Music & Arena Vibes",
    title: "Music & Arena Vibes",
    icon: "🎧",
    cover: "🎧",
    badge: "NITRO FREE",
    kind: "emoji",
    isBuiltin: true,
    isBuiltIn: true,
    isSaved: true,
    savedByMe: true,
    items: [
      builtinItem("builtin-vibe-club", "Music & Arena Vibes", "vibe_notes", "🎶", "Floating Notes", "float"),
      builtinItem("builtin-vibe-club", "Music & Arena Vibes", "vibe_dancer", "🕺", "Groove Dancer", "pulse"),
      builtinItem("builtin-vibe-club", "Music & Arena Vibes", "vibe_bullseye", "🎯", "Dead Center", "pulse"),
      builtinItem("builtin-vibe-club", "Music & Arena Vibes", "vibe_medal", "🥇", "First Place", "glow"),
      builtinItem("builtin-vibe-club", "Music & Arena Vibes", "vibe_coffee", "☕", "Late Night Brew", "float"),
      builtinItem("builtin-vibe-club", "Music & Arena Vibes", "vibe_rainbow", "🌈", "Prism Arc", "glow"),
      builtinItem("builtin-vibe-club", "Music & Arena Vibes", "vibe_boom", "💥", "Impact Boom", "shake"),
      builtinItem("builtin-vibe-club", "Music & Arena Vibes", "vibe_heart_hands", "🫶", "Heart Hands", "pulse"),
      builtinItem("builtin-vibe-club", "Music & Arena Vibes", "vibe_finger_heart", "🫰", "Finger Heart", "sparkle"),
      builtinItem("builtin-vibe-club", "Music & Arena Vibes", "vibe_cat", "🐱", "Bongo Cat", "shake"),
      builtinItem("builtin-vibe-club", "Music & Arena Vibes", "vibe_fox", "🦊", "Cozy Fox", "float"),
      builtinItem("builtin-vibe-club", "Music & Arena Vibes", "vibe_fireworks", "🎆", "Night Fireworks", "sparkle"),
    ],
  },
] as const;

/* ── Runtime Registry (merged built-in + user-fetched custom packs) ───────── */

let dynamicPacks: CustomEmojiPackDef[] = [];
let cachedAllPacks: CustomEmojiPackDef[] = [...BUILTIN_PREMIUM_EMOJI_PACKS];
const listeners = new Set<() => void>();

function rebuildMap(): Map<string, CustomEmojiDef> {
  const m = new Map<string, CustomEmojiDef>();
  for (const p of BUILTIN_PREMIUM_EMOJI_PACKS) {
    for (const item of p.items) {
      m.set(item.shortcode.toLowerCase(), item);
    }
  }
  for (const p of dynamicPacks) {
    for (const item of p.items) {
      m.set(item.shortcode.toLowerCase(), item);
    }
  }
  return m;
}

let shortcodeMap = rebuildMap();

export function setDynamicEmojiPacks(packs: CustomEmojiPackDef[]): void {
  dynamicPacks = packs;
  cachedAllPacks = [...BUILTIN_PREMIUM_EMOJI_PACKS, ...dynamicPacks];
  shortcodeMap = rebuildMap();
  for (const fn of listeners) fn();
}

export function getAllEmojiPacks(): CustomEmojiPackDef[] {
  return cachedAllPacks;
}

export function subscribeEmojiPacks(fn: () => void): () => void {
  listeners.add(fn);
  return () => {
    listeners.delete(fn);
  };
}

export function resolveCustomEmoji(raw: string | null | undefined): CustomEmojiDef | null {
  if (!raw) return null;
  const trimmed = raw.trim();
  const unwrapped =
    trimmed.startsWith(":") && trimmed.endsWith(":") && trimmed.length > 2
      ? trimmed.slice(1, -1)
      : trimmed;
  return shortcodeMap.get(unwrapped.toLowerCase()) ?? null;
}

export function searchCustomEmojis(query: string): CustomEmojiDef[] {
  const q = query.trim().toLowerCase().replace(/^:|:$/g, "");
  if (!q) return [];
  const out: CustomEmojiDef[] = [];
  for (const item of shortcodeMap.values()) {
    if (item.shortcode.toLowerCase().includes(q) || item.label.toLowerCase().includes(q)) {
      out.push(item);
    }
  }
  return out.slice(0, 60);
}

/* ── Inline `:shortcode:` Splitter & Jumbo Emoji Detector ─────────────────── */

const SHORTCODE_RE = /:([a-zA-Z0-9_]{2,32}):/g;

export type InlineEmojiSegment =
  | { kind: "text"; value: string }
  | { kind: "emoji"; raw: string; emoji: CustomEmojiDef };

export function splitCustomEmojis(text: string): InlineEmojiSegment[] {
  if (!text.includes(":")) return [{ kind: "text", value: text }];
  const out: InlineEmojiSegment[] = [];
  let last = 0;
  SHORTCODE_RE.lastIndex = 0;
  let m: RegExpExecArray | null;
  while ((m = SHORTCODE_RE.exec(text)) !== null) {
    const emoji = shortcodeMap.get(m[1]!.toLowerCase());
    if (!emoji) continue;
    if (m.index > last) {
      out.push({ kind: "text", value: text.slice(last, m.index) });
    }
    out.push({ kind: "emoji", raw: m[0]!, emoji });
    last = m.index + m[0]!.length;
  }
  if (out.length === 0) return [{ kind: "text", value: text }];
  if (last < text.length) out.push({ kind: "text", value: text.slice(last) });
  return out;
}

export type JumboToken = {
  kind: "unicode" | "custom";
  value: string;
  animatedUrl?: string;
};

const SINGLE_EMOJI_GRAPHEME_RE =
  /^(?:\p{Extended_Pictographic}(?:\uFE0F|\uFE0E)?(?:\p{Emoji_Modifier})?(?:\u200D\p{Extended_Pictographic}(?:\uFE0F|\uFE0E)?(?:\p{Emoji_Modifier})?)*)$/u;

export function parseJumboMessage(
  text: string
): { isJumbo: true; items: JumboToken[] } | { isJumbo: false; items: JumboToken[] } {
  const trimmed = text.trim();
  if (!trimmed || trimmed.length > 120) return { isJumbo: false, items: [] };

  const tokens: JumboToken[] = [];
  const parts = trimmed.split(/\s+/).filter(Boolean);
  if (parts.length === 0 || parts.length > 3) return { isJumbo: false, items: [] };

  const seg =
    typeof Intl !== "undefined" && "Segmenter" in Intl
      ? new Intl.Segmenter("en", { granularity: "grapheme" })
      : null;

  for (const part of parts) {
    let cursor = 0;
    while (cursor < part.length) {
      if (part[cursor] === ":") {
        const close = part.indexOf(":", cursor + 1);
        if (close > cursor + 2) {
          const code = part.slice(cursor + 1, close);
          const spec = shortcodeMap.get(code.toLowerCase());
          if (spec) {
            tokens.push({ kind: "custom", value: spec.shortcode });
            cursor = close + 1;
            continue;
          }
        }
        return { isJumbo: false, items: [] };
      }

      const nextColon = part.indexOf(":", cursor);
      const chunk = nextColon === -1 ? part.slice(cursor) : part.slice(cursor, nextColon);
      const graphemes = seg
        ? Array.from(seg.segment(chunk), (s) => s.segment)
        : Array.from(chunk);
      for (const g of graphemes) {
        if (!SINGLE_EMOJI_GRAPHEME_RE.test(g)) return { isJumbo: false, items: [] };
        tokens.push({
          kind: "unicode",
          value: g,
          animatedUrl: notoStickerUrl(g),
        });
      }
      cursor += chunk.length;
      if (tokens.length > 3) return { isJumbo: false, items: [] };
    }
  }

  return tokens.length >= 1 && tokens.length <= 3
    ? { isJumbo: true, items: tokens }
    : { isJumbo: false, items: [] };
}

/* ── Interactive Tap & Super Reaction Particle Presets ────────────────────── */

export type BurstPreset = {
  id: string;
  particles: string[];
  glowColor: string;
};

export function getBurstPreset(emojiOrCode: string): BurstPreset {
  const v = emojiOrCode.toLowerCase();
  if (v.includes("fire") || v === "🔥" || v === "❤️‍🔥" || v.includes("boom") || v === "💥") {
    return { id: "fire", particles: ["🔥", "✨", "🧡", "⚡"], glowColor: "rgba(249, 115, 22, 0.55)" };
  }
  if (v.includes("heart") || v === "❤️" || v === "💜" || v === "💖" || v === "😍" || v === "🥰" || v === "🫶") {
    return { id: "hearts", particles: ["💖", "💜", "✨", "💕"], glowColor: "rgba(236, 72, 153, 0.55)" };
  }
  if (v.includes("party") || v === "🎉" || v === "🥳" || v === "🎊" || v.includes("disco") || v === "🪩") {
    return { id: "confetti", particles: ["🎉", "🎊", "✨", "🪩", "🌟"], glowColor: "rgba(168, 85, 247, 0.55)" };
  }
  if (v.includes("skull") || v === "💀" || v === "👻" || v.includes("ghost")) {
    return { id: "spooky", particles: ["💀", "👻", "⚡", "💨"], glowColor: "rgba(148, 163, 184, 0.55)" };
  }
  if (v.includes("bolt") || v === "⚡" || v.includes("rocket") || v === "🚀") {
    return { id: "electric", particles: ["⚡", "🚀", "✨", "💫"], glowColor: "rgba(56, 189, 248, 0.55)" };
  }
  return { id: "stars", particles: ["✨", "🌟", "💫", "💎"], glowColor: "rgba(99, 102, 241, 0.5)" };
}
