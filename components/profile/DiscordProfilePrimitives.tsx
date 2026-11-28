"use client";
import React, { useEffect, useRef, useState } from "react";
import { CustomEmojiInline, EmojiStatusBadge } from "@/components/chat/CustomEmoji";
import {
  ArcadePadIcon,
  CameraStoryIcon,
  GlobeTranslateIcon,
  HeadphonesPartyIcon,
  LyricsQuoteIcon,
  MusicNoteIcon,
  PenComposeIcon,
  SparklePrismIcon,
  StarBadgeIcon,
  TrophyCupIcon,
  VectorParticleShape,
  VinylDiscIcon,
} from "@/components/ui/AppIcons";
function Volume2({ className = "h-3 w-3" }: { className?: string }) {
  return (
    <svg className={className} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M11 5 6 9H2v6h4l5 4V5zM15.5 8.5a5 5 0 0 1 0 7M19 5a10 10 0 0 1 0 14" />
    </svg>
  );
}
function VolumeX({ className = "h-3 w-3" }: { className?: string }) {
  return (
    <svg className={className} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M11 5 6 9H2v6h4l5 4V5zM22 9l-6 6M16 9l6 6" />
    </svg>
  );
}
function Sparkles({ className = "h-3 w-3" }: { className?: string }) {
  return (
    <svg className={className} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="m12 3-1.9 5.8a2 2 0 0 1-1.3 1.3L3 12l5.8 1.9a2 2 0 0 1 1.3 1.3L12 21l1.9-5.8a2 2 0 0 1 1.3-1.3L21 12l-5.8-1.9a2 2 0 0 1-1.3-1.3Z" />
    </svg>
  );
}
function Clock({ className = "h-3 w-3" }: { className?: string }) {
  return (
    <svg className={className} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <circle cx="12" cy="12" r="10" />
      <path d="M12 6v6l4 2" />
    </svg>
  );
}
function Moon({ className = "h-3 w-3" }: { className?: string }) {
  return (
    <svg className={className} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M12 3a6 6 0 0 0 9 9 9 9 0 1 1-9-9Z" />
    </svg>
  );
}
function ExternalLink({ className = "h-3 w-3" }: { className?: string }) {
  return (
    <svg className={className} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6M15 3h6v6M10 14 21 3" />
    </svg>
  );
}
function PenTool({ className = "h-3.5 w-3.5" }: { className?: string }) {
  return (
    <svg className={className} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="m12 19 7-7 3 3-7 7-3-3zM18 13l-1.5-7.5L2 2l3.5 14.5L13 18l5-5z" />
    </svg>
  );
}
function Trash2({ className = "h-3 w-3" }: { className?: string }) {
  return (
    <svg className={className} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M3 6h18M8 6V4h8v2m-9 0 1 14h8l1-14" />
    </svg>
  );
}
import { useT } from "@/lib/i18n";
import { playMusicTrack } from "@/lib/music/client";
import { pause, play, type MusicTrack } from "@/lib/player";
import { MessageText } from "@/components/chat/MessageList";
import { resolveCustomEmoji } from "@/lib/premium-emojis";
import {
  BANNER_GRADIENT_PRESETS,
  PROFILE_BADGES,
  computeBannerPatternOverlay,
  formatProfileLocalTime,
  formatStatusUntilLabel,
  type BannerMotionId,
  type BannerPatternId,
  type ProfileActivity,
  type ProfileBadgeId,
  type ProfileEffectId,
  type ProfileGameStats,
  type ProfileGuestbookEntry,
  type ProfilePinnedPlaylist,
  type ProfileStyle,
  type StatusBubbleStyle,
} from "@/lib/discord-profile";

const EMPTY_USERNAMES = new Set<string>();

/**
 * #11 One-shot profile entrance effects (sakura, rain, starlight, crt, aurora).
 * Plays softly once on open and settles cleanly; respects prefers-reduced-motion.
 */
export function ProfileEntranceEffect({ effect }: { effect?: ProfileEffectId | null }) {
  if (!effect || effect === "none") return null;

  if (effect === "crt") {
    return (
      <div
        aria-hidden
        className="pointer-events-none absolute inset-0 z-20 overflow-hidden rounded-[inherit] opacity-35"
        style={{
          backgroundImage:
            "repeating-linear-gradient(0deg, rgba(255,255,255,0.06) 0px, rgba(255,255,255,0.06) 1px, transparent 1px, transparent 3px)",
        }}
      />
    );
  }

  if (effect === "aurora") {
    return (
      <div
        aria-hidden
        className="mc-fx-twinkle pointer-events-none absolute inset-x-0 top-0 z-10 h-40 rounded-t-[inherit]"
        style={
          {
            "--fx-dur": "3.4s",
            background:
              "radial-gradient(ellipse at 30% 0%, rgba(45,212,191,0.32), transparent 60%), radial-gradient(ellipse at 75% 10%, rgba(168,85,247,0.32), transparent 60%)",
          } as React.CSSProperties
        }
      />
    );
  }

  if (effect === "snow" || effect === "confetti" || effect === "bubbles" || effect === "fireflies") {
    return <ParticleEntrance kind={effect} />;
  }

  const variant: "petal" | "droplet" | "star" | "bolt" | "diamond" =
    effect === "sakura"
      ? "petal"
      : effect === "rain"
        ? "droplet"
        : "star";

  return (
    <div aria-hidden className="pointer-events-none absolute inset-x-0 top-0 z-20 h-44 overflow-hidden rounded-t-[inherit]">
      {[0, 1, 2, 3, 4, 5].map((idx) => (
        <span
          key={idx}
          className={effect === "starlight" ? "mc-fx-twinkle absolute text-amber-200" : "mc-fx-fall absolute"}
          style={
            {
              insetInlineStart: `${10 + idx * 15}%`,
              top: effect === "starlight" ? `${12 + (idx % 3) * 24}px` : "-12px",
              animationDelay: `${idx * 180}ms`,
              "--fx-dur": `${2.4 + (idx % 3) * 0.5}s`,
              "--fx-drift": `${idx % 2 === 0 ? 22 : -18}px`,
            } as React.CSSProperties
          }
        >
          <VectorParticleShape variant={variant} size={effect === "rain" ? 11 : 14} />
        </span>
      ))}
    </div>
  );
}

/** Two offset fields of small lights; they fade in turn, so the banner twinkles. */
const SPARKLE_LAYER_A: React.CSSProperties = {
  backgroundImage: [
    "radial-gradient(circle at 8% 26%, rgba(255,255,255,0.95) 0 1.4px, transparent 2.4px)",
    "radial-gradient(circle at 24% 58%, rgba(255,255,255,0.85) 0 1.1px, transparent 2px)",
    "radial-gradient(circle at 41% 18%, rgba(255,255,255,0.9) 0 1.6px, transparent 2.6px)",
    "radial-gradient(circle at 57% 66%, rgba(255,255,255,0.8) 0 1.2px, transparent 2.2px)",
    "radial-gradient(circle at 72% 30%, rgba(255,255,255,0.95) 0 1.5px, transparent 2.5px)",
    "radial-gradient(circle at 90% 52%, rgba(255,255,255,0.85) 0 1.2px, transparent 2.2px)",
  ].join(", "),
};
const SPARKLE_LAYER_B: React.CSSProperties = {
  backgroundImage: [
    "radial-gradient(circle at 15% 72%, rgba(255,255,255,0.9) 0 1.3px, transparent 2.3px)",
    "radial-gradient(circle at 33% 34%, rgba(255,255,255,0.95) 0 1.7px, transparent 2.7px)",
    "radial-gradient(circle at 49% 78%, rgba(255,255,255,0.8) 0 1.1px, transparent 2px)",
    "radial-gradient(circle at 65% 14%, rgba(255,255,255,0.9) 0 1.4px, transparent 2.4px)",
    "radial-gradient(circle at 81% 70%, rgba(255,255,255,0.85) 0 1.3px, transparent 2.3px)",
    "radial-gradient(circle at 95% 20%, rgba(255,255,255,0.9) 0 1.5px, transparent 2.5px)",
  ].join(", "),
};

const CONFETTI_COLORS = ["#f87171", "#fbbf24", "#4ade80", "#38bdf8", "#c084fc", "#f472b6"] as const;

/**
 * The plain-shape entrance effects: snow and confetti fall, bubbles rise,
 * fireflies blink in place. Like the others they play once as the card opens
 * and then leave it alone. Positions come from the index, never from
 * `Math.random()`, so the server and the browser draw the same thing.
 */
function ParticleEntrance({ kind }: { kind: "snow" | "confetti" | "bubbles" | "fireflies" }) {
  const count = kind === "confetti" ? 12 : kind === "snow" ? 10 : 8;
  return (
    <div
      aria-hidden
      data-profile-effect={kind}
      className="pointer-events-none absolute inset-x-0 top-0 z-20 h-44 overflow-hidden rounded-t-[inherit]"
    >
      {Array.from({ length: count }, (_, idx) => {
        const size =
          kind === "snow" ? 4 + (idx % 3) * 2 : kind === "bubbles" ? 8 + (idx % 4) * 4 : kind === "fireflies" ? 5 : 6;
        const shape: React.CSSProperties =
          kind === "snow"
            ? { width: size, height: size, borderRadius: 999, backgroundColor: "rgba(255,255,255,0.92)" }
            : kind === "confetti"
              ? {
                  width: size,
                  height: size + 4,
                  borderRadius: 2,
                  backgroundColor: CONFETTI_COLORS[idx % CONFETTI_COLORS.length],
                }
              : kind === "bubbles"
                ? {
                    width: size,
                    height: size,
                    borderRadius: 999,
                    border: "1.5px solid rgba(255,255,255,0.75)",
                    backgroundColor: "rgba(255,255,255,0.12)",
                  }
                : {
                    width: size,
                    height: size,
                    borderRadius: 999,
                    backgroundColor: "#fef08a",
                    boxShadow: "0 0 10px 3px rgba(190,242,100,0.75)",
                  };
        const cls =
          kind === "bubbles" ? "mc-fx-rise absolute" : kind === "fireflies" ? "mc-fx-twinkle absolute" : "mc-fx-fall absolute";
        return (
          <span
            key={idx}
            className={cls}
            style={
              {
                insetInlineStart: `${4 + ((idx * 37) % 92)}%`,
                top: kind === "fireflies" ? `${18 + ((idx * 53) % 120)}px` : kind === "bubbles" ? "150px" : "-12px",
                animationDelay: `${idx * 140}ms`,
                "--fx-dur": `${(kind === "fireflies" ? 1.8 : 2.6) + (idx % 4) * 0.45}s`,
                "--fx-drift": `${idx % 2 === 0 ? 20 : -16}px`,
                // Unseen until its turn and again once it has played; with
                // motion reduced the animation never runs, so nothing shows.
                opacity: 0,
                ...shape,
              } as React.CSSProperties
            }
          />
        );
      })}
    </div>
  );
}

/**
 * #1 Gradient & pattern banners + #3 Banner-to-card blend + #9 Anthem hover preview control.
 */
export function DiscordBanner({
  bannerImage,
  bannerColor,
  themePrimary,
  themeAccent,
  bannerPattern,
  bannerGradientPreset,
  bannerMotion,
  cardBlend,
  anthemPreviewActive,
  anthemMuted,
  onToggleAnthemMute,
  heightClass = "h-28",
  children,
}: {
  bannerImage?: string | null;
  bannerColor?: string | null;
  themePrimary?: string | null;
  themeAccent?: string | null;
  bannerPattern?: BannerPatternId | null;
  bannerGradientPreset?: string | null;
  bannerMotion?: BannerMotionId | null;
  cardBlend?: boolean;
  anthemPreviewActive?: boolean;
  anthemMuted?: boolean;
  onToggleAnthemMute?: () => void;
  heightClass?: string;
  children?: React.ReactNode;
}) {
  const [broken, setBroken] = useState(false);

  const preset = bannerGradientPreset
    ? BANNER_GRADIENT_PRESETS.find((p) => p.id === bannerGradientPreset)
    : null;

  const fallbackBg = preset
    ? preset.css
    : bannerColor
      ? bannerColor
      : themePrimary || themeAccent
        ? `linear-gradient(135deg, ${themePrimary ?? "#5865f2"} 0%, ${themeAccent ?? "#eb459e"} 100%)`
        : "linear-gradient(135deg, rgba(99,102,241,0.85) 0%, rgba(168,85,247,0.75) 55%, rgba(236,72,153,0.7) 100%)";

  const patternStyle = computeBannerPatternOverlay(bannerPattern);

  // Drift slides the banner's own colours. A flat colour has nothing to slide,
  // so it is drawn as a soft sweep of itself; an uploaded picture pans instead.
  const drift = bannerMotion === "drift";
  const sparkle = bannerMotion === "sparkle";
  const showsImage = Boolean(bannerImage && !broken);
  const driftBg =
    drift && !preset && bannerColor
      ? `linear-gradient(120deg, ${bannerColor} 0%, color-mix(in srgb, ${bannerColor} 62%, #ffffff) 50%, ${bannerColor} 100%)`
      : fallbackBg;

  const paint = drift ? driftBg : fallbackBg;
  const paintIsFlat = !paint.includes("gradient(");

  return (
    <div
      className={`relative w-full overflow-hidden ${heightClass} ${drift && !showsImage ? "mc-banner-drift" : ""}`}
      style={{
        // Longhands only, and always the same three: React warns (and can
        // leave stale styles) when a shorthand and its longhand trade places
        // between renders, which is exactly what toggling the motion does.
        backgroundColor: paintIsFlat ? paint : "transparent",
        backgroundImage: paintIsFlat ? "none" : paint,
        // Oversized when drifting, so the colours have somewhere to slide to.
        backgroundSize: drift && !showsImage ? "220% 220%" : "auto",
      }}
      data-discord-banner=""
      data-banner-motion={drift ? "drift" : sparkle ? "sparkle" : undefined}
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
          className={`absolute inset-0 h-full w-full object-cover ${drift ? "mc-banner-pan" : ""}`}
        />
      )}
      {patternStyle && <div className="pointer-events-none absolute inset-0" style={patternStyle} />}
      {sparkle && (
        <>
          <div className="mc-banner-sparkle pointer-events-none absolute inset-0" style={SPARKLE_LAYER_A} />
          <div
            className="mc-banner-sparkle pointer-events-none absolute inset-0"
            style={{ ...SPARKLE_LAYER_B, animationDelay: "-2.1s" }}
          />
        </>
      )}
      <div
        className="pointer-events-none absolute inset-0"
        style={{
          background: cardBlend
            ? "linear-gradient(180deg, rgba(0,0,0,0.12) 0%, transparent 38%, rgba(17,18,22,0.92) 100%)"
            : "linear-gradient(180deg, rgba(0,0,0,0.18) 0%, transparent 45%, rgba(0,0,0,0.28) 100%)",
        }}
      />
      {onToggleAnthemMute && (
        <button
          type="button"
          onClick={(e) => {
            e.stopPropagation();
            onToggleAnthemMute();
          }}
          title={anthemMuted ? "Unmute anthem preview" : "Mute anthem preview"}
          className="absolute start-2.5 top-2.5 z-20 inline-flex items-center gap-1 rounded-full bg-black/55 px-2 py-1 text-[10px] font-semibold text-white/90 backdrop-blur-sm transition hover:bg-black/75"
        >
          {anthemMuted ? <VolumeX className="h-3 w-3" /> : <Volume2 className="h-3 w-3 text-emerald-400" />}
          <span>{anthemPreviewActive && !anthemMuted ? "Anthem playing" : "Anthem"}</span>
        </button>
      )}
      {children}
    </div>
  );
}

/**
 * #7 Richer custom status (emoji + color chip + visible "until …" expiry)
 * + #14 Thought-bubble styles (`classic`, `speech`, `glass`, `pixel`).
 */
export function DiscordThoughtBubble({
  status,
  emoji,
  expiresAt,
  statusColor,
  bubbleStyle = "classic",
  surfaceStyle,
  compact = false,
}: {
  status?: string | null;
  emoji?: string | null;
  expiresAt?: string | null;
  statusColor?: string | null;
  bubbleStyle?: StatusBubbleStyle | null;
  surfaceStyle?: React.CSSProperties;
  compact?: boolean;
}) {
  const trimmedStatus = status?.trim() ?? "";
  const trimmedEmoji = emoji?.trim() ?? "";
  if (!trimmedStatus && !trimmedEmoji) return null;

  const untilText = formatStatusUntilLabel(expiresAt);
  const customEmoji = trimmedEmoji ? resolveCustomEmoji(trimmedEmoji) : null;

  const bubbleBg =
    bubbleStyle === "glass"
      ? "rgba(255, 255, 255, 0.09)"
      : (surfaceStyle?.background as string | undefined) ??
        surfaceStyle?.backgroundColor ??
        "var(--color-panel-2)";
  const bubbleBorder = statusColor || surfaceStyle?.borderColor || "var(--color-line)";

  const shapeClasses =
    bubbleStyle === "pixel"
      ? "rounded-none border-2 font-mono shadow-[3px_3px_0_rgba(0,0,0,0.5)]"
      : bubbleStyle === "speech"
        ? "rounded-2xl rounded-bl-xs border shadow-md"
        : bubbleStyle === "glass"
          ? "rounded-2xl border backdrop-blur-sm shadow-lg"
          : "rounded-2xl border shadow-md backdrop-blur-sm";

  return (
    <div className="relative inline-flex max-w-full items-center" data-discord-thought-bubble="">
      {(!bubbleStyle || bubbleStyle === "classic") && (
        <span
          aria-hidden
          className="pointer-events-none -ms-1 me-1 hidden sm:inline-flex items-center gap-0.5"
        >
          <span
            className="h-2 w-2 rounded-full border"
            style={{ backgroundColor: bubbleBg, borderColor: bubbleBorder }}
          />
          <span
            className="-mt-1 h-3 w-3 rounded-full border"
            style={{ backgroundColor: bubbleBg, borderColor: bubbleBorder }}
          />
        </span>
      )}
      <div
        className={`inline-flex max-w-full flex-wrap items-center gap-1.5 ${shapeClasses} ${
          compact ? "px-2.5 py-1 text-[12px]" : "px-3 py-1.5 text-[13px]"
        }`}
        style={{
          backgroundColor: bubbleBg,
          borderColor: bubbleBorder,
          ...(statusColor ? { boxShadow: `0 0 12px ${statusColor}33` } : {}),
        }}
      >
        {statusColor && (
          <span
            aria-hidden
            className="h-2 w-2 shrink-0 rounded-full"
            style={{ backgroundColor: statusColor }}
          />
        )}
        {customEmoji ? (
          <CustomEmojiInline shortcode={customEmoji.shortcode} size={16} />
        ) : trimmedEmoji ? (
          <span className="shrink-0 text-[15px] leading-none">{trimmedEmoji}</span>
        ) : null}
        {trimmedStatus ? (
          <span className="line-clamp-2 break-words leading-snug text-ink/95">
            {trimmedStatus}
          </span>
        ) : null}
        {untilText && (
          <span className="rounded-full bg-white/10 px-1.5 py-0.5 text-[9px] font-semibold text-mist">
            {untilText}
          </span>
        )}
      </div>
    </div>
  );
}

/**
 * #18 5-second Voice Intro / Name Pronunciation pill next to display name!
 */
export function VoiceIntroPill({
  voiceIntroUrl,
  label,
  fallbackSpeakName,
}: {
  voiceIntroUrl?: string | null;
  label?: string | null;
  fallbackSpeakName?: string;
}) {
  const [playing, setPlaying] = useState(false);
  const audioRef = useRef<HTMLAudioElement | null>(null);

  useEffect(() => {
    return () => {
      audioRef.current?.pause();
    };
  }, []);

  if (!voiceIntroUrl && !label) return null;

  const handlePlay = (e: React.MouseEvent) => {
    e.stopPropagation();
    if (voiceIntroUrl) {
      if (!audioRef.current) {
        audioRef.current = new Audio(voiceIntroUrl);
        audioRef.current.onended = () => setPlaying(false);
        audioRef.current.onerror = () => setPlaying(false);
      }
      if (playing) {
        audioRef.current.pause();
        audioRef.current.currentTime = 0;
        setPlaying(false);
      } else {
        setPlaying(true);
        void audioRef.current.play().catch(() => setPlaying(false));
      }
      return;
    }
    // Pronunciation TTS fallback when user sets a phonetic pronunciation label
    if (typeof window !== "undefined" && "speechSynthesis" in window) {
      window.speechSynthesis.cancel();
      const utter = new SpeechSynthesisUtterance(label || fallbackSpeakName || "");
      utter.onend = () => setPlaying(false);
      setPlaying(true);
      window.speechSynthesis.speak(utter);
    }
  };

  return (
    <button
      type="button"
      onClick={handlePlay}
      title={label ? `Hear pronunciation: "${label}"` : "Play 5s voice intro"}
      className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[10px] font-semibold transition ${
        playing
          ? "border-emerald-400/60 bg-emerald-500/20 text-emerald-300"
          : "border-white/15 bg-white/5 text-mist hover:bg-white/10 hover:text-ink"
      }`}
    >
      <Volume2 className={`h-3 w-3 ${playing ? "animate-pulse text-emerald-400" : ""}`} />
      <span className="max-w-[96px] truncate">{label || "Voice intro"}</span>
    </button>
  );
}

/**
 * #19 Optional Local Time & Automatic Quiet-Hours ("Sleeping / Quiet hours") badge.
 */
export function ProfileLocalTimeBadge({
  showLocalTime,
  timeZone,
  quietHoursActive,
}: {
  showLocalTime?: boolean;
  timeZone?: string | null;
  quietHoursActive?: boolean;
}) {
  const localClock = showLocalTime ? formatProfileLocalTime(timeZone) : null;
  if (!localClock && !quietHoursActive) return null;

  return (
    <div className="mt-1.5 flex flex-wrap items-center gap-1.5 text-[11px]">
      {localClock && (
        <span className="inline-flex items-center gap-1 rounded-full border border-white/10 bg-white/5 px-2 py-0.5 text-mist">
          <Clock className="h-3 w-3 text-sky-400" />
          <span>{localClock} local</span>
        </span>
      )}
      {quietHoursActive && (
        <span className="inline-flex items-center gap-1 rounded-full border border-indigo-400/30 bg-indigo-500/15 px-2 py-0.5 font-semibold text-indigo-300">
          <Moon className="h-3 w-3" />
          <span>Quiet hours · notifications silenced</span>
        </span>
      )}
    </div>
  );
}

/**
 * #21 Formatted Bio Block: supports ||spoilers||, `inline code`, > quotes,
 * bold/italic, @handle, #channel, and inline :shortcode: animated emojis!
 */
export function FormattedBioBlock({ bio }: { bio: string }) {
  return (
    <div className="whitespace-pre-wrap break-words text-[13px] leading-relaxed text-ink/90">
      <MessageText
        text={bio}
        memberUsernames={EMPTY_USERNAMES}
        onMention={() => {}}
        onHashtag={() => {}}
      />
    </div>
  );
}

/**
 * #8 Extended Showcase + #22 Pinned Synced-Lyric Quote Card + #23 Permanent Story Highlights.
 */
export function ProfileExtendedShowcase({
  style,
  anthemTrack,
}: {
  style?: ProfileStyle | null;
  anthemTrack?: MusicTrack | null;
}) {
  const [activeHighlightIdx, setActiveHighlightIdx] = useState<number | null>(null);
  if (!style) return null;

  const highlights = style.storyHighlights ?? [];
  const showcase = style.showcase ?? [];
  const lyric = style.lyricQuote;

  if (highlights.length === 0 && showcase.length === 0 && !lyric) return null;

  const playLyricMoment = () => {
    if (!lyric) return;
    if (anthemTrack && anthemTrack.trackId === lyric.trackId) {
      void play(anthemTrack, lyric.timestampMs, "library");
      return;
    }
    void play(
      {
        provider: lyric.provider,
        trackId: lyric.trackId,
        title: lyric.title,
        artist: lyric.artist,
        artworkUrl: lyric.artworkUrl ?? undefined,
        sourceUrl: lyric.audioUrl ?? undefined,
      },
      lyric.timestampMs,
      "library"
    );
  };

  return (
    <div className="space-y-2.5" data-profile-extended-showcase="">
      {/* #23 Story Highlights Circles */}
      {highlights.length > 0 && (
        <div>
          <div className="mb-1.5 text-[10px] font-bold uppercase tracking-wider text-mist">
            Story Highlights
          </div>
          <div className="flex gap-2.5 overflow-x-auto pb-1">
            {highlights.map((h, idx) => (
              <button
                key={h.id}
                type="button"
                onClick={() => setActiveHighlightIdx(idx)}
                className="group flex shrink-0 flex-col items-center gap-1"
              >
                {/* The same ring the story tray uses — one ring language, not a
                    second gradient that happens to sit beside it. */}
                <span className="mc-story-ring flex h-12 w-12 items-center justify-center overflow-hidden transition-transform group-hover:scale-105">
                  <span className="flex h-full w-full items-center justify-center overflow-hidden rounded-full bg-panel text-accent">
                    {h.mediaUrl ? (
                      // eslint-disable-next-line @next/next/no-img-element
                      <img src={h.mediaUrl} alt={h.title} className="h-full w-full object-cover" loading="lazy" decoding="async" />
                    ) : h.emoji && h.emoji.startsWith(":") && h.emoji.endsWith(":") ? (
                      <CustomEmojiInline shortcode={h.emoji.slice(1, -1)} size={22} />
                    ) : (
                      <SparklePrismIcon size={18} />
                    )}
                  </span>
                </span>
                <span className="max-w-[58px] truncate text-[10px] font-medium text-ink/85">
                  {h.title}
                </span>
              </button>
            ))}
          </div>
          {activeHighlightIdx !== null && highlights[activeHighlightIdx] && (
            <div
              className="fixed inset-0 z-[95] flex items-center justify-center bg-black/75 p-4 backdrop-blur-sm"
              onClick={() => setActiveHighlightIdx(null)}
              onKeyDown={(e) => {
                if (e.target !== e.currentTarget) return;
                if (e.key === "Enter" || e.key === " ") {
                  e.preventDefault();
                  setActiveHighlightIdx(null);
                }
              }}
              role="presentation"
            >
              <div
                className="w-full max-w-xs overflow-hidden rounded-2xl border border-white/15 bg-panel shadow-2xl"
                onClick={(e) => e.stopPropagation()}
                onKeyDown={(e) => e.stopPropagation()}
                role="presentation"
              >
                {highlights[activeHighlightIdx]!.mediaUrl ? (
                  // eslint-disable-next-line @next/next/no-img-element
                  <img
                    src={highlights[activeHighlightIdx]!.mediaUrl!}
                    alt={highlights[activeHighlightIdx]!.title}
                    className="h-64 w-full object-cover" loading="lazy" decoding="async" />
                ) : (
                  <div className="flex h-48 items-center justify-center bg-gradient-to-br from-indigo-600/40 to-fuchsia-600/40 text-accent">
                    <SparklePrismIcon size={54} />
                  </div>
                )}
                <div className="p-3.5">
                  <div className="text-sm font-bold text-ink">
                    {highlights[activeHighlightIdx]!.title}
                  </div>
                  {highlights[activeHighlightIdx]!.caption && (
                    <p className="mt-1 text-xs text-mist">
                      {highlights[activeHighlightIdx]!.caption}
                    </p>
                  )}
                </div>
              </div>
            </div>
          )}
        </div>
      )}

      {/* #22 Pinned Synced-Lyric Quote Card */}
      {lyric && (
        <button
          type="button"
          onClick={playLyricMoment}
          className="group relative block w-full overflow-hidden rounded-xl border border-fuchsia-400/25 bg-gradient-to-br from-fuchsia-500/15 via-indigo-500/10 to-emerald-500/10 p-3 text-start transition hover:border-fuchsia-400/50"
        >
          <div className="inline-flex items-center gap-1.5 text-[10px] font-bold uppercase tracking-wider text-fuchsia-300">
            <LyricsQuoteIcon size={12} />
            <span>
              Pinned Lyric · Tap to play @ {Math.floor(lyric.timestampMs / 60000)}:
              {String(Math.floor((lyric.timestampMs % 60000) / 1000)).padStart(2, "0")}
            </span>
          </div>
          <div className="mt-1 text-sm font-semibold italic leading-snug text-ink">
            “{lyric.line}”
          </div>
          <div className="mt-1.5 flex items-center justify-between text-[11px] text-mist">
            <span className="truncate">
              {lyric.title} — {lyric.artist}
            </span>
            <span className="shrink-0 rounded-full bg-fuchsia-500/20 px-2 py-0.5 text-[10px] font-bold text-fuchsia-200 group-hover:bg-fuchsia-500/35">
              Listen
            </span>
          </div>
        </button>
      )}

      {/* #8 Pinned Showcase Items */}
      {showcase.length > 0 && (
        <div>
          <div className="mb-1.5 inline-flex items-center gap-1 text-[10px] font-bold uppercase tracking-wider text-amber-300">
            <StarBadgeIcon size={11} />
            <span>Pinned Showcase</span>
          </div>
          <div className="grid grid-cols-2 gap-1.5">
            {showcase.map((item) => (
              <div
                key={item.id}
                className="flex items-center gap-2 rounded-xl border border-white/10 bg-white/5 p-2"
              >
                {item.imageUrl ? (
                  // eslint-disable-next-line @next/next/no-img-element
                  <img src={item.imageUrl} alt="" className="h-8 w-8 shrink-0 rounded-lg object-cover" loading="lazy" decoding="async" />
                ) : (
                  <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-amber-500/15 text-amber-300">
                    {item.kind === "song" ? (
                      <MusicNoteIcon size={15} />
                    ) : item.kind === "game" ? (
                      <ArcadePadIcon size={15} />
                    ) : item.kind === "playlist" ? (
                      <VinylDiscIcon size={15} />
                    ) : (
                      <TrophyCupIcon size={15} />
                    )}
                  </span>
                )}
                <div className="min-w-0 flex-1">
                  <div className="truncate text-xs font-bold text-ink">{item.title}</div>
                  {item.subtitle && (
                    <div className="truncate text-[10px] text-mist">{item.subtitle}</div>
                  )}
                </div>
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}

/**
 * #20 Multi-link Social Chips!
 */
export function SocialLinksRack({ style }: { style?: ProfileStyle | null }) {
  const links = style?.socialLinks ?? [];
  if (links.length === 0) return null;

  const iconFor = (platform: string) => {
    switch (platform) {
      case "github":
        return (
          <svg width="13" height="13" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
            <path d="M12 2a10 10 0 0 0-3.16 19.49c.5.09.68-.22.68-.48v-1.7c-2.78.6-3.37-1.34-3.37-1.34-.45-1.15-1.11-1.46-1.11-1.46-.91-.62.07-.6.07-.6 1 .07 1.53 1.03 1.53 1.03.89 1.52 2.34 1.08 2.91.83.09-.65.35-1.09.63-1.34-2.22-.25-4.55-1.11-4.55-4.94 0-1.09.39-1.98 1.03-2.68-.1-.25-.45-1.27.1-2.64 0 0 .84-.27 2.75 1.02a9.6 9.6 0 0 1 5 0c1.91-1.29 2.75-1.02 2.75-1.02.55 1.37.2 2.39.1 2.64.64.7 1.03 1.59 1.03 2.68 0 3.84-2.34 4.68-4.57 4.93.36.31.68.92.68 1.85v2.74c0 .27.18.58.69.48A10 10 0 0 0 12 2Z" />
          </svg>
        );
      case "x":
        return <span className="text-[11px] font-black leading-none">X</span>;
      case "instagram":
        return <CameraStoryIcon size={13} />;
      case "youtube":
        return (
          <svg width="13" height="13" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
            <path d="M21.6 7.2a2.7 2.7 0 0 0-1.9-1.9C18 4.8 12 4.8 12 4.8s-6 0-7.7.5a2.7 2.7 0 0 0-1.9 1.9C2 8.9 2 12 2 12s0 3.1.4 4.8a2.7 2.7 0 0 0 1.9 1.9c1.7.5 7.7.5 7.7.5s6 0 7.7-.5a2.7 2.7 0 0 0 1.9-1.9c.4-1.7.4-4.8.4-4.8s0-3.1-.4-4.8ZM10 15.2V8.8l5.5 3.2-5.5 3.2Z" />
          </svg>
        );
      case "spotify":
        return <HeadphonesPartyIcon size={13} />;
      default:
        return <GlobeTranslateIcon size={13} />;
    }
  };

  return (
    <div className="flex flex-wrap gap-1.5">
      {links.map((link, idx) => (
        <a
          key={idx}
          href={link.url}
          target="_blank"
          rel="noopener noreferrer nofollow ugc"
          referrerPolicy="no-referrer"
          className="inline-flex items-center gap-1.5 rounded-full border border-white/15 bg-white/5 px-2.5 py-1 text-xs font-semibold text-ink transition hover:border-accent/50 hover:bg-white/10"
        >
          <span>{iconFor(link.platform)}</span>
          <span className="max-w-[120px] truncate">{link.label}</span>
          <ExternalLink className="h-2.5 w-2.5 text-mist" />
        </a>
      ))}
    </div>
  );
}

/**
 * #26 Profile Vibe Reactions & Mini Guestbook / Doodle Signature!
 */
export function ProfileGuestbookCard({
  profileUserId,
  viewerId,
  initialEntries,
  enabled = true,
}: {
  profileUserId: string;
  viewerId?: string;
  initialEntries?: ProfileGuestbookEntry[];
  enabled?: boolean;
}) {
  const [localEntries, setLocalEntries] = useState<ProfileGuestbookEntry[] | null>(null);
  const entries = localEntries ?? initialEntries ?? [];
  const [message, setMessage] = useState("");
  const [vibe, setVibe] = useState<string>(":nitro_fire:");
  const [drawingMode, setDrawingMode] = useState(false);
  const [doodlePath, setDoodlePath] = useState("");
  const [isDrawing, setIsDrawing] = useState(false);
  const [busy, setBusy] = useState(false);
  const padRef = useRef<SVGSVGElement | null>(null);

  if (!enabled) return null;

  const VIBES = [
    { token: ":nitro_fire:", code: "nitro_fire", label: "Fire" },
    { token: ":tg_heart_pink:", code: "tg_heart_pink", label: "Love" },
    { token: ":tg_crown:", code: "tg_crown", label: "Crown" },
    { token: ":tg_star:", code: "tg_star", label: "Star" },
    { token: ":vibe_notes:", code: "vibe_notes", label: "Music" },
  ] as const;

  const addPoint = (clientX: number, clientY: number, move: boolean) => {
    const svg = padRef.current;
    if (!svg) return;
    const rect = svg.getBoundingClientRect();
    const x = Math.max(0, Math.min(220, Math.round(((clientX - rect.left) / rect.width) * 220)));
    const y = Math.max(0, Math.min(70, Math.round(((clientY - rect.top) / rect.height) * 70)));
    setDoodlePath((prev) =>
      prev.length > 3500 ? prev : `${prev} ${move ? "M" : "L"}${x} ${y}`.trim()
    );
  };

  const submitEntry = async (quickVibe?: string) => {
    if (busy) return;
    setBusy(true);
    try {
      const res = await fetch(`/api/users/${encodeURIComponent(profileUserId)}/guestbook`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          message: quickVibe ? "" : message.trim(),
          vibeEmoji: quickVibe ?? vibe,
          doodleSvg: quickVibe ? null : doodlePath || null,
        }),
      });
      if (res.ok) {
        const data = (await res.json()) as { entry: ProfileGuestbookEntry };
        setLocalEntries((prev) => [data.entry, ...(prev ?? initialEntries ?? [])].slice(0, 16));
        if (!quickVibe) {
          setMessage("");
          setDoodlePath("");
          setDrawingMode(false);
        }
      }
    } finally {
      setBusy(false);
    }
  };

  const removeEntry = async (entryId: string) => {
    const res = await fetch(
      `/api/users/${encodeURIComponent(profileUserId)}/guestbook?entryId=${encodeURIComponent(entryId)}`,
      { method: "DELETE" }
    );
    if (res.ok) {
      setLocalEntries((prev) => (prev ?? initialEntries ?? []).filter((e) => e.id !== entryId));
    }
  };

  return (
    <div className="rounded-xl border border-white/10 bg-black/25 p-3" data-profile-guestbook="">
      <div className="mb-2 flex items-center justify-between">
        <span className="inline-flex items-center gap-1.5 text-[11px] font-bold uppercase tracking-wider text-pink-300">
          <PenComposeIcon size={12} />
          <span>Vibe Check &amp; Guestbook</span>
        </span>
        <div className="flex gap-1">
          {VIBES.map((item) => (
            <button
              key={item.code}
              type="button"
              disabled={busy}
              onClick={() => void submitEntry(item.token)}
              title={`Drop a ${item.label} vibe on this profile`}
              className="flex h-6 w-6 items-center justify-center rounded-full bg-white/5 transition hover:scale-115 hover:bg-white/15"
            >
              <CustomEmojiInline shortcode={item.code} size={15} />
            </button>
          ))}
        </div>
      </div>

      {/* Sign Guestbook Form */}
      <div className="mb-2.5 space-y-1.5">
        <div className="flex gap-1.5">
          <div className="flex items-center gap-0.5 rounded-lg border border-white/10 bg-black/30 p-0.5">
            {VIBES.slice(0, 3).map((item) => (
              <button
                key={item.code}
                type="button"
                onClick={() => setVibe(item.token)}
                title={item.label}
                className={`flex h-6 w-6 items-center justify-center rounded ${
                  vibe === item.token ? "bg-accent/25 ring-1 ring-accent/50" : "opacity-65 hover:opacity-100"
                }`}
              >
                <CustomEmojiInline shortcode={item.code} size={14} />
              </button>
            ))}
          </div>
          <input
            value={message}
            onChange={(e) => setMessage(e.target.value)}
            maxLength={140}
            placeholder="Sign their wall…"
            className="min-w-0 flex-1 rounded-lg border border-white/10 bg-black/30 px-2.5 py-1 text-xs text-ink placeholder:text-mist"
          />
          <button
            type="button"
            onClick={() => setDrawingMode((v) => !v)}
            title="Draw a doodle signature"
            className={`rounded-lg border px-2 py-1 text-xs ${
              drawingMode
                ? "border-pink-400/50 bg-pink-500/20 text-pink-200"
                : "border-white/10 bg-white/5 text-mist hover:text-ink"
            }`}
          >
            <PenTool className="h-3.5 w-3.5" />
          </button>
          <button
            type="button"
            disabled={busy || (!message.trim() && !doodlePath)}
            onClick={() => void submitEntry()}
            className="rounded-lg bg-accent px-2.5 py-1 text-xs font-bold text-white hover:brightness-110 disabled:opacity-40"
          >
            Sign
          </button>
        </div>

        {drawingMode && (
          <div className="rounded-lg border border-dashed border-pink-400/35 bg-black/40 p-1.5">
            <div className="mb-1 flex items-center justify-between text-[10px] text-mist">
              <span>Draw your signature below</span>
              <button
                type="button"
                onClick={() => setDoodlePath("")}
                className="text-pink-300 hover:underline"
              >
                Clear
              </button>
            </div>
            <svg
              ref={padRef}
              viewBox="0 0 220 70"
              onPointerDown={(e) => {
                e.currentTarget.setPointerCapture(e.pointerId);
                setIsDrawing(true);
                addPoint(e.clientX, e.clientY, true);
              }}
              onPointerMove={(e) => {
                if (!isDrawing) return;
                addPoint(e.clientX, e.clientY, false);
              }}
              onPointerUp={() => setIsDrawing(false)}
              className="h-16 w-full cursor-crosshair touch-none rounded bg-white/5"
            >
              {doodlePath && (
                <path
                  d={doodlePath}
                  fill="none"
                  stroke="#f472b6"
                  strokeWidth="2.5"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                />
              )}
            </svg>
          </div>
        )}
      </div>

      {/* Entries */}
      {entries.length === 0 ? (
        <p className="text-[11px] text-mist">No signatures yet — be the first to drop a vibe!</p>
      ) : (
        <div className="max-h-40 space-y-1.5 overflow-y-auto pe-1">
          {entries.map((entry) => (
            <div
              key={entry.id}
              className="flex items-start justify-between gap-2 rounded-lg bg-white/5 px-2.5 py-1.5 text-xs"
            >
              <div className="min-w-0 flex-1">
                <div className="flex items-center gap-1.5">
                  {entry.vibeEmoji && <EmojiStatusBadge emojiStatus={entry.vibeEmoji} size={14} />}
                  <span className="font-semibold text-ink">{entry.authorName}</span>
                </div>
                {entry.message && (
                  <p className="mt-0.5 break-words text-[11px] text-ink/85">{entry.message}</p>
                )}
                {entry.doodleSvg && (
                  <svg viewBox="0 0 220 70" className="mt-1 h-9 w-36 rounded bg-black/25 p-0.5">
                    <path
                      d={entry.doodleSvg}
                      fill="none"
                      stroke="#f472b6"
                      strokeWidth="2.5"
                      strokeLinecap="round"
                      strokeLinejoin="round"
                    />
                  </svg>
                )}
              </div>
              {(viewerId === profileUserId || viewerId === entry.authorId) && (
                <button
                  type="button"
                  onClick={() => void removeEntry(entry.id)}
                  aria-label="Delete guestbook entry"
                  className="rounded p-0.5 text-mist hover:text-rose-400"
                >
                  <Trash2 className="h-3 w-3" />
                </button>
              )}
            </div>
          ))}
        </div>
      )}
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
            role="img"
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
                className="abs-center-x pointer-events-none absolute bottom-full z-40 mb-1.5 w-max max-w-[200px] rounded-lg border border-white/10 bg-popout-dark px-2.5 py-1.5 text-center shadow-xl"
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
                className="h-full w-full object-cover" loading="lazy" decoding="async" />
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

/**
 * Every live activity on a profile, without saying the same thing twice.
 *
 * Each activity used to be its own card, so someone in two matches got two
 * identical boxes stacked up — "PLAYING A GAME · In Match", then "PLAYING A
 * GAME · In Match" again — and the header, the pill and the controller icon
 * were repeated for every extra game. Games now share one card: one header
 * that counts them, one row per match. A single game, and music, look exactly
 * as they did.
 */
export function DiscordActivityList({
  activities,
  max,
  surfaceStyle,
  onOpenGame,
  hostId,
  hostName,
  isSelf,
}: {
  activities: ProfileActivity[];
  /** Cap on rows shown (the compact card passes one; the full profile does not). */
  max?: number;
  surfaceStyle?: React.CSSProperties;
  onOpenGame?: (gameId: string) => void;
  hostId?: string;
  hostName?: string;
  isSelf?: boolean;
}) {
  const t = useT();
  const shown = typeof max === "number" ? activities.slice(0, max) : activities;
  const games = shown.filter((a) => a.type !== "listening");
  const others = shown.filter((a) => a.type === "listening");
  const common = { surfaceStyle, onOpenGame, hostId, hostName, isSelf };

  return (
    <>
      {others.map((act, idx) => (
        <DiscordActivityCard key={`listening-${idx}`} activity={act} {...common} />
      ))}
      {games.length === 1 ? (
        <DiscordActivityCard activity={games[0]} {...common} />
      ) : games.length > 1 ? (
        <div
          className="rounded-xl border p-3"
          style={{
            backgroundColor:
              (surfaceStyle?.background as string | undefined) ??
              surfaceStyle?.backgroundColor ??
              "var(--color-panel-2)",
            borderColor: surfaceStyle?.borderColor ?? "var(--color-line)",
          }}
          data-discord-activity="games"
        >
          <div className="mb-1 flex items-center justify-between gap-2 text-[11px] font-bold uppercase tracking-wider text-indigo-400">
            <span>{t("Playing")}</span>
            <span className="rounded-full bg-indigo-500/15 px-2 py-0.5 text-[10px] font-semibold normal-case text-indigo-300">
              {games.length} {t("matches")}
            </span>
          </div>
          <ul className="divide-y divide-white/[0.06]">
            {games.map((activity, idx) => (
              <li key={activity.gameId ?? idx} className="flex items-center gap-3 py-2 last:pb-0" data-discord-game-row="">
                <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-indigo-500/15 text-indigo-400" aria-hidden="true">
                  <svg width="17" height="17" viewBox="0 0 24 24" fill="currentColor">
                    <path d="M17.5 7H6.5A4.5 4.5 0 0 0 2 11.5c0 2.9 2 5.5 4.3 5.5 1.3 0 2.3-.8 3.2-2h5c.9 1.2 1.9 2 3.2 2 2.3 0 4.3-2.6 4.3-5.5A4.5 4.5 0 0 0 17.5 7z" />
                  </svg>
                </span>
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-[13px] font-semibold text-ink">{activity.title}</span>
                  <span className="block truncate text-[12px] text-mist">
                    {activity.subtitle || t("Live multiplayer match")}
                  </span>
                </span>
                {onOpenGame && activity.gameId ? (
                  <button
                    type="button"
                    onClick={() => onOpenGame(activity.gameId!)}
                    className="shrink-0 rounded-lg bg-indigo-500/20 px-2.5 py-1.5 text-xs font-semibold text-indigo-300 transition-colors hover:bg-indigo-500/30"
                  >
                    {t("View")}
                  </button>
                ) : null}
              </li>
            ))}
          </ul>
        </div>
      ) : null}
    </>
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

/**
 * #24 Anthem 15s chorus start offset (`anthemStartMs`) + #25 1-tap Music Blend button!
 */
export function DiscordMusicShowcase({
  anthemTrack,
  anthemStartMs = 0,
  pinnedPlaylist,
  peerUserId,
  isSelf,
}: {
  anthemTrack?: MusicTrack | null;
  anthemStartMs?: number | null;
  pinnedPlaylist?: ProfilePinnedPlaylist | null;
  peerUserId?: string;
  isSelf?: boolean;
}) {
  const t = useT();
  const [blendScore, setBlendScore] = useState<number | null>(null);
  const [blendTracks, setBlendTracks] = useState<MusicTrack[]>([]);
  const [blending, setBlending] = useState(false);

  if (!anthemTrack && !pinnedPlaylist && isSelf) return null;
  if (!anthemTrack && !pinnedPlaylist && !peerUserId) return null;

  const playAnthemChorus = () => {
    if (!anthemTrack) return;
    const start = anthemStartMs && anthemStartMs > 0 ? anthemStartMs : 0;
    if (start > 0) {
      void play(
        { ...anthemTrack, clipStopAtMs: start + 15_000 },
        start,
        "library"
      );
    } else {
      void playMusicTrack(anthemTrack, "library");
    }
  };

  const runBlend = async () => {
    if (!peerUserId || blending) return;
    setBlending(true);
    try {
      const res = await fetch("/api/music/blend", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ peerId: peerUserId }),
      });
      if (res.ok) {
        const d = (await res.json()) as {
          compatibilityScore?: number;
          score?: number;
          tracks?: MusicTrack[];
        };
        setBlendScore(d.compatibilityScore ?? d.score ?? 84);
        setBlendTracks(d.tracks ?? []);
        if (d.tracks && d.tracks[0]) {
          void playMusicTrack(d.tracks[0], "library");
        }
      }
    } finally {
      setBlending(false);
    }
  };

  return (
    <div className="space-y-2" data-profile-music-showcase="">
      {anthemTrack ? (
        <div className="flex items-center gap-3 rounded-xl border border-white/10 bg-black/25 p-2.5">
          {anthemTrack.artworkUrl ? (
            // eslint-disable-next-line @next/next/no-img-element
            <img
              src={anthemTrack.artworkUrl}
              alt=""
              className="h-10 w-10 shrink-0 rounded-lg object-cover shadow" loading="lazy" decoding="async" />
          ) : (
            <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg bg-emerald-500/20 text-emerald-300">
              ♫
            </div>
          )}
          <div className="min-w-0 flex-1">
            <div className="flex items-center gap-1.5 text-[10px] font-bold uppercase tracking-wider text-emerald-400">
              <span>{t("Profile Anthem")}</span>
              {anthemStartMs && anthemStartMs > 0 ? (
                <span className="rounded bg-emerald-500/15 px-1 text-[9px] text-emerald-300">
                  15s Hook @ {Math.floor(anthemStartMs / 1000)}s
                </span>
              ) : null}
            </div>
            <div className="truncate text-xs font-bold text-ink">
              {anthemTrack.title}
            </div>
            <div className="truncate text-[11px] text-mist">{anthemTrack.artist}</div>
          </div>
          <button
            type="button"
            onClick={playAnthemChorus}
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
              className="h-10 w-10 shrink-0 rounded-lg object-cover shadow" loading="lazy" decoding="async" />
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

      {!isSelf && peerUserId && (
        <div className="flex items-center justify-between rounded-xl border border-fuchsia-500/20 bg-gradient-to-r from-fuchsia-500/10 to-indigo-500/10 px-3 py-2">
          <div className="min-w-0">
            <div className="inline-flex items-center gap-1.5 text-xs font-bold text-ink">
              {blendScore !== null ? (
                <>
                  <SparklePrismIcon size={13} className="text-amber-300" />
                  <span>{blendScore}% Music Taste Match!</span>
                </>
              ) : (
                <>
                  <HeadphonesPartyIcon size={13} className="text-fuchsia-300" />
                  <span>Music Taste Blend</span>
                </>
              )}
            </div>
            <div className="text-[10px] text-mist">
              {blendTracks.length > 0
                ? `${blendTracks.length} shared vibe tracks queued`
                : "Generate a 2-person mixtape from your listening"}
            </div>
          </div>
          <button
            type="button"
            disabled={blending}
            onClick={() => void runBlend()}
            className="inline-flex shrink-0 items-center gap-1 rounded-full bg-fuchsia-500/25 px-3 py-1 text-xs font-bold text-fuchsia-200 hover:bg-fuchsia-500/35"
          >
            <Sparkles className="h-3 w-3" />
            {blending ? "Blending…" : blendScore !== null ? "Play Blend" : "1-Tap Blend"}
          </button>
        </div>
      )}
    </div>
  );
}

export function DiscordGameTrophyCase({
  stats,
  onChallengeGame,
}: {
  stats?: ProfileGameStats;
  onChallengeGame?: (gameKind: string) => void;
}) {
  const t = useT();
  if (!stats || stats.played === 0) return null;
  const topGame = stats.byGame[0];

  return (
    <div className="rounded-xl border border-white/10 bg-black/25 p-3" data-profile-game-trophies="">
      <div className="mb-2 flex items-center justify-between gap-2">
        <span className="inline-flex items-center gap-1.5 text-[11px] font-bold uppercase tracking-wider text-amber-300">
          <TrophyCupIcon size={13} />
          <span>{t("Arena Trophy Case")}</span>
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
        <div className="mt-2.5 flex flex-wrap items-center justify-between gap-1.5">
          <div className="flex flex-wrap gap-1.5">
            {stats.byGame.slice(0, 4).map((g) => (
              <span
                key={g.kind}
                className="rounded-full border border-white/10 bg-white/5 px-2.5 py-0.5 text-[11px] font-semibold"
              >
                {g.title}: {g.wins}W–{g.losses}L
              </span>
            ))}
          </div>
          {topGame && onChallengeGame && (
            <button
              type="button"
              onClick={() => onChallengeGame(topGame.kind)}
              className="inline-flex items-center gap-1 rounded-full bg-amber-500/25 px-2.5 py-1 text-[11px] font-bold text-amber-200 hover:bg-amber-500/35"
            >
              <ArcadePadIcon size={12} />
              <span>Challenge in {topGame.title}</span>
            </button>
          )}
        </div>
      )}
    </div>
  );
}

export { pause as stopAnthemHoverPreview };
