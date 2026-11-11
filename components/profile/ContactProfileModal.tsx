"use client";
import { useT as useUiText } from "@/lib/i18n";
import { Trans as PersianText, useT as usePersianText } from "@/lib/i18n";
import React, { useState } from "react";
import { ReportForm } from "@/components/chat/ReportForm";
import { toast } from "sonner";
import {
  useAddContact,
  useContacts,
  useRemoveContact,
  useSetBlocked,
  useUserProfile,
} from "@/lib/chat-queries";
import { lastSeenText, userLabel } from "@/lib/chat-format";
import { Avatar } from "@/components/ui/Avatar";
import { Modal } from "@/components/ui/Modal";
import { VerifiedTick } from "@/components/ui/VerifiedTick";
import { useOfficialCheck } from "@/lib/staff";

/**
 * Profile sheet for another person — a cover band, big overlapping avatar, name
 * with pronouns + status, presence, the extra identity rows (location /
 * website) and a few meta rows (joined, how many chats you share).
 */
export function ContactProfileModal({
  open,
  onClose,
  userId,
  onOpenChannel,
  onStartSecretChat,
}: {
  open: boolean;
  onClose: () => void;
  userId: string | null;
  onOpenChannel?: (chatId: string) => void;
  /** Start (or resume) an end-to-end encrypted chat with this person. */
  onStartSecretChat?: (userId: string) => void;
}) {
  const localizedUi = useUiText();
  const translateStaticLabel = usePersianText();
  const [reporting, setReporting] = useState(false);
  const { data: profile, isLoading, isError } = useUserProfile(userId);
  const { data: contacts } = useContacts();
  const addContact = useAddContact();
  const removeContact = useRemoveContact();
  const setBlocked = useSetBlocked();

  const isOfficial = useOfficialCheck();
  /**
   * Ticked if this profile's account is one the deployment stands behind. Keyed on
   * the id we were handed rather than on the fetched profile, so the badge appears
   * with the name instead of one frame after it.
   */
  const official = isOfficial(userId);
  const name = profile ? userLabel(profile) : "Loading…";
  const online = !!profile?.isOnline;
  const isSaved = !!userId && !!contacts?.some((c) => c.userId === userId);
  const toggling = addContact.isPending || removeContact.isPending;

  const toggleSaved = () => {
    if (!userId) return;
    if (isSaved) {
      removeContact.mutate(userId, {
        onSuccess: () => toast.success("Removed from contacts"),
        onError: (err) => toast((err as Error)?.message || "Couldn't remove this contact"),
      });
    } else {
      addContact.mutate(userId, {
        onSuccess: () => toast.success("Added to contacts"),
        onError: (err) => toast((err as Error)?.message || "Couldn't add this contact"),
      });
    }
  };

  return (
    <Modal open={open && !!userId} onClose={() => { setReporting(false); onClose(); }} size="sm">
      <div className="flex flex-col">
        <div className="flex justify-end p-2">
          <button
            onClick={() => { setReporting(false); onClose(); }}
            aria-label={translateStaticLabel("Close profile")}
            className="flex h-9 w-9 items-center justify-center rounded-full text-mist transition-colors hover:bg-hover-2 hover:text-ink"
          >
            <X />
          </button>
        </div>

        {/* Cover + avatar + identity */}
        <div className="overflow-hidden">
          <div className="h-24 bg-gradient-to-r from-accent/40 via-fuchsia-400/25 to-accent/20" />
          <div className="-mt-10 flex flex-col items-center px-6 pb-5">
            <div className="rounded-full bg-panel p-1">
              <Avatar label={name} src={profile?.image} size={92} online={online} />
            </div>
            <div className="mt-1.5 flex items-center gap-2">
              <h2 className="max-w-[240px] truncate text-center text-[20px] font-bold text-ink">
                {name}
              </h2>
              {/*
                Keyed on the profile's id, from the same cached set every other
                surface reads — so the badge here and the badge in a chat log can
                never disagree, and a revocation clears both at once.
              */}
              {official ? <VerifiedTick size={18} className="text-accent" /> : null}
              {profile?.pronouns ? (
                <span className="rounded-md bg-hover-2 px-1.5 py-0.5 text-[11px] font-medium text-mist">
                  {profile.pronouns}
                </span>
              ) : null}
            </div>

            {profile?.status ? (
              <span className="mt-1 flex max-w-full items-center justify-center gap-1.5 text-center text-[14px] text-mist">
                <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-accent" />
                <span className="max-w-[260px] break-words text-balance">{profile.status}</span>
              </span>
            ) : (
              <p className="mt-1 text-sm text-accent">@{profile?.username ?? ""}</p>
            )}

            <span
              className={`mt-2 flex items-center gap-1.5 rounded-full px-3 py-1 text-xs font-medium ${
                online ? "bg-online/10 text-online" : "bg-hover-2 text-mist"
              }`}
            >
              <span className={`h-1.5 w-1.5 rounded-full ${online ? "bg-online" : "bg-fog"}`} />
              {profile?.isOnline
                ? localizedUi("Online")
                : profile?.lastSeen
                  ? lastSeenText(profile.lastSeen)
                  : localizedUi("Offline")}
            </span>

            {(profile?.location || profile?.website || (profile?.sharedChatCount ?? 0) > 0) && (
              <div className="mt-3 flex flex-wrap items-center justify-center gap-2 text-xs text-mist">
                {profile?.location ? (
                  <span className="inline-flex items-center gap-1.5 rounded-full bg-panel-2 px-2.5 py-1">
                    <PinGlyph /> {profile.location}
                  </span>
                ) : null}
                {profile?.website ? (
                  <a
                    href={websiteHref(profile.website)}
                    target="_blank"
                    rel="noopener noreferrer"
                    onClick={(e) => e.stopPropagation()}
                    className="inline-flex max-w-[220px] items-center gap-1.5 truncate rounded-full bg-panel-2 px-2.5 py-1 text-accent transition-colors hover:bg-hover-2"
                  >
                    <LinkGlyph /> <span className="truncate">{displayWebsite(profile.website)}</span>
                  </a>
                ) : null}
              </div>
            )}

            {profile && !profile.isSelf && (
              <>
                <button
                  onClick={toggleSaved}
                  disabled={toggling || !!profile.blocked}
                  className="mt-3 w-full rounded-xl bg-accent py-2 text-sm font-semibold text-white transition-colors hover:bg-accent-strong disabled:opacity-50"
                >
                  {isSaved ? localizedUi("Remove from contacts") : localizedUi("Add to contacts")}
                </button>

                {onStartSecretChat && (
                  <button
                    onClick={() => {
                      if (!userId) return;
                      onStartSecretChat(userId);
                      onClose();
                    }}
                    disabled={!!profile.blocked}
                    className="mt-2 w-full rounded-xl border border-accent/40 py-2 text-sm font-semibold text-accent transition-colors hover:bg-accent/10 disabled:opacity-50"
                  >
                    <PersianText text={"🔒 Start Secret Chat"} />
                  </button>
                )}

                {/*
                  Blocking is enforced server-side (DM creation, sending,
                  reactions, group adds and search all consult it). This is
                  simply the control that lets a user reach it.
                */}
                <button
                  onClick={() => {
                    if (!userId) return;
                    const blocking = !profile.blocked;
                    setBlocked.mutate(
                      { userId, blocked: blocking },
                      {
                        onSuccess: () =>
                          toast.success(blocking ? "Blocked" : "Unblocked"),
                        onError: (err) =>
                          toast.error((err as Error)?.message || "Couldn't update block"),
                      }
                    );
                  }}
                  disabled={setBlocked.isPending}
                  className={`mt-2 w-full rounded-xl border py-2 text-sm font-semibold transition-colors disabled:opacity-50 ${
                    profile.blocked
                      ? "border-line text-ink hover:bg-hover-2"
                      : "border-danger/40 text-danger hover:bg-danger/10"
                  }`}
                >
                  {setBlocked.isPending
                    ? localizedUi("Saving…")
                    : profile.blocked
                      ? "Unblock"
                      : localizedUi("Block user")}
                </button>


                {!reporting ? (
                  <button type="button" className="mt-2 w-full rounded-xl border border-line py-2 text-sm text-mist hover:bg-hover-2" onClick={() => setReporting(true)}><PersianText text={"Report user"} /></button>
                ) : userId ? <ReportForm key={userId} targetType="user" targetId={userId} onClose={() => setReporting(false)} /> : null}

                {profile.blocked && (
                  <p className="mt-2 text-center text-xs text-fog">
                    <PersianText text={"You blocked this person. You can't message each other until you unblock them."} />
                  </p>
                )}
              </>
            )}
          </div>
        </div>

        {isError && !profile && (
          <p className="px-6 pb-6 text-center text-sm text-fog"><PersianText text={"Couldn't load this profile."} /></p>
        )}

        {profile && (
          <>
            {profile.bio ? (
              <div className="mx-4 border-t border-line px-4 py-4">
                <p className="whitespace-pre-wrap break-words text-center text-[15px] leading-relaxed text-ink">
                  {profile.bio}
                </p>
              </div>
            ) : (
              <div className="mx-4 border-t border-line px-4 py-4 text-center text-sm text-fog">
                <PersianText text={"No bio yet"} />
              </div>
            )}

            <div className="mx-4 mb-2 rounded-xl bg-panel-2 px-4">
              {profile.sharedChatCount ? (
                <Row label="In common" icon={<GroupGlyph />}>
                  {profile.sharedChatCount}{" "}
                  {profile.sharedChatCount === 1 ? localizedUi("shared chat") : localizedUi("shared chats")}
                </Row>
              ) : null}
              <Row label="Username" icon={<AtIcon />}>
                <span className="inline-flex items-center gap-1" data-profile-username="">
                  @{profile.username}
                  {official ? <VerifiedTick size={12} title={translateStaticLabel("Official MatChat account")} /> : null}
                </span>
              </Row>
              {profile.personalChannel ? (
                <button
                  type="button"
                  onClick={() => {
                    const id = profile.personalChannel!.id;
                    onOpenChannel?.(id);
                    onClose();
                  }}
                  className="w-full text-start"
                >
                  <Row label="Personal channel" icon={<AtIcon />}>
                    <span className="text-accent">{profile.personalChannel.name}</span>
                  </Row>
                </button>
              ) : null}
              <Row
                label="Member since"
                icon={<CalendarIcon />}
                last
              >
                {new Date(profile.createdAt).toLocaleDateString(undefined, {
                  month: "long",
                  day: "numeric",
                  year: "numeric",
                })}
              </Row>
            </div>
          </>
        )}

        {isLoading && (
          <div className="flex items-center justify-center gap-1 pb-8 text-mist">
            <span className="h-1.5 w-1.5 animate-bounce rounded-full bg-mist" />
            <span className="h-1.5 w-1.5 animate-bounce rounded-full bg-mist [animation-delay:0.12s]" />
            <span className="h-1.5 w-1.5 animate-bounce rounded-full bg-mist [animation-delay:0.24s]" />
          </div>
        )}
      </div>
    </Modal>
  );
}

function Row({
  label,
  icon,
  children,
  last,
}: {
  label: string;
  icon: React.ReactNode;
  children: React.ReactNode;
  last?: boolean;
}) {
  return (
    <div
      className={`flex items-center gap-3 py-3 ${last ? "" : "border-b border-line"}`}
    >
      <span className="flex h-8 w-8 items-center justify-center rounded-lg bg-accent/10 text-accent">
        {icon}
      </span>
      <div className="min-w-0 flex-1">
        <div className="text-xs text-fog">{label}</div>
        <div className="truncate text-[14px] text-ink">{children}</div>
      </div>
    </div>
  );
}

/** Return a safe, openable href for a website value (prefixes https:// if missing). */
function websiteHref(v: string): string {
  return /^https?:\/\//i.test(v) ? v : `https://${v}`;
}

/** Best-effort compact label for a website (host + short path). */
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
    <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round">
      <path d="M18 6 6 18M6 6l12 12" />
    </svg>
  );
}
function AtIcon() {
  return (
    <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round">
      <circle cx="12" cy="12" r="4" />
      <path d="M16 8v5a3 3 0 0 0 6 0v-1a10 10 0 1 0-3.92 7.94" />
    </svg>
  );
}
function CalendarIcon() {
  return (
    <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round">
      <rect x="3" y="4" width="18" height="18" rx="2" />
      <path d="M16 2v4M8 2v4M3 10h18" />
    </svg>
  );
}
function PinGlyph() {
  return (
    <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
      <path d="M20 10c0 6-8 12-8 12s-8-6-8-12a8 8 0 0 1 16 0Z" />
      <circle cx="12" cy="10" r="3" />
    </svg>
  );
}
function LinkGlyph() {
  return (
    <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
      <path d="M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71" />
      <path d="M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71" />
    </svg>
  );
}
function GroupGlyph() {
  return (
    <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round">
      <path d="M17 21v-2a4 4 0 0 0-4-4H5a4 4 0 0 0-4 4v2" />
      <circle cx="9" cy="7" r="4" />
      <path d="M23 21v-2a4 4 0 0 0-3-3.87M16 3.13a4 4 0 0 1 0 7.75" />
    </svg>
  );
}
