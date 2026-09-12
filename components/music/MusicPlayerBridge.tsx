"use client";
import React, { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import {
  isMusicChromeTrack,
  usePlayerState,
  type MusicTrack,
} from "@/lib/player";
import { MiniPlayerBar } from "./MiniPlayerBar";
import { FullPlayerSheet } from "./FullPlayerSheet";
import { ShareTrackToChat } from "./ShareTrackToChat";
import { QueueSheet } from "./QueueSheet";
import { useCurrentUserId } from "@/lib/current-user";

/**
 * Global player chrome for the tab.
 *
 * Cross-device notes (honest, not aspirational):
 *  - One <audio> singleton unlocked under user gesture (iOS/Android requirement).
 *  - Mini strip height is measured and published as --mc-mini-player-h so chat
 *    composers and the Music surface clear it on phones, tablets, and desktop.
 *  - Voice notes use the same engine but never open this chrome.
 *  - Background lock-screen controls need Media Session (desktop/Android) or an
 *    installed PWA on iOS — Safari tabs often pause when the phone locks.
 */
export function MusicPlayerBridge() {
  const state = usePlayerState();
  const currentUserId = useCurrentUserId();
  const [wantFull, setWantFull] = useState(false);
  const [shareTrack, setShareTrack] = useState<MusicTrack | null>(null);
  const [shareInvite, setShareInvite] = useState(false);
  const [queueOpen, setQueueOpen] = useState(false);
  const stripRef = useRef<HTMLDivElement>(null);

  const chromeTrack = isMusicChromeTrack(state.current) ? state.current : null;
  const showMini = !!chromeTrack || (state.canResume && !state.current);
  const fullOpen = wantFull && !!chromeTrack;

  // Measure the real strip (wraps on narrow phones) and publish CSS clearance.
  useLayoutEffect(() => {
    const root = document.documentElement;
    if (!showMini) {
      root.style.removeProperty("--mc-mini-player-h");
      delete root.dataset.miniPlayer;
      return;
    }
    const el = stripRef.current;
    if (!el) return;

    const publish = () => {
      const h = Math.ceil(el.getBoundingClientRect().height);
      // Include safe-area so fixed bottom + padding match on notched phones.
      root.style.setProperty("--mc-mini-player-h", `${h}px`);
      root.dataset.miniPlayer = "1";
    };
    publish();

    let ro: ResizeObserver | null = null;
    if (typeof ResizeObserver !== "undefined") {
      ro = new ResizeObserver(publish);
      ro.observe(el);
    }
    window.addEventListener("resize", publish);
    window.addEventListener("orientationchange", publish);
    return () => {
      ro?.disconnect();
      window.removeEventListener("resize", publish);
      window.removeEventListener("orientationchange", publish);
      root.style.removeProperty("--mc-mini-player-h");
      delete root.dataset.miniPlayer;
    };
  }, [showMini, chromeTrack?.trackId, state.canResume]);

  const openFull = useCallback(() => setWantFull(true), []);
  const closeFull = useCallback(() => setWantFull(false), []);
  const openShare = useCallback((track: MusicTrack) => {
    setShareInvite(false);
    setShareTrack(track);
  }, []);
  const openInvite = useCallback((track: MusicTrack) => {
    setShareInvite(true);
    setShareTrack(track);
  }, []);
  const closeShare = useCallback(() => {
    setShareTrack(null);
    setShareInvite(false);
  }, []);

  // Escape closes queue/share when full player is not the top sheet.
  useEffect(() => {
    if (!queueOpen && !shareTrack) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      if (shareTrack) closeShare();
      else if (queueOpen) setQueueOpen(false);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [queueOpen, shareTrack, closeShare]);

  if (!showMini && !fullOpen && !shareTrack && !queueOpen) return null;

  return (
    <>
      {showMini ? (
        <div
          ref={stripRef}
          className="pointer-events-none fixed inset-x-0 bottom-0 z-40 flex justify-center pb-[env(safe-area-inset-bottom,0px)]"
        >
          {/*
            max-w-3xl on phones is full width; on tablets/desktop the strip stays
            readable without spanning an ultrawide monitor.
          */}
          <div className="pointer-events-auto w-full max-w-3xl md:max-w-2xl lg:max-w-3xl">
            <MiniPlayerBar
              onOpenFull={openFull}
              onShare={chromeTrack ? openShare : undefined}
              onOpenQueue={chromeTrack ? () => setQueueOpen(true) : undefined}
            />
          </div>
        </div>
      ) : null}
      <FullPlayerSheet
        open={fullOpen}
        onClose={closeFull}
        onShare={openShare}
        onInvite={openInvite}
        onOpenQueue={() => setQueueOpen(true)}
      />
      <QueueSheet open={queueOpen} onClose={() => setQueueOpen(false)} />
      <ShareTrackToChat
        open={!!shareTrack}
        track={shareTrack}
        listenInvite={shareInvite}
        onClose={closeShare}
        currentUserId={currentUserId}
        onShared={(chatId) => {
          try {
            window.dispatchEvent(
              new CustomEvent("matchat:open-chat", { detail: { chatId } })
            );
          } catch {
            /* ignore */
          }
        }}
      />
    </>
  );
}
