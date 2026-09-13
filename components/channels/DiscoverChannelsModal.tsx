"use client";
import React, { useState } from "react";
import { toast } from "sonner";
import { useDiscoverChannels, useJoinChannel } from "@/lib/chat-queries";
import { Avatar } from "@/components/ui/Avatar";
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
  const [query, setQuery] = useState("");
  const discover = useDiscoverChannels(query);
  const join = useJoinChannel();
  const channels = discover.data ?? [];

  const doJoin = (chatId: string) => {
    join.mutate(chatId, {
      onSuccess: () => {
        toast.success("Joined channel");
        onJoined(chatId);
        onClose();
      },
      onError: (err) => toast.error((err as Error)?.message || "Couldn't join that channel"),
    });
  };

  return (
    <Modal open={open} onClose={onClose} size="md">
      <div className="flex max-h-[84vh] flex-col overflow-hidden rounded-2xl">
        <div className="flex items-center justify-between border-b border-line/60 px-4 py-3">
          <div>
            <h2 className="text-[16px] font-bold text-ink">Discover channels</h2>
            <p className="text-xs text-fog">Public broadcasts you can follow</p>
          </div>
          <button
            onClick={onClose}
            aria-label="Close"
            className="flex h-8 w-8 items-center justify-center rounded-full text-mist transition-colors hover:bg-hover-2 hover:text-ink"
          >
            <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round"><path d="M18 6 6 18M6 6l12 12" /></svg>
          </button>
        </div>

        <div className="border-b border-line/60 px-3 py-2.5">
          <input
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            dir="auto" placeholder="Search channels"
            aria-label="Search channels"
            className="mc-input w-full"
          />
        </div>

        <div className="flex-1 overflow-y-auto p-2">
          {discover.isLoading ? (
            <p className="px-3 py-10 text-center text-sm text-fog">Loading channels…</p>
          ) : discover.isError ? (
            <p className="px-3 py-10 text-center text-sm text-danger">Couldn&apos;t load channels.</p>
          ) : channels.length === 0 ? (
            <div className="px-6 py-12 text-center">
              <p className="text-[15px] font-medium text-ink">
                {query.trim() ? "No channels match that search" : "No channels to discover yet"}
              </p>
              <p className="mt-1 text-sm text-fog">
                {query.trim()
                  ? "Try a different name or keyword."
                  : "Public channels created by other people will show up here."}
              </p>
            </div>
          ) : (
            <ul className="overflow-hidden rounded-2xl border border-line bg-panel-2">
              {channels.map((c) => (
                <li key={c.id} className="flex items-center gap-3 border-b border-line/60 px-3 py-3 last:border-b-0">
                  <Avatar label={c.name} src={c.image} size={42} rounded="2xl" />
                  <div className="min-w-0 flex-1">
                    <div className="truncate text-[15px] font-semibold text-ink">{c.name}</div>
                    <div className="truncate text-xs text-mist">
                      {c.memberCount} subscriber{c.memberCount === 1 ? "" : "s"}
                      {c.ownerUsername ? ` · by @${c.ownerUsername}` : ""}
                    </div>
                    {c.description ? (
                      <div className="mt-0.5 line-clamp-1 text-[13px] text-fog">{c.description}</div>
                    ) : null}
                  </div>
                  <button
                    onClick={() => doJoin(c.id)}
                    disabled={join.isPending}
                    className="press-scale shrink-0 rounded-full bg-gradient-to-r from-accent to-accent-strong px-4 py-1.5 text-sm font-semibold text-white shadow-md transition-all hover:shadow-lg disabled:opacity-50"
                  >
                    Join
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
