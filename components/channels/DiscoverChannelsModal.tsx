"use client";
import { useT as useUiText } from "@/lib/i18n";
import { Trans as PersianText, useT as usePersianText } from "@/lib/i18n";
import React, { useState } from "react";
import { toastBad, toastOk } from "@/lib/ui-toast";
import { useDiscoverChannels, useJoinChannel } from "@/lib/chat-queries";
import { Avatar } from "@/components/ui/Avatar";
import { EmptyState } from "@/components/ui/EmptyState";
import { RowSkeletonList } from "@/components/ui/RowSkeleton";
import { Modal } from "@/components/ui/Modal";

/**
 * Discover public broadcast channels you're not subscribed to yet. Joining a
 * channel makes you a subscriber (read + react); only the owner posts.
 */
export function DiscoverChannelsModal({
  open,
  onClose,
  onJoined,
}: {
  open: boolean;
  onClose: () => void;
  onJoined: (chatId: string) => void;
}) {
  const localizedUi = useUiText();
  const translateStaticLabel = usePersianText();
  const [query, setQuery] = useState("");
  const discover = useDiscoverChannels(query);
  const join = useJoinChannel();
  const channels = discover.data ?? [];

  const doJoin = (chatId: string) => {
    join.mutate(chatId, {
      onSuccess: () => {
        toastOk("Joined channel");
        onJoined(chatId);
        onClose();
      },
      onError: (err) => toastBad((err as Error)?.message || "Couldn't join that channel"),
    });
  };

  return (
    <Modal open={open} onClose={onClose} size="md">
      <div className="flex max-h-[84vh] flex-col overflow-hidden rounded-2xl">
        <div className="flex items-center justify-between border-b border-line/60 px-4 py-3">
          <div>
            <h2 className="text-[16px] font-bold text-ink"><PersianText text={"Discover channels"} /></h2>
            <p className="text-xs text-fog"><PersianText text={"Public broadcasts you can follow"} /></p>
          </div>
          <button
            onClick={onClose}
            aria-label={translateStaticLabel("Close")}
            className="flex h-8 w-8 items-center justify-center rounded-full text-mist transition-colors hover:bg-hover-2 hover:text-ink"
          >
            <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round"><path d="M18 6 6 18M6 6l12 12" /></svg>
          </button>
        </div>

        <div className="border-b border-line/60 px-3 py-2.5">
          <input
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            dir="auto" placeholder={translateStaticLabel("Search channels")}
            aria-label={translateStaticLabel("Search channels")}
            className="mc-input w-full"
          />
        </div>

        <div className="flex-1 overflow-y-auto p-2">
          {discover.isLoading ? (
            <RowSkeletonList rows={6} avatarSize={42} />
          ) : discover.isError ? (
            <p className="px-3 py-10 text-center text-sm text-danger"><PersianText text={"Couldn't load channels."} /></p>
          ) : channels.length === 0 ? (
            /* 4.22 — the shared empty state, told apart by the drawing: a
               search that found nothing wears the magnifier, an empty shelf the
               people. Same spacing, same weight, same one-line guidance. */
            <EmptyState
              art={query.trim() ? "search" : "people"}
              title={
                query.trim()
                  ? localizedUi("No channels match that search")
                  : localizedUi("No channels to discover yet")
              }
              body={
                query.trim()
                  ? localizedUi("Try a different name or keyword.")
                  : localizedUi("Public channels created by other people will show up here.")
              }
            />
          ) : (
            <ul className="overflow-hidden rounded-2xl border border-line bg-panel-2">
              {channels.map((c) => (
                <li key={c.id} className="flex items-center gap-3 border-b border-line/60 px-3 py-3 last:border-b-0">
                  <Avatar label={c.name} src={c.image} size={42} rounded="2xl" />
                  <div className="min-w-0 flex-1">
                    <div className="truncate text-[15px] font-semibold text-ink">{c.name}</div>
                    <div className="truncate text-xs text-mist">
                      {c.memberCount} {translateStaticLabel(c.memberCount === 1 ? "subscriber" : "subscribers")}
                      {c.ownerUsername ? ` · by @${c.ownerUsername}` : ""}
                    </div>
                    {c.description ? (
                      <div className="mt-0.5 line-clamp-1 text-[13px] text-fog">{c.description}</div>
                    ) : null}
                  </div>
                  <button
                    onClick={() => doJoin(c.id)}
                    disabled={join.isPending}
                    className="mc-press shrink-0 rounded-full bg-gradient-to-r from-accent to-accent-strong px-4 py-1.5 text-sm font-semibold text-white shadow-md hover:shadow-lg disabled:opacity-50"
                  >
                    <PersianText text={"Join"} />
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>
      </div>
    </Modal>
  );
}
