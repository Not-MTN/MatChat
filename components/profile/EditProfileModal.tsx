"use client";
import {
  Trans as PersianText,
  useT as usePersianText,
  useT as useUiText,
} from "@/lib/i18n";
import React, { useCallback, useMemo, useRef, useState } from "react";
import { toastBad, toastInfo, toastOk } from "@/lib/ui-toast";
import { useMe, useUpdateMe, type UpdateMeFields } from "@/lib/chat-queries";
import { userLabel, type ProfileSummary } from "@/lib/chat-format";
import {
  AVATAR_DECORATIONS,
  AVATAR_SHAPES,
  BANNER_GRADIENT_PRESETS,
  BANNER_MOTIONS,
  BANNER_PATTERNS,
  CARD_FRAMES,
  CARD_FRAME_WIDTHS,
  CARD_RADIUS_PRESETS,
  NAME_EFFECT_OPTIONS,
  PROFILE_TAGLINE_MAX,
  DEFAULT_POPOUT_SECTIONS,
  NAME_FONTS,
  NAME_GRADIENT_PRESETS,
  NAMEPLATE_STYLES,
  PRESENCE_META,
  PRESENCE_MODES,
  PROFILE_EFFECTS,
  PROFILE_THEME_PRESETS,
  STATUS_BUBBLE_STYLES,
  STATUS_EXPIRY_OPTIONS,
  computeDiscordThemeStyles,
  avatarCutoutRadius,
  computeAvatarShapeStyle,
  computeCardFrame,
  computeDisplayNameStyle,
  resolveNameEffect,
  computeStatusExpiryIso,
  extractPaletteFromImage,
  type AvatarDecorationId,
  type AvatarShape,
  type BannerPatternId,
  type CardFrameId,
  type CardRadiusPreset,
  type NameFontId,
  type NameplateStyleId,
  type PopoutSectionId,
  type PresenceMode,
  type ProfileBadgeId,
  type ProfileEffectId,
  type ProfileStyle,
  type SavedProfileLook,
  type StatusBubbleStyle,
  type StatusExpiryPreset,
} from "@/lib/discord-profile";
import { STARTER_LOOKS, lookStylePatch, randomLook, type StarterLook } from "@/lib/profile-looks";
import { Avatar, PresenceGlyph } from "@/components/ui/Avatar";
import { AnimatedEmoji } from "@/components/chat/AnimatedEmoji";
import { EmojiStatusBadge, CustomEmojiInline, useCustomEmojiPacks } from "@/components/chat/CustomEmoji";
import {
  CameraStoryIcon,
  ClockTimerIcon,
  GlobeTranslateIcon,
  LockClosedIcon,
  LyricsQuoteIcon,
  MusicNoteIcon,
  PaletteBoardIcon,
  PenComposeIcon,
  SlidersFxIcon,
  SparklePrismIcon,
  StarBadgeIcon,
  VectorParticleShape,
} from "@/components/ui/AppIcons";
import { Modal } from "@/components/ui/Modal";
import { EmojiTokenField } from "./EmojiTokenField";
import { Field as FormField, Slider } from "@/components/ui/Field";
import {
  compressImage,
  fetchUploadLimits,
  formatLimit,
  uploadFile,
} from "@/components/chat/uploads";
import {
  DiscordProfileCardView,
  formatPresenceLabel,
  resolveBadgePresence,
} from "@/components/profile/DiscordProfilePopout";
import {
  DiscordBadgeRow,
  DiscordBanner,
  DiscordThoughtBubble,
  FormattedBioBlock,
  ProfileEntranceEffect,
} from "@/components/profile/DiscordProfilePrimitives";

const LIMITS = {
  name: 64,
  status: 80,
  emoji: 40,
  pronouns: 40,
  location: 120,
  website: 200,
  bio: 320,
  image: 2048,
};

const QUICK_STATUS_EMOJIS = [
  ":tg_star:",
  ":vibe_notes:",
  ":nitro_fire:",
  ":nitro_boost:",
  ":vibe_coffee:",
  ":tg_diamond:",
  ":nitro_rocket:",
  ":tg_heart_pink:",
];

const FREE_EMOJI_STATUS_PRESETS = [
  ":nitro_boost:",
  ":tg_star:",
  ":tg_crown:",
  ":nitro_fire:",
  ":vibe_notes:",
  ":tg_heart_pink:",
  ":nitro_party:",
  ":tg_diamond:",
];

const BANNER_SWATCHES = [
  "#5865f2",
  "#eb459e",
  "#10b981",
  "#f59e0b",
  "#ef4444",
  "#8b5cf6",
  "#06b6d4",
  "#1e1f22",
];

type EditorSection = "identity" | "appearance" | "status" | "showcase" | "layout";

/**
 * Discord-style two-column profile editor:
 *  - Left: tabbed customization controls (Main Profile, Theme & Decorations,
 *    Status & Presence)
 *  - Right: live interactive preview of both the Discord Popout Card and Full
 *    Profile Header, updating in real time before saving.
 */
export function EditProfileModal({
  open,
  onClose,
}: {
  open: boolean;
  onClose: () => void;
}) {
  const translateStaticLabel = usePersianText();
  const { data: me, isLoading } = useMe();
  const update = useUpdateMe();

  return (
    <Modal open={open} onClose={onClose} size="xl">
      <div className="flex flex-col overflow-hidden rounded-2xl">
        <div className="flex items-center justify-between border-b border-line/60 px-5 py-3.5">
          <div>
            <h2 className="text-[16px] font-bold text-ink">
              <PersianText text={"Edit profile"} />
            </h2>
            <p className="text-xs text-fog">
              <PersianText
                text={
                  "Customize your global MatChat profile, Nitro theme, banner, avatar decoration, and status"
                }
              />
            </p>
          </div>
          <button
            onClick={onClose}
            aria-label={translateStaticLabel("Close")}
            className="flex h-8 w-8 items-center justify-center rounded-full text-mist transition-colors hover:bg-hover-2 hover:text-ink"
          >
            <svg
              width="17"
              height="17"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="2.2"
              strokeLinecap="round"
            >
              <path d="M18 6 6 18M6 6l12 12" />
            </svg>
          </button>
        </div>

        {isLoading || !me ? (
          <div className="px-6 py-14 text-center text-sm text-fog">
            <PersianText text={"Loading your profile…"} />
          </div>
        ) : (
          <Editor
            key={me.id}
            me={me}
            saving={update.isPending}
            error={update.error ?? null}
            onSave={(fields) =>
              update.mutate(fields, {
                onSuccess: () => {
                  toastOk("Profile updated");
                  onClose();
                },
              })
            }
          />
        )}
      </div>
    </Modal>
  );
}

function Editor({
  me,
  onSave,
  saving,
  error,
}: {
  me: ProfileSummary;
  onSave: (fields: UpdateMeFields) => void;
  saving: boolean;
  error: unknown;
}) {
  const localizedUi = useUiText();
  const translateStaticLabel = usePersianText();
  useCustomEmojiPacks();

  const initStyle = me.profileStyle ?? {};

  const [section, setSection] = useState<EditorSection>("identity");
  const [previewMode, setPreviewMode] = useState<"popout" | "full">("popout");
  // #10 & #17 "How others see it" + Contact vs Stranger privacy preview
  const [viewerRole, setViewerRole] = useState<"self" | "contact" | "stranger">("self");

  // Identity fields
  const [displayName, setDisplayName] = useState(me.displayName ?? me.name ?? "");
  const [pronouns, setPronouns] = useState(me.pronouns ?? "");
  const [bio, setBio] = useState(me.bio ?? "");
  const [location, setLocation] = useState(me.location ?? "");
  const [website, setWebsite] = useState(me.website ?? "");
  const [image, setImage] = useState(me.image ?? "");
  const [emojiStatus, setEmojiStatus] = useState(me.emojiStatus ?? "");

  // Discord appearance fields
  const [bannerImage, setBannerImage] = useState(me.bannerImage ?? "");
  const [bannerColor, setBannerColor] = useState(me.bannerColor ?? "");
  const [themePrimary, setThemePrimary] = useState(me.themePrimary ?? "");
  const [themeAccent, setThemeAccent] = useState(me.themeAccent ?? "");
  const [avatarDecoration, setAvatarDecoration] = useState<AvatarDecorationId | "">(
    (me.avatarDecoration as AvatarDecorationId | null) || ""
  );

  // Presence & custom status fields
  const [presenceStatus, setPresenceStatus] = useState<PresenceMode>(
    me.presenceStatus ?? "online"
  );
  const [status, setStatus] = useState(me.status ?? "");
  const [statusEmoji, setStatusEmoji] = useState(me.statusEmoji ?? "");
  const [expiryPreset, setExpiryPreset] = useState<StatusExpiryPreset>("never");
  const [expiryTouched, setExpiryTouched] = useState(false);

  // v4 ProfileStyle state (all 26 customizations)
  const [styleDraft, setStyleDraft] = useState<ProfileStyle>(() => ({ ...initStyle }));
  const [extractingPalette, setExtractingPalette] = useState(false);
  const [lookNameDraft, setLookNameDraft] = useState("");
  const [newSocialLabel, setNewSocialLabel] = useState("");
  const [newSocialUrl, setNewSocialUrl] = useState("");
  const [newSocialPlatform, setNewSocialPlatform] = useState<
    "github" | "x" | "instagram" | "youtube" | "spotify" | "website"
  >("github");
  const [newShowcaseTitle, setNewShowcaseTitle] = useState("");
  const [newShowcaseSub, setNewShowcaseSub] = useState("");
  const [newShowcaseKind, setNewShowcaseKind] = useState<
    "song" | "game" | "playlist" | "badge"
  >("song");
  const [newHighlightTitle, setNewHighlightTitle] = useState("");
  const [newHighlightEmoji, setNewHighlightEmoji] = useState("✨");
  const [newHighlightCaption, setNewHighlightCaption] = useState("");

  // The colour a frame will actually take on this person's card, so the
  // thumbnails in the frame picker match the preview beside them.
  const frameAccent = computeDiscordThemeStyles({
    themePrimary: themePrimary || null,
    themeAccent: themeAccent || null,
    bannerColor: bannerColor || null,
    seed: me.id,
  }).accent;

  const patchStyle = useCallback((patch: Partial<ProfileStyle>) => {
    setStyleDraft((prev) => ({ ...prev, ...patch }));
  }, []);

  const resetAll = () => {
    setDisplayName(me.displayName ?? me.name ?? "");
    setPronouns(me.pronouns ?? "");
    setBio(me.bio ?? "");
    setLocation(me.location ?? "");
    setWebsite(me.website ?? "");
    setImage(me.image ?? "");
    setEmojiStatus(me.emojiStatus ?? "");
    setBannerImage(me.bannerImage ?? "");
    setBannerColor(me.bannerColor ?? "");
    setThemePrimary(me.themePrimary ?? "");
    setThemeAccent(me.themeAccent ?? "");
    setAvatarDecoration((me.avatarDecoration as AvatarDecorationId | null) || "");
    setPresenceStatus(me.presenceStatus ?? "online");
    setStatus(me.status ?? "");
    setStatusEmoji(me.statusEmoji ?? "");
    setExpiryPreset("never");
    setExpiryTouched(false);
    setStyleDraft({ ...(me.profileStyle ?? {}) });
  };

  // #4 One-tap color palette extraction from avatar photo
  const handleExtractAvatarPalette = async () => {
    const src = image.trim() || me.image;
    if (!src) {
      toastBad("Upload or set an avatar photo first");
      return;
    }
    setExtractingPalette(true);
    try {
      const pal = await extractPaletteFromImage(src);
      if (!pal) {
        toastBad("Couldn't sample that image (CORS restricted) — try an uploaded avatar");
        return;
      }
      setThemePrimary(pal.primary);
      setThemeAccent(pal.accent);
      setBannerColor(pal.banner);
      toastOk("Matched theme & banner palette from your avatar!");
    } finally {
      setExtractingPalette(false);
    }
  };

  // #13 Saved "Looks" outfit slots
  const saveCurrentLook = () => {
    const slots = styleDraft.savedLooks ?? [];
    if (slots.length >= 4) {
      toastBad("Up to 4 Looks can be saved — delete one first");
      return;
    }
    const look: SavedProfileLook = {
      id: `look_${Date.now().toString(36)}`,
      name: lookNameDraft.trim() || `Look #${slots.length + 1}`,
      bannerColor: bannerColor || null,
      bannerImage: bannerImage || null,
      themePrimary: themePrimary || null,
      themeAccent: themeAccent || null,
      avatarDecoration: avatarDecoration || null,
      emojiStatus: emojiStatus || null,
      status: status || null,
      statusEmoji: statusEmoji || null,
      bannerPattern: styleDraft.bannerPattern ?? "none",
      bannerGradientPreset: styleDraft.bannerGradientPreset ?? null,
      bannerMotion: styleDraft.bannerMotion ?? "none",
      nameFont: styleDraft.nameFont ?? "sans",
      nameGradient: styleDraft.nameGradient ?? null,
      nameEffect: resolveNameEffect(styleDraft),
      cardFrame: styleDraft.cardFrame ?? "none",
      cardFrameWidth: styleDraft.cardFrameWidth ?? "regular",
      avatarShape: styleDraft.avatarShape ?? "circle",
      profileEffect: styleDraft.profileEffect ?? "none",
      nameplateStyle: styleDraft.nameplateStyle ?? "none",
    };
    patchStyle({ savedLooks: [...slots, look] });
    setLookNameDraft("");
    toastOk(`Saved "${look.name}" outfit slot!`);
  };

  const applySavedLook = (look: SavedProfileLook) => {
    setBannerColor(look.bannerColor ?? "");
    if (look.bannerImage !== undefined) setBannerImage(look.bannerImage ?? "");
    setThemePrimary(look.themePrimary ?? "");
    setThemeAccent(look.themeAccent ?? "");
    setAvatarDecoration((look.avatarDecoration as AvatarDecorationId | null) || "");
    // Ready-made and random looks say nothing about the emoji status, and
    // must not wipe the one already set; a saved slot always records it.
    if (look.emojiStatus !== undefined) setEmojiStatus(look.emojiStatus ?? "");
    if (look.status !== undefined) setStatus(look.status ?? "");
    if (look.statusEmoji !== undefined) setStatusEmoji(look.statusEmoji ?? "");
    patchStyle({
      bannerPattern: look.bannerPattern ?? "none",
      bannerGradientPreset: look.bannerGradientPreset ?? null,
      // Like frames below: an older slot never recorded a banner motion.
      ...(look.bannerMotion !== undefined ? { bannerMotion: look.bannerMotion } : {}),
      nameFont: look.nameFont ?? "sans",
      nameGradient: look.nameGradient ?? null,
      // A look saved before frames and name effects existed says nothing
      // about them, so applying it leaves whatever is set now.
      ...(look.nameEffect !== undefined
        ? { nameEffect: look.nameEffect, nameGlow: look.nameEffect === "glow" }
        : {}),
      ...(look.cardFrame !== undefined ? { cardFrame: look.cardFrame } : {}),
      ...(look.cardFrameWidth !== undefined ? { cardFrameWidth: look.cardFrameWidth } : {}),
      avatarShape: look.avatarShape ?? "circle",
      profileEffect: look.profileEffect ?? "none",
      nameplateStyle: look.nameplateStyle ?? "none",
    });
    toastOk(`${localizedUi("Applied")}: ${localizedUi(look.name)}`);
  };

  const styleChanged =
    JSON.stringify(styleDraft) !== JSON.stringify(me.profileStyle ?? {});

  const hasChanges =
    displayName !== (me.displayName ?? me.name ?? "") ||
    pronouns !== (me.pronouns ?? "") ||
    bio !== (me.bio ?? "") ||
    location !== (me.location ?? "") ||
    website !== (me.website ?? "") ||
    image !== (me.image ?? "") ||
    emojiStatus !== (me.emojiStatus ?? "") ||
    bannerImage !== (me.bannerImage ?? "") ||
    bannerColor !== (me.bannerColor ?? "") ||
    themePrimary !== (me.themePrimary ?? "") ||
    themeAccent !== (me.themeAccent ?? "") ||
    avatarDecoration !== ((me.avatarDecoration as AvatarDecorationId | null) || "") ||
    presenceStatus !== (me.presenceStatus ?? "online") ||
    status !== (me.status ?? "") ||
    statusEmoji !== (me.statusEmoji ?? "") ||
    expiryTouched ||
    styleChanged;

  const websiteWarning = website.trim() && !isImageUrl(website.trim());

  const save = () => {
    const hasStatusContent = Boolean(status.trim() || statusEmoji.trim());
    let nextExpiresAt: string | null | undefined = undefined;
    if (!hasStatusContent) {
      nextExpiresAt = null;
    } else if (
      expiryTouched ||
      status !== (me.status ?? "") ||
      statusEmoji !== (me.statusEmoji ?? "")
    ) {
      nextExpiresAt = computeStatusExpiryIso(expiryPreset);
    }

    onSave({
      displayName: displayName.trim(),
      pronouns: pronouns.trim(),
      bio: bio.trim(),
      location: location.trim(),
      website: website.trim(),
      image: image.trim() || null,
      emojiStatus: emojiStatus.trim() || null,
      bannerImage: bannerImage.trim() || null,
      bannerColor: bannerColor.trim() || null,
      themePrimary: themePrimary.trim() || null,
      themeAccent: themeAccent.trim() || null,
      avatarDecoration: avatarDecoration || null,
      profileStyle: styleDraft,
      presenceStatus,
      status: status.trim() || null,
      statusEmoji: statusEmoji.trim() || null,
      ...(nextExpiresAt !== undefined ? { statusExpiresAt: nextExpiresAt } : {}),
    });
  };

  // Synthesize live ProfileSummary for instant visual feedback (including Stranger vs Contact privacy simulation!)
  const liveProfile = useMemo<ProfileSummary>(() => {
    const baseBadges = (me.badges ?? []).filter((b) => b !== "nitro_styled");
    const styled = Boolean(
      bannerImage.trim() ||
        bannerColor.trim() ||
        themePrimary.trim() ||
        themeAccent.trim() ||
        avatarDecoration ||
        emojiStatus.trim() ||
        styleChanged
    );
    const badges: ProfileBadgeId[] = styled
      ? [...baseBadges, "nitro_styled"]
      : baseBadges;

    const vis = styleDraft.sectionVisibility ?? {};
    const isStrangerView = viewerRole === "stranger";
    const hideStatus = isStrangerView && vis.status === "contacts";
    const hideActivity = isStrangerView && vis.activity === "contacts";
    const hideLocalTime = isStrangerView && vis.localTime === "contacts";
    const hideMutuals = isStrangerView && vis.mutuals === "contacts";

    const previewStyle: ProfileStyle = hideLocalTime
      ? { ...styleDraft, showLocalTime: false, timeZone: null }
      : styleDraft;

    const computedExpires =
      expiryTouched && (status.trim() || statusEmoji.trim())
        ? computeStatusExpiryIso(expiryPreset)
        : me.statusExpiresAt;

    return {
      ...me,
      isSelf: viewerRole === "self",
      displayName: displayName.trim() || null,
      pronouns: pronouns.trim() || null,
      bio: bio.trim() || null,
      location: location.trim() || null,
      website: website.trim() || null,
      image: image.trim() || null,
      emojiStatus: emojiStatus.trim() || null,
      profileStyle: previewStyle,
      bannerImage: bannerImage.trim() || null,
      bannerColor: bannerColor.trim() || null,
      themePrimary: themePrimary.trim() || null,
      themeAccent: themeAccent.trim() || null,
      avatarDecoration: avatarDecoration || null,
      presenceStatus,
      presence: presenceStatus === "invisible" ? "offline" : presenceStatus,
      isOnline: presenceStatus !== "invisible",
      status: hideStatus ? null : status.trim() || null,
      statusEmoji: hideStatus ? null : statusEmoji.trim() || null,
      statusExpiresAt: hideStatus ? null : computedExpires,
      activities: hideActivity ? [] : me.activities,
      mutualGroupsCount: hideMutuals ? 0 : (me.mutualGroupsCount ?? 2),
      mutualContactsCount: hideMutuals ? 0 : (me.mutualContactsCount ?? 4),
      badges,
    };
  }, [
    me,
    viewerRole,
    displayName,
    pronouns,
    bio,
    location,
    website,
    image,
    emojiStatus,
    styleDraft,
    styleChanged,
    bannerImage,
    bannerColor,
    themePrimary,
    themeAccent,
    avatarDecoration,
    presenceStatus,
    status,
    statusEmoji,
    expiryPreset,
    expiryTouched,
  ]);

  const orderedSections: PopoutSectionId[] = useMemo(() => {
    const base =
      styleDraft.sectionOrder && styleDraft.sectionOrder.length > 0
        ? [...styleDraft.sectionOrder]
        : [...DEFAULT_POPOUT_SECTIONS];
    for (const s of DEFAULT_POPOUT_SECTIONS) {
      if (!base.includes(s)) base.push(s);
    }
    return base;
  }, [styleDraft.sectionOrder]);

  const moveSection = (sec: PopoutSectionId, dir: -1 | 1) => {
    const idx = orderedSections.indexOf(sec);
    const target = idx + dir;
    if (idx < 0 || target < 0 || target >= orderedSections.length) return;
    const copy = [...orderedSections];
    const [removed] = copy.splice(idx, 1);
    copy.splice(target, 0, removed!);
    patchStyle({ sectionOrder: copy });
  };

  const toggleHideSection = (sec: PopoutSectionId) => {
    const hidden = new Set(styleDraft.hiddenSections ?? []);
    if (hidden.has(sec)) hidden.delete(sec);
    else hidden.add(sec);
    patchStyle({ hiddenSections: Array.from(hidden) });
  };

  return (
    <div className="flex flex-col">
      <div className="grid max-h-[76vh] grid-cols-1 divide-y divide-line/60 overflow-y-auto lg:grid-cols-[1.18fr_0.82fr] lg:divide-x lg:divide-y-0">
        {/* LEFT COLUMN: 5-Tab Profile Studio */}
        <div className="space-y-5 p-5">
          <div className="grid grid-cols-5 gap-1 rounded-xl bg-panel-2 p-1">
            <SectionPill active={section === "identity"} onClick={() => setSection("identity")}>
              {localizedUi("Identity")}
            </SectionPill>
            <SectionPill active={section === "appearance"} onClick={() => setSection("appearance")}>
              {localizedUi("Theme & Deco")}
            </SectionPill>
            <SectionPill active={section === "status"} onClick={() => setSection("status")}>
              {localizedUi("Status")}
            </SectionPill>
            <SectionPill active={section === "showcase"} onClick={() => setSection("showcase")}>
              {localizedUi("Showcase")}
            </SectionPill>
            <SectionPill active={section === "layout"} onClick={() => setSection("layout")}>
              {localizedUi("Looks")}
            </SectionPill>
          </div>

          {/* SECTION 1: IDENTITY, NAME STYLING, EMOJI STATUS, VOICE INTRO & SOCIAL LINKS */}
          {section === "identity" && (
            <div className="space-y-4">
              <div className="grid gap-3 sm:grid-cols-2">
                <Field label={localizedUi("Display name")}>
                  <input
                    value={displayName}
                    onChange={(e) => setDisplayName(e.target.value.slice(0, LIMITS.name))}
                    maxLength={LIMITS.name}
                    placeholder={translateStaticLabel("How people see you")}
                    className="mc-input"
                  />
                  <Counter n={displayName.length} max={LIMITS.name} />
                </Field>

                <Field label={localizedUi("Pronouns")}>
                  <input
                    value={pronouns}
                    onChange={(e) => setPronouns(e.target.value.slice(0, LIMITS.pronouns))}
                    maxLength={LIMITS.pronouns}
                    placeholder="they/them"
                    className="mc-input"
                  />
                </Field>
              </div>

              {/* A line of your own under the name — shown on the card and the full profile. */}
              <Field label={localizedUi("Tagline")}>
                <input
                  value={styleDraft.tagline ?? ""}
                  onChange={(e) => {
                    const next = e.target.value.slice(0, PROFILE_TAGLINE_MAX);
                    patchStyle({ tagline: next ? next : undefined });
                  }}
                  maxLength={PROFILE_TAGLINE_MAX}
                  placeholder={localizedUi("One short line under your name")}
                  className="mc-input"
                  data-profile-tagline-input=""
                />
                <Counter n={(styleDraft.tagline ?? "").length} max={PROFILE_TAGLINE_MAX} />
              </Field>

              {/* #2 Name Styling: typeface, fill, and one effect */}
              <div className="rounded-xl border border-line bg-panel-2/60 p-3 space-y-2.5">
                <div className="flex items-center justify-between">
                  <span className="inline-flex items-center gap-1.5 text-xs font-bold uppercase tracking-wider text-ink">
                    <SparklePrismIcon size={13} className="text-accent" />
                    <span>Name Styling</span>
                  </span>
                </div>
                <div className="text-[11px] text-fog">{localizedUi("Typeface")}</div>
                <div className="grid grid-cols-3 gap-1.5" data-name-fonts="">
                  {NAME_FONTS.map((f) => (
                    <button
                      key={f.id}
                      type="button"
                      onClick={() => patchStyle({ nameFont: f.id as NameFontId })}
                      // Drawn exactly as the name will be: same family, weight and
                      // spacing — at a size where a script face is still legible.
                      style={computeDisplayNameStyle({ nameFont: f.id })}
                      aria-pressed={(styleDraft.nameFont ?? "sans") === f.id}
                      className={`h-9 truncate rounded-lg border px-2 text-[14px] font-semibold leading-none ${
                        (styleDraft.nameFont ?? "sans") === f.id
                          ? "border-accent bg-accent/15 text-ink"
                          : "border-line bg-panel text-mist hover:text-ink"
                      }`}
                    >
                      {f.label}
                    </button>
                  ))}
                </div>
                <div className="pt-0.5 text-[11px] text-fog">{localizedUi("Colour")}</div>
                <div className="flex flex-wrap gap-1.5">
                  <button
                    type="button"
                    onClick={() => patchStyle({ nameGradient: null })}
                    className={`rounded-lg border px-2 py-1 text-[11px] ${
                      !styleDraft.nameGradient
                        ? "border-accent bg-accent/15 text-ink"
                        : "border-line bg-panel text-mist"
                    }`}
                  >
                    Solid
                  </button>
                  {NAME_GRADIENT_PRESETS.map((g) => (
                    <button
                      key={g.id}
                      type="button"
                      onClick={() => patchStyle({ nameGradient: g.css })}
                      className={`inline-flex items-center gap-1.5 rounded-lg border px-2 py-1 text-[11px] font-semibold ${
                        styleDraft.nameGradient === g.css
                          ? "border-accent bg-accent/15 text-ink"
                          : "border-line bg-panel text-mist"
                      }`}
                    >
                      <span className="h-3 w-3 rounded-full" style={{ background: g.css }} />
                      {g.label}
                    </button>
                  ))}
                </div>
                {/*
                  One effect at a time. "Soft Glow" was a lone checkbox here;
                  it is now the first of five, and still the same glow.
                */}
                <div className="pt-0.5 text-[11px] text-fog">{localizedUi("Effect")}</div>
                <div className="flex flex-wrap gap-1.5" data-name-effects="">
                  {NAME_EFFECT_OPTIONS.map((fx) => {
                    const active = resolveNameEffect(styleDraft) === fx.id;
                    return (
                      <button
                        key={fx.id}
                        type="button"
                        aria-pressed={active}
                        onClick={() => patchStyle({ nameEffect: fx.id, nameGlow: fx.id === "glow" })}
                        className={`rounded-lg border px-2.5 py-1 text-[11px] font-semibold ${
                          active
                            ? "border-accent bg-accent/15 text-ink"
                            : "border-line bg-panel text-mist hover:text-ink"
                        }`}
                      >
                        {fx.label}
                      </button>
                    );
                  })}
                </div>
                <p className="text-[11px] leading-snug text-fog">
                  {localizedUi("Shimmer and Pulse move on your profile card and stay still in chat lists.")}
                </p>
              </div>

              {/*
                Emoji status. The fuchsia panel and the "(Free)" shout are gone:
                it is a normal profile field, it renders as a real animation, and
                announcing that something is free on every profile edit is the
                kind of label that dates an interface.
              */}
              <div className="rounded-[var(--radius-md)] border border-line bg-panel-2 p-3 space-y-2">
                <div className="flex items-center justify-between">
                  <span className="inline-flex items-center gap-1.5 text-[12px] font-semibold text-ink">
                    <CustomEmojiInline shortcode="tg_diamond" size={15} />
                    <span><PersianText text="Emoji status" /></span>
                  </span>
                  {emojiStatus && (
                    <button
                      type="button"
                      onClick={() => setEmojiStatus("")}
                      className="text-[11px] text-mist hover:text-ink"
                    >
                      Clear
                    </button>
                  )}
                </div>
                <div className="flex flex-wrap items-center gap-1.5">
                  {FREE_EMOJI_STATUS_PRESETS.map((tok) => (
                    <button
                      key={tok}
                      type="button"
                      onClick={() => setEmojiStatus(emojiStatus === tok ? "" : tok)}
                      aria-label={
                        tok.startsWith(":") && tok.endsWith(":")
                          ? `Set status to :${tok.slice(1, -1)}:`
                          : `Set status to ${tok}`
                      }
                      aria-pressed={emojiStatus === tok}
                      className={`flex h-9 w-9 items-center justify-center rounded-[var(--radius-sm)] border transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/70 ${
                        emojiStatus === tok
                          ? "border-accent bg-accent/15"
                          : "border-line bg-panel hover:bg-hover"
                      }`}
                    >
                      {tok.startsWith(":") && tok.endsWith(":") ? (
                        <CustomEmojiInline shortcode={tok.slice(1, -1)} size={22} />
                      ) : (
                        <AnimatedEmoji emoji={tok} size={22} />
                      )}
                    </button>
                  ))}
                </div>
                {/* Not a bare text box with a `:code:` placeholder: the field
                    shows which emoji the value is, or says it matches none. */}
                <EmojiTokenField
                  value={emojiStatus}
                  onChange={setEmojiStatus}
                  maxLength={40}
                  ariaLabel={localizedUi("Emoji status")}
                  className="max-w-xs"
                />
              </div>

              {/* #18 Voice Intro / Name Pronunciation */}
              <div className="grid gap-3 sm:grid-cols-2">
                <Field label="Pronunciation / Voice Label">
                  <input
                    value={styleDraft.voiceIntroLabel ?? ""}
                    onChange={(e) =>
                      patchStyle({ voiceIntroLabel: e.target.value.slice(0, 40) || null })
                    }
                    placeholder="e.g. mah-TEEN (speaks on tap!)"
                    className="mc-input"
                  />
                </Field>
                <Field label="5s Voice Intro Audio URL (optional)">
                  <input
                    value={styleDraft.voiceIntroUrl ?? ""}
                    onChange={(e) =>
                      patchStyle({ voiceIntroUrl: e.target.value.slice(0, 500) || null })
                    }
                    placeholder="/demo-audio/paper-planes.wav"
                    className="mc-input"
                  />
                </Field>
              </div>

              {/* Avatar + #12 Avatar Shape + #4 One-tap Palette Match */}
              <div className="space-y-2">
                <div className="flex items-center justify-between">
                  <span className="text-xs font-semibold text-mist">Avatar &amp; Shape</span>
                  <button
                    type="button"
                    disabled={extractingPalette}
                    onClick={() => void handleExtractAvatarPalette()}
                    className="inline-flex items-center gap-1 rounded-lg bg-accent/15 px-2.5 py-1 text-[11px] font-semibold text-accent hover:bg-accent/25"
                  >
                    <PaletteBoardIcon size={12} />
                    <span>{extractingPalette ? "Sampling…" : "Match Palette from Avatar"}</span>
                  </button>
                </div>
                <MediaUploadField
                  label={localizedUi("Avatar")}
                  hint={localizedUi("Recommended 512×512 JPG, PNG, WebP or GIF.")}
                  value={image}
                  onChange={setImage}
                  maxEdge={512}
                  previewCircle
                />
                <div className="grid grid-cols-5 gap-1.5 pt-1" data-avatar-shapes="">
                  {AVATAR_SHAPES.map((sh) => {
                    const active = (styleDraft.avatarShape ?? "circle") === sh.id;
                    return (
                      <button
                        key={sh.id}
                        type="button"
                        aria-pressed={active}
                        onClick={() => patchStyle({ avatarShape: sh.id as AvatarShape })}
                        className={`flex flex-col items-center gap-1 rounded-lg border px-1 py-1.5 text-[11px] font-semibold ${
                          active
                            ? "border-accent bg-accent/15 text-ink"
                            : "border-line bg-panel-2 text-mist hover:text-ink"
                        }`}
                      >
                        {/* The shape itself, so nobody has to guess what "Arch" means. */}
                        <span
                          aria-hidden="true"
                          className={`h-6 w-6 ${active ? "bg-accent" : "bg-current opacity-60"}`}
                          style={computeAvatarShapeStyle(sh.id)}
                        />
                        <span className="max-w-full truncate">{sh.label}</span>
                      </button>
                    );
                  })}
                </div>
              </div>

              {/* #21 Formatted Bio */}
              <Field label="About Me (supports **bold**, ||spoilers||, `code`, > quote, :shortcode:)">
                <textarea
                  value={bio}
                  onChange={(e) => setBio(e.target.value.slice(0, LIMITS.bio))}
                  maxLength={LIMITS.bio}
                  rows={3}
                  placeholder="Tell people about yourself — try ||secret|| or :nitro_fire:"
                  className="mc-textarea resize-none"
                />
                <Counter n={bio.length} max={LIMITS.bio} />
              </Field>

              {/* #20 Multi-Link Social Chips */}
              <div className="rounded-xl border border-line bg-panel-2/60 p-3 space-y-2">
                <span className="inline-flex items-center gap-1.5 text-xs font-bold uppercase tracking-wider text-ink">
                  <GlobeTranslateIcon size={13} className="text-accent" />
                  <span>Social Links ({(styleDraft.socialLinks ?? []).length}/6)</span>
                </span>
                <div className="flex flex-wrap gap-1.5">
                  {(styleDraft.socialLinks ?? []).map((l, idx) => (
                    <span
                      key={idx}
                      className="inline-flex items-center gap-1 rounded-full border border-line bg-panel px-2.5 py-1 text-xs"
                    >
                      <span>{l.label}</span>
                      <button
                        type="button"
                        onClick={() =>
                          patchStyle({
                            socialLinks: (styleDraft.socialLinks ?? []).filter((_, i) => i !== idx),
                          })
                        }
                        className="ms-1 text-mist hover:text-danger"
                      >
                        ×
                      </button>
                    </span>
                  ))}
                </div>
                {(styleDraft.socialLinks ?? []).length < 6 && (
                  <div className="grid grid-cols-[90px_1fr_1.2fr_auto] gap-1.5">
                    <select
                      value={newSocialPlatform}
                      onChange={(e) =>
                        setNewSocialPlatform(
                          e.target.value as
                            | "github"
                            | "x"
                            | "instagram"
                            | "youtube"
                            | "spotify"
                            | "website"
                        )
                      }
                      className="mc-input px-2 py-1 text-xs"
                    >
                      <option value="github">GitHub</option>
                      <option value="x">X</option>
                      <option value="instagram">IG</option>
                      <option value="youtube">YouTube</option>
                      <option value="spotify">Spotify</option>
                      <option value="website">Web</option>
                    </select>
                    <input
                      value={newSocialLabel}
                      onChange={(e) => setNewSocialLabel(e.target.value.slice(0, 30))}
                      placeholder="Handle / Label"
                      className="mc-input px-2 py-1 text-xs"
                    />
                    <input
                      value={newSocialUrl}
                      onChange={(e) => setNewSocialUrl(e.target.value.slice(0, 200))}
                      placeholder="https://..."
                      className="mc-input px-2 py-1 text-xs"
                    />
                    <button
                      type="button"
                      onClick={() => {
                        if (!newSocialLabel.trim() || !/^https?:\/\//i.test(newSocialUrl.trim())) {
                          toastBad("Enter a label and https:// URL");
                          return;
                        }
                        patchStyle({
                          socialLinks: [
                            ...(styleDraft.socialLinks ?? []),
                            {
                              platform: newSocialPlatform,
                              label: newSocialLabel.trim(),
                              url: newSocialUrl.trim(),
                            },
                          ],
                        });
                        setNewSocialLabel("");
                        setNewSocialUrl("");
                      }}
                      className="rounded-lg bg-accent px-2.5 py-1 text-xs font-bold text-white"
                    >
                      Add
                    </button>
                  </div>
                )}
              </div>

              <div className="grid gap-3 sm:grid-cols-2">
                <Field label={localizedUi("Location")}>
                  <input
                    value={location}
                    onChange={(e) => setLocation(e.target.value.slice(0, LIMITS.location))}
                    maxLength={LIMITS.location}
                    placeholder="London, UK"
                    className="mc-input"
                  />
                </Field>
                <Field label={localizedUi("Website")}>
                  <input
                    value={website}
                    onChange={(e) => setWebsite(e.target.value.slice(0, LIMITS.website))}
                    maxLength={LIMITS.website}
                    placeholder="https://yoursite.com"
                    inputMode="url"
                    autoCapitalize="none"
                    className="mc-input"
                  />
                  {websiteWarning && (
                    <p className="mt-1 text-xs text-danger">
                      <PersianText text={"Add https:// so it opens as a link."} />
                    </p>
                  )}
                </Field>
              </div>
            </div>
          )}

          {/* SECTION 2: THEME, PATTERN BANNERS, CARD STYLE, ENTRANCE FX & NAMEPLATES */}
          {section === "appearance" && (
            <div className="space-y-5">
              <MediaUploadField
                label={localizedUi("Profile Banner")}
                hint={localizedUi("Upload a wide cover image (1200×480 recommended).")}
                value={bannerImage}
                onChange={setBannerImage}
                maxEdge={1200}
              />

              {/* #1 Gradient & Pattern Banners */}
              <div className="rounded-xl border border-line bg-panel-2/60 p-3 space-y-3">
                <div className="inline-flex items-center gap-1.5 text-xs font-bold uppercase tracking-wider text-ink">
                  <PaletteBoardIcon size={13} className="text-accent" />
                  <span>Gradient &amp; Pattern Banners (No Image Needed)</span>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  <label className="relative flex h-8 w-10 cursor-pointer items-center justify-center overflow-hidden rounded-lg border border-line bg-panel-2">
                    <input
                      type="color"
                      value={bannerColor || "#5865f2"}
                      onChange={(e) => {
                        setBannerColor(e.target.value);
                        patchStyle({ bannerGradientPreset: null });
                      }}
                      className="absolute inset-0 h-full w-full cursor-pointer opacity-0"
                    />
                    <span
                      className="h-full w-full"
                      style={{ backgroundColor: bannerColor || "#5865f2" }}
                    />
                  </label>
                  {BANNER_SWATCHES.map((hex) => (
                    <button
                      key={hex}
                      type="button"
                      onClick={() => {
                        setBannerColor(hex);
                        patchStyle({ bannerGradientPreset: null });
                      }}
                      aria-label={`Banner color ${hex}`}
                      className={`h-7 w-7 rounded-full border-2 transition-transform hover:scale-110 ${
                        bannerColor.toLowerCase() === hex && !styleDraft.bannerGradientPreset
                          ? "border-white ring-2 ring-accent"
                          : "border-transparent"
                      }`}
                      style={{ backgroundColor: hex }}
                    />
                  ))}
                </div>

                <div className="grid grid-cols-2 gap-1.5 sm:grid-cols-3">
                  {BANNER_GRADIENT_PRESETS.map((g) => (
                    <button
                      key={g.id}
                      type="button"
                      onClick={() => patchStyle({ bannerGradientPreset: g.id })}
                      className={`flex items-center gap-1.5 rounded-lg border px-2 py-1.5 text-[11px] font-semibold ${
                        styleDraft.bannerGradientPreset === g.id
                          ? "border-accent bg-accent/15 text-ink"
                          : "border-line bg-panel text-mist"
                      }`}
                    >
                      <span className="h-3.5 w-5 shrink-0 rounded" style={{ background: g.css }} />
                      <span className="truncate">{g.label}</span>
                    </button>
                  ))}
                </div>

                <div>
                  <div className="mb-1 text-[11px] text-fog">Pattern Overlay</div>
                  <div className="grid grid-cols-3 gap-1.5 sm:grid-cols-6">
                    {BANNER_PATTERNS.map((pat) => (
                      <button
                        key={pat.id}
                        type="button"
                        onClick={() => patchStyle({ bannerPattern: pat.id as BannerPatternId })}
                        className={`rounded-lg border py-1 text-[11px] font-semibold ${
                          (styleDraft.bannerPattern ?? "none") === pat.id
                            ? "border-accent bg-accent/15 text-ink"
                            : "border-line bg-panel text-mist"
                        }`}
                      >
                        {pat.label}
                      </button>
                    ))}
                  </div>
                </div>

                <div data-banner-motions="">
                  <div className="mb-1 text-[11px] text-fog">{localizedUi("Motion")}</div>
                  <div className="grid grid-cols-3 gap-1.5">
                    {BANNER_MOTIONS.map((m) => (
                      <button
                        key={m.id}
                        type="button"
                        aria-pressed={(styleDraft.bannerMotion ?? "none") === m.id}
                        onClick={() => patchStyle({ bannerMotion: m.id })}
                        className={`rounded-lg border py-1 text-[11px] font-semibold ${
                          (styleDraft.bannerMotion ?? "none") === m.id
                            ? "border-accent bg-accent/15 text-ink"
                            : "border-line bg-panel text-mist"
                        }`}
                      >
                        {m.label}
                      </button>
                    ))}
                  </div>
                  <p className="mt-1 text-[11px] text-fog">
                    {localizedUi("Drift slides the banner's colours slowly; Sparkle adds twinkling lights.")}
                  </p>
                </div>
              </div>

              {/* Two-Color Nitro Theme + #3 Card Style */}
              <div className="rounded-2xl border border-line bg-panel-2/70 p-3.5 space-y-3">
                <div className="flex items-center justify-between">
                  <div>
                    <div className="text-xs font-bold uppercase tracking-wider text-ink">
                      {localizedUi("Profile Theme & Card Style")}
                    </div>
                    <p className="text-[11px] text-fog">
                      Two-color Nitro frame, corner roundness, border glow &amp; banner blend
                    </p>
                  </div>
                  {(themePrimary || themeAccent) && (
                    <button
                      type="button"
                      onClick={() => {
                        setThemePrimary("");
                        setThemeAccent("");
                      }}
                      className="rounded-lg px-2 py-1 text-xs font-medium text-fog hover:text-ink"
                    >
                      {localizedUi("Clear theme")}
                    </button>
                  )}
                </div>

                <div className="grid grid-cols-2 gap-3">
                  <ColorPickerTile
                    label={localizedUi("Primary")}
                    value={themePrimary || "#5865f2"}
                    active={Boolean(themePrimary)}
                    onChange={(hex) => {
                      setThemePrimary(hex);
                      if (!themeAccent) setThemeAccent("#eb459e");
                    }}
                  />
                  <ColorPickerTile
                    label={localizedUi("Accent")}
                    value={themeAccent || "#eb459e"}
                    active={Boolean(themeAccent)}
                    onChange={(hex) => {
                      setThemeAccent(hex);
                      if (!themePrimary) setThemePrimary("#5865f2");
                    }}
                  />
                </div>

                <div className="grid grid-cols-2 gap-1.5 sm:grid-cols-4">
                  {PROFILE_THEME_PRESETS.map((preset) => {
                    const selected =
                      themePrimary.toLowerCase() === preset.primary &&
                      themeAccent.toLowerCase() === preset.accent;
                    return (
                      <button
                        key={preset.id}
                        type="button"
                        onClick={() => {
                          setThemePrimary(preset.primary);
                          setThemeAccent(preset.accent);
                        }}
                        className={`flex items-center gap-2 rounded-xl border px-2.5 py-1.5 text-start text-[11px] font-medium ${
                          selected
                            ? "border-accent bg-accent/10 text-ink"
                            : "border-line/70 bg-panel hover:bg-hover"
                        }`}
                      >
                        <span
                          className="h-4 w-4 shrink-0 rounded-full"
                          style={{
                            background: `linear-gradient(135deg, ${preset.primary}, ${preset.accent})`,
                          }}
                        />
                        <span className="truncate">{localizedUi(preset.label)}</span>
                      </button>
                    );
                  })}
                </div>

                {/* #3 Card Roundness + Glow + Banner Blend */}
                <div className="grid grid-cols-3 gap-1.5 pt-1">
                  {CARD_RADIUS_PRESETS.map((cr) => (
                    <button
                      key={cr.id}
                      type="button"
                      onClick={() => patchStyle({ cardRadius: cr.id as CardRadiusPreset })}
                      className={`rounded-lg border py-1 text-xs font-semibold ${
                        (styleDraft.cardRadius ?? "default") === cr.id
                          ? "border-accent bg-accent/15 text-ink"
                          : "border-line bg-panel text-mist"
                      }`}
                    >
                      {cr.label} Corners
                    </button>
                  ))}
                </div>
                {/* A frame around the whole card, and how heavy it is. */}
                <div className="pt-1.5" data-card-frames="">
                  <div className="mb-1 text-[11px] text-fog">{localizedUi("Card frame")}</div>
                  <div className="grid grid-cols-3 gap-1.5">
                    {CARD_FRAMES.map((fr) => {
                      const active = (styleDraft.cardFrame ?? "none") === fr.id;
                      return (
                        <button
                          key={fr.id}
                          type="button"
                          aria-pressed={active}
                          onClick={() => patchStyle({ cardFrame: fr.id })}
                          className={`flex items-center gap-2 rounded-lg border px-2 py-1.5 text-[11px] font-semibold ${
                            active
                              ? "border-accent bg-accent/15 text-ink"
                              : "border-line bg-panel text-mist hover:text-ink"
                          }`}
                        >
                          <FrameSwatch
                            frame={fr.id}
                            accent={frameAccent}
                            second={themePrimary || `color-mix(in srgb, ${frameAccent} 42%, #ffffff)`}
                          />
                          <span className="truncate">{fr.label}</span>
                        </button>
                      );
                    })}
                  </div>
                  <div className="mt-1.5 flex items-center gap-1.5">
                    <span className="text-[11px] text-fog">{localizedUi("Thickness")}</span>
                    {CARD_FRAME_WIDTHS.map((fw) => {
                      const hasFrame = (styleDraft.cardFrame ?? "none") !== "none";
                      const active = hasFrame && (styleDraft.cardFrameWidth ?? "regular") === fw.id;
                      return (
                        <button
                          key={fw.id}
                          type="button"
                          disabled={!hasFrame}
                          aria-pressed={active}
                          onClick={() => patchStyle({ cardFrameWidth: fw.id })}
                          className={`rounded-lg border px-2.5 py-1 text-[11px] font-semibold disabled:cursor-not-allowed disabled:opacity-45 ${
                            active
                              ? "border-accent bg-accent/15 text-ink"
                              : "border-line bg-panel text-mist"
                          }`}
                        >
                          {fw.label}
                        </button>
                      );
                    })}
                  </div>
                </div>
                <div className="flex flex-wrap gap-4 pt-1 text-xs">
                  <label className="inline-flex cursor-pointer items-center gap-1.5">
                    <input
                      type="checkbox"
                      checked={Boolean(styleDraft.cardGlow)}
                      onChange={(e) => patchStyle({ cardGlow: e.target.checked })}
                      className="accent-accent"
                    />
                    Outer Card Glow
                  </label>
                  <label className="inline-flex cursor-pointer items-center gap-1.5">
                    <input
                      type="checkbox"
                      checked={Boolean(styleDraft.cardBlend)}
                      onChange={(e) => patchStyle({ cardBlend: e.target.checked })}
                      className="accent-accent"
                    />
                    Smooth Banner-to-Card Blend
                  </label>
                </div>
              </div>

              {/* #11 Profile Entrance Effects + #16 Member-list & DM Nameplates */}
              <div className="grid gap-3 sm:grid-cols-2">
                <div className="rounded-xl border border-line bg-panel-2/60 p-3 space-y-2">
                  <div className="inline-flex items-center gap-1.5 text-xs font-bold uppercase tracking-wider text-ink">
                    <VectorParticleShape variant="petal" size={13} className="text-pink-400" />
                    <span>Profile Entrance Effect</span>
                  </div>
                  <div className="grid grid-cols-2 gap-1.5">
                    {PROFILE_EFFECTS.map((fx) => (
                      <button
                        key={fx.id}
                        type="button"
                        onClick={() => patchStyle({ profileEffect: fx.id as ProfileEffectId })}
                        className={`inline-flex items-center gap-1.5 rounded-lg border px-2 py-1 text-start text-[11px] font-semibold ${
                          (styleDraft.profileEffect ?? "none") === fx.id
                            ? "border-accent bg-accent/15 text-ink"
                            : "border-line bg-panel text-mist"
                        }`}
                      >
                        <VectorParticleShape
                          variant={
                            fx.id === "sakura"
                              ? "petal"
                              : fx.id === "rain"
                                ? "droplet"
                                : fx.id === "starlight"
                                  ? "star"
                                  : "diamond"
                          }
                          size={11}
                          className="text-accent"
                        />
                        <span>{fx.label}</span>
                      </button>
                    ))}
                  </div>
                </div>

                <div className="rounded-xl border border-line bg-panel-2/60 p-3 space-y-2">
                  <div className="inline-flex items-center gap-1.5 text-xs font-bold uppercase tracking-wider text-ink">
                    <SparklePrismIcon size={13} className="text-indigo-400" />
                    <span>DM &amp; Member Nameplate</span>
                  </div>
                  <div className="grid grid-cols-2 gap-1.5">
                    {NAMEPLATE_STYLES.map((np) => (
                      <button
                        key={np.id}
                        type="button"
                        onClick={() => patchStyle({ nameplateStyle: np.id as NameplateStyleId })}
                        className={`rounded-lg border px-2 py-1 text-start text-[11px] font-semibold ${
                          (styleDraft.nameplateStyle ?? "none") === np.id
                            ? "border-accent bg-accent/15 text-ink"
                            : "border-line bg-panel text-mist"
                        }`}
                      >
                        {np.label}
                      </button>
                    ))}
                  </div>
                </div>
              </div>

              {/* #5 Animated Avatar Decorations */}
              <div>
                <div className="mb-2 flex items-center justify-between">
                  <span className="text-xs font-bold uppercase tracking-wider text-mist">
                    {localizedUi("Avatar Decoration")}
                  </span>
                  <label className="inline-flex cursor-pointer items-center gap-1.5 text-xs text-mist">
                    <input
                      type="checkbox"
                      checked={styleDraft.animateDecoration !== false}
                      onChange={(e) => patchStyle({ animateDecoration: e.target.checked })}
                      className="accent-accent"
                    />
                    Animate Ring
                  </label>
                </div>
                <div className="grid grid-cols-3 gap-2">
                  <button
                    type="button"
                    onClick={() => setAvatarDecoration("")}
                    className={`flex flex-col items-center gap-2 rounded-xl border p-2.5 text-center ${
                      avatarDecoration === ""
                        ? "border-accent bg-accent/10 text-ink ring-1 ring-accent"
                        : "border-line bg-panel-2/60 text-mist hover:bg-hover"
                    }`}
                  >
                    <Avatar
                      label={liveProfile.displayName || me.username}
                      src={liveProfile.image}
                      shape={styleDraft.avatarShape}
                      size={42}
                    />
                    <span className="line-clamp-1 text-[11px] font-semibold">
                      {localizedUi("None")}
                    </span>
                  </button>
                  {AVATAR_DECORATIONS.map((deco) => {
                    const selected = avatarDecoration === deco.id;
                    return (
                      <button
                        key={deco.id}
                        type="button"
                        onClick={() => setAvatarDecoration(deco.id)}
                        className={`flex flex-col items-center gap-2 rounded-xl border p-2.5 text-center ${
                          selected
                            ? "border-accent bg-accent/10 text-ink ring-1 ring-accent"
                            : "border-line bg-panel-2/60 text-mist hover:bg-hover"
                        }`}
                      >
                        <Avatar
                          label={liveProfile.displayName || me.username}
                          src={liveProfile.image}
                          size={42}
                          decoration={deco.id}
                          shape={styleDraft.avatarShape}
                          animateDecoration={styleDraft.animateDecoration !== false}
                        />
                        <span className="line-clamp-1 text-[11px] font-semibold">
                          {localizedUi(deco.label)}
                        </span>
                      </button>
                    );
                  })}
                </div>
              </div>
            </div>
          )}

          {/* SECTION 3: PRESENCE, RICHER STATUS, THOUGHT BUBBLE STYLES & LOCAL TIME */}
          {section === "status" && (
            <div className="space-y-5">
              <div>
                <div className="mb-2 text-xs font-bold uppercase tracking-wider text-mist">
                  {localizedUi("Online Presence")}
                </div>
                <div className="space-y-1.5">
                  {PRESENCE_MODES.map((mode) => {
                    const meta = PRESENCE_META[mode];
                    const selected = presenceStatus === mode;
                    return (
                      <button
                        key={mode}
                        type="button"
                        onClick={() => setPresenceStatus(mode)}
                        className={`flex w-full items-center gap-3 rounded-xl border px-3.5 py-2.5 text-start ${
                          selected
                            ? "border-accent bg-accent/10 ring-1 ring-accent"
                            : "border-line bg-panel-2/60 hover:bg-hover"
                        }`}
                      >
                        <PresenceGlyph mode={mode} size={14} />
                        <div className="min-w-0 flex-1">
                          <div className="text-[13px] font-semibold text-ink">
                            {localizedUi(meta.label)}
                          </div>
                          <div className="text-[11px] text-fog">
                            {localizedUi(meta.description)}
                          </div>
                        </div>
                      </button>
                    );
                  })}
                </div>
              </div>

              {/* #7 & #14 Custom Status + Color Chip + Thought Bubble Style */}
              <div className="rounded-2xl border border-line bg-panel-2/70 p-3.5 space-y-3">
                <div className="flex items-center justify-between">
                  <div>
                    <div className="text-xs font-bold uppercase tracking-wider text-ink">
                      {localizedUi("Custom Status & Bubble Style")}
                    </div>
                    <p className="text-[11px] text-fog">
                      {localizedUi("An emoji, a short line, a colour, and when it should clear itself.")}
                    </p>
                  </div>
                  {(status || statusEmoji) && (
                    <button
                      type="button"
                      onClick={() => {
                        setStatus("");
                        setStatusEmoji("");
                        setExpiryPreset("never");
                        setExpiryTouched(true);
                      }}
                      className="rounded-lg px-2 py-1 text-xs font-medium text-danger hover:bg-danger/10"
                    >
                      {localizedUi("Clear")}
                    </button>
                  )}
                </div>

                <div className="flex flex-wrap items-center gap-1.5">
                  {QUICK_STATUS_EMOJIS.map((em) => (
                    <button
                      key={em}
                      type="button"
                      onClick={() => setStatusEmoji((prev) => (prev === em ? "" : em))}
                      className={`flex h-8 w-8 items-center justify-center rounded-lg ${
                        statusEmoji === em
                          ? "bg-accent/20 ring-1 ring-accent scale-105"
                          : "bg-panel hover:bg-hover"
                      }`}
                    >
                      <CustomEmojiInline shortcode={em.slice(1, -1)} size={19} />
                    </button>
                  ))}
                </div>
                <EmojiTokenField
                  value={statusEmoji}
                  onChange={setStatusEmoji}
                  maxLength={LIMITS.emoji}
                  ariaLabel={localizedUi("Custom status emoji")}
                  className="max-w-xs"
                />

                <Field label={localizedUi("What's happening?")}>
                  <input
                    value={status}
                    onChange={(e) => setStatus(e.target.value.slice(0, LIMITS.status))}
                    maxLength={LIMITS.status}
                    placeholder={translateStaticLabel("What are you up to? (optional)")}
                    className="mc-input"
                  />
                  <Counter n={status.length} max={LIMITS.status} />
                </Field>

                <div className="grid grid-cols-2 gap-3">
                  <Field label={localizedUi("Clear after")}>
                    <select
                      value={expiryPreset}
                      onChange={(e) => {
                        setExpiryPreset(e.target.value as StatusExpiryPreset);
                        setExpiryTouched(true);
                      }}
                      className="mc-input"
                    >
                      {STATUS_EXPIRY_OPTIONS.map((opt) => (
                        <option key={opt.id} value={opt.id}>
                          {localizedUi(opt.label)}
                        </option>
                      ))}
                    </select>
                  </Field>

                  <Field label="Status Color Chip">
                    <div className="flex items-center gap-1.5 pt-1">
                      {["", "#10b981", "#f59e0b", "#ec4899", "#6366f1", "#ef4444"].map((c) => (
                        <button
                          key={c || "none"}
                          type="button"
                          onClick={() => patchStyle({ statusColor: c || null })}
                          className={`h-6 w-6 rounded-full border ${
                            (styleDraft.statusColor ?? "") === c
                              ? "ring-2 ring-accent border-white"
                              : "border-line"
                          }`}
                          style={{ backgroundColor: c || "transparent" }}
                          title={c || "No color chip"}
                        />
                      ))}
                    </div>
                  </Field>
                </div>

                <div>
                  <div className="mb-1 text-[11px] text-fog">Thought-Bubble Style</div>
                  <div className="grid grid-cols-2 gap-1.5 sm:grid-cols-4">
                    {STATUS_BUBBLE_STYLES.map((bs) => (
                      <button
                        key={bs.id}
                        type="button"
                        onClick={() => patchStyle({ statusBubbleStyle: bs.id as StatusBubbleStyle })}
                        className={`rounded-lg border py-1.5 text-xs font-semibold ${
                          (styleDraft.statusBubbleStyle ?? "classic") === bs.id
                            ? "border-accent bg-accent/15 text-ink"
                            : "border-line bg-panel text-mist"
                        }`}
                      >
                        {bs.label}
                      </button>
                    ))}
                  </div>
                </div>
              </div>

              {/* #19 Local Time & Quiet-Hours Badge */}
              <div className="rounded-xl border border-line bg-panel-2/60 p-3.5 space-y-2.5">
                <div className="flex items-center justify-between">
                  <div>
                    <div className="inline-flex items-center gap-1.5 text-xs font-bold uppercase tracking-wider text-ink">
                      <ClockTimerIcon size={13} className="text-accent" />
                      <span>Local Time &amp; Quiet Hours Badge</span>
                    </div>
                    <p className="text-[11px] text-fog">
                      Shows your local clock and automatic “Sleeping · Quiet hours” pill
                    </p>
                  </div>
                  <input
                    type="checkbox"
                    checked={Boolean(styleDraft.showLocalTime)}
                    onChange={(e) => {
                      const checked = e.target.checked;
                      const tz =
                        styleDraft.timeZone ||
                        Intl.DateTimeFormat().resolvedOptions().timeZone ||
                        "UTC";
                      patchStyle({ showLocalTime: checked, timeZone: tz });
                    }}
                    className="h-4 w-4 accent-accent"
                  />
                </div>
                {styleDraft.showLocalTime && (
                  <div className="flex gap-2">
                    <input
                      value={styleDraft.timeZone ?? ""}
                      onChange={(e) => patchStyle({ timeZone: e.target.value })}
                      placeholder="Europe/London"
                      className="mc-input text-xs"
                    />
                    <button
                      type="button"
                      onClick={() =>
                        patchStyle({
                          timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC",
                        })
                      }
                      className="shrink-0 rounded-xl border border-line bg-panel px-3 text-xs font-semibold hover:bg-hover"
                    >
                      Auto-Detect
                    </button>
                  </div>
                )}
              </div>
            </div>
          )}

          {/* SECTION 4: SHOWCASE, ANTHEM CHORUS PICKER, LYRIC QUOTE, STORY HIGHLIGHTS & GUESTBOOK */}
          {section === "showcase" && (
            <div className="space-y-4">
              {/* #9 & #24 Anthem 15s Chorus Picker + Hover Preview */}
              <div className="rounded-xl border border-line bg-panel-2/60 p-3.5 space-y-2.5">
                <div className="flex items-center justify-between">
                  <span className="inline-flex items-center gap-1.5 text-xs font-bold uppercase tracking-wider text-emerald-400">
                    <MusicNoteIcon size={13} />
                    <span>Anthem 15s Chorus Picker &amp; Hover Preview</span>
                  </span>
                  <label className="inline-flex cursor-pointer items-center gap-1.5 text-xs text-mist">
                    <input
                      type="checkbox"
                      checked={Boolean(styleDraft.anthemHoverPreview)}
                      onChange={(e) => patchStyle({ anthemHoverPreview: e.target.checked })}
                      className="accent-accent"
                    />
                    Play on Hover
                  </label>
                </div>
                <p className="text-[11px] text-fog">
                  {me.anthemTrack
                    ? `Current Anthem: ${me.anthemTrack.title} — ${me.anthemTrack.artist}`
                    : "Pin any track as your Anthem from the Music tab, then pick its best 15s hook below:"}
                </p>
                <Slider
                  label="Chorus Start Offset"
                  value={Math.floor((styleDraft.anthemStartMs ?? 0) / 1000)}
                  min={0}
                  max={180}
                  valueText={`${Math.floor((styleDraft.anthemStartMs ?? 0) / 1000)}s (+15s hook)`}
                  onChange={(next) => patchStyle({ anthemStartMs: next * 1000 })}
                />
              </div>

              {/* #22 Pinned Synced-Lyric Quote Card */}
              <div className="rounded-xl border border-line bg-panel-2/60 p-3.5 space-y-2">
                <div className="flex items-center justify-between">
                  <span className="inline-flex items-center gap-1.5 text-xs font-bold uppercase tracking-wider text-fuchsia-300">
                    <LyricsQuoteIcon size={13} />
                    <span>Pinned Lyric Quote Card</span>
                  </span>
                  {styleDraft.lyricQuote && (
                    <button
                      type="button"
                      onClick={() => patchStyle({ lyricQuote: null })}
                      className="text-[11px] text-danger hover:underline"
                    >
                      Remove
                    </button>
                  )}
                </div>
                <input
                  value={styleDraft.lyricQuote?.line ?? ""}
                  onChange={(e) => {
                    const line = e.target.value.slice(0, 180);
                    if (!line.trim()) {
                      patchStyle({ lyricQuote: null });
                      return;
                    }
                    patchStyle({
                      lyricQuote: {
                        line,
                        trackId:
                          styleDraft.lyricQuote?.trackId ||
                          me.anthemTrack?.trackId ||
                          "demo-neon-rain",
                        provider:
                          styleDraft.lyricQuote?.provider ||
                          me.anthemTrack?.provider ||
                          "matchat",
                        title:
                          styleDraft.lyricQuote?.title ||
                          me.anthemTrack?.title ||
                          "Neon Rain",
                        artist:
                          styleDraft.lyricQuote?.artist ||
                          me.anthemTrack?.artist ||
                          "MatChat Studio",
                        audioUrl:
                          styleDraft.lyricQuote?.audioUrl ||
                          me.anthemTrack?.sourceUrl ||
                          "/demo-audio/neon-rain.wav",
                        timestampMs: styleDraft.lyricQuote?.timestampMs ?? 12_000,
                      },
                    });
                  }}
                  placeholder="Type a favourite lyric line to pin on your card…"
                  className="mc-input text-xs"
                />
                {styleDraft.lyricQuote && (
                  <div className="grid grid-cols-3 gap-2">
                    <input
                      value={styleDraft.lyricQuote.title}
                      onChange={(e) =>
                        patchStyle({
                          lyricQuote: { ...styleDraft.lyricQuote!, title: e.target.value },
                        })
                      }
                      placeholder="Song title"
                      className="mc-input text-xs"
                    />
                    <input
                      value={styleDraft.lyricQuote.artist}
                      onChange={(e) =>
                        patchStyle({
                          lyricQuote: { ...styleDraft.lyricQuote!, artist: e.target.value },
                        })
                      }
                      placeholder="Artist"
                      className="mc-input text-xs"
                    />
                    <input
                      type="number"
                      min={0}
                      max={600}
                      value={Math.floor(styleDraft.lyricQuote.timestampMs / 1000)}
                      onChange={(e) =>
                        patchStyle({
                          lyricQuote: {
                            ...styleDraft.lyricQuote!,
                            timestampMs: Math.max(0, Number(e.target.value) * 1000),
                          },
                        })
                      }
                      placeholder="Sec"
                      className="mc-input text-xs"
                    />
                  </div>
                )}
              </div>

              {/* #8 Extended Showcase */}
              <div className="rounded-xl border border-line bg-panel-2/60 p-3.5 space-y-2">
                <span className="inline-flex items-center gap-1.5 text-xs font-bold uppercase tracking-wider text-amber-300">
                  <StarBadgeIcon size={13} />
                  <span>Extended Showcase ({(styleDraft.showcase ?? []).length}/6)</span>
                </span>
                <div className="grid grid-cols-2 gap-1.5">
                  {(styleDraft.showcase ?? []).map((it) => (
                    <div
                      key={it.id}
                      className="flex items-center justify-between rounded-lg border border-line bg-panel px-2.5 py-1.5 text-xs"
                    >
                      <span className="truncate font-semibold">{it.title}</span>
                      <button
                        type="button"
                        onClick={() =>
                          patchStyle({
                            showcase: (styleDraft.showcase ?? []).filter((x) => x.id !== it.id),
                          })
                        }
                        className="ms-1 text-mist hover:text-danger"
                      >
                        ×
                      </button>
                    </div>
                  ))}
                </div>
                {(styleDraft.showcase ?? []).length < 6 && (
                  <div className="grid grid-cols-[88px_1fr_1fr_auto] gap-1.5">
                    <select
                      value={newShowcaseKind}
                      onChange={(e) =>
                        setNewShowcaseKind(
                          e.target.value as "song" | "game" | "playlist" | "badge"
                        )
                      }
                      className="mc-input px-2 py-1 text-xs"
                    >
                      <option value="song">Song</option>
                      <option value="game">Game</option>
                      <option value="playlist">Playlist</option>
                      <option value="badge">Badge</option>
                    </select>
                    <input
                      value={newShowcaseTitle}
                      onChange={(e) => setNewShowcaseTitle(e.target.value.slice(0, 60))}
                      placeholder="Title (e.g. Chess 1850)"
                      className="mc-input px-2 py-1 text-xs"
                    />
                    <input
                      value={newShowcaseSub}
                      onChange={(e) => setNewShowcaseSub(e.target.value.slice(0, 60))}
                      placeholder="Subtitle"
                      className="mc-input px-2 py-1 text-xs"
                    />
                    <button
                      type="button"
                      onClick={() => {
                        if (!newShowcaseTitle.trim()) return;
                        patchStyle({
                          showcase: [
                            ...(styleDraft.showcase ?? []),
                            {
                              id: `sc_${Date.now().toString(36)}`,
                              kind: newShowcaseKind,
                              title: newShowcaseTitle.trim(),
                              subtitle: newShowcaseSub.trim() || null,
                            },
                          ],
                        });
                        setNewShowcaseTitle("");
                        setNewShowcaseSub("");
                      }}
                      className="rounded-lg bg-accent px-2.5 py-1 text-xs font-bold text-white"
                    >
                      Pin
                    </button>
                  </div>
                )}
              </div>

              {/* #23 Story Highlights */}
              <div className="rounded-xl border border-line bg-panel-2/60 p-3.5 space-y-2">
                <span className="inline-flex items-center gap-1.5 text-xs font-bold uppercase tracking-wider text-ink">
                  <CameraStoryIcon size={13} className="text-accent" />
                  <span>Story Highlights ({(styleDraft.storyHighlights ?? []).length}/8)</span>
                </span>
                <div className="flex flex-wrap gap-1.5">
                  {(styleDraft.storyHighlights ?? []).map((h) => (
                    <span
                      key={h.id}
                      className="inline-flex items-center gap-1 rounded-full border border-line bg-panel px-2.5 py-1 text-xs"
                    >
                      <SparklePrismIcon size={12} className="text-accent" />
                      <span>{h.title}</span>
                      <button
                        type="button"
                        onClick={() =>
                          patchStyle({
                            storyHighlights: (styleDraft.storyHighlights ?? []).filter(
                              (x) => x.id !== h.id
                            ),
                          })
                        }
                        className="text-mist hover:text-danger"
                      >
                        ×
                      </button>
                    </span>
                  ))}
                </div>
                {(styleDraft.storyHighlights ?? []).length < 8 && (
                  <div className="grid grid-cols-[52px_1fr_1.2fr_auto] gap-1.5">
                    <input
                      value={newHighlightEmoji}
                      onChange={(e) => setNewHighlightEmoji(e.target.value.slice(0, 4))}
                      className="mc-input px-1.5 py-1 text-center text-xs"
                    />
                    <input
                      value={newHighlightTitle}
                      onChange={(e) => setNewHighlightTitle(e.target.value.slice(0, 32))}
                      placeholder="Highlight title"
                      className="mc-input px-2 py-1 text-xs"
                    />
                    <input
                      value={newHighlightCaption}
                      onChange={(e) => setNewHighlightCaption(e.target.value.slice(0, 120))}
                      placeholder="Caption / memory"
                      className="mc-input px-2 py-1 text-xs"
                    />
                    <button
                      type="button"
                      onClick={() => {
                        if (!newHighlightTitle.trim()) return;
                        patchStyle({
                          storyHighlights: [
                            ...(styleDraft.storyHighlights ?? []),
                            {
                              id: `hl_${Date.now().toString(36)}`,
                              title: newHighlightTitle.trim(),
                              emoji: newHighlightEmoji.trim() || "✨",
                              caption: newHighlightCaption.trim() || null,
                            },
                          ],
                        });
                        setNewHighlightTitle("");
                        setNewHighlightCaption("");
                      }}
                      className="rounded-lg bg-accent px-2.5 py-1 text-xs font-bold text-white"
                    >
                      Add
                    </button>
                  </div>
                )}
              </div>

              {/* #26 Guestbook Toggle */}
              <label className="flex cursor-pointer items-center justify-between rounded-xl border border-line bg-panel-2/60 px-3.5 py-2.5 text-xs font-semibold">
                <span className="inline-flex items-center gap-1.5">
                  <PenComposeIcon size={13} className="text-pink-400" />
                  <span>Allow Vibe Reactions &amp; Mini Guestbook Signatures on Full Profile</span>
                </span>
                <input
                  type="checkbox"
                  checked={styleDraft.guestbookEnabled !== false}
                  onChange={(e) => patchStyle({ guestbookEnabled: e.target.checked })}
                  className="h-4 w-4 accent-accent"
                />
              </label>
            </div>
          )}

          {/* SECTION 5: SECTION ORDER, PRIVACY TIERS & SAVED "LOOKS" OUTFIT SLOTS */}
          {section === "layout" && (
            <div className="space-y-4">
              {/* Ready-made looks: every visual choice set together, in one tap. */}
              <div className="space-y-2.5 rounded-xl border border-line bg-panel-2/60 p-3.5" data-starter-looks="">
                <div className="flex items-center justify-between gap-2">
                  <div className="inline-flex items-center gap-1.5 text-xs font-bold uppercase tracking-wider text-ink">
                    <SparklePrismIcon size={13} className="text-accent" />
                    <span>{localizedUi("Ready-made looks")}</span>
                  </div>
                  <button
                    type="button"
                    data-surprise-look=""
                    onClick={() => applySavedLook(randomLook())}
                    className="shrink-0 rounded-lg border border-line bg-panel px-2.5 py-1 text-[11px] font-semibold text-ink hover:border-accent"
                  >
                    {localizedUi("Surprise me")}
                  </button>
                </div>
                <p className="text-[11px] text-fog">
                  {localizedUi("Pick one to try it in the preview. Nothing changes on your profile until you save.")}
                </p>
                <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
                  {STARTER_LOOKS.map((look) => (
                    <StarterLookTile key={look.id} look={look} onPick={() => applySavedLook(look)} />
                  ))}
                </div>
              </div>

              {/* #13 Saved "Looks" Outfit Slots */}
              <div className="rounded-xl border border-fuchsia-500/25 bg-fuchsia-500/5 p-3.5 space-y-2.5">
                <div className="inline-flex items-center gap-1.5 text-xs font-bold uppercase tracking-wider text-fuchsia-300">
                  <SparklePrismIcon size={13} />
                  <span>Saved “Looks” Outfit Slots ({(styleDraft.savedLooks ?? []).length}/4)</span>
                </div>
                <p className="text-[11px] text-fog">
                  Save complete theme + banner + decoration + font + status presets and swap in 1 tap!
                </p>
                <div className="flex gap-2">
                  <input
                    value={lookNameDraft}
                    onChange={(e) => setLookNameDraft(e.target.value.slice(0, 32))}
                    placeholder="e.g. Late Night Lo-Fi, Work Mode…"
                    className="mc-input text-xs"
                  />
                  <button
                    type="button"
                    onClick={saveCurrentLook}
                    className="shrink-0 rounded-xl bg-accent px-3 py-1.5 text-xs font-bold text-white"
                  >
                    Save Look
                  </button>
                </div>
                <div className="grid grid-cols-2 gap-2">
                  {(styleDraft.savedLooks ?? []).map((look) => (
                    <div
                      key={look.id}
                      className="flex items-center justify-between rounded-xl border border-line bg-panel p-2.5 text-xs"
                    >
                      <button
                        type="button"
                        onClick={() => applySavedLook(look)}
                        className="flex min-w-0 flex-1 items-center gap-2 text-start font-semibold hover:text-accent"
                      >
                        <span
                          className="h-4 w-4 shrink-0 rounded-full"
                          style={{
                            background: `linear-gradient(135deg, ${look.themePrimary || "#5865f2"}, ${look.themeAccent || "#eb459e"})`,
                          }}
                        />
                        <span className="truncate">{look.name}</span>
                      </button>
                      <button
                        type="button"
                        onClick={() =>
                          patchStyle({
                            savedLooks: (styleDraft.savedLooks ?? []).filter(
                              (l) => l.id !== look.id
                            ),
                          })
                        }
                        className="ms-1 text-mist hover:text-danger"
                      >
                        ×
                      </button>
                    </div>
                  ))}
                </div>
              </div>

              {/* #6 Reorder or Hide Popout Sections */}
              <div className="rounded-xl border border-line bg-panel-2/60 p-3.5 space-y-2">
                <div className="inline-flex items-center gap-1.5 text-xs font-bold uppercase tracking-wider text-ink">
                  <SlidersFxIcon size={13} className="text-accent" />
                  <span>Reorder or Hide Popout Sections</span>
                </div>
                <div className="space-y-1.5">
                  {orderedSections.map((sec, idx) => {
                    const hidden = (styleDraft.hiddenSections ?? []).includes(sec);
                    return (
                      <div
                        key={sec}
                        className="flex items-center justify-between rounded-lg border border-line bg-panel px-3 py-1.5 text-xs"
                      >
                        <label className="inline-flex cursor-pointer items-center gap-2 font-semibold capitalize">
                          <input
                            type="checkbox"
                            checked={!hidden}
                            onChange={() => toggleHideSection(sec)}
                            className="accent-accent"
                          />
                          <span className={hidden ? "line-through opacity-50" : ""}>{sec}</span>
                        </label>
                        <div className="flex gap-1">
                          <button
                            type="button"
                            disabled={idx === 0}
                            onClick={() => moveSection(sec, -1)}
                            className="rounded border border-line px-1.5 py-0.5 text-[10px] disabled:opacity-30"
                          >
                            ↑
                          </button>
                          <button
                            type="button"
                            disabled={idx === orderedSections.length - 1}
                            onClick={() => moveSection(sec, 1)}
                            className="rounded border border-line px-1.5 py-0.5 text-[10px] disabled:opacity-30"
                          >
                            ↓
                          </button>
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>

              {/* #17 Per-Section Privacy Tiers */}
              <div className="rounded-xl border border-line bg-panel-2/60 p-3.5 space-y-2">
                <div className="inline-flex items-center gap-1.5 text-xs font-bold uppercase tracking-wider text-ink">
                  <LockClosedIcon size={13} className="text-accent" />
                  <span>Per-Section Privacy Tiers</span>
                </div>
                <p className="text-[11px] text-fog">
                  Test how Contacts vs Strangers see your card using the toggle above the preview!
                </p>
                {(
                  [
                    ["status", "Custom Status Bubble"],
                    ["activity", "Live Music & Game Activity"],
                    ["localTime", "Local Time & Quiet Hours"],
                    ["mutuals", "Mutual Groups & Contacts"],
                  ] as const
                ).map(([key, label]) => (
                  <div key={key} className="flex items-center justify-between text-xs">
                    <span>{label}</span>
                    <select
                      value={styleDraft.sectionVisibility?.[key] ?? "everyone"}
                      onChange={(e) =>
                        patchStyle({
                          sectionVisibility: {
                            ...(styleDraft.sectionVisibility ?? {}),
                            [key]: e.target.value as "everyone" | "contacts",
                          },
                        })
                      }
                      className="rounded-lg border border-line bg-panel px-2 py-1 text-xs"
                    >
                      <option value="everyone">Everyone</option>
                      <option value="contacts">Contacts Only</option>
                    </select>
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>

        {/*
          RIGHT COLUMN: Live Discord Preview + "How others see it" Toggle.
          On a wide window it stays put while the settings scroll: the preview
          used to scroll away with them, so by the time you reached the avatar
          shapes or the card frames there was nothing left to preview them on.
        */}
        <div
          className="flex flex-col items-center justify-start bg-panel-2/40 p-5 lg:sticky lg:top-0 lg:max-h-[76vh] lg:self-start lg:overflow-y-auto"
          data-profile-preview-pane=""
        >
          <div className="mb-2 flex w-full max-w-[340px] items-center justify-between">
            <span className="text-[11px] font-bold uppercase tracking-wider text-fog">
              {localizedUi("How Others See It")}
            </span>
            <div className="inline-flex rounded-lg bg-panel-2 p-0.5 text-[11px]">
              <button
                type="button"
                onClick={() => setPreviewMode("popout")}
                className={`rounded-md px-2.5 py-1 font-semibold transition-colors ${
                  previewMode === "popout"
                    ? "bg-accent text-white"
                    : "text-mist hover:text-ink"
                }`}
              >
                {localizedUi("Popout")}
              </button>
              <button
                type="button"
                onClick={() => setPreviewMode("full")}
                className={`rounded-md px-2.5 py-1 font-semibold transition-colors ${
                  previewMode === "full"
                    ? "bg-accent text-white"
                    : "text-mist hover:text-ink"
                }`}
              >
                {localizedUi("Full Header")}
              </button>
            </div>
          </div>

          {/* #10 & #17 Viewer Perspective Switcher */}
          <div className="mb-3 flex w-full max-w-[340px] items-center justify-between rounded-xl border border-line/60 bg-panel/80 px-2.5 py-1.5 text-[11px]">
            <span className="text-fog">Viewing as:</span>
            <div className="flex gap-1">
              {(
                [
                  ["self", "You"],
                  ["contact", "Contact"],
                  ["stranger", "Stranger"],
                ] as const
              ).map(([role, label]) => (
                <button
                  key={role}
                  type="button"
                  onClick={() => setViewerRole(role)}
                  className={`rounded-md px-2 py-0.5 font-semibold ${
                    viewerRole === role
                      ? "bg-accent/20 text-accent"
                      : "text-mist hover:text-ink"
                  }`}
                >
                  {label}
                </button>
              ))}
            </div>
          </div>

          {previewMode === "popout" ? (
            <DiscordProfileCardView profile={liveProfile} preview />
          ) : (
            <FullModalMiniPreview profile={liveProfile} />
          )}
        </div>
      </div>

      {/* Bottom Save / Unsaved Changes Bar */}
      <div className="flex flex-wrap items-center justify-between gap-3 border-t border-line/60 bg-panel-2/80 px-5 py-3.5">
        <div className="min-w-0 text-xs">
          {error ? (
            <span className="font-medium text-danger">
              {(error as Error)?.message ?? "Couldn't save your profile."}
            </span>
          ) : hasChanges ? (
            <span className="font-medium text-ink">
              {localizedUi("Careful — you have unsaved changes!")}
            </span>
          ) : (
            <span className="text-fog">
              {localizedUi("Your profile is up to date.")}
            </span>
          )}
        </div>

        <div className="flex items-center gap-2.5 ms-auto">
          {hasChanges && !saving && (
            <button
              type="button"
              onClick={resetAll}
              className="rounded-xl px-3.5 py-2 text-xs font-semibold text-mist transition-colors hover:bg-hover-2 hover:text-ink"
            >
              {localizedUi("Reset")}
            </button>
          )}
          {/*
            With nothing to save this is not a call to action, so it does not
            wear the call-to-action colour: it was a full green gradient button
            saying there were no changes, which looked pressable and did
            nothing. It turns into the accent button the moment there is a
            change — the colour itself is the "you have unsaved edits" signal.
          */}
          <button
            type="button"
            onClick={save}
            disabled={saving || !hasChanges}
            data-profile-save={hasChanges ? "dirty" : "clean"}
            className={`rounded-xl px-5 py-2.5 text-[13px] font-semibold transition-colors active:scale-[0.99] ${
              hasChanges || saving
                ? "bg-gradient-to-r from-accent to-accent-strong text-white shadow-md hover:shadow-lg disabled:opacity-55"
                : "cursor-default border border-line bg-transparent text-fog"
            }`}
          >
            {saving
              ? localizedUi("Saving…")
              : hasChanges
                ? localizedUi("Save changes")
                : localizedUi("Saved")}
          </button>
        </div>
      </div>
    </div>
  );
}

function FullModalMiniPreview({ profile }: { profile: ProfileSummary }) {
  const t = useUiText();
  const pStyle = profile.profileStyle ?? null;
  const theme = computeDiscordThemeStyles({
    themePrimary: profile.themePrimary,
    themeAccent: profile.themeAccent,
    bannerColor: profile.bannerColor,
    seed: profile.id,
    style: pStyle,
  });
  const name = userLabel(profile);
  const cutout = theme.hasCustomTheme ? "#16171d" : "var(--color-panel)";

  return (
    <div
      className={`relative w-full max-w-[360px] shadow-2xl ${
        theme.hasCustomTheme
          ? "text-custom-ink"
          : "border border-line/70 bg-panel text-ink"
      } ${theme.frame?.className ?? ""}`}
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
        <DiscordBanner
          bannerImage={profile.bannerImage}
          bannerColor={profile.bannerColor}
          themePrimary={profile.themePrimary}
          themeAccent={profile.themeAccent}
          bannerPattern={pStyle?.bannerPattern}
          bannerGradientPreset={pStyle?.bannerGradientPreset}
          bannerMotion={pStyle?.bannerMotion}
          cardBlend={Boolean(pStyle?.cardBlend)}
          heightClass="h-32"
        />
        <div className="px-4 pb-4">
          <div className="-mt-11 flex items-end gap-2.5">
            <div
              className="shrink-0 p-[5px]"
              style={{
                backgroundColor: cutout,
                borderRadius: avatarCutoutRadius(pStyle?.avatarShape),
              }}
            >
              <Avatar
                label={name}
                src={profile.image}
                size={84}
                online={profile.isOnline}
                presence={resolveBadgePresence(profile)}
                showOfflinePresence
                decoration={profile.avatarDecoration}
                shape={pStyle?.avatarShape}
                animateDecoration={pStyle?.animateDecoration !== false}
                cutoutColor={cutout}
              />
            </div>
            {(profile.status || profile.statusEmoji) && (
              <div className="mb-1 min-w-0">
                <DiscordThoughtBubble
                  status={profile.status}
                  emoji={profile.statusEmoji}
                  expiresAt={profile.statusExpiresAt}
                  statusColor={pStyle?.statusColor}
                  bubbleStyle={pStyle?.statusBubbleStyle}
                  surfaceStyle={theme.hasCustomTheme ? theme.innerPanelStyle : undefined}
                  compact
                />
              </div>
            )}
          </div>

          <div className="mt-2.5 flex items-start justify-between gap-2">
            <div className="min-w-0">
              <div className="flex items-center gap-1.5">
                <div
                  style={computeDisplayNameStyle(pStyle, undefined, { animated: true })}
                  className="truncate text-[18px] font-bold"
                >
                  {name}
                </div>
                <EmojiStatusBadge emojiStatus={profile.emojiStatus} size={16} />
              </div>
              {pStyle?.tagline ? (
                <p className="mt-0.5 break-words text-[13px] leading-snug opacity-90" data-profile-tagline="">
                  {pStyle.tagline}
                </p>
              ) : null}
              <div className="text-xs opacity-75">
                @{profile.username}
                {profile.pronouns ? ` • ${profile.pronouns}` : ""} •{" "}
                {formatPresenceLabel(profile, t)}
              </div>
            </div>
            <DiscordBadgeRow
              badges={profile.badges}
              surfaceStyle={theme.hasCustomTheme ? theme.innerPanelStyle : undefined}
            />
          </div>

          <div
            className={`mt-3 rounded-xl border p-3 ${
              theme.hasCustomTheme ? "" : "border-line bg-panel-2"
            }`}
            style={theme.hasCustomTheme ? theme.innerPanelStyle : undefined}
          >
            <div className="mb-2 flex gap-4 border-b border-white/10 pb-2 text-xs font-semibold">
              <span className="border-b-2 border-current pb-1">
                {t("About Me")}
              </span>
              <span className="opacity-60">{t("Activity")}</span>
              <span className="opacity-60">{t("Mutual Groups")}</span>
            </div>
            {profile.bio ? (
              <FormattedBioBlock bio={profile.bio} />
            ) : (
              <p className="text-xs opacity-70">{t("No bio yet")}</p>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}

function SectionPill({
  active,
  onClick,
  children,
}: {
  active: boolean;
  onClick: () => void;
  children: React.ReactNode;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      className={`rounded-lg py-2 text-xs font-semibold transition-colors ${
        active
          ? "bg-panel text-ink shadow-sm"
          : "text-mist hover:text-ink"
      }`}
    >
      {children}
    </button>
  );
}

function ColorPickerTile({
  label,
  value,
  active,
  onChange,
}: {
  label: string;
  value: string;
  active: boolean;
  onChange: (hex: string) => void;
}) {
  return (
    <label className="flex cursor-pointer items-center gap-2.5 rounded-xl border border-line bg-panel px-3 py-2 transition-colors hover:bg-hover">
      <span className="relative h-7 w-7 shrink-0 overflow-hidden rounded-lg border border-white/20 shadow-inner">
        <input
          type="color"
          value={value}
          onChange={(e) => onChange(e.target.value)}
          className="absolute inset-0 h-full w-full cursor-pointer opacity-0"
        />
        <span
          className="block h-full w-full"
          style={{ backgroundColor: value }}
        />
      </span>
      <span className="min-w-0 flex-1">
        <span className="block text-[11px] font-semibold text-ink">{label}</span>
        <span className="block font-mono text-[10px] uppercase text-fog">
          {active ? value : "Default"}
        </span>
      </span>
    </label>
  );
}

function MediaUploadField({
  label,
  hint,
  value,
  onChange,
  maxEdge,
  previewCircle = false,
}: {
  label: string;
  hint: string;
  value: string;
  onChange: (next: string) => void;
  maxEdge: number;
  previewCircle?: boolean;
}) {
  const localizedUi = useUiText();
  const inputRef = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  const [progress, setProgress] = useState(0);
  const [showUrl, setShowUrl] = useState(false);

  const take = useCallback(
    async (file: File | undefined | null) => {
      if (!file || busy) return;
      if (!file.type.startsWith("image/")) {
        toastInfo("Pick an image file", { description: "JPG, PNG, WebP or GIF." });
        return;
      }
      setBusy(true);
      setProgress(0);
      try {
        const small = await compressImage(file, {
          maxEdge,
          quality: 0.86,
        });
        const limits = await fetchUploadLimits();
        const limit = limits.avatar;
        if (limit && small.size > limit) {
          throw new Error(
            `That image is too large (max ${formatLimit(limit)} after shrinking).`
          );
        }
        const meta = await uploadFile(small, {
          kind: "avatar",
          onProgress: setProgress,
        });
        onChange(meta.url);
        toastInfo("Image ready", { description: "Press Save changes to keep it." });
      } catch (err) {
        toastInfo("Couldn't upload image", {
          description: (err as Error)?.message,
        });
      } finally {
        setBusy(false);
        setProgress(0);
      }
    },
    [busy, maxEdge, onChange]
  );

  const urlValue =
    value.startsWith("/api/files/") || value.startsWith("blob:") ? "" : value;

  return (
    <div>
      <span className="mb-1.5 block text-xs font-medium text-mist">{label}</span>
      <div className="flex items-center gap-3 rounded-2xl border border-dashed border-line bg-panel-2/60 p-3">
        {previewCircle ? (
          <Avatar label="you" src={value || null} size={54} />
        ) : (
          <div className="relative h-12 w-20 shrink-0 overflow-hidden rounded-lg border border-line bg-panel">
            {value ? (
              // eslint-disable-next-line @next/next/no-img-element -- dynamic banner preview
              <img
                src={value}
                alt=""
                referrerPolicy="no-referrer"
                className="h-full w-full object-cover" loading="lazy" decoding="async" />
            ) : (
              <div className="h-full w-full bg-gradient-to-r from-indigo-500/40 via-purple-500/40 to-pink-500/40" />
            )}
          </div>
        )}

        <div className="min-w-0 flex-1">
          <div className="text-xs text-fog">
            {busy ? `Uploading… ${Math.round(progress * 100)}%` : hint}
          </div>
          <div className="mt-1.5 flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => inputRef.current?.click()}
              disabled={busy}
              className="rounded-lg bg-accent/15 px-2.5 py-1 text-xs font-semibold text-accent transition-colors hover:bg-accent/25 disabled:opacity-60"
            >
              {value ? localizedUi("Change image") : localizedUi("Choose file")}
            </button>
            {value && !busy && (
              <button
                type="button"
                onClick={() => onChange("")}
                className="rounded-lg px-2 py-1 text-xs font-medium text-danger transition-colors hover:bg-danger/10"
              >
                {localizedUi("Remove")}
              </button>
            )}
            <button
              type="button"
              onClick={() => setShowUrl((v) => !v)}
              className="text-xs text-fog underline-offset-2 hover:text-mist hover:underline"
            >
              {showUrl ? localizedUi("Hide URL") : localizedUi("Paste URL")}
            </button>
          </div>
        </div>

        <input
          ref={inputRef}
          type="file"
          accept="image/*"
          hidden
          onChange={(e) => {
            const f = e.target.files?.[0];
            e.target.value = "";
            void take(f);
          }}
        />
      </div>

      {showUrl && (
        <div className="mt-1.5">
          <input
            value={urlValue}
            onChange={(e) => onChange(e.target.value.slice(0, LIMITS.image))}
            maxLength={LIMITS.image}
            placeholder="https://…"
            className="mc-input"
          />
          {urlValue.trim() && !isImageUrl(urlValue.trim()) && (
            <p className="mt-1 text-xs text-danger">
              <PersianText text={"That doesn't look like a valid URL."} />
            </p>
          )}
        </div>
      )}
    </div>
  );
}

function isImageUrl(v: string): boolean {
  try {
    const u = new URL(v);
    return u.protocol === "http:" || u.protocol === "https:";
  } catch {
    return false;
  }
}

/**
 * The profile editor's fields are the shared ones (4.28). It had its own copy —
 * a span over an input, with no association between the two, so a screen reader
 * reached the input with no name at all.
 */
/** A thumbnail of a card frame: the same painter the real card uses, at 2px. */
/**
 * One ready-made look, drawn small: its banner, its frame colour and its name
 * in the look's own typeface and fill, so the tile is a sample of the result.
 */
function StarterLookTile({ look, onPick }: { look: StarterLook; onPick: () => void }) {
  const localizedUi = useUiText();
  const banner =
    BANNER_GRADIENT_PRESETS.find((g) => g.id === look.bannerGradientPreset)?.css ??
    "linear-gradient(135deg, var(--color-panel-2), var(--color-line))";
  const framed = look.cardFrame && look.cardFrame !== "none";
  return (
    <button
      type="button"
      onClick={onPick}
      data-starter-look={look.id}
      className="overflow-hidden rounded-xl border bg-panel text-start transition-colors hover:border-accent"
      style={{ borderColor: framed && look.themeAccent ? look.themeAccent : undefined, borderWidth: framed ? 2 : 1 }}
    >
      <span className="block h-9 w-full" style={{ background: banner }} />
      <span className="block px-2 pb-2 pt-1.5">
        <span
          className="block truncate text-[14px] leading-tight"
          style={computeDisplayNameStyle(lookStylePatch(look))}
        >
          {localizedUi(look.name)}
        </span>
        <span className="mt-0.5 block text-[11px] leading-snug text-fog">{localizedUi(look.blurb)}</span>
      </span>
    </button>
  );
}

function FrameSwatch({
  frame,
  accent,
  second,
}: {
  frame: CardFrameId;
  accent: string;
  second: string;
}) {
  const spec = computeCardFrame({ frame, width: "thin", accent, second });
  return (
    <span
      aria-hidden="true"
      className={`block h-[18px] w-[26px] shrink-0 ${spec?.className ?? ""} ${
        spec ? "" : "border border-line"
      }`}
      style={{
        borderRadius: 5,
        ...(spec?.style ?? {}),
        // The tube's real glow reaches 44px — far past a 26px thumbnail.
        ...(frame === "neon" ? { boxShadow: `0 0 6px ${accent}` } : {}),
      }}
    >
      <span className="block h-full w-full bg-panel-2" style={{ borderRadius: 3 }} />
    </span>
  );
}

function Field({
  label,
  children,
}: {
  label: string;
  children: React.ReactNode;
}) {
  return <FormField label={label}>{children}</FormField>;
}

function Counter({ n, max }: { n: number; max: number }) {
  const near = n > max - 20;
  return (
    <span
      className={`mt-1 block text-end text-[11px] ${
        near ? "text-amber-400/90" : "text-fog"
      }`}
    >
      {n}/{max}
    </span>
  );
}
