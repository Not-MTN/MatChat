/**
 * Shared Discord-style profile types, presets, avatar decorations, badges,
 * presence resolution, and Nitro-style two-tone card theme helpers.
 *
 * Pure TypeScript — safe to import in both server query modules and client
 * components.
 */

import type { MusicTrack } from "@/lib/music/track-schema";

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
}

export const AVATAR_DECORATIONS: readonly AvatarDecorationSpec[] = [
  {
    id: "aurora",
    label: "Aurora Borealis",
    subtitle: "Iridescent northern lights",
    gradient: "conic-gradient(from 0deg, #22d3ee, #10b981, #8b5cf6, #ec4899, #22d3ee)",
    glow: "0 0 14px rgba(34, 211, 238, 0.55)",
    accent: "#22d3ee",
  },
  {
    id: "cyberpunk",
    label: "Cyber Glitch",
    subtitle: "Neon magenta & cyan circuit",
    gradient: "conic-gradient(from 45deg, #ff007f, #00f0ff, #ffe600, #ff007f)",
    glow: "0 0 14px rgba(255, 0, 127, 0.55)",
    accent: "#00f0ff",
  },
  {
    id: "sakura",
    label: "Sakura Bloom",
    subtitle: "Soft blossom & rose gold",
    gradient: "conic-gradient(from 90deg, #fda4af, #f472b6, #fde68a, #fb7185, #fda4af)",
    glow: "0 0 14px rgba(244, 114, 182, 0.5)",
    accent: "#f472b6",
  },
  {
    id: "solar-flare",
    label: "Solar Flare",
    subtitle: "Molten amber & crimson corona",
    gradient: "conic-gradient(from 135deg, #facc15, #f97316, #ef4444, #f59e0b, #facc15)",
    glow: "0 0 15px rgba(249, 115, 22, 0.6)",
    accent: "#f97316",
  },
  {
    id: "emerald-vine",
    label: "Forest Spirit",
    subtitle: "Living emerald & jade aura",
    gradient: "conic-gradient(from 180deg, #34d399, #10b981, #a3e635, #059669, #34d399)",
    glow: "0 0 14px rgba(16, 185, 129, 0.55)",
    accent: "#34d399",
  },
  {
    id: "royal-crown",
    label: "Royal Sovereign",
    subtitle: "Imperial gold & amethyst crest",
    gradient: "conic-gradient(from 210deg, #fde047, #eab308, #a855f7, #f59e0b, #fde047)",
    glow: "0 0 15px rgba(234, 179, 8, 0.55)",
    accent: "#fde047",
  },
  {
    id: "prism-halo",
    label: "Prismatic Nitro",
    subtitle: "Full-spectrum holographic ring",
    gradient: "conic-gradient(from 0deg, #5865f2, #eb459e, #fee75c, #57f287, #00b0f4, #5865f2)",
    glow: "0 0 15px rgba(88, 101, 242, 0.6)",
    accent: "#eb459e",
  },
  {
    id: "void-rift",
    label: "Void Singularity",
    subtitle: "Deep cosmos & obsidian horizon",
    gradient: "conic-gradient(from 270deg, #312e81, #6366f1, #c084fc, #1e1b4b, #312e81)",
    glow: "0 0 15px rgba(99, 102, 241, 0.6)",
    accent: "#818cf8",
  },
  {
    id: "starlight",
    label: "Starlight Orbit",
    subtitle: "Celestial silver & ice-blue",
    gradient: "conic-gradient(from 315deg, #f8fafc, #38bdf8, #e2e8f0, #818cf8, #f8fafc)",
    glow: "0 0 14px rgba(56, 189, 248, 0.55)",
    accent: "#e2e8f0",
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
  "premium",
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
  premium: {
    id: "premium",
    label: "MatChat Premium",
    description: "Has MatChat Premium profile customization",
    color: "#facc15",
    bg: "rgba(250, 204, 21, 0.18)",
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
  /** Full playable track payload when `type === "listening"`, enabling 1-click Listen Along. */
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

const HEX_COLOR = /^#[0-9a-fA-F]{6}$/;

export function isValidHexColor(value: string | null | undefined): value is string {
  return typeof value === "string" && HEX_COLOR.test(value);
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

/**
 * Compute Nitro-style outer gradient border, card surface, banner fallback,
 * and accent button colors while guaranteeing high-contrast readable cards.
 */
export function computeDiscordThemeStyles(input: {
  themePrimary?: string | null;
  themeAccent?: string | null;
  bannerColor?: string | null;
  seed?: string;
}) {
  const hasCustomTheme = isValidHexColor(input.themePrimary) || isValidHexColor(input.themeAccent);
  const primary = isValidHexColor(input.themePrimary)
    ? input.themePrimary
    : isValidHexColor(input.themeAccent)
      ? input.themeAccent
      : "#111214";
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

  return {
    hasCustomTheme,
    primary,
    accent,
    banner,
    outerFrameStyle: hasCustomTheme
      ? {
          background: `linear-gradient(180deg, ${primary} 0%, ${accent} 100%)`,
          padding: "4px",
        }
      : {
          background: "linear-gradient(180deg, rgba(255,255,255,0.08) 0%, rgba(255,255,255,0.03) 100%)",
          padding: "1px",
        },
    cardSurfaceStyle: hasCustomTheme
      ? {
          background: `linear-gradient(180deg, color-mix(in srgb, ${primary} 34%, #111214) 0%, color-mix(in srgb, ${accent} 26%, #111214) 100%)`,
        }
      : {
          background: "#111214",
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
