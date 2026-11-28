"use client";
import { useCallback, useRef, useState } from "react";
import { toastInfo } from "@/lib/ui-toast";
import { useQueryClient } from "@tanstack/react-query";
import type { MessageRow } from "@/lib/chat-format";
import { chatKeys, prepareTimedMessage, useOpenTimedMessage } from "@/lib/chat-queries";
import { allowStreamFallback, loadMedia } from "./media-loader";
import { secretMediaTransform } from "./secret-media";

/**
 * Download-before-open for timed/self-destructing media.
 *
 * Tapping a sealed tile no longer starts the clock. The flow is:
 *
 *   1. PREPARE  — the server hands back the revealed row (with the attachment
 *      URL) while the tile stays sealed for everyone else and the shared
 *      countdown stays idle.
 *   2. DOWNLOAD — the entire file is fetched locally, with live progress on
 *      the tile. On a poor connection this is where the time goes, NOT out of
 *      the viewing window.
 *   3. CONFIRM  — the plain open-timed call. THIS stamps `timedOpenedAt` and
 *      starts the one shared countdown; the revealed row lands in the thread
 *      cache and renders instantly from the already-local bytes.
 *
 * One open runs at a time. If the pre-download itself proves impossible
 * (network drop, a store that won't serve CORS to fetch), the flow degrades to
 * the direct streaming open rather than a dead tile — the players are told the
 * URL may stream — and the user is warned that playback may buffer.
 */
export function useTimedOpen(
  chatId: string,
  messages: MessageRow[]
): {
  /** The tile whose download is running (drives its progress UI), or null. */
  timedOpening: { messageId: string; loaded: number; total: number | null } | null;
  /** Entry point: what the sealed tile's onClick calls. */
  openTimedFlow: (messageId: string) => Promise<void>;
  /** A revealed message's countdown hit zero (or the server says 410): drop it. */
  expireTimedLocally: () => void;
  /**
   * Start the clock on a timed message with nothing to download — a secret
   * chat's self-destructing text. Called once, when the bubble first appears.
   */
  startTimedClock: (messageId: string) => void;
} {
  const queryClient = useQueryClient();
  const openTimed = useOpenTimedMessage(chatId);
  // Depend on the mutation's `mutate`/`mutateAsync` (stable for the life of
  // the hook), never on the mutation object: React Query hands out a fresh
  // result object every render, and a callback keyed on it is re-created per
  // keystroke — which, passed down as a prop, re-renders every memoized bubble
  // in the thread each time the composer's text changes.
  const openTimedMutate = openTimed.mutate;
  const openTimedAsync = openTimed.mutateAsync;

  /**
   * A revealed timed message just hit zero: drop it locally at once so the
   * bubble cannot linger as a dead "0s" tile, then refetch so the server-side
   * sweep deletes the row (and its bytes) for everyone.
   */
  const expireTimedLocally = useCallback(() => {
    if (!chatId) return;
    const key = chatKeys.messages(chatId);
    const now = Date.now();
    queryClient.setQueryData<MessageRow[]>(key, (prev) =>
      (prev ?? []).filter(
        (m) =>
          !(
            m.timedSeconds &&
            m.timedOpenedAt &&
            new Date(m.timedOpenedAt).getTime() + m.timedSeconds * 1000 <= now
          )
      )
    );
    void queryClient.invalidateQueries({ queryKey: key });
  }, [chatId, queryClient]);

  const [timedOpening, setTimedOpening] = useState<{
    messageId: string;
    loaded: number;
    total: number | null;
  } | null>(null);

  const openTimedFlow = useCallback(
    async (messageId: string) => {
      if (timedOpening) return;
      const target = messages.find((m) => m.id === messageId);
      if (!target || target.deletedAt) return;

      // Defensive: a row that already carries its attachments (the sender's
      // own copy, or a reveal that raced in) has nothing to prepare — open it
      // directly.
      if (target.attachments.length > 0) {
        openTimedMutate(messageId, {
          onError: (err) => {
            if ((err as { status?: number })?.status === 410) expireTimedLocally();
          },
        });
        return;
      }

      setTimedOpening({ messageId, loaded: 0, total: null });
      try {
        const prepared = await prepareTimedMessage(messageId);
        const attachment = prepared.attachments[0];
        if (!attachment) throw new Error("Nothing to open");

        // A secret attachment is decrypted on the way in, by the same transform
        // the bubble uses — so the bytes are local AND readable before the clock
        // starts, which is the entire point of downloading first.
        const transform = secretMediaTransform(chatId, attachment);
        try {
          await loadMedia(
            attachment.url,
            (p) => setTimedOpening({ messageId, loaded: p.loaded, total: p.total }),
            transform
          );
        } catch (err) {
          if (transform) {
            // Streaming is not a fallback here: the URL serves ciphertext, and a
            // player pointed at it would show noise rather than the file.
            toastInfo("Couldn't open this file", {
              description: (err as Error)?.message ?? "This device can't decrypt it.",
            });
            return;
          }
          // Pre-download impossible — degrade honestly to streaming.
          allowStreamFallback(attachment.url);
          toastInfo("Slow connection", {
            description: "Opening without pre-downloading — playback may buffer.",
          });
        }

        // The whole file is local: NOW start (or join) the shared clock. The
        // confirmed row lands in the cache via useOpenTimedMessage.onSuccess
        // and renders instantly from the local copy.
        await openTimedAsync(messageId);
      } catch (err) {
        const status = (err as { status?: number })?.status;
        if (status === 410) {
          // The window already closed on the server (opened on another
          // device): drop it and let the sweep finish the job.
          expireTimedLocally();
        } else {
          toastInfo("Couldn't open this message", {
            description: (err as Error)?.message,
          });
        }
      } finally {
        setTimedOpening(null);
      }
    },
    [timedOpening, messages, openTimedMutate, openTimedAsync, expireTimedLocally, chatId]
  );

  /**
   * Timed TEXT has no bytes to pre-download, so there is no prepare step: the
   * clock starts the moment the message is on screen. The server keeps it a
   * single stamp — whoever sees it first starts it for everybody — and the
   * sender's own view never does, so reading your own words cannot burn the
   * window you gave away.
   *
   * The in-flight set is what makes "once" true across re-renders: a poll that
   * lands while the request is outstanding must not fire a second one.
   */
  const startingRef = useRef(new Set<string>());
  const startTimedClock = useCallback(
    (messageId: string) => {
      if (!chatId || startingRef.current.has(messageId)) return;
      startingRef.current.add(messageId);
      void openTimedAsync(messageId).catch((err: unknown) => {
        const status = (err as { status?: number })?.status;
        if (status === 410) expireTimedLocally();
      });
    },
    [chatId, openTimedAsync, expireTimedLocally]
  );

  return { timedOpening, openTimedFlow, expireTimedLocally, startTimedClock };
}
