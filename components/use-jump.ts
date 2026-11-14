"use client";

/**
 * The jump registry.
 *
 * One place that knows how to "open the thing": a chat, a game, a settings
 * section, the music pane. The app already dispatches this intent as window
 * events (`matchat:open-chat` and friends) from a dozen call sites, so the
 * shell's listeners are the real switchboard — this module just gives the
 * command palette and the keyboard shortcuts a typed way to pull the same lever
 * instead of inventing a second navigation path.
 *
 * It is intentionally tiny and synchronous: every jump is an event, which means
 * a jump cannot fail, cannot await, and cannot leave the router in a state the
 * back button does not understand.
 */

export type JumpTarget =
  | { kind: "chat"; chatId: string }
  | { kind: "game"; gameId: string }
  | { kind: "settings"; page?: string }
  | { kind: "music" }
  | { kind: "games" }
  | { kind: "contacts" }
  | { kind: "discover" }
  | { kind: "profile-edit" }
  | { kind: "new-chat" }
  | { kind: "shortcuts" }
  | { kind: "search-all" };

function emit(name: string, detail?: unknown) {
  if (typeof window === "undefined") return;
  window.dispatchEvent(new CustomEvent(name, { detail }));
}

export const jump = {
  chat: (chatId: string) => emit("matchat:open-chat", { chatId }),
  game: (gameId: string) => emit("matchat:open-game", { gameId }),
  settings: (page?: string) => emit("matchat:open-settings", { page }),
  music: () => emit("matchat:open-music"),
  games: () => emit("matchat:open-games"),
  contacts: () => emit("matchat:open-contacts"),
  discover: () => emit("matchat:open-discover"),
  profileEdit: () => emit("matchat:open-profile-edit"),
  newChat: () => emit("matchat:new-chat"),
  search: () => emit("matchat:focus-search"),
  shortcuts: () => emit("matchat:open-shortcuts"),
  searchAll: () => emit("matchat:open-search"),
} as const;

/** True when the event says "this keystroke belongs to somebody else". */
export function isTypingTarget(target: EventTarget | null): boolean {
  const el = target as HTMLElement | null;
  if (!el) return false;
  const tag = el.tagName;
  return (
    tag === "INPUT" ||
    tag === "TEXTAREA" ||
    tag === "SELECT" ||
    el.isContentEditable === true
  );
}

/**
 * The platform modifier. Tested through the event rather than through
 * `navigator.platform` because that is deprecated and wrong under emulation —
 * and because the shortcut has to match the key the user actually pressed.
 */
export function isMod(e: KeyboardEvent | React.KeyboardEvent): boolean {
  return e.metaKey || e.ctrlKey;
}
