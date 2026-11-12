"use client";
import React, { useState } from "react";
import { useT } from "@/lib/i18n";
import { playMusicTrack } from "@/lib/music/client";
import type { MusicTrack } from "@/lib/player";
import {
  PROFILE_BADGES,
  type ProfileActivity,
  type ProfileBadgeId,
  type ProfileGameStats,
  type ProfilePinnedPlaylist,
} from "@/lib/discord-profile";

/**
 * Top banner for Discord popout, full profile modal, and editor live preview.
 * Renders a custom banner image if present, otherwise a solid banner color or
 * gradient derived from the user's Nitro theme colors.
 */
export function DiscordBanner({
  bannerImage,
  bannerColor,
  themePrimary,
  themeAccent,
  heightClass = "h-28",
  children,
}: {
  bannerImage?: string | null;
  bannerColor?: string | null;
  themePrimary?: string | null;
  themeAccent?: string | null;
  heightClass?: string;
  children?: React.ReactNode;
}) {
  const [broken, setBroken] = useState(false);

  const fallbackBg = bannerColor
    ? bannerColor
    : themePrimary || themeAccent
      ? `linear-gradient(135deg, ${themePrimary ?? "#5865f2"} 0%, ${themeAccent ?? "#eb459e"} 100%)`
      : "linear-gradient(135deg, rgba(99,102,241,0.85) 0%, rgba(168,85,247,0.75) 55%, rgba(236,72,153,0.7) 100%)";

  return (
    <div
      className={`relative w-full overflow-hidden ${heightClass}`}
      style={{ background: fallbackBg }}
      data-discord-banner=""
    >
      {bannerImage && !broken && (
        // eslint-disable-next-line @next/next/no-img-element -- dynamic user banner URLs
        <img
          src={bannerImage}
          alt=""
          referrerPolicy="no-referrer"
          loading="lazy"
          draggable={false}
          onError={() => setBroken(true)}
          className="absolute inset-0 h-full w-full object-cover"
        />
      )}
      <div
        className="pointer-events-none absolute inset-0"
        style={{
          background:
            "linear-gradient(180deg, rgba(0,0,0,0.18) 0%, transparent 45%, rgba(0,0,0,0.28) 100%)",
        }}
      />
      {children}
    </div>
  );
}

/**
 * Discord-style custom status thought bubble floating next to the avatar.
 */
export function DiscordThoughtBubble({
  status,
  emoji,
  surfaceStyle,
  compact = false,
}: {
  status?: string | null;
  emoji?: string | null;
  surfaceStyle?: React.CSSProperties;
  compact?: boolean;
}) {
  const trimmedStatus = status?.trim() ?? "";
  const trimmedEmoji = emoji?.trim() ?? "";
  if (!trimmedStatus && !trimmedEmoji) return null;

  const bubbleBg =
    (surfaceStyle?.background as string | undefined) ??
    surfaceStyle?.backgroundColor ??
    "var(--color-panel-2)";
  const bubbleBorder = surfaceStyle?.borderColor ?? "var(--color-line)";

  return (
    <div
      className="relative inline-flex max-w-full items-center"
      data-discord-thought-bubble=""
    >
      {/* Trail dots leading from the avatar to the thought bubble */}
      <span
        aria-hidden
        className="pointer-events-none -ms-1 me-1 hidden sm:inline-flex items-center gap-0.5"
      >
        <span
          className="h-2 w-2 rounded-full border"
          style={{ backgroundColor: bubbleBg, borderColor: bubbleBorder }}
        />
        <span
          className="h-3 w-3 -mt-1 rounded-full border"
          style={{ backgroundColor: bubbleBg, borderColor: bubbleBorder }}
        />
      </span>
      <div
        className={`inline-flex max-w-full items-center gap-1.5 rounded-2xl border shadow-md backdrop-blur-md ${
          compact ? "px-2.5 py-1 text-[12px]" : "px-3 py-1.5 text-[13px]"
        }`}
        style={{
          backgroundColor: bubbleBg,
          borderColor: bubbleBorder,
        }}
      >
        {trimmedEmoji ? (
          <span className="shrink-0 text-[15px] leading-none">{trimmedEmoji}</span>
        ) : null}
        {trimmedStatus ? (
          <span className="line-clamp-2 break-words leading-snug text-ink/95">
            {trimmedStatus}
          </span>
        ) : null}
      </div>
    </div>
  );
}

/**
 * Discord-style pill container displaying earned profile badges with tooltips.
 */
export function DiscordBadgeRow({
  badges,
  surfaceStyle,
}: {
  badges?: ProfileBadgeId[] | null;
  surfaceStyle?: React.CSSProperties;
}) {
  const t = useT();
  const [hovered, setHovered] = useState<ProfileBadgeId | null>(null);
  if (!badges || badges.length === 0) return null;

  return (
    <div
      className="inline-flex flex-wrap items-center gap-1 rounded-lg border px-1.5 py-1"
      style={{
        backgroundColor:
          (surfaceStyle?.background as string | undefined) ??
          surfaceStyle?.backgroundColor ??
          "var(--color-panel-2)",
        borderColor: surfaceStyle?.borderColor ?? "var(--color-line)",
      }}
      data-discord-badges=""
    >
      {badges.map((id) => {
        const meta = PROFILE_BADGES[id];
        if (!meta) return null;
        const active = hovered === id;
        return (
          <span
            key={id}
            className="relative inline-flex"
            onMouseEnter={() => setHovered(id)}
            onMouseLeave={() => setHovered((prev) => (prev === id ? null : prev))}
            onFocus={() => setHovered(id)}
            onBlur={() => setHovered((prev) => (prev === id ? null : prev))}
            tabIndex={0}
            aria-label={`${t(meta.label)}: ${t(meta.description)}`}
            data-badge-id={id}
          >
            <span
              className="flex h-6 w-6 items-center justify-center rounded-md transition-transform hover:scale-110"
              style={{ color: meta.color }}
            >
              <BadgeSvg id={id} />
            </span>
            {active && (
              <span
                role="tooltip"
                className="abs-center-x pointer-events-none absolute bottom-full z-40 mb-1.5 w-max max-w-[200px] rounded-lg border border-white/10 bg-[#111214] px-2.5 py-1.5 text-center shadow-xl"
              >
                <span className="block text-[11px] font-bold text-white">
                  {t(meta.label)}
                </span>
                <span className="block text-[10px] text-white/70">
                  {t(meta.description)}
                </span>
              </span>
            )}
          </span>
        );
      })}
    </div>
  );
}

function BadgeSvg({ id }: { id: ProfileBadgeId }) {
  switch (id) {
    case "early_pioneer":
      return (
        <svg width="16" height="16" viewBox="0 0 24 24" fill="currentColor">
          <path d="M12 2l2.7 6.3L21.5 9l-5 4.5 1.5 6.7L12 16.7 6 20.2l1.5-6.7-5-4.5 6.8-.7L12 2z" />
        </svg>
      );
    case "premium":
      return (
        <svg width="16" height="16" viewBox="0 0 24 24" fill="currentColor">
          <path d="M3 8l4.5 4L12 5l4.5 7L21 8l-2 11H5L3 8z" />
        </svg>
      );
    case "nitro_styled":
      return (
        <svg width="16" height="16" viewBox="0 0 24 24" fill="currentColor">
          <path d="M12 2L9.2 8.8 2 12l7.2 3.2L12 22l2.8-6.8L22 12l-7.2-3.2L12 2zm6.5 13.5-.9 2.1-2.1.9 2.1.9.9 2.1.9-2.1 2.1-.9-2.1-.9-.9-2.1z" />
        </svg>
      );
    case "music_lover":
      return (
        <svg width="16" height="16" viewBox="0 0 24 24" fill="currentColor">
          <path d="M12 3v10.55A4 4 0 1 0 14 17V7h4V3h-6z" />
        </svg>
      );
    case "game_contender":
      return (
        <svg width="16" height="16" viewBox="0 0 24 24" fill="currentColor">
          <path d="M17.5 7H6.5A4.5 4.5 0 0 0 2 11.5c0 2.9 2 5.5 4.3 5.5 1.3 0 2.3-.8 3.2-2h5c.9 1.2 1.9 2 3.2 2 2.3 0 4.3-2.6 4.3-5.5A4.5 4.5 0 0 0 17.5 7zM8 13H6.5v1.5h-1V13H4v-1h1.5v-1.5h1V12H8v1zm7.5.5a1 1 0 1 1 0-2 1 1 0 0 1 0 2zm2-2a1 1 0 1 1 0-2 1 1 0 0 1 0 2z" />
        </svg>
      );
    case "game_champion":
      return (
        <svg width="16" height="16" viewBox="0 0 24 24" fill="currentColor">
          <path d="M19 5h-2V3H7v2H5a2 2 0 0 0-2 2v1a5 5 0 0 0 4.32 4.94A5.01 5.01 0 0 0 11 15.9V19H8v2h8v-2h-3v-3.1a5.01 5.01 0 0 0 3.68-2.96A5 5 0 0 0 21 8V7a2 2 0 0 0-2-2zM5 8V7h2v3.82A3 3 0 0 1 5 8zm14 0a3 3 0 0 1-2 2.82V7h2v1z" />
        </svg>
      );
    case "channel_creator":
      return (
        <svg width="16" height="16" viewBox="0 0 24 24" fill="currentColor">
          <path d="M18 4l-7 4H5a2 2 0 0 0-2 2v4a2 2 0 0 0 2 2h1.2l1.6 4.8A1 1 0 0 0 8.75 21h1.5a1 1 0 0 0 .95-1.31L9.9 16h1.1l7 4V4zm2 5v6a3 3 0 0 0 0-6z" />
        </svg>
      );
  }
}

/**
 * Discord Rich Presence Activity card (live Music listening or active Game).
 */
export function DiscordActivityCard({
  activity,
  surfaceStyle,
  onOpenGame,
  hostId,
  hostName,
  isSelf,
}: {
  activity: ProfileActivity;
  surfaceStyle?: React.CSSProperties;
  onOpenGame?: (gameId: string) => void;
  hostId?: string;
  hostName?: string;
  isSelf?: boolean;
}) {
  const t = useT();

  if (activity.type === "listening") {
    return (
      <div
        className="rounded-xl border p-3"
        style={{
          backgroundColor:
            (surfaceStyle?.background as string | undefined) ??
            surfaceStyle?.backgroundColor ??
            "var(--color-panel-2)",
          borderColor: surfaceStyle?.borderColor ?? "var(--color-line)",
        }}
        data-discord-activity="music"
      >
        <div className="mb-2 flex items-center justify-between gap-2 text-[11px] font-bold uppercase tracking-wider text-emerald-400">
          <span className="inline-flex items-center gap-1.5">
            <MusicEqualizerBars />
            {t("Listening to MatChat Music")}
          </span>
        </div>
        <div className="flex items-center gap-3">
          <div className="relative flex h-12 w-12 shrink-0 items-center justify-center overflow-hidden rounded-lg bg-emerald-500/15 text-emerald-400">
            {activity.imageUrl ? (
              // eslint-disable-next-line @next/next/no-img-element -- dynamic track artwork
              <img
                src={activity.imageUrl}
                alt=""
                referrerPolicy="no-referrer"
                className="h-full w-full object-cover"
              />
            ) : (
              <svg width="22" height="22" viewBox="0 0 24 24" fill="currentColor">
                <path d="M12 3v10.55A4 4 0 1 0 14 17V7h4V3h-6z" />
              </svg>
            )}
          </div>
          <div className="min-w-0 flex-1">
            <div className="truncate text-[13px] font-semibold text-ink">
              {activity.title}
            </div>
            {activity.subtitle ? (
              <div className="truncate text-[12px] text-mist">
                {activity.subtitle}
              </div>
            ) : null}
          </div>
          {!isSelf && hostId ? (
            <button
              type="button"
              onClick={() => {
                window.dispatchEvent(
                  new window.CustomEvent("matchat:listen-profile", {
                    detail: {
                      hostId,
                      hostName,
                      track: activity.track ?? null,
                      positionMs: activity.positionMs ?? 0,
                    },
                  })
                );
              }}
              className="shrink-0 rounded-lg bg-emerald-500/20 px-2.5 py-1.5 text-xs font-bold text-emerald-300 transition hover:bg-emerald-500/30"
              data-profile-listen-along=""
            >
              {t("Listen Along")}
            </button>
          ) : null}
        </div>
      </div>
    );
  }

  return (
    <div
      className="rounded-xl border p-3"
      style={{
        backgroundColor:
          (surfaceStyle?.background as string | undefined) ??
          surfaceStyle?.backgroundColor ??
          "var(--color-panel-2)",
        borderColor: surfaceStyle?.borderColor ?? "var(--color-line)",
      }}
      data-discord-activity="game"
    >
      <div className="mb-2 flex items-center justify-between gap-2 text-[11px] font-bold uppercase tracking-wider text-indigo-400">
        <span>{t("Playing a Game")}</span>
        <span className="rounded-full bg-indigo-500/15 px-2 py-0.5 text-[10px] font-semibold normal-case text-indigo-300">
          {t("In Match")}
        </span>
      </div>
      <div className="flex items-center gap-3">
        <div className="flex h-12 w-12 shrink-0 items-center justify-center rounded-lg bg-indigo-500/15 text-indigo-400">
          <svg width="22" height="22" viewBox="0 0 24 24" fill="currentColor">
            <path d="M17.5 7H6.5A4.5 4.5 0 0 0 2 11.5c0 2.9 2 5.5 4.3 5.5 1.3 0 2.3-.8 3.2-2h5c.9 1.2 1.9 2 3.2 2 2.3 0 4.3-2.6 4.3-5.5A4.5 4.5 0 0 0 17.5 7z" />
          </svg>
        </div>
        <div className="min-w-0 flex-1">
          <div className="truncate text-[13px] font-semibold text-ink">
            {activity.title}
          </div>
          <div className="truncate text-[12px] text-mist">
            {activity.subtitle || t("Live multiplayer match")}
          </div>
        </div>
        {onOpenGame && activity.gameId ? (
          <button
            type="button"
            onClick={() => onOpenGame(activity.gameId!)}
            className="shrink-0 rounded-lg bg-indigo-500/20 px-2.5 py-1.5 text-xs font-semibold text-indigo-300 transition-colors hover:bg-indigo-500/30"
          >
            {t("View")}
          </button>
        ) : null}
      </div>
    </div>
  );
}

function MusicEqualizerBars() {
  return (
    <span className="inline-flex h-3 items-end gap-[2px]" aria-hidden>
      <span className="h-2.5 w-[2.5px] animate-pulse rounded-full bg-emerald-400" />
      <span className="h-3 w-[2.5px] animate-pulse rounded-full bg-emerald-400 [animation-delay:150ms]" />
      <span className="h-1.5 w-[2.5px] animate-pulse rounded-full bg-emerald-400 [animation-delay:300ms]" />
    </span>
  );
}

export function DiscordMusicShowcase({
  anthemTrack,
  pinnedPlaylist,
}: {
  anthemTrack?: MusicTrack | null;
  pinnedPlaylist?: ProfilePinnedPlaylist | null;
}) {
  const t = useT();
  if (!anthemTrack && !pinnedPlaylist) return null;

  return (
    <div className="space-y-2" data-profile-music-showcase="">
      {anthemTrack ? (
        <div className="flex items-center gap-3 rounded-xl border border-white/10 bg-black/25 p-2.5">
          {anthemTrack.artworkUrl ? (
            // eslint-disable-next-line @next/next/no-img-element
            <img
              src={anthemTrack.artworkUrl}
              alt=""
              className="h-10 w-10 shrink-0 rounded-lg object-cover shadow"
            />
          ) : (
            <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg bg-emerald-500/20 text-emerald-300">
              ♫
            </div>
          )}
          <div className="min-w-0 flex-1">
            <div className="text-[10px] font-bold uppercase tracking-wider text-emerald-400">
              {t("Profile Anthem")}
            </div>
            <div className="truncate text-xs font-bold text-ink">
              {anthemTrack.title}
            </div>
            <div className="truncate text-[11px] text-mist">{anthemTrack.artist}</div>
          </div>
          <button
            type="button"
            onClick={() => void playMusicTrack(anthemTrack, "library")}
            className="shrink-0 rounded-full bg-emerald-500/20 px-2.5 py-1 text-xs font-bold text-emerald-300 hover:bg-emerald-500/30"
          >
            ▶ {t("Play")}
          </button>
        </div>
      ) : null}

      {pinnedPlaylist ? (
        <div className="flex items-center gap-3 rounded-xl border border-white/10 bg-black/25 p-2.5">
          {pinnedPlaylist.coverUrl ? (
            // eslint-disable-next-line @next/next/no-img-element
            <img
              src={pinnedPlaylist.coverUrl}
              alt=""
              className="h-10 w-10 shrink-0 rounded-lg object-cover shadow"
            />
          ) : (
            <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg bg-indigo-500/20 text-indigo-300">
              ☰
            </div>
          )}
          <div className="min-w-0 flex-1">
            <div className="text-[10px] font-bold uppercase tracking-wider text-indigo-300">
              {t("Pinned Playlist")}
            </div>
            <div className="truncate text-xs font-bold text-ink">
              {pinnedPlaylist.title}
            </div>
            <div className="text-[11px] text-mist">
              {pinnedPlaylist.songCount} {t("songs")}
            </div>
          </div>
        </div>
      ) : null}
    </div>
  );
}

export function DiscordGameTrophyCase({
  stats,
}: {
  stats?: ProfileGameStats;
}) {
  const t = useT();
  if (!stats || stats.played === 0) return null;

  return (
    <div className="rounded-xl border border-white/10 bg-black/25 p-3" data-profile-game-trophies="">
      <div className="mb-2 flex items-center justify-between gap-2">
        <span className="text-[11px] font-bold uppercase tracking-wider text-amber-300">
          🏆 {t("Arena Trophy Case")}
        </span>
        <span className="rounded-full bg-amber-500/20 px-2.5 py-0.5 text-[11px] font-bold text-amber-300">
          {stats.tier} · {stats.eloRating} ELO
        </span>
      </div>
      <div className="grid grid-cols-4 gap-2 text-center text-xs">
        <div className="rounded-lg bg-white/5 p-2">
          <div className="font-black text-emerald-400">{stats.wins}</div>
          <div className="text-[10px] opacity-70">{t("Wins")}</div>
        </div>
        <div className="rounded-lg bg-white/5 p-2">
          <div className="font-black text-rose-400">{stats.losses}</div>
          <div className="text-[10px] opacity-70">{t("Losses")}</div>
        </div>
        <div className="rounded-lg bg-white/5 p-2">
          <div className="font-black text-sky-300">{stats.draws}</div>
          <div className="text-[10px] opacity-70">{t("Draws")}</div>
        </div>
        <div className="rounded-lg bg-white/5 p-2">
          <div className="font-black text-amber-300">{stats.winRate}%</div>
          <div className="text-[10px] opacity-70">{t("Win Rate")}</div>
        </div>
      </div>
      {stats.byGame.length > 0 && (
        <div className="mt-2.5 flex flex-wrap gap-1.5">
          {stats.byGame.slice(0, 5).map((g) => (
            <span
              key={g.kind}
              className="rounded-full border border-white/10 bg-white/5 px-2.5 py-0.5 text-[11px] font-semibold"
            >
              {g.title}: {g.wins}W–{g.losses}L
            </span>
          ))}
        </div>
      )}
    </div>
  );
}

