"use client";
import {
  Trans as PersianText,
  useT as usePersianText,
  useT as useUiText,
} from "@/lib/i18n";
import React, { useCallback, useMemo, useRef, useState } from "react";
import { toast } from "sonner";
import { useMe, useUpdateMe, type UpdateMeFields } from "@/lib/chat-queries";
import { formatWhen, userLabel, type ProfileSummary } from "@/lib/chat-format";
import {
  AVATAR_DECORATIONS,
  PRESENCE_META,
  PRESENCE_MODES,
  PROFILE_THEME_PRESETS,
  STATUS_EXPIRY_OPTIONS,
  computeDiscordThemeStyles,
  computeStatusExpiryIso,
  type AvatarDecorationId,
  type PresenceMode,
  type ProfileBadgeId,
  type StatusExpiryPreset,
} from "@/lib/discord-profile";
import { PREMIUM_PERKS } from "@/lib/premium-policy";
import { Avatar, PresenceGlyph } from "@/components/ui/Avatar";
import { Modal } from "@/components/ui/Modal";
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
} from "@/components/profile/DiscordProfilePrimitives";

const LIMITS = {
  name: 64,
  status: 80,
  emoji: 16,
  pronouns: 40,
  location: 120,
  website: 200,
  bio: 320,
  image: 2048,
};

const QUICK_STATUS_EMOJIS = [
  "💭",
  "✨",
  "🎧",
  "🎮",
  "💻",
  "🔥",
  "☕",
  "🌙",
  "🚀",
  "💜",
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

type EditorSection = "identity" | "appearance" | "status";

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
            <h2 className="text-[17px] font-bold text-ink">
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
                  toast.success("Profile updated");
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

/**
 * Wraps the controls only MatChat Premium unlocks. Locked, they are inert (no focus,
 * no clicks, not in the accessibility tree as live controls) and faded — the
 * callout above says why. The server refuses the write anyway; this keeps the
 * editor from offering a change it would then have to reject.
 */
function PremiumGate({ locked, children }: { locked: boolean; children: React.ReactNode }) {
  return (
    <div
      inert={locked}
      aria-disabled={locked || undefined}
      data-premium-locked={locked ? "" : undefined}
      className={locked ? "pointer-events-none select-none opacity-50" : undefined}
    >
      {children}
    </div>
  );
}

function PremiumCrown({ muted = false }: { muted?: boolean }) {
  return (
    <svg
      width="18"
      height="18"
      viewBox="0 0 24 24"
      fill="currentColor"
      aria-hidden="true"
      className={muted ? "shrink-0 text-fog" : "shrink-0 text-[#facc15]"}
    >
      <path d="M3 8l4.5 4L12 5l4.5 7L21 8l-2 11H5L3 8z" />
    </svg>
  );
}

/**
 * The premium status at the top of the appearance tab: on (with its end date, or
 * lifetime), or the locked case with what it unlocks. It says why a section is
 * greyed out rather than leaving someone to guess.
 */
function PremiumCallout({ isPremium, expiresAt }: { isPremium: boolean; expiresAt: string | null }) {
  const localizedUi = useUiText();
  if (isPremium) {
    return (
      <div
        className="flex items-start gap-3 rounded-2xl border border-[#facc15]/40 bg-[#facc15]/10 p-3.5"
        data-premium-status="active"
      >
        <PremiumCrown />
        <div className="min-w-0">
          <div className="text-[13px] font-bold text-ink">{localizedUi("MatChat Premium is on")}</div>
          <p className="text-[11px] text-mist">
            {expiresAt
              ? `${localizedUi("Active until")} ${formatWhen(expiresAt)}`
              : localizedUi("Lifetime: it never ends.")}
          </p>
        </div>
      </div>
    );
  }
  return (
    <div className="rounded-2xl border border-line bg-panel-2/70 p-3.5" data-premium-status="locked">
      <div className="flex items-center gap-2">
        <PremiumCrown muted />
        <div className="text-[13px] font-bold text-ink">{localizedUi("Unlock MatChat Premium")}</div>
      </div>
      <ul className="mt-2 space-y-1 text-[11px] text-mist">
        {PREMIUM_PERKS.map((perk) => (
          <li key={perk.id}>• {localizedUi(perk.label)}</li>
        ))}
      </ul>
      <p className="mt-2 text-[11px] leading-relaxed text-fog">
        {localizedUi(
          "MatChat staff hand out Premium for now. If it ever ends, your look is kept and comes back when it is restored."
        )}
      </p>
    </div>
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

  const [section, setSection] = useState<EditorSection>("identity");
  const [previewMode, setPreviewMode] = useState<"popout" | "full">("popout");
  // Premium is decided by the server (see lib/premium-sql.ts). The editor only reads it.
  const premiumOn = me.isPremium === true;

  // Identity fields
  const [displayName, setDisplayName] = useState(me.displayName ?? me.name ?? "");
  const [pronouns, setPronouns] = useState(me.pronouns ?? "");
  const [bio, setBio] = useState(me.bio ?? "");
  const [location, setLocation] = useState(me.location ?? "");
  const [website, setWebsite] = useState(me.website ?? "");
  const [image, setImage] = useState(me.image ?? "");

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

  const resetAll = () => {
    setDisplayName(me.displayName ?? me.name ?? "");
    setPronouns(me.pronouns ?? "");
    setBio(me.bio ?? "");
    setLocation(me.location ?? "");
    setWebsite(me.website ?? "");
    setImage(me.image ?? "");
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
  };

  const hasChanges =
    displayName !== (me.displayName ?? me.name ?? "") ||
    pronouns !== (me.pronouns ?? "") ||
    bio !== (me.bio ?? "") ||
    location !== (me.location ?? "") ||
    website !== (me.website ?? "") ||
    image !== (me.image ?? "") ||
    bannerImage !== (me.bannerImage ?? "") ||
    bannerColor !== (me.bannerColor ?? "") ||
    themePrimary !== (me.themePrimary ?? "") ||
    themeAccent !== (me.themeAccent ?? "") ||
    avatarDecoration !== ((me.avatarDecoration as AvatarDecorationId | null) || "") ||
    presenceStatus !== (me.presenceStatus ?? "online") ||
    status !== (me.status ?? "") ||
    statusEmoji !== (me.statusEmoji ?? "") ||
    expiryTouched;

  const websiteWarning = website.trim() && !isImageUrl(website.trim());

  const save = () => {
    const hasStatusContent = Boolean(status.trim() || statusEmoji.trim());
    let nextExpiresAt: string | null | undefined = undefined;
    if (!hasStatusContent) {
      nextExpiresAt = null;
    } else if (expiryTouched || status !== (me.status ?? "") || statusEmoji !== (me.statusEmoji ?? "")) {
      nextExpiresAt = computeStatusExpiryIso(expiryPreset);
    }

    onSave({
      displayName: displayName.trim(),
      pronouns: pronouns.trim(),
      bio: bio.trim(),
      location: location.trim(),
      website: website.trim(),
      image: image.trim() || null,
      bannerImage: bannerImage.trim() || null,
      bannerColor: bannerColor.trim() || null,
      themePrimary: themePrimary.trim() || null,
      themeAccent: themeAccent.trim() || null,
      avatarDecoration: avatarDecoration || null,
      presenceStatus,
      status: status.trim() || null,
      statusEmoji: statusEmoji.trim() || null,
      ...(nextExpiresAt !== undefined ? { statusExpiresAt: nextExpiresAt } : {}),
    });
  };

  // Synthesize live ProfileSummary for instant visual feedback
  const liveProfile = useMemo<ProfileSummary>(() => {
    const baseBadges = (me.badges ?? []).filter((b) => b !== "nitro_styled");
    // Mirrors the server (hasCustomProfileStyle): the free solid colour is not styling.
    const styled = Boolean(
      bannerImage.trim() ||
        themePrimary.trim() ||
        themeAccent.trim() ||
        avatarDecoration
    );
    const badges: ProfileBadgeId[] = styled
      ? [...baseBadges, "nitro_styled"]
      : baseBadges;

    return {
      ...me,
      isSelf: true,
      displayName: displayName.trim() || null,
      pronouns: pronouns.trim() || null,
      bio: bio.trim() || null,
      location: location.trim() || null,
      website: website.trim() || null,
      image: image.trim() || null,
      bannerImage: bannerImage.trim() || null,
      bannerColor: bannerColor.trim() || null,
      themePrimary: themePrimary.trim() || null,
      themeAccent: themeAccent.trim() || null,
      avatarDecoration: avatarDecoration || null,
      presenceStatus,
      presence: presenceStatus === "invisible" ? "offline" : presenceStatus,
      isOnline: presenceStatus !== "invisible",
      status: status.trim() || null,
      statusEmoji: statusEmoji.trim() || null,
      badges,
    };
  }, [
    me,
    displayName,
    pronouns,
    bio,
    location,
    website,
    image,
    bannerImage,
    bannerColor,
    themePrimary,
    themeAccent,
    avatarDecoration,
    presenceStatus,
    status,
    statusEmoji,
  ]);

  return (
    <div className="flex flex-col">
      <div className="grid max-h-[76vh] grid-cols-1 divide-y divide-line/60 overflow-y-auto lg:grid-cols-[1.15fr_0.85fr] lg:divide-x lg:divide-y-0">
        {/* LEFT COLUMN: Editor Controls */}
        <div className="space-y-5 p-5">
          {/* Section Switcher */}
          <div className="grid grid-cols-3 gap-1.5 rounded-xl bg-panel-2 p-1">
            <SectionPill
              active={section === "identity"}
              onClick={() => setSection("identity")}
            >
              {localizedUi("Main Profile")}
            </SectionPill>
            <SectionPill
              active={section === "appearance"}
              onClick={() => setSection("appearance")}
            >
              {localizedUi("Theme & Deco")}
            </SectionPill>
            <SectionPill
              active={section === "status"}
              onClick={() => setSection("status")}
            >
              {localizedUi("Status")}
            </SectionPill>
          </div>

          {/* SECTION 1: MAIN PROFILE */}
          {section === "identity" && (
            <div className="space-y-4">
              <div className="grid gap-3 sm:grid-cols-2">
                <Field label={localizedUi("Display name")}>
                  <input
                    value={displayName}
                    onChange={(e) =>
                      setDisplayName(e.target.value.slice(0, LIMITS.name))
                    }
                    maxLength={LIMITS.name}
                    placeholder={translateStaticLabel("How people see you")}
                    className="mc-input"
                  />
                  <Counter n={displayName.length} max={LIMITS.name} />
                </Field>

                <Field label={localizedUi("Pronouns")}>
                  <input
                    value={pronouns}
                    onChange={(e) =>
                      setPronouns(e.target.value.slice(0, LIMITS.pronouns))
                    }
                    maxLength={LIMITS.pronouns}
                    placeholder="they/them"
                    className="mc-input"
                  />
                </Field>
              </div>

              <MediaUploadField
                label={localizedUi("Avatar")}
                hint={localizedUi("Recommended 512×512 JPG, PNG, WebP or GIF.")}
                value={image}
                onChange={setImage}
                maxEdge={512}
                previewCircle
              />

              <Field label={localizedUi("About Me")}>
                <textarea
                  value={bio}
                  onChange={(e) => setBio(e.target.value.slice(0, LIMITS.bio))}
                  maxLength={LIMITS.bio}
                  rows={3}
                  placeholder={translateStaticLabel(
                    "Tell people a little about yourself"
                  )}
                  className="mc-textarea resize-none"
                />
                <Counter n={bio.length} max={LIMITS.bio} />
              </Field>

              <div className="grid gap-3 sm:grid-cols-2">
                <Field label={localizedUi("Location")}>
                  <input
                    value={location}
                    onChange={(e) =>
                      setLocation(e.target.value.slice(0, LIMITS.location))
                    }
                    maxLength={LIMITS.location}
                    placeholder="London, UK"
                    className="mc-input"
                  />
                </Field>

                <Field label={localizedUi("Website")}>
                  <input
                    value={website}
                    onChange={(e) =>
                      setWebsite(e.target.value.slice(0, LIMITS.website))
                    }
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

              <div className="rounded-xl bg-panel-2 px-3.5 py-2.5 text-sm">
                <div className="text-xs text-fog">
                  <PersianText text={"Username"} />
                </div>
                <div className="font-medium text-ink">@{me.username}</div>
              </div>
            </div>
          )}

          {/* SECTION 2: THEME, BANNER & AVATAR DECORATIONS */}
          {section === "appearance" && (
            <div className="space-y-5">
              <PremiumCallout isPremium={premiumOn} expiresAt={me.premiumExpiresAt ?? null} />

              {/* Banner Image Upload — premium */}
              <PremiumGate locked={!premiumOn}>
              <MediaUploadField
                label={localizedUi("Profile Banner")}
                hint={localizedUi("Upload a wide cover image (1200×480 recommended).")}
                value={bannerImage}
                onChange={setBannerImage}
                maxEdge={1200}
              />
              </PremiumGate>

              {/* Banner Solid Color — free */}
              <div>
                <div className="mb-1.5 flex items-center justify-between">
                  <span className="text-xs font-medium text-mist">
                    {localizedUi("Banner Color")}
                  </span>
                  {bannerColor && (
                    <button
                      type="button"
                      onClick={() => setBannerColor("")}
                      className="text-[11px] text-fog hover:text-ink"
                    >
                      {localizedUi("Reset")}
                    </button>
                  )}
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  <label className="relative flex h-8 w-10 cursor-pointer items-center justify-center overflow-hidden rounded-lg border border-line bg-panel-2">
                    <input
                      type="color"
                      value={bannerColor || "#5865f2"}
                      onChange={(e) => setBannerColor(e.target.value)}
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
                      onClick={() => setBannerColor(hex)}
                      aria-label={`Banner color ${hex}`}
                      className={`h-7 w-7 rounded-full border-2 transition-transform hover:scale-110 ${
                        bannerColor.toLowerCase() === hex
                          ? "border-white ring-2 ring-accent"
                          : "border-transparent"
                      }`}
                      style={{ backgroundColor: hex }}
                    />
                  ))}
                </div>
              </div>

              {/* Theme and avatar decorations — premium */}
              <PremiumGate locked={!premiumOn}>
              {/* Two-Color Nitro Profile Theme */}
              <div className="rounded-2xl border border-line bg-panel-2/70 p-3.5">
                <div className="mb-2 flex items-center justify-between">
                  <div>
                    <div className="text-xs font-bold uppercase tracking-wider text-ink">
                      {localizedUi("Profile Theme")}
                    </div>
                    <p className="text-[11px] text-fog">
                      {localizedUi("Two-color Nitro gradient frame & card tint")}
                    </p>
                  </div>
                  {(themePrimary || themeAccent) && (
                    <button
                      type="button"
                      onClick={() => {
                        setThemePrimary("");
                        setThemeAccent("");
                      }}
                      className="rounded-lg px-2 py-1 text-xs font-medium text-fog transition-colors hover:bg-hover-2 hover:text-ink"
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

                {/* Preset Palettes */}
                <div className="mt-3">
                  <div className="mb-1.5 text-[11px] font-medium text-fog">
                    {localizedUi("Presets")}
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
                          className={`flex items-center gap-2 rounded-xl border px-2.5 py-1.5 text-start text-[11px] font-medium transition-all ${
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
                </div>
              </div>

              {/* Avatar Decorations */}
              <div>
                <div className="mb-2 text-xs font-bold uppercase tracking-wider text-mist">
                  {localizedUi("Avatar Decoration")}
                </div>
                <div className="grid grid-cols-3 gap-2">
                  <button
                    type="button"
                    onClick={() => setAvatarDecoration("")}
                    className={`flex flex-col items-center gap-2 rounded-xl border p-2.5 text-center transition-all ${
                      avatarDecoration === ""
                        ? "border-accent bg-accent/10 text-ink ring-1 ring-accent"
                        : "border-line bg-panel-2/60 text-mist hover:bg-hover"
                    }`}
                  >
                    <Avatar
                      label={liveProfile.displayName || me.username}
                      src={liveProfile.image}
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
                        className={`flex flex-col items-center gap-2 rounded-xl border p-2.5 text-center transition-all ${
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
                        />
                        <span className="line-clamp-1 text-[11px] font-semibold">
                          {localizedUi(deco.label)}
                        </span>
                      </button>
                    );
                  })}
                </div>
              </div>
              </PremiumGate>
            </div>
          )}

          {/* SECTION 3: PRESENCE & CUSTOM STATUS */}
          {section === "status" && (
            <div className="space-y-5">
              {/* Presence Mode Picker */}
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
                        className={`flex w-full items-center gap-3 rounded-xl border px-3.5 py-2.5 text-start transition-all ${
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

              {/* Custom Status Thought Bubble */}
              <div className="rounded-2xl border border-line bg-panel-2/70 p-3.5 space-y-3">
                <div className="flex items-center justify-between">
                  <div>
                    <div className="text-xs font-bold uppercase tracking-wider text-ink">
                      {localizedUi("Custom Status")}
                    </div>
                    <p className="text-[11px] text-fog">
                      {localizedUi("Shown in a thought bubble on your profile")}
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

                {/* Quick Emoji Row */}
                <div className="flex flex-wrap items-center gap-1.5">
                  {QUICK_STATUS_EMOJIS.map((em) => (
                    <button
                      key={em}
                      type="button"
                      onClick={() =>
                        setStatusEmoji((prev) => (prev === em ? "" : em))
                      }
                      className={`flex h-8 w-8 items-center justify-center rounded-lg text-[16px] transition-all ${
                        statusEmoji === em
                          ? "bg-accent/20 ring-1 ring-accent scale-105"
                          : "bg-panel hover:bg-hover"
                      }`}
                    >
                      {em}
                    </button>
                  ))}
                  <input
                    value={statusEmoji}
                    onChange={(e) =>
                      setStatusEmoji(e.target.value.slice(0, LIMITS.emoji))
                    }
                    placeholder="🙂"
                    aria-label={localizedUi("Custom status emoji")}
                    className="h-8 w-14 rounded-lg border border-line bg-panel px-2 text-center text-sm focus:border-accent focus:outline-none"
                  />
                </div>

                <Field label={localizedUi("What's happening?")}>
                  <input
                    value={status}
                    onChange={(e) =>
                      setStatus(e.target.value.slice(0, LIMITS.status))
                    }
                    maxLength={LIMITS.status}
                    placeholder={translateStaticLabel(
                      "What are you up to? (optional)"
                    )}
                    className="mc-input"
                  />
                  <Counter n={status.length} max={LIMITS.status} />
                </Field>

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
              </div>
            </div>
          )}
        </div>

        {/* RIGHT COLUMN: Live Discord Preview */}
        <div className="flex flex-col items-center justify-start bg-panel-2/40 p-5">
          <div className="mb-3 flex w-full max-w-[340px] items-center justify-between">
            <span className="text-[11px] font-bold uppercase tracking-wider text-fog">
              {localizedUi("Live Preview")}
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
          <button
            type="button"
            onClick={save}
            disabled={saving || !hasChanges}
            className="rounded-xl bg-gradient-to-r from-accent to-accent-strong px-5 py-2.5 text-[13px] font-semibold text-white shadow-md transition-all hover:shadow-lg active:scale-[0.99] disabled:opacity-55"
          >
            {saving
              ? localizedUi("Saving…")
              : hasChanges
                ? localizedUi("Save changes")
                : localizedUi("No changes to save")}
          </button>
        </div>
      </div>
    </div>
  );
}

function FullModalMiniPreview({ profile }: { profile: ProfileSummary }) {
  const t = useUiText();
  const theme = computeDiscordThemeStyles({
    themePrimary: profile.themePrimary,
    themeAccent: profile.themeAccent,
    bannerColor: profile.bannerColor,
    seed: profile.id,
  });
  const name = userLabel(profile);
  const cutout = theme.hasCustomTheme ? "#16171d" : "var(--color-panel)";

  return (
    <div
      className={`w-full max-w-[360px] rounded-2xl shadow-2xl ${
        theme.hasCustomTheme
          ? "text-[#f2f3f5]"
          : "border border-line/70 bg-panel text-ink"
      }`}
      style={theme.hasCustomTheme ? theme.outerFrameStyle : undefined}
    >
      <div
        className="overflow-hidden rounded-[12px]"
        style={
          theme.hasCustomTheme
            ? theme.cardSurfaceStyle
            : { backgroundColor: "var(--color-panel)" }
        }
      >
        <DiscordBanner
          bannerImage={profile.bannerImage}
          bannerColor={profile.bannerColor}
          themePrimary={profile.themePrimary}
          themeAccent={profile.themeAccent}
          heightClass="h-32"
        />
        <div className="px-4 pb-4">
          <div className="-mt-11 flex items-end gap-2.5">
            <div
              className="shrink-0 rounded-full p-[5px]"
              style={{ backgroundColor: cutout }}
            >
              <Avatar
                label={name}
                src={profile.image}
                size={84}
                online={profile.isOnline}
                presence={resolveBadgePresence(profile)}
                showOfflinePresence
                decoration={profile.avatarDecoration}
                cutoutColor={cutout}
              />
            </div>
            {(profile.status || profile.statusEmoji) && (
              <div className="mb-1 min-w-0">
                <DiscordThoughtBubble
                  status={profile.status}
                  emoji={profile.statusEmoji}
                  surfaceStyle={theme.hasCustomTheme ? theme.innerPanelStyle : undefined}
                  compact
                />
              </div>
            )}
          </div>

          <div className="mt-2.5 flex items-start justify-between gap-2">
            <div className="min-w-0">
              <div className="truncate text-[18px] font-bold">{name}</div>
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
            <p className="whitespace-pre-wrap break-words text-xs leading-relaxed opacity-90">
              {profile.bio || t("No bio yet")}
            </p>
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
      className={`rounded-lg py-2 text-xs font-semibold transition-all ${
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
        toast("Pick an image file", { description: "JPG, PNG, WebP or GIF." });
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
        toast("Image ready", { description: "Press Save changes to keep it." });
      } catch (err) {
        toast("Couldn't upload image", {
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
                className="h-full w-full object-cover"
              />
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

function Field({
  label,
  children,
}: {
  label: string;
  children: React.ReactNode;
}) {
  return (
    <div className="block">
      <span className="mb-1.5 block text-xs font-medium text-mist">{label}</span>
      {children}
    </div>
  );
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
