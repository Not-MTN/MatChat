import type { ChatSummary } from "./chat-format";

export const FOLDER_COLORS = ["blue", "violet", "green", "orange", "rose"] as const;
export type FolderColor = typeof FOLDER_COLORS[number];
export type ChatFolder = { id: string; name: string; icon: string; color: FolderColor };

/** Merge persisted empty folders with folders created through a chat's menu. */
export function resolveChatFolders(config: unknown, chats: ChatSummary[]): ChatFolder[] {
  const folders: ChatFolder[] = [];
  const names = new Set<string>();
  const ids = new Set<string>();
  if (Array.isArray(config)) for (const entry of config.slice(0, 50)) {
    if (!entry || typeof entry !== "object") continue;
    const { id, name, icon, color } = entry as Partial<ChatFolder>;
    if (typeof id !== "string" || !id || ids.has(id) || typeof name !== "string" || !name.trim() || name.length > 40 || names.has(name)) continue;
    const safeIcon = typeof icon === "string" && icon.length <= 8 ? icon : "📁";
    const safeColor = FOLDER_COLORS.includes(color as FolderColor) ? color as FolderColor : "blue";
    folders.push({ id, name, icon: safeIcon, color: safeColor });
    names.add(name); ids.add(id);
  }
  for (const chat of chats) if (chat.folder && !names.has(chat.folder)) {
    folders.push({ id: `legacy:${chat.folder}`, name: chat.folder, icon: "📁", color: "blue" });
    names.add(chat.folder);
  }
  return folders;
}
