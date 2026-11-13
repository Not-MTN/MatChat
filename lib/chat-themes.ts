import { useSyncExternalStore } from "react";

// ---------------------------------------------------------------------------
// 1. MESSAGE SEND EFFECTS (iMessage × Telegram)
// ---------------------------------------------------------------------------

export type MessageSendEffectId =
  | "slam"
  | "loud"
  | "gentle"
  | "ink"
  | "laser"
  | "confetti";

export interface MessageSendEffectDef {
  id: MessageSendEffectId;
  label: string;
  subtitle: string;
  badgeColor: string;
}

export const MESSAGE_SEND_EFFECTS: readonly MessageSendEffectDef[] = [
  {
    id: "slam",
    label: "Slam",
    subtitle: "Heavy kinetic impact bounce",
    badgeColor: "text-amber-300 bg-amber-500/20",
  },
  {
    id: "loud",
    label: "Loud",
    subtitle: "Bold amplified pop",
    badgeColor: "text-rose-300 bg-rose-500/20",
  },
  {
    id: "gentle",
    label: "Gentle",
    subtitle: "Soft whisper float-in",
    badgeColor: "text-sky-300 bg-sky-500/20",
  },
  {
    id: "ink",
    label: "Invisible Ink",
    subtitle: "Shimmering veil — tap to reveal",
    badgeColor: "text-violet-300 bg-violet-500/20",
  },
  {
    id: "laser",
    label: "Neon Laser",
    subtitle: "Electric cyan-magenta beam glow",
    badgeColor: "text-cyan-300 bg-cyan-500/20",
  },
  {
    id: "confetti",
    label: "Confetti Burst",
    subtitle: "Celebration vector burst",
    badgeColor: "text-emerald-300 bg-emerald-500/20",
  },
] as const;

const FX_PREFIX_RE = /^\[fx:(slam|loud|gentle|ink|laser|confetti)\]\s*/i;

export function encodeMessageWithEffect(
  text: string,
  effect: MessageSendEffectId | null | undefined
): string {
  const clean = extractMessageEffect(text).cleanText;
  if (!effect) return clean;
  return `[fx:${effect}] ${clean}`;
}

export function extractMessageEffect(text: string | null | undefined): {
  effect: MessageSendEffectId | null;
  cleanText: string;
} {
  if (!text) return { effect: null, cleanText: "" };
  const m = text.match(FX_PREFIX_RE);
  if (!m) return { effect: null, cleanText: text };
  const effect = m[1].toLowerCase() as MessageSendEffectId;
  return {
    effect,
    cleanText: text.slice(m[0].length),
  };
}

// ---------------------------------------------------------------------------
// 2. PER-CHAT INTERACTIVE THEMES & MESH WALLPAPERS
// ---------------------------------------------------------------------------

export interface ChatThemeDef {
  id: string;
  name: string;
  subtitle: string;
  /** Preview swatch gradient */
  swatch: string;
  /** Subtle ambient mesh overlay rendered behind the chat scrollport */
  wallpaperCss?: string;
  /** Scoped outgoing bubble + accent overrides for this chat */
  accentHex?: string;
  outBubbleHex?: string;
}

export const CHAT_THEMES: readonly ChatThemeDef[] = [
  {
    id: "default",
    name: "Default Theme",
    subtitle: "Follows your global MatChat appearance",
    swatch: "linear-gradient(135deg, #3390ec 0%, #1e293b 100%)",
  },
  {
    id: "cyber_neon",
    name: "Cyber Neon",
    subtitle: "Electric cyan & magenta synthwave mesh",
    swatch: "linear-gradient(135deg, #06b6d4 0%, #7c3aed 55%, #ec4899 100%)",
    wallpaperCss:
      "radial-gradient(circle at 15% 20%, rgba(6, 182, 212, 0.14), transparent 45%), radial-gradient(circle at 85% 78%, rgba(236, 72, 153, 0.14), transparent 48%)",
    accentHex: "#06b6d4",
    outBubbleHex: "#4f46e5",
  },
  {
    id: "midnight_oled",
    name: "Midnight Prism",
    subtitle: "Deep obsidian indigo with royal violet bubbles",
    swatch: "linear-gradient(135deg, #090d16 0%, #312e81 60%, #6366f1 100%)",
    wallpaperCss:
      "radial-gradient(circle at 80% 15%, rgba(99, 102, 241, 0.15), transparent 50%), radial-gradient(circle at 20% 85%, rgba(30, 58, 138, 0.18), transparent 50%)",
    accentHex: "#818cf8",
    outBubbleHex: "#3730a3",
  },
  {
    id: "sakura_dusk",
    name: "Sakura Dusk",
    subtitle: "Warm blossom rose & twilight plum",
    swatch: "linear-gradient(135deg, #f43f5e 0%, #be185d 55%, #4c1d95 100%)",
    wallpaperCss:
      "radial-gradient(circle at 20% 25%, rgba(244, 63, 94, 0.13), transparent 46%), radial-gradient(circle at 82% 75%, rgba(168, 85, 247, 0.13), transparent 48%)",
    accentHex: "#fb7185",
    outBubbleHex: "#be185d",
  },
  {
    id: "aurora_borealis",
    name: "Northern Aurora",
    subtitle: "Emerald mist & arctic teal glow",
    swatch: "linear-gradient(135deg, #10b981 0%, #0d9488 55%, #0f172a 100%)",
    wallpaperCss:
      "radial-gradient(circle at 18% 18%, rgba(16, 185, 129, 0.14), transparent 46%), radial-gradient(circle at 84% 80%, rgba(14, 165, 233, 0.13), transparent 46%)",
    accentHex: "#10b981",
    outBubbleHex: "#0f766e",
  },
  {
    id: "lofi_espresso",
    name: "Lo-Fi Amber",
    subtitle: "Cozy vinyl warmth & golden hour dusk",
    swatch: "linear-gradient(135deg, #f59e0b 0%, #b45309 55%, #292524 100%)",
    wallpaperCss:
      "radial-gradient(circle at 22% 20%, rgba(245, 158, 11, 0.13), transparent 45%), radial-gradient(circle at 80% 80%, rgba(217, 119, 6, 0.11), transparent 48%)",
    accentHex: "#f59e0b",
    outBubbleHex: "#b45309",
  },
  {
    id: "oceanic_abyss",
    name: "Oceanic Abyss",
    subtitle: "Bioluminescent sapphire & deep sea glass",
    swatch: "linear-gradient(135deg, #0ea5e9 0%, #0284c7 50%, #082f49 100%)",
    wallpaperCss:
      "radial-gradient(circle at 75% 20%, rgba(14, 165, 233, 0.15), transparent 46%), radial-gradient(circle at 22% 78%, rgba(56, 189, 248, 0.11), transparent 48%)",
    accentHex: "#38bdf8",
    outBubbleHex: "#0369a1",
  },
  {
    id: "sunset_horizon",
    name: "Sunset Horizon",
    subtitle: "Solar coral, tangerine & twilight violet",
    swatch: "linear-gradient(135deg, #fb923c 0%, #e11d48 55%, #581c87 100%)",
    wallpaperCss:
      "radial-gradient(circle at 20% 20%, rgba(251, 146, 60, 0.14), transparent 45%), radial-gradient(circle at 82% 76%, rgba(225, 29, 72, 0.13), transparent 48%)",
    accentHex: "#fb923c",
    outBubbleHex: "#be123c",
  },
] as const;

const STORAGE_KEY = "matchat:chat-themes:v1";
let cachedMap: Record<string, string> | null = null;
const listeners = new Set<() => void>();

function readMap(): Record<string, string> {
  if (cachedMap) return cachedMap;
  if (typeof window === "undefined") return {};
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    cachedMap = raw ? (JSON.parse(raw) as Record<string, string>) : {};
  } catch {
    cachedMap = {};
  }
  return cachedMap ?? {};
}

export function setChatTheme(chatId: string, themeId: string): void {
  const next = { ...readMap() };
  if (!themeId || themeId === "default") {
    delete next[chatId];
  } else {
    next[chatId] = themeId;
  }
  cachedMap = next;
  if (typeof window !== "undefined") {
    try {
      window.localStorage.setItem(STORAGE_KEY, JSON.stringify(next));
    } catch {}
  }
  for (const fn of listeners) fn();
}

export function getChatTheme(chatId: string | null | undefined): ChatThemeDef {
  if (!chatId) return CHAT_THEMES[0];
  const id = readMap()[chatId];
  return CHAT_THEMES.find((t) => t.id === id) ?? CHAT_THEMES[0];
}

function subscribe(cb: () => void): () => void {
  listeners.add(cb);
  return () => {
    listeners.delete(cb);
  };
}

export function useChatTheme(chatId: string | null | undefined): ChatThemeDef {
  const themeId = useSyncExternalStore(
    subscribe,
    () => (chatId ? readMap()[chatId] ?? "default" : "default"),
    () => "default"
  );
  return CHAT_THEMES.find((t) => t.id === themeId) ?? CHAT_THEMES[0];
}
