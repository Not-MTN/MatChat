"use client";
import { toastOk } from "@/lib/ui-toast";
import { useT as useUiText } from "@/lib/i18n";
import { Trans as PersianText, useT as usePersianText } from "@/lib/i18n";
import React, { useCallback, useEffect, useRef, useState } from "react";
import {
  pause,
  getPlayerState,
  resume,
  next,
  prev,
  stop,
  seek,
  unlockAudio,
  usePlayerPosition,
  usePlayerState,
  acceptResume,
  dismissResume,
  qualityLabel,
  setVolume,
  toggleMute,
  toggleShuffle,
  type MusicTrack,
} from "@/lib/player";
import { useIsTrackSaved, useToggleSave } from "@/lib/music/client";
import { usePrefs } from "@/components/providers";
import { setSleepTimer, useDspState } from "@/lib/audio-dsp";

/**
 * The global player bar — now deliberately small.
 *
 * ── WHY IT SHRANK ────────────────────────────────────────────────────────────
 * The bar used to be eleven controls in one strip: open-full, heart, share,
 * queue, seek, shuffle, prev, play/pause, next, mute and volume. On a phone it
 * wrapped onto a second row, wore a `backdrop-blur-sm` and a blurred copy of
 * the artwork — a floating panel the size of a message bubble that you could not
 * get rid of, because **stop was only reachable by right-clicking play/pause**.
 *
 * Music that is playing in the background of a chat is a status line, not a
 * transport console. So the resting state is one 56 px row with three controls:
 *
 *   [ artwork · title / artist ]        ▶   ⋯   ✕
 *
 * • ▶ play/pause — the only thing you reach for without looking.
 * • ⋯ — everything else (queue, share, save, shuffle, skip, volume, hide).
 *   The transport is also visible on touch screens in the standard bar.
 * • ✕ — **closes the song**. One tap, playback stops, the bar goes away. That is
 *   what "close it fully" has to mean on a control this small; a ✕ that left
 *   audio playing in the background would be the kind of button people press
 *   twice and then stop trusting.
 *
 * Pointer users get prev/next/shuffle on hover for free (the row does not
 * reflow — the buttons are already in the layout, only their opacity changes),
 * so nothing appears or disappears under the cursor.
 *
 * It stays GLOBAL: music keeps playing and stays controllable in chat and games,
 * not just in the Music section, and it still publishes its real height as
 * `--mc-mini-player-h` so surfaces can pad out from under it.
 */
export function MiniPlayerBar({
  inMusicSection = false,
  menuOpens = "down",
  onOpenFull,
  onShare,
  onOpenQueue,
}: {
  /**
   * Which way the ⋯ menu unfolds. The bar is docked under the header in chat
   * (menu drops down) and along the bottom edge in the Music section, where a
   * menu that dropped down would open off the screen.
   */
  menuOpens?: "down" | "up";
  /**
   * The bar is global — it shows in chat and games as well as the Music
   * section. Over the Music section it wears that section's always-dark
   * skin; anywhere else it follows the app's own theme.
   */
  inMusicSection?: boolean;
  onOpenFull: () => void;
  onShare?: (track: MusicTrack) => void;
  onOpenQueue?: () => void;
}) {
  const localizedUi = useUiText();
  const translateStaticLabel = usePersianText();
  const skin = inMusicSection ? "music-root " : "";
  const state = usePlayerState();
  const dspState = useDspState();
  const { positionMs, durationMs } = usePlayerPosition();
  const barRef = useRef<HTMLDivElement>(null);
  const scrubbing = useRef(false);
  const savedQ = useIsTrackSaved(state.current);
  const toggleSave = useToggleSave();
  const saved = !!savedQ.data?.saved;
  const [menuOpen, setMenuOpen] = useState(false);
  // The sleep timer's options are a disclosure inside ⋯, not a second sheet.
  const [sleepMenuOpen, setSleepMenuOpen] = useState(false);
  /** The owner's "it should not take much space" setting: strip it to the bone. */
  const { prefs, setPrefs } = usePrefs();
  const tiny = prefs.compactPlayer;
  /**
   * Hover-revealed transport. Tracked in state rather than with `group-hover`
   * because the reveal has to be suppressed on touch: a device with no pointer
   * gets the buttons permanently visible (they are the only way to skip), and a
   * hybrid laptop must not flash them mid-scroll. One handler pair on the bar
   * covers both.
   */
  const [hovered, setHovered] = useState(false);
  const menuRef = useRef<HTMLDivElement>(null);

  const track = state.current;
  const dur = durationMs || track?.durationMs || 0;
  const scrubTo = useCallback(
    (clientX: number) => {
      const el = barRef.current;
      if (!el || dur <= 0) return;
      const rect = el.getBoundingClientRect();
      const raw = Math.max(0, Math.min(1, (clientX - rect.left) / Math.max(1, rect.width)));
      const ratio = window.getComputedStyle(el).direction === "rtl" ? 1 - raw : raw;
      seek(ratio * dur);
    },
    [dur]
  );

  /*
   * The menu is a popover without a portal: the bar is `overflow-visible`, sits
   * above the surface and is at most 56 px tall. The bar is docked near the
   * top of the viewport, so its menu opens downwards and scrolls on short screens. Closing on outside pointer-down (and on
   * Escape) is the whole contract, same as every other lightweight popover here.
   */
  useEffect(() => {
    if (!menuOpen) return;
    const onDown = (e: PointerEvent) => {
      if (!menuRef.current?.contains(e.target as Node)) setMenuOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setMenuOpen(false);
    };
    window.addEventListener("pointerdown", onDown);
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("pointerdown", onDown);
      window.removeEventListener("keydown", onKey);
    };
  }, [menuOpen]);

  if (state.canResume && !state.current) {
    return <ResumeChip inMusicSection={inMusicSection} />;
  }

  if (!track || state.status === "idle") return null;

  const playing = state.status === "playing" || state.status === "loading";
  const pct = dur > 0 ? Math.min(100, (positionMs / dur) * 100) : 0;

  return (
    <div
      className={`${skin}pointer-events-auto relative z-30 border-t border-line/60 bg-panel`}
      data-mini-player=""
      onPointerEnter={(e) => {
        if (e.pointerType === "touch") return;
        setHovered(true);
      }}
      onPointerLeave={() => setHovered(false)}
      onPointerCancel={() => setHovered(false)}
    >
      <div
        className={`group/bar flex items-center gap-1 px-1.5 pt-[2px] sm:gap-2 sm:px-3 ${
          tiny ? "h-11" : "h-14"
        }`}
      >
        {/* Left: artwork + meta. One tap opens the full player. */}
        <button
          type="button"
          onClick={onOpenFull}
          onPointerDown={() => unlockAudio()}
          className="flex min-w-0 flex-1 items-center gap-2.5 rounded-lg px-1 py-1 text-start transition-colors hover:bg-hover sm:gap-3"
          aria-label={translateStaticLabel("Open full player")}
        >
          <Artwork
            track={track}
            size={tiny ? 30 : 40}
            className={`${playing ? "now-playing-ring rounded-lg" : "rounded-lg"} [@media(hover:none)_and_(max-width:359px)]:hidden`}
          />
          <span className="min-w-0 flex-1">
            <span className="flex min-w-0 items-center gap-1.5">
              <span className={`truncate font-semibold tracking-tight text-ink ${tiny ? "text-[12px]" : "text-[13px]"}`}>
                {track.title}
              </span>
              {playing ? (
                <span className="mini-eq shrink-0" aria-hidden="true">
                  <span /><span /><span /><span />
                </span>
              ) : null}
            </span>
            <span className={`mt-0.5 min-w-0 items-center gap-1.5 text-[11px] text-mist ${tiny ? "hidden" : "flex"}`}>
              <span className="truncate">{track.artist}</span>
              {state.error ? (
                <span className="hidden shrink-0 text-danger min-[400px]:inline" title={state.error}>· {localizedUi("can't play")}</span>
              ) : null}
              {state.buffering ? (
                <span className="hidden shrink-0 text-amber-400 min-[400px]:inline">· {localizedUi("buffering…")}</span>
              ) : null}
            </span>
          </span>
        </button>

        {/* Artwork, title and the seek control share one row. */}
      <div
        ref={barRef}
        role="slider"
        aria-label={translateStaticLabel("Seek")}
        aria-valuemin={0}
        aria-valuemax={Math.max(0, Math.round(dur))}
        aria-valuenow={Math.round(positionMs)}
        tabIndex={0}
        className="group/seek relative flex h-11 w-[clamp(54px,16vw,160px)] shrink-0 cursor-pointer touch-none items-center rounded focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent [@media(hover:none)_and_(max-width:639px)]:hidden"
        onPointerDown={(e) => {
          e.preventDefault();
          unlockAudio();
          scrubbing.current = true;
          try {
            (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
          } catch {}
          scrubTo(e.clientX);
        }}
        onPointerMove={(e) => {
          if (!scrubbing.current) return;
          scrubTo(e.clientX);
        }}
        onPointerUp={() => {
          scrubbing.current = false;
        }}
        onPointerCancel={() => {
          scrubbing.current = false;
        }}
        onKeyDown={(e) => {
          if (e.key === "ArrowRight") {
            e.preventDefault();
            seek(positionMs + 5000);
          }
          if (e.key === "ArrowLeft") {
            e.preventDefault();
            seek(Math.max(0, positionMs - 5000));
          }
        }}
      >
        <span className="relative block h-1 w-full overflow-hidden rounded-full bg-line-strong/40">
          <span
            className="absolute inset-y-0 start-0 bg-accent transition-[width] duration-200"
            style={{ width: `${pct}%` }}
          />
        </span>
      </div>

        {/*
          Hover-only transport. The buttons keep their space in the layout at all
          times (`opacity-0` + `pointer-events-none`), so revealing them never
          pushes the play button sideways under the cursor. On narrow touch screens
          the scrubber yields its space to the transport; seek remains in the full player.
        */}
        <div
          className={`hidden items-center gap-0.5 transition-opacity duration-150 focus-within:opacity-100 sm:flex [@media(hover:none)]:flex [@media(hover:none)]:opacity-100 ${
            hovered || menuOpen ? "sm:opacity-100" : "sm:opacity-0"
          } ${tiny ? "!hidden" : ""}`}
        >
          <button
            type="button"
            onClick={() => toggleShuffle()}
            aria-label={state.shuffle ? localizedUi("Shuffle is on") : localizedUi("Shuffle is off")}
            aria-pressed={state.shuffle}
            className={`flex h-11 w-11 shrink-0 items-center justify-center rounded-full transition-colors hover:bg-hover ${
              state.shuffle ? "text-accent" : "text-mist hover:text-ink"
            }`}
          >
            <ShuffleGlyph />
          </button>
          <button
            type="button"
            onClick={() => void prev()}
            onPointerDown={() => unlockAudio()}
            aria-label={translateStaticLabel("Previous track")}
            className="flex h-11 w-11 items-center justify-center rounded-full text-mist transition-colors hover:bg-hover hover:text-ink"
          >
            <PrevGlyph />
          </button>
          <button
            type="button"
            onClick={() => void next()}
            onPointerDown={() => unlockAudio()}
            aria-label={translateStaticLabel("Next track")}
            data-next-from-mini=""
            className="flex h-11 w-11 items-center justify-center rounded-full text-mist transition-colors hover:bg-hover hover:text-ink"
          >
            <NextMiniGlyph />
          </button>
        </div>

        {/* Play / pause — the one filled control in the strip. */}
        <button
          type="button"
          onClick={() => {
            if (playing) pause();
            else void resume();
          }}
          onPointerDown={() => unlockAudio()}
          aria-label={state.status === "error" ? localizedUi("Retry playback") : playing ? localizedUi("Pause") : localizedUi("Play")}
          title={state.error ?? undefined}
          className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full bg-accent text-white transition-transform active:scale-95"
        >
          {state.status === "loading" ? <SpinnerGlyph /> : playing ? <PauseGlyph /> : <PlayGlyph />}
        </button>

        {/* Everything else, one tap away and never on screen. */}
        <div ref={menuRef} className="relative shrink-0">
          <button
            type="button"
            onClick={() => setMenuOpen((v) => !v)}
            aria-label={localizedUi("Player options")}
            aria-expanded={menuOpen}
            aria-haspopup="menu"
            className={`flex h-11 w-9 items-center justify-center rounded-full transition-colors hover:bg-hover hover:text-ink ${
              menuOpen ? "bg-hover text-ink" : "text-mist"
            }`}
          >
            <MoreGlyph />
          </button>
          {menuOpen ? (
            <div
              role="menu"
              data-mini-player-menu={menuOpens}
              className={`popover-in absolute end-0 z-40 max-h-[min(60dvh,480px)] w-60 overflow-y-auto rounded-xl border border-line bg-pop py-1 shadow-pop ${
                menuOpens === "up" ? "bottom-[calc(100%+8px)]" : "top-[calc(100%+8px)]"
              }`}
            >
              <MenuLabel>{track.title}</MenuLabel>
              <MenuRow
                onClick={() => setPrefs({ compactPlayer: !tiny })}
                icon={<CompactGlyph />}
                keepOpen
                accent={tiny}
              >
                {tiny ? localizedUi("Show full player bar") : localizedUi("Compact player bar")}
              </MenuRow>
              <MenuRow
                onClick={() => {
                  void toggleSave(track, saved);
                  setMenuOpen(false);
                }}
                icon={<HeartGlyph size={16} filled={saved} />}
                accent={saved}
              >
                {saved ? localizedUi("Remove from liked songs") : localizedUi("Save to liked songs")}
              </MenuRow>
              {onOpenQueue && state.queueLength > 0 ? (
                <MenuRow
                  onClick={() => {
                    setMenuOpen(false);
                    onOpenQueue();
                  }}
                  icon={<QueueGlyph />}
                >
                  {localizedUi("Queue")} · {state.queueLength}
                </MenuRow>
              ) : null}
              {onShare ? (
                <MenuRow
                  onClick={() => {
                    setMenuOpen(false);
                    onShare(track);
                  }}
                  icon={<ShareGlyph />}
                  dataShareFromMini=""
                >
                  {localizedUi("Share")}
                </MenuRow>
              ) : null}
              <MenuRow
                onClick={() => {
                  void prev();
                }}
                icon={<PrevGlyph />}
                keepOpen
              >
                {translateStaticLabel("Previous track")}
              </MenuRow>
              <MenuRow
                onClick={() => {
                  void next();
                }}
                icon={<NextMiniGlyph />}
                keepOpen
              >
                {translateStaticLabel("Next track")}
              </MenuRow>
              <MenuRow onClick={() => toggleShuffle()} icon={<ShuffleGlyph />} keepOpen accent={state.shuffle}>
                {state.shuffle ? localizedUi("Shuffle on") : localizedUi("Shuffle off")}
              </MenuRow>

              {(() => {
                /*
                 * One row, four answers, no dialog — and no timer of its own:
                 * the minutes come from the DSP state the bar already
                 * subscribes to, so a sleep timer set in the full player shows
                 * here and setting one here is the same call.
                 */
                /*
                 * No countdown: a minutes-remaining label needs a clock, and a
                 * clock ticking in a player bar is a render every few seconds
                 * to redraw one word. "On" and "End of track" are the two
                 * states that change what happens; the exact minute does not.
                 */
                const label = dspState.sleepStopAtTrackEnd
                  ? localizedUi("End of track")
                  : dspState.sleepTimerEndsAt
                    ? localizedUi("On")
                    : null;
                return (
                  <>
                    <MenuRow
                      onClick={() => setSleepMenuOpen((v) => !v)}
                      icon={<MoonGlyph />}
                      keepOpen
                      accent={!!label}
                    >
                      {label ? localizedUi(`Sleep timer · ${label}`) : localizedUi("Sleep timer")}
                    </MenuRow>
                    {sleepMenuOpen ? (
                      <div
                        className="flex flex-wrap gap-1 px-3 pb-2"
                        role="group"
                        aria-label={localizedUi("Sleep timer")}
                      >
                        {([15, 30, 60] as const).map((minutes) => (
                          <button
                            key={minutes}
                            type="button"
                            onClick={() => {
                              setSleepTimer(minutes);
                              setSleepMenuOpen(false);
                            }}
                            className="rounded-full border border-line px-2.5 py-1 text-[11px] font-semibold text-mist transition-colors hover:bg-hover-2 hover:text-ink"
                          >
                            {localizedUi(`${minutes} min`)}
                          </button>
                        ))}
                        <button
                          type="button"
                          onClick={() => {
                            setSleepTimer("track_end");
                            setSleepMenuOpen(false);
                          }}
                          className="rounded-full border border-line px-2.5 py-1 text-[11px] font-semibold text-mist transition-colors hover:bg-hover-2 hover:text-ink"
                        >
                          {localizedUi("End of track")}
                        </button>
                        {label ? (
                          <button
                            type="button"
                            onClick={() => {
                              setSleepTimer(null);
                              setSleepMenuOpen(false);
                            }}
                            className="rounded-full px-2.5 py-1 text-[11px] font-semibold text-danger transition-colors hover:bg-hover-2"
                          >
                            {localizedUi("Off")}
                          </button>
                        ) : null}
                      </div>
                    ) : null}
                  </>
                );
              })()}

              {/* Volume: a slider here rather than a permanent control in the strip. */}
              <div className="mt-1 flex items-center gap-2 border-t border-line px-3 py-2">
                <button
                  type="button"
                  onClick={() => toggleMute()}
                  aria-label={state.volume === 0 ? localizedUi("Unmute") : localizedUi("Mute")}
                  aria-pressed={state.volume === 0}
                  className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full text-mist transition-colors hover:bg-hover-2 hover:text-ink"
                >
                  {state.volume === 0 ? <MutedGlyph /> : <VolumeGlyph />}
                </button>
                <input
                  type="range"
                  min={0}
                  max={1}
                  step={0.01}
                  value={state.volume}
                  aria-label={translateStaticLabel("Volume")}
                  onPointerDown={() => unlockAudio()}
                  onChange={(e) => setVolume(Number(e.target.value))}
                  className="music-volume w-full"
                  style={{
                    background: `linear-gradient(to right, var(--color-accent) ${
                      state.volume * 100
                    }%, color-mix(in srgb, var(--color-ink) 15%, transparent) ${state.volume * 100}%)`,
                  }}
                />
              </div>
              {state.resolvedQuality ? (
                <MenuLabel>{qualityLabel(state.resolvedQuality)}</MenuLabel>
              ) : null}
              <MenuRow
                onClick={() => {
                  stop();
                  setMenuOpen(false);
                }}
                icon={<StopGlyph />}
                danger
              >
                {localizedUi("Stop and close player")}
              </MenuRow>
            </div>
          ) : null}
        </div>

        {/*
          Close. Stops playback outright — this is the button that ends the song,
          not merely the one that hides the strip, because a ✕ that kept playing
          audio would be the single most confusing control in the app.
        */}
        <button
          type="button"
          onClick={() => stop()}
          aria-label={localizedUi("Close player")}
          title={localizedUi("Close player")}
          className="flex h-11 w-9 shrink-0 items-center justify-center rounded-full text-mist transition-colors hover:bg-hover hover:text-ink"
        >
          <CloseGlyph />
        </button>
      </div>
    </div>
  );
}

/* ── Menu atoms ───────────────────────────────────────────────────────────── */

function MenuLabel({ children }: { children: React.ReactNode }) {
  return (
    <p className="truncate px-3 pb-1 pt-1.5 text-[11px] font-semibold uppercase tracking-wide text-fog">
      {children}
    </p>
  );
}

function MenuRow({
  onClick,
  icon,
  children,
  danger,
  accent,
  keepOpen,
  dataShareFromMini,
}: {
  onClick: () => void;
  icon: React.ReactNode;
  children: React.ReactNode;
  danger?: boolean;
  accent?: boolean;
  keepOpen?: boolean;
  /** Stable hook for ui-verify §49 — share moved from the strip into this menu. */
  dataShareFromMini?: string;
}) {
  return (
    <button
      type="button"
      role="menuitem"
      onClick={onClick}
      data-keep-open={keepOpen ? "1" : undefined}
      data-share-from-mini={dataShareFromMini}
      className={`flex w-full items-center gap-2.5 px-3 py-2 text-start text-[13px] transition-colors hover:bg-hover-2 ${
        danger ? "text-danger" : accent ? "text-accent" : "text-ink"
      }`}
    >
      <span className="flex h-4 w-4 shrink-0 items-center justify-center opacity-80">{icon}</span>
      <span className="min-w-0 flex-1 truncate">{children}</span>
    </button>
  );
}

/**
 * "Continue where you left off?" — as a CHIP, not a bar.
 *
 * A remembered position is not playback: nothing is playing, nothing is loading,
 * and there is no scrubber to scrub. It used to occupy a full 48 px strip across
 * the dock with two buttons, so a paused session looked like a session that was
 * still running — and it pushed every real surface below it down by the height
 * of an offer. The chip names the track and where it stopped, which is the whole
 * decision ("that thing I was listening to"), and it sits at the end of the dock
 * instead of becoming it.
 */
function ResumeChip({ inMusicSection = false }: { inMusicSection?: boolean }) {
  const state = usePlayerState();
  const label = usePersianText();
  if (!state.canResume) return null;
  const skin = inMusicSection ? "music-root " : "";
  const track = state.resumeTrack;
  const at = state.resumeAtMs;
  const mins = Math.floor(at / 60_000);
  const secs = Math.floor((at % 60_000) / 1000);
  const stamp = `${mins}:${secs.toString().padStart(2, "0")}`;
  return (
    <div
      className={`${skin}pointer-events-auto relative z-30 flex items-center gap-2 border-t border-line/50 bg-panel/95 px-2.5 py-1.5`}
      data-mini-player-resume=""
    >
      <button
        type="button"
        onClick={() => { void acceptResume().then(() => { if (getPlayerState().status === "playing") toastOk(label("Continued where you left off")); }); }}
        onPointerDown={() => unlockAudio()}
        className="group flex min-w-0 flex-1 items-center gap-2 rounded-full bg-hover-2/60 py-1 pe-2.5 ps-1 text-start transition-colors hover:bg-hover-2"
        title={track ? `Resume ${track.title} at ${stamp}` : "Resume"}
      >
        {track?.artworkUrl ? (
          <Artwork track={state.resumeTrack as never} size={22} className="rounded-full" />
        ) : (
          <span className="grid size-[22px] shrink-0 place-items-center rounded-full bg-accent/20 text-accent">
            <svg viewBox="0 0 24 24" width="12" height="12" aria-hidden="true">
              <path d="M8 5.5v13l11-6.5z" fill="currentColor" />
            </svg>
          </span>
        )}
        <span className="min-w-0 flex-1 truncate text-[12px] font-semibold text-ink">
          <PersianText text={track?.title || "Continue where you left off"} />
        </span>
        <span className="shrink-0 text-[11px] tabular-nums text-fog">{stamp}</span>
      </button>
      <button
        type="button"
        onClick={() => dismissResume()}
        aria-label={label("Dismiss the resume offer")}
        className="grid size-6 shrink-0 place-items-center rounded-full text-fog transition-colors hover:bg-hover-2 hover:text-ink"
      >
        <svg viewBox="0 0 24 24" width="13" height="13" aria-hidden="true">
          <path d="M6 6l12 12M18 6L6 18" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" />
        </svg>
      </button>
    </div>
  );
}

export function Artwork({
  track,
  size,
  className = "",
}: {
  track: MusicTrack;
  size: number;
  className?: string;
}) {
  const [brokenUrl, setBrokenUrl] = useState<string | null>(null);
  const url = track.artworkUrl;
  const broken = !!url && brokenUrl === url;

  if (url && !broken) {
    return (
      // eslint-disable-next-line @next/next/no-img-element
      <img
        key={url}
        src={url}
        alt=""
        width={size}
        height={size}
        loading="lazy"
        decoding="async"
        draggable={false}
        onError={() => setBrokenUrl(url)}
        className={`shrink-0 rounded-md object-cover bg-inset ${className}`}
        style={{ width: size, height: size }}
      />
    );
  }
  return (
    <span
      className={`flex shrink-0 items-center justify-center rounded-md bg-accent/15 text-accent ${className}`}
      style={{ width: size, height: size }}
      aria-hidden="true"
    >
      <MusicNote size={Math.round(size * 0.45)} />
    </span>
  );
}

function MusicNote({ size = 18 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
      <path d="M9 18V5l12-2v13" />
      <circle cx="6" cy="18" r="3" />
      <circle cx="18" cy="16" r="3" />
    </svg>
  );
}

function HeartGlyph({ size = 18, filled }: { size?: number; filled?: boolean }) {
  return filled ? (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
      <path d="M20.8 4.6a5.5 5.5 0 0 0-7.8 0L12 5.6l-1-1a5.5 5.5 0 0 0-7.8 7.8l1 1L12 21l7.8-7.6 1-1a5.5 5.5 0 0 0 0-7.8z" />
    </svg>
  ) : (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M20.8 4.6a5.5 5.5 0 0 0-7.8 0L12 5.6l-1-1a5.5 5.5 0 0 0-7.8 7.8l1 1L12 21l7.8-7.6 1-1a5.5 5.5 0 0 0 0-7.8z" />
    </svg>
  );
}

function PlayGlyph() {
  return (
    <svg className="rtl-mirror translate-x-[0.5px]" width="16" height="16" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
      <path d="M7.5 5.4c0-1.1 1.2-1.8 2.2-1.2l10.2 6.6c.9.6.9 1.9 0 2.4L9.7 19.8c-1 .6-2.2-.1-2.2-1.2V5.4Z" />
    </svg>
  );
}
function PauseGlyph() {
  return (
    <svg width="16" height="16" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
      <rect x="6" y="4.5" width="4.5" height="15" rx="2" />
      <rect x="13.5" y="4.5" width="4.5" height="15" rx="2" />
    </svg>
  );
}
function PrevGlyph() {
  return (
    <svg className="rtl-mirror" width="16" height="16" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
      <rect x="5" y="5.5" width="2.4" height="13" rx="1.2" />
      <path d="M18.4 6.2c.9-.6 2.1 0 2.1 1.1v9.4c0 1.1-1.2 1.7-2.1 1.1l-7.2-4.7a1.3 1.3 0 0 1 0-2.2l7.2-4.7Z" />
    </svg>
  );
}
function NextMiniGlyph() {
  return (
    <svg className="rtl-mirror" width="16" height="16" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
      <rect x="16.6" y="5.5" width="2.4" height="13" rx="1.2" />
      <path d="M5.6 6.2c-.9-.6-2.1 0-2.1 1.1v9.4c0 1.1 1.2 1.7 2.1 1.1l7.2-4.7a1.3 1.3 0 0 0 0-2.2L5.6 6.2Z" />
    </svg>
  );
}
function ShuffleGlyph() {
  return (
    <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M16 3h5v5" />
      <path d="M4 20L21 3" />
      <path d="M21 16v5h-5" />
      <path d="M15 15l6 6" />
      <path d="M4 4l5 5" />
    </svg>
  );
}
function ShareGlyph() {
  return (
    <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <circle cx="18" cy="5" r="3" />
      <circle cx="6" cy="12" r="3" />
      <circle cx="18" cy="19" r="3" />
      <path d="M8.6 13.5l6.8 4M15.4 6.5l-6.8 4" />
    </svg>
  );
}
function QueueGlyph() {
  return (
    <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M4 6h11M4 12h11M4 18h7" />
      <path d="M19 10v8" />
      <circle cx="19" cy="19.5" r="1.6" fill="currentColor" stroke="none" />
    </svg>
  );
}
function VolumeGlyph() {
  return (
    <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M11 5L6 9H2v6h4l5 4V5z" fill="currentColor" stroke="none" />
      <path d="M15.5 8.5a5 5 0 0 1 0 7" />
      <path d="M18.5 5.5a9.5 9.5 0 0 1 0 13" />
    </svg>
  );
}
function MutedGlyph() {
  return (
    <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M11 5L6 9H2v6h4l5 4V5z" fill="currentColor" stroke="none" />
      <path d="M22 9l-6 6M16 9l6 6" />
    </svg>
  );
}
function CompactGlyph() {
  return (
    <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <rect x="3" y="9" width="18" height="6" rx="2" />
    </svg>
  );
}
/** A crescent — the sleep timer's one row. */
function MoonGlyph() {
  return (
    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M21 12.8A8.5 8.5 0 1 1 11.2 3a6.6 6.6 0 0 0 9.8 9.8Z" />
    </svg>
  );
}

function MoreGlyph() {
  return (
    <svg width="16" height="16" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
      <circle cx="5" cy="12" r="1.7" />
      <circle cx="12" cy="12" r="1.7" />
      <circle cx="19" cy="12" r="1.7" />
    </svg>
  );
}
function StopGlyph() {
  return (
    <svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
      <rect x="5" y="5" width="14" height="14" rx="2.5" />
    </svg>
  );
}
function CloseGlyph() {
  return (
    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.1" strokeLinecap="round" aria-hidden="true">
      <path d="M18 6 6 18M6 6l12 12" />
    </svg>
  );
}
function SpinnerGlyph() {
  return (
    <svg className="animate-spin" width="15" height="15" viewBox="0 0 24 24" fill="none" aria-hidden="true">
      <circle cx="12" cy="12" r="9" stroke="currentColor" strokeOpacity="0.25" strokeWidth="3" />
      <path d="M21 12a9 9 0 0 0-9-9" stroke="currentColor" strokeWidth="3" strokeLinecap="round" />
    </svg>
  );
}
