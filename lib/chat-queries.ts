"use client";
import { useEffect, useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { applyReactionToggle, mergeMessages } from "@/lib/chat-format";
import type {
  ChatSummary,
  MessageReaction,
  MessageRow,
  ProfileSummary,
  ReactionMap,
  UserSummary,
} from "@/lib/chat-format";
import {
  CHATS_POLL_MS,
  MESSAGES_POLL_MS,
  MIN_SEARCH_QUERY,
  SEARCH_DEBOUNCE_MS,
} from "@/lib/constants";

/**
 * Client data layer — this is what makes conversations live.
 *
 * There is no push transport yet (pusher and socket.io are dependencies but were
 * never wired up), so liveness comes from cursor-based polling:
 *
 *   • an open thread asks "anything newer than my last message?" every
 *     MESSAGES_POLL_MS, and the answer is normally an empty array
 *   • the chat list refreshes more lazily on CHATS_POLL_MS
 *   • both pause when the tab is backgrounded, so idle clients cost nothing
 *
 * Polling uses the (createdAt, id) keyset cursor rather than re-fetching the
 * whole thread, which keeps the steady-state payload near zero regardless of how
 * long a conversation runs.
 *
 * Swapping in a real push transport later means calling
 * queryClient.invalidateQueries (or setQueryData) from a socket handler instead
 * of on an interval — the components would not change.
 */

export const chatKeys = {
  chats: ["chats"] as const,
  messages: (chatId: string) => ["messages", chatId] as const,
  reactions: (chatId: string) => ["reactions", chatId] as const,
  userSearch: (term: string) => ["user-search", term] as const,
  me: ["me"] as const,
  userProfile: (userId: string) => ["user-profile", userId] as const,
};

export class ApiError extends Error {
  readonly status: number;
  constructor(status: number, message: string) {
    super(message);
    this.name = "ApiError";
    this.status = status;
  }
}

async function getJson<T>(url: string): Promise<T> {
  const res = await fetch(url);
  const body = await res.json().catch(() => null);
  if (!res.ok) {
    throw new ApiError(res.status, body?.error ?? `Request failed (${res.status})`);
  }
  return body as T;
}

async function patchJson<T>(url: string, payload: unknown): Promise<T> {
  const res = await fetch(url, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
  const body = await res.json().catch(() => null);
  if (!res.ok) {
    throw new ApiError(res.status, body?.error ?? `Request failed (${res.status})`);
  }
  return body as T;
}

async function deleteJson<T>(url: string): Promise<T> {
  const res = await fetch(url, { method: "DELETE" });
  const body = await res.json().catch(() => null);
  if (!res.ok) {
    throw new ApiError(res.status, body?.error ?? `Request failed (${res.status})`);
  }
  return body as T;
}

async function postJson<T>(url: string, payload: unknown): Promise<T> {
  const res = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
  const body = await res.json().catch(() => null);
  if (!res.ok) {
    throw new ApiError(res.status, body?.error ?? `Request failed (${res.status})`);
  }
  return body as T;
}

/** The caller's conversations, most recently active first. */
export function useChats() {
  return useQuery({
    queryKey: chatKeys.chats,
    queryFn: () => getJson<ChatSummary[]>("/api/chats"),
    refetchInterval: CHATS_POLL_MS,
    refetchIntervalInBackground: false,
  });
}

/**
 * Messages for one thread, kept current by cursor polling.
 *
 * The first fetch loads the most recent page; every subsequent poll passes the
 * newest message it has as the cursor and appends whatever comes back.
 */
export function useMessages(chatId: string | null) {
  const queryClient = useQueryClient();
  const key = chatKeys.messages(chatId ?? "");
  // When the last poll ran, used to ask for edits/deletes since then.
  const lastPollAt = useRef<string | null>(null);

  return useQuery({
    queryKey: key,
    enabled: !!chatId,
    refetchInterval: MESSAGES_POLL_MS,
    refetchIntervalInBackground: false,
    queryFn: async () => {
      if (!chatId) return [];

      const existing = queryClient.getQueryData<MessageRow[]>(key) ?? [];
      const last = existing[existing.length - 1];
      const startedAt = new Date().toISOString();

      let url = `/api/messages?chatId=${encodeURIComponent(chatId)}`;
      if (last) {
        url +=
          `&after=${encodeURIComponent(last.createdAt)}` +
          `&afterId=${encodeURIComponent(last.id)}`;
        // Ask for revisions to rows we already hold. Without this an edit or a
        // delete stays invisible until reload, because the forward cursor only
        // ever moves towards newer messages.
        if (lastPollAt.current) {
          url += `&revisionsSince=${encodeURIComponent(lastPollAt.current)}`;
        }
      }

      const fresh = await getJson<MessageRow[]>(url);
      // Only advance the watermark once the response is in, so a failed request
      // cannot skip a window of edits.
      lastPollAt.current = startedAt;

      // Initial load replaces the cache; polls merge into it (mergeMessages
      // both appends new rows and replaces revised ones).
      return last ? mergeMessages(existing, fresh) : fresh;
    },
  });
}

/** Send a message (optionally as a reply) and splice it into the thread. */
export function useSendMessage(chatId: string | null) {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: ({ content, replyToId }: { content: string; replyToId?: string | null }) =>
      postJson<MessageRow>("/api/messages", { chatId, content, replyToId: replyToId ?? null }),
    onSuccess: (message) => {
      if (!chatId) return;
      const key = chatKeys.messages(chatId);
      queryClient.setQueryData<MessageRow[]>(key, (prev) => mergeMessages(prev ?? [], [message]));
      // The chat's position and preview in the sidebar just changed.
      queryClient.invalidateQueries({ queryKey: chatKeys.chats });
    },
  });
}

/** Edit one of my messages; the updated row replaces the cached one. */
export function useEditMessage(chatId: string | null) {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: ({ messageId, content }: { messageId: string; content: string }) =>
      patchJson<MessageRow>(`/api/messages/${encodeURIComponent(messageId)}`, { content }),
    onSuccess: (message) => {
      if (!chatId) return;
      queryClient.setQueryData<MessageRow[]>(chatKeys.messages(chatId), (prev) =>
        mergeMessages(prev ?? [], [message])
      );
      queryClient.invalidateQueries({ queryKey: chatKeys.chats });
    },
  });
}

/** Delete one of my messages; the tombstone replaces the cached row. */
export function useDeleteMessage(chatId: string | null) {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: (messageId: string) =>
      deleteJson<MessageRow>(`/api/messages/${encodeURIComponent(messageId)}`),
    onSuccess: (message) => {
      if (!chatId) return;
      queryClient.setQueryData<MessageRow[]>(chatKeys.messages(chatId), (prev) =>
        mergeMessages(prev ?? [], [message])
      );
      queryClient.invalidateQueries({ queryKey: chatKeys.chats });
    },
  });
}

/**
 * Pin, mute, or mark a conversation read.
 *
 * Marking read is fired when a thread is opened and when new messages land
 * while it is focused, so the sidebar badge clears on its own.
 */
export function useChatFlags() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: ({
      chatId,
      ...flags
    }: {
      chatId: string;
      isPinned?: boolean;
      isMuted?: boolean;
      read?: true;
    }) => patchJson<{ ok: true }>(`/api/chats/${encodeURIComponent(chatId)}`, flags),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: chatKeys.chats });
    },
  });
}

/**
 * Reaction tallies for every message currently rendered in a thread.
 *
 * One batched request per poll rather than one per bubble — see the GET handler
 * in app/api/reactions/route.ts. It piggybacks on the message list: when the
 * thread has no messages the query stays disabled and costs nothing.
 */
export function useReactions(chatId: string | null, messageIds: string[]) {
  // A stable string key means the query only refetches when the *set* of
  // messages changes, not on every render that produces a new array instance.
  const idsKey = messageIds.join(",");

  return useQuery({
    queryKey: [...chatKeys.reactions(chatId ?? ""), idsKey],
    enabled: !!chatId && messageIds.length > 0,
    refetchInterval: MESSAGES_POLL_MS * 2,
    refetchIntervalInBackground: false,
    placeholderData: (previous) => previous,
    queryFn: () =>
      getJson<ReactionMap>(`/api/reactions?messageIds=${encodeURIComponent(idsKey)}`),
  });
}

/**
 * Toggle a reaction, updating the chip instantly.
 *
 * The optimistic update runs applyReactionToggle — the same pure rule the
 * server applies — against every cached reaction query for this chat, so the
 * chip animates immediately and the authoritative tally from the response
 * simply confirms it. On error the previous cache is restored.
 */
export function useToggleReaction(chatId: string | null) {
  const queryClient = useQueryClient();
  const prefix = chatKeys.reactions(chatId ?? "");

  /** Rewrite every cached page of reactions for this chat. */
  const patch = (messageId: string, next: (list: MessageReaction[] | undefined) => MessageReaction[]) => {
    queryClient.setQueriesData<ReactionMap>({ queryKey: prefix }, (prev) => {
      if (!prev) return prev;
      return { ...prev, [messageId]: next(prev[messageId]) };
    });
  };

  return useMutation({
    mutationFn: ({ messageId, emoji }: { messageId: string; emoji: string }) =>
      postJson<{ messageId: string; reactions: MessageReaction[] }>("/api/reactions", {
        messageId,
        emoji,
      }),

    onMutate: async ({ messageId, emoji }) => {
      await queryClient.cancelQueries({ queryKey: prefix });
      const snapshot = queryClient.getQueriesData<ReactionMap>({ queryKey: prefix });
      patch(messageId, (list) => applyReactionToggle(list, emoji));
      return { snapshot };
    },

    onError: (_err, _vars, context) => {
      for (const [key, data] of context?.snapshot ?? []) {
        queryClient.setQueryData(key, data);
      }
    },

    onSuccess: ({ messageId, reactions }) => {
      patch(messageId, () => reactions);
    },
  });
}

/** The signed-in user's profile (used by the menu, sidebar and profile sheet). */
export function useMe() {
  return useQuery({
    queryKey: chatKeys.me,
    queryFn: () => getJson<ProfileSummary>("/api/me"),
  });
}

/** Update my display name / bio / avatar. Refetches /api/me on success. */
export function useUpdateMe() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (fields: { displayName?: string; bio?: string; image?: string | null }) =>
      patchJson<ProfileSummary>("/api/me", fields),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: chatKeys.me });
    },
  });
}

/** A contact's public profile for the profile drawer. */
export function useUserProfile(userId: string | null) {
  return useQuery({
    queryKey: chatKeys.userProfile(userId ?? ""),
    queryFn: () => getJson<ProfileSummary>(`/api/users/${encodeURIComponent(userId!)}`),
    enabled: !!userId,
  });
}

/** Find or create a direct chat with someone. */
export function useCreateChat() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: (userId: string) =>
      postJson<{ id: string; existed: boolean }>("/api/chats", { userId }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: chatKeys.chats });
    },
  });
}

/** Debounced user search; keeps the previous results on screen while typing. */
export function useSearchUsers(rawQuery: string) {
  const term = useDebouncedValue(rawQuery.trim(), SEARCH_DEBOUNCE_MS);

  return useQuery({
    queryKey: chatKeys.userSearch(term),
    queryFn: () => getJson<UserSummary[]>(`/api/users/search?q=${encodeURIComponent(term)}`),
    enabled: term.length >= MIN_SEARCH_QUERY,
    staleTime: 30_000,
    placeholderData: (previous) => previous,
  });
}

/** Settles to `value` after it has stopped changing for `delayMs`. */
export function useDebouncedValue<T>(value: T, delayMs: number): T {
  const [debounced, setDebounced] = useState(value);

  useEffect(() => {
    const timer = setTimeout(() => setDebounced(value), delayMs);
    return () => clearTimeout(timer);
  }, [value, delayMs]);

  return debounced;
}
