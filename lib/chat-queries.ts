"use client";
import { useEffect, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { DEFAULT_PRIVACY, PENDING_MESSAGE_PREFIX, isPendingMessageId, mergeMessages } from "@/lib/chat-format";
import type {
  ActiveSession,
  ChannelDirectoryEntry,
  ChatSummary,
  ContactSummary,
  GroupDetail,
  GroupRole,
  MessageRow,
  ProfileSummary,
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
  userSearch: (term: string) => ["user-search", term] as const,
  me: ["me"] as const,
  userProfile: (userId: string) => ["user-profile", userId] as const,
  sessions: ["security", "sessions"] as const,
  groupDetail: (chatId: string) => ["group", chatId] as const,
  channelDetail: (chatId: string) => ["channel", chatId] as const,
  contacts: ["contacts"] as const,
  discoverChannels: ["channels", "discover"] as const,
  loginHistory: ["security", "login-history"] as const,
};

// ── Contacts ─────────────────────────────────────────────────────────────────

/** Your saved contacts (address book), newest first. */
export function useContacts() {
  return useQuery({
    queryKey: chatKeys.contacts,
    queryFn: () => getJson<ContactSummary[]>("/api/contacts"),
  });
}

/** Save one MatChat user to your contacts. */
export function useAddContact() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (userId: string) => postJson<{ added: boolean; exists: boolean }>("/api/contacts", { userId }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: chatKeys.contacts });
    },
  });
}

/** Remove a person from your contacts. */
export function useRemoveContact() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (userId: string) => deleteJson<{ removed: boolean }>(`/api/contacts/${encodeURIComponent(userId)}`),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: chatKeys.contacts });
    },
  });
}

export type ImportPersonPayload = { email?: string; username?: string };

export type ImportResult = {
  added: number;
  already: number;
  notFound: number;
  self: number;
  addedIds: string[];
};

/** Import an address book (vCard/CSV); only on-MatChat accounts get saved. */
export function useImportContacts() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (people: ImportPersonPayload[]) =>
      postJson<ImportResult>("/api/contacts", { people }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: chatKeys.contacts });
    },
  });
}

const FULL_THREAD_REFRESH_MS = 15_000;
const lastFullMessageRefresh = new Map<string, number>();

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

async function deleteJson<T>(url: string): Promise<T> {
  const res = await fetch(url, { method: "DELETE" });
  const body = await res.json().catch(() => null);
  if (!res.ok) {
    throw new ApiError(res.status, body?.error ?? `Request failed (${res.status})`);
  }
  return body as T;
}

function replaceMessage(existing: MessageRow[] | undefined, message: MessageRow): MessageRow[] {
  const current = existing ?? [];
  return current.some((m) => m.id === message.id)
    ? current.map((m) => (m.id === message.id ? message : m))
    : mergeMessages(current, [message]);
}

function updateMessageLocally(
  existing: MessageRow[] | undefined,
  messageId: string,
  updater: (message: MessageRow) => MessageRow
): MessageRow[] | undefined {
  if (!existing) return existing;
  return existing.map((message) => (message.id === messageId ? updater(message) : message));
}

function toggleReactionLocally(message: MessageRow, emoji: string): MessageRow {
  const reactions = [...message.reactions];
  const idx = reactions.findIndex((r) => r.emoji === emoji);
  if (idx === -1) {
    reactions.push({ emoji, count: 1, reactedByMe: true });
  } else {
    const current = reactions[idx];
    const nextCount = current.reactedByMe ? current.count - 1 : current.count + 1;
    if (nextCount <= 0) reactions.splice(idx, 1);
    else reactions[idx] = { ...current, count: nextCount, reactedByMe: !current.reactedByMe };
  }
  return { ...message, reactions };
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
      // Pending optimistic rows must never become the poll cursor: the server
      // hasn't seen them, so "anything newer" would silently skip them.
      const last = [...existing].reverse().find((m) => !isPendingMessageId(m.id));

      const baseUrl = `/api/messages?chatId=${encodeURIComponent(chatId)}`;
      const now = Date.now();
      const needsFullRefresh = !last || now - (lastFullMessageRefresh.get(chatId) ?? 0) > FULL_THREAD_REFRESH_MS;
      const url =
        last && !needsFullRefresh
          ? baseUrl +
            `&after=${encodeURIComponent(last.createdAt)}` +
            `&afterId=${encodeURIComponent(last.id)}`
          : baseUrl;

      const fresh = await getJson<MessageRow[]>(url);
      if (needsFullRefresh) lastFullMessageRefresh.set(chatId, now);

      // Initial/full refreshes replace recent metadata; cursor polls merge in new rows.
      // Either way, optimistic pending rows survive until their own mutation settles.
      const pending = existing.filter((m) => isPendingMessageId(m.id));
      return last && !needsFullRefresh ? mergeMessages(existing, fresh) : mergeMessages(fresh, pending);
    },
  });
}

/** Send a message and splice it into the thread without waiting for a poll. */
export type AttachmentPayload = {
  type: string;
  key?: string | null;
  url: string;
  filename?: string | null;
  size?: number | null;
  mimeType?: string | null;
  width?: number | null;
  height?: number | null;
  duration?: number | null;
};

export type SendMessageInput = string | {
  content?: string;
  replyToId?: string | null;
  type?: string;
  attachments?: AttachmentPayload[];
};

export function useSendMessage(chatId: string | null, currentUserId?: string) {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: (input: SendMessageInput) => {
      const payload = typeof input === "string" ? { chatId, content: input } : { chatId, ...input };
      return postJson<MessageRow>("/api/messages", payload);
    },
    // Optimistic: the message appears in the thread instantly as a pending row
    // and is swapped for the server's row (or removed, with the draft
    // restored by the caller) the moment the request settles.
    onMutate: async (input) => {
      if (!chatId) return { tempId: null, previous: undefined };
      const key = chatKeys.messages(chatId);
      const previous = queryClient.getQueryData<MessageRow[]>(key);

      // Reuse my own sender identity from an earlier message so the pending
      // bubble shows the right name/avatar before the server row arrives.
      const myLast = currentUserId
        ? [...(previous ?? [])].reverse().find((m) => m.senderId === currentUserId)
        : undefined;
      const senderId = currentUserId ?? myLast?.senderId;
      if (!senderId) return { tempId: null, previous };

      const payload = typeof input === "string" ? { content: input } : input;
      const tempId = `${PENDING_MESSAGE_PREFIX}${crypto.randomUUID()}`;
      const pending: MessageRow = {
        id: tempId,
        chatId,
        senderId,
        content: payload.content ?? null,
        type: payload.type ?? (payload.attachments?.length ? payload.attachments[0].type : "text"),
        replyToId: payload.replyToId ?? null,
        replyTo: null,
        reactions: [],
        attachments: (payload.attachments ?? []).map((a, i) => ({
          id: `${tempId}-a${i}`,
          type: a.type,
          key: a.key ?? null,
          url: a.url,
          filename: a.filename ?? null,
          size: a.size ?? null,
          mimeType: a.mimeType ?? null,
          width: a.width ?? null,
          height: a.height ?? null,
          duration: a.duration ?? null,
        })),
        editedAt: null,
        deletedAt: null,
        pinnedAt: null,
        createdAt: new Date().toISOString(),
        senderUsername: myLast?.senderUsername ?? null,
        senderName: myLast?.senderName ?? null,
        senderImage: myLast?.senderImage ?? null,
      };

      await queryClient.cancelQueries({ queryKey: key });
      queryClient.setQueryData<MessageRow[]>(key, (prev) => [...(prev ?? []), pending]);
      return { tempId, previous };
    },
    onError: (_err, _vars, ctx) => {
      if (!chatId || !ctx?.tempId) return;
      queryClient.setQueryData<MessageRow[]>(chatKeys.messages(chatId), (prev) =>
        (prev ?? []).filter((m) => m.id !== ctx.tempId)
      );
    },
    onSuccess: (message, _vars, ctx) => {
      if (!chatId) return;
      const key = chatKeys.messages(chatId);
      queryClient.setQueryData<MessageRow[]>(key, (prev) => {
        const withoutTemp = ctx?.tempId ? (prev ?? []).filter((m) => m.id !== ctx.tempId) : prev ?? [];
        return mergeMessages(withoutTemp, [message]);
      });
      // The chat's position and preview in the sidebar just changed.
      queryClient.invalidateQueries({ queryKey: chatKeys.chats });
    },
  });
}

export function useEditMessage(chatId: string | null) {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: ({ messageId, content }: { messageId: string; content: string }) =>
      patchJson<MessageRow>(`/api/messages/${encodeURIComponent(messageId)}`, { content }),
    onMutate: async ({ messageId, content }) => {
      if (!chatId) return { previous: undefined };
      const key = chatKeys.messages(chatId);
      await queryClient.cancelQueries({ queryKey: key });
      const previous = queryClient.getQueryData<MessageRow[]>(key);
      queryClient.setQueryData<MessageRow[]>(key, (prev) =>
        updateMessageLocally(prev, messageId, (message) => ({
          ...message,
          content,
          editedAt: new Date().toISOString(),
        }))
      );
      return { previous };
    },
    onError: (_err, _vars, context) => {
      if (!chatId || !context?.previous) return;
      queryClient.setQueryData(chatKeys.messages(chatId), context.previous);
    },
    onSuccess: (message) => {
      if (!chatId) return;
      queryClient.setQueryData<MessageRow[]>(chatKeys.messages(chatId), (prev) => replaceMessage(prev, message));
    },
  });
}

export function useDeleteMessage(chatId: string | null) {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: (messageId: string) => deleteJson<MessageRow>(`/api/messages/${encodeURIComponent(messageId)}`),
    onMutate: async (messageId) => {
      if (!chatId) return { previous: undefined };
      const key = chatKeys.messages(chatId);
      await queryClient.cancelQueries({ queryKey: key });
      const previous = queryClient.getQueryData<MessageRow[]>(key);
      queryClient.setQueryData<MessageRow[]>(key, (prev) =>
        updateMessageLocally(prev, messageId, (message) => ({
          ...message,
          content: null,
          deletedAt: new Date().toISOString(),
        }))
      );
      return { previous };
    },
    onError: (_err, _vars, context) => {
      if (!chatId || !context?.previous) return;
      queryClient.setQueryData(chatKeys.messages(chatId), context.previous);
    },
    onSuccess: (message) => {
      if (!chatId) return;
      queryClient.setQueryData<MessageRow[]>(chatKeys.messages(chatId), (prev) => replaceMessage(prev, message));
      queryClient.invalidateQueries({ queryKey: chatKeys.chats });
    },
  });
}

export function useToggleReaction(chatId: string | null) {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: ({ messageId, emoji }: { messageId: string; emoji: string }) =>
      postJson<MessageRow>(`/api/messages/${encodeURIComponent(messageId)}/reactions`, { emoji }),
    onMutate: async ({ messageId, emoji }) => {
      if (!chatId) return { previous: undefined };
      const key = chatKeys.messages(chatId);
      await queryClient.cancelQueries({ queryKey: key });
      const previous = queryClient.getQueryData<MessageRow[]>(key);
      queryClient.setQueryData<MessageRow[]>(key, (prev) =>
        updateMessageLocally(prev, messageId, (message) => toggleReactionLocally(message, emoji))
      );
      return { previous };
    },
    onError: (_err, _vars, context) => {
      if (!chatId || !context?.previous) return;
      queryClient.setQueryData(chatKeys.messages(chatId), context.previous);
    },
    onSuccess: (message) => {
      if (!chatId) return;
      queryClient.setQueryData<MessageRow[]>(chatKeys.messages(chatId), (prev) => replaceMessage(prev, message));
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

/** Update my public profile fields. Refetches /api/me on success. */
export function useUpdateMe() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (fields: {
      displayName?: string;
      bio?: string;
      image?: string | null;
      status?: string;
      pronouns?: string;
      location?: string;
      website?: string;
    }) => patchJson<ProfileSummary>("/api/me", fields),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: chatKeys.me });
    },
  });
}

export type SettingsPayload = {
  lastSeen?: "everyone" | "contacts" | "nobody";
  readReceipts?: boolean;
  notificationsEnabled?: boolean;
};

/**
 * Update privacy + notification preferences. Refetches /api/me so the whole UI
 * (headers, chat list, presence) reflects the new settings.
 */
export function useUpdateSettings() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (fields: SettingsPayload) =>
      patchJson<ProfileSummary>("/api/settings", fields),
    // Optimistic: reflect the change immediately, roll back on error.
    onMutate: async (fields) => {
      await queryClient.cancelQueries({ queryKey: chatKeys.me });
      const previous = queryClient.getQueryData<ProfileSummary>(chatKeys.me);
      queryClient.setQueryData<ProfileSummary | undefined>(chatKeys.me, (old) => {
        if (!old) return old;
        const cur = old.privacy ?? DEFAULT_PRIVACY;
        const privacy = {
          lastSeen: fields.lastSeen ?? cur.lastSeen,
          readReceipts: fields.readReceipts ?? cur.readReceipts,
        };
        return {
          ...old,
          privacy,
          notificationsEnabled: fields.notificationsEnabled ?? old.notificationsEnabled ?? true,
        };
      });
      return { previous };
    },
    onError: (_err, _vars, ctx) => {
      if (ctx?.previous) queryClient.setQueryData(chatKeys.me, ctx.previous);
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: chatKeys.me });
    },
  });
}

/** The signed-in user's active sessions (Security → Active sessions). */
export function useSessions() {
  return useQuery({
    queryKey: chatKeys.sessions,
    queryFn: () => getJson<{ sessions: ActiveSession[] }>("/api/security/sessions"),
  });
}

export type ChangePasswordPayload = { currentPassword: string; newPassword: string };

/** Change password. Throws ApiError with a readable message on failure. */
export function useChangePassword() {
  return useMutation({
    mutationFn: (fields: ChangePasswordPayload) =>
      postJson<{ ok: boolean }>("/api/security/password", fields),
  });
}

/** Sign one device/session out. Refreshes the session list on success. */
export function useRevokeSession() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (sessionId: string) =>
      postJson<{ ok: boolean }>("/api/security/sessions/revoke", { sessionId }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: chatKeys.sessions });
    },
  });
}

/** Log out every other device, keeping the current one signed in. */
export function useRevokeOtherSessions() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: () =>
      postJson<{ ok: boolean; revokedCount: number }>("/api/security/sessions/revoke-others", {}),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: chatKeys.sessions });
    },
  });
}

/** Create a new group with the caller as owner. Refreshes the chat list. */
export function useCreateGroup() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (fields: { name: string; memberIds: string[] }) =>
      postJson<{ id: string }>("/api/groups", fields),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: chatKeys.chats });
    },
  });
}

/** Group detail (members + my role). Only meaningful for a group chat you're in. */
export function useGroupDetail(chatId: string | null) {
  return useQuery({
    queryKey: chatKeys.groupDetail(chatId ?? ""),
    queryFn: () => getJson<GroupDetail>(`/api/groups/${encodeURIComponent(chatId!)}`),
    enabled: !!chatId,
  });
}

/** Refresh both the group detail and the chat list after any group change. */
function invalidateGroup(queryClient: ReturnType<typeof useQueryClient>, chatId: string) {
  queryClient.invalidateQueries({ queryKey: chatKeys.groupDetail(chatId) });
  queryClient.invalidateQueries({ queryKey: chatKeys.chats });
}

/** Rename a group (owner). */
export function useRenameGroup(chatId: string | null) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (name: string) => patchJson<GroupDetail>(`/api/groups/${encodeURIComponent(chatId!)}`, { name }),
    onSuccess: () => chatId && invalidateGroup(queryClient, chatId),
  });
}

/** Add members to a group (owner). */
export function useAddMembers(chatId: string | null) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (memberIds: string[]) =>
      postJson<GroupDetail>(`/api/groups/${encodeURIComponent(chatId!)}/members`, { memberIds }),
    onSuccess: () => chatId && invalidateGroup(queryClient, chatId),
  });
}

/**
 * Remove a member or leave (memberId = current user). Resolves true when the
 * caller left (and is therefore no longer in the group).
 */
export function useRemoveMember(chatId: string | null) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (memberId: string) => {
      const res = await fetch(`/api/groups/${encodeURIComponent(chatId!)}/members/${encodeURIComponent(memberId)}`, {
        method: "DELETE",
      });
      const body = await res.json().catch(() => null);
      if (!res.ok) {
        throw new ApiError(res.status, body?.error ?? `Request failed (${res.status})`);
      }
      return { left: !!body?.left };
    },
    onSuccess: () => chatId && invalidateGroup(queryClient, chatId),
  });
}

// ── Channels (broadcast) ─────────────────────────────────────────────────────

/** Create a broadcast channel (owner = caller). */
export function useCreateChannel() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (fields: { name: string; description?: string; memberIds?: string[] }) =>
      postJson<{ id: string }>("/api/channels", fields),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: chatKeys.chats });
    },
  });
}

/** Channel detail (subscribers + my role). Members only. */
export function useChannelDetail(chatId: string | null) {
  return useQuery({
    queryKey: chatKeys.channelDetail(chatId ?? ""),
    queryFn: () => getJson<GroupDetail>(`/api/channels/${encodeURIComponent(chatId!)}`),
    enabled: !!chatId,
  });
}

function invalidateChannel(queryClient: ReturnType<typeof useQueryClient>, chatId: string) {
  queryClient.invalidateQueries({ queryKey: chatKeys.channelDetail(chatId) });
  queryClient.invalidateQueries({ queryKey: chatKeys.chats });
}

/** Rename a channel (owner). */
export function useRenameChannel(chatId: string | null) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (name: string) =>
      patchJson<GroupDetail>(`/api/channels/${encodeURIComponent(chatId!)}`, { name }),
    onSuccess: () => chatId && invalidateChannel(queryClient, chatId),
  });
}

/** Add subscribers to a channel (owner). */
export function useAddChannelMembers(chatId: string | null) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (memberIds: string[]) =>
      postJson<GroupDetail>(`/api/channels/${encodeURIComponent(chatId!)}/members`, { memberIds }),
    onSuccess: () => chatId && invalidateChannel(queryClient, chatId),
  });
}

/** Remove a subscriber or unsubscribe (memberId = me). */
export function useRemoveChannelMember(chatId: string | null) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (memberId: string) => {
      const res = await fetch(
        `/api/channels/${encodeURIComponent(chatId!)}/members/${encodeURIComponent(memberId)}`,
        { method: "DELETE" }
      );
      const body = await res.json().catch(() => null);
      if (!res.ok) {
        throw new ApiError(res.status, body?.error ?? `Request failed (${res.status})`);
      }
      return { left: !!body?.left };
    },
    onSuccess: () => chatId && invalidateChannel(queryClient, chatId),
  });
}

/** Presence heartbeat interval. */
const PRESENCE_INTERVAL_MS = 25_000;

/**
 * While the authenticated shell is mounted, ping /api/presence now, on window
 * focus/visibility, and every ~25s so your contacts see you as online and your
 * own last-seen stays current. Errors are swallowed (best-effort presence).
 */
export function usePresenceHeartbeat() {
  useEffect(() => {
    const beat = () => {
      void fetch("/api/presence", { method: "POST", cache: "no-store" }).catch(() => {});
    };

    beat();
    const id = window.setInterval(beat, PRESENCE_INTERVAL_MS);
    const onFocus = () => beat();
    window.addEventListener("focus", onFocus);
    document.addEventListener("visibilitychange", onFocus);
    return () => {
      window.clearInterval(id);
      window.removeEventListener("focus", onFocus);
      document.removeEventListener("visibilitychange", onFocus);
    };
  }, []);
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

// ── Channels: directory, join, delete ───────────────────────────────────────

/** Public broadcast channels the caller can join (not yet subscribed). */
export function useDiscoverChannels() {
  return useQuery({
    queryKey: chatKeys.discoverChannels,
    queryFn: () => getJson<ChannelDirectoryEntry[]>("/api/channels"),
  });
}

/** Subscribe the caller to a public channel. Refreshes chats + directory. */
export function useJoinChannel() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (chatId: string) => postJson<{ joined: boolean }>(`/api/channels/${encodeURIComponent(chatId)}/join`, {}),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: chatKeys.chats });
      queryClient.invalidateQueries({ queryKey: chatKeys.discoverChannels });
    },
  });
}

/**
 * Delete a group or channel the caller owns. `kind` selects which endpoint.
 * After success the chat no longer exists for anyone.
 */
export function useDeleteChat(kind: "group" | "channel") {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (chatId: string) =>
      deleteJson<{ ok: boolean }>(`/api/${kind}s/${encodeURIComponent(chatId)}`),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: chatKeys.chats });
      if (kind === "channel") queryClient.invalidateQueries({ queryKey: chatKeys.discoverChannels });
    },
  });
}

// ── Groups: roles ────────────────────────────────────────────────────────────

/** Owner promotes/demotes a member's role (admin | member). */
export function useSetMemberRole(chatId: string | null) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ memberId, role }: { memberId: string; role: GroupRole }) =>
      patchJson<GroupDetail>(
        `/api/groups/${encodeURIComponent(chatId!)}/members/${encodeURIComponent(memberId)}`,
        { role }
      ),
    onSuccess: () => chatId && invalidateGroup(queryClient, chatId),
  });
}

// ── Message pinning ──────────────────────────────────────────────────────────

/** Pin or unpin a message in the given chat. */
export function usePinMessage(chatId: string | null) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ messageId, pinned }: { messageId: string; pinned: boolean }) =>
      postJson<{ message: MessageRow | null }>(`/api/messages/${encodeURIComponent(messageId)}/pin`, {
        pinned,
      }),
    onMutate: async ({ messageId, pinned }) => {
      if (!chatId) return { previous: undefined };
      const key = chatKeys.messages(chatId);
      await queryClient.cancelQueries({ queryKey: key });
      const previous = queryClient.getQueryData<MessageRow[]>(key);
      queryClient.setQueryData<MessageRow[]>(key, (prev) =>
        updateMessageLocally(prev, messageId, (message) => ({
          ...message,
          pinnedAt: pinned ? new Date().toISOString() : null,
        }))
      );
      return { previous };
    },
    onError: (_err, _vars, context) => {
      if (!chatId || !context?.previous) return;
      queryClient.setQueryData(chatKeys.messages(chatId), context.previous);
    },
    onSuccess: (data) => {
      if (!chatId || !data.message) return;
      queryClient.setQueryData<MessageRow[]>(chatKeys.messages(chatId), (prev) =>
        replaceMessage(prev, data.message!)
      );
    },
  });
}

// ── Contacts: editing ────────────────────────────────────────────────────────

/** Set a saved contact's private nickname/note. */
export function useUpdateContact() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (vars: { userId: string; nickname?: string; note?: string }) =>
      patchJson<{ ok: boolean }>(`/api/contacts/${encodeURIComponent(vars.userId)}`, {
        nickname: vars.nickname,
        note: vars.note,
      }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: chatKeys.contacts });
    },
  });
}

// ── Security: account + login history ────────────────────────────────────────

export type LoginHistoryEntry = {
  id: string;
  method: string;
  ipAddress: string | null;
  userAgent: string | null;
  createdAt: string;
};

/** The signed-in user's recent sign-in history. */
export function useLoginHistory() {
  return useQuery({
    queryKey: chatKeys.loginHistory,
    queryFn: () => getJson<LoginHistoryEntry[]>("/api/security/login-history"),
  });
}

/** Permanently delete the signed-in account (after explicit confirmation). */
export function useDeleteAccount() {
  return useMutation({
    mutationFn: (payload: { confirmation: string; password: string }) =>
      postJson<{ ok: boolean }>("/api/security/account", payload),
  });
}
