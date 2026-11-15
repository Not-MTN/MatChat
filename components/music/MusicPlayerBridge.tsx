"use client";
import React, { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import {
  isMusicChromeTrack,
  usePlayerState,
  type MusicTrack,
} from "@/lib/player";
import { MiniPlayerBar } from "./MiniPlayerBar";
import { useMusicSectionActive } from "./music-section";
import { FullPlayerSheet } from "./FullPlayerSheet";
import { ShareTrackToChat } from "./ShareTrackToChat";
import { QueueSheet } from "./QueueSheet";
import { AudioStudioSheet } from "./AudioStudioSheet";
import { ArtistSheet } from "./ArtistSheet";
import { MusicStatsSheet } from "./MusicStatsSheet";
import {
  AddSongToUserPlaylistModal,
  CreateUserPlaylistModal,
} from "./UserPlaylistModal";
import { useCurrentUserId } from "@/lib/current-user";
import { useOverlayBack } from "@/components/use-back-navigation";

/**
 * Global player chrome for the tab.
 *
 * Cross-device notes (honest, not aspirational):
 *  - One <audio> singleton unlocked under user gesture (iOS/Android requirement).
 *  - The strip docks at the TOP, under whichever surface's bar is showing
 *    (--mc-topbar-h, published by that surface). It used to sit on the bottom
 *    edge, which is exactly where the composer and the keyboard are — playing
 *    a song pushed the input up and got in the way of typing.
 *  - Mini strip height is measured and published as --mc-mini-player-h so the
 *    surfaces can pad their content down out from under it.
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
  const [studioOpen, setStudioOpen] = useState(false);
  const [statsOpen, setStatsOpen] = useState(false);
  const [artistName, setArtistName] = useState<string | null>(null);
  const [addToPlaylist, setAddToPlaylist] = useState<{
    songId: string;
    songTitle?: string;
  } | null>(null);
  const [createPlaylistOpen, setCreatePlaylistOpen] = useState(false);
  const [pendingPlaylistSongId, setPendingPlaylistSongId] = useState<string | null>(null);
  const stripRef = useRef<HTMLDivElement>(null);


  useEffect(() => {
    const onOpenArtist = (e: Event) => {
      const name = (e as CustomEvent<{ artist?: string }>).detail?.artist?.trim();
      if (name) setArtistName(name);
    };
    const onOpenStudio = () => setStudioOpen(true);
    const onOpenStats = () => setStatsOpen(true);
    const onAddToPlaylist = (e: Event) => {
      const detail = (
        e as CustomEvent<{ songId?: string; songTitle?: string }>
      ).detail;
      if (detail?.songId) {
        setAddToPlaylist({ songId: detail.songId, songTitle: detail.songTitle });
      }
    };
    const onNewPlaylist = () => {
      setPendingPlaylistSongId(null);
      setCreatePlaylistOpen(true);
    };
    window.addEventListener("matchat:open-artist", onOpenArtist);
    window.addEventListener("matchat:open-audio-studio", onOpenStudio);
    window.addEventListener("matchat:open-music-stats", onOpenStats);
    window.addEventListener("matchat:add-to-playlist", onAddToPlaylist);
    window.addEventListener("matchat:new-playlist", onNewPlaylist);
    return () => {
      window.removeEventListener("matchat:open-artist", onOpenArtist);
      window.removeEventListener("matchat:open-audio-studio", onOpenStudio);
      window.removeEventListener("matchat:open-music-stats", onOpenStats);
      window.removeEventListener("matchat:add-to-playlist", onAddToPlaylist);
      window.removeEventListener("matchat:new-playlist", onNewPlaylist);
    };
  }, []);

  const chromeTrack = isMusicChromeTrack(state.current) ? state.current : null;
  const showMini = !!chromeTrack || (state.canResume && !state.current);
  const fullOpen = wantFull && !!chromeTrack;
  /**
   * Where the bar is sitting: over the Music section (where it wears the
   * section's dark skin) or over chat/games (where it follows the app's
   * theme). The bar itself never stops showing — music keeps playing no
   * matter which surface is open.
   */
  const inMusicSection = useMusicSectionActive();

  /**
   * The bar hides on scroll-down and returns on scroll-up.
   *
   * On a phone the strip sits under the header, which is exactly where a
   * conversation's first unread line appears; keeping 56 px of player pinned
   * there permanently costs a message per screen for the whole time you are
   * reading. It comes back the moment you scroll the other way, and any
   * interaction with it (pointer over, focus inside) keeps it up regardless.
   */
  const [scrollingAway, setScrollingAway] = useState(false);
  useEffect(() => {
    if (!showMini) return;
    let last = 0;
    let source: HTMLElement | null = null;
    let raf = 0;
    const onScroll = (event: Event) => {
      const target = event.target;
      if (!(target instanceof HTMLElement) || !target.matches("[data-thread-scroll]")) return;
      if (target !== source) { source = target; last = target.scrollTop; return; }
      if (raf) return;
      raf = window.requestAnimationFrame(() => {
        raf = 0;
        const y = target.scrollTop;
        const delta = y - last;
        if (Math.abs(delta) < 12) return;
        last = y;
        setScrollingAway(delta > 0 && y > 72);
      });
    };
    // Element scroll events do not bubble; capture at the document so the
    // currently mounted thread works even when a conversation is replaced.
    document.addEventListener("scroll", onScroll, { capture: true, passive: true });
    return () => {
      if (raf) window.cancelAnimationFrame(raf);
      document.removeEventListener("scroll", onScroll, true);
    };
  }, [showMini]);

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
  const closeQueue = useCallback(() => setQueueOpen(false), []);

  /*
   * The system back button closes these, innermost first — the same precedence
   * the Escape handler just below already uses. Before this, a sheet was React
   * state and nothing else, so on a phone the back button had no history entry
   * to pop and left the app: from inside the full-screen player, which is
   * exactly where you reach for it.
   */
  // The share sheet renders a <Modal>, which claims its own history entry —
  // claiming it here as well would need two back presses to close one sheet.
  useOverlayBack(queueOpen, closeQueue);
  useOverlayBack(fullOpen, closeFull);

  // Escape closes queue/share when full player is not the top sheet.
  useEffect(() => {
    if (!queueOpen && !shareTrack) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      if (shareTrack) closeShare();
      else if (queueOpen) closeQueue();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [queueOpen, shareTrack, closeShare, closeQueue]);


  const hasGlobalModal =
    studioOpen ||
    statsOpen ||
    !!artistName ||
    !!addToPlaylist ||
    createPlaylistOpen;

  if (!showMini && !fullOpen && !shareTrack && !queueOpen && !hasGlobalModal) return null;

  return (
    <>
      {showMini ? (
        <div
          data-mini-player-dock=""
          onPointerEnter={() => setScrollingAway(false)}
          onFocusCapture={() => setScrollingAway(false)}
          className={`pointer-events-none fixed inset-x-0 top-0 z-40 flex justify-center transition-transform duration-200 ${
            scrollingAway ? "-translate-y-[140%]" : "translate-y-0"
          }`}
          style={{
            // Clear the surface's own top bar, then the notch above it.
            paddingTop: "var(--mc-topbar-h, calc(64px + env(safe-area-inset-top, 0px)))",
          }}
        >
          {/*
            max-w-3xl on phones is full width; on tablets/desktop the strip stays
            readable without spanning an ultrawide monitor. stripRef measures
            the bar itself, not this offset wrapper — otherwise the published
            clearance would include the header it is sitting below.
          */}
          <div
            ref={stripRef}
            className="pointer-events-auto w-full max-w-3xl md:max-w-2xl lg:max-w-3xl"
          >
            <MiniPlayerBar
              inMusicSection={inMusicSection}
              onOpenFull={openFull}
              onShare={chromeTrack ? openShare : undefined}
              onOpenQueue={chromeTrack ? () => setQueueOpen(true) : undefined}
            />
          </div>
        </div>
      ) : null}
      <FullPlayerSheet
        open={fullOpen}
        covered={!!shareTrack || queueOpen || hasGlobalModal}
        onClose={closeFull}
        onShare={openShare}
        onInvite={openInvite}
        onOpenQueue={() => setQueueOpen(true)}
      />
      <QueueSheet open={queueOpen} onClose={closeQueue} />
      <AudioStudioSheet open={studioOpen} onClose={() => setStudioOpen(false)} />
      <MusicStatsSheet
        open={statsOpen}
        onClose={() => setStatsOpen(false)}
        onOpenArtist={(name) => setArtistName(name)}
      />
      <ArtistSheet
        artistName={artistName}
        onClose={() => setArtistName(null)}
        onSelectArtist={(name) => setArtistName(name)}
      />
      <AddSongToUserPlaylistModal
        open={!!addToPlaylist}
        onClose={() => setAddToPlaylist(null)}
        songId={addToPlaylist?.songId ?? null}
        songTitle={addToPlaylist?.songTitle}
        onCreateNew={() => {
          setPendingPlaylistSongId(addToPlaylist?.songId ?? null);
          setCreatePlaylistOpen(true);
        }}
      />
      <CreateUserPlaylistModal
        open={createPlaylistOpen}
        onClose={() => setCreatePlaylistOpen(false)}
        initialSongId={pendingPlaylistSongId}
      />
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
