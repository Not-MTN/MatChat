"use client";
import { useEffect, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { mergeMessages } from "@/lib/chat-format";
import type { ChatSummary, MessageRow, ProfileSummary, UserSummary } from "@/lib/chat-format";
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

  return useQuery({
    queryKey: key,
    enabled: !!chatId,
    refetchInterval: MESSAGES_POLL_MS,
    refetchIntervalInBackground: false,
    queryFn: async () => {
      if (!chatId) return [];

      const existing = queryClient.getQueryData<MessageRow[]>(key) ?? [];
      const last = existing[existing.length - 1];

      const url = last
        ? `/api/messages?chatId=${encodeURIComponent(chatId)}` +
          `&after=${encodeURIComponent(last.createdAt)}` +
          `&afterId=${encodeURIComponent(last.id)}`
        : `/api/messages?chatId=${encodeURIComponent(chatId)}`;

      const fresh = await getJson<MessageRow[]>(url);

      // Initial load replaces the cache; polls merge into it.
      return last ? mergeMessages(existing, fresh) : fresh;
    },
  });
}

/** Send a message and splice it into the thread without waiting for a poll. */
export function useSendMessage(chatId: string | null) {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: (content: string) => postJson<MessageRow>("/api/messages", { chatId, content }),
    onSuccess: (message) => {
      if (!chatId) return;
      const key = chatKeys.messages(chatId);
      queryClient.setQueryData<MessageRow[]>(key, (prev) => mergeMessages(prev ?? [], [message]));
      // The chat's position and preview in the sidebar just changed.
      queryClient.invalidateQueries({ queryKey: chatKeys.chats });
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
