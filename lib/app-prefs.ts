/**
 * Client appearance / chat-behaviour preferences.
 *
 * Server prefs live in user_settings.theme as JSON (see /api/settings).
 * We also keep a localStorage copy so the UI can apply wallpaper, text size
 * and day/night immediately on load — before /api/me returns — and so the
 * values survive a restart even if the network is down.
 */

import type { ChatFolder } from "@/lib/chat-folders";
import { clampUndoWindow } from "@/lib/undo-send";

export const PREFS_STORAGE_KEY = "matchat.prefs.v1";
export const ACCOUNTS_STORAGE_KEY = "matchat.accounts.v1";
export const MAX_SAVED_ACCOUNTS = 3;

export type WallpaperId = "default" | "dots" | "aurora" | "dusk" | "paper" | "mint";
export type NameColorId = "blue" | "teal" | "violet" | "amber" | "rose";
export type MessageColorId = "teal" | "blue" | "purple" | "pink" | "orange" | "red" | "cyan" | "indigo" | "green";
export type AppIconId = "default" | "vintage" | "aqua" | "dark";
export type ChatListView = "two" | "three";
export type SwipeAction = "pin" | "archive" | "delete" | "mute" | "folder";
export type AutoDeleteAway = "never" | "1m" | "3m" | "6m" | "12m" | "18m";
export type MessageCorners = "rounded" | "soft" | "sharp";
export type ThemeMode = "dark" | "day";
export type MicDevice = "default" | "communications";

/**
 * Interface language: Persian changes direction and explicitly translated UI
 * strings; untranslated strings fall back to English. User content is unchanged.
 */
export type LanguageCode = "en" | "fa";

export type PrivacyWho = "everyone" | "contacts" | "nobody";

/**
 * Colour your own outgoing message bubbles.
 *
 * Every option is hand-paired with a text colour that stays readable on it in
 * BOTH themes, so no choice can make the message unreadable — the whole point
 * of the feature:
 *   • Night uses a deep, saturated fill with white text (≥4.5:1 WCAG contrast).
 *   • Day uses a pale pastel fill with near-black text (≥11:1).
 *   • `dayMeta` (time, ticks, links, reactions) is also ≥4.5:1 on the pastel fill.
 */
export interface MessageColorDef {
  /** Human-friendly label shown in Settings. */
  label: string;
  /** Night gradient: [top, bottom] of the outgoing bubble fill. */
  night: [string, string];
  /** Night text (drawn on top of `night`). */
  nightText: string;
  /** Day (light) outgoing bubble fill. */
  day: string;
  /** Day text (drawn on top of `day`). */
  dayText: string;
  /** Day meta colour — time, ticks, links, reaction text in day mode. */
  dayMeta: string;
}

export const MESSAGE_COLORS: Record<MessageColorId, MessageColorDef> = {
  teal: { label: "Teal", night: ["#0b7f63", "#096851"], nightText: "#ffffff", day: "#effdde", dayText: "#000000", dayMeta: "#3c7940" },
  blue: { label: "Blue", night: ["#1f6ed0", "#195aab"], nightText: "#ffffff", day: "#d3e8fb", dayText: "#0b2a44", dayMeta: "#1a61bd" },
  purple: { label: "Purple", night: ["#6a35c3", "#572ba0"], nightText: "#ffffff", day: "#e6dcf9", dayText: "#22123d", dayMeta: "#6a35c3" },
  pink: { label: "Pink", night: ["#c2345c", "#9f2b4b"], nightText: "#ffffff", day: "#fcd3de", dayText: "#3a1420", dayMeta: "#a62f57" },
  orange: { label: "Orange", night: ["#b5520d", "#94430b"], nightText: "#ffffff", day: "#fee0c0", dayText: "#3a1c06", dayMeta: "#a44a0c" },
  red: { label: "Red", night: ["#c62b2f", "#a22327"], nightText: "#ffffff", day: "#fbd4d4", dayText: "#3a0d0e", dayMeta: "#b02a2e" },
  cyan: { label: "Cyan", night: ["#0c6f8a", "#0a5b71"], nightText: "#ffffff", day: "#cfeef4", dayText: "#0a2b33", dayMeta: "#0c6f8a" },
  indigo: { label: "Indigo", night: ["#4a5bd0", "#3d4bab"], nightText: "#ffffff", day: "#d9ddfa", dayText: "#14182f", dayMeta: "#3d4bab" },
  green: { label: "Green", night: ["#1f7a3d", "#196432"], nightText: "#ffffff", day: "#d3f4dc", dayText: "#0e2b1a", dayMeta: "#256d33" },
};

/** Night-mode meta (time, ticks) — 95% white stays ≥4.5:1 on the darkest fill. */
export const MESSAGE_COLOR_NIGHT_META = "rgba(255,255,255,0.95)";

export interface ChatPrefs {
  /** Personal folder order and appearance; membership is stored per chat. */
  chatFolders: ChatFolder[];
  textSize: number;
  wallpaper: WallpaperId;
  nameColor: NameColorId;
  /** Colour for your own outgoing message bubbles. */
  messageColor: MessageColorId;
  theme: ThemeMode;
  autoNight: boolean;
  /** Interface language: English or Persian. Drives the whole chrome's direction. */
  language: LanguageCode;
  messageCorners: MessageCorners;
  chatListView: ChatListView;
  appIcon: AppIconId;
  swipeAction: SwipeAction;
  tapNextMedia: boolean;
  raiseToListen: boolean;
  raiseToSpeak: boolean;
  pauseMusicRecording: boolean;
  pauseMusicMedia: boolean;
  /**
   * When false, POST /api/music/history is a no-op. Default on. Enforced
   * server-side (the only kind of pref this repo allows a settings row for).
   */
  historyEnabled: boolean;
  microphone: MicDevice;
  directShare: boolean;
  showAdult: boolean;
  sendWithEnter: boolean;
  /**
   * "Compact player bar": the mini player shrinks to artwork + title +
   * play/pause + close (44 px). The owner's request was that a minimised player
   * should not take much space; this is the switch for people who want it to
   * take almost none. Off by default — one row is already small.
   */
  compactPlayer: boolean;
  /**
   * Simple mode: hide secondary chrome (badges, group marks, folder chips,
   * "last seen"-style meta) so a screen shows only what it is for. The owner's
   * rule is one primary action per screen; this is the switch that enforces it
   * for people who want it, without taking the information away from everyone.
   */
  simpleMode: boolean;
  /** Vibration on press, send and refusal. Off unless asked for. */
  haptics: boolean;
  /** Sound design (7.1). Off unless asked for. */
  sounds: boolean;
  /**
   * Seconds a composer send waits before it leaves the device, so "Undo" can
   * still mean something (0 = off). Local only, on purpose: the server never
   * holds a message, so this cannot make a send slower for anyone else, and a
   * value the user changes on one device has no promise to keep on another.
   */
  undoSendWindow: number;
  twoStep: boolean;
  autoDeleteMessages: boolean;
  /**
   * @deprecated Removed in Phase 0. The passcode was stored in plaintext
   * localStorage with a "0000" default and gated only a dismissible React
   * overlay, so it secured nothing while claiming to lock the app. The key is
   * kept in the type so previously-saved prefs still parse; nothing reads it.
   */
  passcodeLock: boolean;
  /**
   * @deprecated Never written after Settings stopped offering an editable
   * "Login email" box (it only ever stored a device-local value; the account's
   * email is read from the server now). Kept in the type so previously-saved
   * prefs still parse; nothing reads it.
   */
  loginEmail: string;
  autoDeleteAway: AutoDeleteAway;
  syncContacts: boolean;
  suggestFrequent: boolean;
  privacy: Record<string, PrivacyWho>;
}

export const DEFAULT_CHAT_PREFS: ChatPrefs = {
  chatFolders: [],
  textSize: 15,
  wallpaper: "default",
  nameColor: "blue",
  messageColor: "teal",
  theme: "dark",
  autoNight: false,
  language: "en",
  messageCorners: "rounded",
  chatListView: "two",
  appIcon: "default",
  swipeAction: "archive",
  tapNextMedia: true,
  raiseToListen: false,
  raiseToSpeak: false,
  pauseMusicRecording: true,
  pauseMusicMedia: true,
  historyEnabled: true,
  microphone: "default",
  directShare: true,
  showAdult: false,
  sendWithEnter: true,
  undoSendWindow: 0,
  compactPlayer: false,
  simpleMode: false,
  haptics: false,
  /**
   * Sound design (7.1): four synthesised tones for send / receive / open /
   * error. Off by default — a chat that makes noise unprompted is the fastest
   * way to be muted forever.
   */
  sounds: false,
  twoStep: false,
  autoDeleteMessages: false,
  passcodeLock: false,
  loginEmail: "",
  autoDeleteAway: "never",
  syncContacts: true,
  suggestFrequent: true,
  privacy: {
    phone: "contacts",
    lastSeen: "everyone",
    photo: "everyone",
    forwards: "everyone",
    calls: "everyone",
    birthday: "contacts",
    gifts: "everyone",
    bio: "everyone",
    music: "everyone",
    invites: "everyone",
  },
};

export interface SavedAccount {
  id: string;
  username: string;
  email: string;
  displayName: string | null;
  image: string | null;
}

export function loadLocalPrefs(): ChatPrefs {
  if (typeof window === "undefined") return { ...DEFAULT_CHAT_PREFS };
  try {
    const raw = window.localStorage.getItem(PREFS_STORAGE_KEY);
    if (!raw) return { ...DEFAULT_CHAT_PREFS };
    const parsed = JSON.parse(raw) as Partial<ChatPrefs>;
    const next: ChatPrefs = {
      ...DEFAULT_CHAT_PREFS,
      ...parsed,
      privacy: { ...DEFAULT_CHAT_PREFS.privacy, ...(parsed.privacy ?? {}) },
    };
    // Old saved prefs may hold a message colour that no longer exists; fall back
    // to the default rather than painting an unknown value onto the page.
    if (!(next.messageColor in MESSAGE_COLORS)) next.messageColor = DEFAULT_CHAT_PREFS.messageColor;
    // Same reasoning for the undo window: an unusable stored value is off, not 7.
    next.undoSendWindow = clampUndoWindow(next.undoSendWindow);
    // …and for the language: an unknown code must not set dir to a value the
    // chrome was never mirrored for. Only fa means RTL; everything else is en.
    if (next.language !== "fa") next.language = "en";
    return next;
  } catch {
    return { ...DEFAULT_CHAT_PREFS };
  }
}

export function saveLocalPrefs(prefs: ChatPrefs) {
  if (typeof window === "undefined") return;
  window.localStorage.setItem(PREFS_STORAGE_KEY, JSON.stringify(prefs));
}

export function loadSavedAccounts(): SavedAccount[] {
  if (typeof window === "undefined") return [];
  try {
    const raw = window.localStorage.getItem(ACCOUNTS_STORAGE_KEY);
    if (!raw) return [];
    const list = JSON.parse(raw) as SavedAccount[];
    return Array.isArray(list) ? list.slice(0, MAX_SAVED_ACCOUNTS) : [];
  } catch {
    return [];
  }
}

export function saveSavedAccounts(list: SavedAccount[]) {
  if (typeof window === "undefined") return;
  window.localStorage.setItem(ACCOUNTS_STORAGE_KEY, JSON.stringify(list.slice(0, MAX_SAVED_ACCOUNTS)));
}

export function upsertSavedAccount(account: SavedAccount) {
  const list = loadSavedAccounts();
  const next = [account, ...list.filter((a) => a.id !== account.id)].slice(0, MAX_SAVED_ACCOUNTS);
  saveSavedAccounts(next);
  return next;
}

export function removeSavedAccount(id: string) {
  const next = loadSavedAccounts().filter((a) => a.id !== id);
  saveSavedAccounts(next);
  return next;
}

/**
 * Chat wallpapers. `css` is painted over the dark canvas; `dayCss` is the same
 * idea re-mixed for the light canvas — white dots or a dusk wash painted over a
 * pale backdrop would either vanish or turn muddy, so each wallpaper carries
 * its own day-mode rendering.
 */
export const WALLPAPERS: { id: WallpaperId; label: string; css: string; dayCss: string }[] = [
  {
    id: "default",
    label: "Default",
    css: "radial-gradient(1200px 500px at 85% -10%, rgba(47,155,255,0.06), transparent 60%), radial-gradient(1000px 600px at -10% 110%, rgba(48,209,88,0.045), transparent 55%)",
    dayCss: "radial-gradient(1100px 520px at 90% -10%, rgba(51,144,236,0.12), transparent 60%), radial-gradient(900px 560px at -10% 110%, rgba(79,174,78,0.1), transparent 55%)",
  },
  {
    id: "dots",
    label: "Dots",
    css: "radial-gradient(circle at 1px 1px, rgba(255,255,255,0.07) 1px, transparent 0)",
    dayCss: "radial-gradient(circle at 1px 1px, rgba(51,144,236,0.22) 1px, transparent 0)",
  },
  {
    id: "aurora",
    label: "Aurora",
    css: "linear-gradient(135deg, rgba(47,155,255,0.18), rgba(122,92,255,0.12) 50%, rgba(48,209,88,0.1))",
    dayCss: "linear-gradient(135deg, rgba(51,144,236,0.22), rgba(133,68,214,0.14) 50%, rgba(79,174,78,0.16))",
  },
  {
    id: "dusk",
    label: "Dusk",
    css: "linear-gradient(180deg, rgba(90,40,80,0.35), rgba(10,15,23,0.2))",
    dayCss: "linear-gradient(180deg, rgba(255,173,120,0.32), rgba(205,64,115,0.14))",
  },
  {
    id: "paper",
    label: "Paper",
    css: "linear-gradient(180deg, rgba(255,255,255,0.04), rgba(255,255,255,0.01))",
    dayCss: "linear-gradient(180deg, rgba(255,255,255,0.7), rgba(255,255,255,0.3))",
  },
  {
    id: "mint",
    label: "Mint",
    css: "radial-gradient(800px 400px at 20% 0%, rgba(48,209,88,0.16), transparent 60%)",
    dayCss: "radial-gradient(800px 400px at 20% 0%, rgba(79,174,78,0.26), transparent 60%)",
  },
];

/** Sender-name accent picked in Settings, painted over the dark bubbles. */
export const NAME_COLORS: Record<NameColorId, string> = {
  blue: "#2f9bff",
  teal: "#00c9b8",
  violet: "#b18cff",
  amber: "#f6c344",
  rose: "#ff5fa2",
};

/** The same five hues, deepened so they stay legible on white bubbles. */
export const NAME_COLORS_DAY: Record<NameColorId, string> = {
  blue: "#3390ec",
  teal: "#2996ad",
  violet: "#8544d6",
  amber: "#d09306",
  rose: "#cd4073",
};

export const APP_ICON_HUES: Record<AppIconId, string> = {
  default: "#2f9bff",
  vintage: "#c4a574",
  aqua: "#3ad7c8",
  dark: "#1a2737",
};

export function applyPrefsToDocument(prefs: ChatPrefs) {
  if (typeof document === "undefined") return;
  const root = document.documentElement;
  const night = shouldUseNight(prefs);

  root.style.setProperty("--mc-text-size", `${prefs.textSize}px`);
  root.style.setProperty(
    "--mc-name-color",
    (night ? NAME_COLORS : NAME_COLORS_DAY)[prefs.nameColor],
  );
  // Outgoing bubble colour. `--color-out-ink` / `--color-out-meta` are resolved
  // to the matching text / meta for the ACTIVE theme, so the message is always
  // readable no matter which fill the user picked.
  const mc = MESSAGE_COLORS[prefs.messageColor] ?? MESSAGE_COLORS[DEFAULT_CHAT_PREFS.messageColor];
  root.style.setProperty("--mc-out-bubble-from", mc.night[0]);
  root.style.setProperty("--mc-out-bubble-to", mc.night[1]);
  root.style.setProperty("--mc-out-bubble-day", mc.day);
  root.style.setProperty("--color-out-ink", night ? mc.nightText : mc.dayText);
  root.style.setProperty("--color-out-meta", night ? MESSAGE_COLOR_NIGHT_META : mc.dayMeta);
  const corners = prefs.messageCorners === "sharp" ? "6px" : prefs.messageCorners === "soft" ? "12px" : "16px";
  root.style.setProperty("--radius-bubble", corners);
  const paper = WALLPAPERS.find((w) => w.id === prefs.wallpaper) ?? WALLPAPERS[0];
  root.style.setProperty("--mc-wallpaper", paper.css);
  root.style.setProperty("--mc-wallpaper-day", paper.dayCss);
  if (prefs.wallpaper === "dots") {
    root.style.setProperty("--mc-wallpaper-size", "18px 18px");
  } else {
    root.style.setProperty("--mc-wallpaper-size", "auto");
  }

  root.classList.toggle("day", !night);
  root.classList.toggle("dark", night);
  document.body?.classList.toggle("day-mode", !night);
  root.dataset.tapNext = prefs.tapNextMedia ? "1" : "0";
  root.dataset.pauseMusicMedia = prefs.pauseMusicMedia ? "1" : "0";
  root.dataset.pauseMusicRecording = prefs.pauseMusicRecording ? "1" : "0";

  // Direction is part of the same preference application: the chrome mirrors
  // through logical CSS properties (ms-/me-/ps-/pe-/start-/end-), which only
  // mirror when the document actually declares a direction. `lang` is set for
  // the same reason a screen reader needs it: hyphenation, fonts and voices
  // pick per-language behaviour from the attribute, not from the pixels.
  const rtl = prefs.language === "fa";
  root.dir = rtl ? "rtl" : "ltr";
  root.lang = rtl ? "fa" : "en";
}

export function shouldUseNight(prefs: ChatPrefs): boolean {
  if (!prefs.autoNight) return prefs.theme !== "day";
  const h = new Date().getHours();
  return h < 7 || h >= 19;
}
