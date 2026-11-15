"use client";
import React, { useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { useT } from "@/lib/i18n";
import { userLabel, type ProfileSummary } from "@/lib/chat-format";
import { useUpdateMe } from "@/lib/chat-queries";
import {
  PRESENCE_META,
  PRESENCE_MODES,
  STATUS_EXPIRY_OPTIONS,
  computeStatusExpiryIso,
  type PresenceMode,
  type StatusExpiryPreset,
} from "@/lib/discord-profile";
import { Avatar, PresenceGlyph } from "@/components/ui/Avatar";
import { DiscordBadgeRow, DiscordBanner } from "@/components/profile/DiscordProfilePrimitives";
import { resolveBadgePresence } from "@/components/profile/DiscordProfilePopout";
import { CustomEmojiInline, EmojiStatusBadge, StatusLine } from "@/components/chat/CustomEmoji";
import { CheckMarkIcon, CloseXIcon, ThoughtStatusIcon } from "@/components/ui/AppIcons";

const QUICK_STATUS_TOKENS = [
  ":tg_star:",
  ":vibe_notes:",
  ":nitro_fire:",
  ":nitro_boost:",
  ":vibe_coffee:",
  ":tg_diamond:",
  ":nitro_bolt:",
  ":tg_crown:",
] as const;

/**
 * Discord-style bottom user bar anchored at the foot of ChatListSidebar.
 * Clicking the identity pill opens a quick self-profile & status switcher
 * popover (Online / Idle / Do Not Disturb / Invisible + custom status + clear
 * timer), while dedicated buttons open Edit Profile and User Settings.
 */
export function DiscordUserBar({
  me,
  onEditProfile,
  onOpenSettings,
  onViewSelfProfile,
}: {
  me: ProfileSummary | undefined;
  onEditProfile: () => void;
  onOpenSettings?: () => void;
  onViewSelfProfile?: (userId: string) => void;
}) {
  const t = useT();
  const updateMe = useUpdateMe();
  const [open, setOpen] = useState(false);
  const [editingStatus, setEditingStatus] = useState(false);
  const [statusText, setStatusText] = useState("");
  const [statusEmoji, setStatusEmoji] = useState("");
  const [expiry, setExpiry] = useState<StatusExpiryPreset>("never");
  const containerRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const onDown = (e: PointerEvent) => {
      if (
        containerRef.current &&
        !containerRef.current.contains(e.target as Node)
      ) {
        setOpen(false);
        setEditingStatus(false);
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setOpen(false);
        setEditingStatus(false);
      }
    };
    window.addEventListener("pointerdown", onDown);
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("pointerdown", onDown);
      window.removeEventListener("keydown", onKey);
    };
  }, [open]);

  const meName = me ? userLabel(me) : t("My profile");
  const currentPresence: PresenceMode = me?.presenceStatus ?? "online";
  const badgePresence = me
    ? resolveBadgePresence({ ...me, isSelf: true })
    : "online";

  /*
   * Rendered, not concatenated: the status emoji is a `:shortcode:` token for
   * custom emoji, and a string built from it showed the token as text.
   */
  const hasCustomStatus = !!me && !!(me.statusEmoji || me.status);
  const presenceLabel = t(PRESENCE_META[currentPresence]?.label ?? "Online");

  const openStatusEditor = () => {
    setStatusText(me?.status ?? "");
    setStatusEmoji(me?.statusEmoji ?? "");
    setExpiry("never");
    setEditingStatus(true);
  };

  const handleSelectPresence = (mode: PresenceMode) => {
    if (!me) return;
    updateMe.mutate(
      { presenceStatus: mode },
      {
        onSuccess: () => {
          toast.success(`${t("Status")}: ${t(PRESENCE_META[mode].label)}`);
        },
        onError: () => toast.error(t("Could not update status")),
      }
    );
  };

  const handleSaveCustomStatus = (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = statusText.trim();
    const em = statusEmoji.trim();
    updateMe.mutate(
      {
        status: trimmed || null,
        statusEmoji: em || null,
        statusExpiresAt: trimmed || em ? computeStatusExpiryIso(expiry) : null,
      },
      {
        onSuccess: () => {
          setEditingStatus(false);
          toast.success(
            trimmed || em ? t("Custom status updated") : t("Custom status cleared")
          );
        },
        onError: () => toast.error(t("Could not update status")),
      }
    );
  };

  const handleClearCustomStatus = () => {
    updateMe.mutate(
      { status: null, statusEmoji: null, statusExpiresAt: null },
      {
        onSuccess: () => {
          setEditingStatus(false);
          toast.success(t("Custom status cleared"));
        },
        onError: () => toast.error(t("Could not update status")),
      }
    );
  };

  return (
    <div
      ref={containerRef}
      data-discord-user-bar=""
      className="relative mx-2 mb-2 rounded-2xl border border-line/60 bg-panel-2/90 p-1.5 shadow-sm"
    >
      {/* Floating Discord Self-Status Menu */}
      {open && me && (
        <div
          role="dialog"
          aria-label={t("Status & Profile Menu")}
          className="modal-in absolute bottom-full start-0 end-0 z-40 mb-2 overflow-hidden rounded-2xl border border-line bg-panel shadow-2xl"
        >
          {/* Mini Banner + Identity Header */}
          <DiscordBanner
            bannerImage={me.bannerImage}
            bannerColor={me.bannerColor}
            themePrimary={me.themePrimary}
            themeAccent={me.themeAccent}
            heightClass="h-16"
          />
          <div className="px-3.5 pb-3.5">
            <div className="-mt-7 flex items-end justify-between gap-2">
              <div className="rounded-full bg-panel p-1">
                <Avatar
                  label={meName}
                  src={me.image}
                  size={52}
                  online={me.isOnline}
                  presence={badgePresence}
                  showOfflinePresence
                  decoration={me.avatarDecoration}
                />
              </div>
              <div className="flex items-center gap-1.5">
                {onViewSelfProfile && (
                  <button
                    type="button"
                    onClick={() => {
                      setOpen(false);
                      onViewSelfProfile(me.id);
                    }}
                    className="rounded-lg border border-line bg-panel-2 px-2.5 py-1 text-[11px] font-semibold text-ink transition-colors hover:bg-hover"
                  >
                    {t("View Profile")}
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => {
                    setOpen(false);
                    onEditProfile();
                  }}
                  className="rounded-lg bg-accent px-2.5 py-1 text-[11px] font-semibold text-white transition-colors hover:bg-accent-strong"
                >
                  {t("Edit Profile")}
                </button>
              </div>
            </div>

            <div className="mt-1.5 flex items-center justify-between gap-2">
              <div className="min-w-0">
                <div className="truncate text-[14px] font-bold text-ink">
                  {meName}
                </div>
                <div className="truncate text-[11px] text-fog">
                  @{me.username}
                </div>
              </div>
              <DiscordBadgeRow badges={me.badges} />
            </div>

            {me.bio && <p className="mt-2 whitespace-pre-wrap break-words text-xs text-mist" data-self-bio="">{me.bio}</p>}

            {/* Presence Switcher */}
            <div className="mt-3 space-y-0.5 rounded-xl border border-line/70 bg-panel-2 p-1">
              {PRESENCE_MODES.map((mode) => {
                const active = currentPresence === mode;
                const meta = PRESENCE_META[mode];
                return (
                  <button
                    key={mode}
                    type="button"
                    onClick={() => handleSelectPresence(mode)}
                    aria-pressed={active}
                    className={`flex w-full items-center gap-2.5 rounded-lg px-2.5 py-1.5 text-start text-xs transition-colors ${
                      active
                        ? "bg-accent/15 font-semibold text-ink"
                        : "text-mist hover:bg-hover hover:text-ink"
                    }`}
                  >
                    <PresenceGlyph mode={mode} size={11} />
                    <span className="flex-1">{t(meta.label)}</span>
                    {active && (
                      <span className="text-accent">
                        <CheckMarkIcon size={12} />
                      </span>
                    )}
                  </button>
                );
              })}
            </div>

            <p className="mt-1 px-2 text-[11px] text-mist">{t("Do Not Disturb silences message notifications and sounds, including mentions.")}</p>

            {/* Custom Status Quick Editor */}
            <div className="mt-2.5 rounded-xl border border-line/70 bg-panel-2 p-2.5">
              {!editingStatus ? (
                <div className="flex items-center justify-between gap-2">
                  <button
                    type="button"
                    onClick={openStatusEditor}
                    className="flex min-w-0 flex-1 items-center gap-2 text-start text-xs text-ink hover:text-accent"
                  >
                    <span className="inline-flex shrink-0 items-center text-mist">
                      {me.statusEmoji ? (
                        <EmojiStatusBadge emojiStatus={me.statusEmoji} size={15} />
                      ) : (
                        <ThoughtStatusIcon size={15} />
                      )}
                    </span>
                    <span className="truncate font-medium">
                      {hasCustomStatus
                        ? me.status || t("Custom Status")
                        : t("Set Custom Status")}
                    </span>
                  </button>
                  {hasCustomStatus && (
                    <button
                      type="button"
                      onClick={handleClearCustomStatus}
                      aria-label={t("Clear Custom Status")}
                      className="flex h-6 w-6 items-center justify-center rounded-md text-fog hover:bg-hover-2 hover:text-danger"
                    >
                      <CloseXIcon size={12} />
                    </button>
                  )}
                </div>
              ) : (
                <form onSubmit={handleSaveCustomStatus} className="space-y-2">
                  <div className="flex flex-wrap gap-1">
                    {QUICK_STATUS_TOKENS.map((tok) => (
                      <button
                        key={tok}
                        type="button"
                        aria-label={`${t("Status emoji")} ${tok}`}
                        aria-pressed={statusEmoji === tok}
                        onClick={() =>
                          setStatusEmoji((prev) => (prev === tok ? "" : tok))
                        }
                        className={`flex h-7 w-7 items-center justify-center rounded-lg transition ${
                          statusEmoji === tok
                            ? "bg-accent/20 ring-1 ring-accent"
                            : "bg-panel hover:bg-hover"
                        }`}
                      >
                        <CustomEmojiInline shortcode={tok.slice(1, -1)} size={18} />
                      </button>
                    ))}
                  </div>
                  <input
                    value={statusText}
                    onChange={(e) => setStatusText(e.target.value.slice(0, 80))}
                    placeholder={t("What's on your mind?")}
                    autoFocus
                    className="mc-input !py-1.5 !text-xs"
                  />
                  <div className="flex items-center justify-between gap-2">
                    <select
                      value={expiry}
                      onChange={(e) =>
                        setExpiry(e.target.value as StatusExpiryPreset)
                      }
                      className="rounded-lg border border-line bg-panel px-2 py-1 text-[11px] text-mist focus:outline-none"
                    >
                      {STATUS_EXPIRY_OPTIONS.map((o) => (
                        <option key={o.id} value={o.id}>
                          {t(o.label)}
                        </option>
                      ))}
                    </select>
                    <div className="flex items-center gap-1.5">
                      <button
                        type="button"
                        onClick={() => setEditingStatus(false)}
                        className="rounded-lg px-2 py-1 text-[11px] text-fog hover:text-ink"
                      >
                        {t("Cancel")}
                      </button>
                      <button
                        type="submit"
                        disabled={updateMe.isPending}
                        className="rounded-lg bg-accent px-2.5 py-1 text-[11px] font-semibold text-white hover:bg-accent-strong"
                      >
                        {t("Save")}
                      </button>
                    </div>
                  </div>
                </form>
              )}
            </div>
          </div>
        </div>
      )}

      {/* Main Bar Row */}
      <div className="flex items-center gap-1.5">
        <button
          type="button"
          onClick={() => setOpen((v) => !v)}
          aria-expanded={open}
          aria-haspopup="dialog"
          className="group flex min-w-0 flex-1 items-center gap-2.5 rounded-xl px-1.5 py-1 text-start transition-colors hover:bg-hover active:bg-hover-2"
        >
          <Avatar
            label={meName}
            src={me?.image}
            size={38}
            online={me?.isOnline}
            presence={badgePresence}
            showOfflinePresence
            decoration={me?.avatarDecoration}
            cutoutColor="var(--color-panel-2)"
          />
          <span className="min-w-0 flex-1">
            <span className="block truncate text-[13px] font-semibold leading-tight text-ink">
              {meName}
            </span>
            <span className="block truncate text-[11px] leading-tight text-mist">
              {!me ? (
                t("tap to view your profile")
              ) : hasCustomStatus ? (
                <StatusLine emoji={me.statusEmoji} text={me.status} size={13} />
              ) : (
                presenceLabel
              )}
            </span>
          </span>
        </button>

        {/* Edit Profile Shortcut */}
        <button
          type="button"
          onClick={onEditProfile}
          title={t("Edit Profile")}
          aria-label={t("Edit profile")}
          className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg text-fog transition-colors hover:bg-hover-2 hover:text-ink"
        >
          <PencilIcon />
        </button>

        {/* User Settings Gear */}
        <button
          type="button"
          onClick={onOpenSettings ?? onEditProfile}
          title={t("User Settings")}
          aria-label={t("User Settings")}
          className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg text-fog transition-colors hover:bg-hover-2 hover:text-ink"
        >
          <GearIcon />
        </button>
      </div>
    </div>
  );
}

function PencilIcon() {
  return (
    <svg
      width="16"
      height="16"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <path d="M17 3a2.85 2.83 0 1 1 4 4L7.5 20.5 2 22l1.5-5.5Z" />
    </svg>
  );
}

function GearIcon() {
  return (
    <svg
      width="17"
      height="17"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.9"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <circle cx="12" cy="12" r="3" />
      <path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 0 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1Z" />
    </svg>
  );
}
