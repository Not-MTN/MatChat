"use client";
import { useT } from "@/lib/i18n";
import React, { useEffect, useRef } from "react";
import { signOutAndLeave } from "@/lib/auth-client";
import { useMe } from "@/lib/chat-queries";
import { userLabel } from "@/lib/chat-format";
import { Avatar } from "@/components/ui/Avatar";
import { OfficialMark } from "@/components/ui/VerifiedTick";
import { can, normalizeRole } from "@/lib/platform-roles";
import { BellIcon, GameIcon, TimerIcon } from "./icons";

/**
 * The "main menu" drawer opened from the hamburger button — Telegram-style:
 * your account at the top, then actions like starting a chat, editing your
 * profile, and signing out.
 */
export function MenuDrawer({
  open,
  onClose,
  onNewChat,
  onNewGroup,
  onNewChannel,
  onEditProfile,
  onOpenSettings,
  onOpenContacts,
  onOpenDiscover,
  onOpenMusic,
  onOpenGames,
  onOpenStaff,
  onOpenReminders,
  onOpenActivity,
  activityUnread,
}: {
  open: boolean;
  onClose: () => void;
  onNewChat: () => void;
  onNewGroup?: () => void;
  onNewChannel?: () => void;
  onEditProfile: () => void;
  onOpenSettings?: () => void;
  onOpenContacts?: () => void;
  onOpenDiscover?: () => void;
  onOpenMusic?: () => void;
  /** The games hub pane. Sits beside Music: MatChat ├── Chats ├── Music └── Games. */
  onOpenGames?: () => void;
  /** Staff & permissions. Offered only to accounts that may read the roster. */
  onOpenStaff?: () => void;
  onOpenReminders?: () => void;
  /** The notification centre (mentions, replies, reactions, joins). */
  onOpenActivity?: () => void;
  /** Unread count shown as a badge on the Activity row. */
  activityUnread?: number;
}) {
  const t = useT();
  const { data: me } = useMe();
  // The same affordance rule the settings menu follows: `me.role` exists so the
  // app can decide what to DRAW, and every admin route re-reads the column from
  // the database. Hiding this row authorizes nothing — see lib/permissions.ts.
  const myRole = normalizeRole(me?.role);
  const maySeeStaff = can(myRole, "staff.read");

  const asideRef = useRef<HTMLElement>(null);
  // Latest-close ref, written in an effect for the same reason as Modal:
  // inline arrow props re-render parents constantly, and the Escape handler
  // must keep working with whatever onClose is current without re-subscribing
  // every render.
  const onCloseRef = useRef(onClose);
  useEffect(() => {
    onCloseRef.current = onClose;
  });

  useEffect(() => {
    if (!open) return;
    // Same keyboard contract as the Modal: the drawer takes focus when it
    // opens (so the next Tab is inside it) and gives it back when it closes.
    const previouslyFocused = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    asideRef.current?.focus();
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onCloseRef.current();
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("keydown", onKey);
      previouslyFocused?.focus?.();
    };
  }, [open]);

  if (!open) return null;

  const doSignOut = () => signOutAndLeave();

  return (
    <div className="fixed inset-0 z-50">
      <div
        className="mc-backdrop fade-in absolute inset-0 backdrop-blur-[2px]"
        onClick={onClose}
        onKeyDown={(e) => {
          if (e.key === "Enter" || e.key === " ") {
            e.preventDefault();
            onClose();
          }
        }}
        role="presentation"
      />

      <aside
        ref={asideRef}
        className="mc-drawer-in absolute inset-y-0 start-0 flex w-[min(340px,90vw)] flex-col border-e border-line/30 bg-panel shadow-elevated-3"
        role="dialog"
        aria-label={t("Menu")}
        tabIndex={-1}
      >

        {/* Account card */}
        <button
          onClick={() => {
            onEditProfile();
            onClose();
          }}
          className="group flex items-center gap-3 border-b border-line/60 px-4 py-4 text-start transition-colors hover:bg-hover"
        >
          <Avatar
            label={me ? userLabel(me) : "me"}
            src={me?.image}
            size={56}
            online={me?.isOnline}
            presence={me?.presenceStatus === "invisible" ? "invisible" : me?.presenceStatus}
            showOfflinePresence
            decoration={me?.avatarDecoration}
          />
          <div className="min-w-0 flex-1">
            <div className="flex items-center gap-1.5 text-[16px] font-bold text-ink">
              <span className="truncate">{me ? userLabel(me) : t("My account")}</span>
              {/* Your own tick, so the owner is not the one person who has to open
                  their profile to find out the badge is live. Read from the same
                  cached set as every other surface rather than from `me.role`:
                  one question, one answer, and no role string in a component. */}
              <OfficialMark id={me?.id} size={14} />
              <Chevron />
            </div>
            <div className="truncate text-[13px] text-accent">
              {me ? `@${me.username}` : ""}
            </div>
            <div className="truncate text-xs text-mist">{me?.bio || t("Tap to view and edit your profile")}</div>
          </div>
        </button>

        {/*
          SIX rows, then "More". The drawer had ten and the owner's rule is that
          a menu you have to read is a menu you do not use: the three "new chat /
          group / channel" rows are one row whose actions live on the next screen
          (the same three the + button offers), and Discover moved in with them.

          The three that stay visible are the three that are not about creating
          something: your people, whether you are needed, and you.
        */}
        <nav className="flex-1 overflow-y-auto p-2">
          <MenuRow onClick={() => { onNewChat(); onClose(); }} icon={<PlusIcon />} label="New" hint="Chat, group or channel" />
          <MenuRow onClick={() => { onOpenContacts?.(); onClose(); }} icon={<ContactBookIcon />} label="Contacts" hint="Your saved people" />
          {onOpenMusic && (
            <MenuRow onClick={() => { onOpenMusic(); onClose(); }} icon={<MusicNoteIcon />} label="Music" hint="Browse, play, share" />
          )}
          {onOpenGames && (
            <MenuRow onClick={() => { onOpenGames(); onClose(); }} icon={<GameIcon />} label="Games" hint="Challenges & your record" />
          )}
          {onOpenReminders && <MenuRow onClick={() => { onOpenReminders(); onClose(); }} icon={<TimerIcon size={20} />} label="Activity" hint="Mentions, calls and reminders" />}
          {onOpenActivity && <MenuRow onClick={() => { onOpenActivity(); onClose(); }} icon={<BellIcon size={20} />} label="Notifications" hint="Mentions, replies and reactions" badge={activityUnread} />}
          <MenuRow onClick={() => { onEditProfile(); onClose(); }} icon={<PencilIcon />} label="Edit profile" hint="Name, bio and photo" />
          {onOpenSettings && (
            <MenuRow onClick={() => { onOpenSettings(); onClose(); }} icon={<SettingsIcon />} label="Settings" hint="Privacy, security & notifications" />
          )}

          {/*
            Everything else, folded away. `details`/`summary` rather than React
            state on purpose: it is a disclosure, the browser already models
            one, and it keeps working if the drawer ever renders on the server.
          */}
          <details className="group mt-1" data-menu-more="">
            <summary className="flex cursor-pointer list-none items-center gap-3 rounded-xl px-2 py-2.5 text-start transition-colors hover:bg-hover [&::-webkit-details-marker]:hidden">
              <span className="flex h-9 w-9 items-center justify-center rounded-xl bg-elev text-mist">
                <MoreGlyph />
              </span>
              <span className="min-w-0 flex-1 text-[15px] font-medium text-mist">{t("More")}</span>
              <span className="text-fog transition-transform group-open:rotate-90 rtl-mirror">
                <ChevronRight />
              </span>
            </summary>
            <div className="mt-1 space-y-0.5 ps-1">
              {onNewGroup && (
                <MenuRow onClick={() => { onNewGroup(); onClose(); }} icon={<UsersIcon />} label="New group" hint="Chat with several people" />
              )}
              {onNewChannel && (
                <MenuRow onClick={() => { onNewChannel(); onClose(); }} icon={<MegaphoneIcon />} label="New channel" hint="Broadcast to subscribers" />
              )}
              {onOpenDiscover && (
                <MenuRow onClick={() => { onOpenDiscover(); onClose(); }} icon={<CompassIcon />} label="Discover channels" hint="Browse public channels" />
              )}
              {onOpenStaff && maySeeStaff && (
                <MenuRow
                  onClick={() => { onOpenStaff(); onClose(); }}
                  icon={<ShieldIcon />}
                  label="Staff & permissions"
                  hint={can(myRole, "platform.grant") ? "Grant roles to your team" : "Who has platform power"}
                  data-staff-entry=""
                />
              )}
            </div>
          </details>

          <div className="mx-2 my-2 border-t border-line" />

          <MenuRow
            onClick={doSignOut}
            icon={<LogoutIcon />}
            label="Log out"
            danger
          />
        </nav>

        <div className="px-5 py-3 text-[11px] text-fog">
          MatChat v0.2 · private messaging
        </div>
      </aside>
    </div>
  );
}

function MenuRow({
  icon,
  label,
  hint,
  onClick,
  danger,
  badge,
}: {
  icon: React.ReactNode;
  label: string;
  hint?: string;
  onClick: () => void;
  danger?: boolean;
  /** Unread count for the row — shown as a pill, 0/undefined shows nothing. */
  badge?: number;
}) {
  const t = useT();
  return (
    <button
      onClick={onClick}
      className="flex w-full items-center gap-3 rounded-xl px-2 py-2.5 text-start transition-colors hover:bg-hover active:bg-hover-2 active:scale-[0.98]"
    >
      <span
        className={`flex h-9 w-9 items-center justify-center rounded-xl ${
          danger ? "bg-danger/12 text-danger" : "bg-accent/12 text-accent"
        }`}
      >
        {icon}
      </span>
      <span className="min-w-0 flex-1">
        <span className={`block text-[15px] font-medium ${danger ? "text-danger" : "text-ink"}`}>{t(label)}</span>
        {hint && <span className="block text-xs text-fog">{t(hint)}</span>}
      </span>
      {badge ? (
        <span className="min-w-5 rounded-full bg-danger px-1.5 py-0.5 text-center text-[11px] font-bold text-white">
          {badge > 99 ? "99+" : badge}
        </span>
      ) : null}
      <ChevronRight />
    </button>
  );
}

/** Three dots — the "there is more here" glyph, used once. */
function MoreGlyph() {
  return (
    <svg width="18" height="18" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
      <circle cx="5" cy="12" r="1.9" />
      <circle cx="12" cy="12" r="1.9" />
      <circle cx="19" cy="12" r="1.9" />
    </svg>
  );
}

function Chevron() {
  return (
    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" className="text-fog rtl-mirror">
      <path d="m9 18 6-6-6-6" />
    </svg>
  );
}
function ChevronRight() {
  return (
    <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className="text-fog rtl-mirror">
      <path d="m9 18 6-6-6-6" />
    </svg>
  );
}
function CompassIcon() {
  return (
    <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
      <circle cx="12" cy="12" r="10" />
      <path d="m16.24 7.76-2.12 6.36-6.36 2.12 2.12-6.36 6.36-2.12z" />
    </svg>
  );
}
function ShieldIcon() {
  return (
    <svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden="true">
      <path d="M12 3.2l7 2.6v5.4c0 4.3-2.9 7.7-7 9.6-4.1-1.9-7-5.3-7-9.6V5.8l7-2.6z" strokeLinejoin="round" />
      <path d="M9 12.2l2.1 2.1L15.2 10" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

function MusicNoteIcon() {
  return (
    <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
      <path d="M9 18V5l12-2v13" />
      <circle cx="6" cy="18" r="3" />
      <circle cx="18" cy="16" r="3" />
    </svg>
  );
}
function ContactBookIcon() {
  return (
    <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
      <path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2" />
      <circle cx="9" cy="7" r="4" />
      <path d="M22 21v-2a4 4 0 0 0-3-3.87" />
      <path d="M16 3.13a4 4 0 0 1 0 7.75" />
    </svg>
  );
}
function PlusIcon() {
  return (
    <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round">
      <path d="M12 5v14M5 12h14" />
    </svg>
  );
}
function MegaphoneIcon() {
  return (
    <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
      <path d="m3 11 18-5v12L3 14v-3z" />
      <path d="M11.6 16.8a3 3 0 1 1-5.8-1.6" />
    </svg>
  );
}
function UsersIcon() {
  return (
    <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
      <path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2" />
      <circle cx="9" cy="7" r="4" />
      <path d="M22 21v-2a4 4 0 0 0-3-3.87" />
      <path d="M16 3.13a4 4 0 0 1 0 7.75" />
    </svg>
  );
}
function PencilIcon() {
  return (
    <svg width="19" height="19" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
      <path d="M12 20h9" />
      <path d="M16.5 3.5a2.12 2.12 0 0 1 3 3L7 19l-4 1 1-4Z" />
    </svg>
  );
}
function SettingsIcon() {
  return (
    <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
      <path d="M12.22 2h-.44a2 2 0 0 0-2 2v.18a2 2 0 0 1-1 1.73l-.43.25a2 2 0 0 1-2 0l-.15-.08a2 2 0 0 0-2.73.73l-.22.38a2 2 0 0 0 .73 2.73l.15.1a2 2 0 0 1 1 1.72v.51a2 2 0 0 1-1 1.74l-.15.09a2 2 0 0 0-.73 2.73l.22.38a2 2 0 0 0 2.73.73l.15-.08a2 2 0 0 1 2 0l.43.25a2 2 0 0 1 1 1.73V20a2 2 0 0 0 2 2h.44a2 2 0 0 0 2-2v-.18a2 2 0 0 1 1-1.73l.43-.25a2 2 0 0 1 2 0l.15.08a2 2 0 0 0 2.73-.73l.22-.39a2 2 0 0 0-.73-2.73l-.15-.08a2 2 0 0 1-1-1.74v-.5a2 2 0 0 1 1-1.74l.15-.09a2 2 0 0 0 .73-2.73l-.22-.38a2 2 0 0 0-2.73-.73l-.15.08a2 2 0 0 1-2 0l-.43-.25a2 2 0 0 1-1-1.73V4a2 2 0 0 0-2-2z" />
      <circle cx="12" cy="12" r="3" />
    </svg>
  );
}
function LogoutIcon() {
  return (
    <svg width="19" height="19" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
      <path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4" />
      <path d="m16 17 5-5-5-5M21 12H9" />
    </svg>
  );
}
