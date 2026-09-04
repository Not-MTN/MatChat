"use client";
import React from "react";
import { toast } from "sonner";
import {
  useAddContact,
  useContacts,
  useRemoveContact,
  useUserProfile,
} from "@/lib/chat-queries";
import { lastSeenText, userLabel } from "@/lib/chat-format";
import { Avatar } from "@/components/ui/Avatar";
import { Modal } from "@/components/ui/Modal";

/**
 * Read-only profile sheet for a contact — Telegram-style: large avatar, name,
 * presence, a bio block and a few meta rows (joined date, last seen).
 */
export function ContactProfileModal({
  open,
  onClose,
  userId,
}: {
  open: boolean;
  onClose: () => void;
  userId: string | null;
}) {
  const { data: profile, isLoading, isError } = useUserProfile(userId);
  const { data: contacts } = useContacts();
  const addContact = useAddContact();
  const removeContact = useRemoveContact();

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
    <Modal open={open && !!userId} onClose={onClose} size="sm">
      <div className="flex flex-col">
        <div className="flex justify-end p-2">
          <button
            onClick={onClose}
            aria-label="Close profile"
            className="flex h-9 w-9 items-center justify-center rounded-full text-mist transition-colors hover:bg-white/[0.06] hover:text-ink"
          >
            <X />
          </button>
        </div>

        <div className="flex flex-col items-center px-6 pb-5">
          <div className="rounded-full bg-accent/10 p-1.5">
            <Avatar label={name} src={profile?.image} size={104} online={online} />
          </div>
          <h2 className="mt-3 text-center text-[20px] font-bold text-ink">{name}</h2>
          <p className="text-sm text-accent">@{profile?.username ?? ""}</p>

          <span
            className={`mt-2 flex items-center gap-1.5 rounded-full px-3 py-1 text-xs font-medium ${
              online ? "bg-online/10 text-online" : "bg-white/[0.05] text-mist"
            }`}
          >
            <span className={`h-1.5 w-1.5 rounded-full ${online ? "bg-online" : "bg-fog"}`} />
            {profile?.isOnline
              ? "Online"
              : profile?.lastSeen
                ? lastSeenText(profile.lastSeen)
                : "Offline"}
          </span>

          {profile && !profile.isSelf && (
            <button
              onClick={toggleSaved}
              disabled={toggling}
              className="mt-3 w-full rounded-xl bg-accent py-2 text-sm font-semibold text-white transition-colors hover:bg-accent-strong disabled:opacity-50"
            >
              {isSaved ? "Remove from contacts" : "Add to contacts"}
            </button>
          )}
        </div>

        {isError && !profile && (
          <p className="px-6 pb-6 text-center text-sm text-fog">Couldn&apos;t load this profile.</p>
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
                No bio yet
              </div>
            )}

            <div className="mx-4 mb-5 rounded-xl bg-panel-2 px-4">
              {[
                { label: "Username", value: `@${profile.username}`, icon: <AtIcon /> },
                {
                  label: "Member since",
                  value: new Date(profile.createdAt).toLocaleDateString(undefined, {
                    month: "long",
                    day: "numeric",
                    year: "numeric",
                  }),
                  icon: <CalendarIcon />,
                },
              ].map((row) => (
                <div
                  key={row.label}
                  className="flex items-center gap-3 border-b border-line py-3 last:border-0"
                >
                  <span className="flex h-8 w-8 items-center justify-center rounded-lg bg-accent/10 text-accent">
                    {row.icon}
                  </span>
                  <div className="min-w-0 flex-1">
                    <div className="text-xs text-fog">{row.label}</div>
                    <div className="truncate text-[14px] text-ink">{row.value}</div>
                  </div>
                </div>
              ))}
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
