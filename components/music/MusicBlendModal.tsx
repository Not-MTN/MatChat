"use client";

import React, { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Modal } from "@/components/ui/Modal";
import { Avatar } from "@/components/ui/Avatar";
import { useT } from "@/lib/i18n";
import { toastBad, toastOk } from "@/lib/ui-toast";
import type { BlendResult } from "@/lib/music/blend";
import { BlendNodesIcon, CloseXIcon } from "@/components/ui/AppIcons";

type FriendItem = {
  id: string;
  username: string;
  displayName?: string | null;
  name?: string | null;
  image?: string | null;
};

export function MusicBlendModal({
  open,
  onClose,
  onOpenPlaylist,
}: {
  open: boolean;
  onClose: () => void;
  onOpenPlaylist?: (playlistId: string) => void;
}) {
  const t = useT();
  const qc = useQueryClient();
  const [creatingPeerId, setCreatingPeerId] = useState<string | null>(null);
  const [result, setResult] = useState<BlendResult | null>(null);

  const friendsQ = useQuery({
    queryKey: ["friends-for-blend"],
    enabled: open,
    queryFn: async () => {
      const [contactsRes, chatsRes] = await Promise.all([
        fetch("/api/contacts", { cache: "no-store" }),
        fetch("/api/chats", { cache: "no-store" }),
      ]);
      const byId = new Map<string, FriendItem>();
      if (contactsRes.ok) {
        const contacts = (await contactsRes.json()) as Array<{
          userId?: string;
          id?: string;
          username?: string;
          displayName?: string | null;
          name?: string | null;
          image?: string | null;
        }>;
        for (const c of Array.isArray(contacts) ? contacts : []) {
          const uid = c.userId ?? c.id;
          if (uid && c.username) {
            byId.set(uid, {
              id: uid,
              username: c.username,
              displayName: c.displayName,
              name: c.name,
              image: c.image,
            });
          }
        }
      }
      if (chatsRes.ok) {
        const chats = (await chatsRes.json()) as Array<{
          peerUser?: FriendItem | null;
        }>;
        for (const chat of Array.isArray(chats) ? chats : []) {
          const p = chat.peerUser;
          if (p?.id && p.username && !byId.has(p.id)) {
            byId.set(p.id, p);
          }
        }
      }
      return Array.from(byId.values());
    },
  });

  if (!open) return null;

  const handleCreateBlend = async (peerId: string) => {
    setCreatingPeerId(peerId);
    try {
      const res = await fetch("/api/music/blend", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ peerId }),
      });
      const data = (await res.json().catch(() => null)) as {
        blend?: BlendResult;
        error?: string;
      } | null;
      if (!res.ok || !data?.blend) {
        toastBad(data?.error || t("Could not create Blend playlist"));
        return;
      }
      setResult(data.blend);
      void qc.invalidateQueries({ queryKey: ["music", "playlists"] });
      toastOk(`${data.blend.tasteMatchPct}% ${t("Taste Match")}!`);
    } catch {
      toastBad("Could not create Blend playlist");
    } finally {
      setCreatingPeerId(null);
    }
  };

  const friends = friendsQ.data ?? [];

  return (
    <Modal open={open} onClose={onClose} label={t("Friend Music Blend")} abovePlayer size="md">
      <div className="space-y-4 p-5">
        <div className="flex items-center justify-between gap-2">
          <div>
            <h3 className="inline-flex items-center gap-2 text-base font-extrabold text-ink">
              <BlendNodesIcon size={17} className="text-emerald-400" />
              <span>{t("Friend Music Blend")}</span>
            </h3>
            <p className="text-xs text-fog">
              {t("Merge your music taste with a friend and see your Taste-Match %")}
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label={t("Close")}
            className="flex h-7 w-7 items-center justify-center rounded-full text-mist hover:bg-hover hover:text-ink"
          >
            <CloseXIcon size={15} />
          </button>
        </div>

        {result ? (
          <div className="space-y-4 rounded-2xl border border-emerald-500/30 bg-gradient-to-br from-emerald-500/15 via-cyan-500/10 to-fuchsia-500/15 p-5 text-center">
            <div className="mx-auto flex h-24 w-24 items-center justify-center rounded-full border-4 border-emerald-400 bg-black/30 text-2xl font-black text-emerald-300 shadow-lg">
              {result.tasteMatchPct}%
            </div>
            <div>
              <div className="text-sm font-extrabold text-ink">{result.title}</div>
              <p className="mt-1 text-xs text-mist">
                {result.songCount} {t("blended songs")}
                {result.sharedArtists.length > 0
                  ? ` · ${t("Shared vibes")}: ${result.sharedArtists.join(", ")}`
                  : ""}
              </p>
            </div>
            <div className="flex items-center justify-center gap-2">
              {onOpenPlaylist && (
                <button
                  type="button"
                  onClick={() => {
                    const pid = result.playlistId;
                    setResult(null);
                    onClose();
                    onOpenPlaylist(pid);
                  }}
                  className="rounded-full bg-accent px-4 py-2 text-xs font-bold text-white shadow hover:opacity-95"
                >
                  {t("Open Blend Playlist")}
                </button>
              )}
              <button
                type="button"
                onClick={() => setResult(null)}
                className="rounded-full border border-line bg-panel px-4 py-2 text-xs font-semibold text-ink hover:bg-hover"
              >
                {t("Blend Another")}
              </button>
            </div>
          </div>
        ) : friends.length === 0 ? (
          <p className="rounded-2xl border border-line bg-inset/40 p-4 text-center text-xs text-fog">
            {friendsQ.isLoading
              ? t("Loading friends…")
              : t("Add a friend first to generate a personalized 2-user Blend mix.")}
          </p>
        ) : (
          <div className="max-h-72 space-y-2 overflow-y-auto pe-1">
            {friends.map((f) => {
              const label = f.displayName || f.name || f.username;
              const busy = creatingPeerId === f.id;
              return (
                <div
                  key={f.id}
                  className="flex items-center justify-between gap-3 rounded-2xl border border-line bg-inset/40 px-3.5 py-2.5"
                >
                  <div className="flex min-w-0 items-center gap-2.5">
                    <Avatar label={label} src={f.image} size={36} />
                    <div className="min-w-0">
                      <div className="truncate text-sm font-bold text-ink">{label}</div>
                      <div className="truncate text-xs text-fog">@{f.username}</div>
                    </div>
                  </div>
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => void handleCreateBlend(f.id)}
                    className="inline-flex shrink-0 items-center gap-1.5 rounded-full bg-accent px-3.5 py-1.5 text-xs font-bold text-white shadow transition hover:opacity-95 disabled:opacity-50"
                  >
                    <BlendNodesIcon size={13} />
                    <span>{busy ? t("Blending…") : t("Create Blend")}</span>
                  </button>
                </div>
              );
            })}
          </div>
        )}
      </div>
    </Modal>
  );
}
