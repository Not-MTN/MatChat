"use client";

import React, { useState } from "react";
import { toast } from "sonner";
import { Modal } from "@/components/ui/Modal";
import { useT } from "@/lib/i18n";
import { useChats } from "@/lib/chat-queries";
import {
  useCreatePlaylist,
  usePlaylists,
  usePlaylistSongsOp,
  type PlaylistVisibility,
} from "@/lib/music/client";

export function CreateUserPlaylistModal({
  open,
  onClose,
  initialSongId,
  onCreated,
}: {
  open: boolean;
  onClose: () => void;
  initialSongId?: string | null;
  onCreated?: (playlistId: string) => void;
}) {
  const t = useT();
  const { data: chats } = useChats();
  const createMut = useCreatePlaylist();

  const [title, setTitle] = useState("");
  const [description, setDescription] = useState("");
  const [visibility, setVisibility] = useState<PlaylistVisibility>("public");
  const [chatId, setChatId] = useState<string>("");

  if (!open) return null;

  const groupChats = (chats ?? []).filter((c) => c.type === "group");

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!title.trim()) return;
    if (visibility === "collaborative" && !chatId) {
      toast.error(t("Select a group for this collaborative playlist"));
      return;
    }
    try {
      const res = await createMut.mutateAsync({
        title: title.trim(),
        description: description.trim() || undefined,
        origin: "user",
        visibility,
        chatId: visibility === "collaborative" ? chatId : null,
        songIds: initialSongId ? [initialSongId] : undefined,
      });
      toast.success(t("Playlist created"));
      setTitle("");
      setDescription("");
      onCreated?.(res.playlist.id);
      onClose();
    } catch (err) {
      toast.error((err as Error)?.message || t("Could not create playlist"));
    }
  };

  return (
    <Modal open={open} onClose={onClose} label={t("New Playlist")} abovePlayer size="md">
      <form onSubmit={handleSubmit} className="space-y-4 p-5">
        <div className="flex items-center justify-between gap-2">
          <h3 className="text-base font-bold text-ink">{t("New Playlist")}</h3>
          <button
            type="button"
            onClick={onClose}
            aria-label={t("Close")}
            className="flex h-7 w-7 items-center justify-center rounded-full text-mist hover:bg-hover hover:text-ink"
          >
            ✕
          </button>
        </div>
        <div>
          <label className="mb-1 block text-xs font-semibold text-mist">
            {t("Playlist Title")}
          </label>
          <input
            type="text"
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            placeholder={t("Late Night Synthwave, Group Roadtrip…")}
            maxLength={120}
            required
            className="w-full rounded-xl border border-line bg-inset px-3.5 py-2.5 text-sm text-ink outline-none focus:border-accent"
          />
        </div>

        <div>
          <label className="mb-1 block text-xs font-semibold text-mist">
            {t("Description (optional)")}
          </label>
          <textarea
            value={description}
            onChange={(e) => setDescription(e.target.value)}
            rows={2}
            maxLength={400}
            placeholder={t("What's the mood of this mix?")}
            className="w-full rounded-xl border border-line bg-inset px-3.5 py-2 text-sm text-ink outline-none focus:border-accent"
          />
        </div>

        <div>
          <label className="mb-1.5 block text-xs font-semibold text-mist">
            {t("Privacy & Collaboration")}
          </label>
          <div className="grid grid-cols-3 gap-2">
            {(
              [
                { id: "public", label: "Public", desc: "Shareable & pinnable" },
                { id: "private", label: "Private", desc: "Only visible to you" },
                { id: "collaborative", label: "Group Collab", desc: "Members add songs" },
              ] as const
            ).map((opt) => (
              <button
                key={opt.id}
                type="button"
                onClick={() => setVisibility(opt.id)}
                className={`flex flex-col items-start rounded-xl border p-2.5 text-start transition ${
                  visibility === opt.id
                    ? "border-accent bg-accent/15 text-ink"
                    : "border-line bg-inset/40 text-mist hover:text-ink"
                }`}
              >
                <span className="text-xs font-bold text-ink">{t(opt.label)}</span>
                <span className="mt-0.5 text-[10px] text-fog">{t(opt.desc)}</span>
              </button>
            ))}
          </div>
        </div>

        {visibility === "collaborative" && (
          <div>
            <label className="mb-1 block text-xs font-semibold text-mist">
              {t("Link to Group Chat")}
            </label>
            <select
              value={chatId}
              onChange={(e) => setChatId(e.target.value)}
              className="w-full rounded-xl border border-line bg-inset px-3 py-2.5 text-sm text-ink outline-none focus:border-accent"
            >
              <option value="">{t("Choose a group…")}</option>
              {groupChats.map((g) => (
                <option key={g.id} value={g.id}>
                  {g.name || "Group"}
                </option>
              ))}
            </select>
          </div>
        )}

        <div className="flex justify-end gap-2 pt-2">
          <button
            type="button"
            onClick={onClose}
            className="rounded-xl border border-line px-4 py-2 text-xs font-semibold text-mist hover:text-ink"
          >
            {t("Cancel")}
          </button>
          <button
            type="submit"
            disabled={createMut.isPending || !title.trim()}
            className="rounded-xl bg-accent px-5 py-2 text-xs font-bold text-white disabled:opacity-50"
          >
            {createMut.isPending ? t("Creating…") : t("Create Playlist")}
          </button>
        </div>
      </form>
    </Modal>
  );
}

export function AddSongToUserPlaylistModal({
  open,
  onClose,
  songId,
  songTitle,
  onCreateNew,
}: {
  open: boolean;
  onClose: () => void;
  songId: string | null;
  songTitle?: string;
  onCreateNew: () => void;
}) {
  const t = useT();
  const { data } = usePlaylists(open);
  const songsOp = usePlaylistSongsOp();

  if (!open || !songId) return null;
  const writable = data?.myPlaylists ?? [];

  return (
    <Modal
      open={open}
      onClose={onClose}
      label={songTitle ? `${t("Add to Playlist")} · ${songTitle}` : t("Add to Playlist")}
      abovePlayer
      size="sm"
    >
      <div className="space-y-3 p-5">
        <div className="flex items-center justify-between gap-2">
          <h3 className="truncate text-sm font-bold text-ink">
            {songTitle ? `${t("Add to Playlist")} · ${songTitle}` : t("Add to Playlist")}
          </h3>
          <button
            type="button"
            onClick={onClose}
            aria-label={t("Close")}
            className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full text-mist hover:bg-hover hover:text-ink"
          >
            ✕
          </button>
        </div>
        <button
          type="button"
          onClick={() => {
            onClose();
            onCreateNew();
          }}
          className="flex w-full items-center justify-center gap-2 rounded-xl border border-dashed border-accent/50 bg-accent/10 py-2.5 text-xs font-bold text-accent hover:bg-accent/20"
        >
          + {t("New Personal or Collaborative Playlist")}
        </button>

        {writable.length === 0 ? (
          <p className="py-4 text-center text-xs text-fog">
            {t("You don't have any personal or group playlists yet.")}
          </p>
        ) : (
          <div className="max-h-64 space-y-1.5 overflow-y-auto">
            {writable.map((pl) => (
              <button
                key={pl.id}
                type="button"
                disabled={songsOp.isPending}
                onClick={async () => {
                  try {
                    await songsOp.mutateAsync({
                      id: pl.id,
                      op: "add",
                      songIds: [songId],
                    });
                    toast.success(`${t("Added to")} ${pl.title}`);
                    onClose();
                  } catch (err) {
                    toast.error((err as Error)?.message || t("Could not add song"));
                  }
                }}
                className="flex w-full items-center justify-between rounded-xl border border-line bg-inset/40 px-3 py-2.5 text-start hover:bg-hover"
              >
                <div className="min-w-0">
                  <div className="truncate text-xs font-bold text-ink">{pl.title}</div>
                  <div className="text-[10px] text-fog">
                    {pl.songCount} {t("songs")} ·{" "}
                    {pl.visibility === "collaborative"
                      ? t("Collaborative")
                      : pl.visibility === "private"
                        ? t("Private")
                        : t("Public")}
                  </div>
                </div>
                <span className="text-xs font-bold text-accent">+ {t("Add")}</span>
              </button>
            ))}
          </div>
        )}
      </div>
    </Modal>
  );
}
