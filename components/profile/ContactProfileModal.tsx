"use client";
import { Trans as PersianText, useFormat, useT as usePersianText, useT as useUiText } from "@/lib/i18n";
import React, { useRef, useState } from "react";
import { ReportForm } from "@/components/chat/ReportForm";
import { toastBad, toastInfo, toastOk } from "@/lib/ui-toast";
import {
  useAddContact,
  useContacts,
  useCreateChat,
  useRemoveContact,
  useSetBlocked,
  useUpdateUserNote,
  useUserMutuals,
  useUserProfile,
} from "@/lib/chat-queries";
import { userLabel } from "@/lib/chat-format";
import {
  computeDiscordThemeStyles,
  avatarCutoutRadius,
  computeDisplayNameStyle,
} from "@/lib/discord-profile";
import { hasCopyableLook, lookFromProfile } from "@/lib/profile-looks";
import { useWearLook } from "@/components/profile/use-wear-look";
import { ProfileAchievements } from "@/components/profile/ProfileAchievements";
import { Avatar } from "@/components/ui/Avatar";
import { Modal } from "@/components/ui/Modal";
import { VerifiedTick } from "@/components/ui/VerifiedTick";
import { useOfficialCheck } from "@/lib/staff";
import { EmojiStatusBadge } from "@/components/chat/CustomEmoji";
import { useHeroFlight, type HeroFrom } from "@/components/motion/hero";
import {
  DiscordActivityList,
  DiscordBadgeRow,
  DiscordBanner,
  DiscordGameTrophyCase,
  DiscordMusicShowcase,
  DiscordThoughtBubble,
  FormattedBioBlock,
  ProfileEntranceEffect,
  ProfileExtendedShowcase,
  ProfileGuestbookCard,
  ProfileLocalTimeBadge,
  SocialLinksRack,
  VoiceIntroPill,
} from "@/components/profile/DiscordProfilePrimitives";
import {
  formatPresenceLabel,
  resolveBadgePresence,
} from "@/components/profile/DiscordProfilePopout";

type ProfileTab = "about" | "activity" | "groups" | "contacts";

/**
 * Full Discord-style profile modal — custom banner, 2-color Nitro theme frame,
 * overlapping decorated avatar with custom status thought bubble, earned badges,
 * quick DM / Contact / Secret Chat / Block / Report controls, and four tabs:
 * About Me (with private User Note), Activity, Mutual Groups, and Mutual Contacts.
 */
export function ContactProfileModal({
  open,
  onClose,
  userId,
  onOpenChannel,
  onStartSecretChat,
  onSelectUser,
  onEditSelfProfile,
  heroFrom = null,
}: {
  open: boolean;
  onClose: () => void;
  userId: string | null;
  onOpenChannel?: (chatId: string) => void;
  /** Start (or resume) an end-to-end encrypted chat with this person. */
  onStartSecretChat?: (userId: string) => void;
  /** Switch the open modal to another user (e.g. from Mutual Contacts). */
  onSelectUser?: (userId: string) => void;
  /** Open EditProfileModal when viewing your own full profile. */
  onEditSelfProfile?: () => void;
  /** The tapped avatar's rect — the hero grows out of it (7.3). */
  heroFrom?: HeroFrom | null;
}) {
  const localizedUi = useUiText();
  const fmt = useFormat();
  const translateStaticLabel = usePersianText();
  // The open transition: the hero avatar grows out of the tapped avatar (7.3).
  const heroAvatarRef = useRef<HTMLDivElement>(null);
  useHeroFlight(heroAvatarRef, heroFrom, open && !!userId);
  const [activeTab, setActiveTab] = useState<ProfileTab>("about");
  const [moreMenuOpen, setMoreMenuOpen] = useState(false);
  const [reporting, setReporting] = useState(false);

  // Reset tab & menus when switching to a different user
  const [prevUserId, setPrevUserId] = useState<string | null>(userId);
  if (userId !== prevUserId) {
    setPrevUserId(userId);
    setActiveTab("about");
    setMoreMenuOpen(false);
    setReporting(false);
  }

  const { data: profile, isLoading, isError } = useUserProfile(userId);
  const { data: mutuals, isLoading: mutualsLoading } = useUserMutuals(
    userId,
    open && !!userId && !profile?.isSelf && (activeTab === "groups" || activeTab === "contacts")
  );
  const { data: contacts } = useContacts();
  const addContact = useAddContact();
  const removeContact = useRemoveContact();
  const setBlocked = useSetBlocked();
  const createChat = useCreateChat();
  const updateNote = useUpdateUserNote();

  const [noteDraft, setNoteDraft] = useState("");
  const [noteSavedTick, setNoteSavedTick] = useState(false);
  const [syncedNoteSource, setSyncedNoteSource] = useState<string | undefined>(undefined);
  const serverNoteKey = profile ? `${profile.id}:${profile.viewerNote ?? ""}` : undefined;
  if (serverNoteKey !== syncedNoteSource && profile) {
    setSyncedNoteSource(serverNoteKey);
    setNoteDraft(profile.viewerNote ?? "");
  }

  const isOfficial = useOfficialCheck();
  const official = isOfficial(userId);
  const name = profile ? userLabel(profile) : localizedUi("Loading…");
  const isSaved = !!userId && !!contacts?.some((c) => c.userId === userId);
  const toggling = addContact.isPending || removeContact.isPending;

  const pStyle = profile?.profileStyle ?? null;
  const theme = computeDiscordThemeStyles({
    themePrimary: profile?.themePrimary,
    themeAccent: profile?.themeAccent,
    bannerColor: profile?.bannerColor,
    seed: profile?.id,
    style: pStyle,
  });
  const cutout = theme.hasCustomTheme ? "#16171d" : "var(--color-panel)";
  const wearLook = useWearLook();
  const canCopyLook = Boolean(profile && !profile.isSelf && !profile.blockedBy && hasCopyableLook(profile));

  const toggleSaved = () => {
    if (!userId) return;
    if (isSaved) {
      removeContact.mutate(userId, {
        onSuccess: () => toastOk("Removed from contacts"),
        onError: (err) => toastInfo((err as Error)?.message || "Couldn't remove this contact"),
      });
    } else {
      addContact.mutate(userId, {
        onSuccess: () => toastOk("Added to contacts"),
        onError: (err) => toastInfo((err as Error)?.message || "Couldn't add this contact"),
      });
    }
  };

  const handleOpenDm = () => {
    if (!userId || profile?.blocked) return;
    createChat.mutate(userId, {
      onSuccess: ({ id }) => {
        window.dispatchEvent(new CustomEvent("matchat:open-chat", { detail: { chatId: id } }));
        onClose();
      },
      onError: (err) => toastBad((err as Error)?.message || "Couldn't open chat"),
    });
  };

  const handleNoteBlur = () => {
    if (!userId || !profile || profile.isSelf) return;
    if (noteDraft.trim() === (profile.viewerNote ?? "").trim()) return;
    updateNote.mutate(
      { userId, note: noteDraft },
      {
        onSuccess: () => {
          setNoteSavedTick(true);
          window.setTimeout(() => setNoteSavedTick(false), 1800);
        },
      }
    );
  };

  const handleClose = () => {
    setReporting(false);
    setMoreMenuOpen(false);
    onClose();
  };

  const activityCount = profile?.activities?.length ?? 0;
  const mutualGroupsCount = profile?.mutualGroupsCount ?? mutuals?.mutualGroups.length ?? 0;
  const mutualContactsCount = profile?.mutualContactsCount ?? mutuals?.mutualContacts.length ?? 0;

  return (
    <Modal open={open && !!userId} onClose={handleClose} size="lg">
      <div
        data-discord-full-modal=""
        data-card-frame={pStyle?.cardFrame && pStyle.cardFrame !== "none" ? pStyle.cardFrame : undefined}
        className={`relative rounded-2xl ${theme.hasCustomTheme ? "text-custom-ink" : "text-ink"} ${
          theme.frame?.className ?? ""
        }`}
        style={{
          borderRadius: theme.outerFrameStyle.borderRadius,
          ...(theme.hasCustomTheme ? theme.outerFrameStyle : {}),
          ...(theme.frame?.style ?? {}),
        }}
      >
        <ProfileEntranceEffect effect={pStyle?.profileEffect} />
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
          {/* Banner + Top Controls */}
          <DiscordBanner
            bannerImage={profile?.bannerImage}
            bannerColor={profile?.bannerColor}
            themePrimary={profile?.themePrimary}
            themeAccent={profile?.themeAccent}
            bannerPattern={pStyle?.bannerPattern}
            bannerGradientPreset={pStyle?.bannerGradientPreset}
            bannerMotion={pStyle?.bannerMotion}
            cardBlend={Boolean(pStyle?.cardBlend)}
            heightClass="h-36 sm:h-40"
          >
            <div className="absolute end-3 top-3 flex items-center gap-2">
              {profile && !profile.isSelf && (
                <div className="relative">
                  <button
                    type="button"
                    onClick={() => setMoreMenuOpen((v) => !v)}
                    aria-label={translateStaticLabel("More actions")}
                    className="flex h-9 w-9 items-center justify-center rounded-full bg-black/50 text-white/90 backdrop-blur-sm transition-colors hover:bg-black/70"
                  >
                    <DotsHorizontal />
                  </button>
                  {moreMenuOpen && (
                    <div className="absolute end-0 top-11 z-40 w-48 overflow-hidden rounded-xl border border-white/15 bg-popout-dark p-1 text-white shadow-2xl">
                      {canCopyLook && (
                        <button
                          type="button"
                          data-use-look=""
                          onClick={() => {
                            setMoreMenuOpen(false);
                            wearLook.wear(lookFromProfile(profile), `${localizedUi("Now wearing the look of")} ${name}`);
                          }}
                          disabled={!wearLook.ready || wearLook.pending}
                          className="flex w-full items-center gap-2 rounded-lg px-3 py-2 text-start text-xs font-semibold text-white/90 transition-colors hover:bg-white/10 disabled:opacity-50"
                        >
                          {localizedUi("Use this look")}
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={() => {
                          if (!userId) return;
                          setMoreMenuOpen(false);
                          const blocking = !profile.blocked;
                          setBlocked.mutate(
                            { userId, blocked: blocking },
                            {
                              onSuccess: () =>
                                toastOk(blocking ? "Blocked" : "Unblocked"),
                              onError: (err) =>
                                toastBad((err as Error)?.message || "Couldn't update block"),
                            }
                          );
                        }}
                        disabled={setBlocked.isPending}
                        className="flex w-full items-center gap-2 rounded-lg px-3 py-2 text-start text-xs font-semibold text-rose-400 transition-colors hover:bg-rose-500/15"
                      >
                        {setBlocked.isPending
                          ? localizedUi("Saving…")
                          : profile.blocked
                            ? localizedUi("Unblock user")
                            : localizedUi("Block user")}
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          setMoreMenuOpen(false);
                          setReporting(true);
                        }}
                        className="flex w-full items-center gap-2 rounded-lg px-3 py-2 text-start text-xs font-medium text-white/85 transition-colors hover:bg-white/10"
                      >
                        <PersianText text={"Report user"} />
                      </button>
                    </div>
                  )}
                </div>
              )}

              <button
                type="button"
                onClick={handleClose}
                aria-label={translateStaticLabel("Close profile")}
                className="flex h-9 w-9 items-center justify-center rounded-full bg-black/50 text-white/90 backdrop-blur-sm transition-colors hover:bg-black/70"
              >
                <X />
              </button>
            </div>
          </DiscordBanner>

          {/* Overlapping Avatar + Thought Bubble + Primary Actions */}
          <div className="px-5 pb-5 sm:px-6">
            <div className="flex flex-wrap items-end justify-between gap-3">
              <div className="-mt-12 flex min-w-0 flex-wrap items-end gap-3">
                <div
                  ref={heroAvatarRef}
                  className="shrink-0 p-[6px]"
                  style={{
                    backgroundColor: cutout,
                    borderRadius: avatarCutoutRadius(pStyle?.avatarShape),
                  }}
                >
                  <Avatar
                    label={name}
                    src={profile?.image}
                    size={96}
                    online={profile?.isOnline}
                    presence={profile ? resolveBadgePresence(profile) : "offline"}
                    showOfflinePresence
                    decoration={profile?.avatarDecoration}
                    shape={pStyle?.avatarShape}
                    animateDecoration={pStyle?.animateDecoration !== false}
                    cutoutColor={cutout}
                  />
                </div>

                {profile && (profile.status || profile.statusEmoji) ? (
                  <div className="mb-1.5 max-w-[280px]">
                    <DiscordThoughtBubble
                      status={profile.status}
                      emoji={profile.statusEmoji}
                      expiresAt={profile.statusExpiresAt}
                      statusColor={pStyle?.statusColor}
                      bubbleStyle={pStyle?.statusBubbleStyle}
                      surfaceStyle={theme.hasCustomTheme ? theme.innerPanelStyle : undefined}
                    />
                  </div>
                ) : null}
              </div>

              {/* Action Bar */}
              {profile && (
                <div className="flex flex-wrap items-center gap-2 pt-2">
                  {profile.isSelf ? (
                    onEditSelfProfile ? (
                      <button
                        type="button"
                        onClick={() => {
                          handleClose();
                          onEditSelfProfile();
                        }}
                        className="rounded-xl bg-accent px-4 py-2 text-xs font-semibold text-white transition-colors hover:bg-accent-strong"
                      >
                        {localizedUi("Edit Profile")}
                      </button>
                    ) : null
                  ) : (
                    <>
                      <button
                        type="button"
                        onClick={handleOpenDm}
                        disabled={createChat.isPending || !!profile.blocked}
                        className="inline-flex items-center gap-1.5 rounded-xl bg-accent px-3.5 py-2 text-xs font-semibold text-white transition-colors hover:bg-accent-strong disabled:opacity-50"
                      >
                        <ChatIcon />
                        <span>{localizedUi("Message")}</span>
                      </button>

                      <button
                        type="button"
                        onClick={toggleSaved}
                        disabled={toggling || !!profile.blocked}
                        className="rounded-xl border border-white/15 bg-white/10 px-3 py-2 text-xs font-semibold transition-colors hover:bg-white/15 disabled:opacity-50"
                      >
                        {isSaved
                          ? localizedUi("Remove from contacts")
                          : localizedUi("Add to contacts")}
                      </button>

                      {onStartSecretChat && (
                        <button
                          type="button"
                          onClick={() => {
                            if (!userId) return;
                            onStartSecretChat(userId);
                            handleClose();
                          }}
                          disabled={!!profile.blocked}
                          className="rounded-xl border border-accent/40 bg-accent/10 px-3 py-2 text-xs font-semibold text-accent transition-colors hover:bg-accent/20 disabled:opacity-50"
                        >
                          <PersianText text={"🔒 Start Secret Chat"} />
                        </button>
                      )}
                    </>
                  )}
                </div>
              )}
            </div>

            {/* Identity Header + Badges */}
            {profile && (
              <div className="mt-3 flex flex-wrap items-start justify-between gap-3">
                <div className="min-w-0">
                  <div className="flex flex-wrap items-center gap-2">
                    <h2
                      style={computeDisplayNameStyle(pStyle, undefined, { animated: true })}
                      className="max-w-[320px] truncate text-[22px] font-bold leading-tight"
                    >
                      {name}
                    </h2>
                    <EmojiStatusBadge emojiStatus={profile.emojiStatus} size={18} />
                    {official ? <VerifiedTick size={18} className="text-accent" /> : null}
                    <VoiceIntroPill
                      voiceIntroUrl={pStyle?.voiceIntroUrl}
                      label={pStyle?.voiceIntroLabel}
                      fallbackSpeakName={name}
                    />
                    {profile.pronouns ? (
                      <span className="rounded-md bg-white/10 px-2 py-0.5 text-[11px] font-medium opacity-85">
                        {profile.pronouns}
                      </span>
                    ) : null}
                  </div>
                  {/* One short line of their own, directly under the name. */}
                  {pStyle?.tagline ? (
                    <p className="mt-1 max-w-[440px] break-words text-[14px] leading-snug opacity-90" data-profile-tagline="">
                      {pStyle.tagline}
                    </p>
                  ) : null}
                  <div className="mt-0.5 flex flex-wrap items-center gap-2 text-[13px] opacity-80">
                    <span
                      className="inline-flex items-center gap-1 font-medium"
                      data-profile-username=""
                    >
                      @{profile.username}
                      {official ? (
                        <VerifiedTick
                          size={12}
                          title={translateStaticLabel("Official MatChat account")}
                        />
                      ) : null}
                    </span>
                    <span>•</span>
                    <span>{formatPresenceLabel(profile, localizedUi)}</span>
                  </div>
                  <ProfileLocalTimeBadge
                    showLocalTime={pStyle?.showLocalTime}
                    timeZone={pStyle?.timeZone}
                    quietHoursActive={profile.quietHoursActive}
                  />
                </div>

                <DiscordBadgeRow
                  badges={profile.badges}
                  surfaceStyle={theme.hasCustomTheme ? theme.innerPanelStyle : undefined}
                />
              </div>
            )}

            {profile?.blocked && (
              <p className="mt-3 rounded-xl border border-rose-500/30 bg-rose-500/10 px-3 py-2 text-xs text-rose-300">
                <PersianText
                  text={
                    "You blocked this person. You can't message each other until you unblock them."
                  }
                />
              </p>
            )}

            {reporting && userId ? (
              <div className="mt-3">
                <ReportForm
                  key={userId}
                  targetType="user"
                  targetId={userId}
                  onClose={() => setReporting(false)}
                />
              </div>
            ) : null}

            {isError && !profile && (
              <p className="py-8 text-center text-sm opacity-70">
                <PersianText text={"Couldn't load this profile."} />
              </p>
            )}

            {isLoading && !profile && (
              <div className="flex items-center justify-center gap-1.5 py-10 opacity-70">
                <span className="h-2 w-2 animate-bounce rounded-full bg-current" />
                <span className="h-2 w-2 animate-bounce rounded-full bg-current [animation-delay:0.12s]" />
                <span className="h-2 w-2 animate-bounce rounded-full bg-current [animation-delay:0.24s]" />
              </div>
            )}

            {/* Tabbed Card Surface */}
            {profile && (
              <div
                className={`mt-4 rounded-2xl border p-4 ${
                  theme.hasCustomTheme ? "" : "border-line bg-panel-2"
                }`}
                style={theme.hasCustomTheme ? theme.innerPanelStyle : undefined}
              >
                {/* Discord Tab Bar */}
                <div
                  role="tablist"
                  className="mb-4 flex gap-5 overflow-x-auto border-b border-white/10 pb-0"
                >
                  <TabButton
                    active={activeTab === "about"}
                    onClick={() => setActiveTab("about")}
                  >
                    {localizedUi("About Me")}
                  </TabButton>
                  <TabButton
                    active={activeTab === "activity"}
                    onClick={() => setActiveTab("activity")}
                    count={activityCount > 0 ? activityCount : undefined}
                  >
                    {localizedUi("Activity")}
                  </TabButton>
                  {!profile.isSelf && (
                    <>
                      <TabButton
                        active={activeTab === "groups"}
                        onClick={() => setActiveTab("groups")}
                        count={mutualGroupsCount}
                      >
                        {localizedUi("Mutual Groups")}
                      </TabButton>
                      <TabButton
                        active={activeTab === "contacts"}
                        onClick={() => setActiveTab("contacts")}
                        count={mutualContactsCount}
                      >
                        {localizedUi("Mutual Contacts")}
                      </TabButton>
                    </>
                  )}
                </div>

                {/* TAB 1: ABOUT ME */}
                {activeTab === "about" && (
                  <div className="space-y-4">
                    <div>
                      <div className="mb-1 text-[11px] font-bold uppercase tracking-wider opacity-70">
                        {localizedUi("Bio")}
                      </div>
                      {profile.bio ? (
                        <FormattedBioBlock bio={profile.bio} />
                      ) : (
                        <p className="text-sm opacity-60">
                          <PersianText text={"No bio yet"} />
                        </p>
                      )}
                      {pStyle?.socialLinks && pStyle.socialLinks.length > 0 && (
                        <div className="mt-2.5">
                          <SocialLinksRack style={pStyle} />
                        </div>
                      )}
                    </div>

                    {pStyle &&
                      ((pStyle.showcase?.length ?? 0) > 0 ||
                        (pStyle.storyHighlights?.length ?? 0) > 0 ||
                        pStyle.lyricQuote) && (
                        <div className="border-t border-white/10 pt-3">
                          <ProfileExtendedShowcase
                            style={pStyle}
                            anthemTrack={profile.anthemTrack}
                          />
                        </div>
                      )}

                    {/* Metadata Grid */}
                    <div className="grid gap-3 border-t border-white/10 pt-3 sm:grid-cols-2">
                      <MetaItem
                        label={localizedUi("Member Since")}
                        icon={<CalendarIcon />}
                      >
                        {fmt.date(profile.createdAt, { month: "long", day: "numeric", year: "numeric" })}
                      </MetaItem>

                      {profile.location ? (
                        <MetaItem label={localizedUi("Location")} icon={<PinGlyph />}>
                          {profile.location}
                        </MetaItem>
                      ) : null}

                      {profile.website ? (
                        <MetaItem label={localizedUi("Website")} icon={<LinkGlyph />}>
                          <a
                            href={websiteHref(profile.website)}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="text-accent underline-offset-2 hover:underline"
                          >
                            {displayWebsite(profile.website)}
                          </a>
                        </MetaItem>
                      ) : null}

                      {profile.personalChannel ? (
                        <MetaItem
                          label={localizedUi("Personal channel")}
                          icon={<AtIcon />}
                        >
                          <button
                            type="button"
                            onClick={() => {
                              const id = profile.personalChannel!.id;
                              onOpenChannel?.(id);
                              handleClose();
                            }}
                            className="font-medium text-accent hover:underline"
                          >
                            {profile.personalChannel.name}
                          </button>
                        </MetaItem>
                      ) : null}
                    </div>

                    {/* Profile Anthem / Pinned Playlist / 1-Tap Blend + Arena Trophy Case */}
                    {(profile.anthemTrack || profile.pinnedPlaylist || !profile.isSelf) && (
                      <div className="border-t border-white/10 pt-3">
                        <DiscordMusicShowcase
                          anthemTrack={profile.anthemTrack}
                          anthemStartMs={pStyle?.anthemStartMs}
                          pinnedPlaylist={profile.pinnedPlaylist}
                          peerUserId={profile.id}
                          isSelf={profile.isSelf}
                        />
                      </div>
                    )}
                    {profile.gameStats && profile.gameStats.played > 0 && (
                      <div className="border-t border-white/10 pt-3">
                        <DiscordGameTrophyCase
                          stats={profile.gameStats}
                          onChallengeGame={
                            !profile.isSelf
                              ? () => {
                                  handleOpenDm();
                                  toastOk("Opened DM — launch your game challenge from the + bar!");
                                }
                              : undefined
                          }
                        />
                      </div>
                    )}

                    {profile.achievements &&
                      (profile.isSelf
                        ? profile.achievements.length > 0
                        : profile.achievements.some((a) => a.tier)) && (
                      <div className="border-t border-white/10 pt-3">
                        <ProfileAchievements achievements={profile.achievements} isSelf={profile.isSelf} />
                      </div>
                    )}

                    {/* #26 Profile Vibe Check & Mini Guestbook */}
                    {pStyle?.guestbookEnabled !== false && (
                      <div className="border-t border-white/10 pt-3">
                        <ProfileGuestbookCard
                          profileUserId={profile.id}
                          initialEntries={profile.guestbookEntries}
                          enabled={true}
                        />
                      </div>
                    )}

                    {/* Private Note ("only visible to you") */}
                    {!profile.isSelf && (
                      <div className="border-t border-white/10 pt-3">
                        <div className="mb-1.5 flex items-center justify-between text-[11px] font-bold uppercase tracking-wider opacity-75">
                          <span>
                            {localizedUi("Note")}{" "}
                            <span className="font-normal lowercase opacity-70">
                              ({localizedUi("only visible to you")})
                            </span>
                          </span>
                          {noteSavedTick && (
                            <span className="text-[11px] font-medium normal-case text-emerald-400">
                              {localizedUi("Saved")}
                            </span>
                          )}
                        </div>
                        <textarea
                          rows={2}
                          value={noteDraft}
                          onChange={(e) => setNoteDraft(e.target.value.slice(0, 256))}
                          onBlur={handleNoteBlur}
                          placeholder={localizedUi("Click to add a private note about this user…")}
                          className="w-full resize-none rounded-xl border border-white/10 bg-black/20 px-3 py-2 text-[13px] placeholder:opacity-50 focus:border-accent focus:outline-none"
                        />
                      </div>
                    )}
                  </div>
                )}

                {/* TAB 2: ACTIVITY */}
                {activeTab === "activity" && (
                  <div className="space-y-3">
                    {profile.activities && profile.activities.length > 0 ? (
                      <DiscordActivityList
                        activities={profile.activities}
                        hostId={profile.id}
                        hostName={profile.displayName || profile.name || profile.username}
                        isSelf={profile.isSelf}
                        surfaceStyle={theme.hasCustomTheme ? theme.innerPanelStyle : undefined}
                        onOpenGame={(gameId) => {
                          window.dispatchEvent(
                            new CustomEvent("matchat:open-game", { detail: { gameId } })
                          );
                          handleClose();
                        }}
                      />
                    ) : (
                      <div className="py-8 text-center text-sm opacity-65">
                        {localizedUi(
                          "No live activity right now. Music rooms and active games show up here automatically."
                        )}
                      </div>
                    )}
                  </div>
                )}

                {/* TAB 3: MUTUAL GROUPS */}
                {activeTab === "groups" && !profile.isSelf && (
                  <div>
                    {mutualsLoading ? (
                      <div className="py-6 text-center text-sm opacity-65">
                        {localizedUi("Loading…")}
                      </div>
                    ) : !mutuals || mutuals.mutualGroups.length === 0 ? (
                      <div className="py-8 text-center text-sm opacity-65">
                        {localizedUi("No mutual groups or channels")}
                      </div>
                    ) : (
                      <ul className="divide-y divide-white/10">
                        {mutuals.mutualGroups.map((g) => (
                          <li key={g.id}>
                            <button
                              type="button"
                              onClick={() => {
                                window.dispatchEvent(
                                  new CustomEvent("matchat:open-chat", {
                                    detail: { chatId: g.id },
                                  })
                                );
                                handleClose();
                              }}
                              className="flex w-full items-center gap-3 rounded-xl px-2 py-2.5 text-start transition-colors hover:bg-white/10"
                            >
                              <Avatar
                                label={g.name || "Group"}
                                src={g.image}
                                size={40}
                                rounded="2xl"
                              />
                              <div className="min-w-0 flex-1">
                                <div className="truncate text-[14px] font-semibold">
                                  {g.name || localizedUi("Unnamed group")}
                                </div>
                                <div className="text-[12px] opacity-70">
                                  {g.type === "channel"
                                    ? localizedUi("Channel")
                                    : localizedUi("Group")}{" "}
                                  • {g.memberCount} {localizedUi("members")}
                                </div>
                              </div>
                            </button>
                          </li>
                        ))}
                      </ul>
                    )}
                  </div>
                )}

                {/* TAB 4: MUTUAL CONTACTS */}
                {activeTab === "contacts" && !profile.isSelf && (
                  <div>
                    {mutualsLoading ? (
                      <div className="py-6 text-center text-sm opacity-65">
                        {localizedUi("Loading…")}
                      </div>
                    ) : !mutuals || mutuals.mutualContacts.length === 0 ? (
                      <div className="py-8 text-center text-sm opacity-65">
                        {localizedUi("No mutual contacts")}
                      </div>
                    ) : (
                      <ul className="divide-y divide-white/10">
                        {mutuals.mutualContacts.map((c) => {
                          const cLabel = c.displayName || c.name || `@${c.username}`;
                          return (
                            <li key={c.id}>
                              <button
                                type="button"
                                onClick={() => onSelectUser?.(c.id)}
                                className="flex w-full items-center gap-3 rounded-xl px-2 py-2.5 text-start transition-colors hover:bg-white/10"
                              >
                                <Avatar
                                  label={cLabel}
                                  src={c.image}
                                  size={40}
                                  online={c.isOnline}
                                  presence={c.presence}
                                  decoration={c.avatarDecoration}
                                  cutoutColor={cutout}
                                />
                                <div className="min-w-0 flex-1">
                                  <div className="truncate text-[14px] font-semibold">
                                    {cLabel}
                                  </div>
                                  <div className="truncate text-[12px] opacity-70">
                                    @{c.username}
                                  </div>
                                </div>
                              </button>
                            </li>
                          );
                        })}
                      </ul>
                    )}
                  </div>
                )}
              </div>
            )}
          </div>
        </div>
      </div>
    </Modal>
  );
}

function TabButton({
  active,
  onClick,
  count,
  children,
}: {
  active: boolean;
  onClick: () => void;
  count?: number;
  children: React.ReactNode;
}) {
  return (
    <button
      type="button"
      role="tab"
      aria-selected={active}
      onClick={onClick}
      className={`relative flex shrink-0 items-center gap-1.5 border-b-2 pb-2.5 text-[13px] font-semibold transition-colors ${
        active
          ? "border-current opacity-100"
          : "border-transparent opacity-65 hover:opacity-90"
      }`}
    >
      <span>{children}</span>
      {count !== undefined && count > 0 ? (
        <span className="rounded-full bg-white/15 px-1.5 py-0.5 text-[10px] font-bold">
          {count}
        </span>
      ) : null}
    </button>
  );
}

function MetaItem({
  label,
  icon,
  children,
}: {
  label: string;
  icon: React.ReactNode;
  children: React.ReactNode;
}) {
  return (
    <div className="flex items-center gap-2.5">
      <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-white/10 opacity-85">
        {icon}
      </span>
      <div className="min-w-0 flex-1">
        <div className="text-[10px] font-bold uppercase tracking-wider opacity-65">
          {label}
        </div>
        <div className="truncate text-[13px] opacity-95">{children}</div>
      </div>
    </div>
  );
}

function websiteHref(v: string): string {
  return /^https?:\/\//i.test(v) ? v : `https://${v}`;
}

function displayWebsite(v: string): string {
  try {
    const u = new URL(websiteHref(v));
    return u.host + u.pathname.replace(/\/$/, "");
  } catch {
    return v;
  }
}

function X() {
  return (
    <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round">
      <path d="M18 6 6 18M6 6l12 12" />
    </svg>
  );
}
function DotsHorizontal() {
  return (
    <svg width="17" height="17" viewBox="0 0 24 24" fill="currentColor">
      <circle cx="5" cy="12" r="2" />
      <circle cx="12" cy="12" r="2" />
      <circle cx="19" cy="12" r="2" />
    </svg>
  );
}
function ChatIcon() {
  return (
    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">
      <path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z" />
    </svg>
  );
}
function AtIcon() {
  return (
    <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round">
      <circle cx="12" cy="12" r="4" />
      <path d="M16 8v5a3 3 0 0 0 6 0v-1a10 10 0 1 0-3.92 7.94" />
    </svg>
  );
}
function CalendarIcon() {
  return (
    <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round">
      <rect x="3" y="4" width="18" height="18" rx="2" />
      <path d="M16 2v4M8 2v4M3 10h18" />
    </svg>
  );
}
function PinGlyph() {
  return (
    <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
      <path d="M20 10c0 6-8 12-8 12s-8-6-8-12a8 8 0 0 1 16 0Z" />
      <circle cx="12" cy="10" r="3" />
    </svg>
  );
}
function LinkGlyph() {
  return (
    <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
      <path d="M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71" />
      <path d="M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71" />
    </svg>
  );
}
