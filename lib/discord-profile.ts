/**
 * Shared Discord-style profile types, presets, avatar decorations, badges,
 * presence resolution, Nitro-style two-tone card theme helpers, and the 26
 * extended profile customization primitives.
 *
 * Pure TypeScript — safe to import in both server query modules and client
 * components.
 */

import type React from "react";
import { z } from "zod";
import { musicTrackSchema, type MusicTrack } from "@/lib/music/track-schema";

export const PRESENCE_MODES = ["online", "idle", "dnd", "invisible"] as const;
export type PresenceMode = (typeof PRESENCE_MODES)[number];

export type ResolvedPresence = "online" | "idle" | "dnd" | "offline";

export function normalizePresenceMode(raw: string | null | undefined): PresenceMode {
  if (raw === "idle" || raw === "dnd" || raw === "invisible") return raw;
  return "online";
}

export const PRESENCE_META: Record<
  PresenceMode,
  { label: string; description: string; color: string }
> = {
  online: {
    label: "Online",
    description: "Show everyone you are active",
    color: "#23a55a",
  },
  idle: {
    label: "Idle",
    description: "Away from keyboard",
    color: "#f0b232",
  },
  dnd: {
    label: "Do Not Disturb",
    description: "Let people know you are busy",
    color: "#f23f43",
  },
  invisible: {
    label: "Invisible",
    description: "You will appear offline to everyone else",
    color: "#80848e",
  },
};

export const AVATAR_DECORATION_IDS = [
  "aurora",
  "cyberpunk",
  "sakura",
  "solar-flare",
  "emerald-vine",
  "royal-crown",
  "prism-halo",
  "void-rift",
  "starlight",
] as const;
export type AvatarDecorationId = (typeof AVATAR_DECORATION_IDS)[number];

export function isAvatarDecorationId(value: unknown): value is AvatarDecorationId {
  return typeof value === "string" && (AVATAR_DECORATION_IDS as readonly string[]).includes(value);
}

export interface AvatarDecorationSpec {
  id: AvatarDecorationId;
  label: string;
  subtitle: string;
  gradient: string;
  glow: string;
  accent: string;
  animType: "spin" | "pulse";
}

export const AVATAR_DECORATIONS: readonly AvatarDecorationSpec[] = [
  {
    id: "aurora",
    label: "Aurora Borealis",
    subtitle: "Iridescent northern lights",
    gradient: "conic-gradient(from 0deg, #22d3ee, #10b981, #8b5cf6, #ec4899, #22d3ee)",
    glow: "0 0 14px rgba(34, 211, 238, 0.55)",
    accent: "#22d3ee",
    animType: "spin",
  },
  {
    id: "cyberpunk",
    label: "Cyber Glitch",
    subtitle: "Neon magenta & cyan circuit",
    gradient: "conic-gradient(from 45deg, #ff007f, #00f0ff, #ffe600, #ff007f)",
    glow: "0 0 14px rgba(255, 0, 127, 0.55)",
    accent: "#00f0ff",
    animType: "spin",
  },
  {
    id: "sakura",
    label: "Sakura Bloom",
    subtitle: "Soft blossom & rose gold",
    gradient: "conic-gradient(from 90deg, #fda4af, #f472b6, #fde68a, #fb7185, #fda4af)",
    glow: "0 0 14px rgba(244, 114, 182, 0.5)",
    accent: "#f472b6",
    animType: "pulse",
  },
  {
    id: "solar-flare",
    label: "Solar Flare",
    subtitle: "Molten amber & crimson corona",
    gradient: "conic-gradient(from 135deg, #facc15, #f97316, #ef4444, #f59e0b, #facc15)",
    glow: "0 0 15px rgba(249, 115, 22, 0.6)",
    accent: "#f97316",
    animType: "pulse",
  },
  {
    id: "emerald-vine",
    label: "Forest Spirit",
    subtitle: "Living emerald & jade aura",
    gradient: "conic-gradient(from 180deg, #34d399, #10b981, #a3e635, #059669, #34d399)",
    glow: "0 0 14px rgba(16, 185, 129, 0.55)",
    accent: "#34d399",
    animType: "pulse",
  },
  {
    id: "royal-crown",
    label: "Royal Sovereign",
    subtitle: "Imperial gold & amethyst crest",
    gradient: "conic-gradient(from 210deg, #fde047, #eab308, #a855f7, #f59e0b, #fde047)",
    glow: "0 0 15px rgba(234, 179, 8, 0.55)",
    accent: "#fde047",
    animType: "spin",
  },
  {
    id: "prism-halo",
    label: "Prismatic Nitro",
    subtitle: "Full-spectrum holographic ring",
    gradient: "conic-gradient(from 0deg, #5865f2, #eb459e, #fee75c, #57f287, #00b0f4, #5865f2)",
    glow: "0 0 15px rgba(88, 101, 242, 0.6)",
    accent: "#eb459e",
    animType: "spin",
  },
  {
    id: "void-rift",
    label: "Void Singularity",
    subtitle: "Deep cosmos & obsidian horizon",
    gradient: "conic-gradient(from 270deg, #312e81, #6366f1, #c084fc, #1e1b4b, #312e81)",
    glow: "0 0 15px rgba(99, 102, 241, 0.6)",
    accent: "#818cf8",
    animType: "spin",
  },
  {
    id: "starlight",
    label: "Starlight Orbit",
    subtitle: "Celestial silver & ice-blue",
    gradient: "conic-gradient(from 315deg, #f8fafc, #38bdf8, #e2e8f0, #818cf8, #f8fafc)",
    glow: "0 0 14px rgba(56, 189, 248, 0.55)",
    accent: "#e2e8f0",
    animType: "pulse",
  },
] as const;

export function getAvatarDecoration(id: string | null | undefined): AvatarDecorationSpec | null {
  if (!id) return null;
  return AVATAR_DECORATIONS.find((d) => d.id === id) ?? null;
}

export const PROFILE_BADGE_IDS = [
  "early_pioneer",
  "channel_creator",
  "music_lover",
  "game_contender",
  "game_champion",
  "nitro_styled",
] as const;
export type ProfileBadgeId = (typeof PROFILE_BADGE_IDS)[number];

export interface ProfileBadgeSpec {
  id: ProfileBadgeId;
  label: string;
  description: string;
  color: string;
  bg: string;
}

export const PROFILE_BADGES: Record<ProfileBadgeId, ProfileBadgeSpec> = {
  early_pioneer: {
    id: "early_pioneer",
    label: "MatChat Member",
    description: "Verified member of MatChat",
    color: "#5865f2",
    bg: "rgba(88, 101, 242, 0.18)",
  },
  channel_creator: {
    id: "channel_creator",
    label: "Channel Creator",
    description: "Publishes a personal channel on MatChat",
    color: "#22d3ee",
    bg: "rgba(34, 211, 238, 0.18)",
  },
  music_lover: {
    id: "music_lover",
    label: "Live DJ & Music",
    description: "Streams music rooms on MatChat Music",
    color: "#1db954",
    bg: "rgba(29, 185, 84, 0.18)",
  },
  game_contender: {
    id: "game_contender",
    label: "Game Contender",
    description: "Competes in MatChat multiplayer games",
    color: "#f59e0b",
    bg: "rgba(245, 158, 11, 0.18)",
  },
  game_champion: {
    id: "game_champion",
    label: "Arena Champion",
    description: "Won 3 or more multiplayer matches",
    color: "#eab308",
    bg: "rgba(234, 179, 8, 0.22)",
  },
  nitro_styled: {
    id: "nitro_styled",
    label: "Custom Profile Theme",
    description: "Personalized banner, Nitro theme, or avatar decoration",
    color: "#eb459e",
    bg: "rgba(235, 69, 158, 0.2)",
  },
};

export interface ProfileActivity {
  type: "listening" | "playing";
  title: string;
  subtitle?: string | null;
  detail?: string | null;
  imageUrl?: string | null;
  startedAt?: string | null;
  gameId?: string | null;
  track?: MusicTrack | null;
  positionMs?: number | null;
  updatedAt?: string | null;
}

export interface ProfilePinnedPlaylist {
  id: string;
  title: string;
  description: string | null;
  songCount: number;
  coverUrl: string | null;
}

export interface ProfileGameBreakdown {
  kind: string;
  title: string;
  played: number;
  wins: number;
  losses: number;
  draws: number;
}

export interface ProfileGameStats {
  played: number;
  wins: number;
  losses: number;
  draws: number;
  winRate: number;
  eloRating: number;
  tier: "Unranked" | "Bronze" | "Silver" | "Gold" | "Diamond" | "Grandmaster";
  byGame: ProfileGameBreakdown[];
}

export interface MutualGroupSummary {
  id: string;
  name: string;
  type: "group" | "channel";
  image: string | null;
  memberCount: number;
}

export interface MutualContactSummary {
  id: string;
  username: string;
  name: string | null;
  displayName: string | null;
  image: string | null;
  avatarDecoration?: string | null;
  presence: ResolvedPresence;
  isOnline: boolean;
}

/* ── Extended 26-Feature Profile Customization Primitives ─────────────────── */

export const BANNER_PATTERN_IDS = ["none", "dots", "grid", "noise", "topography", "diagonal"] as const;
export type BannerPatternId = (typeof BANNER_PATTERN_IDS)[number];

export const BANNER_PATTERNS: readonly { id: BannerPatternId; label: string }[] = [
  { id: "none", label: "None" },
  { id: "dots", label: "Polka Dots" },
  { id: "grid", label: "Blueprint" },
  { id: "noise", label: "Film Grain" },
  { id: "topography", label: "Contours" },
  { id: "diagonal", label: "Slash" },
] as const;

export const BANNER_GRADIENT_PRESETS = [
  { id: "sunset-glow", label: "Sunset Glow", css: "linear-gradient(135deg, #f97316 0%, #ec4899 52%, #6366f1 100%)" },
  { id: "northern-mist", label: "Northern Mist", css: "linear-gradient(135deg, #06b6d4 0%, #10b981 50%, #1e1b4b 100%)" },
  { id: "velvet-noir", label: "Velvet Noir", css: "linear-gradient(135deg, #312e81 0%, #701a75 55%, #09090b 100%)" },
  { id: "peach-sorbet", label: "Peach Sorbet", css: "linear-gradient(135deg, #fb7185 0%, #fdba74 55%, #fef08a 100%)" },
  { id: "cyber-matrix", label: "Cyber Matrix", css: "linear-gradient(135deg, #052e16 0%, #10b981 50%, #0ea5e9 100%)" },
  { id: "cosmic-berry", label: "Cosmic Berry", css: "linear-gradient(135deg, #5865f2 0%, #a855f7 50%, #eb459e 100%)" },
] as const;

export const NAME_FONT_IDS = ["default", "sans", "serif", "mono", "display", "rounded", "script"] as const;
export type NameFontId = (typeof NAME_FONT_IDS)[number];

export const NAME_FONT_FAMILIES: Record<NameFontId, string> = {
  default: "inherit",
  sans: "inherit",
  serif: "Georgia, Cambria, 'Times New Roman', serif",
  mono: "ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace",
  display: "'Trebuchet MS', 'Arial Black', Impact, sans-serif",
  rounded: "ui-rounded, 'SF Pro Rounded', 'Quicksand', system-ui, sans-serif",
  script: "'Brush Script MT', 'Segoe Script', 'Snell Roundhand', cursive",
};

export const NAME_FONTS: readonly { id: NameFontId; label: string; family: string }[] = [
  { id: "sans", label: "Clean Sans", family: NAME_FONT_FAMILIES.sans },
  { id: "serif", label: "Editorial", family: NAME_FONT_FAMILIES.serif },
  { id: "mono", label: "JetBrains Mono", family: NAME_FONT_FAMILIES.mono },
  { id: "display", label: "Bold Impact", family: NAME_FONT_FAMILIES.display },
  { id: "rounded", label: "Soft Rounded", family: NAME_FONT_FAMILIES.rounded },
  { id: "script", label: "Calligraphy", family: NAME_FONT_FAMILIES.script },
] as const;

export const NAME_GRADIENT_PRESETS = [
  { id: "aurora", label: "Aurora", css: "linear-gradient(90deg, #22d3ee 0%, #a855f7 55%, #ec4899 100%)" },
  { id: "gold", label: "Imperial Gold", css: "linear-gradient(90deg, #fde047 0%, #f97316 55%, #fde047 100%)" },
  { id: "cyber", label: "Cyber Neon", css: "linear-gradient(90deg, #00f0ff 0%, #ff007f 100%)" },
  { id: "emerald", label: "Jade Mint", css: "linear-gradient(90deg, #34d399 0%, #38bdf8 100%)" },
  { id: "sakura", label: "Sakura Rose", css: "linear-gradient(90deg, #fda4af 0%, #f472b6 50%, #c084fc 100%)" },
] as const;

export const NAME_EFFECTS = ["none", "gradient", "glow", "shimmer"] as const;
export type NameEffectId = (typeof NAME_EFFECTS)[number];

export const CARD_RADIUS_IDS = ["sharp", "default", "soft"] as const;
export type CardRadiusPreset = (typeof CARD_RADIUS_IDS)[number];
export type CardRoundnessId = CardRadiusPreset;

export const CARD_RADIUS_PRESETS: readonly { id: CardRadiusPreset; label: string }[] = [
  { id: "sharp", label: "Sharp" },
  { id: "default", label: "Balanced" },
  { id: "soft", label: "Pillow" },
] as const;

export const CARD_GLOWS = ["none", "soft", "neon"] as const;
export type CardGlowId = (typeof CARD_GLOWS)[number];

export const BANNER_BLENDS = ["crisp", "smooth", "deep"] as const;
export type BannerBlendId = (typeof BANNER_BLENDS)[number];

export const PROFILE_EFFECT_IDS = ["none", "sakura", "rain", "starlight", "scanlines", "crt", "aurora"] as const;
export type ProfileEffectId = (typeof PROFILE_EFFECT_IDS)[number];

export const PROFILE_EFFECTS: readonly { id: ProfileEffectId; icon: string; label: string }[] = [
  { id: "none", icon: "✨", label: "None" },
  { id: "sakura", icon: "🌸", label: "Sakura Petals" },
  { id: "rain", icon: "🌧️", label: "Neon Rain" },
  { id: "starlight", icon: "🌟", label: "Starlight" },
  { id: "crt", icon: "📺", label: "CRT Scanlines" },
  { id: "aurora", icon: "🌌", label: "Northern Lights" },
] as const;

export const AVATAR_SHAPE_IDS = ["circle", "squircle", "hexagon", "diamond"] as const;
export type AvatarShapeId = (typeof AVATAR_SHAPE_IDS)[number];
export type AvatarShape = AvatarShapeId;

export const AVATAR_SHAPES: readonly { id: AvatarShapeId; label: string }[] = [
  { id: "circle", label: "Circle" },
  { id: "squircle", label: "Squircle" },
  { id: "hexagon", label: "Hexagon" },
  { id: "diamond", label: "Diamond" },
] as const;

export const STATUS_BUBBLE_IDS = ["classic", "speech", "glass", "pixel", "neon", "minimal"] as const;
export type StatusBubbleStyle = (typeof STATUS_BUBBLE_IDS)[number];
export type BubbleStyleId = StatusBubbleStyle;

export const STATUS_BUBBLE_STYLES: readonly { id: StatusBubbleStyle; label: string }[] = [
  { id: "classic", label: "Thought Cloud" },
  { id: "speech", label: "Comic Speech" },
  { id: "glass", label: "Frosted Glass" },
  { id: "pixel", label: "8-Bit Pixel" },
  { id: "neon", label: "Neon Pill" },
] as const;

export const NAMEPLATE_STYLE_IDS = ["none", "gradient", "dots", "aurora", "cyber"] as const;
export type NameplateStyleId = (typeof NAMEPLATE_STYLE_IDS)[number];

export const NAMEPLATE_STYLES: readonly { id: NameplateStyleId; label: string }[] = [
  { id: "none", label: "None" },
  { id: "gradient", label: "Theme Fade" },
  { id: "aurora", label: "Aurora Strip" },
  { id: "cyber", label: "Cyber Neon" },
  { id: "dots", label: "Halftone" },
] as const;

export const POPOUT_SECTIONS = [
  "showcase",
  "bio",
  "details",
  "music",
  "activity",
  "trophies",
  "mutuals",
  "guestbook",
] as const;
export type PopoutSectionId = (typeof POPOUT_SECTIONS)[number];
export const DEFAULT_POPOUT_SECTIONS: readonly PopoutSectionId[] = POPOUT_SECTIONS;

export const SECTION_VISIBILITY_SCOPES = ["everyone", "contacts"] as const;
export type SectionVisibilityScope = (typeof SECTION_VISIBILITY_SCOPES)[number];

const HEX_COLOR = /^#[0-9a-fA-F]{6}$/;

export function isValidHexColor(value: string | null | undefined): value is string {
  return typeof value === "string" && HEX_COLOR.test(value);
}

const safeHttpUrl = z
  .string()
  .trim()
  .max(2000)
  .refine((u) => {
    if (!u) return true;
    if (u.startsWith("/") && !u.startsWith("//")) return true;
    try {
      const parsed = new URL(u);
      return parsed.protocol === "https:" || parsed.protocol === "http:";
    } catch {
      return false;
    }
  }, "Must be a valid http(s) URL");

export const showcaseItemSchema = z.object({
  kind: z.enum(["song", "game", "badge", "playlist"]),
  id: z.string().trim().min(1).max(80),
  title: z.string().trim().max(120).optional(),
  subtitle: z.string().trim().max(120).nullable().optional(),
  artworkUrl: safeHttpUrl.optional(),
  imageUrl: safeHttpUrl.nullable().optional(),
  track: musicTrackSchema.optional(),
});
export type ProfileShowcaseItem = z.infer<typeof showcaseItemSchema>;

export const savedLookSchema = z.object({
  id: z.string().trim().min(1).max(40),
  name: z.string().trim().min(1).max(32),
  image: safeHttpUrl.nullable().optional(),
  bannerImage: safeHttpUrl.nullable().optional(),
  bannerColor: z.string().regex(HEX_COLOR).nullable().optional(),
  bannerPattern: z.enum(BANNER_PATTERN_IDS).optional(),
  bannerGradient: z.string().trim().max(200).nullable().optional(),
  bannerGradientPreset: z.string().trim().max(60).nullable().optional(),
  themePrimary: z.string().regex(HEX_COLOR).nullable().optional(),
  themeAccent: z.string().regex(HEX_COLOR).nullable().optional(),
  avatarDecoration: z.union([z.enum(AVATAR_DECORATION_IDS), z.literal(""), z.null()]).optional(),
  avatarShape: z.enum(AVATAR_SHAPE_IDS).optional(),
  profileEffect: z.enum(PROFILE_EFFECT_IDS).optional(),
  nameFont: z.enum(NAME_FONT_IDS).optional(),
  nameGradient: z.string().trim().max(200).nullable().optional(),
  nameplateStyle: z.enum(NAMEPLATE_STYLE_IDS).optional(),
  emojiStatus: z.string().trim().max(48).nullable().optional(),
  status: z.string().trim().max(80).nullable().optional(),
  statusEmoji: z.string().trim().max(32).nullable().optional(),
});
export type SavedProfileLook = z.infer<typeof savedLookSchema>;

export const socialLinkSchema = z.object({
  platform: z.string().trim().max(32).default("website"),
  label: z.string().trim().min(1).max(40),
  url: z
    .string()
    .trim()
    .min(1)
    .max(300)
    .refine((u) => {
      try {
        const parsed = new URL(u.startsWith("http") ? u : `https://${u}`);
        return parsed.protocol === "https:" || parsed.protocol === "http:";
      } catch {
        return false;
      }
    }, "Invalid social URL"),
  icon: z.string().trim().max(24).optional(),
});
export type ProfileSocialLink = z.infer<typeof socialLinkSchema>;

export const lyricQuoteSchema = z.object({
  line: z.string().trim().min(1).max(220),
  trackId: z.string().trim().max(120).default("lyric"),
  provider: z.enum(["itunes", "archive", "jamendo", "matchat"]).default("matchat"),
  title: z.string().trim().max(160).default("Song"),
  artist: z.string().trim().max(160).default("Artist"),
  artworkUrl: safeHttpUrl.nullable().optional(),
  audioUrl: safeHttpUrl.nullable().optional(),
  timestampMs: z.number().int().min(0).max(3_600_000).default(0),
  track: musicTrackSchema.optional(),
});
export type ProfilePinnedLyric = z.infer<typeof lyricQuoteSchema>;

export const storyHighlightSchema = z.object({
  id: z.string().trim().min(1).max(64),
  title: z.string().trim().min(1).max(32),
  emoji: z.string().trim().max(16).optional(),
  coverEmoji: z.string().trim().max(16).optional(),
  kind: z.enum(["text", "photo", "music"]).optional(),
  caption: z.string().trim().max(280).nullable().optional(),
  mediaUrl: safeHttpUrl.nullable().optional(),
  bgGradient: z.string().trim().max(160).nullable().optional(),
  musicTrack: musicTrackSchema.nullable().optional(),
  createdAt: z.string().trim().max(64).optional(),
});
export type ProfileStoryHighlight = z.infer<typeof storyHighlightSchema>;

export const profileStyleSchema = z.object({
  // 1. Gradient & pattern banners
  bannerPattern: z.enum(BANNER_PATTERN_IDS).optional(),
  bannerGradient: z.string().trim().max(200).nullable().optional(),
  bannerGradientPreset: z.string().trim().max(60).nullable().optional(),
  // 2. Name styling
  nameFont: z.enum(NAME_FONT_IDS).optional(),
  nameEffect: z.enum(NAME_EFFECTS).optional(),
  nameGradient: z.string().trim().max(200).nullable().optional(),
  nameGlow: z.boolean().optional(),
  nameColor: z.string().regex(HEX_COLOR).nullable().optional(),
  nameSecondaryColor: z.string().regex(HEX_COLOR).nullable().optional(),
  // 3. Card style
  cardRadius: z.enum(CARD_RADIUS_IDS).optional(),
  cardRoundness: z.enum(CARD_RADIUS_IDS).optional(),
  cardGlow: z.union([z.boolean(), z.enum(CARD_GLOWS)]).optional(),
  cardBlend: z.boolean().optional(),
  bannerBlend: z.enum(BANNER_BLENDS).optional(),
  // 5. Animated decoration rings
  animateDecoration: z.boolean().optional(),
  // 6. Reorder or hide popout sections
  sectionOrder: z.array(z.enum(POPOUT_SECTIONS)).max(12).optional(),
  hiddenSections: z.array(z.enum(POPOUT_SECTIONS)).max(12).optional(),
  // 7. Richer custom status colour chip
  statusColor: z.string().regex(HEX_COLOR).nullable().optional(),
  // 8. Extended Showcase
  showcase: z.array(showcaseItemSchema).max(6).optional(),
  showcaseItems: z.array(showcaseItemSchema).max(6).optional(),
  // 9 & 24. Anthem hover preview + chorus start offset
  anthemHoverPreview: z.boolean().optional(),
  anthemStartMs: z.number().int().min(0).max(3_600_000).optional(),
  // 11. Profile effects
  profileEffect: z.enum(PROFILE_EFFECT_IDS).optional(),
  // 12. Avatar shapes
  avatarShape: z.enum(AVATAR_SHAPE_IDS).optional(),
  // 13. Saved "Looks" (outfit slots)
  savedLooks: z.array(savedLookSchema).max(4).optional(),
  // 14. Thought-bubble styles
  statusBubbleStyle: z.enum(STATUS_BUBBLE_IDS).optional(),
  bubbleStyle: z.enum(STATUS_BUBBLE_IDS).optional(),
  // 16. Member-list nameplates
  nameplateStyle: z.enum(NAMEPLATE_STYLE_IDS).optional(),
  // 17. Per-section privacy tiers
  sectionVisibility: z
    .object({
      activity: z.enum(SECTION_VISIBILITY_SCOPES).optional(),
      status: z.enum(SECTION_VISIBILITY_SCOPES).optional(),
      mutuals: z.enum(SECTION_VISIBILITY_SCOPES).optional(),
      localTime: z.enum(SECTION_VISIBILITY_SCOPES).optional(),
    })
    .optional(),
  // 18. Voice intro / pronunciation pill
  voiceIntroLabel: z.string().trim().max(48).nullable().optional(),
  voiceIntroUrl: safeHttpUrl.nullable().optional(),
  // 19. Local time & quiet-hours badge
  timeZone: z.string().trim().max(64).nullable().optional(),
  showLocalTime: z.boolean().optional(),
  // 20. Social chips
  socialLinks: z.array(socialLinkSchema).max(6).optional(),
  // 22. Pinned lyric quote
  lyricQuote: lyricQuoteSchema.nullable().optional(),
  pinnedLyric: lyricQuoteSchema.nullable().optional(),
  // 23. Story highlights
  storyHighlights: z.array(storyHighlightSchema).max(8).optional(),
  // 25. Blend & Challenge interactive buttons
  allowBlendButton: z.boolean().optional(),
  allowChallengeButton: z.boolean().optional(),
  // 26. Profile guestbook / vibe reactions
  guestbookEnabled: z.boolean().optional(),
});

export type ProfileStyleConfig = z.infer<typeof profileStyleSchema>;
export type ProfileStyle = ProfileStyleConfig;

export function parseProfileStyle(raw: unknown): ProfileStyleConfig {
  if (!raw || typeof raw !== "object") return {};
  const parsed = profileStyleSchema.safeParse(raw);
  if (parsed.success) return parsed.data;
  return {};
}

export interface ProfileGuestbookEntry {
  id: string;
  authorId: string;
  authorName: string;
  authorUsername: string;
  authorImage: string | null;
  kind: "reaction" | "note" | "doodle";
  reaction: string | null;
  vibeEmoji?: string | null;
  message: string | null;
  doodleSvg?: string | null;
  doodleStrokes: Array<{ color: string; points: [number, number][] }> | null;
  createdAt: string;
}

export interface GroupMemberProfileOverride {
  chatId: string;
  userId: string;
  nickname: string | null;
  avatarUrl: string | null;
  bannerUrl: string | null;
  bannerColor: string | null;
  bio: string | null;
}

/* ── Theme Presets & Status Expiry ────────────────────────────────────────── */

export const PROFILE_THEME_PRESETS: readonly {
  id: string;
  label: string;
  primary: string;
  accent: string;
  banner: string;
}[] = [
  { id: "blurple", label: "Midnight Blurple", primary: "#1e1f38", accent: "#5865f2", banner: "#5865f2" },
  { id: "cyber", label: "Cyber Sunset", primary: "#2a1233", accent: "#eb459e", banner: "#db2777" },
  { id: "emerald", label: "Emerald Depths", primary: "#0d2922", accent: "#10b981", banner: "#059669" },
  { id: "crimson", label: "Obsidian Crimson", primary: "#291218", accent: "#ef4444", banner: "#dc2626" },
  { id: "aurora", label: "Arctic Aurora", primary: "#0f2438", accent: "#06b6d4", banner: "#0284c7" },
  { id: "royal", label: "Royal Amethyst", primary: "#211538", accent: "#a855f7", banner: "#7c3aed" },
  { id: "solar", label: "Solar Gold", primary: "#2b2010", accent: "#f59e0b", banner: "#d97706" },
  { id: "slate", label: "Graphite Steel", primary: "#18191c", accent: "#4f545c", banner: "#2b2d31" },
] as const;

export type StatusExpiryPreset = "never" | "30m" | "1h" | "4h" | "today";

export const STATUS_EXPIRY_OPTIONS: readonly { id: StatusExpiryPreset; label: string }[] = [
  { id: "never", label: "Don't clear" },
  { id: "today", label: "Today" },
  { id: "4h", label: "4 hours" },
  { id: "1h", label: "1 hour" },
  { id: "30m", label: "30 minutes" },
] as const;

export function computeStatusExpiryIso(preset: StatusExpiryPreset, now = new Date()): string | null {
  if (preset === "never") return null;
  if (preset === "30m") return new Date(now.getTime() + 30 * 60 * 1000).toISOString();
  if (preset === "1h") return new Date(now.getTime() + 60 * 60 * 1000).toISOString();
  if (preset === "4h") return new Date(now.getTime() + 4 * 60 * 60 * 1000).toISOString();
  const endOfDay = new Date(now);
  endOfDay.setHours(23, 59, 59, 999);
  return endOfDay.toISOString();
}

export function isStatusActive(expiresAt: Date | string | null | undefined, nowMs = Date.now()): boolean {
  if (!expiresAt) return true;
  const ts = expiresAt instanceof Date ? expiresAt.getTime() : new Date(expiresAt).getTime();
  if (Number.isNaN(ts)) return true;
  return ts > nowMs;
}

export function formatStatusUntilLabel(expiresAt: string | null | undefined): string | null {
  if (!expiresAt) return null;
  const d = new Date(expiresAt);
  if (Number.isNaN(d.getTime()) || d.getTime() <= Date.now()) return null;
  const diffMin = Math.round((d.getTime() - Date.now()) / 60_000);
  if (diffMin < 60) return `until ${Math.max(1, diffMin)}m`;
  return `until ${d.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}`;
}

const DEFAULT_BANNER_PALETTE = [
  "#5865f2",
  "#10b981",
  "#eb459e",
  "#8b5cf6",
  "#06b6d4",
  "#f59e0b",
  "#ef4444",
  "#14b8a6",
];

function hashSeed(seed: string): number {
  let h = 0;
  for (let i = 0; i < seed.length; i++) h = (h * 31 + seed.charCodeAt(i)) >>> 0;
  return h;
}

export function defaultBannerColorFor(seed: string): string {
  return DEFAULT_BANNER_PALETTE[hashSeed(seed || "user") % DEFAULT_BANNER_PALETTE.length]!;
}

export function computeBannerPatternOverlay(pattern?: BannerPatternId | null): {
  backgroundImage?: string;
  backgroundSize?: string;
} | null {
  switch (pattern) {
    case "dots":
      return {
        backgroundImage: "radial-gradient(rgba(255,255,255,0.24) 1.25px, transparent 1.25px)",
        backgroundSize: "14px 14px",
      };
    case "grid":
      return {
        backgroundImage:
          "linear-gradient(to right, rgba(255,255,255,0.14) 1px, transparent 1px), linear-gradient(to bottom, rgba(255,255,255,0.14) 1px, transparent 1px)",
        backgroundSize: "18px 18px",
      };
    case "diagonal":
      return {
        backgroundImage:
          "repeating-linear-gradient(45deg, rgba(255,255,255,0.11) 0px, rgba(255,255,255,0.11) 2px, transparent 2px, transparent 10px)",
      };
    case "topography":
      return {
        backgroundImage:
          "radial-gradient(circle at 20% 30%, transparent 18px, rgba(255,255,255,0.13) 19px, transparent 20px), radial-gradient(circle at 75% 65%, transparent 26px, rgba(255,255,255,0.12) 27px, transparent 28px)",
        backgroundSize: "64px 64px",
      };
    case "noise":
      return {
        backgroundImage:
          "radial-gradient(rgba(255,255,255,0.16) 1px, transparent 0), radial-gradient(rgba(0,0,0,0.18) 1px, transparent 0)",
        backgroundSize: "6px 6px",
      };
    default:
      return null;
  }
}

/**
 * Display name font + gradient / glow CSS (#2) — returns `React.CSSProperties` directly!
 */
export function computeDisplayNameStyle(
  style?: ProfileStyleConfig | null,
  fallbackAccent?: string | null
): React.CSSProperties {
  if (!style) return {};
  const font =
    style.nameFont && style.nameFont !== "default" && style.nameFont !== "sans"
      ? NAME_FONT_FAMILIES[style.nameFont]
      : undefined;
  const primary = isValidHexColor(style.nameColor)
    ? style.nameColor
    : isValidHexColor(fallbackAccent)
      ? fallbackAccent
      : "#60a5fa";
  const secondary = isValidHexColor(style.nameSecondaryColor)
    ? style.nameSecondaryColor
    : "#f472b6";

  const css: React.CSSProperties = {};
  if (font) css.fontFamily = font;

  if (style.nameGradient) {
    css.backgroundImage = style.nameGradient;
    css.WebkitBackgroundClip = "text";
    css.backgroundClip = "text";
    css.color = "transparent";
  } else if (style.nameEffect === "gradient" || style.nameEffect === "shimmer") {
    css.backgroundImage = `linear-gradient(90deg, ${primary} 0%, ${secondary} 55%, ${primary} 100%)`;
    css.WebkitBackgroundClip = "text";
    css.backgroundClip = "text";
    css.color = "transparent";
  } else if (style.nameEffect === "glow" || style.nameGlow) {
    css.color = isValidHexColor(style.nameColor) ? style.nameColor : undefined;
    css.textShadow = `0 0 12px ${primary}88, 0 0 4px ${secondary}66`;
  } else if (isValidHexColor(style.nameColor)) {
    css.color = style.nameColor;
  }

  if (style.nameGlow && style.nameGradient) {
    css.filter = `drop-shadow(0 0 8px ${primary}66)`;
  }

  return css;
}

export function computeAvatarShapeStyle(shape?: AvatarShapeId | null): {
  borderRadius: string;
  clipPath?: string;
} {
  switch (shape) {
    case "squircle":
      return { borderRadius: "28%" };
    case "hexagon":
      return {
        borderRadius: "8px",
        clipPath: "polygon(25% 5%, 75% 5%, 98% 50%, 75% 95%, 25% 95%, 2% 50%)",
      };
    case "diamond":
      return {
        borderRadius: "8px",
        clipPath: "polygon(50% 2%, 98% 50%, 50% 98%, 2% 50%)",
      };
    default:
      return { borderRadius: "9999px" };
  }
}

export function computeNameplateStyle(
  styleOrId?: ProfileStyleConfig | NameplateStyleId | null,
  themePrimary?: string | null,
  themeAccent?: string | null
): React.CSSProperties | undefined {
  const kind =
    typeof styleOrId === "string"
      ? styleOrId
      : styleOrId?.nameplateStyle;
  if (!kind || kind === "none") return undefined;
  const c1 = isValidHexColor(themePrimary) ? themePrimary : "#312e81";
  const c2 = isValidHexColor(themeAccent) ? themeAccent : "#ec4899";

  if (kind === "gradient") {
    return {
      backgroundImage: `linear-gradient(90deg, ${c1}38 0%, ${c2}28 70%, transparent 100%)`,
    };
  }
  if (kind === "aurora") {
    return {
      backgroundImage:
        "linear-gradient(90deg, rgba(16,185,129,0.22) 0%, rgba(6,182,212,0.18) 50%, rgba(168,85,247,0.18) 100%)",
    };
  }
  if (kind === "cyber") {
    return {
      backgroundImage:
        "linear-gradient(90deg, rgba(236,72,153,0.24) 0%, rgba(6,182,212,0.2) 60%, transparent 100%)",
    };
  }
  if (kind === "dots") {
    return {
      backgroundImage: `radial-gradient(${c2}40 1px, transparent 1px), linear-gradient(90deg, ${c1}30 0%, transparent 100%)`,
      backgroundSize: "10px 10px, 100% 100%",
    };
  }
  return undefined;
}

export function computeDiscordThemeStyles(input: {
  themePrimary?: string | null;
  themeAccent?: string | null;
  bannerColor?: string | null;
  seed?: string;
  style?: ProfileStyleConfig | null;
  profileStyle?: ProfileStyleConfig | null;
}) {
  const s = input.style ?? input.profileStyle ?? {};
  const roundness = s.cardRadius ?? s.cardRoundness ?? "default";
  const glowOn = s.cardGlow === true || s.cardGlow === "neon" || s.cardGlow === "soft";
  const hasCustomTheme =
    isValidHexColor(input.themePrimary) ||
    isValidHexColor(input.themeAccent) ||
    glowOn ||
    roundness !== "default";

  const primary = isValidHexColor(input.themePrimary)
    ? input.themePrimary
    : isValidHexColor(input.themeAccent)
      ? input.themeAccent
      : "#181924";
  const accent = isValidHexColor(input.themeAccent)
    ? input.themeAccent
    : isValidHexColor(input.themePrimary)
      ? input.themePrimary
      : defaultBannerColorFor(input.seed ?? "user");
  const banner = isValidHexColor(input.bannerColor)
    ? input.bannerColor
    : hasCustomTheme
      ? accent
      : defaultBannerColorFor(input.seed ?? "user");

  const outerRadius =
    roundness === "sharp" ? "6px" : roundness === "soft" ? "28px" : "16px";
  const innerRadius =
    roundness === "sharp" ? "4px" : roundness === "soft" ? "24px" : "12px";

  const boxShadow =
    s.cardGlow === "neon" || s.cardGlow === true
      ? `0 0 26px ${accent}75, 0 0 8px ${primary}80`
      : s.cardGlow === "soft"
        ? `0 12px 32px -6px ${accent}45`
        : undefined;

  return {
    hasCustomTheme,
    primary,
    accent,
    banner,
    outerRadius,
    innerRadius,
    bannerBlend: s.cardBlend ? "smooth" : (s.bannerBlend ?? "crisp"),
    outerFrameStyle: hasCustomTheme
      ? {
          background: `linear-gradient(180deg, ${primary} 0%, ${accent} 100%)`,
          padding: "4px",
          borderRadius: outerRadius,
          ...(boxShadow ? { boxShadow } : {}),
        }
      : {
          background: "linear-gradient(180deg, rgba(255,255,255,0.08) 0%, rgba(255,255,255,0.03) 100%)",
          padding: "1px",
          borderRadius: outerRadius,
          ...(boxShadow ? { boxShadow } : {}),
        },
    cardSurfaceStyle: hasCustomTheme
      ? {
          background: `linear-gradient(180deg, color-mix(in srgb, ${primary} 34%, #111214) 0%, color-mix(in srgb, ${accent} 26%, #111214) 100%)`,
          borderRadius: innerRadius,
        }
      : {
          background: "#111214",
          borderRadius: innerRadius,
        },
    innerPanelStyle: hasCustomTheme
      ? {
          background: "rgba(0, 0, 0, 0.45)",
          borderColor: "rgba(255, 255, 255, 0.1)",
        }
      : {
          background: "#1e1f22",
          borderColor: "rgba(255, 255, 255, 0.07)",
        },
    buttonStyle: hasCustomTheme
      ? {
          background: `linear-gradient(135deg, ${accent}, color-mix(in srgb, ${accent} 78%, ${primary}))`,
        }
      : undefined,
  };
}

export async function extractPaletteFromImage(
  imageUrl: string,
  fallbackSeed = "user"
): Promise<{ primary: string; accent: string; banner: string }> {
  const toHex = (r: number, g: number, b: number) =>
    "#" +
    [r, g, b]
      .map((c) => Math.max(0, Math.min(255, Math.round(c))).toString(16).padStart(2, "0"))
      .join("");

  if (typeof window === "undefined" || !imageUrl) {
    const base = defaultBannerColorFor(fallbackSeed);
    return { primary: "#1e1f38", accent: base, banner: base };
  }

  return new Promise((resolve) => {
    const img = new window.Image();
    if (!imageUrl.startsWith("/")) img.crossOrigin = "anonymous";
    const fallback = () => {
      const idx = hashSeed(imageUrl || fallbackSeed) % PROFILE_THEME_PRESETS.length;
      const preset = PROFILE_THEME_PRESETS[idx]!;
      resolve({ primary: preset.primary, accent: preset.accent, banner: preset.banner });
    };
    img.onload = () => {
      try {
        const canvas = document.createElement("canvas");
        canvas.width = 24;
        canvas.height = 24;
        const ctx = canvas.getContext("2d");
        if (!ctx) return fallback();
        ctx.drawImage(img, 0, 0, 24, 24);
        const data = ctx.getImageData(0, 0, 24, 24).data;
        let rSum = 0,
          gSum = 0,
          bSum = 0,
          count = 0;
        let bestSat = -1;
        let vibR = 88,
          vibG = 101,
          vibB = 242;

        for (let i = 0; i < data.length; i += 4) {
          const a = data[i + 3] ?? 0;
          if (a < 128) continue;
          const r = data[i] ?? 0;
          const g = data[i + 1] ?? 0;
          const b = data[i + 2] ?? 0;
          rSum += r;
          gSum += g;
          bSum += b;
          count++;
          const max = Math.max(r, g, b);
          const min = Math.min(r, g, b);
          const sat = max === 0 ? 0 : (max - min) / max;
          const lum = (max + min) / 510;
          const score = sat * (1 - Math.abs(lum - 0.55));
          if (score > bestSat) {
            bestSat = score;
            vibR = r;
            vibG = g;
            vibB = b;
          }
        }
        if (count === 0) return fallback();
        const avgR = rSum / count;
        const avgG = gSum / count;
        const avgB = bSum / count;
        const primary = toHex(avgR * 0.42, avgG * 0.42, avgB * 0.48);
        const accent = toHex(
          Math.min(255, vibR * 1.08 + 14),
          Math.min(255, vibG * 1.08 + 14),
          Math.min(255, vibB * 1.08 + 14)
        );
        resolve({ primary, accent, banner: accent });
      } catch {
        fallback();
      }
    };
    img.onerror = fallback;
    img.src = imageUrl;
  });
}

export function formatProfileLocalTime(timeZone?: string | null, now = new Date()): string | null {
  if (!timeZone) return null;
  try {
    return new Intl.DateTimeFormat([], {
      timeZone,
      hour: "2-digit",
      minute: "2-digit",
    }).format(now);
  } catch {
    return null;
  }
}
