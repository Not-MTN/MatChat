"use client";
import React, { useEffect, useLayoutEffect, useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { toastBad } from "@/lib/ui-toast";
import { useT } from "@/lib/i18n";
import { lastSeenText, userLabel, type ProfileSummary } from "@/lib/chat-format";
import {
  chatKeys,
  sendPayload,
  useCreateChat,
  useUpdateUserNote,
  useUserProfile,
} from "@/lib/chat-queries";
import {
  DEFAULT_POPOUT_SECTIONS,
  PRESENCE_META,
  computeDiscordThemeStyles,
  avatarCutoutRadius,
  computeDisplayNameStyle,
  type PopoutSectionId,
  type PresenceMode,
} from "@/lib/discord-profile";
import { Avatar, type EffectivePresenceBadge } from "@/components/ui/Avatar";
import { VerifiedTick } from "@/components/ui/VerifiedTick";
import { useOfficialCheck } from "@/lib/staff";
import { EmojiStatusBadge } from "@/components/chat/CustomEmoji";
import { pause, play } from "@/lib/player";
import {
  DiscordActivityList,
  DiscordBadgeRow,
  DiscordBanner,
  DiscordMusicShowcase,
  DiscordThoughtBubble,
  FormattedBioBlock,
  ProfileEntranceEffect,
  ProfileExtendedShowcase,
  ProfileLocalTimeBadge,
  SocialLinksRack,
  VoiceIntroPill,
} from "@/components/profile/DiscordProfilePrimitives";

export function resolveBadgePresence(
  profile: Pick<ProfileSummary, "isOnline" | "presenceStatus" | "presence" | "isSelf">
): EffectivePresenceBadge {
  if (profile.isSelf && profile.presenceStatus === "invisible") return "invisible";
  if (!profile.isOnline) return "offline";
  const mode = (profile.presence ?? profile.presenceStatus) as PresenceMode | "offline" | undefined;
  if (mode === "idle" || mode === "dnd") return mode;
  return "online";
}

export function formatPresenceLabel(
  profile: Pick<ProfileSummary, "isOnline" | "presenceStatus" | "presence" | "lastSeen" | "isSelf">,
  t: (s: string) => string
): string {
  if (profile.isSelf && profile.presenceStatus === "invisible") {
    return t("Invisible");
  }
  if (profile.isOnline) {
    const mode = (profile.presence ?? profile.presenceStatus ?? "online") as PresenceMode;
    return t(PRESENCE_META[mode]?.label ?? "Online");
  }
  if (profile.lastSeen) return lastSeenText(profile.lastSeen) ?? t("Offline");
  return t("Offline");
}

/**
 * Reusable Discord popout profile card body. Used both in the floating popout
 * overlay when clicking an avatar/username and in EditProfileModal's live preview.
 */
export function DiscordProfileCardView({
  profile,
  preview = false,
  onViewFullProfile,
  onEditProfile,
  onClose,
}: {
  profile: ProfileSummary;
  preview?: boolean;
  onViewFullProfile?: () => void;
  onEditProfile?: () => void;
  onClose?: () => void;
}) {
  const t = useT();
  const isOfficial = useOfficialCheck();
  const official = isOfficial(profile.id);
  const queryClient = useQueryClient();
  const createChat = useCreateChat();
  const updateNote = useUpdateUserNote();

  const [quickMsg, setQuickMsg] = useState("");
  const [sendingMsg, setSendingMsg] = useState(false);
  const [anthemMuted, setAnthemMuted] = useState(false);
  const [anthemPreviewActive, setAnthemPreviewActive] = useState(false);
  const [noteDraft, setNoteDraft] = useState(profile.viewerNote ?? "");
  const [prevServerNote, setPrevServerNote] = useState(profile.viewerNote ?? "");
  if ((profile.viewerNote ?? "") !== prevServerNote) {
    setPrevServerNote(profile.viewerNote ?? "");
    setNoteDraft(profile.viewerNote ?? "");
  }

  const style = profile.profileStyle ?? null;
  const gp = profile.groupProfile ?? null;

  const theme = computeDiscordThemeStyles({
    themePrimary: profile.themePrimary,
    themeAccent: profile.themeAccent,
    bannerColor: profile.bannerColor,
    seed: profile.id,
    style,
  });

  const baseName = userLabel(profile);
  const name = gp?.nickname?.trim() || baseName;
  const effectiveImage = gp?.avatarUrl || profile.image;
  const effectiveBanner = gp?.bannerUrl || profile.bannerImage;
  const effectiveBio = gp?.bio ?? profile.bio;

  const badgePresence = resolveBadgePresence(profile);
  const presenceStr = formatPresenceLabel(profile, t);
  const cutout = theme.hasCustomTheme ? "#16171d" : "var(--color-panel)";

  // #9 Anthem preview on hover (15s snippet from anthemStartMs)
  const handleHoverEnter = () => {
    if (preview || anthemMuted || !style?.anthemHoverPreview || !profile.anthemTrack) return;
    const start = style.anthemStartMs ?? 0;
    setAnthemPreviewActive(true);
    void play(
      { ...profile.anthemTrack, clipStopAtMs: start + 15_000 },
      start,
      "library"
    );
  };

  const handleHoverLeave = () => {
    if (anthemPreviewActive) {
      setAnthemPreviewActive(false);
      pause();
    }
  };

  const saveNoteIfChanged = () => {
    if (preview || profile.isSelf) return;
    if (noteDraft.trim() === (profile.viewerNote ?? "").trim()) return;
    updateNote.mutate({ userId: profile.id, note: noteDraft });
  };

  const handleQuickMessage = async (e: React.FormEvent) => {
    e.preventDefault();
    const content = quickMsg.trim();
    if (!content || sendingMsg || preview || profile.isSelf || profile.blocked) return;
    setSendingMsg(true);
    try {
      const { id: chatId } = await createChat.mutateAsync(profile.id);
      const res = await fetch("/api/messages", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(sendPayload(chatId, content)),
      });
      if (!res.ok) {
        const err = (await res.json().catch(() => null)) as { error?: string } | null;
        throw new Error(err?.error || "Couldn't send message");
      }
      setQuickMsg("");
      await queryClient.invalidateQueries({ queryKey: chatKeys.chats });
      await queryClient.invalidateQueries({ queryKey: chatKeys.messages(chatId) });
      window.dispatchEvent(new CustomEvent("matchat:open-chat", { detail: { chatId } }));
      onClose?.();
    } catch (err) {
      toastBad((err as Error)?.message || "Couldn't send message");
    } finally {
      setSendingMsg(false);
    }
  };

  const openGame = (gameId: string) => {
    if (preview) return;
    window.dispatchEvent(new CustomEvent("matchat:open-game", { detail: { gameId } }));
    onClose?.();
  };

  // #6 Reorder or hide popout sections
  const orderedSections: PopoutSectionId[] = (() => {
    const base =
      style?.sectionOrder && style.sectionOrder.length > 0
        ? style.sectionOrder
        : [...DEFAULT_POPOUT_SECTIONS];
    for (const s of DEFAULT_POPOUT_SECTIONS) {
      if (!base.includes(s)) base.push(s);
    }
    const hidden = new Set(style?.hiddenSections ?? []);
    return base.filter((s) => !hidden.has(s));
  })();

  const renderSection = (sec: PopoutSectionId) => {
    switch (sec) {
      case "bio":
        return effectiveBio ? (
          <div key="bio" className="border-t border-white/10 pt-2.5">
            <div className="mb-1 text-[10px] font-bold uppercase tracking-wider opacity-70">
              {t("About Me")}
            </div>
            <div className="line-clamp-5">
              <FormattedBioBlock bio={effectiveBio} />
            </div>
            {style?.socialLinks && style.socialLinks.length > 0 && (
              <div className="mt-2">
                <SocialLinksRack style={style} />
              </div>
            )}
          </div>
        ) : style?.socialLinks && style.socialLinks.length > 0 ? (
          <div key="bio" className="border-t border-white/10 pt-2.5">
            <SocialLinksRack style={style} />
          </div>
        ) : null;

      case "showcase":
        return style &&
          ((style.showcase?.length ?? 0) > 0 ||
            (style.storyHighlights?.length ?? 0) > 0 ||
            style.lyricQuote) ? (
          <div key="showcase" className="border-t border-white/10 pt-2.5">
            <ProfileExtendedShowcase style={style} anthemTrack={profile.anthemTrack} />
          </div>
        ) : null;

      case "activity":
        return profile.activities && profile.activities.length > 0 ? (
          <div key="activity" className="space-y-2 border-t border-white/10 pt-2.5">
            <DiscordActivityList
              activities={profile.activities}
              max={3}
              hostId={profile.id}
              hostName={name}
              isSelf={profile.isSelf}
              surfaceStyle={theme.hasCustomTheme ? theme.innerPanelStyle : undefined}
              onOpenGame={preview ? undefined : openGame}
            />
          </div>
        ) : null;

      case "music":
        return profile.anthemTrack || profile.pinnedPlaylist ? (
          <div key="music" className="border-t border-white/10 pt-2.5">
            <DiscordMusicShowcase
              anthemTrack={profile.anthemTrack}
              anthemStartMs={style?.anthemStartMs}
              pinnedPlaylist={profile.pinnedPlaylist}
              peerUserId={preview ? undefined : profile.id}
              isSelf={profile.isSelf}
            />
          </div>
        ) : null;

      case "trophies":
        return null; // Full trophy grid lives in Full Profile unless user has gameStats summary

      case "mutuals":
        return (
          <div
            key="mutuals"
            className="flex items-center justify-between gap-2 border-t border-white/10 pt-2.5 text-[11px]"
          >
            <div>
              <div className="text-[10px] font-bold uppercase tracking-wider opacity-70">
                {t("Member Since")}
              </div>
              <div className="mt-0.5 opacity-90">
                {new Date(profile.createdAt).toLocaleDateString(undefined, {
                  month: "short",
                  day: "numeric",
                  year: "numeric",
                })}
              </div>
            </div>
            {!profile.isSelf && (profile.mutualGroupsCount || profile.mutualContactsCount) ? (
              <button
                type="button"
                onClick={onViewFullProfile}
                className="rounded-lg bg-white/10 px-2 py-1 text-[11px] font-medium transition-colors hover:bg-white/15"
              >
                {(profile.mutualGroupsCount ?? 0) > 0
                  ? `${profile.mutualGroupsCount} ${t("Mutual Groups")}`
                  : `${profile.mutualContactsCount} ${t("Mutual Contacts")}`}
              </button>
            ) : null}
          </div>
        );

      default:
        return null;
    }
  };

  return (
    <div
      data-discord-popout=""
      role="presentation"
      onMouseEnter={handleHoverEnter}
      onMouseLeave={handleHoverLeave}
      data-card-frame={style?.cardFrame && style.cardFrame !== "none" ? style.cardFrame : undefined}
      className={`relative w-full max-w-[340px] shadow-2xl ${
        theme.hasCustomTheme ? "text-[#f2f3f5]" : "border border-line/70 bg-panel text-ink"
      } ${theme.frame?.className ?? ""}`}
      style={{
        borderRadius: theme.outerFrameStyle.borderRadius,
        ...(theme.hasCustomTheme ? theme.outerFrameStyle : {}),
        ...(theme.frame?.style ?? {}),
      }}
    >
      <ProfileEntranceEffect effect={style?.profileEffect} />
      <div
        className="overflow-hidden"
        style={
          theme.hasCustomTheme
            ? theme.cardSurfaceStyle
            : {
                backgroundColor: "var(--color-panel)",
                borderRadius: theme.cardSurfaceStyle.borderRadius,
              }
        }
      >
        {/* Banner + quick top-right actions */}
        <DiscordBanner
          bannerImage={effectiveBanner}
          bannerColor={profile.bannerColor}
          themePrimary={profile.themePrimary}
          themeAccent={profile.themeAccent}
          bannerPattern={style?.bannerPattern}
          bannerGradientPreset={style?.bannerGradientPreset}
          bannerMotion={style?.bannerMotion}
          cardBlend={Boolean(style?.cardBlend)}
          anthemPreviewActive={anthemPreviewActive}
          anthemMuted={anthemMuted}
          onToggleAnthemMute={
            style?.anthemHoverPreview && profile.anthemTrack
              ? () => {
                  const nextMuted = !anthemMuted;
                  setAnthemMuted(nextMuted);
                  if (nextMuted) pause();
                }
              : undefined
          }
          heightClass="h-[104px]"
        >
          {!preview && (
            <div className="absolute end-2.5 top-2.5 flex items-center gap-1.5">
              {profile.isSelf && onEditProfile ? (
                <button
                  type="button"
                  onClick={onEditProfile}
                  title={t("Edit Profile")}
                  aria-label={t("Edit Profile")}
                  className="flex h-7 w-7 items-center justify-center rounded-full bg-black/50 text-white/90 backdrop-blur-sm transition-colors hover:bg-black/70"
                >
                  <PencilMini />
                </button>
              ) : null}
              {onViewFullProfile ? (
                <button
                  type="button"
                  onClick={onViewFullProfile}
                  title={t("View Full Profile")}
                  aria-label={t("View Full Profile")}
                  className="flex items-center gap-1 rounded-full bg-black/50 px-2.5 py-1 text-[11px] font-semibold text-white/95 backdrop-blur-sm transition-colors hover:bg-black/70"
                >
                  <span>{t("Full Profile")}</span>
                  <ExpandMini />
                </button>
              ) : null}
            </div>
          )}
        </DiscordBanner>

        {/* Overlapping Avatar + Thought Bubble + Badges */}
        <div className="px-4 pb-4">
          <div className="flex items-end justify-between gap-2">
            <div className="-mt-11 flex min-w-0 items-end gap-2">
              <div
                className="shrink-0 p-[5px]"
                style={{
                  backgroundColor: cutout,
                  borderRadius: avatarCutoutRadius(style?.avatarShape),
                }}
              >
                <div className="flex" data-popout-avatar="">
                  <Avatar
                    label={name}
                    src={effectiveImage}
                    size={76}
                    online={profile.isOnline}
                    presence={badgePresence}
                    showOfflinePresence
                    decoration={profile.avatarDecoration}
                    shape={style?.avatarShape}
                    animateDecoration={style?.animateDecoration !== false}
                    cutoutColor={cutout}
                  />
                </div>
              </div>
              {(profile.status || profile.statusEmoji) && (
                <div className="mb-1 min-w-0">
                  <DiscordThoughtBubble
                    status={profile.status}
                    emoji={profile.statusEmoji}
                    expiresAt={profile.statusExpiresAt}
                    statusColor={style?.statusColor}
                    bubbleStyle={style?.statusBubbleStyle}
                    surfaceStyle={theme.hasCustomTheme ? theme.innerPanelStyle : undefined}
                    compact
                  />
                </div>
              )}
            </div>
          </div>

          {profile.badges && profile.badges.length > 0 ? (
            <div className="mt-2 flex justify-end">
              <DiscordBadgeRow
                badges={profile.badges}
                surfaceStyle={theme.hasCustomTheme ? theme.innerPanelStyle : undefined}
              />
            </div>
          ) : null}

          {/* Inner Identity & Details Surface */}
          <div
            className={`mt-2.5 space-y-3 rounded-xl border p-3 ${
              theme.hasCustomTheme ? "" : "border-line/70 bg-panel-2/90"
            }`}
            style={theme.hasCustomTheme ? theme.innerPanelStyle : undefined}
          >
            {/* Name, Emoji Status, Voice Intro, handle, pronouns, presence, local time */}
            <div>
              <div className="flex flex-wrap items-center gap-1.5">
                <h3
                  style={computeDisplayNameStyle(style, undefined, { animated: true })}
                  className="max-w-[215px] truncate text-[16px] font-bold leading-tight"
                >
                  {name}
                </h3>
                <EmojiStatusBadge emojiStatus={profile.emojiStatus} size={16} />
                {official ? <VerifiedTick size={16} className="text-accent" /> : null}
                <VoiceIntroPill
                  voiceIntroUrl={style?.voiceIntroUrl}
                  label={style?.voiceIntroLabel}
                  fallbackSpeakName={name}
                />
              </div>
              {gp?.nickname && (
                <div className="mt-0.5 inline-flex items-center gap-1 rounded bg-accent/15 px-1.5 py-0.5 text-[10px] font-semibold text-accent">
                  Group Profile · {baseName}
                </div>
              )}
              {/* One short line of their own, directly under the name. */}
              {style?.tagline ? (
                <p className="mt-1 break-words text-[13px] leading-snug opacity-90" data-profile-tagline="">
                  {style.tagline}
                </p>
              ) : null}
              <div className="mt-0.5 flex flex-wrap items-center gap-1.5 text-[12px] opacity-80">
                <span className="font-medium">@{profile.username}</span>
                {profile.pronouns ? (
                  <>
                    <span>•</span>
                    <span>{profile.pronouns}</span>
                  </>
                ) : null}
              </div>
              <div className="mt-1 text-[11px] opacity-70">{presenceStr}</div>
              <ProfileLocalTimeBadge
                showLocalTime={style?.showLocalTime}
                timeZone={style?.timeZone}
                quietHoursActive={profile.quietHoursActive}
              />
            </div>

            {orderedSections.map(renderSection)}

            {/* Private Note */}
            {!profile.isSelf && !preview && (
              <div className="border-t border-white/10 pt-2.5">
                <div className="mb-1 text-[10px] font-bold uppercase tracking-wider opacity-70">
                  {t("Note")}{" "}
                  <span className="font-normal lowercase opacity-65">
                    ({t("only visible to you")})
                  </span>
                </div>
                <input
                  type="text"
                  value={noteDraft}
                  onChange={(e) => setNoteDraft(e.target.value.slice(0, 256))}
                  onBlur={saveNoteIfChanged}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") {
                      e.currentTarget.blur();
                    }
                  }}
                  placeholder={t("Click to add a note")}
                  className="w-full rounded-lg bg-black/20 px-2.5 py-1.5 text-[12px] placeholder:opacity-50 focus:outline-none focus:ring-1 focus:ring-white/30"
                />
              </div>
            )}

            {/* Quick Message @user input */}
            {!profile.isSelf && !profile.blocked && (
              <form onSubmit={handleQuickMessage} className="pt-1">
                <input
                  type="text"
                  value={quickMsg}
                  onChange={(e) => setQuickMsg(e.target.value)}
                  disabled={preview || sendingMsg}
                  placeholder={`${t("Message")} @${profile.username}`}
                  className="w-full rounded-xl border border-white/15 bg-black/25 px-3 py-2 text-[13px] placeholder:opacity-60 focus:border-accent focus:outline-none"
                />
              </form>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}

/**
 * Floating anchored popout wrapper that loads the target user's profile and
 * positions itself smartly beside the clicked avatar/username.
 */
export function DiscordProfilePopoutOverlay({
  userId,
  chatId,
  anchorRect,
  avatarRect,
  onClose,
  onViewFullProfile,
  onEditProfile,
}: {
  userId: string | null;
  chatId?: string | null;
  anchorRect: DOMRect | null;
  /** Where the tapped picture is, when the tap was on (or on a row holding) an avatar. */
  avatarRect?: DOMRect | null;
  onClose: () => void;
  onViewFullProfile: (userId: string) => void;
  onEditProfile: () => void;
}) {
  const t = useT();
  const { data: profile, isLoading, isError } = useUserProfile(userId, chatId);
  const cardRef = useRef<HTMLDivElement>(null);
  /*
   * The card's real height. Placement used to assume every card was 510px
   * tall; a profile with a bio, an activity and a showcase is nearer 750. The
   * card was then anchored where the estimate fitted and its lower third ran
   * off the bottom of the window — over the message box, with the last
   * sections unreachable. Measuring it lets the card slide up until all of it
   * is on screen (and it scrolls inside itself when the window is shorter
   * than the card).
   */
  const [cardHeight, setCardHeight] = useState(0);
  useLayoutEffect(() => {
    const el = cardRef.current;
    if (!userId || !el) return;
    // offsetHeight, not getBoundingClientRect: the card scales up as it
    // appears, and a rect taken mid-animation is a few percent short.
    const measure = () => setCardHeight(el.offsetHeight);
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, [userId, profile, isLoading]);

  /*
   * The tapped picture travels to its place on the card.
   *
   * When the card is opened from an avatar, a copy of that avatar starts where
   * the tap was and grows into the card's own avatar while the card fades in,
   * so the eye is carried from the row to the profile. The copy lives outside
   * the card (which clips and scrolls) and is removed the moment it lands. It
   * is skipped on phone layouts, when the tap was on a bare name with no
   * picture beside it, and under reduced motion.
   */
  const [flight, setFlight] = useState<AvatarFlight | null>(null);
  const flownFor = useRef<string | null>(null);
  const openedAt = useRef(0);
  const ghostRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    openedAt.current = userId ? performance.now() : 0;
    if (!userId) flownFor.current = null;
  }, [userId]);

  useEffect(() => {
    if (!userId || !profile || !avatarRect || flownFor.current === userId) return;
    const raf = requestAnimationFrame(() => {
      flownFor.current = userId;
      // The journey only makes sense as part of the tap. If the profile took
      // a while to arrive, the card is already standing there; an avatar
      // setting off now would be a second, unexplained movement.
      if (performance.now() - openedAt.current > AVATAR_FLIGHT_GRACE_MS) return;
      const next = planAvatarFlight(cardRef.current, avatarRect);
      if (next) setFlight({ ...next, userId });
    });
    return () => cancelAnimationFrame(raf);
  }, [userId, profile, avatarRect]);

  useLayoutEffect(() => {
    const ghost = ghostRef.current;
    if (!flight || !ghost) return;
    const target = cardRef.current?.querySelector<HTMLElement>("[data-popout-avatar]") ?? null;
    if (target) target.style.visibility = "hidden";
    const anim = ghost.animate(
      [
        { transform: `translate(${flight.dx}px, ${flight.dy}px) scale(${flight.scale})` },
        { transform: "translate(0px, 0px) scale(1)" },
      ],
      { duration: AVATAR_FLIGHT_MS, easing: "cubic-bezier(0.22, 1, 0.36, 1)" }
    );
    const land = () => {
      if (target) target.style.visibility = "";
      setFlight(null);
    };
    anim.onfinish = land;
    return () => {
      anim.onfinish = null;
      anim.cancel();
      if (target) target.style.visibility = "";
    };
  }, [flight]);

  useEffect(() => {
    if (!userId) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [userId, onClose]);

  if (!userId) return null;

  const CARD_W = 340;
  const CARD_H = 510;
  const vw = typeof window !== "undefined" ? window.innerWidth : 1024;
  const vh = typeof window !== "undefined" ? window.innerHeight : 768;
  const mobile = vw < 640 || !anchorRect;

  let posStyle: React.CSSProperties = {};
  if (!mobile && anchorRect) {
    let left = anchorRect.right + 12;
    if (left + CARD_W > vw - 16) {
      left = Math.max(16, anchorRect.left - CARD_W - 12);
    }
    // Until the first measurement the estimate stands in; after it, the card
    // is never placed lower than where its whole height still fits.
    const height = Math.min(cardHeight || CARD_H, vh - 32);
    const top = Math.max(16, Math.min(anchorRect.top - 16, vh - height - 16));
    posStyle = { position: "fixed", left, top, width: CARD_W };
  }

  return (
    <div
      className={`fixed inset-0 z-50 ${
        mobile ? "flex items-center justify-center bg-black/45 p-4 backdrop-blur-[2px]" : ""
      }`}
      onClick={onClose}
      role="presentation"
    >
      <div
        ref={cardRef}
        style={posStyle}
        onClick={(e) => e.stopPropagation()}
        onKeyDown={(e) => e.stopPropagation()}
        className="modal-in max-h-[calc(100dvh-32px)] max-w-[calc(100vw-24px)] overflow-y-auto rounded-2xl"
        role="dialog"
        aria-label={t("User Profile Popout")}
      >
        {isLoading && !profile ? (
          <div className="flex w-[320px] items-center justify-center rounded-2xl border border-line bg-panel p-10 text-sm text-mist shadow-2xl">
            {t("Loading…")}
          </div>
        ) : isError || !profile ? (
          <div className="w-[320px] rounded-2xl border border-line bg-panel p-6 text-center text-sm text-fog shadow-2xl">
            {t("Couldn't load this profile.")}
          </div>
        ) : (
          <DiscordProfileCardView
            profile={profile}
            onClose={onClose}
            onEditProfile={() => {
              onClose();
              onEditProfile();
            }}
            onViewFullProfile={() => {
              const target = profile.id;
              onClose();
              onViewFullProfile(target);
            }}
          />
        )}
      </div>
      {flight && flight.userId === userId && profile ? (
        <div
          ref={ghostRef}
          aria-hidden="true"
          data-avatar-flight=""
          className="pointer-events-none fixed z-[60]"
          style={{
            left: flight.left,
            top: flight.top,
            width: flight.size,
            height: flight.size,
            transformOrigin: "0 0",
          }}
        >
          <Avatar
            label={profile.groupProfile?.nickname?.trim() || userLabel(profile)}
            src={profile.groupProfile?.avatarUrl || profile.image}
            size={flight.size}
            shape={profile.profileStyle?.avatarShape}
          />
        </div>
      ) : null}
    </div>
  );
}

/** How long the tapped avatar takes to reach the card: the card's own entrance time. */
const AVATAR_FLIGHT_MS = 300;
/** The profile has to be on screen this soon after the tap for the avatar to fly. */
const AVATAR_FLIGHT_GRACE_MS = 450;

type AvatarFlight = {
  userId: string;
  /** Where the card's avatar rests, in viewport pixels. */
  left: number;
  top: number;
  size: number;
  /** The tapped avatar, as an offset and scale from that resting place. */
  dx: number;
  dy: number;
  scale: number;
};

/**
 * Work out the journey from the tapped avatar to the card's avatar, or `null`
 * when there should not be one.
 *
 * The resting place is read from layout offsets, not from a bounding box: the
 * card is mid-entrance (it scales and slides as it appears), and a box taken
 * then would aim a few pixels short of where the avatar ends up.
 */
export function planAvatarFlight(
  card: HTMLElement | null,
  anchor: Pick<DOMRect, "left" | "top" | "width" | "height"> | null
): Omit<AvatarFlight, "userId"> | null {
  if (!card || !anchor || typeof window === "undefined") return null;
  if (window.innerWidth < 640) return null;
  // Only a picture can turn into the picture: a tapped name is not square.
  const square =
    Math.abs(anchor.width - anchor.height) <= 4 && anchor.width >= 20 && anchor.width <= 128;
  if (!square) return null;
  if (window.matchMedia?.("(prefers-reduced-motion: reduce)").matches) return null;

  const target = card.querySelector<HTMLElement>("[data-popout-avatar]");
  if (!target) return null;
  let x = 0;
  let y = 0;
  let el: HTMLElement | null = target;
  while (el && el !== card) {
    x += el.offsetLeft;
    y += el.offsetTop;
    el = el.offsetParent as HTMLElement | null;
  }
  if (el !== card) return null;
  const size = target.offsetWidth;
  if (size <= 0) return null;
  const left = card.offsetLeft + x;
  const top = card.offsetTop + y - card.scrollTop;
  return {
    left,
    top,
    size,
    dx: anchor.left - left,
    dy: anchor.top - top,
    scale: anchor.width / size,
  };
}

function PencilMini() {
  return (
    <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">
      <path d="M17 3a2.85 2.83 0 1 1 4 4L7.5 20.5 2 22l1.5-5.5Z" />
    </svg>
  );
}

function ExpandMini() {
  return (
    <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">
      <path d="M15 3h6v6M9 21H3v-6M21 3l-7 7M3 21l7-7" />
    </svg>
  );
}
