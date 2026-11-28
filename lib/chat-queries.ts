"use client";
import {
  useCallback,
  useEffect,
  useMemo,
  useReducer,
  useRef,
  useState,
  type Dispatch,
  type SetStateAction,
} from "react";
import {
  useMutation,
  useQuery,
  useQueryClient,
  type QueryClient,
} from "@tanstack/react-query";
import { DEFAULT_PRIVACY, TEMP_ID_PREFIX, isTempId, mergeMessages } from "@/lib/chat-format";
import { getActiveChatTopic, useActiveChatTopic } from "@/lib/active-topic-store";
import type {
  ThreadPage,
  ActiveSession,
  ChannelDirectoryEntry,
  ChatLastMessage,
  ChatSummary,
  ContactSummary,
  GroupDetail,
  GroupRole,
  MessageRow,
  ProfileSummary,
  UserSummary,
  ChatInvite,
  ReadByResult,
} from "@/lib/chat-format";
import type {
  AvatarDecorationId,
  MutualContactSummary,
  MutualGroupSummary,
  PresenceMode,
} from "@/lib/discord-profile";
import {
  DEFAULT_MESSAGES_PER_PAGE,
  CHATS_IDLE_POLL_MS,
  CHATS_POLL_MS,
  MESSAGES_IDLE_POLL_MS,
  MESSAGES_POLL_MS,
  PRESENCE_HEARTBEAT_MS,
  MIN_SEARCH_QUERY,
  SEARCH_DEBOUNCE_MS,
} from "@/lib/constants";
import { useRealtimeStatus } from "@/lib/realtime-client";
import { loadLocalPrefs } from "@/lib/app-prefs";
import { decryptSecretRow, decryptSecretRows } from "@/lib/secret-chat";
import { SECRET_DEVICES_CHANGED } from "@/lib/secret-envelope";
import {
  clearSecretIndex,
  indexSecretMessages,
  searchSecretIndex,
  subscribeSecretIndex,
  type SecretSearchEntry,
} from "@/lib/secret-search-index";
import { undoLabelFor, undoWindowMs, useUndoGate } from "@/lib/undo-send";
import { useCurrentUserId, useOfflineCacheEnabled } from "@/lib/current-user";
import { loadOfflineMessages, saveOfflineMessages } from "@/lib/offline-messages";
import { listQueuedSends, saveQueuedSend, removeQueuedSend, notifyQueueChanged } from "@/lib/offline-send-queue";

/**
 * Client data layer — this is what makes conversations live.
 *
 * Liveness is push-first with a polling floor:
 *
 *   • ONE SSE connection (/api/events, see lib/realtime-client.ts) tells the app
 *     which chat changed; the hooks below react by refetching through the same
 *     authorized REST endpoints they always used. The stream never carries
 *     message content, so nothing about authorization changes.
 *   • Polling still exists, but backs off to MESSAGES_IDLE_POLL_MS /
 *     CHATS_IDLE_POLL_MS while the stream is connected, and snaps back to the
 *     original fast intervals the moment it drops. A proxy that eats
 *     text/event-stream therefore degrades to exactly the previous behaviour
 *     instead of a dead app.
 *   • Everything still pauses when the tab is backgrounded
 *     (refetchIntervalInBackground: false), so idle clients cost nothing.
 *
 * Refetching uses the (createdAt, id) keyset cursor rather than re-reading the
 * whole thread, which keeps the steady-state payload near zero regardless of how
 * long a conversation runs.
 */

export const chatKeys = {
  chats: ["chats"] as const,
  messages: (chatId: string) => ["messages", chatId] as const,
  userSearch: (term: string) => ["user-search", term] as const,
  messageSearch: (term: string, filters: MessageSearchFilters = {}) =>
    [
      "message-search",
      term,
      filters.chatId ?? "",
      filters.from ?? "",
      filters.has ?? "",
      filters.after ?? "",
      filters.before ?? "",
    ] as const,
  pinned: (chatId: string) => ["pinned", chatId] as const,
  /** A secret chat's safety-number check (this device vs the published keys). */
  secretIdentity: (chatId: string) => ["secret-identity", chatId] as const,
  /**
   * One thread page. Keyed by the CHAT as well as the root, so a realtime frame for
   * the chat can invalidate every open thread of that chat with one prefix match —
   * a root-keyed key alone would have to know which chat a root belongs to, which is
   * the fact the client is trying to find out by fetching.
   */
  thread: (chatId: string, rootId: string, cursor: string) =>
    ["thread", chatId, rootId, cursor] as const,
  me: ["me"] as const,
  userProfile: (userId: string) => ["user-profile", userId] as const,
  userMutuals: (userId: string) => ["user-profile", userId, "mutuals"] as const,
  sessions: ["security", "sessions"] as const,
  groupDetail: (chatId: string) => ["group", chatId] as const,
  groupInvites: (chatId: string) => ["group", chatId, "invites"] as const,
  channelInvites: (chatId: string) => ["channel", chatId, "invites"] as const,
  channelDetail: (chatId: string) => ["channel", chatId] as const,
  contacts: ["contacts"] as const,
  discoverChannels: ["channels", "discover"] as const,
  loginHistory: ["security", "login-history"] as const,
  /**
   * Keyed by the exact set of URLs asked for, not per URL: the preview endpoint
   * is a batch, and one chat page usually contains the same handful of links in
   * several messages. A per-URL key would fire one request per message.
   */
  linkPreviews: (urls: readonly string[]) => ["link-previews", urls.join("\n")] as const,
  /**
   * A poll's tally lives here, not in the message row, and the key is prefixed
   * `["poll"]` so a realtime frame can invalidate every open one with a single
   * call — react-query refetches only the bubbles actually on screen.
   */
  poll: (pollId: string) => ["poll", pollId] as const,
  draft: (chatId: string) => ["draft", chatId] as const,
  messageEdits: (messageId: string) => ["message-edits", messageId] as const,
  readBy: (chatId: string, messageId: string) => ["read-by", chatId, messageId] as const,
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

/** One cached link preview, as the server's outcome code describes it. */
export interface LinkPreviewResult {
  requested: string;
  url: string;
  outcome: "ok" | "dead" | "blocked";
  title?: string;
  description?: string;
  siteName?: string;
  /** A path on our own origin (see app/api/links/image). */
  imageUrl?: string;
}

/**
 * Previews for the links in a set of messages.
 *
 * `retry: false` and a day of freshness are both load-bearing: a refused or
 * dead host is a *result*, and re-asking on every re-render would turn a closed
 * third-party site into an endless outbound dialler. The server caches per URL
 * for a week; this cache is what stops a virtualized list re-requesting the same
 * four links each time a message scrolls back into view.
 */
export function useLinkPreviews(urls: readonly string[]) {
  const key = [...new Set(urls)].slice(0, 4);
  return useQuery({
    queryKey: chatKeys.linkPreviews(key),
    queryFn: async () => {
      const res = await fetch("/api/links/preview", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ urls: key }),
      });
      if (!res.ok) throw new ApiError(res.status, `Preview request failed (${res.status})`);
      const body = (await res.json()) as { previews?: LinkPreviewResult[] };
      const byUrl = new Map<string, LinkPreviewResult>();
      for (const item of body.previews ?? []) byUrl.set(item.requested, item);
      return byUrl;
    },
    enabled: key.length > 0,
    staleTime: 24 * 60 * 60 * 1000,
    gcTime: 24 * 60 * 60 * 1000,
    retry: false,
  });
}

const FULL_THREAD_REFRESH_MS = 60_000;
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
    throw new ApiError(res.status, apiErrorMessage(res.status, body));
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
    throw new ApiError(res.status, apiErrorMessage(res.status, body));
  }
  return body as T;
}

/**
 * The message a person should see for a rejected request.
 *
 * Every route that validates a body answers `{ error, details }`: a stable
 * sentence ("Invalid request body") plus the schema's own per-field messages,
 * which are written for a human ("Schedule at least 30 seconds ahead", "Please
 * keep the details under 500 characters"). Only `error` used to survive, so
 * every validation failure in the app read as the same opaque phrase — which is
 * how a too-soon schedule turned into a bug report that said, exactly, "it says
 * invalid".
 *
 * The first detail wins rather than all of them: the fields are independent, one
 * is normally the problem, and a toast is not the place for a list.
 */
export function apiErrorMessage(
  status: number,
  body: { error?: string; details?: Record<string, string[]> } | null
): string {
  const base = body?.error ?? `Request failed (${status})`;
  const detail = body?.details ? Object.values(body.details).flat()[0] : undefined;
  if (!detail || base.includes(detail)) return base;
  return `${base} — ${detail}`;
}

async function putJson<T>(url: string, payload: unknown): Promise<T> {
  const res = await fetch(url, {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
  const body = await res.json().catch(() => null);
  if (!res.ok) {
    throw new ApiError(res.status, apiErrorMessage(res.status, body));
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
    throw new ApiError(res.status, apiErrorMessage(res.status, body));
  }
  return body as T;
}

async function deleteJson<T>(url: string): Promise<T> {
  const res = await fetch(url, { method: "DELETE" });
  const body = await res.json().catch(() => null);
  if (!res.ok) {
    throw new ApiError(res.status, apiErrorMessage(res.status, body));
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

function toggleReactionLocally(
  message: MessageRow,
  emoji: string,
  isSuper?: boolean
): MessageRow {
  const reactions = [...message.reactions];
  const idx = reactions.findIndex((r) => r.emoji === emoji);
  if (idx === -1) {
    reactions.push({ emoji, count: 1, reactedByMe: true, ...(isSuper ? { isSuper: true } : {}) });
  } else {
    const current = reactions[idx];
    if (isSuper && !current.isSuper && current.reactedByMe) {
      reactions[idx] = { ...current, isSuper: true };
    } else {
      const nextCount = current.reactedByMe ? current.count - 1 : current.count + 1;
      if (nextCount <= 0) reactions.splice(idx, 1);
      else
        reactions[idx] = {
          ...current,
          count: nextCount,
          reactedByMe: !current.reactedByMe,
          ...(isSuper ? { isSuper: true } : {}),
        };
    }
  }
  return { ...message, reactions };
}

/**
 * The QueryClient this module writes to.
 *
 * Exported so tests can read the very cache the mutations below mutate: a test
 * that imports `@tanstack/react-query` itself may resolve a different copy of
 * the package (source vs build entry) and therefore a different React context.
 */
export function useChatsQueryClient() {
  return useQueryClient();
}

/** The caller's conversations, most recently active first. */
export function useChats() {
  /*
   * Everything is real-time: the stream is the update path, polling is the
   * safety net.
   *
   * These used to be 2.5s (list) and 900ms (messages) while the stream was up,
   * with a 12s/20s "idle" interval used only when it was not. That is backwards
   * — a connected client was refetching a list every 2.5 seconds and the open
   * thread every 0.9 seconds *in addition to* receiving a frame for every change,
   * which is where most of the app's felt cost came from: a request roughly
   * every second per open chat, competing with typing, uploads and rendering.
   *
   * The stream carries the update, so the poll only has to repair a missed
   * frame: 20s for the list and 12s for the thread while connected (the cursor
   * poll also still runs for a reconnect gap), and the fast intervals are kept
   * for the case they were designed for — a client that is NOT connected.
   */
  const live = useRealtimeStatus();
  const interval = live ? CHATS_IDLE_POLL_MS : CHATS_POLL_MS;

  return useQuery({
    queryKey: chatKeys.chats,
    queryFn: () => getJson<ChatSummary[]>("/api/chats"),
    refetchInterval: interval,
    refetchIntervalInBackground: false,
    // The list is kept fresh by the stream, optimistic bumps and the poll above,
    // so a remount or tab switch should not trigger another full round trip.
    // Bounded by the fast interval either way: going stale later than that would
    // make a reconnect feel sluggish.
    staleTime: live ? CHATS_IDLE_POLL_MS : CHATS_POLL_MS,
  });
}

/**
 * Start (or resume) a secret chat with another user.
 *
 * The endpoint is idempotent per pair, so the mutation can be retried without
 * duplicating a room. On success the caller opens the returned chat id; the key
 * exchange itself is driven by `useSecretKeyPublisher` / `useSecretChatSession`
 * once the chat is on screen or in the list.
 */
export function useCreateSecretChat() {
  return useMutation({
    mutationFn: (userId: string) =>
      postJson<{ id: string; existed: boolean }>("/api/secret", { userId }),
  });
}

/**
 * Publish this device's public key for every secret chat in the list, once.
 *
 * Key establishment is the part of a secret chat that needs both parties to be
 * online: the counterpart can only derive the shared key once THIS device has
 * published its public half. Running this effect over the chat list means the
 * peer gets a key to work with as soon as the app is open — not only once the
 * chat itself is opened. Publishing is idempotent (an upsert), so the effect is
 * cheap to re-run on every list change.
 */
export function useSecretKeyPublisher(chats: ChatSummary[] | undefined) {
  useEffect(() => {
    const secretIds = (chats ?? []).filter((c) => c.type === "secret").map((c) => c.id);
    for (const chatId of secretIds) {
      void import("@/lib/secret-chat").then(({ publishSecretKey }) =>
        publishSecretKey(chatId).catch(() => {})
      );
    }
  }, [chats]);
}

/**
 * The key-establishment state of the OPEN secret chat.
 *
 * Returns "waiting" until the counterpart has published their public key (the
 * chat cannot send or decrypt before that), then "ready". Polls every few
 * seconds while waiting, so the moment the peer comes online and publishes,
 * this flips without the user doing anything. Non-secret chats return "ready".
 */
export function useSecretChatSession(chatId: string | null, isSecret: boolean): "ready" | "waiting" {
  // The key-exchange state of the OPEN chat. Reset is derived-from-props state
  // (React's documented pattern), so switching chats or opening a non-secret
  // chat never renders one frame with the previous chat's "waiting" still set —
  // and the effect below is free of a synchronous setState.
  const [state, setState] = useState<{ chatId: string | null; status: "ready" | "waiting" }>({
    chatId,
    status: isSecret ? "waiting" : "ready",
  });
  if (state.chatId !== chatId) {
    setState({ chatId, status: isSecret ? "waiting" : "ready" });
  }
  const queryClient = useQueryClient();

  useEffect(() => {
    if (!chatId || !isSecret) return;
    let alive = true;
    let settled = false;
    let waited = false;
    const establish = () => {
      void import("@/lib/secret-chat").then(({ establishSecretSession }) =>
        establishSecretSession(chatId)
          .then((s) => {
            if (!alive) return;
            if (s === "ready") {
              settled = true;
              // The identity check ran while this chat was still waiting and was
              // answered "no safety number yet" — an answer it then keeps for
              // minutes (see useSecretIdentity). The verification sheet tells
              // the person it "fills in as soon as they do", so the moment the
              // other key arrives is the moment to ask again.
              if (waited) void queryClient.invalidateQueries({ queryKey: chatKeys.secretIdentity(chatId) });
            } else {
              waited = true;
            }
            setState({ chatId, status: s });
          })
          .catch(() => {})
      );
    };
    void establish();
    // Re-check on a slow interval while the peer has not published yet; once
    // both keys exist the session is stable, so the poll stops.
    const timer = setInterval(() => {
      if (!settled) establish();
    }, 3000);
    return () => {
      alive = false;
      clearInterval(timer);
    };
  }, [chatId, isSecret, queryClient]);

  return state.status;
}

/**
 * The verification state of the OPEN secret chat: this device's safety number
 * against the one the server derived from the published keys, plus whatever this
 * device has already trusted.
 *
 * Fetched, not polled: a safety number only changes when a key does, and the
 * places that change one (a publish, a re-verify) invalidate this key. Cached for
 * the life of the tab so the banner's indicator does not flicker on every render.
 */
/**
 * The chat's identity check: is the safety number this device computes still the
 * one the user compared and trusted?
 *
 * It used to be fetched once and cached forever, which was right for the pin and
 * wrong for everything else: the counterpart can publish a new key at any
 * moment — a new phone, a reinstall, or somebody intercepting — and a banner
 * that never re-reads the relay would keep saying "Verified" about a key that is
 * no longer in the chat. So it re-checks on a slow interval while the chat is
 * open and immediately when the tab comes back, which is what turns "the other
 * person moved to a new device" into a notice within a few minutes instead of
 * the next time the chat happens to be reopened.
 *
 * `fresh` is for the screen where two people compare numbers. A minute-old answer
 * is fine for a banner; on that screen it is the difference between a match and a
 * false alarm. If the other person opened the chat on a new device forty seconds
 * ago, the cached number — and the QR code drawn from it — still describes their
 * old one, their new device scans it against its own, and both are told "this
 * chat may be intercepted" about a chat nobody touched. So opening that screen
 * always asks again.
 */
export function useSecretIdentity(
  chatId: string | null,
  enabled = true,
  { fresh = false }: { fresh?: boolean } = {}
) {
  return useQuery({
    queryKey: chatKeys.secretIdentity(chatId ?? ""),
    queryFn: () => import("@/lib/secret-chat").then(({ verifySecretIdentity }) => verifySecretIdentity(chatId!)),
    enabled: !!chatId && enabled,
    staleTime: 60_000,
    gcTime: Infinity,
    refetchOnMount: fresh ? "always" : true,
    refetchOnWindowFocus: true,
    refetchInterval: 5 * 60_000,
    retry: false,
  });
}

/**
 * Pin the number this device is showing, after the user has compared it out of
 * band. On success the identity cache is dropped so the banner flips to
 * "verified" immediately rather than on the next chat switch.
 */
export function useTrustSecretIdentity(chatId: string | null) {
  const queryClient = useQueryClient();
  return useMutation({
    // An optional device id: trusting one of their devices must not mark the
    // others trusted, so the pin is written against the device it describes.
    mutationFn: (peerDeviceId?: string) =>
      import("@/lib/secret-chat").then(({ trustSecretIdentity }) =>
        trustSecretIdentity(chatId!, peerDeviceId)
      ),
    onSuccess: () => {
      if (chatId) void queryClient.invalidateQueries({ queryKey: chatKeys.secretIdentity(chatId) });
    },
  });
}

/**
 * Messages for one thread, kept current by cursor polling.
 *
 * The first fetch loads the most recent page; every subsequent poll passes the
 * newest message it has as the cursor and appends whatever comes back.
 *
 * A full re-read (which also picks up other people's edits, deletions and
 * reactions, not just new rows) happens on mount, when the tab regains focus,
 * and at most once a minute otherwise — re-downloading the whole thread on a
 * short timer made every conversation stutter.
 */
const fullRefreshRequested = new Map<string, boolean>();

export function useMessages(chatId: string | null, ordinaryChat = false) {
  const userId = useCurrentUserId();
  const offlineCache = useOfflineCacheEnabled();
  const hydratedChat = useRef<string | null>(null);
  const queryClient = useQueryClient();
  const activeTopicId = useActiveChatTopic(chatId);
  const key = useMemo(
    () =>
      activeTopicId
        ? ([...chatKeys.messages(chatId ?? ""), "topic", activeTopicId] as const)
        : chatKeys.messages(chatId ?? ""),
    [chatId, activeTopicId]
  );
  const live = useRealtimeStatus();

  const query = useQuery({
    queryKey: key,
    enabled: !!chatId,
    refetchInterval: live ? MESSAGES_IDLE_POLL_MS : MESSAGES_POLL_MS,
    refetchIntervalInBackground: false,
    // Handled below, where we can also ask for a full refresh at the same time.
    refetchOnWindowFocus: false,
    queryFn: async () => {
      if (!chatId) return [];

      const hadOfflineSnapshot = hydratedChat.current === chatId;
      const existing = hadOfflineSnapshot ? [] : queryClient.getQueryData<MessageRow[]>(key) ?? [];
      // Optimistic rows carry client-only ids (not uuids); using one as the
      // keyset cursor would make the API reject the poll with a 400.
      let last: MessageRow | undefined;
      for (let i = existing.length - 1; i >= 0; i--) {
        if (!isTempId(existing[i].id)) {
          last = existing[i];
          break;
        }
      }

      // rootOnly: the chat line is the line of top-level messages. Replies live in
      // their thread's panel, and merging them into this page would show them twice
      // for anybody who has the panel open.
      const baseUrl =
        `/api/messages?chatId=${encodeURIComponent(chatId)}&rootOnly=1` +
        (activeTopicId ? `&topicId=${encodeURIComponent(activeTopicId)}` : "");
      const now = Date.now();
      const wanted = fullRefreshRequested.get(chatId) ?? false;
      if (wanted) fullRefreshRequested.delete(chatId);
      const needsFullRefresh =
        !last || wanted || now - (lastFullMessageRefresh.get(chatId) ?? 0) > FULL_THREAD_REFRESH_MS;
      const url =
        last && !needsFullRefresh
          ? baseUrl +
            `&after=${encodeURIComponent(last.createdAt)}` +
            `&afterId=${encodeURIComponent(last.id)}`
          : baseUrl;

      // Secret-chat rows arrive as ciphertext; decrypt them here so the cache
      // (and every renderer reading it) holds plaintext and nothing else ever
      // has to know the encryption exists. A no-op for ordinary chats.
      const fresh = await decryptAndIndexSecretRows(chatId, await getJson<MessageRow[]>(url));
      if (needsFullRefresh) lastFullMessageRefresh.set(chatId, now);

      // Re-read the cache *after* the await: a poll that started before you
      // pressed send would otherwise merge back the optimistic row that the
      // mutation's onSuccess has already replaced, showing the message twice.
      const allCurrent = queryClient.getQueryData<MessageRow[]>(key) ?? [];
      // A fresh server page replaces an offline snapshot, including deletions and
      // revoked content; preserve only optimistic rows, never stale cached rows.
      const current = hadOfflineSnapshot ? allCurrent.filter((m) => isTempId(m.id)) : allCurrent;
      if (hadOfflineSnapshot) hydratedChat.current = null;
      if (offlineCache && ordinaryChat && userId && !activeTopicId) {
        try { saveOfflineMessages(window.localStorage, userId, chatId, needsFullRefresh ? fresh : mergeMessages(current, fresh)); } catch { /* storage unavailable */ }
      }

      // Initial/full refreshes replace recent metadata; cursor polls merge in
      // new rows. Rows still in flight are kept either way.
      if (!last || needsFullRefresh) {
        const inFlight = current.filter((m) => isTempId(m.id));
        // A full refresh only re-reads the most RECENT page. Returning it alone
        // would silently throw away older pages the user loaded by scrolling
        // up — the thread would jump back to the last 50 messages every minute.
        // Merging keeps that history; mergeMessages dedupes by id, so the
        // freshly-read copies still win for anything in both lists.
        const older = current.filter(
          (m) => !isTempId(m.id) && !fresh.some((f) => f.id === m.id)
        );
        const base = older.length ? mergeMessages(older, fresh) : fresh;
        return inFlight.length ? mergeMessages(base, inFlight) : base;
      }
      return mergeMessages(current, fresh);
    },
  });

  // Only hydrate while offline and only for a known ordinary conversation. A
  // secret chat's decrypted React cache must never be persisted by this feature.
  useEffect(() => {
    if (!offlineCache || !ordinaryChat || !userId || !chatId || activeTopicId || navigator.onLine) return;
    if (queryClient.getQueryData<MessageRow[]>(key) !== undefined) return;
    try {
      const rows = loadOfflineMessages(window.localStorage, userId, chatId);
      if (rows) { hydratedChat.current = chatId; queryClient.setQueryData(key, rows); }
    } catch { /* storage unavailable */ }
  }, [offlineCache, ordinaryChat, userId, chatId, activeTopicId, queryClient, key]);

  // Coming back to the tab: catch up on anything that changed while away.
  const refetch = query.refetch;
  useEffect(() => {
    if (!chatId) return;
    const onFocus = () => {
      if (document.visibilityState !== "visible") return;
      fullRefreshRequested.set(chatId, true);
      void refetch();
    };
    document.addEventListener("visibilitychange", onFocus);
    window.addEventListener("focus", onFocus);
    return () => {
      document.removeEventListener("visibilitychange", onFocus);
      window.removeEventListener("focus", onFocus);
    };
  }, [chatId, refetch]);

  /**
   * Load the page of messages older than the oldest one on screen.
   *
   * Writes straight into the same flat cache the poll uses, so every other hook
   * (optimistic sends, edits, reactions) keeps working unchanged — the
   * alternative, useInfiniteQuery, would have restructured the cache into pages
   * and rewritten all of them.
   *
   * Returns how many rows arrived so the caller can stop asking at the top of
   * the thread, and is guarded against concurrent calls: scrolling fires far
   * faster than a request completes.
   */
  // Holds the chat whose older page is currently in flight (null when idle),
  // so switching chats mid-request cannot leave the guard stuck closed.
  const loadingOlder = useRef<string | null>(null);
  const [hasMoreOlder, setHasMoreOlder] = useState(true);

  // A different conversation has its own history depth. Adjusting state during
  // render (React's documented pattern for derived-from-props state) rather
  // than in an effect avoids rendering one frame with the previous chat's
  // "no more history" flag still set.
  const [seenChatId, setSeenChatId] = useState(chatId);
  if (seenChatId !== chatId) {
    setSeenChatId(chatId);
    setHasMoreOlder(true);
  }

  const loadOlder = useCallback(async (beforeMerge?: () => void): Promise<number> => {
    if (!chatId || loadingOlder.current === chatId || !hasMoreOlder) return 0;

    const current = queryClient.getQueryData<MessageRow[]>(key) ?? [];
    // Oldest real row: optimistic ids are not valid keyset cursors.
    const oldest = current.find((m) => !isTempId(m.id));
    if (!oldest) return 0;

    loadingOlder.current = chatId;
    try {
      const url =
        `/api/messages?chatId=${encodeURIComponent(chatId)}&rootOnly=1` +
        (activeTopicId ? `&topicId=${encodeURIComponent(activeTopicId)}` : "") +
        `&before=${encodeURIComponent(oldest.createdAt)}` +
        `&beforeId=${encodeURIComponent(oldest.id)}`;
      const older = await decryptAndIndexSecretRows(chatId, await getJson<MessageRow[]>(url));

      // A short page means we reached the beginning of the conversation.
      if (older.length < DEFAULT_MESSAGES_PER_PAGE) setHasMoreOlder(false);
      if (older.length === 0) return 0;

      beforeMerge?.();
      queryClient.setQueryData<MessageRow[]>(key, (prev) =>
        mergeMessages(older, prev ?? [])
      );
      return older.length;
    } catch {
      // Leave hasMoreOlder alone so the user can retry by scrolling again.
      return 0;
    } finally {
      if (loadingOlder.current === chatId) loadingOlder.current = null;
    }
  }, [activeTopicId, chatId, hasMoreOlder, key, queryClient]);

  return { ...query, loadOlder, hasMoreOlder };
}

/**
 * One thread, and the paging that goes with it.
 *
 * The page a panel shows is the NEWEST replies — the conversation is ongoing, and
 * opening a thread to read "what did I miss" means the end of it, not the start — so
 * earlier pages are pulled by moving the cursor back, the same keyset shape the chat
 * line uses. `loadOlderReplies` does that through `fetchQuery` rather than a second
 * hook: the pages accumulate in the panel, and a cache entry per cursor means a
 * scroll back and forth costs nothing the second time.
 */
export function useThread(chatId: string | null, rootId: string | null) {
  const queryClient = useQueryClient();
  const cursor = "";

  const query = useQuery({
    queryKey: chatKeys.thread(chatId ?? "", rootId ?? "", cursor),
    enabled: !!chatId && !!rootId,
    queryFn: () =>
      getJson<ThreadPage>(
        `/api/messages/thread?rootId=${encodeURIComponent(rootId!)}` +
          `&limit=${DEFAULT_MESSAGES_PER_PAGE}`
      ),
  });

  const loadOlderReplies = useCallback(async (): Promise<number> => {
    if (!chatId || !rootId) return 0;
    const page = queryClient.getQueryData<ThreadPage>(chatKeys.thread(chatId, rootId, ""));
    const oldest = page?.replies[0];
    if (!page || !oldest) return 0;

    const older = await queryClient.fetchQuery({
      queryKey: chatKeys.thread(chatId, rootId, oldest.createdAt + oldest.id),
      queryFn: () =>
        getJson<ThreadPage>(
          `/api/messages/thread?rootId=${encodeURIComponent(rootId)}` +
            `&limit=${DEFAULT_MESSAGES_PER_PAGE}` +
            `&before=${encodeURIComponent(oldest.createdAt)}` +
            `&beforeId=${encodeURIComponent(oldest.id)}`
        ),
      staleTime: 60_000,
    });
    if (older.replies.length === 0) return 0;

    // Merge into the page the panel is rendering, rather than keeping a second list
    // in component state: the panel reads one cache entry, an invalidation resets it
    // to the newest page, and nothing can desynchronise between the two.
    queryClient.setQueryData<ThreadPage>(chatKeys.thread(chatId, rootId, ""), (prev) =>
      prev ? { ...prev, replies: [...older.replies, ...prev.replies] } : prev
    );
    return older.replies.length;
  }, [chatId, queryClient, rootId]);

  return { ...query, loadOlderReplies };
}

/**
 * Apply a send-state change to the page the message actually lives on.
 *
 * A thread reply is not in the chat line — the line shows roots only, which is what
 * `rootOnly` asks the server for — so an optimistic reply spliced into the line cache
 * would be a bubble the sender can see and nobody else can, vanishing on the next
 * refetch. Same rule as the server's: the row goes where its `parentMessageId` says.
 *
 * Callers pass the ROOT id as `parentMessageId`, which is what the panel and the
 * message menu both know how to do; the server flattens anything else.
 */
function mutateSendPage(
  queryClient: ReturnType<typeof useQueryClient>,
  chatId: string,
  parentMessageId: string | null | undefined,
  transform: (rows: MessageRow[]) => MessageRow[]
) {
  if (!parentMessageId) {
    const activeTopicId = getActiveChatTopic(chatId);
    const msgKey = activeTopicId
      ? ([...chatKeys.messages(chatId), "topic", activeTopicId] as const)
      : chatKeys.messages(chatId);
    queryClient.setQueryData<MessageRow[]>(msgKey, (prev) =>
      transform(prev ?? [])
    );
    return;
  }
  const key = chatKeys.thread(chatId, parentMessageId, "");
  const page = queryClient.getQueryData<ThreadPage>(key);
  // No cached page means the panel is closed: there is nothing to reconcile, and the
  // row will be there when it opens. Creating a partial page here would be a cache
  // entry that looks complete and is not.
  if (!page) return;
  queryClient.setQueryData<ThreadPage>(key, { ...page, replies: transform(page.replies) });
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
  /** Generated image variants (from the upload's thumbnail pass). */
  thumbUrl?: string | null;
  dominantColor?: string | null;
  /**
   * A secret chat's attachment arrives sealed; this is the marker that says so
   * (nonce + ciphertext length). Ordinary attachments leave it off entirely.
   */
  enc?: { v: number; iv: string; len: number } | null;
};

export type SendMessageInput = string | {
  /** The body as it goes over the wire. In a secret chat this is the ciphertext. */
  content?: string;
  /**
   * Client-only: the PLAINTEXT of a secret-chat send. The wire carries the
   * envelope in `content`; this field lets the optimistic row (and the undo
   * label) show the real words without the client ever decrypting its own
   * outbound envelope. Stripped before the request is built.
   */
  secretText?: string;
  replyToId?: string | null;
  /** Post into this thread (any message in it; the server flattens to the root). */
  parentMessageId?: string | null;
  type?: string;
  attachments?: AttachmentPayload[];
  /** Timed/self-destructing media: seconds the content stays visible after open. */
  timedSeconds?: number | null;
  /**
   * Idempotency key for this attempt. The caller owns it, because a retry has to
   * reuse the SAME key while a genuinely new message must not — and only the
   * composer knows which of the two it is (see ChatWindow's `sendAttempt`).
   */
  clientKey?: string;
  /**
   * Client-only flag: send this one immediately, without the undo window.
   *
   * A retry of a failed bubble is the same thought that already failed once — the
   * sender is not reconsidering it, they are fighting the network — so holding it
   * for five seconds would only make a resend feel broken. Stripped before the
   * request is built, so it never reaches the server.
   */
  noUndo?: boolean;
  /**
   * Provider music share. Sent as type "music" + metadata; the server re-resolves
   * and overwrites the snapshot. File-backed music uses attachments instead.
   */
  music?: {
    provider: "itunes" | "archive" | "jamendo" | "matchat";
    trackId: string;
    title: string;
    artist: string;
    album?: string;
    artworkUrl?: string;
    previewUrl?: string;
    sourceUrl?: string;
    durationMs?: number;
    license?: string;
    listenInvite?: boolean;
  };
};

/** Who the optimistic copy of an outgoing message is from. */
export type SenderInfo = {
  id: string;
  username: string | null;
  name: string | null;
  image: string | null;
};

/** Recency key used to order the sidebar, mirroring the server's ORDER BY. */
const chatActivity = (c: ChatSummary) => c.lastMessageAt ?? c.createdAt;

/**
 * The sidebar's sort comparator, mirroring listChatsForUser's ORDER BY exactly:
 * pinned chats first (in their pinned order), then most recent activity within
 * each group.
 *
 * It has to mirror the server, not approximate it. The cache is re-sorted
 * locally whenever a message arrives, so if this disagreed with the server the
 * list would visibly reshuffle on the next poll.
 */
export function compareChats(a: ChatSummary, b: ChatSummary): number {
  const ap = a.isPinned ? 1 : 0;
  const bp = b.isPinned ? 1 : 0;
  if (ap !== bp) return bp - ap;
  // Both pinned: their 1-based pinned order decides. Null ranks (shouldn't
  // happen for pinned chats, but be safe) sort to the end of the pinned group.
  const apOrder = a.pinnedOrder ?? Number.MAX_SAFE_INTEGER;
  const bpOrder = b.pinnedOrder ?? Number.MAX_SAFE_INTEGER;
  if (ap && bp && apOrder !== bpOrder) return apOrder - bpOrder;
  const byActivity = chatActivity(b).localeCompare(chatActivity(a));
  if (byActivity !== 0) return byActivity;
  // Total order. Without this final key the comparator returns 0 for chats
  // that share a timestamp, so their relative order depends on the order the
  // array happened to be in — which differs between a server response and a
  // locally re-sorted cache, making rows swap places on every poll.
  return b.id.localeCompare(a.id);
}

/**
/**
 * Open a timed/self-destructing message (POST /api/messages/:id/open-timed).
 *
 * The server stamps the one shared countdown; the revealed row comes back and
 * is spliced over the locked tile immediately (mergeMessages dedupes by id), so
 * the recipient does not wait for a realtime frame. The chat list is refreshed
 * too — its preview flips from "Timed photo" to the real caption.
 */
/**
 * PREPARE half of the timed-media open flow: fetch the revealed row (with the
 * attachment URL) WITHOUT starting the countdown and WITHOUT touching the
 * thread cache — the media must not appear in the bubble until the client has
 * downloaded the whole file and confirmed, and a poll must never race a
 * half-open tile. The confirm half is useOpenTimedMessage below.
 */
export async function prepareTimedMessage(messageId: string): Promise<MessageRow> {
  return postJson<MessageRow>(
    `/api/messages/${encodeURIComponent(messageId)}/open-timed`,
    { prepare: true }
  );
}

export function useOpenTimedMessage(chatId: string | null) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (messageId: string) =>
      postJson<MessageRow>(`/api/messages/${encodeURIComponent(messageId)}/open-timed`, {}),
    onSuccess: async (row) => {
      if (chatId) {
        // The server's row for a secret chat is the envelope. Spliced in as it
        // came, it replaced the words the recipient was reading with a wall of
        // base64 at the exact moment their timer started.
        const opened = await decryptSecretRow(chatId, row);
        queryClient.setQueryData<MessageRow[]>(chatKeys.messages(chatId), (prev) =>
          prev ? mergeMessages(prev, [opened]) : prev
        );
      }
      void queryClient.invalidateQueries({ queryKey: chatKeys.chats });
    },
  });
}

/**
 * Mark a chat as read up to a point in time.
 *
 * The unread badge is cleared in the cache immediately, because waiting up to a
 * full poll interval to acknowledge "I am looking at this" feels broken. The
 * server is the authority: its response carries the effective marker and the
 * recomputed count, which is written back over the optimistic zero.
 *
 * Requests are deliberately NOT retried — a failed read-mark is corrected by
 * the next poll, and retrying would fight with a marker that only moves forward.
 */
export function useMarkChatRead() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: ({ chatId, readAt }: { chatId: string; readAt?: string }) =>
      postJson<{ lastReadAt: string; unreadCount: number }>(
        `/api/chats/${encodeURIComponent(chatId)}/read`,
        readAt ? { readAt } : {}
      ),
    retry: false,
    onMutate: ({ chatId, readAt }) => {
      queryClient.setQueryData<ChatSummary[]>(chatKeys.chats, (prev) =>
        prev?.map((c) =>
          c.id === chatId
            ? { ...c, unreadCount: 0, lastReadAt: readAt ?? new Date().toISOString() }
            : c
        )
      );
    },
    onSuccess: (result, { chatId }) => {
      queryClient.setQueryData<ChatSummary[]>(chatKeys.chats, (prev) =>
        prev?.map((c) =>
          c.id === chatId
            ? { ...c, unreadCount: result.unreadCount, lastReadAt: result.lastReadAt }
            : c
        )
      );
    },
  });
}

/**
 * Move a chat to the top of the cached list and stamp it with the new message
 * time. The list re-sorts itself, so the sidebar reacts instantly instead of
 * waiting for a full /api/chats round trip after every message.
 */
function bumpChat(
  queryClient: ReturnType<typeof useQueryClient>,
  chatId: string,
  at: string,
  preview?: ChatLastMessage
) {
  queryClient.setQueryData<ChatSummary[]>(chatKeys.chats, (prev) => {
    if (!prev || prev.length === 0) return prev;
    const idx = prev.findIndex((c) => c.id === chatId);
    if (idx === -1) return prev;
    // Sending is also reading: your own message must never make the chat you
    // are looking at appear unread.
    const updated = {
      ...prev[idx],
      lastMessageAt: at,
      ...(preview ? { lastMessage: preview, unreadCount: 0, lastReadAt: at } : {}),
    };
    const next = prev.filter((_, i) => i !== idx);
    next.unshift(updated);
    next.sort(compareChats);
    return next;
  });
}

/**
 * Send a message.
 *
 * The message is spliced into the thread **immediately** (marked `pending`) so
 * it appears the moment you hit send; the server's row then replaces it in
 * place. If the request fails the row stays put, flagged `failed`, so it can be
 * retried or discarded instead of silently vanishing.
 */
/**
 * The body of a send, built in exactly one place.
 *
 * The mutation and the unload-flush must not maintain two ideas of what a send
 * looks like on the wire: the second one drifts, and the drift shows up as a
 * message that was sent by closing a tab and stored differently.
 */
export function sendPayload(chatId: string | null, input: SendMessageInput) {
  const activeTopicId = getActiveChatTopic(chatId);
  if (typeof input === "string") {
    return activeTopicId
      ? { chatId, content: input, topicId: activeTopicId }
      : { chatId, content: input };
  }
  const body = { ...input };
  // `noUndo` steers the client's undo window and is not a field of the API;
  // `secretText` is the plaintext the client keeps for display — the server
  // only ever receives the envelope in `content`.
  delete body.noUndo;
  delete body.secretText;
  return activeTopicId
    ? { chatId, topicId: activeTopicId, ...body }
    : { chatId, ...body };
}

/** How many times one send may be sealed again before the refusal is shown. */
const MAX_RESEALS = 2;

/**
 * POST one send — and, for a secret message the server refused because it was
 * sealed for an out-of-date list of devices, seal it again and resend.
 *
 * The refusal is not the sender's mistake and is not theirs to fix: the other
 * person opened the chat on a new device after this page last looked. So it is
 * handled here, under the bubble that is already on screen, instead of being
 * turned into a failed message with a retry button. It needs the words to do it,
 * which is why it only applies to a send that carries `secretText`; anything
 * else that is refused is thrown as it always was.
 *
 * Twice, not once: a device can register between the re-read and the resend.
 * After that the refusal is real and the person should see it.
 */
async function postSend(
  chatId: string | null,
  input: SendMessageInput,
  onResealed?: () => void
): Promise<MessageRow> {
  let current = input;
  for (let attempt = 0; ; attempt += 1) {
    const res = await fetch("/api/messages", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(sendPayload(chatId, current)),
    });
    const body = (await res.json().catch(() => null)) as
      | (MessageRow & { error?: string; code?: string; details?: Record<string, string[]> })
      | null;
    if (res.ok) return body as MessageRow;
    const words = typeof current === "string" ? undefined : current.secretText;
    if (
      res.status !== 409 ||
      body?.code !== SECRET_DEVICES_CHANGED ||
      !chatId ||
      typeof current === "string" ||
      typeof words !== "string" ||
      attempt >= MAX_RESEALS
    ) {
      throw new ApiError(res.status, apiErrorMessage(res.status, body));
    }
    const { resealSecretText } = await import("@/lib/secret-chat");
    current = { ...current, content: await resealSecretText(chatId, words) };
    onResealed?.();
  }
}

/**
 * Send a held message from a page that is on its way out.
 *
 * `keepalive` is the only fetch allowed to finish after `pagehide`, and its body
 * has to be small — which it is, because attachments are storage references and
 * never bytes. Failures are swallowed on purpose: there is no UI left to tell,
 * and the retry key means the next load either finds the row or shows a failed
 * bubble the sender can act on.
 */
export function flushMessageSend(chatId: string | null, input: SendMessageInput): Promise<void> {
  if (typeof fetch !== "function") return Promise.resolve();
  return fetch("/api/messages", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(sendPayload(chatId, input)),
    keepalive: true,
  }).then(
    () => undefined,
    () => undefined
  );
}

export function useSendMessage(
  chatId: string | null,
  sender?: SenderInfo | null,
  /**
   * Where an undone send hands its text back to. A setter rather than a callback
   * because that is what the composer has, and because the two rules below —
   * only text is restorable, only into an empty box — belong with the send, not
   * at every call site that could ever make one.
   */
  hooks?: { restoreTo?: Dispatch<SetStateAction<string>>; allowOfflineQueue?: boolean }
) {
  const queryClient = useQueryClient();
  const userId = useCurrentUserId();

  const mutation = useMutation({
    // React Query normally pauses offline mutations in memory. Run this mutation
    // even offline so the send is durably saved before the UI reports it queued.
    networkMode: "always",
    mutationFn: async (input: SendMessageInput): Promise<MessageRow | null> => {
      const queue = () => {
        const draft = typeof input === "string" ? { content: input } : input;
        if (!hooks?.allowOfflineQueue || !chatId || !userId || !draft.clientKey || draft.secretText != null || draft.timedSeconds || draft.attachments?.some((attachment) => attachment.url.startsWith("blob:"))) {
          throw new Error("This message cannot be queued offline. Reconnect and retry.");
        }
        const body = sendPayload(chatId, input);
        saveQueuedSend(window.localStorage, { userId, chatId, clientKey: draft.clientKey, createdAt: Date.now(), body, error: null });
        notifyQueueChanged();
        return null;
      };
      if (typeof navigator !== "undefined" && !navigator.onLine) return queue();
      // Do not overtake a queued earlier message in the same account.
      let hasQueuedSends = false;
      if (hooks?.allowOfflineQueue && userId) {
        try { hasQueuedSends = listQueuedSends(window.localStorage, userId).length > 0; } catch { /* online sends still work without storage */ }
      }
      if (hasQueuedSends) return queue();
      try {
        return await postSend(chatId, input, () => {
          if (chatId) void queryClient.invalidateQueries({ queryKey: chatKeys.secretIdentity(chatId) });
        });
      } catch (error) {
        // A network failure can happen after the server accepted the request.
        // Replaying the same clientKey is safe; HTTP failures remain visible.
        if (error instanceof TypeError) return queue();
        throw error;
      }
    },
    onMutate: async (input) => {
      if (!chatId) return { tempId: undefined as string | undefined, previous: undefined };
      const key = chatKeys.messages(chatId);
      await queryClient.cancelQueries({ queryKey: key });
      const previous = queryClient.getQueryData<MessageRow[]>(key);

      const draft = typeof input === "string" ? { content: input } : input;
      if (draft.parentMessageId) {
        await queryClient.cancelQueries({
          queryKey: chatKeys.thread(chatId, draft.parentMessageId, ""),
        });
      }
      const tempId = TEMP_ID_PREFIX + crypto.randomUUID();
      const now = new Date().toISOString();
      const attachments = draft.attachments ?? [];
      // In a secret chat `content` is the ciphertext and `secretText` the real
      // words: the optimistic row (and therefore the cache) holds the words, so
      // the bubble renders instantly and the server row decrypts on arrival.
      const optimisticContent = (draft.secretText ?? draft.content)?.trim() || null;
      const optimistic: MessageRow = {
        id: tempId,
        chatId,
        senderId: sender?.id ?? "",
        content: optimisticContent,
        type: draft.type ?? (draft.music ? "music" : attachments.length ? attachments[0].type : "text"),
        metadata: draft.music ? { music: draft.music } : null,
        replyToId: draft.replyToId ?? null,
        // A pending row is not in a thread view's cache, and the count is the
        // server's business; both are placeholders the real row overwrites.
        parentMessageId: draft.parentMessageId ?? null,
        threadReplyCount: 0,
        replyTo: null,
        reactions: [],
        attachments: attachments.map((a, i) => ({
          id: `${tempId}-a${i}`,
          type: a.type,
          url: a.url,
          key: a.key ?? null,
          filename: a.filename ?? null,
          size: a.size ?? null,
          mimeType: a.mimeType ?? null,
          width: a.width ?? null,
          height: a.height ?? null,
          duration: a.duration ?? null,
          thumbUrl: a.thumbUrl ?? null,
          dominantColor: a.dominantColor ?? null,
          // The marker travels with the optimistic row: without it the sender's
          // own bubble would hand the ciphertext to an <img> and show a broken
          // tile until the server row landed.
          enc: a.enc ?? null,
        })),
        editedAt: null,
        deletedAt: null,
        pinnedAt: null,
        timedSeconds: draft.timedSeconds ?? null,
        timedOpenedAt: null,
        forwardedFrom: null,
        forwardedFromName: null,
        isForwarded: false,
        createdAt: now,
        senderUsername: sender?.username ?? null,
        senderName: sender?.name ?? null,
        senderImage: sender?.image ?? null,
        pending: true,
        // The key rides on the optimistic row so a retry of THIS bubble repeats the
        // same attempt instead of creating a second message, and so that when the
        // server row eventually arrives mergeMessages() can recognise it as the
        // delivery of this row and evict the local one.
        clientKey: draft.clientKey,
      };

      mutateSendPage(queryClient, chatId, draft.parentMessageId, (rows) => [...rows, optimistic]);
      // The chat list previews the newest message in a chat, thread replies
      // included — activity is activity, and a chat whose only movement is in a
      // thread still belongs at the top of the list.
      bumpChat(queryClient, chatId, now, {
        id: tempId,
        senderId: sender?.id ?? "",
        // A secret chat's list preview is a fixed lock label, never the words:
        // pass null so nothing transiently holds the plaintext in the list cache.
        content: draft.secretText != null ? null : optimistic.content,
        type: optimistic.type,
        createdAt: now,
        deletedAt: null,
        senderName: sender?.name ?? null,
        isMine: true,
        musicLabel:
          draft.music && draft.music.title && draft.music.artist
            ? `${draft.music.title} — ${draft.music.artist}`
            : null,
      });
      return { tempId, previous };
    },
    onError: (_err, input, context) => {
      if (!chatId || !context?.tempId) return;
      const parentOnError = typeof input === "string" ? null : (input.parentMessageId ?? null);
      mutateSendPage(queryClient, chatId, parentOnError, (rows) =>
        updateMessageLocally(rows, context.tempId!, (message) => ({
          ...message,
          pending: false,
          failed: true,
        })) ?? rows
      );
    },
    onSuccess: async (message, input, context) => {
      // Null means durably queued, not delivered. Keep the optimistic clock.
      if (!chatId || !message) return;
      // Where the row lands is decided by the SERVER's answer: if the sender quoted a
      // reply inside a thread, the server flattened that to the root, and the message
      // belongs on the root's page rather than on a page for the id the client guessed.
      const parent =
        message.parentMessageId ?? (typeof input === "string" ? null : (input.parentMessageId ?? null));
      // The server's row for a secret chat is ciphertext; decrypt before it
      // replaces the plaintext optimistic row in the cache.
      const delivered = await decryptSecretRow(chatId, message);
      mutateSendPage(queryClient, chatId, parent, (rows) =>
        mergeMessages(rows.filter((m) => m.id !== context?.tempId), [delivered])
      );
      if (!parent) {
        queryClient.setQueryData<MessageRow[]>(chatKeys.messages(chatId), (prev) =>
          mergeMessages((prev ?? []).filter((m) => m.id !== context?.tempId), [delivered])
        );
      }
      bumpChat(queryClient, chatId, delivered.createdAt);
    },
  });

  /** One held send: the body plus the caller's callbacks, so a deferred send
   * still runs the bookkeeping that was attached to it (clearing the draft,
   * closing the popovers, sticking the view to the bottom). */
  type HeldSend = { input: SendMessageInput; options?: Parameters<typeof mutation.mutate>[1] };

  const mutateRef = useRef(mutation.mutate);
  useEffect(() => {
    mutateRef.current = mutation.mutate;
  });

  /**
   * The undo window, wrapped around the mutation rather than around a composer.
   *
   * Both surfaces that can send — the chat input and the thread panel's — go
   * through this hook, so a window installed here covers both without either one
   * knowing it exists, and `mutate` keeps its old shape: no call site had to
   * change to become undoable. The value is read at the moment of the send rather
   * than subscribed to, because a settings change should apply to the next
   * message and to nothing else, and because this module has no business reading
   * React context.
   */
  const windowMs = useCallback(() => undoWindowMs(loadLocalPrefs().undoSendWindow), []);
  const { arm, held, secondsLeft, undo, sendNow } = useUndoGate<HeldSend>({
    windowMs,
    dispatch: (entry) => mutateRef.current(entry.input, entry.options),
    flush: (entry) => {
      const input = entry.input;
      const draft = typeof input === "string" ? { content: input } : input;
      if (!navigator.onLine && hooks?.allowOfflineQueue && chatId && userId && draft.clientKey && draft.secretText == null && !draft.timedSeconds) {
        try {
          saveQueuedSend(window.localStorage, { userId, chatId, clientKey: draft.clientKey, createdAt: Date.now(), body: sendPayload(chatId, input), error: null });
          notifyQueueChanged();
          return;
        } catch { /* fall through to keepalive if storage is unavailable */ }
      }
      void flushMessageSend(chatId, input);
    },
    onUndo: ({ input }) => {
      // For a secret chat the undo must hand back the WORDS (secretText), never
      // the envelope, or the composer would fill with ciphertext.
      const text = typeof input === "string" ? input : (input.secretText ?? input.content ?? "");
      // A cancelled media send does not re-open the picker, and a composer someone
      // has started typing into again is theirs, not a place to dump old text.
      if (text) hooks?.restoreTo?.((current) => (current.trim() ? current : text));
    },
    label: ({ input }) =>
      undoLabelFor(
        typeof input === "string" ? { content: input } : { ...input, content: input.secretText ?? input.content }
      ),
    skip: ({ input }) => (typeof input === "object" && !!input.noUndo) || (typeof navigator !== "undefined" && !navigator.onLine),
  });

  const mutate = useCallback(
    (input: SendMessageInput, options?: HeldSend["options"]) => {
      const draft = typeof input === "string" ? { content: input } : input;
      arm({ input: { ...draft, clientKey: draft.clientKey || crypto.randomUUID() }, options });
    },
    [arm]
  );

  return {
    ...mutation,
    mutate,
    /** The send sitting in the window, as the bar needs it: what and how long. */
    undoPending: held ? { label: held.label, secondsLeft } : null,
    undoSend: undo,
    sendUndoNow: sendNow,
  };
}

/**
 * Drop a failed optimistic row from the thread (used by "discard" and "retry").
 * The callback is stable so the memoized message list is not rebuilt when the
 * composer re-renders.
 */
export function useDiscardMessage(chatId: string | null) {
  const queryClient = useQueryClient();
  const userId = useCurrentUserId();
  return useCallback(
    (messageId: string) => {
      if (!chatId) return;
      const row = queryClient.getQueryData<MessageRow[]>(chatKeys.messages(chatId))?.find((m) => m.id === messageId);
      if (userId && row?.senderId === userId && row.clientKey) {
        try { removeQueuedSend(window.localStorage, { userId, clientKey: row.clientKey }); notifyQueueChanged(); } catch { /* storage unavailable */ }
      }
      queryClient.setQueryData<MessageRow[]>(chatKeys.messages(chatId), (prev) =>
        (prev ?? []).filter((m) => m.id !== messageId)
      );
      // A failed reply lives on a thread page, and the caller only knows the id —
      // so every cached page of THIS chat is filtered. Ids are unique, which makes
      // "remove it wherever it is" exact rather than a sweep that might hit a
      // neighbour's row.
      queryClient.setQueriesData<ThreadPage>(
        { queryKey: ["thread", chatId] },
        (page) =>
          page ? { ...page, replies: page.replies.filter((m) => m.id !== messageId) } : page
      );
    },
    [queryClient, chatId, userId]
  );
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

/** Undo a delete: bring the message (and its text) back, optimistically. */
export function useRestoreMessage(chatId: string | null) {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: ({ messageId, content }: { messageId: string; content: string }) =>
      postJson<MessageRow>(`/api/messages/${encodeURIComponent(messageId)}/restore`, { content }),
    onMutate: async ({ messageId, content }) => {
      if (!chatId) return { previous: undefined };
      const key = chatKeys.messages(chatId);
      await queryClient.cancelQueries({ queryKey: key });
      const previous = queryClient.getQueryData<MessageRow[]>(key);
      queryClient.setQueryData<MessageRow[]>(key, (prev) =>
        updateMessageLocally(prev, messageId, (message) => ({
          ...message,
          content,
          deletedAt: null,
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

/** One historical version of a message, as the edits endpoint returns it. */
export interface MessageEditEntry {
  id: string;
  content: string;
  createdAt: string;
  editorName: string | null;
  editorUsername: string | null;
}

/** The edit history of one message, oldest first. Refetched after a restore. */
export function useMessageEdits(messageId: string | null) {
  return useQuery({
    queryKey: chatKeys.messageEdits(messageId ?? ""),
    queryFn: () => getJson<{ edits: MessageEditEntry[] }>(`/api/messages/${encodeURIComponent(messageId!)}/edits`),
    enabled: !!messageId,
    staleTime: 60_000,
  });
}

/**
 * Who has read one of your messages, in a group.
 *
 * Receipts move every time somebody opens the chat, so this is deliberately
 * fresher than the edit history next to it — a stale "2 of 5" is worse than
 * the extra request.
 */
export function useReadBy(chatId: string | null, messageId: string | null) {
  return useQuery({
    queryKey: chatKeys.readBy(chatId ?? "", messageId ?? ""),
    queryFn: () =>
      getJson<ReadByResult>(
        `/api/chats/${encodeURIComponent(chatId!)}/read-by?messageId=${encodeURIComponent(messageId!)}`
      ),
    enabled: !!chatId && !!messageId,
    staleTime: 15_000,
  });
}

/** Restore an older version of the sender's own message (recorded as a new edit). */
export function useRestoreEdit(chatId: string | null) {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: (editId: string) =>
      postJson<MessageRow>(`/api/messages/edits/${encodeURIComponent(editId)}/restore`, {}),
    onSuccess: (message) => {
      if (!chatId) return;
      queryClient.setQueryData<MessageRow[]>(chatKeys.messages(chatId), (prev) => replaceMessage(prev, message));
      // The restore recorded itself in the history — refetch so the list shows it.
      queryClient.invalidateQueries({ queryKey: chatKeys.messageEdits(message.id) });
    },
  });
}

export function useToggleReaction(chatId: string | null) {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: ({
      messageId,
      emoji,
      isSuper,
    }: {
      messageId: string;
      emoji: string;
      isSuper?: boolean;
    }) =>
      postJson<MessageRow>(`/api/messages/${encodeURIComponent(messageId)}/reactions`, {
        emoji,
        ...(isSuper ? { isSuper: true } : {}),
      }),
    onMutate: async ({ messageId, emoji, isSuper }) => {
      if (!chatId) return { previous: undefined };
      const key = chatKeys.messages(chatId);
      await queryClient.cancelQueries({ queryKey: key });
      const previous = queryClient.getQueryData<MessageRow[]>(key);
      queryClient.setQueryData<MessageRow[]>(key, (prev) =>
        updateMessageLocally(prev, messageId, (message) =>
          toggleReactionLocally(message, emoji, isSuper)
        )
      );
      return { previous };
    },
    onError: (_err, _vars, context) => {
      if (!chatId || !context?.previous) return;
      queryClient.setQueryData(chatKeys.messages(chatId), context.previous);
    },
    onSuccess: async (message) => {
      if (!chatId) return;
      // The response row of a secret chat is ciphertext; decrypt before it
      // replaces the plaintext already in the cache.
      const delivered = await decryptSecretRow(chatId, message);
      queryClient.setQueryData<MessageRow[]>(chatKeys.messages(chatId), (prev) => replaceMessage(prev, delivered));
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

/** Every field the profile editor can change. */
export type UpdateMeFields = {
  displayName?: string;
  bio?: string;
  image?: string | null;
  bannerImage?: string | null;
  bannerColor?: string | null;
  themePrimary?: string | null;
  themeAccent?: string | null;
  avatarDecoration?: AvatarDecorationId | null;
  emojiStatus?: string | null;
  profileStyle?: unknown;
  anthemTrack?: unknown;
  presenceStatus?: PresenceMode;
  status?: string | null;
  statusEmoji?: string | null;
  statusExpiresAt?: string | null;
  pronouns?: string;
  location?: string;
  website?: string;
  phone?: string;
  firstName?: string;
  lastName?: string;
  birthday?: string;
  username?: string;
  personalChannelId?: string | null;
};

/** Update my display name / bio / avatar / Discord profile style. Refetches /api/me on success. */
export function useUpdateMe() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (fields: UpdateMeFields) =>
      patchJson<ProfileSummary>("/api/me", fields),
    // Show the new profile everywhere at once: the menu, the sidebar avatars
    // and any open profile sheet.
    onSuccess: (profile) => {
      queryClient.setQueryData<ProfileSummary>(chatKeys.me, profile);
      queryClient.invalidateQueries({ queryKey: chatKeys.me });
      queryClient.invalidateQueries({ queryKey: chatKeys.chats });
      queryClient.invalidateQueries({ queryKey: chatKeys.contacts });
      queryClient.invalidateQueries({ queryKey: ["user-profile"] });
    },
  });
}

export type SettingsPayload = {
  lastSeen?: "everyone" | "contacts" | "nobody";
  readReceipts?: boolean;
  notificationsEnabled?: boolean;
  /** Server-enforced per-field scopes; the key set matches updateSettingsSchema. */
  privacyExtra?: Partial<
    Record<
      "photo" | "bio" | "phone" | "birthday" | "forwards" | "invites",
      "everyone" | "contacts" | "nobody"
    >
  >;
  prefs?: Record<string, unknown>;
  /**
   * Server-enforced quiet hours (see lib/quiet-hours.ts). `null` removes the
   * window; `{ enabled: false, … }` keeps the times but stops the suppression —
   * which is why the toggle in settings does not have to remember what you had.
   */
  quietHours?: { enabled: boolean; start: string; end: string; timeZone: string } | null;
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

/* ── polls and pins ───────────────────────────────────────────────────────────
 *
 * The message row carries what a bubble needs to DRAW (question, option labels,
 * the poll id); the tally — the only part that changes after the send — is its own
 * query. Splitting it that way means a vote never invalidates a thread page, and a
 * thread page never has to re-count ballots for the ten messages around it.
 */

export type PollView = {
  id: string;
  chatId: string;
  messageId: string;
  question: string;
  options: { index: number; label: string; votes: number }[];
  allowMultiple: boolean;
  anonymous: boolean;
  closesAt: string | null;
  closedAt: string | null;
  totalVoters: number;
  myVotes: number[];
  /** Named ballots per option; empty for an anonymous poll. Mirrors lib/queries.ts. */
  votersByOption: Record<number, { id: string; name: string }[]>;
  votersTruncated: boolean;
  creatorId: string;
};

export function usePoll(pollId: string | null) {
  return useQuery({
    queryKey: chatKeys.poll(pollId ?? ""),
    queryFn: () => getJson<{ poll: PollView }>(`/api/polls/${encodeURIComponent(pollId!)}`).then((r) => r.poll),
    enabled: !!pollId,
    // A vote changes a number, and the realtime frame tells us when. Polling a
    // tally every few seconds would be a request per visible poll per chat.
    staleTime: 30_000,
  });
}

export function useCreatePoll() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (fields: {
      chatId: string;
      question: string;
      options: string[];
      allowMultiple?: boolean;
      anonymous?: boolean;
      closesAt?: string | null;
      replyToId?: string | null;
      clientKey?: string;
    }) => postJson<{ ok: boolean; pollId: string; messageId: string }>(`/api/chats/${encodeURIComponent(fields.chatId)}/polls`, fields),
    onSuccess: (_data, variables) => {
      void queryClient.invalidateQueries({ queryKey: chatKeys.messages(variables.chatId) });
      void queryClient.invalidateQueries({ queryKey: chatKeys.chats });
    },
  });
}

/** Replace this user's ballot. An empty array retracts it. */
export function usePollVote() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (fields: { pollId: string; options: number[] }) =>
      postJson<{ ok: boolean; poll: PollView }>(`/api/polls/${encodeURIComponent(fields.pollId)}/vote`, {
        options: fields.options,
      }),
    // Write the returned tally straight into the cache: the server counted the
    // ballots already, and refetching would ask the same question again.
    //
    // The cached value is the PollView ITSELF, because that is what the query
    // below unwraps `{ poll }` into. Writing the envelope here instead would leave
    // the cache holding a shape no reader of this key expects — the bubble would
    // read `poll.options` off `{ poll: … }`, find undefined, and fall back to the
    // stale counts, which looks exactly like a vote that did not register.
    onSuccess: (result, variables) => {
      queryClient.setQueryData(chatKeys.poll(variables.pollId), result.poll);
    },
  });
}

export function usePollClose() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (pollId: string) =>
      postJson<{ ok: boolean; poll: PollView }>(`/api/polls/${encodeURIComponent(pollId)}/close`, {}),
    // Same unwrapped shape as the vote above: one key, one cached value.
    onSuccess: (result, pollId) => {
      queryClient.setQueryData(chatKeys.poll(pollId), result.poll);
    },
  });
}

export function useSendLocation() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (fields: {
      chatId: string;
      latitude: number;
      longitude: number;
      label?: string;
      replyToId?: string | null;
      clientKey?: string;
    }) => postJson<MessageRow>("/api/messages/location", fields),
    onSuccess: (message) => {
      // Splice rather than refetch: the sender's own thread gets the pin now, and
      // a full refetch of a long chat for one new row is the slowest possible way
      // to show something we already have.
      queryClient.setQueryData<MessageRow[]>(chatKeys.messages(message.chatId), (prev) =>
        prev ? mergeMessages(prev, [message]) : prev
      );
      void queryClient.invalidateQueries({ queryKey: chatKeys.chats });
    },
  });
}

/* ── reports and moderation ─────────────────────────────────────────────────
 *
 * Filing a report is a fire-and-forget write: the response is deliberately
 * identical whether the row was created or an open one was refreshed, so nothing
 * here can show the reporter "how many reports already exist about this person",
 * which is information the reporter has no business having.
 */

export const REPORT_REASONS = [
  ["spam", "Spam or scams"],
  ["harassment", "Harassment or bullying"],
  ["hate", "Hate speech"],
  ["violence", "Violence or threats"],
  ["sexual_content", "Sexual content"],
  ["other", "Something else"],
] as const;

export type ReportTargetKind = "user" | "message" | "chat";

export function useFileReport() {
  return useMutation({
    mutationFn: (fields: {
      targetType: ReportTargetKind;
      targetId: string;
      reason: string;
      details?: string;
    }) => postJson<{ ok: boolean }>("/api/reports", fields),
  });
}

export type AdminReport = {
  id: string;
  targetType: ReportTargetKind;
  targetId: string;
  reason: string;
  details: string | null;
  status: string;
  createdAt: string;
  reporter: { id: string; label: string } | null;
};

export type AdminReportDetail = {
  report: AdminReport & { reporterLabel: string | null };
  target: Record<string, unknown> & { kind: string; exists: boolean };
};

export function useAdminReports(enabled: boolean, status: "open" | "dismissed" | "actioned" = "open", offset = 0) {
  return useQuery({
    queryKey: ["admin-reports", status, offset],
    queryFn: () => getJson<{ reports: AdminReport[]; openCount: number }>(`/api/admin/reports?status=${status}&limit=50&offset=${offset}`),
    enabled,
  });
}

export function useAdminReportDetail(id: string | null) {
  return useQuery({
    queryKey: ["admin-report", id ?? ""],
    queryFn: () => getJson<AdminReportDetail>(`/api/admin/reports/${encodeURIComponent(id!)}`),
    enabled: !!id,
  });
}

export function useResolveReport() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (fields: { id: string; status: "dismissed" | "actioned" }) =>
      postJson<{ ok: boolean; resolved: boolean }>(`/api/admin/reports/${encodeURIComponent(fields.id)}`, {
        status: fields.status,
      }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["admin-reports"] });
      queryClient.invalidateQueries({ queryKey: ["admin-report"] });
    },
  });
}

export function useReportAccountAction() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (fields: { id: string; action: "suspend" | "reinstate"; reason: string }) =>
      postJson<{ ok: boolean }>(`/api/admin/reports/${encodeURIComponent(fields.id)}/account`, { action: fields.action, reason: fields.reason }),
    onSuccess: () => { client.invalidateQueries({ queryKey: ["admin-report"] }); client.invalidateQueries({ queryKey: ["admin-reports"] }); },
  });
}

/* ── two-step recovery codes ──────────────────────────────────────────────────
 *
 * The list of codes is returned exactly once, by the regenerate call, and is never
 * fetched: the server stores only hashes, so `useRecoveryCodes` can honestly
 * report counts and nothing more. A UI that could re-display live codes would be
 * a UI that asked the server to keep them.
 */

export type RecoveryCodeStatus = {
  twoStepEnabled: boolean;
  total: number;
  unused: number;
  used: number;
};

export function useRecoveryCodes(enabled: boolean) {
  return useQuery({
    queryKey: ["recovery-codes"],
    queryFn: () => getJson<RecoveryCodeStatus>("/api/security/two-step/recovery"),
    enabled,
  });
}

/** Mint a fresh set; the previous one stops working at the same instant. */
export function useRegenerateRecoveryCodes() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: () => postJson<{ ok: boolean; codes: string[]; count: number }>("/api/security/two-step/recovery", {}),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ["recovery-codes"] }),
  });
}

/** Spend one code to set a new passcode while locked out. */
export function useRecoverTwoStep() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (fields: { code: string; password: string }) =>
      postJson<{ ok: boolean; remaining: number }>("/api/security/two-step/recover", fields),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["recovery-codes"] });
      queryClient.invalidateQueries({ queryKey: chatKeys.me });
    },
  });
}

/* ── scheduled sends ──────────────────────────────────────────────────────────
 *
 * The queue is a list of rows the sender owns, and the only mutation offered on it
 * is a cancel. Deliberately absent: editing a queued message. "Send this at nine"
 * that can be rewritten in place is a feature that needs its own history, and the
 * person who changes their mind cancels and types again — which is also what makes
 * the cancel provably a cancel, with nothing left behind.
 */

export type ScheduledEntry = {
  id: string;
  chatId: string;
  content: string;
  scheduledAt: string;
  status: string;
  attempts: number;
  lastError: string | null;
};

export function useScheduledMessages(chatId: string | null) {
  return useQuery({
    queryKey: ["scheduled", chatId ?? ""],
    queryFn: () =>
      getJson<{ scheduled: ScheduledEntry[] }>(
        `/api/messages/scheduled${chatId ? `?chatId=${encodeURIComponent(chatId)}` : ""}`
      ),
    enabled: !!chatId,
    // The queue changes when a person queues or cancels, both of which happen in
    // this component; a poll would be a request per open chat per tick for a list
    // that is usually empty.
    staleTime: 30_000,
  });
}

export function useScheduleMessage(chatId: string | null) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (fields: { content: string; scheduledAt: string; replyToId?: string | null }) =>
      postJson<{ ok: true; scheduled: ScheduledEntry }>("/api/messages/scheduled", {
        chatId,
        ...fields,
      }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ["scheduled", chatId ?? ""] });
    },
  });
}

export function useCancelScheduled(chatId: string | null) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => deleteJson<{ ok: boolean }>(`/api/messages/scheduled/${encodeURIComponent(id)}`),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ["scheduled", chatId ?? ""] });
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

export type ChangeEmailPayload = { newEmail: string; currentPassword: string };

/**
 * Start an email change. Mails a verification link to the NEW address; the
 * login only moves when that link is opened, so there is nothing to refresh
 * optimistically here — the profile is refetched so a completed change (made
 * on another tab, or just now verified) shows up without a reload.
 */
export function useChangeEmail() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (fields: ChangeEmailPayload) =>
      postJson<{ ok: boolean; message?: string }>("/api/me/email", fields),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: chatKeys.me });
    },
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
    mutationFn: (fields: { name: string; memberIds: string[]; secret?: boolean }) =>
      postJson<{ id: string }>("/api/groups", fields),
    onSuccess: (_data, fields) => {
      queryClient.invalidateQueries({ queryKey: chatKeys.chats });
      /*
       * A secret group needs its first key, and only the creator's device can
       * make one — the server never sees a key and cannot mint one. Done here
       * rather than in the component so that every path that can create a secret
       * group also funds it; a group with no key is a group nobody can send in.
       */
      if (fields.secret && _data?.id) {
        void import("@/lib/secret-group").then(async ({ rotateAndAnnounceGroupKey }) => {
          await rotateAndAnnounceGroupKey(_data.id);
        });
      }
    },
  });
}

/**
 * Rotate a secret group's key after a membership change.
 *
 * A no-op for an ordinary group, and a no-op for a secret group this device holds
 * no key for — which is the honest outcome when the caller is not in a position to
 * mint one. The failure is quiet on purpose: the alternative is a toast about
 * cryptography on a group where the person was just adding a friend.
 */
async function rotateIfSecretGroup(chatId: string, queryClient: QueryClient): Promise<void> {
  const { currentGroupKey, rotateAndAnnounceGroupKey } = await import("@/lib/secret-group");
  if (!currentGroupKey(chatId)) return;
  const rotated = await rotateAndAnnounceGroupKey(chatId);
  if (rotated) queryClient.invalidateQueries({ queryKey: chatKeys.messages(chatId) });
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
  // Membership and metadata changes post a service message into the room.
  queryClient.invalidateQueries({ queryKey: chatKeys.messages(chatId) });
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
    onSuccess: () => {
      if (!chatId) return;
      invalidateGroup(queryClient, chatId);
      // Membership changed, so the key must change with it. A newcomer is handed
      // the NEW key only: they cannot read what was sent before they arrived,
      // which is the honest reading of "joined the group".
      void rotateIfSecretGroup(chatId, queryClient);
    },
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
    onSuccess: (result) => {
      if (!chatId) return;
      invalidateGroup(queryClient, chatId);
      /*
       * Someone was removed, so the key has to change or they keep reading.
       *
       * Unless the caller is the one who left: they no longer have standing to
       * mint a key for a group they are not in, and the remaining members' own
       * devices will rotate when they next notice. Rotating on the way out would
       * also mean a departing member gets the last word on the group's key.
       */
      if (!result.left) void rotateIfSecretGroup(chatId, queryClient);
    },
  });
}

/** Update a group's description, photo and/or permissions. */
export function useUpdateGroup(chatId: string | null) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (fields: {
      description?: string | null;
      image?: string | null;
      onlyAdminsPost?: boolean;
      allowMembersEdit?: boolean;
    }) => putJson<GroupDetail>(`/api/groups/${encodeURIComponent(chatId!)}`, fields),
    onSuccess: () => chatId && invalidateGroup(queryClient, chatId),
  });
}

/** Live invite links for a group. Moderators only; the API enforces that. */
export function useGroupInvites(chatId: string | null, enabled = true) {
  return useQuery({
    queryKey: chatKeys.groupInvites(chatId ?? ""),
    queryFn: () =>
      getJson<{ invites: ChatInvite[] }>(`/api/groups/${encodeURIComponent(chatId!)}/invites`),
    enabled: !!chatId && enabled,
  });
}

/** Mint a new invite link. */
export function useCreateInvite(chatId: string | null) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (options: { expiresInMinutes?: number | null; maxUses?: number | null }) =>
      postJson<{ invite: ChatInvite }>(
        `/api/groups/${encodeURIComponent(chatId!)}/invites`,
        options
      ),
    onSuccess: () =>
      chatId &&
      queryClient.invalidateQueries({ queryKey: chatKeys.groupInvites(chatId) }),
  });
}

/** Revoke an invite link. */
export function useRevokeInvite(chatId: string | null) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (inviteId: string) => {
      const res = await fetch(
        `/api/groups/${encodeURIComponent(chatId!)}/invites/${encodeURIComponent(inviteId)}`,
        { method: "DELETE" }
      );
      const body = await res.json().catch(() => null);
      if (!res.ok) throw new ApiError(res.status, body?.error ?? `Request failed (${res.status})`);
      return body as { ok: true };
    },
    onSuccess: () =>
      chatId &&
      queryClient.invalidateQueries({ queryKey: chatKeys.groupInvites(chatId) }),
  });
}

/** Redeem an invite code and join the group behind it. */
export function useRedeemInvite() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (code: string) =>
      postJson<{ chatId: string; already: boolean }>(
        `/api/invites/${encodeURIComponent(code)}`,
        {}
      ),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: chatKeys.chats });
    },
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
// The offline threshold in lib/constants.ts is expressed as a multiple of this
// interval, so the two must not drift apart — hence one shared constant.
const PRESENCE_INTERVAL_MS = PRESENCE_HEARTBEAT_MS;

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
/**
 * Block or unblock someone.
 *
 * Blocking already had storage and a settings list, but no way to actually
 * block a person from their profile — so the enforcement added in Phase 0 was
 * unreachable for a normal user. Both the profile and the chat list depend on
 * the outcome, so both are invalidated.
 */
export function useSetBlocked() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async ({ userId, blocked }: { userId: string; blocked: boolean }) => {
      const res = await fetch("/api/blocked", {
        method: blocked ? "POST" : "DELETE",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ userId }),
      });
      const body = await res.json().catch(() => null);
      if (!res.ok) throw new ApiError(res.status, body?.error ?? "Couldn't update block");
      return body as { ok?: boolean; removed?: boolean };
    },
    onSuccess: (_data, vars) => {
      queryClient.invalidateQueries({ queryKey: chatKeys.userProfile(vars.userId) });
      queryClient.invalidateQueries({ queryKey: chatKeys.chats });
      queryClient.invalidateQueries({ queryKey: chatKeys.contacts });
    },
  });
}

export function useUserProfile(userId: string | null, chatId?: string | null) {
  return useQuery({
    queryKey: [...chatKeys.userProfile(userId ?? ""), chatId ?? ""],
    queryFn: () =>
      chatId
        ? getJson<ProfileSummary>(
            `/api/users/${encodeURIComponent(userId!)}?chatId=${encodeURIComponent(chatId)}`
          )
        : getJson<ProfileSummary>(`/api/users/${encodeURIComponent(userId!)}`),
    enabled: !!userId,
  });
}

export type UserMutualsPayload = {
  mutualGroups: MutualGroupSummary[];
  mutualContacts: MutualContactSummary[];
};

export function useUserMutuals(userId: string | null, enabled = true) {
  return useQuery({
    queryKey: chatKeys.userMutuals(userId ?? ""),
    queryFn: () =>
      getJson<UserMutualsPayload>(
        `/api/users/${encodeURIComponent(userId!)}/mutuals`
      ),
    enabled: !!userId && enabled,
  });
}

export function useUpdateUserNote() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ userId, note }: { userId: string; note: string }) =>
      putJson<{ ok: boolean; note: string | null }>(
        `/api/users/${encodeURIComponent(userId)}/note`,
        { note }
      ),
    onSuccess: (res, vars) => {
      queryClient.setQueryData<ProfileSummary | undefined>(
        chatKeys.userProfile(vars.userId),
        (prev) => (prev ? { ...prev, viewerNote: res.note } : prev)
      );
    },
  });
}

/**
 * Per-participant chat flags (pin / mute / archive / folder).
 *
 * One hook for all four because they are one endpoint and one row
 * (chat_participants) — a separate "archiveChat" mutation would be a second
 * copy of the same optimistic-update logic. The cached list is patched
 * immediately (archiving must feel instant) and rolled back if the PATCH fails.
 * Only the fields named in the payload are touched, so archiving never resets
 * unread state, mute, pin or the last-message preview.
 */
export type ChatFlagPatch = {
  pinned?: boolean;
  muted?: boolean;
  /** Snooze (7.11): mute until this instant, ISO-8601. */
  snoozedUntil?: string;
  archived?: boolean;
  folder?: string | null;
};

export function useUpdateChatFlags() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: ({ chatId, patch }: { chatId: string; patch: ChatFlagPatch }) => {
      // The endpoint takes seconds, not a timestamp: the client owns the clock
      // the user picked the preset against, and shipping an absolute instant
      // would let a phone with a skewed clock snooze a chat into last week.
      const { snoozedUntil, ...rest } = patch;
      const body: Record<string, unknown> = rest;
      if (snoozedUntil) {
        body.snoozeSeconds = Math.max(
          1,
          Math.round((new Date(snoozedUntil).getTime() - Date.now()) / 1000)
        );
      }
      return patchJson<{ ok: boolean }>(`/api/chats/${encodeURIComponent(chatId)}`, body);
    },
    onMutate: async ({ chatId, patch }) => {
      await queryClient.cancelQueries({ queryKey: chatKeys.chats });
      const before = queryClient
        .getQueryData<ChatSummary[]>(chatKeys.chats)
        ?.find((c) => c.id === chatId);
      // Only the fields this mutation actually changes are remembered, so a
      // rollback can restore them without touching anything else.
      const restore: Partial<ChatSummary> | null = before
        ? {
            ...(patch.pinned !== undefined ? { isPinned: before.isPinned } : {}),
            ...(patch.muted !== undefined || patch.snoozedUntil !== undefined
              ? { isMuted: before.isMuted, mutedUntil: before.mutedUntil }
              : {}),
            ...(patch.archived !== undefined ? { isArchived: before.isArchived } : {}),
            ...(patch.folder !== undefined ? { folder: before.folder } : {}),
          }
        : null;

      queryClient.setQueryData<ChatSummary[]>(chatKeys.chats, (prev) => {
        if (!prev) return prev;
        const next = prev.map((c) =>
          c.id === chatId
            ? {
                ...c,
                ...(patch.pinned !== undefined ? { isPinned: patch.pinned } : {}),
                ...(patch.muted !== undefined ? { isMuted: patch.muted } : {}),
                ...(patch.snoozedUntil !== undefined
                  ? { isMuted: true, mutedUntil: patch.snoozedUntil }
                  : {}),
                ...(patch.archived !== undefined ? { isArchived: patch.archived } : {}),
                ...(patch.folder !== undefined ? { folder: patch.folder } : {}),
              }
            : c
        );
        // Pinning changes the chat's position, so the cache has to be re-sorted
        // for the row to jump to the top immediately rather than after the next
        // poll. Sorted with the same comparator the server uses.
        return patch.pinned !== undefined ? next.sort(compareChats) : next;
      });
      return { restore };
    },
    onError: (_err, { chatId }, context) => {
      // Roll back ONLY this chat's own fields.
      //
      // Restoring a whole-list snapshot here (the obvious implementation) is a
      // real bug: two mutations overlap constantly on a slow connection, and
      // the loser's snapshot predates the winner's optimistic write, so a
      // failed mute on chat B would silently un-pin chat A. Rolling back the
      // exact fields this request touched cannot disturb any other chat, or
      // any other field of the same chat.
      const restore = context?.restore;
      if (!restore) return;
      queryClient.setQueryData<ChatSummary[]>(chatKeys.chats, (prev) => {
        if (!prev) return prev;
        const next = prev.map((c) => (c.id === chatId ? { ...c, ...restore } : c));
        return restore.isPinned !== undefined ? next.sort(compareChats) : next;
      });
    },
    onSettled: () => {
      queryClient.invalidateQueries({ queryKey: chatKeys.chats });
    },
  });
}

/**
 * Persist a new pinned-chat order after a drag (PUT /api/chats/pin-order).
 *
 * The pinned rows are renumbered 1..n in the cache immediately so the sidebar
 * keeps the arrangement the finger left it in; on failure the pinnedOrder of
 * exactly the chats this request touched is restored — same per-field rollback
 * discipline as useUpdateChatFlags, so an unrelated concurrent change is never
 * clobbered by this request's rollback.
 */
export function useReorderPinnedChats() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: (orderedIds: string[]) =>
      putJson<{ ok: boolean }>("/api/chats/pin-order", { chatIds: orderedIds }),
    onMutate: async (orderedIds: string[]) => {
      await queryClient.cancelQueries({ queryKey: chatKeys.chats });
      const before = queryClient.getQueryData<ChatSummary[]>(chatKeys.chats);
      const pinnedBefore = new Map<string, number | null>(
        (before ?? [])
          .filter((c) => c.isPinned)
          .map((c) => [c.id, c.pinnedOrder ?? null])
      );
      // Only the fields this request changes (each pinned chat's rank) are
      // remembered for rollback.
      const restore = new Map(pinnedBefore);

      queryClient.setQueryData<ChatSummary[]>(chatKeys.chats, (prev) => {
        if (!prev) return prev;
        const pinnedSet = new Set(prev.filter((c) => c.isPinned).map((c) => c.id));
        if (orderedIds.length !== pinnedSet.size || !orderedIds.every((id) => pinnedSet.has(id))) {
          // The server would reject this list too (409); do not optimistically
          // apply an order the data layer will refuse.
          return prev;
        }
        const rank = new Map(orderedIds.map((id, i) => [id, i + 1]));
        const next = prev.map((c) =>
          c.isPinned ? { ...c, pinnedOrder: rank.get(c.id) ?? null } : c
        );
        return next.sort(compareChats);
      });
      return { restore };
    },
    onError: (_err, _orderedIds, context) => {
      const restore = context?.restore;
      if (!restore || restore.size === 0) return;
      queryClient.setQueryData<ChatSummary[]>(chatKeys.chats, (prev) => {
        if (!prev) return prev;
        const next = prev.map((c) =>
          c.isPinned && restore.has(c.id) ? { ...c, pinnedOrder: restore.get(c.id) ?? null } : c
        );
        return next.sort(compareChats);
      });
    },
    onSettled: () => {
      queryClient.invalidateQueries({ queryKey: chatKeys.chats });
    },
  });
}

/**
 * The rows removed in this tab, so Undo does not have to keep them in React
 * state: the toast outlives the component that raised it, and an entry is
 * dropped once it has been used — a second Undo on the same chat would re-add a
 * row the server may already have refused.
 */
const removedChats = new Map<string, ChatSummary>();

/**
 * Undo "remove chat" (7.9) — POST /api/chats/:id/restore.
 *
 * Optimistic in the opposite direction from `useLeaveChatList`: the row goes
 * back immediately (so the toast's Undo feels instant) and is taken out again if
 * the server refuses. The refetch on settle reconciles the real order.
 */
export function useRestoreChatToList() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: (chatId: string) =>
      postJson<{ ok: boolean }>(`/api/chats/${encodeURIComponent(chatId)}/restore`, {}),
    onMutate: async (chatId: string) => {
      await queryClient.cancelQueries({ queryKey: chatKeys.chats });
      const removed = removedChats.get(chatId);
      removedChats.delete(chatId);
      if (!removed) return { restored: undefined };
      queryClient.setQueryData<ChatSummary[]>(chatKeys.chats, (prev) => {
        if (!prev) return prev;
        if (prev.some((c) => c.id === chatId)) return prev;
        return [...prev, removed].sort(compareChats);
      });
      return { restored: removed };
    },
    onError: (_err, chatId) => {
      queryClient.setQueryData<ChatSummary[]>(chatKeys.chats, (prev) =>
        prev?.filter((c) => c.id !== chatId)
      );
    },
    onSettled: () => {
      queryClient.invalidateQueries({ queryKey: chatKeys.chats });
    },
  });
}

/** Remove a chat from the caller's own list (DELETE /api/chats/:id). */
export function useLeaveChatList() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: (chatId: string) =>
      deleteJson<{ ok: boolean }>(`/api/chats/${encodeURIComponent(chatId)}`),
    // Leaving a chat drops its decrypted text from the local search index. The
    // index is memory-only, so this is not about persistence — it is about a
    // conversation you have left still turning up in your search results.
    onSuccess: (_result, chatId: string) => {
      clearSecretIndex(chatId);
    },
    onMutate: async (chatId: string) => {
      await queryClient.cancelQueries({ queryKey: chatKeys.chats });
      // Only the removed row is remembered, not the whole list — see the note
      // on useUpdateChatFlags.onError. Restoring a full snapshot would undo any
      // concurrent in-flight change to a different chat.
      const removed = queryClient
        .getQueryData<ChatSummary[]>(chatKeys.chats)
        ?.find((c) => c.id === chatId);
      // Kept for the Undo toast, which outlives this call by a few seconds.
      if (removed) removedChats.set(chatId, removed);
      queryClient.setQueryData<ChatSummary[]>(chatKeys.chats, (prev) =>
        prev?.filter((c) => c.id !== chatId)
      );
      return { removed };
    },
    onError: (_err, chatId, context) => {
      const removed = context?.removed;
      if (!removed) return;
      queryClient.setQueryData<ChatSummary[]>(chatKeys.chats, (prev) => {
        if (!prev) return prev;
        // Guard against a concurrent refetch having already re-added it.
        if (prev.some((c) => c.id === chatId)) return prev;
        return [...prev, removed].sort(compareChats);
      });
    },
    onSettled: () => {
      queryClient.invalidateQueries({ queryKey: chatKeys.chats });
    },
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

/**
 * Find or create the caller's Saved Messages chat (lazy, idempotent). Used by
 * the dedicated sidebar row so a brand-new account can open Saved Messages
 * before it has ever been created; the returned id is the chat to select, and
 * the chat list is invalidated so the next poll carries the new entry.
 */
export function useEnsureSavedChat() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: () => postJson<{ id: string; existed: boolean }>("/api/saved", {}),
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

/**
 * Client-side shape of the filters the search endpoint accepts. Mirrors
 * MessageSearchFilters in lib/queries.ts so browser code never imports the
 * Drizzle-bearing module.
 */
export type MessageSearchFilters = {
  /** Restrict to one chat — the in-chat search box. Narrows; never widens. */
  chatId?: string;
  from?: string;
  has?: "photo" | "video" | "voice" | "file" | "link";
  after?: string;
  before?: string;
};

/**
 * One hit from message search. Mirrors MessageSearchHit in lib/queries.ts;
 * declared here so browser code never imports the Drizzle-bearing module.
 */
export type MessageSearchHit = {
  id: string;
  chatId: string;
  chatName: string | null;
  chatType: string;
  peerUsername: string | null;
  peerDisplayName: string | null;
  peerImage: string | null;
  content: string;
  createdAt: string;
  senderId: string;
  senderName: string | null;
  senderUsername: string | null;
  isMine: boolean;
  filename?: string | null;
};

/**
 * Debounced search across the text of every message in the caller's chats,
 * narrowed by the optional filters (sender, media kind, date range).
 *
 * The search is enabled when there is either a text term or at least one
 * filter, so a filter-only query (e.g. "every photo") works while a single
 * keystroke still does not hit the endpoint.
 */
/**
 * Decrypt a page of rows, then index the plaintext of the ones that needed it.
 *
 * This is the only place secret plaintext is searchable, and it is here because
 * it is the only place the plaintext exists: the server holds ciphertext and
 * cannot index what it cannot read, and shipping the words up to be indexed
 * would undo the encryption. See lib/secret-search-index.ts for what that costs
 * (only what this device has already decrypted is findable) and why that is the
 * right trade.
 *
 * The "was this row encrypted" test is identity, not guesswork: decryptSecretRow
 * returns a NEW object when it decrypted an envelope and the same reference when
 * the row was never encrypted.
 */
async function decryptAndIndexSecretRows(chatId: string, rows: MessageRow[]): Promise<MessageRow[]> {
  const out = await decryptSecretRows(chatId, rows);
  const indexed: SecretSearchEntry[] = [];
  for (let i = 0; i < out.length; i += 1) {
    if (out[i] === rows[i]) continue;
    const row = out[i];
    if (!row.content) continue;
    indexed.push({
      messageId: row.id,
      chatId,
      senderId: row.senderId,
      senderName: row.senderName ?? null,
      text: row.content,
      createdAt: row.createdAt,
    });
  }
  if (indexed.length > 0) indexSecretMessages(indexed);
  /*
   * Drop the rows that turned out to be group keys. Nobody wrote them, so nothing
   * should appear in the list — and their content is key material, which is not
   * something to leave sitting in a render cache next to real messages.
   *
   * The identity check above already skips them for search (their content is
   * nulled), but they would still reach the list as empty bubbles.
   */
  return out.filter((row) => !row.secretKeyMessage);
}

/**
 * Local search hits from the secret-chat index, shaped for the same result list
 * the server's hits use.
 *
 * Re-renders when the index changes, so scrolling a secret chat into view makes
 * its messages findable without the caller having to know that happened.
 */
export function useSecretSearchHits(rawQuery: string): SecretSearchEntry[] {
  const term = useDebouncedValue(rawQuery.trim(), SEARCH_DEBOUNCE_MS);
  const [, bump] = useReducer((n: number) => n + 1, 0);
  useEffect(() => subscribeSecretIndex(bump), []);
  return useMemo(
    () => (term.length >= MIN_SEARCH_QUERY ? searchSecretIndex(term) : []),
    [term]
  );
}

export function useSearchMessages(rawQuery: string, filters: MessageSearchFilters = {}) {
  const term = useDebouncedValue(rawQuery.trim(), SEARCH_DEBOUNCE_MS);
  // The sender box is typed like the search box, so it gets the same debounce;
  // the chips and date pickers are discrete choices that settle in one change.
  const from = useDebouncedValue(filters.from?.trim() ?? "", SEARCH_DEBOUNCE_MS);
  const effective: MessageSearchFilters = { ...filters, from };

  return useQuery({
    queryKey: chatKeys.messageSearch(term, effective),
    queryFn: () => getJson<MessageSearchHit[]>(messageSearchUrl(term, effective)),
    enabled: term.length >= MIN_SEARCH_QUERY || hasActiveFilter(effective),
    staleTime: 30_000,
    placeholderData: (previous) => previous,
  });
}

/** Filename search is a separate, explicitly scoped server query. */
export function useSearchFiles(rawQuery: string, enabled: boolean) {
  const term = useDebouncedValue(rawQuery.trim(), SEARCH_DEBOUNCE_MS);
  return useQuery({
    queryKey: ["search-files", term],
    queryFn: () => getJson<MessageSearchHit[]>(`/api/search/messages?${new URLSearchParams({ q: term, filenames: "1" })}`),
    enabled: enabled && term.length >= MIN_SEARCH_QUERY,
    staleTime: 30_000,
  });
}

/** Any non-text filter counts as something to search for. */
function hasActiveFilter(filters: MessageSearchFilters): boolean {
  return Boolean(
    filters.from?.trim() || filters.has || filters.after || filters.before
  );
}

/** Build the search URL, encoding only the parameters that are actually set. */
function messageSearchUrl(term: string, filters: MessageSearchFilters): string {
  // URLSearchParams percent-encodes every value, so this is parameterisation,
  // not string building — the search box can contain anything.
  const qs = new URLSearchParams();
  if (term) qs.set("q", term);
  if (filters.chatId) qs.set("chatId", filters.chatId);
  if (filters.from?.trim()) qs.set("from", filters.from.trim());
  if (filters.has) qs.set("has", filters.has);
  if (filters.after) qs.set("after", filters.after);
  if (filters.before) qs.set("before", filters.before);
  return `/api/search/messages?${qs.toString()}`;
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
/** Update a channel's description, photo and/or visibility. */
/** Promote a subscriber to channel admin (may broadcast), or demote them. */
export function useSetChannelMemberRole(chatId: string | null) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ userId, role }: { userId: string; role: "admin" | "member" }) =>
      patchJson<GroupDetail>(
        `/api/channels/${encodeURIComponent(chatId!)}/members/${encodeURIComponent(userId)}`,
        { role }
      ),
    onSuccess: () => {
      if (!chatId) return;
      queryClient.invalidateQueries({ queryKey: chatKeys.channelDetail(chatId) });
      queryClient.invalidateQueries({ queryKey: chatKeys.chats });
    },
  });
}

export function useUpdateChannel(chatId: string | null) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (fields: {
      description?: string | null;
      image?: string | null;
      isPublic?: boolean;
    }) => putJson<GroupDetail>(`/api/channels/${encodeURIComponent(chatId!)}`, fields),
    onSuccess: () => {
      if (!chatId) return;
      queryClient.invalidateQueries({ queryKey: chatKeys.channelDetail(chatId) });
      queryClient.invalidateQueries({ queryKey: chatKeys.chats });
      queryClient.invalidateQueries({ queryKey: chatKeys.discoverChannels });
    },
  });
}

/** Live invite links for a channel. Moderators only; the API enforces that. */
export function useChannelInvites(chatId: string | null, enabled = true) {
  return useQuery({
    queryKey: chatKeys.channelInvites(chatId ?? ""),
    queryFn: () =>
      getJson<{ invites: ChatInvite[] }>(`/api/channels/${encodeURIComponent(chatId!)}/invites`),
    enabled: !!chatId && enabled,
  });
}

/** Mint a channel invite link. */
export function useCreateChannelInvite(chatId: string | null) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (options: { expiresInMinutes?: number | null; maxUses?: number | null }) =>
      postJson<{ invite: ChatInvite }>(
        `/api/channels/${encodeURIComponent(chatId!)}/invites`,
        options
      ),
    onSuccess: () =>
      chatId && queryClient.invalidateQueries({ queryKey: chatKeys.channelInvites(chatId) }),
  });
}

/** Revoke a channel invite link. */
export function useRevokeChannelInvite(chatId: string | null) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (inviteId: string) => {
      const res = await fetch(
        `/api/channels/${encodeURIComponent(chatId!)}/invites/${encodeURIComponent(inviteId)}`,
        { method: "DELETE" }
      );
      const body = await res.json().catch(() => null);
      if (!res.ok) throw new ApiError(res.status, body?.error ?? `Request failed (${res.status})`);
      return body as { ok: true };
    },
    onSuccess: () =>
      chatId && queryClient.invalidateQueries({ queryKey: chatKeys.channelInvites(chatId) }),
  });
}

export function useDiscoverChannels(query = "") {
  const term = query.trim();
  return useQuery({
    queryKey: [...chatKeys.discoverChannels, term] as const,
    queryFn: () =>
      getJson<ChannelDirectoryEntry[]>(
        term ? `/api/channels?q=${encodeURIComponent(term)}` : "/api/channels"
      ),
    // Keep the previous list on screen while a new search resolves, so typing
    // does not flash an empty directory between keystrokes.
    placeholderData: (prev) => prev,
  });
}

/**
 * Report channel posts as seen.
 *
 * Deliberately fire-and-forget: a failed view report is not something to
 * interrupt the reader about, and it will be retried the next time the same
 * posts are on screen.
 */
export function useRecordViews(chatId: string | null) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (messageIds: string[]) =>
      postJson<{ recorded: number }>(`/api/chats/${encodeURIComponent(chatId!)}/views`, {
        messageIds,
      }),
    onSuccess: (result) => {
      // Only disturb the cache when something was actually new.
      if (chatId && result.recorded > 0) {
        queryClient.invalidateQueries({ queryKey: chatKeys.messages(chatId) });
      }
    },
    onError: () => {},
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
    onSuccess: (_result, chatId: string) => {
      queryClient.invalidateQueries({ queryKey: chatKeys.chats });
      if (kind === "channel") queryClient.invalidateQueries({ queryKey: chatKeys.discoverChannels });
      clearSecretIndex(chatId);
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
    onSuccess: async (data) => {
      if (!chatId) return;
      if (data.message) {
        const delivered = await decryptSecretRow(chatId, data.message);
        queryClient.setQueryData<MessageRow[]>(chatKeys.messages(chatId), (prev) =>
          replaceMessage(prev, delivered)
        );
      }
      // The banner reads its own endpoint (unpinning has to fall back to the
      // next-newest pin, which only the server knows).
      queryClient.invalidateQueries({ queryKey: chatKeys.pinned(chatId) });
    },
  });
}

/**
 * The chat's pinned message, for the banner above the thread.
 *
 * Invalidated by usePinMessage rather than polled: pinning is rare, and the
 * realtime "message-update" frame already nudges the thread.
 */
export function usePinnedMessage(chatId: string | null) {
  return useQuery({
    queryKey: chatKeys.pinned(chatId ?? ""),
    enabled: !!chatId,
    queryFn: async () => {
      const { message } = await getJson<{ message: MessageRow | null }>(
        `/api/chats/${encodeURIComponent(chatId!)}/pinned`
      );
      return message ? decryptSecretRow(chatId!, message) : null;
    },
    staleTime: 30_000,
  });
}

/**
 * Copy a message into other chats.
 *
 * The affected threads are invalidated rather than patched: the forward lands
 * in conversations that are not on screen, and the server row (with its
 * forwarded-from provenance) is the one worth showing when the user gets there.
 */
export function useForwardMessage() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ messageId, chatIds }: { messageId: string; chatIds: string[] }) =>
      postJson<{ forwarded: { chatId: string; message: MessageRow }[] }>(
        `/api/messages/${encodeURIComponent(messageId)}/forward`,
        { chatIds }
      ),
    onSuccess: (data) => {
      for (const f of data.forwarded) {
        queryClient.invalidateQueries({ queryKey: chatKeys.messages(f.chatId) });
      }
      queryClient.invalidateQueries({ queryKey: chatKeys.chats });
    },
  });
}

/**
 * Fetch the window of messages around `messageId` and splice it into the
 * thread cache, so jumping to an old message works even when it is far outside
 * the loaded history.
 *
 * Returns whether the target is now present; the caller scrolls to it.
 */
export function useLoadMessageContext(chatId: string | null) {
  const queryClient = useQueryClient();

  return useCallback(
    async (messageId: string): Promise<MessageRow | null> => {
      if (!chatId) return null;
      const key = chatKeys.messages(chatId);

      const existing = queryClient.getQueryData<MessageRow[]>(key) ?? [];
      const already = existing.find((m) => m.id === messageId);
      if (already) return already;

      try {
        const rows = await decryptSecretRows(
          chatId,
          await getJson<MessageRow[]>(
            `/api/messages/context?chatId=${encodeURIComponent(chatId)}` +
              `&messageId=${encodeURIComponent(messageId)}`
          )
        );
        if (rows.length === 0) return null;
        // The row is returned whatever it is, but only top-level messages are spliced
        // into the line: this cache holds the root-only page the server just filtered,
        // and re-adding a reply here would put a bubble on screen that every other
        // reader of this chat will not see — until the next poll quietly removed it.
        const line = rows.filter((r) => !r.parentMessageId && !r.secretKeyMessage);
        if (line.length > 0) {
          queryClient.setQueryData<MessageRow[]>(key, (prev) => mergeMessages(line, prev ?? []));
        }
        return rows.find((m) => m.id === messageId) ?? null;
      } catch {
        return null;
      }
    },
    [chatId, queryClient]
  );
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

// ── Composer drafts ──────────────────────────────────────────────────────────

const DRAFT_SAVE_DEBOUNCE_MS = 800;

/**
 * The server-side shape of an attachment held by a draft. Mirrors what the
 * composer sends when it posts a media message, minus anything that only exists
 * on the wire after upload (the `backend` hint).
 */
export type DraftAttachmentMeta = {
  type: string;
  key?: string | null;
  url: string;
  filename?: string | null;
  mimeType?: string | null;
  size?: number | null;
  width?: number | null;
  height?: number | null;
  duration?: number | null;
};

/** The composer state a draft saves and restores: text, quote, uploads. */
export interface DraftSnapshot {
  content: string;
  replyToId: string | null;
  attachments: DraftAttachmentMeta[];
}

/** Write one draft to the server. `keepalive` for the page-teardown flush. */
function flushDraft(chatId: string, snapshot: DraftSnapshot, keepalive = false): void {
  void fetch(`/api/drafts/${encodeURIComponent(chatId)}`, {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      content: snapshot.content,
      replyToId: snapshot.replyToId,
      attachments: snapshot.attachments,
    }),
    keepalive,
  }).catch(() => {
    // A draft save that fails is corrected by the next autosave or reload.
  });
}

/**
 * Send a message into a chat that is not necessarily the one on screen.
 *
 * The composer's own send is `useSendMessage(chatId)`, bound to the chat it was
 * rendered for — which is the right thing for a keystroke and the wrong thing for
 * an upload that began in one conversation and finished after the user moved to
 * another. The batch carries its chat id, so the send names it explicitly instead
 * of asking whatever is on screen.
 *
 * The caches are refreshed for the destination chat, not the current one: the
 * message is real, and the person will see it the next time they are there.
 */
export function usePostMessageToChat() {
  const queryClient = useQueryClient();
  return useCallback(
    async (chatId: string, input: SendMessageInput) => {
      // Decrypted for the same reason every other row is: the destination may be
      // a secret chat, and its cache holds words, never envelopes.
      const row = await decryptSecretRow(chatId, await postSend(chatId, input));
      queryClient.setQueryData<MessageRow[]>(chatKeys.messages(chatId), (prev) =>
        prev ? replaceMessage(prev, row) : prev
      );
      void queryClient.invalidateQueries({ queryKey: chatKeys.messages(chatId) });
      void queryClient.invalidateQueries({ queryKey: chatKeys.chats });
      return row;
    },
    [queryClient]
  );
}

/**
 * Add finished uploads to a chat's draft — the chat they were uploaded FOR.
 *
 * This is the other half of "an upload belongs to the conversation it started
 * in". A file picked in one chat and finished after the user moved to another is
 * not the second chat's attachment, and it is no longer the composer's either
 * (that composer is showing a different conversation), so it is written where it
 * would have been had the user stayed: the draft, which the composer restores.
 *
 * Read-then-write rather than a blind PUT, because the destination chat usually
 * has a draft of its own by then — its text, its reply quote, its other staged
 * files — and a PUT built from only the new attachments would delete all of it.
 * The two requests happen while the user is in another chat, which is exactly
 * when nobody is racing them for that row.
 */
export async function appendDraftAttachments(
  chatId: string,
  attachments: DraftAttachmentMeta[],
  caption = ""
): Promise<void> {
  if (!attachments.length) return;
  const current = await getJson<{
    content: string | null;
    replyToId: string | null;
    attachments: DraftAttachmentMeta[] | null;
  }>(`/api/drafts/${encodeURIComponent(chatId)}`);

  const text = current.content ?? "";
  const words = caption.trim();
  await putJson(`/api/drafts/${encodeURIComponent(chatId)}`, {
    content: !words ? text : text.trim() ? `${text}\n${words}` : words,
    replyToId: current.replyToId ?? null,
    attachments: [...(current.attachments ?? []), ...attachments],
  });
}

/**
 * Attach load/autosave/flush behaviour to the composer's own state, so a draft —
 * text, reply quote and staged attachments — outlives the tab and the device.
 *
 * The composer keeps its plain `useState` values (that is what a dozen callbacks
 * already read and write), and this hook adds the three behaviours they lack:
 *
 *   • load — on chat change the saved state replaces whatever is in the box,
 *     via `applyLoaded` (which the composer uses to also re-fetch a reply quote
 *     and re-stage attachments);
 *   • autosave — debounced so a keystroke burst is one request;
 *   • flush — the pending state is written immediately when the chat changes or
 *     the page tears down, so a draft typed moments before leaving is not lost
 *     to the debounce window.
 *
 * The send path already empties the composer on success, so that same clearing
 * is what empties the server row — no extra coupling.
 */
export function useDraftPersistence(
  chatId: string | null,
  snapshot: DraftSnapshot,
  applyLoaded: (saved: DraftSnapshot) => void
): void {
  // Suppress the autosave for the state we are about to load, so a freshly read
  // draft is not written straight back (and the previous chat's state is never
  // written into the new one while the request is in flight).
  const suppressSave = useRef(true);
  // A slow draft response must not overwrite anything the person has typed,
  // attached or quoted since the request began, even if they subsequently clear it.
  const revision = useRef(0);
  const { content, replyToId, attachments } = snapshot;
  useEffect(() => {
    revision.current += 1;
  }, [content, replyToId, attachments, chatId]);

  useEffect(() => {
    suppressSave.current = true;
    if (!chatId) return;
    let cancelled = false;
    const requestedAt = revision.current;
    getJson<{ content: string | null; replyToId: string | null; attachments: DraftAttachmentMeta[] | null }>(
      `/api/drafts/${encodeURIComponent(chatId)}`
    )
      .then((d) => {
        if (cancelled || revision.current !== requestedAt) return;
        suppressSave.current = true;
        applyLoaded({
          content: d.content ?? "",
          replyToId: d.replyToId ?? null,
          attachments: d.attachments ?? [],
        });
      })
      .catch(() => {
        // A failed load is not worth interrupting the composer: keep the box as
        // it is, and let the next autosave re-establish the draft server-side.
        if (!cancelled) suppressSave.current = false;
      });
    return () => {
      cancelled = true;
    };
  }, [chatId, applyLoaded]);

  const pending = useRef<{ chatId: string; snapshot: DraftSnapshot } | null>(null);

  // Deps are the fields, not the `snapshot` object (which is rebuilt every
  // render), so a keystroke-adjacent re-render does not re-queue a save. The
  // closure's fields are the values of the change that triggered this run.
  useEffect(() => {
    if (suppressSave.current) {
      suppressSave.current = false;
      return;
    }
    if (!chatId) return;
    pending.current = { chatId, snapshot: { content, replyToId, attachments } };
    const id = window.setTimeout(() => {
      const p = pending.current;
      pending.current = null;
      if (p) flushDraft(p.chatId, p.snapshot);
    }, DRAFT_SAVE_DEBOUNCE_MS);
    return () => window.clearTimeout(id);
  }, [content, replyToId, attachments, chatId]);

  // Flush whatever is still waiting when this chat goes away (switch or unmount).
  useEffect(() => {
    return () => {
      const p = pending.current;
      pending.current = null;
      if (p) flushDraft(p.chatId, p.snapshot, true);
    };
  }, [chatId]);

  // …and when the page itself goes away.
  useEffect(() => {
    const onHide = () => {
      const p = pending.current;
      pending.current = null;
      if (p) flushDraft(p.chatId, p.snapshot, true);
    };
    window.addEventListener("pagehide", onHide);
    return () => window.removeEventListener("pagehide", onHide);
  }, []);
}
