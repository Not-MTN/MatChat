"use client";

import { useEffect, useRef } from "react";
import { useQuery } from "@tanstack/react-query";
import type { GroupEventDto, GroupTopicDto } from "@/lib/group-platform";

/**
 * The chat's secondary tools — checklists, whiteboard, brackets, party games,
 * group events, moderation — and the one message that opens any of them.
 *
 * These used to be permanent rows of pills under the chat header: a topics row
 * (`# general · + Topic … Events · Mod`) and, beneath it, a collab row
 * (`Checklists · Whiteboard · Brackets · Party Arcade`). Two full-width bars of
 * rarely-used buttons between the header and the conversation, in four accent
 * colours, on every chat. They are now one menu behind a single header button.
 *
 * The dialogs themselves did not move: `ChatCollabBar` and `GroupTopicsBar`
 * still own them (and their queries, drafts and canvases). The header only
 * needs to say *which* one to open, and it sits in a different part of the tree
 * — so the request travels as a window event, the same way the header already
 * asks for the voice lounge, the member list and the chat theme.
 */
export const CHAT_TOOL_EVENT = "matchat:open-chat-tool";

export type ChatToolId =
  | "checklists"
  | "whiteboard"
  | "brackets"
  | "party"
  | "events"
  | "moderation"
  | "new-topic";

export type ChatToolRequest = { chatId: string; tool: ChatToolId };

/** Ask whichever component owns `tool` to open it for `chatId`. */
export function openChatTool(chatId: string, tool: ChatToolId): void {
  if (typeof window === "undefined") return;
  window.dispatchEvent(
    new window.CustomEvent<ChatToolRequest>(CHAT_TOOL_EVENT, { detail: { chatId, tool } })
  );
}

/**
 * Run `handler` when a tool is requested for this chat. Requests for other
 * chats are ignored; the owner decides whether the tool is one of its own.
 */
export function useChatToolRequest(
  chatId: string | null,
  handler: (tool: ChatToolId) => void
): void {
  // The latest handler without re-subscribing on every render.
  const handlerRef = useRef(handler);
  useEffect(() => {
    handlerRef.current = handler;
  });
  useEffect(() => {
    if (!chatId) return;
    const onRequest = (e: Event) => {
      const detail = (e as CustomEvent<Partial<ChatToolRequest>>).detail;
      if (!detail || detail.chatId !== chatId || !detail.tool) return;
      handlerRef.current(detail.tool);
    };
    window.addEventListener(CHAT_TOOL_EVENT, onRequest);
    return () => window.removeEventListener(CHAT_TOOL_EVENT, onRequest);
  }, [chatId]);
}

/**
 * A group's topics, and whether the viewer may manage them.
 *
 * Shared by the topics row and the header's tools menu (which needs
 * `canManage` to decide whether to offer "New topic" and "Moderation"), so
 * both read one cached answer instead of each fetching their own.
 */
export function useGroupTopics(chatId: string | null, enabled = true) {
  return useQuery({
    queryKey: ["group-topics", chatId],
    enabled: Boolean(chatId) && enabled,
    staleTime: 20_000,
    queryFn: async () => {
      const res = await fetch(`/api/groups/${encodeURIComponent(chatId!)}/topics`, {
        cache: "no-store",
      });
      if (!res.ok) return { topics: [] as GroupTopicDto[], canManage: false };
      return (await res.json()) as {
        topics: GroupTopicDto[];
        canManage: boolean;
      };
    },
  });
}

/** A group's scheduled events. Shared for the same reason as the topics. */
export function useGroupEvents(chatId: string | null, enabled = true) {
  return useQuery({
    queryKey: ["group-events", chatId],
    enabled: Boolean(chatId) && enabled,
    staleTime: 25_000,
    queryFn: async () => {
      const res = await fetch(`/api/groups/${encodeURIComponent(chatId!)}/events`, {
        cache: "no-store",
      });
      if (!res.ok) return { events: [] as GroupEventDto[], canManage: false };
      return (await res.json()) as {
        events: GroupEventDto[];
        canManage: boolean;
      };
    },
  });
}
