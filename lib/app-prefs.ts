/**
 * Client appearance / chat-behaviour preferences.
 *
 * Server prefs live in user_settings.theme as JSON (see /api/settings).
 * We also keep a localStorage copy so the UI can apply wallpaper, text size
 * and day/night immediately on load — before /api/me returns — and so the
 * values survive a restart even if the network is down.
 */

export const PREFS_STORAGE_KEY = "matchat.prefs.v1";
export const ACCOUNTS_STORAGE_KEY = "matchat.accounts.v1";
export const MAX_SAVED_ACCOUNTS = 3;

export type WallpaperId = "default" | "dots" | "aurora" | "dusk" | "paper" | "mint";
export type NameColorId = "blue" | "teal" | "violet" | "amber" | "rose";
export type AppIconId = "default" | "vintage" | "aqua" | "dark";
export type ChatListView = "two" | "three";
export type SwipeAction = "pin" | "archive" | "delete" | "mute" | "folder";
export type AutoDeleteAway = "never" | "1m" | "3m" | "6m" | "12m" | "18m";
export type MessageCorners = "rounded" | "soft" | "sharp";
export type ThemeMode = "dark" | "day";
export type MicDevice = "default" | "communications";

export type PrivacyWho = "everyone" | "contacts" | "nobody";

export interface ChatPrefs {
  textSize: number;
  wallpaper: WallpaperId;
  nameColor: NameColorId;
  theme: ThemeMode;
  autoNight: boolean;
  messageCorners: MessageCorners;
  chatListView: ChatListView;
  appIcon: AppIconId;
  swipeAction: SwipeAction;
  tapNextMedia: boolean;
  raiseToListen: boolean;
  raiseToSpeak: boolean;
  pauseMusicRecording: boolean;
  pauseMusicMedia: boolean;
  microphone: MicDevice;
  directShare: boolean;
  showAdult: boolean;
  sendWithEnter: boolean;
  twoStep: boolean;
  autoDeleteMessages: boolean;
  /**
   * @deprecated Removed in Phase 0. The passcode was stored in plaintext
   * localStorage with a "0000" default and gated only a dismissible React
   * overlay, so it secured nothing while claiming to lock the app. The key is
   * kept in the type so previously-saved prefs still parse; nothing reads it.
   */
  passcodeLock: boolean;
  loginEmail: string;
  autoDeleteAway: AutoDeleteAway;
  syncContacts: boolean;
  suggestFrequent: boolean;
  privacy: Record<string, PrivacyWho>;
}

export const DEFAULT_CHAT_PREFS: ChatPrefs = {
  textSize: 15,
  wallpaper: "default",
  nameColor: "blue",
  theme: "dark",
  autoNight: false,
  messageCorners: "rounded",
  chatListView: "two",
  appIcon: "default",
  swipeAction: "archive",
  tapNextMedia: true,
  raiseToListen: false,
  raiseToSpeak: false,
  pauseMusicRecording: true,
  pauseMusicMedia: true,
  microphone: "default",
  directShare: true,
  showAdult: false,
  sendWithEnter: true,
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
    return {
      ...DEFAULT_CHAT_PREFS,
      ...parsed,
      privacy: { ...DEFAULT_CHAT_PREFS.privacy, ...(parsed.privacy ?? {}) },
    };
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
}

export function shouldUseNight(prefs: ChatPrefs): boolean {
  if (!prefs.autoNight) return prefs.theme !== "day";
  const h = new Date().getHours();
  return h < 7 || h >= 19;
}
