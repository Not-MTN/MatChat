"use client";
import { useT as useUiText } from "@/lib/i18n";
import { Trans as PersianText } from "@/lib/i18n";
import React, { useState } from "react";
import { toastInfo, toastOk } from "@/lib/ui-toast";
import {
  useChannelInvites,
  useCreateChannelInvite,
  useCreateInvite,
  useGroupInvites,
  useRevokeChannelInvite,
  useRevokeInvite,
} from "@/lib/chat-queries";
import type { ChatInvite } from "@/lib/chat-format";

/** Human summary of what is left of an invite link. */
function inviteStatus(invite: ChatInvite): string {
  const bits: string[] = [];
  if (invite.maxUses === null) {
    bits.push(`${invite.uses} ${invite.uses === 1 ? "use" : "uses"}`);
  } else {
    bits.push(`${invite.uses}/${invite.maxUses} used`);
  }
  if (invite.expiresAt) {
    const ms = new Date(invite.expiresAt).getTime() - Date.now();
    bits.push(ms <= 0 ? "expired" : `expires in ${formatDuration(ms)}`);
  } else {
    bits.push("never expires");
  }
  return bits.join(" · ");
}

/** Coarse "in 3 days" / "in 2 hours" wording for an invite expiry. */
function formatDuration(ms: number): string {
  const mins = Math.round(ms / 60_000);
  if (mins < 60) return `${mins} min`;
  const hours = Math.round(mins / 60);
  if (hours < 48) return `${hours} ${hours === 1 ? "hour" : "hours"}`;
  return `${Math.round(hours / 24)} days`;
}

/** Invite-link management for a group's moderators. */
export function InviteLinks({ chatId, kind }: { chatId: string; kind: "group" | "channel" }) {
  const localizedUi = useUiText();
  const isChannel = kind === "channel";
  const [open, setOpen] = useState(false);
  // Two hook pairs rather than one dynamic URL: each keeps its own cache key,
  // so a group's links never leak into a channel's list.
  const groupInvites = useGroupInvites(chatId, open && !isChannel);
  const channelInvites = useChannelInvites(chatId, open && isChannel);
  const invites = isChannel ? channelInvites : groupInvites;
  const createGroup = useCreateInvite(chatId);
  const createChannel = useCreateChannelInvite(chatId);
  const createInvite = isChannel ? createChannel : createGroup;
  const revokeGroup = useRevokeInvite(chatId);
  const revokeChannel = useRevokeChannelInvite(chatId);
  const revokeInvite = isChannel ? revokeChannel : revokeGroup;

  const linkFor = (code: string) =>
    typeof window === "undefined" ? `/invite/${code}` : `${window.location.origin}/invite/${code}`;

  const copy = async (code: string) => {
    const url = linkFor(code);
    try {
      await navigator.clipboard.writeText(url);
      toastOk("Invite link copied");
    } catch {
      // Clipboard access can be denied; showing the link still lets the user
      // copy it by hand rather than leaving them with a dead button.
      toastInfo(url);
    }
  };

  const rows = invites.data?.invites ?? [];

  return (
    <div className="mb-5 overflow-hidden rounded-2xl border border-line bg-panel-2">
      <button
        onClick={() => setOpen((v) => !v)}
        aria-expanded={open}
        className="flex w-full items-center gap-3 px-4 py-3 text-start transition-colors hover:bg-hover"
      >
        <span className="flex h-9 w-9 items-center justify-center rounded-xl bg-accent/12 text-accent">
          <LinkGlyph />
        </span>
        <span className="flex-1">
          <span className="block text-[15px] font-medium text-ink"><PersianText text={"Invite links"} /></span>
          <span className="block text-xs text-fog">
            {isChannel ? localizedUi("Share your channel with a link") : localizedUi("Let people join without being added")}
          </span>
        </span>
        <span className={`text-fog transition-transform ${open ? "rotate-90" : ""}`}>
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round"><path d="m9 18 6-6-6-6" /></svg>
        </span>
      </button>

      {open && (
        <div className="border-t border-line px-4 py-3">
          {invites.isLoading ? (
            <p className="py-2 text-sm text-fog"><PersianText text={"Loading links…"} /></p>
          ) : invites.isError ? (
            <p className="py-2 text-sm text-fog"><PersianText text={"Couldn't load invite links."} /></p>
          ) : rows.length === 0 ? (
            <p className="py-2 text-sm text-fog"><PersianText text={"No invite links yet."} /></p>
          ) : (
            <ul className="mb-3 space-y-2">
              {rows.map((invite) => (
                <li key={invite.id} className="rounded-xl bg-panel px-3 py-2">
                  <div className="flex items-center gap-2">
                    <code className="min-w-0 flex-1 truncate text-[12px] text-mist">
                      {linkFor(invite.code)}
                    </code>
                    <button
                      onClick={() => copy(invite.code)}
                      className="rounded-lg px-2 py-1 text-xs font-semibold text-accent transition-colors hover:bg-accent/12"
                    >
                      Copy
                    </button>
                    <button
                      onClick={() => revokeInvite.mutate(invite.id)}
                      disabled={revokeInvite.isPending}
                      className="rounded-lg px-2 py-1 text-xs font-semibold text-danger transition-colors hover:bg-danger/12 disabled:opacity-50"
                    >
                      <PersianText text={"Revoke"} />
                    </button>
                  </div>
                  <p className="mt-0.5 text-[11px] text-fog">{inviteStatus(invite)}</p>
                </li>
              ))}
            </ul>
          )}

          <div className="flex flex-wrap gap-2">
            <button
              onClick={() => createInvite.mutate({})}
              disabled={createInvite.isPending}
              className="rounded-lg bg-accent px-3 py-1.5 text-sm font-semibold text-white disabled:opacity-50"
            >
              {createInvite.isPending ? "Creating…" : localizedUi("New link")}
            </button>
            <button
              onClick={() => createInvite.mutate({ expiresInMinutes: 60 * 24, maxUses: 1 })}
              disabled={createInvite.isPending}
              className="rounded-lg border border-line px-3 py-1.5 text-sm font-medium text-mist transition-colors hover:text-ink disabled:opacity-50"
            >
              <PersianText text={"Single use, 24h"} />
            </button>
          </div>
        </div>
      )}
    </div>
  );
}

function LinkGlyph() {
  return (
    <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
      <path d="M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71" />
      <path d="M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71" />
    </svg>
  );
}
