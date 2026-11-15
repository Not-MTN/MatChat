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
 *  - Where the strip docks depends on what is at the bottom of the surface:
 *      • chat and games — at the TOP, under whichever bars the surface is
 *        showing (--mc-topbar-h, published by that surface), the way Telegram
 *        pins its audio bar under the chat header. The bottom edge there is
 *        the composer and the keyboard: a player on it pushed the input up
 *        and got in the way of typing.
 *      • the Music section — along the BOTTOM, like every music app. There is
 *        no composer to collide with, and it leaves the header and the top of
 *        the page (hero, tabs, search field) alone.
 *    Either way it takes the width of the pane it sits in, not the window's.
 *  - The strip's height is measured and published so surfaces can pad their
 *    content out from under it: --mc-mini-player-h while it is docked at the
 *    top, --mc-mini-player-b while it is docked at the bottom. Only one of
 *    the two is ever set.
 *  - It does not move while you scroll. It used to slide away on scroll-down
 *    in a chat; a control that comes and goes under the pointer is harder to
 *    hit than one row of height is worth, and a pinned bar is what people
 *    already know from Telegram.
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

  /** Bottom bar in the Music section, top bar everywhere else (see above). */
  const dockBottom = inMusicSection;

  // Measure the real strip (wraps on narrow phones) and publish CSS clearance
  // on the edge it is docked to — and clear the other edge's, so a surface
  // never pads for a bar that is on the opposite side.
  useLayoutEffect(() => {
    const root = document.documentElement;
    const clear = () => {
      root.style.removeProperty("--mc-mini-player-h");
      root.style.removeProperty("--mc-mini-player-b");
      delete root.dataset.miniPlayer;
    };
    if (!showMini) {
      clear();
      return;
    }
    const el = stripRef.current;
    if (!el) return;

    const publish = () => {
      const h = Math.ceil(el.getBoundingClientRect().height);
      root.style.setProperty(dockBottom ? "--mc-mini-player-b" : "--mc-mini-player-h", `${h}px`);
      root.style.removeProperty(dockBottom ? "--mc-mini-player-h" : "--mc-mini-player-b");
      root.dataset.miniPlayer = dockBottom ? "bottom" : "top";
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
      clear();
    };
  }, [showMini, dockBottom, chromeTrack?.trackId, state.canResume]);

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
          data-mini-player-dock={dockBottom ? "bottom" : "top"}
          className={`pointer-events-none fixed inset-x-0 z-40 ${dockBottom ? "bottom-0" : "top-0"}`}
          style={{
            // Top dock: clear the surface's own bars, then the notch above
            // them. The bottom dock needs no offset — it sits on the edge.
            paddingTop: dockBottom
              ? undefined
              : "var(--mc-topbar-h, calc(64px + env(safe-area-inset-top, 0px)))",
            /*
             * …and take the surface's own width, not the window's. The strip
             * used to be centred on the viewport, so with the chat list on one
             * side (and the member list on the other) it sat off-centre over
             * the conversation, lined up with nothing. Without a published
             * pane these fall back to the full width `inset-x-0` gives.
             */
            left: "var(--mc-topbar-x, 0px)",
            right: "auto",
            width: "var(--mc-topbar-w, 100%)",
          }}
        >
          {/*
            A full-width band, with the player centred inside it.

            The player used to be a bare max-w-3xl strip floating over the
            surface: whatever scrolled past (album art, messages) showed on
            both sides of it, which read as the player sitting ON the content.
            The band makes it a real row of the surface — content passes under
            an opaque bar, edge to edge — while the controls stay a readable
            width on an ultrawide monitor instead of stretching across it.

            stripRef measures the band, not the offset wrapper — otherwise the
            published clearance would include the header it is sitting below.
            On the bottom edge the band also covers the home-indicator inset,
            so nothing scrolls through the gap under the controls.
          */}
          <div
            ref={stripRef}
            data-mini-player-band=""
            className={`${inMusicSection ? "music-root " : ""}pointer-events-auto w-full border-line/60 bg-panel ${
              dockBottom ? "border-t" : "border-b"
            }`}
            style={dockBottom ? { paddingBottom: "env(safe-area-inset-bottom, 0px)" } : undefined}
          >
            {/* The bar draws its own top hairline for when it stood alone; inside
                the band that line would stop short of both edges. */}
            <div className="mx-auto w-full max-w-3xl md:max-w-2xl lg:max-w-3xl [&>*]:border-t-0">
              <MiniPlayerBar
                inMusicSection={inMusicSection}
                menuOpens={dockBottom ? "up" : "down"}
                onOpenFull={openFull}
                onShare={chromeTrack ? openShare : undefined}
                onOpenQueue={chromeTrack ? () => setQueueOpen(true) : undefined}
              />
            </div>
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
