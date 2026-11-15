"use client";
import { useT as useUiText } from "@/lib/i18n";
import { useT as usePersianText, Trans as PersianText } from "@/lib/i18n";
import { Trans, useT } from "@/lib/i18n";
import { CachedMediaRow } from "./CachedMediaRow";
import { UsageRow } from "./UsageRow";
import React, { startTransition, useCallback, useEffect, useMemo, useState } from "react";
import { parseQuietHours } from "@/lib/quiet-hours";
import { PASSWORD_MIN_LENGTH, PASSWORD_MAX_LENGTH } from "@/lib/validation";
import { toast } from "sonner";
import { useMe, useUpdateMe, useUpdateSettings, useSessions, useRevokeSession, useChats, useChangeEmail } from "@/lib/chat-queries";
import { userLabel, type PrivacyScope, PRIVACY_LABELS, DEFAULT_PRIVACY } from "@/lib/chat-format";
import { signOutAndLeave } from "@/lib/auth-client";
import { Avatar } from "@/components/ui/Avatar";
import { Modal } from "@/components/ui/Modal";
import { Field as FormField, Select as FormSelect, SettingRow, Slider, Toggle } from "@/components/ui/Field";
import { SecretKeyBackupSection } from "@/components/settings/SecretKeyBackupSection";
import { RecoveryBotsSection } from "@/components/settings/RecoveryBotsSection";
import { usePrefs } from "@/components/providers";
import {
  disablePush,
  enablePush,
  isPushSubscribed,
  permissionState,
  pushSupported,
  requestPermission,
  type PermissionState,
} from "@/lib/notifications";
import {
  APP_ICON_HUES,
  DEFAULT_CHAT_PREFS,
  MAX_SAVED_ACCOUNTS,
  MESSAGE_COLORS,
  NAME_COLORS,
  NAME_COLORS_DAY,
  WALLPAPERS,
  removeSavedAccount,
  shouldUseNight,
  upsertSavedAccount,
  type AppIconId,
  type ChatListView,
  type ChatPrefs,
  type MessageColorId,
  type MessageCorners,
  type MicDevice,
  type NameColorId,
  type PrivacyWho,
  type SavedAccount,
  type SwipeAction,
  type WallpaperId,
} from "@/lib/app-prefs";
import { UNDO_WINDOW_SECONDS, clampUndoWindow } from "@/lib/undo-send";

export type Page = "home" | "account" | "chat" | "privacy" | "blocked" | "devices" | "themes" | "notifications";

/** The one place a page's name is written, so the header and search agree. */
/**
 * What settings search looks at (4.27).
 *
 * Deliberately a static list and not a crawl of the DOM: a crawl only finds what
 * happens to be rendered, which is the page you are already on — exactly the
 * case that needs no search. Every entry is a thing a person might type.
 */
const SEARCH_INDEX: { page: Page; label: string; words: string }[] = [
  { page: "chat", label: "Chat settings", words: "appearance wallpaper wallpaper theme bubble message colour corners text size compact simple mode vibration swipe enter" },
  { page: "chat", label: "Wallpaper & chat theme", words: "wallpaper background pattern aurora dusk paper mint" },
  { page: "chat", label: "Message colour", words: "bubble colour outgoing tint" },
  { page: "chat", label: "Text size", words: "font size bigger smaller readable text" },
  { page: "chat", label: "Simple mode", words: "minimal calm fewer badges clean" },
  { page: "chat", label: "Vibration", words: "haptics buzz tap phone" },
  { page: "chat", label: "Sounds", words: "sound tone audio beep notification" },
  { page: "chat", label: "Swipe action", words: "gesture swipe archive pin mute delete folder" },
  { page: "chat", label: "Undo send window", words: "undo send delay cancel seconds" },
  { page: "themes", label: "Themes", words: "theme palette day night dark light colour scheme" },
  { page: "themes", label: "Night mode", words: "dark mode auto night schedule" },
  { page: "account", label: "Account", words: "profile name username bio phone birthday email accounts" },
  { page: "account", label: "Change login email", words: "email address login change" },
  { page: "notifications", label: "Notifications", words: "alerts push background device permission quiet hours" },
  { page: "notifications", label: "Quiet hours", words: "do not disturb mute schedule silent" },
  { page: "privacy", label: "Privacy & security", words: "privacy last seen read receipts blocked devices sessions" },
  { page: "privacy", label: "Two-step verification", words: "2fa two step password second factor" },
  { page: "privacy", label: "Read receipts", words: "seen ticks privacy" },
  { page: "privacy", label: "Active sessions", words: "devices logged in sign out" },
  { page: "privacy", label: "Blocked users", words: "block unblock people" },
  { page: "privacy", label: "Delete my account", words: "delete remove account danger zone" },
  ];

const PAGE_TITLES: Record<Page, string> = {
  home: "Settings",
  account: "Account",
  chat: "Chat settings",
  privacy: "Privacy & security",
  blocked: "Blocked users",
  devices: "Devices",
  themes: "Themes",
  notifications: "Notifications",
};

export function SettingsModal({
  open,
  onClose,
  onOpenEditProfile,
  onOpenSecurity,
  initialPage,
}: {
  open: boolean;
  onClose: () => void;
  onOpenEditProfile?: () => void;
  onOpenSecurity?: () => void;
  /** Section to land on — the command palette names a section, so it opens one. */
  initialPage?: Page;
}) {
  return (
    <Modal open={open} onClose={onClose} size="xl">
      {/*
        Keyed on each opening so the panel remounts fresh.
      */}
      <SettingsPanel
        key={open ? "open" : "closed"}
        initialPage={initialPage}
        onClose={onClose}
        onOpenEditProfile={onOpenEditProfile}
        onOpenSecurity={onOpenSecurity}
      />
    </Modal>
  );
}

export function SettingsPanel({
  onClose,
  onOpenEditProfile,
  onOpenSecurity,
  initialPage,
  onNavigate,
  fullPage = false,
}: {
  onClose: () => void;
  onOpenEditProfile?: () => void;
  onOpenSecurity?: () => void;
  initialPage?: Page;
  onNavigate?: (page: Page) => void;
  fullPage?: boolean;
}) {
  const t = useT();
  const { data: me } = useMe();
  const [page, setPage] = useState<Page>(initialPage ?? "home");
  /**
   * 6.11 — navigating between settings sections is the app's worst case for a
   * blocking update: each page is a different 100–400 line component, several of
   * them with their own queries. Marking the navigation as a transition keeps the
   * rail responsive (the row you tapped highlights immediately) while the page
   * that replaces it renders.
   */
  const navigate = useCallback((next: Page) => {
    startTransition(() => setPage(next));
    onNavigate?.(next);
  }, [onNavigate]);

  const activeDesktopTab: Page = page === "home" ? "chat" : page;

  const title = PAGE_TITLES[page];

  const desktopNavItems: { id: Page; label: string; hint: string }[] = [
    { id: "chat", label: "Chat settings", hint: "Appearance & media" },
    { id: "themes", label: "Themes", hint: "Palettes & bubbles" },
    { id: "account", label: "Account", hint: "Profile & accounts" },
    { id: "notifications", label: "Notifications", hint: "Alerts & sounds" },
    { id: "privacy", label: "Privacy & security", hint: "2FA & recovery" },
  ];

  /*
   * 4.27 — search inside settings, instead of more categories.
   *
   * The problem with a settings screen is never that it has too few sections;
   * it is that you cannot find the one switch you came for. Every runtime entry
   * here is a thing a person might type — "night", "vibrate", "haptics",
   * "wallpaper", "language", "two-step", "delete my account" — mapped to the
   * page that owns it, with the words that page uses so the result reads back
   * like an answer rather than a category.
   *
   * Deliberately a static list and not a crawl of the DOM: a DOM crawl would
   * only find what happens to be rendered, which is the one page you are already
   * on — exactly the case that needs no search.
   */
  const [settingsQuery, setSettingsQuery] = useState("");
  const settingsResults = useMemo(() => {
    const q = settingsQuery.trim().toLowerCase();
    if (q.length < 2) return [];
    return SEARCH_INDEX.filter(
      (entry) =>
        entry.label.toLowerCase().includes(q) || entry.words.includes(q)
    ).slice(0, 6);
  }, [settingsQuery]);

  return (
    <div className={fullPage ? "flex h-full w-full overflow-hidden bg-panel" : "flex max-h-[86dvh] overflow-hidden rounded-2xl md:h-[min(640px,84dvh)]"}>
      {/* Desktop Split-Pane Studio Rail */}
      <aside className="hidden md:flex md:w-[232px] md:shrink-0 md:flex-col md:border-e md:border-line/60 md:bg-inset/25 md:p-3">
        <button
          type="button"
          onClick={onOpenEditProfile}
          className="mb-3 flex w-full items-center gap-2.5 rounded-2xl border border-line/60 bg-panel-2/80 p-2.5 text-start transition hover:bg-hover"
        >
          <Avatar
            label={me ? userLabel(me) : "me"}
            src={me?.image}
            size={40}
            online={me?.isOnline}
            presence={me?.presenceStatus === "invisible" ? "invisible" : me?.presenceStatus}
            showOfflinePresence
            decoration={me?.avatarDecoration}
          />
          <span className="min-w-0 flex-1">
            <span className="block truncate text-[13px] font-bold text-ink">
              {me ? userLabel(me) : "…"}
            </span>
            <span className="block truncate text-[11px] text-accent">
              {me ? `@${me.username}` : ""}
            </span>
          </span>
        </button>

        {/*
          4.27 — the rail is a set of five destinations, and five is already more
          than anyone scans. A search box is worth more than a sixth category:
          it answers "where is the vibration switch" in one line instead of
          asking the reader to guess which of Appearance / Account / Privacy owns
          it.
        */}
        <label className="sr-only" htmlFor="settings-search">
          {t("Search settings")}
        </label>
        <input
          id="settings-search"
          type="search"
          value={settingsQuery}
          onChange={(event) => setSettingsQuery(event.target.value)}
          placeholder={t("Search settings")}
          className="mb-2 w-full rounded-xl border border-line/70 bg-panel-2 px-2.5 py-1.5 text-[12px] text-ink placeholder:text-fog focus:border-accent/60 focus:outline-none"
        />
        {settingsResults.length > 0 ? (
          <ul className="mb-2 space-y-0.5" data-settings-results="">
            {settingsResults.map((hit) => (
              <li key={`${hit.page}-${hit.label}`}>
                <button
                  type="button"
                  onClick={() => {
                    navigate(hit.page);
                    setSettingsQuery("");
                  }}
                  className="w-full rounded-lg px-2 py-1.5 text-start text-[12px] text-ink transition-colors hover:bg-hover"
                >
                  <span className="block truncate font-semibold">{t(hit.label)}</span>
                  <span className="block truncate text-[10px] text-fog">{t(PAGE_TITLES[hit.page])}</span>
                </button>
              </li>
            ))}
          </ul>
        ) : settingsQuery.trim().length >= 2 ? (
          <p className="mb-2 px-2 text-[11px] text-fog">{t("No setting matches that.")}</p>
        ) : null}

        <div className="mb-1.5 px-2 text-[10px] font-extrabold uppercase tracking-wider text-fog">
          {t("Settings Studio")}
        </div>
        <nav className="flex-1 space-y-1 overflow-y-auto">
          {desktopNavItems.map((item) => {
            const selected =
              activeDesktopTab === item.id ||
              (item.id === "privacy" &&
                (activeDesktopTab === "blocked" || activeDesktopTab === "devices"));
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => navigate(item.id)}
                className={`flex w-full flex-col rounded-xl px-3 py-2 text-start transition ${
                  selected
                    ? "bg-accent/15 text-accent ring-1 ring-accent/30"
                    : "text-ink hover:bg-hover"
                }`}
              >
                <span className="text-[13px] font-semibold">{t(item.label)}</span>
                <span className="truncate text-[10px] text-mist">{t(item.hint)}</span>
              </button>
            );
          })}
        </nav>
      </aside>

      {/* Main Content Pane (Compact single-column drill-down on phones, live detail pane on desktop) */}
      <div className="flex min-w-0 flex-1 flex-col overflow-hidden">
        <div className="flex items-center justify-between border-b border-line/60 px-4 py-3">
          <div className="flex items-center gap-2">
            {page !== "home" && (
              <button
                onClick={() =>
                  navigate(
                    page === "blocked" || page === "devices"
                      ? "privacy"
                      : page === "themes"
                        ? "chat"
                        : "home"
                  )
                }
                className={`flex h-8 w-8 items-center justify-center rounded-full text-mist hover:bg-hover-2 hover:text-ink ${
                  page !== "blocked" && page !== "devices" ? "md:hidden" : ""
                }`}
                aria-label={t("Back")}
              >
                <BackGlyph />
              </button>
            )}
            <h2 className="text-[15px] font-bold text-ink sm:text-[16px]">
              <span className="md:hidden">{t(title)}</span>
              <span className="hidden md:inline">
                {t(page === "home" ? "Chat settings" : title)}
              </span>
            </h2>
          </div>
          <button
            onClick={onClose}
            aria-label={t("Close settings")}
            className="flex h-8 w-8 items-center justify-center rounded-full text-mist transition-colors hover:bg-hover-2 hover:text-ink"
          >
            <XGlyph />
          </button>
        </div>

        <div className="flex-1 overflow-y-auto p-3.5 sm:p-4">
          {page === "home" && (
            <>
              <div className="md:hidden">
                <HomePage
                  onAccount={() => navigate("account")}
                  onChat={() => navigate("chat")}
                  onPrivacy={() => navigate("privacy")}
                  onNotifications={() => navigate("notifications")}
                  onOpenEditProfile={onOpenEditProfile}
                />
              </div>
              <div className="hidden md:block">
                <ChatSettingsPage onThemes={() => navigate("themes")} />
              </div>
            </>
          )}
          {page === "account" && (
            <AccountPage onOpenEditProfile={onOpenEditProfile} onOpenSecurity={onOpenSecurity} />
          )}
          {page === "chat" && <ChatSettingsPage onThemes={() => navigate("themes")} />}
          {page === "themes" && <ThemesPage onAdvanced={() => navigate("chat")} />}
          {page === "privacy" && (
            <PrivacyPage
              onOpenSecurity={onOpenSecurity}
              onBlocked={() => navigate("blocked")}
              onDevices={() => navigate("devices")}
            />
          )}
          {page === "notifications" && <NotificationsPage />}
          {page === "blocked" && <BlockedPage />}
          {page === "devices" && <DevicesPage />}
        </div>
      </div>
    </div>
  );
}

function HomePage({
  onAccount,
  onChat,
  onPrivacy,
  onNotifications,
  onOpenEditProfile,
}: {
  onAccount: () => void;
  onChat: () => void;
  onPrivacy: () => void;
  onNotifications: () => void;
  onOpenEditProfile?: () => void;
}) {
  const { data: me } = useMe();
  return (
    <div className="space-y-3">
      <button
        onClick={onOpenEditProfile}
        className="flex w-full items-center gap-3 rounded-2xl border border-line/60 bg-panel-2/80 px-3 py-3 text-start transition-colors hover:bg-hover hover:shadow-sm"
      >
        <Avatar
          label={me ? userLabel(me) : "me"}
          src={me?.image}
          size={52}
          online={me?.isOnline}
          presence={me?.presenceStatus === "invisible" ? "invisible" : me?.presenceStatus}
          showOfflinePresence
          decoration={me?.avatarDecoration}
        />
        <span className="min-w-0 flex-1">
          <span className="block truncate text-[15px] font-semibold text-ink">{me ? userLabel(me) : "…"}</span>
          <span className="block truncate text-[13px] text-accent">{me ? `@${me.username}` : ""}</span>
        </span>
        <ChevronGlyph />
      </button>
      <NavRow label="Account" hint="Profile, phone, accounts" onClick={onAccount} />
      <NavRow label="Chat settings" hint="Appearance, gestures, media" onClick={onChat} />
      <NavRow label="Notifications" hint="Alerts, sounds, devices" onClick={onNotifications} />
      <NavRow label="Privacy & security" hint="Who can see you, devices" onClick={onPrivacy} />
    </div>
  );
}

function AccountPage({
  onOpenEditProfile,
  onOpenSecurity,
}: {
  onOpenEditProfile?: () => void;
  onOpenSecurity?: () => void;
}) {
  const { data: me } = useMe();
  if (!me) return null;
  // Keyed by user id so the form below seeds itself once per account.
  return <AccountForm key={me.id} me={me} onOpenEditProfile={onOpenEditProfile} onOpenSecurity={onOpenSecurity} />;
}

function AccountForm({
  me,
  onOpenEditProfile,
  onOpenSecurity,
}: {
  me: NonNullable<ReturnType<typeof useMe>["data"]>;
  onOpenEditProfile?: () => void;
  onOpenSecurity?: () => void;
}) {
  const localizedUi = useUiText();
  const translateStaticLabel = usePersianText();
  const update = useUpdateMe();
  const { data: chats = [] } = useChats();
  /**
   * Seeded straight from `me` rather than copied in by an effect.
   *
   * The effect version re-ran on every refetch of the profile (a poll, a window
   * focus, any invalidation), overwriting whatever the user was in the middle of
   * typing. Initialising here reads the value once for this account; the `key`
   * on AccountPage handles the only case where it legitimately has to change.
   */
  const [username, setUsername] = useState(me.username ?? "");
  const [phone, setPhone] = useState(me.phone ?? "");
  const [firstName, setFirstName] = useState(me.firstName ?? "");
  const [lastName, setLastName] = useState(me.lastName ?? "");
  const [birthday, setBirthday] = useState(me.birthday ?? "");
  const [bio, setBio] = useState(me.bio ?? "");
  const [accounts, setAccounts] = useState<SavedAccount[]>(() =>
    upsertSavedAccount({
      id: me.id,
      username: me.username,
      email: me.email ?? "",
      displayName: me.displayName ?? me.name,
      image: me.image,
    })
  );
  const [userAvail, setUserAvail] = useState<boolean | null>(null);
  const [addOpen, setAddOpen] = useState(false);
  const [removeAccountId, setRemoveAccountId] = useState<string | null>(null);
  const [newUser, setNewUser] = useState("");
  const [newEmail, setNewEmail] = useState("");
  const [avail, setAvail] = useState<{ username?: boolean; email?: boolean }>({});

  const channels = chats.filter((c) => c.type === "channel" && c.createdBy === me?.id);

  const checkUsername = async (value: string) => {
    if (value.length < 3 || value === me?.username) {
      setUserAvail(null);
      return;
    }
    const res = await fetch(`/api/users/availability?username=${encodeURIComponent(value)}`);
    const body = await res.json().catch(() => null);
    setUserAvail(body?.username?.available ?? null);
  };

  const saveProfile = () => {
    const fields: Parameters<typeof update.mutate>[0] = {
      phone,
      firstName,
      lastName,
      birthday,
      bio,
    };
    if (username.trim() && username.trim() !== me?.username) {
      fields.username = username.trim();
    }
    update.mutate(fields, {
      onSuccess: () => toast.success("Account updated"),
      onError: (err) => toast.error((err as Error).message || "Couldn't save"),
    });
  };

  const setChannel = (id: string | null) => {
    update.mutate({ personalChannelId: id } as Parameters<typeof update.mutate>[0], {
      onSuccess: () => toast.success(id ? "Personal channel linked" : "Personal channel removed"),
    });
  };

  const startAddAccount = async () => {
    if (accounts.length >= MAX_SAVED_ACCOUNTS) {
      toast.error("You can have at most 3 accounts on this device");
      return;
    }
    if (!newUser || !newEmail) {
      toast.error("Enter a username and email to check availability");
      return;
    }
    const res = await fetch(
      `/api/users/availability?username=${encodeURIComponent(newUser)}&email=${encodeURIComponent(newEmail)}`
    );
    const body = await res.json().catch(() => null);
    const uOk = body?.username?.available !== false;
    const eOk = body?.email?.available !== false;
    setAvail({ username: uOk, email: eOk });
    if (!uOk || !eOk) {
      toast.error(!uOk && !eOk ? "Username and email are already in use" : !uOk ? "That username is already in use" : "That email is already in use");
      return;
    }
    await signOutAndLeave(
      `/register?add=1&username=${encodeURIComponent(newUser)}&email=${encodeURIComponent(newEmail)}`
    );
  };

  const removeAccount = (id: string) => {
    setRemoveAccountId(null);
    const next = removeSavedAccount(id);
    setAccounts(next);
    if (id === me?.id) {
      void signOutAndLeave();
    } else {
      toast.success("Account removed from this device");
    }
  };

  const logOut = () => signOutAndLeave();

  return (
    <div className="space-y-5">
      <section>
        <h3 className="mb-2 px-1 text-xs font-semibold uppercase tracking-wide text-fog"><Trans text={"Profile information"} /></h3>
        <div className="space-y-3 rounded-2xl border border-line bg-panel-2 p-4">
          <Field label="Username">
            <input
              value={username}
              onChange={(e) => {
                const v = e.target.value.replace(/[^a-zA-Z0-9_.]/g, "").toLowerCase();
                setUsername(v);
                void checkUsername(v);
              }}
              className="mc-input"
            />
            {userAvail === false && <p className="mt-1 text-xs text-danger"><Trans text={"That username is already taken."} /></p>}
            {userAvail === true && <p className="mt-1 text-xs text-online"><Trans text={"Username is available."} /></p>}
          </Field>
          <div className="grid grid-cols-2 gap-3">
            <Field label="First name">
              <input value={firstName} onChange={(e) => setFirstName(e.target.value)} className="mc-input" />
            </Field>
            <Field label="Last name">
              <input value={lastName} onChange={(e) => setLastName(e.target.value)} className="mc-input" />
            </Field>
          </div>
          <Field label="Phone number">
            <input value={phone} onChange={(e) => setPhone(e.target.value)} className="mc-input" placeholder="+1 555 0100" />
          </Field>
          <Field label="Birthday">
            <input type="date" value={birthday} onChange={(e) => setBirthday(e.target.value)} className="mc-input" />
          </Field>
          <Field label="Bio">
            <textarea value={bio} onChange={(e) => setBio(e.target.value.slice(0, 320))} rows={3} className="mc-textarea resize-none" />
          </Field>
          <Field label="Personal channel">
            {me?.personalChannel ? (
              <div className="flex items-center justify-between rounded-xl bg-inset px-3 py-2">
                <span className="text-sm text-ink">{me.personalChannel.name}</span>
                <button onClick={() => setChannel(null)} className="text-xs text-danger">
                  <Trans text={"Remove"} />
                </button>
              </div>
            ) : (
              <select
                className="mc-input"
                defaultValue=""
                onChange={(e) => e.target.value && setChannel(e.target.value)}
              >
                <option value=""><Trans text={"Add a channel you own…"} /></option>
                {channels.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name ?? "Channel"}
                  </option>
                ))}
              </select>
            )}
            {channels.length === 0 && !me?.personalChannel && (
              <p className="mt-1 text-xs text-fog"><Trans text={"Create a channel first, then link it here."} /></p>
            )}
          </Field>
          <button
            onClick={saveProfile}
            disabled={update.isPending}
            className="w-full rounded-xl bg-gradient-to-r from-accent to-accent-strong py-2.5 text-sm font-semibold text-white shadow-md transition-colors hover:shadow-lg disabled:opacity-50"
          >
            {update.isPending ? localizedUi("Saving…") : localizedUi("Save profile")}
          </button>
          {onOpenEditProfile && (
            <button onClick={onOpenEditProfile} className="w-full text-center text-xs text-accent">
              <Trans text={"Open full profile editor"} />
            </button>
          )}
        </div>
      </section>

      {onOpenSecurity && (
        <section>
          <h3 className="mb-2 px-1 text-xs font-semibold uppercase tracking-wide text-fog">
            <Trans text={"Connected recovery bots"} />
          </h3>
          <button
            type="button"
            onClick={onOpenSecurity}
            className="flex w-full items-center justify-between rounded-2xl border border-line bg-panel-2 px-4 py-3 text-start transition-colors hover:bg-hover"
          >
            <span className="min-w-0">
              <span className="block text-sm font-medium text-ink">
                <Trans text={"Telegram & Bale recovery bots"} />
              </span>
              <span className="block text-xs text-fog">
                <Trans text={"Connect your account to Telegram or Bale for password recovery"} />
              </span>
            </span>
            <ChevronGlyph />
          </button>
        </section>
      )}

      <section>
        <h3 className="mb-2 px-1 text-xs font-semibold uppercase tracking-wide text-fog"><Trans text={"Account management"} /></h3>
        <div className="overflow-hidden rounded-2xl border border-line bg-panel-2">
          {accounts.map((a) => (
            <div key={a.id} className="flex items-center gap-3 border-b border-line/60 px-4 py-3 last:border-0">
              <Avatar label={a.displayName || a.username} src={a.image} size={36} />
              <div className="min-w-0 flex-1">
                <div className="flex items-center gap-2">
                  <span className="truncate text-sm font-medium text-ink">@{a.username}</span>
                  {a.id === me?.id && (
                    <span className="rounded-md bg-accent/15 px-1.5 py-0.5 text-[10px] font-semibold uppercase text-accent">
                      <Trans text={"Active"} />
                    </span>
                  )}
                </div>
                <div className="truncate text-xs text-fog">{a.email}</div>
              </div>
              <button onClick={() => setRemoveAccountId(a.id)} aria-label={`Remove ${a.username} from this device`} className="text-xs font-semibold text-danger">
                <Trans text={"Remove"} />
              </button>
            </div>
          ))}
        </div>
        {removeAccountId && (
          <div className="mt-2 space-y-2 rounded-xl border border-danger/30 bg-panel-2 p-3" role="group" aria-label={translateStaticLabel("Confirm account removal")}>
            <p className="text-sm text-ink"><PersianText text={"Remove @"} />{accounts.find((a) => a.id === removeAccountId)?.username} <PersianText text={"from this device? You can sign in again later."} /></p>
            <div className="flex justify-end gap-2">
              <button type="button" className="rounded-xl px-3 py-2 text-ink hover:bg-hover-2" onClick={() => setRemoveAccountId(null)}><Trans text={"Cancel"} /></button>
              <button type="button" className="rounded-xl bg-danger px-3 py-2 text-white" onClick={() => removeAccount(removeAccountId)}><Trans text={"Remove account"} /></button>
            </div>
          </div>
        )}
        <p className="mt-1 px-1 text-xs text-fog">{accounts.length}/{MAX_SAVED_ACCOUNTS} <PersianText text={"accounts on this device"} /></p>
        {!addOpen ? (
          <button
            onClick={() => {
              if (accounts.length >= MAX_SAVED_ACCOUNTS) {
                toast.error("Maximum of 3 accounts reached");
                return;
              }
              setAddOpen(true);
            }}
            className="mt-3 w-full rounded-xl border border-line py-2.5 text-sm font-semibold text-ink hover:bg-hover"
          >
            <Trans text={"Add account"} />
          </button>
        ) : (
          <div className="mt-3 space-y-2 rounded-2xl border border-line bg-panel-2 p-3">
            <Field label="New username">
              <input value={newUser} onChange={(e) => setNewUser(e.target.value.toLowerCase())} className="mc-input" />
              {avail.username === false && <p className="text-xs text-danger"><Trans text={"Username already in use"} /></p>}
            </Field>
            <Field label="New email">
              <input value={newEmail} onChange={(e) => setNewEmail(e.target.value)} className="mc-input" />
              {avail.email === false && <p className="text-xs text-danger"><Trans text={"Email already in use"} /></p>}
            </Field>
            <button onClick={() => void startAddAccount()} className="w-full rounded-xl bg-accent py-2 text-sm font-semibold text-white">
              <Trans text={"Check & continue to register"} />
            </button>
          </div>
        )}
        <button onClick={() => void logOut()} className="mt-2 w-full rounded-xl border border-danger/40 py-2.5 text-sm font-semibold text-danger">
          <Trans text={"Log out"} />
        </button>
      </section>
    </div>
  );
}

function ChatSettingsPage({ onThemes }: { onThemes: () => void }) {
  const translateStaticLabel = usePersianText();
  const t = useT();
  const { prefs, setPrefs } = usePrefs();
  const night = shouldUseNight(prefs);
  const nameColors = night ? NAME_COLORS : NAME_COLORS_DAY;
  return (
    <div className="space-y-5">
      <section>
        <h3 className="mb-2 px-1 text-xs font-semibold uppercase tracking-wide text-fog">{t("Appearance")}</h3>
        <div className="space-y-4 rounded-2xl border border-line bg-panel-2 p-4">
          {/*
            Colour theme. Telegram offers Day / Night as two preview cards
            rather than a "switch to…" toggle, so you can see what you are
            choosing. While auto-night is on the choice is made by the clock,
            so the cards show the current result and explain why.
          */}
          <div>
            <div className="mb-2 flex items-baseline justify-between">
              <span className="text-sm font-medium text-ink">{t("Color theme")}</span>
              {prefs.autoNight && (
                <span className="text-[12px] text-fog">Auto · {night ? "night" : "day"} until {night ? "7am" : "7pm"}</span>
              )}
            </div>
            <div className="grid grid-cols-2 gap-2" role="radiogroup" aria-label={t("Color theme")}>
              <ThemeCard
                label="Day"
                mode="day"
                selected={!night}
                disabled={prefs.autoNight}
                onSelect={() => setPrefs({ theme: "day", autoNight: false })}
              />
              <ThemeCard
                label="Night"
                mode="dark"
                selected={night}
                disabled={prefs.autoNight}
                onSelect={() => setPrefs({ theme: "dark", autoNight: false })}
              />
            </div>
          </div>
          <div>
            <div className="mb-2 flex items-baseline justify-between">
              <span className="text-sm font-medium text-ink">{t("Language")}</span>
            </div>
            {/* Interface language. What it changes is DIRECTION: Persian mirrors
                the whole chrome (docs/ACCESSIBILITY.md documents the logical-
                property contract), while message text stays per-paragraph via
                dir="auto". A two-option set is honest: only RTL languages need
                a row today. */}
            <div className="grid grid-cols-2 gap-2" role="radiogroup" aria-label={t("Language")}>
              <LanguageCard label="English" selected={prefs.language !== "fa"} onSelect={() => setPrefs({ language: "en" })} />
              <LanguageCard label="فارسی" selected={prefs.language === "fa"} onSelect={() => setPrefs({ language: "fa" })} />
            </div>
          </div>
          <Slider
            label={t("Text size")}
            value={prefs.textSize}
            min={12}
            max={20}
            valueText={`${prefs.textSize}px`}
            onChange={(next) => setPrefs({ textSize: next })}
          />
          <div>
            <div className="mb-2 text-sm font-medium text-ink"><Trans text={"Chat wallpaper"} /></div>
            <div className="grid grid-cols-3 gap-2">
              {WALLPAPERS.map((w) => (
                  <button
                    key={w.id}
                    onClick={() => setPrefs({ wallpaper: w.id as WallpaperId })}
                    aria-label={w.label}
                    aria-pressed={prefs.wallpaper === w.id}
                    className={`h-14 rounded-xl border bg-canvas ${prefs.wallpaper === w.id ? "border-accent ring-2 ring-accent/40" : "border-line"}`}
                    // Preview in the theme that is actually on screen, so the
                    // swatch matches what the chat will look like.
                    style={{ backgroundImage: night ? w.css : w.dayCss, backgroundSize: w.id === "dots" ? "12px 12px" : "cover" }}
                    title={w.label}
                  />
                ))}
              </div>
            </div>
            <div>
              <div className="mb-2 text-sm font-medium text-ink"><Trans text={"Name color"} /></div>
              <div className="flex gap-2">
                {(Object.keys(nameColors) as NameColorId[]).map((id) => (
                  <button
                    key={id}
                    onClick={() => setPrefs({ nameColor: id })}
                    className={`h-8 w-8 rounded-full ring-offset-2 ring-offset-panel-2 transition-shadow ${prefs.nameColor === id ? "ring-2 ring-accent" : ""}`}
                    style={{ background: nameColors[id] }}
                    aria-label={id}
                    aria-pressed={prefs.nameColor === id}
                  />
                ))}
              </div>
            </div>
            <div>
              <div className="mb-2 text-sm font-medium text-ink"><Trans text={"Message color"} /></div>
              <div className="grid grid-cols-3 gap-2" role="radiogroup" aria-label={translateStaticLabel("Message color")}>
                {(Object.keys(MESSAGE_COLORS) as MessageColorId[]).map((id) => {
                  const c = MESSAGE_COLORS[id];
                  const selected = prefs.messageColor === id;
                  return (
                    <button
                      key={id}
                      onClick={() => setPrefs({ messageColor: id })}
                      role="radio"
                      aria-checked={selected}
                      aria-label={c.label}
                      title={c.label}
                      className={`flex h-14 items-center justify-center rounded-xl border transition-shadow ${
                        selected ? "border-accent ring-2 ring-accent/40" : "border-line hover:border-line-strong"
                      }`}
                      style={{
                        // Preview in the theme actually on screen so the swatch
                        // shows exactly how the message will read.
                        backgroundImage: night ? `linear-gradient(180deg, ${c.night[0]} 0%, ${c.night[1]} 100%)` : undefined,
                        backgroundColor: night ? undefined : c.day,
                      }}
                    >
                      <span
                        className="rounded-md px-2 py-0.5 text-[12px] font-semibold leading-tight"
                        style={{ color: night ? c.nightText : c.dayText }}
                      >
                        Aa
                      </span>
                    </button>
                  );
                })}
              </div>
              <p className="mt-1 text-[12px] leading-snug text-fog">
                <PersianText text={"Colour of your outgoing messages. Every choice keeps the text readable in Day and Night."} />
              </p>
            </div>
            <button onClick={onThemes} className="w-full text-start text-sm text-accent">
              <Trans text={"Browse wallpapers"} />
            </button>
            <SelectRow
              label="Message corners"
              value={prefs.messageCorners}
              options={[
                { id: "rounded", label: "Rounded" },
                { id: "soft", label: "Soft" },
                { id: "sharp", label: "Sharp" },
              ]}
              onChange={(v) => setPrefs({ messageCorners: v as MessageCorners })}
            />
            <SelectRow
              label="Chat list view"
              value={prefs.chatListView}
              options={[
                { id: "two", label: "Two-line" },
                { id: "three", label: "Three-line" },
              ]}
              onChange={(v) => setPrefs({ chatListView: v as ChatListView })}
            />
            <div>
              <div className="mb-2 text-sm font-medium text-ink"><Trans text={"App icon"} /></div>
              <div className="flex gap-2">
                {(Object.keys(APP_ICON_HUES) as AppIconId[]).map((id) => (
                  <button
                    key={id}
                    onClick={() => setPrefs({ appIcon: id })}
                    className={`flex h-12 w-12 items-center justify-center rounded-2xl text-white ${prefs.appIcon === id ? "ring-2 ring-accent" : ""}`}
                    style={{ background: APP_ICON_HUES[id] }}
                    title={id}
                  >
                    M
                  </button>
                ))}
              </div>
            </div>
          </div>
        </section>

        <section>
          <h3 className="mb-2 px-1 text-xs font-semibold uppercase tracking-wide text-fog"><Trans text={"Chat list gestures"} /></h3>
          <div className="rounded-2xl border border-line bg-panel-2 p-4">
            <SelectRow
              label="Swipe action"
              value={prefs.swipeAction}
              options={[
                { id: "archive", label: "Archive" },
                { id: "pin", label: "Pin" },
                { id: "delete", label: "Delete" },
                { id: "mute", label: "Mute" },
                { id: "folder", label: "Change folder" },
              ]}
              onChange={(v) => setPrefs({ swipeAction: v as SwipeAction })}
            />
            <p className="mt-2 text-xs text-fog">Swipe a chat in the list to {prefs.swipeAction} it.</p>
          </div>
        </section>

        <section>
          <h3 className="mb-2 px-1 text-xs font-semibold uppercase tracking-wide text-fog"><Trans text={"Night mode"} /></h3>
          <div className="rounded-2xl border border-line bg-panel-2 px-4 py-3">
            <ToggleRow
              title={translateStaticLabel("Auto night mode")}
              description="Switch to night theme after 7pm and back at 7am."
              checked={prefs.autoNight}
              onChange={(v) => setPrefs({ autoNight: v })}
            />
          </div>
        </section>

        <section>
          <h3 className="mb-2 px-1 text-xs font-semibold uppercase tracking-wide text-fog"><Trans text={"Media and sound"} /></h3>
          <div className="overflow-hidden rounded-2xl border border-line bg-panel-2 px-4">
            <ToggleRow title={translateStaticLabel("Tap to show next media")} description="Advance through albums with a tap." checked={prefs.tapNextMedia} onChange={(v) => setPrefs({ tapNextMedia: v })} />
            <div className="border-t border-line/60" />
            <ToggleRow title={translateStaticLabel("Pause music while recording")} checked={prefs.pauseMusicRecording} onChange={(v) => setPrefs({ pauseMusicRecording: v })} />
            <div className="border-t border-line/60" />
            <ToggleRow title={translateStaticLabel("Pause music while playing media")} checked={prefs.pauseMusicMedia} onChange={(v) => setPrefs({ pauseMusicMedia: v })} />
            <div className="border-t border-line/60" />
            <ToggleRow
              title={translateStaticLabel("Save listening history")}
              description="Recently played shows up in Music. Turn off and new plays stop being recorded."
              checked={prefs.historyEnabled}
              onChange={(v) => setPrefs({ historyEnabled: v })}
            />
            <div className="border-t border-line/60 px-0 py-3">
              <p className="text-[12px] leading-snug text-fog" data-music-platform-note="">
                <PersianText text={"Music plays in this browser on phones, tablets, and desktops. For lock-screen controls and background audio on iPhone/iPad, install MatChat to your Home Screen. Android and desktop browsers usually keep Media Session controls without installing."} />
              </p>
            </div>
            <div className="border-t border-line/60 py-3">
              <SelectRow
                label="Microphone for voice messages"
                value={prefs.microphone}
                options={[
                  { id: "default", label: "Default" },
                  { id: "communications", label: "Communications" },
                ]}
                onChange={(v) => setPrefs({ microphone: v as MicDevice })}
              />
            </div>
          </div>
        </section>

        <section>
          <h3 className="mb-2 px-1 text-xs font-semibold uppercase tracking-wide text-fog"><Trans text={"Other settings"} /></h3>
          <div className="overflow-hidden rounded-2xl border border-line bg-panel-2 px-4">
            <ToggleRow title={translateStaticLabel("Send with Enter")} description="Shift+Enter still inserts a new line." checked={prefs.sendWithEnter} onChange={(v) => setPrefs({ sendWithEnter: v })} />
            <ToggleRow
              title={translateStaticLabel("Compact player bar")}
              description="Shrink the minimised music bar to artwork, title, play and close."
              checked={prefs.compactPlayer}
              onChange={(v) => setPrefs({ compactPlayer: v })}
            />
            {/*
              Simple mode is the owner's "one primary action per screen" rule as
              a switch: it hides badges, folder chips and secondary meta rather
              than removing the features, so nothing is lost — it is folded.
            */}
            {/*
              4.31 — how much this browser is holding, and one button to let it
              go. The number is real (`navigator.storage.estimate()`), and the
              copy says whose space it is, because "340 MB" on a settings screen
              with no owner reads as a threat.
            */}
            <CachedMediaRow />
            {/*
              5.10 — what this browser has counted, and one button to forget it.
              Next to "cached media" because both answer "what does this app
              keep on my machine".
            */}
            <UsageRow />
            <ToggleRow
              title={translateStaticLabel("Simple mode")}
              description="Hide badges, folder chips and secondary labels. Fewer things on every screen."
              checked={prefs.simpleMode}
              onChange={(v) => setPrefs({ simpleMode: v })}
            />
            <ToggleRow
              title={translateStaticLabel("Vibration")}
              description="A short tap when you send, react or when something fails. Phones only."
              checked={prefs.haptics}
              onChange={(v) => setPrefs({ haptics: v })}
            />
            {/*
              7.1 — four synthesised tones, not four shipped files: send,
              receive, open and error. One switch, off by default, and the
              sound is generated rather than downloaded so it costs no request
              and can be retuned by editing a frequency.
            */}
            <ToggleRow
              title={translateStaticLabel("Sounds")}
              description="A quiet tone when a message is sent or arrives. Off means the app is silent."
              checked={prefs.sounds}
              onChange={(v) => setPrefs({ sounds: v })}
            />
            <div className="border-t border-line/60 py-3">
              <SelectRow
                label="Undo send window"
                value={String(prefs.undoSendWindow)}
                options={UNDO_WINDOW_SECONDS.map((seconds) => ({
                  id: String(seconds),
                  label: seconds === 0 ? "Off — send immediately" : `${seconds} seconds`,
                }))}
                onChange={(v) => setPrefs({ undoSendWindow: clampUndoWindow(v) })}
              />
              <p className="mt-1 text-xs text-fog">
                <PersianText text={"A send you cancel was never sent — nothing reaches the other side, and no copy of it is left in the chat. Leaving the tab while one is waiting still sends it; only Undo stops it."} />
              </p>
            </div>
          </div>
        </section>
      </div>
    );
  }

  /**
   * Miniature chat preview used to pick Day or Night. Painted with literal
   * colours — not the theme tokens — because each card must show its own theme
   * regardless of which one is currently applied to the page.
   */
  function ThemeCard({
    label,
    mode,
    selected,
    disabled,
    onSelect,
  }: {
    label: string;
    mode: "day" | "dark";
    selected: boolean;
    disabled?: boolean;
    onSelect: () => void;
  }) {
    const t = useT();
    const day = mode === "day";
    const palette = day
      ? { canvas: "#dfe7ef", inBubble: "#ffffff", outBubble: "#effdde", ink: "#000000", panel: "#ffffff", accent: "#3390ec" }
      : { canvas: "#0b0d14", inBubble: "#1e232f", outBubble: "#10B981", ink: "#f0f2f5", panel: "#12141c", accent: "#10B981" };
    return (
      <button
        type="button"
        role="radio"
        aria-checked={selected}
        aria-label={`${label} theme`}
        onClick={onSelect}
        className={`overflow-hidden rounded-2xl border text-start transition-shadow ${
          selected ? "border-accent ring-2 ring-accent/40" : "border-line hover:border-line-strong"
        } ${disabled ? "opacity-60" : ""}`}
      >
        <div className="relative h-[84px] w-full p-2.5" style={{ background: palette.canvas }}>
          <span
            className="absolute start-2.5 top-2.5 block h-5 w-[58%] rounded-[10px] rounded-se-[4px]"
            style={{ background: palette.inBubble, boxShadow: "0 1px 2px rgba(16,35,47,0.15)" }}
          />
          <span
            className="absolute end-2.5 top-[34px] block h-5 w-[50%] rounded-[10px] rounded-ee-[4px]"
            style={{ background: palette.outBubble, boxShadow: "0 1px 2px rgba(16,35,47,0.15)" }}
          />
          <span
            className="absolute bottom-2 start-2.5 end-2.5 flex h-6 items-center justify-end rounded-full pe-1"
            style={{ background: palette.panel, boxShadow: "0 1px 2px rgba(16,35,47,0.12)" }}
          >
            <span className="block h-4 w-4 rounded-full" style={{ background: palette.accent }} />
          </span>
        </div>
        <div className="flex items-center justify-between px-3 py-2">
          <span className="text-sm font-medium text-ink">{t(label)}</span>
          <span
            aria-hidden
            className={`flex h-4 w-4 items-center justify-center rounded-full border ${
              selected ? "border-accent bg-accent text-white" : "border-line-strong text-transparent"
            }`}
          >
            <svg width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="3.5" strokeLinecap="round" strokeLinejoin="round">
              <path d="m5 12 5 5L20 7" />
            </svg>
          </span>
        </div>
      </button>
    );
  }

  /** One language option. The selected card shows the native name next to it. */
  function LanguageCard({
    label,
    selected,
    onSelect,
  }: {
    label: string;
    selected: boolean;
    onSelect: () => void;
  }) {
    return (
      <button
        type="button"
        role="radio"
        aria-checked={selected}
        aria-label={`${label} language`}
        onClick={onSelect}
        className={`flex items-center justify-between rounded-2xl border px-3.5 py-3 transition-shadow ${
          selected ? "border-accent ring-2 ring-accent/40" : "border-line hover:border-line-strong"
        }`}
      >
        <span className="text-sm font-medium text-ink">{label}</span>
        <span
          aria-hidden
          className={`flex h-4 w-4 items-center justify-center rounded-full border ${
            selected ? "border-accent bg-accent text-white" : "border-line-strong text-transparent"
          }`}
        >
          <svg width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="3.5" strokeLinecap="round" strokeLinejoin="round">
            <path d="m5 12 5 5L20 7" />
          </svg>
        </span>
      </button>
    );
  }

/** The appearance knobs the themes page owns — what "reset" actually resets. */
const APPEARANCE_KEYS = [
  "theme",
  "autoNight",
  "wallpaper",
  "textSize",
  "messageCorners",
  "nameColor",
  "messageColor",
  "chatListView",
  "compactPlayer",
] as const satisfies readonly (keyof ChatPrefs)[];

const THEME_PRESETS: Array<{ label: string; theme: ChatPrefs["theme"]; wallpaper: ChatPrefs["wallpaper"]; messageColor: ChatPrefs["messageColor"] }> = [
  { label: "Day", theme: "day", wallpaper: "default", messageColor: "teal" },
  { label: "Night", theme: "dark", wallpaper: "default", messageColor: "teal" },
  { label: "Aurora", theme: "dark", wallpaper: "aurora", messageColor: "purple" },
  { label: "Mint", theme: "day", wallpaper: "mint", messageColor: "green" },
];

/** Theme presets first; individual wallpaper and appearance controls stay available. */
function ThemesPage({ onAdvanced }: { onAdvanced: () => void }) {
    const { prefs, setPrefs } = usePrefs();
    const t = useT();
    const [advanced, setAdvanced] = useState(false);
    const night = shouldUseNight(prefs);
    // "Why has my app gone strange" is answerable in one click now: the page that
    // changes appearance is the page that can un-change its choices, without
    // asking anybody which of nine switches they moved.
    const resetAppearance = () => {
      const patch: Partial<ChatPrefs> = {};
      for (const key of APPEARANCE_KEYS) {
        (patch as Record<string, unknown>)[key] = DEFAULT_CHAT_PREFS[key];
      }
      setPrefs(patch);
      toast.success("Appearance reset");
    };
    return (
      <div className="space-y-3">
        <div className="grid grid-cols-2 gap-3" data-theme-presets="">
          {THEME_PRESETS.map((preset) => {
            const wallpaper = WALLPAPERS.find((item) => item.id === preset.wallpaper)!;
            const selected = !prefs.autoNight && prefs.theme === preset.theme && prefs.wallpaper === preset.wallpaper && prefs.messageColor === preset.messageColor;
            return (
              <button key={preset.label} type="button" aria-pressed={selected}
                onClick={() => setPrefs({ theme: preset.theme, autoNight: false, wallpaper: preset.wallpaper, messageColor: preset.messageColor })}
                className={`overflow-hidden rounded-2xl border p-2 text-start ${selected ? "border-accent ring-2 ring-accent/40" : "border-line"}`}>
                <span className="mb-2 block h-16 rounded-xl bg-canvas" style={{ backgroundImage: preset.theme === "dark" ? wallpaper.css : wallpaper.dayCss, backgroundSize: "cover" }} />
                <span className="text-sm font-medium text-ink">{t(preset.label)}</span>
              </button>
            );
          })}
        </div>
        <button type="button" aria-expanded={advanced} aria-controls="advanced-appearance" onClick={() => setAdvanced((value) => !value)}
          className="rounded-lg px-2 py-1 text-sm font-semibold text-accent hover:bg-hover">{t("Advanced")}</button>
        {advanced && <div id="advanced-appearance" className="space-y-3">
        <div className="grid grid-cols-2 gap-3">
          {WALLPAPERS.map((w) => (
            <button
              key={w.id}
              onClick={() => setPrefs({ wallpaper: w.id })}
              aria-pressed={prefs.wallpaper === w.id}
              className={`overflow-hidden rounded-2xl border p-2 text-start ${prefs.wallpaper === w.id ? "border-accent ring-2 ring-accent/40" : "border-line"}`}
            >
              <div
                className="mb-2 h-16 rounded-xl bg-canvas"
                style={{
                  backgroundImage: night ? w.css : w.dayCss,
                  backgroundSize: w.id === "dots" ? "12px 12px" : "cover",
                }}
              />
              <div className="text-sm font-medium text-ink">{w.label}</div>
            </button>
          ))}
        </div>
        <div className="flex items-center justify-between gap-3 rounded-[var(--radius-md)] border border-line px-3 py-2.5">
          <div className="min-w-0">
            <p className="text-[13px] font-medium text-ink">
              <Trans text="Reset appearance" />
            </p>
            <p className="text-[11px] text-fog">
              <Trans text="Theme, wallpaper, text size, corners and bubble colours." />
            </p>
          </div>
          <button
            type="button"
            onClick={resetAppearance}
            className="shrink-0 rounded-full border border-line px-3 py-1.5 text-[12px] font-semibold text-mist transition-colors hover:bg-hover-2 hover:text-ink"
          >
            <Trans text="Reset" />
          </button>
        </div>
        <button type="button" onClick={onAdvanced} className="rounded-lg px-2 py-1 text-sm font-semibold text-accent hover:bg-hover">{t("More appearance settings")}</button>
        </div>}
      </div>
    );
  }

/**
 * The login email, and the flow that moves it.
 *
 * This used to be a read-only box — and before that, an editable box whose
 * value went only into device-local preferences while the database kept the old
 * address, which is how an account ends up with a login its owner no longer
 * recognises. The change below is real: the new address is checked for
 * availability, the current password is re-verified, and the move completes
 * only after the new inbox proves itself via the mailed link. Until then the
 * old address keeps signing in, which the copy states plainly so nobody waits
 * on a change that has not happened yet.
 */
function LoginEmailSection({ email }: { email: string }) {
  const localizedUi = useUiText();
  const translateStaticLabel = usePersianText();
  const changeEmail = useChangeEmail();
  const [open, setOpen] = useState(false);
  const [newEmail, setNewEmail] = useState("");
  const [password, setPassword] = useState("");
  const [avail, setAvail] = useState<boolean | null>(null);
  const [verified, setVerified] = useState<boolean | null>(null);
  const [done, setDone] = useState<string | null>(null);

  useEffect(() => {
    let alive = true;
    fetch("/api/me/email-verification", { cache: "no-store" })
      .then((r) => (r.ok ? r.json() : null))
      .then((body) => {
        if (alive && body && typeof body.verified === "boolean") setVerified(body.verified);
      })
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, []);

  const checkAvail = async (value: string) => {
    const v = value.trim().toLowerCase();
    if (!v || !v.includes("@") || v === email.trim().toLowerCase()) {
      setAvail(null);
      return;
    }
    const res = await fetch(`/api/users/availability?email=${encodeURIComponent(v)}`);
    const body = await res.json().catch(() => null);
    setAvail(body?.email?.available ?? null);
  };

  const submit = () => {
    const v = newEmail.trim().toLowerCase();
    if (!v || !password) return;
    changeEmail.mutate(
      { newEmail: v, currentPassword: password },
      {
        onSuccess: (res) => {
          setDone(
            res.message ??
              `A verification link is on its way to ${v}. Your login stays ${email} until you open it.`
          );
          setPassword("");
          setAvail(null);
        },
        onError: (err) => {
          toast.error((err as Error)?.message || "Couldn't start the email change");
        },
      }
    );
  };

  const sameAsCurrent =
    newEmail.trim().toLowerCase() !== "" &&
    newEmail.trim().toLowerCase() === email.trim().toLowerCase();
  const canSubmit =
    !changeEmail.isPending &&
    newEmail.trim().length > 3 &&
    newEmail.includes("@") &&
    !sameAsCurrent &&
    avail !== false &&
    password.length > 0;

  return (
    <div>
      <Field label="Login email">
        <div className="flex items-center gap-2">
          <input value={email} readOnly disabled className="mc-input opacity-70" aria-describedby="login-email-hint" />
          {verified === true && (
            <span className="shrink-0 rounded-md bg-online/15 px-1.5 py-0.5 text-[10px] font-semibold uppercase text-online">
              <Trans text={"Verified"} />
            </span>
          )}
          {verified === false && (
            <span className="shrink-0 rounded-md bg-accent/15 px-1.5 py-0.5 text-[10px] font-semibold uppercase text-accent">
              <Trans text={"Unverified"} />
            </span>
          )}
        </div>
      </Field>
      <p id="login-email-hint" className="mt-1 px-1 text-xs leading-snug text-fog">
        <PersianText text={"This is the address you sign in with, and where email password-reset links are sent."} />
      </p>

      {done ? (
        <div role="status" className="mt-2 rounded-xl border border-accent/25 bg-accent/10 px-3 py-2.5 text-[13px] leading-snug text-ink">
          {done}
          <button
            onClick={() => {
              setDone(null);
              setOpen(false);
              setNewEmail("");
            }}
            className="mt-1 block text-xs font-semibold text-accent"
          >
            <Trans text={"Dismiss"} />
          </button>
        </div>
      ) : !open ? (
        <button
          onClick={() => setOpen(true)}
          className="mt-2 w-full rounded-xl border border-line py-2 text-sm font-semibold text-ink hover:bg-hover"
        >
          <Trans text={"Change login email"} />
        </button>
      ) : (
        <div className="mt-2 space-y-2 rounded-xl border border-line bg-canvas p-3">
          <Field label="New email">
            <input
              type="email"
              value={newEmail}
              onChange={(e) => {
                setNewEmail(e.target.value);
                void checkAvail(e.target.value);
              }}
              autoComplete="email"
              className="mc-input"
              placeholder="you@new-address.com"
            />
            {sameAsCurrent && (
              <p className="mt-1 text-xs text-fog"><PersianText text={"This is already your login email."} /></p>
            )}
            {!sameAsCurrent && avail === false && (
              <p className="mt-1 text-xs text-danger"><PersianText text={"That email is already in use."} /></p>
            )}
            {!sameAsCurrent && avail === true && (
              <p className="mt-1 text-xs text-online"><PersianText text={"Available — we will mail it a confirmation link."} /></p>
            )}
          </Field>
          <Field label="Current password">
            <input
              type="password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              autoComplete="current-password"
              className="mc-input"
              placeholder={translateStaticLabel("Confirm it is you")}
            />
          </Field>
          <p className="px-1 text-xs leading-snug text-fog">
            Your login stays {email} until the new address is verified. A notice goes to this
            address as well, so a change you did not ask for is visible while it can still be
            stopped.
          </p>
          <div className="flex gap-2">
            <button
              onClick={() => {
                setOpen(false);
                setNewEmail("");
                setPassword("");
                setAvail(null);
              }}
              disabled={changeEmail.isPending}
              className="flex-1 rounded-xl py-2 text-sm text-mist hover:bg-hover-2 disabled:opacity-50"
            >
              <Trans text={"Cancel"} />
            </button>
            <button
              onClick={submit}
              disabled={!canSubmit}
              className="flex-1 rounded-xl bg-accent py-2 text-sm font-semibold text-white disabled:opacity-50"
            >
              {changeEmail.isPending ? localizedUi("Sending…") : localizedUi("Send confirmation link")}
            </button>
          </div>
        </div>
      )}
    </div>
  );
}

function PrivacyPage({
  onOpenSecurity,
  onBlocked,
  onDevices,
}: {
  onOpenSecurity?: () => void;
  onBlocked: () => void;
  onDevices: () => void;
}) {
  const localizedUi = useUiText();
  const translateStaticLabel = usePersianText();
  const { data: me, refetch } = useMe();
  const update = useUpdateSettings();
  const { prefs, setPrefs } = usePrefs();
  const privacy = me?.privacy ?? DEFAULT_PRIVACY;

  const [twoStepAction, setTwoStepAction] = useState<"enable" | "disable" | null>(null);
  const [twoStepPassword, setTwoStepPassword] = useState("");
  const [twoStepError, setTwoStepError] = useState("");
  const [twoStepBusy, setTwoStepBusy] = useState(false);

  const closeTwoStep = () => {
    setTwoStepAction(null);
    setTwoStepPassword("");
    setTwoStepError("");
  };
  const submitTwoStep = async () => {
    if (!twoStepAction || twoStepBusy) return;
    const enable = twoStepAction === "enable";
    if (twoStepPassword.length < (enable ? PASSWORD_MIN_LENGTH : 1)) {
      setTwoStepError(enable ? `Password must be at least ${PASSWORD_MIN_LENGTH} characters` : "Enter your two-step password");
      return;
    }
    setTwoStepBusy(true);
    setTwoStepError("");
    try {
      const res = await fetch("/api/security/two-step", {
        method: enable ? "POST" : "DELETE",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ password: twoStepPassword }),
      });
      const body = await res.json().catch(() => null);
      if (!res.ok) {
        setTwoStepError(body?.error || `Couldn't ${enable ? "enable" : "disable"} two-step`);
        return;
      }
      setPrefs({ twoStep: enable });
      closeTwoStep();
      toast.success(`Two-step verification ${enable ? "enabled" : "disabled"}`);
      void refetch();
    } catch {
      setTwoStepError("Couldn't reach the server. Please try again.");
    } finally {
      setTwoStepBusy(false);
    }
  };

  const changeScope = (key: string, scope: PrivacyWho) => {
    if (key === "lastSeen") {
      update.mutate({ lastSeen: scope as PrivacyScope });
    } else {
      update.mutate({ privacyExtra: { [key]: scope } });
    }
    // Mirror into local prefs so the control responds instantly; the server
    // copy above is the one that is actually enforced.
    setPrefs({ privacy: { ...prefs.privacy, [key]: scope } });
  };

  /**
   * Only scopes the server actually enforces are offered. Rows for Calls,
   * Gifts and Saved music were removed rather than left in place: those
   * features do not exist, so the control could not deny anything and only
   * suggested a protection the app does not provide.
   *
   * `hint` states plainly what each scope governs, since "Invites" and
   * "Forwarded messages" are otherwise easy to misread.
   */
  const items: { key: string; title: string; hint: string; fallback: PrivacyWho }[] = [
    { key: "lastSeen", title: "Last seen & online", hint: "Who can see when you were last active.", fallback: "everyone" },
    { key: "photo", title: "Profile photo", hint: "Who can see your picture, here and in search results.", fallback: "everyone" },
    { key: "bio", title: "Bio", hint: "Who can read your bio.", fallback: "everyone" },
    { key: "phone", title: "Phone number", hint: "Who can see your number on your profile.", fallback: "contacts" },
    { key: "birthday", title: "Birthday", hint: "Who can see your date of birth.", fallback: "contacts" },
    { key: "forwards", title: "Forwarded messages", hint: "Who may be shown as the author when your message is forwarded on. Restricting this keeps the forward but removes your name.", fallback: "everyone" },
    { key: "invites", title: "Group invites", hint: "Who may add you to groups and channels.", fallback: "everyone" },
  ];

  return (
    <div className="space-y-5">
      <section>
        <h3 className="mb-2 px-1 text-xs font-semibold uppercase tracking-wide text-fog"><Trans text={"Security"} /></h3>
        <div className="overflow-hidden rounded-2xl border border-line bg-panel-2">
          <ToggleRow
            title={translateStaticLabel("Two-step verification")}
            description="Require a second password after sign-in."
            checked={!!me?.twoStepEnabled}
            onChange={(v) => { setTwoStepPassword(""); setTwoStepError(""); setTwoStepAction(v ? "enable" : "disable"); }}
          />
          {twoStepAction && (
            <form className="space-y-3 border-t border-line/60 px-4 py-3" onSubmit={(event) => { event.preventDefault(); void submitTwoStep(); }}>
              <label htmlFor="two-step-password" className="block text-sm font-medium text-ink">
                {twoStepAction === "enable" ? localizedUi("Choose a two-step password") : localizedUi("Enter your two-step password")}
              </label>
              {twoStepAction === "enable" && <p className="text-xs text-mist"><PersianText text={"At least"} /> {PASSWORD_MIN_LENGTH} <PersianText text={"characters."} /></p>}
              <input id="two-step-password" type="password" autoComplete={twoStepAction === "enable" ? "new-password" : "current-password"}
                maxLength={PASSWORD_MAX_LENGTH} value={twoStepPassword} onChange={(event) => setTwoStepPassword(event.target.value)}
                className="w-full rounded-xl border border-line bg-elev px-3 py-2 text-ink" disabled={twoStepBusy} />
              {twoStepError && <p role="alert" className="text-sm text-danger">{twoStepError}</p>}
              <div className="flex justify-end gap-2">
                <button type="button" className="rounded-xl px-3 py-2 text-ink hover:bg-hover-2" disabled={twoStepBusy} onClick={closeTwoStep}><Trans text={"Cancel"} /></button>
                <button type="submit" className="rounded-xl bg-accent px-3 py-2 text-white disabled:opacity-50" disabled={twoStepBusy}>
                  {twoStepBusy ? localizedUi("Saving…") : twoStepAction === "enable" ? localizedUi("Enable") : localizedUi("Disable")}
                </button>
              </div>
            </form>
          )}
          <div className="border-t border-line/60" />
          {/*
            "Passcode lock" was removed rather than kept as a toggle.

            It stored a 4-digit code in plaintext localStorage, defaulted to
            "0000", and the gate it controlled was a React component the user
            could dismiss by clearing one localStorage key or opening dev tools.
            It protected nothing while telling people their app was locked,
            which is exactly the kind of security theatre this codebase must not
            ship. Two-step verification (above) is the real control: its secret
            is scrypt-hashed server-side and enforced by the API, not the UI.

            A genuine device lock would need to encrypt local state behind a
            key derived from the passcode, or use WebAuthn — a real feature, not
            a checkbox, and out of scope here.
          */}
          <div className="border-t border-line/60 px-4 py-3">
            <LoginEmailSection email={me?.email ?? ""} />
          </div>
          <button onClick={onBlocked} className="flex w-full items-center justify-between border-t border-line/60 px-4 py-3 text-start text-sm text-ink hover:bg-hover">
            <Trans text={"Blocked users"} /> <ChevronGlyph />
          </button>
          <button onClick={onDevices} className="flex w-full items-center justify-between border-t border-line/60 px-4 py-3 text-start text-sm text-ink hover:bg-hover">
            <Trans text={"Devices"} /> <ChevronGlyph />
          </button>
          {onOpenSecurity && (
            <button onClick={onOpenSecurity} className="flex w-full items-center justify-between border-t border-line/60 px-4 py-3 text-start text-sm text-accent hover:bg-hover">
              <Trans text={"Password & sessions"} />
              <ChevronGlyph />
            </button>
          )}
        </div>
        <div className="mt-3 rounded-2xl border border-line bg-panel-2 p-4">
          <RecoveryBotsSection embedded />
        </div>
      </section>

      <SecretKeyBackupSection />

      <section>
        <h3 className="mb-2 px-1 text-xs font-semibold uppercase tracking-wide text-fog"><Trans text={"Who can see"} /></h3>
        <div className="space-y-3">
          {items.map((item) => {
            // The server's stored privacy is the source of truth — local prefs
            // are only an optimistic mirror, and reading them first meant a
            // second device showed a scope that was never actually in effect.
            const stored = (privacy as unknown as Record<string, unknown>)[item.key];
            const value =
              (typeof stored === "string" ? (stored as PrivacyWho) : undefined) ??
              prefs.privacy[item.key] ??
              item.fallback;
            return (
              <div key={item.key} className="rounded-2xl border border-line bg-panel-2 px-4 py-3">
                <div className="text-sm font-medium text-ink">{item.title}</div>
                <div className="mb-2 mt-0.5 text-[12px] leading-snug text-mist">{item.hint}</div>
                <div className="grid grid-cols-3 gap-1 rounded-xl bg-inset p-1">
                  {(["everyone", "contacts", "nobody"] as PrivacyWho[]).map((scope) => (
                    <button
                      key={scope}
                      onClick={() => changeScope(item.key, scope)}
                      className={`rounded-lg px-2 py-1.5 text-[12px] font-medium ${
                        value === scope ? "bg-accent text-white" : "text-mist hover:text-ink"
                      }`}
                    >
                      {PRIVACY_LABELS[scope as PrivacyScope] ?? scope}
                    </button>
                  ))}
                </div>
              </div>
            );
          })}
          <div className="rounded-2xl border border-line bg-panel-2 px-4 py-3">
            <ToggleRow
              title={translateStaticLabel("Read receipts")}
              description="Let people see when you've read their messages. Turning this off also hides theirs from you."
              checked={privacy.readReceipts}
              onChange={(v) => update.mutate({ readReceipts: v })}
            />
          </div>
        </div>
      </section>

    </div>
  );
}

function BlockedPage() {
  const [list, setList] = useState<{ id: string; username: string; displayName: string | null; name: string | null; image: string | null }[] | null>(null);
  const load = () => {
    fetch("/api/blocked")
      .then((r) => r.json())
      .then(setList)
      .catch(() => setList([]));
  };
  useEffect(load, []);
  if (!list) return <p className="py-8 text-center text-sm text-fog"><Trans text={"Loading…"} /></p>;
  if (list.length === 0) return <p className="py-8 text-center text-sm text-fog"><Trans text={"No blocked users."} /></p>;
  return (
    <ul className="overflow-hidden rounded-2xl border border-line bg-panel-2">
      {list.map((u) => (
        <li key={u.id} className="flex items-center gap-3 border-b border-line/60 px-4 py-3 last:border-0">
          <Avatar label={u.displayName || u.username} src={u.image} size={36} />
          <span className="min-w-0 flex-1 truncate text-sm text-ink">{u.displayName || `@${u.username}`}</span>
          <button
            onClick={async () => {
              await fetch("/api/blocked", {
                method: "DELETE",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ userId: u.id }),
              });
              load();
            }}
            className="text-xs font-semibold text-accent"
          >
            <Trans text={"Unblock"} />
          </button>
        </li>
      ))}
    </ul>
  );
}

function DevicesPage() {
  const localizedUi = useUiText();
  const { data, isLoading, refetch } = useSessions();
  const revoke = useRevokeSession();
  const sessions = data?.sessions ?? [];
  if (isLoading) return <p className="py-8 text-center text-sm text-fog"><Trans text={"Loading devices…"} /></p>;
  if (sessions.length === 0) return <p className="py-8 text-center text-sm text-fog"><Trans text={"No active devices."} /></p>;
  return (
    <ul className="overflow-hidden rounded-2xl border border-line bg-panel-2">
      {sessions.map((s) => (
        <li key={s.id} className="flex items-center gap-3 border-b border-line/60 px-4 py-3 last:border-0">
          <span className="min-w-0 flex-1">
            <span className="block text-sm text-ink">{s.isCurrent ? localizedUi("This device") : s.userAgent?.slice(0, 40) || localizedUi("Device")}</span>
            <span className="block text-xs text-fog">{s.ipAddress ?? localizedUi("Unknown IP")}</span>
          </span>
          {!s.isCurrent && (
            <button
              onClick={() =>
                revoke.mutate(s.id, {
                  onSuccess: () => {
                    toast.success("Device signed out");
                    void refetch();
                  },
                })
              }
              className="text-xs font-semibold text-danger"
            >
              <Trans text={"Sign out"} />
            </button>
          )}
        </li>
      ))}
    </ul>
  );
}

function NavRow({ label, hint, onClick }: { label: string; hint: string; onClick: () => void }) {
  const t = useT();
  return (
    <button onClick={onClick} className="flex w-full items-center gap-3 rounded-2xl border border-line/60 bg-panel-2/80 px-4 py-3 text-start transition-colors hover:bg-hover hover:shadow-sm">
      <span className="min-w-0 flex-1">
        <span className="block text-[15px] font-medium text-ink">{t(label)}</span>
        <span className="block text-xs text-fog">{t(hint)}</span>
      </span>
      <ChevronGlyph />
    </button>
  );
}

/**
 * Every labelled input in this file now comes from the shared kit (4.28). The
 * local copy was a label that LOOKED associated — it wrapped the control, so
 * the browser's implicit association happened to work — but it had its own type
 * scale (`text-xs` against the kit's 12.5px), its own spacing, and no way to
 * say "required" or carry a hint. One screen grew one field look; this is it.
 */
function Field({ label, children }: { label: string; children: React.ReactNode }) {
  const t = useT();
  return <FormField label={t(label)}>{children}</FormField>;
}

/**
 * Notifications.
 *
 * Every control here is real or absent — no switch that does nothing:
 *   • the master toggle writes user_settings.notifications_enabled, which the
 *     server consults before sending any push;
 *   • the browser-permission row reflects the actual Notification.permission and
 *     cannot be toggled back on once the user has blocked it at browser level
 *     (only the browser UI can undo that), so it says so instead of pretending;
 *   • the background-push row is HIDDEN entirely when the deployment has no
 *     VAPID keys, because subscribing would be impossible.
 */
function NotificationsPage() {
  const translateStaticLabel = usePersianText();
  const { data: me } = useMe();
  // notificationsEnabled lives in user_settings, so it goes through the settings
  // mutation rather than the profile one.
  const update = useUpdateSettings();

  const [permission, setPermission] = useState<PermissionState>("unsupported");
  const [pushAvailable, setPushAvailable] = useState(false);
  const [subscribed, setSubscribed] = useState(false);
  const [busy, setBusy] = useState(false);

  const enabled = me?.notificationsEnabled ?? true;

  useEffect(() => {
    let alive = true;
    (async () => {
      const state = permissionState();
      if (alive) setPermission(state);

      // Ask the server whether push is configured at all before offering it.
      const config = await fetch("/api/push/subscribe")
        .then((r) => (r.ok ? r.json() : null))
        .catch(() => null);
      if (!alive) return;
      setPushAvailable(!!config?.enabled && pushSupported());
      setSubscribed(await isPushSubscribed());
    })();
    return () => {
      alive = false;
    };
  }, []);

  const togglePush = async (want: boolean) => {
    setBusy(true);
    try {
      if (want) {
        const ok = await enablePush();
        setSubscribed(ok);
        setPermission(permissionState());
        if (!ok) toast.error("Couldn't enable background notifications");
        else toast.success("Background notifications on");
      } else {
        await disablePush();
        setSubscribed(false);
        toast.success("Background notifications off");
      }
    } finally {
      setBusy(false);
    }
  };

  const askPermission = async () => {
    const next = await requestPermission();
    setPermission(next);
    if (next === "denied") toast.error("Notifications are blocked in your browser settings");
  };

  return (
    <div className="space-y-1">
      <ToggleRow
        title={translateStaticLabel("Notifications")}
        description="Alert me about new messages. Muted chats stay silent either way."
        checked={enabled}
        onChange={(v) => update.mutate({ notificationsEnabled: v })}
      />

      <QuietHoursSection
        value={me?.quietHours as QuietHoursValue | null | undefined}
        onSave={(next) => update.mutate({ quietHours: next })}
      />

      <div className="h-px bg-line" />

      {permission === "unsupported" ? (
        <p className="py-3 text-[13px] leading-snug text-mist">
          <PersianText text={"This browser cannot show notifications. Unread counts still appear in the chat list and the tab title."} />
        </p>
      ) : permission === "granted" ? (
        <div className="flex items-center justify-between gap-3 py-3">
          <div className="min-w-0">
            <div className="text-[14px] font-medium text-ink"><Trans text={"Browser permission"} /></div>
            <p className="mt-0.5 text-[13px] leading-snug text-mist"><Trans text={"Allowed."} /></p>
          </div>
          <span className="shrink-0 rounded-full bg-accent/15 px-2.5 py-1 text-[12px] font-medium text-accent">
            <Trans text={"Granted"} />
          </span>
        </div>
      ) : permission === "denied" ? (
        <div className="py-3">
          <div className="text-[14px] font-medium text-ink"><Trans text={"Browser permission"} /></div>
          <p className="mt-0.5 text-[13px] leading-snug text-mist">
            <PersianText text={"Blocked. Only your browser can undo this — allow notifications for this site in its site settings."} />
          </p>
        </div>
      ) : (
        <div className="flex items-center justify-between gap-3 py-3">
          <div className="min-w-0">
            <div className="text-[14px] font-medium text-ink"><Trans text={"Browser permission"} /></div>
            <p className="mt-0.5 text-[13px] leading-snug text-mist">
              <PersianText text={"Needed to show alerts outside the app."} />
            </p>
          </div>
          <button
            onClick={askPermission}
            className="shrink-0 rounded-full bg-accent px-3 py-1.5 text-[13px] font-semibold text-white hover:opacity-90"
          >
            <Trans text={"Allow"} />
          </button>
        </div>
      )}

      {pushAvailable && (
        <>
          <div className="h-px bg-line" />
          <div className="flex items-center gap-3 py-3">
            <div className="min-w-0 flex-1">
              <div className="text-[14px] font-medium text-ink"><Trans text={"Background notifications"} /></div>
              <p className="mt-0.5 text-[13px] leading-snug text-mist">
                <Trans text={"Get alerts on this device even when MatChat is closed."} />
              </p>
            </div>
            <Toggle
              checked={subscribed}
              disabled={busy || !enabled}
              label={translateStaticLabel("Background notifications")}
              onChange={(next) => togglePush(next)}
            />
          </div>
        </>
      )}
    </div>
  );
}

function ToggleRow({
  title,
  description,
  checked,
  onChange,
}: {
  title: string;
  description?: string;
  checked: boolean;
  onChange: (v: boolean) => void;
}) {
  const t = useT();
  return (
    <div className="py-3">
      <SettingRow title={t(title)} subtitle={description ? t(description) : undefined}>
        <Toggle checked={checked} onChange={onChange} label={t(title)} />
      </SettingRow>
    </div>
  );
}

function SelectRow({
  label,
  value,
  options,
  onChange,
}: {
  label: string;
  value: string;
  options: { id: string; label: string }[];
  onChange: (v: string) => void;
}) {
  const t = useT();
  return (
    <FormField label={t(label)}>
      <FormSelect value={value} onChange={(e) => onChange(e.target.value)}>
        {options.map((o) => (
          <option key={o.id} value={o.id}>
            {t(o.label)}
          </option>
        ))}
      </FormSelect>
    </FormField>
  );
}

function XGlyph() {
  return (
    <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round">
      <path d="M18 6 6 18M6 6l12 12" />
    </svg>
  );
}
function ChevronGlyph() {
  return (
    <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className="text-fog">
      <path d="m9 18 6-6-6-6" />
    </svg>
  );
}
function BackGlyph() {
  return (
    <svg className="rtl-mirror" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round">
      <path d="m15 18-6-6 6-6" />
    </svg>
  );
}

// ── Quiet hours ──────────────────────────────────────────────────────────────
type QuietHoursValue = { enabled: boolean; start: string; end: string; timeZone: string };

/** A short, hand-picked list beats the 400-zone ICU dump, and the detected zone
 *  is always the first entry, so most people never open the select. */
const QUIET_ZONES = [
  "Europe/Helsinki",
  "Europe/London",
  "Europe/Berlin",
  "Europe/Madrid",
  "Europe/Istanbul",
  "Asia/Dubai",
  "Asia/Kolkata",
  "Asia/Singapore",
  "Asia/Tokyo",
  "Australia/Sydney",
  "America/New_York",
  "America/Chicago",
  "America/Los_Angeles",
  "America/Sao_Paulo",
  "UTC",
];

/**
 * The client offers the window; the server decides whether it applies. That
 * split matters here: this form cannot stop a notification on its own, and it
 * does not try to pretend otherwise — the rule is stored with the account, so it
 * also holds on the devices that never had this settings page open, and it holds
 * when you turn "Do not disturb" off on one phone.
 */
function QuietHoursSection({
  value,
  onSave,
}: {
  value?: QuietHoursValue | null;
  onSave: (next: QuietHoursValue | null) => void;
}) {
  const translateStaticLabel = usePersianText();
  const detected = useMemo(() => {
    try {
      return Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
    } catch {
      return "UTC";
    }
  }, []);

  const stored: QuietHoursValue | null = value
    ? parseQuietHours(value) ?? (value.enabled ? null : value)
    : null;

  // "What the server has" and "what this form is showing" only diverge while a
  // person is mid-edit, so the edit is kept as an explicit override rather than a
  // copy of the setting — which means a settings refetch (a second device, a
  // revalidation) wins as soon as the form is not dirty, instead of the page
  // quietly saving over a newer value.
  const [override, setOverride] = useState<QuietHoursValue | null>(null);
  const draft: QuietHoursValue = override ?? stored ?? {
    enabled: false,
    start: "23:00",
    end: "07:00",
    timeZone: detected,
  };
  const dirty = JSON.stringify(draft) !== JSON.stringify(stored ?? null);

  return (
    <div className="py-3">
      <ToggleRow
        title={translateStaticLabel("Quiet hours")}
        description="Hold background notifications in this window. Messages keep arriving as unread and are delivered the moment it ends."
        checked={draft.enabled}
        onChange={(v) => setOverride({ ...draft, enabled: v })}
      />
      {draft.enabled && (
        <div className="mt-2 space-y-2 ps-1">
          <div className="flex items-center gap-2">
            <label className="text-[13px] text-mist"><Trans text={"From"} /></label>
            <input
              type="time"
              value={draft.start}
              onChange={(e) => setOverride({ ...draft, start: e.target.value })}
              className="mc-input w-[120px]"
            />
            <label className="text-[13px] text-mist"><Trans text={"to"} /></label>
            <input
              type="time"
              value={draft.end}
              onChange={(e) => setOverride({ ...draft, end: e.target.value })}
              className="mc-input w-[120px]"
            />
          </div>
          <div className="flex items-center gap-2">
            <label className="text-[13px] text-mist">In</label>
            <select
              value={draft.timeZone}
              onChange={(e) => setOverride({ ...draft, timeZone: e.target.value })}
              className="mc-input flex-1"
            >
              {!QUIET_ZONES.includes(draft.timeZone) && <option value={draft.timeZone}>{draft.timeZone}</option>}
              {QUIET_ZONES.map((zone) => (
                <option key={zone} value={zone}>
                  {zone === detected ? `${zone} (this device)` : zone}
                </option>
              ))}
            </select>
          </div>
          {draft.start === draft.end ? (
            <p className="text-[12px] leading-snug text-mist">
              <PersianText text={"Equal times switch the window off — it would otherwise be quiet all day."} />
            </p>
          ) : (
            <p className="text-[12px] leading-snug text-mist">
              {draft.start} → {draft.end} in {draft.timeZone}.
              {draft.end <= draft.start ? " The window crosses midnight." : ""}
            </p>
          )}
          <button
            type="button"
            disabled={!dirty}
            onClick={() => {
              onSave(draft);
              setOverride(null);
            }}
            className="rounded-xl bg-accent px-3 py-2 text-[13px] font-semibold text-white disabled:opacity-50"
          >
            <Trans text={"Save quiet hours"} />
          </button>
        </div>
      )}
    </div>
  );
}
