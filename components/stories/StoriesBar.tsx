"use client";

import React, { useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Avatar } from "@/components/ui/Avatar";
import { Modal } from "@/components/ui/Modal";
import { Artwork } from "@/components/music/MiniPlayerBar";
import { MusicPicker } from "@/components/music/MusicPicker";
import { uploadFile } from "@/components/chat/uploads";
import { playQueue, type MusicTrack } from "@/lib/player";
import { useT } from "@/lib/i18n";
import { toast } from "sonner";
import type { StoryRingDto } from "@/lib/stories";

const STORY_GRADIENTS = [
  "linear-gradient(135deg, #6366f1 0%, #a855f7 50%, #ec4899 100%)",
  "linear-gradient(135deg, #10b981 0%, #06b6d4 50%, #3b82f6 100%)",
  "linear-gradient(135deg, #f59e0b 0%, #ef4444 55%, #db2777 100%)",
  "linear-gradient(135deg, #0f172a 0%, #312e81 55%, #06b6d4 100%)",
] as const;

const STORY_REACTIONS = ["🔥", "❤️", "😂", "😍", "👏"] as const;

export function StoriesBar({
  currentUserId,
  currentUserLabel,
  currentUserImage,
}: {
  currentUserId: string | null;
  currentUserLabel?: string;
  currentUserImage?: string | null;
}) {
  const t = useT();
  const qc = useQueryClient();
  const [composerOpen, setComposerOpen] = useState(false);
  const [viewerRingIndex, setViewerRingIndex] = useState<number | null>(null);
  const [viewerStoryIndex, setViewerStoryIndex] = useState(0);

  // Composer state
  const [kind, setKind] = useState<"text" | "photo" | "music">("text");
  const [caption, setCaption] = useState("");
  const [bgGradient, setBgGradient] = useState<string>(STORY_GRADIENTS[0]);
  const [mediaUrl, setMediaUrl] = useState<string | null>(null);
  const [pickedTrack, setPickedTrack] = useState<MusicTrack | null>(null);
  const [showMusicPicker, setShowMusicPicker] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const fileRef = useRef<HTMLInputElement | null>(null);

  const storiesQ = useQuery({
    queryKey: ["stories", currentUserId],
    enabled: Boolean(currentUserId),
    staleTime: 25_000,
    queryFn: async () => {
      const res = await fetch("/api/stories", { cache: "no-store" });
      if (!res.ok) return { rings: [] as StoryRingDto[] };
      return (await res.json()) as { rings: StoryRingDto[] };
    },
  });

  if (!currentUserId) return null;

  const rings = storiesQ.data?.rings ?? [];
  const activeRing = viewerRingIndex != null ? rings[viewerRingIndex] ?? null : null;
  const activeStory = activeRing?.stories[viewerStoryIndex] ?? null;

  const markViewed = async (storyId: string, reaction?: string) => {
    try {
      await fetch(`/api/stories/${encodeURIComponent(storyId)}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(reaction ? { reaction } : {}),
      });
      void qc.invalidateQueries({ queryKey: ["stories", currentUserId] });
      if (reaction) toast.success(`${t("Sent")} ${reaction}`);
    } catch {}
  };

  const openRing = (idx: number) => {
    const ring = rings[idx];
    if (!ring || ring.stories.length === 0) return;
    setViewerRingIndex(idx);
    setViewerStoryIndex(0);
    const first = ring.stories[0]!;
    void markViewed(first.id);
    if (first.musicTrack) {
      void playQueue([first.musicTrack], 0, "library");
    }
  };

  const stepStory = (delta: 1 | -1) => {
    if (!activeRing || viewerRingIndex == null) return;
    const nextIdx = viewerStoryIndex + delta;
    if (nextIdx >= 0 && nextIdx < activeRing.stories.length) {
      setViewerStoryIndex(nextIdx);
      const st = activeRing.stories[nextIdx]!;
      void markViewed(st.id);
      if (st.musicTrack) {
        void playQueue([st.musicTrack], 0, "library");
      }
      return;
    }
    const nextRingIdx = viewerRingIndex + delta;
    if (nextRingIdx >= 0 && nextRingIdx < rings.length) {
      openRing(nextRingIdx);
    } else {
      setViewerRingIndex(null);
    }
  };

  const handlePhotoPick = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setUploading(true);
    try {
      const uploaded = await uploadFile(file, { kind: "photo" });
      setMediaUrl(uploaded.url);
    } catch (err) {
      toast.error((err as Error).message || t("Could not upload photo"));
    } finally {
      setUploading(false);
    }
  };

  const handlePublishStory = async () => {
    setSubmitting(true);
    try {
      const res = await fetch("/api/stories", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          kind,
          caption: caption.trim() || undefined,
          mediaUrl: kind === "photo" ? mediaUrl ?? undefined : undefined,
          bgGradient,
          trackRef:
            kind === "music" && pickedTrack
              ? {
                  provider: pickedTrack.provider,
                  trackId: pickedTrack.trackId,
                }
              : undefined,
        }),
      });
      const data = (await res.json().catch(() => null)) as { error?: string } | null;
      if (!res.ok) {
        toast.error(data?.error || t("Could not publish story"));
        return;
      }
      toast.success(t("Story posted for 24 hours!"));
      setCaption("");
      setMediaUrl(null);
      setPickedTrack(null);
      setComposerOpen(false);
      void qc.invalidateQueries({ queryKey: ["stories", currentUserId] });
    } catch {
      toast.error(t("Could not publish story"));
    } finally {
      setSubmitting(false);
    }
  };

  const handleDeleteStory = async (storyId: string) => {
    try {
      await fetch(`/api/stories/${encodeURIComponent(storyId)}`, {
        method: "DELETE",
      });
      toast.success(t("Story deleted"));
      setViewerRingIndex(null);
      void qc.invalidateQueries({ queryKey: ["stories", currentUserId] });
    } catch {}
  };

  return (
    <>
      <div
        className="flex items-center gap-2.5 overflow-x-auto px-3 pb-2 pt-0.5 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
        data-stories-bar=""
      >
        {/* Add Story Button */}
        <button
          type="button"
          onClick={() => setComposerOpen(true)}
          className="group flex shrink-0 flex-col items-center gap-1"
          data-add-story=""
        >
          <span className="relative flex h-12 w-12 items-center justify-center rounded-full border-2 border-dashed border-accent/60 bg-panel-2 p-0.5 transition group-hover:border-accent">
            <Avatar
              label={currentUserLabel || "Me"}
              src={currentUserImage}
              size={40}
            />
            <span className="absolute -bottom-0.5 -end-0.5 flex h-5 w-5 items-center justify-center rounded-full bg-accent text-xs font-black text-white shadow">
              +
            </span>
          </span>
          <span className="max-w-14 truncate text-[10px] font-semibold text-mist">
            {t("Your Story")}
          </span>
        </button>

        {/* Active Story Rings */}
        {rings.map((ring, idx) => {
          const label = ring.displayName || ring.username;
          return (
            <button
              key={ring.userId}
              type="button"
              onClick={() => openRing(idx)}
              className="flex shrink-0 flex-col items-center gap-1"
              data-story-ring={ring.username}
            >
              <span
                className={`rounded-full p-[2.5px] transition ${
                  ring.hasUnseen
                    ? "bg-gradient-to-tr from-amber-400 via-rose-500 to-fuchsia-600 shadow-sm"
                    : "bg-line"
                }`}
              >
                <span className="block rounded-full bg-panel p-[1.5px]">
                  <Avatar
                    label={label}
                    src={ring.image}
                    size={40}
                    decoration={ring.avatarDecoration}
                  />
                </span>
              </span>
              <span className="max-w-14 truncate text-[10px] font-semibold text-ink">
                {ring.userId === currentUserId ? t("My Story") : label}
              </span>
            </button>
          );
        })}
      </div>

      {/* Story Composer Modal */}
      {composerOpen && (
        <Modal
          open={composerOpen}
          onClose={() => setComposerOpen(false)}
          label={t("Post 24-Hour Story")}
          abovePlayer
          size="md"
        >
          <div className="space-y-4 p-5">
            <div className="flex items-center justify-between">
              <h3 className="text-base font-extrabold text-ink">
                ✨ {t("Post 24-Hour Story")}
              </h3>
              <button
                type="button"
                onClick={() => setComposerOpen(false)}
                className="rounded-full p-1 text-mist hover:text-ink"
              >
                ✕
              </button>
            </div>

            <div className="flex gap-1.5">
              {(["text", "photo", "music"] as const).map((k) => (
                <button
                  key={k}
                  type="button"
                  onClick={() => setKind(k)}
                  className={`flex-1 rounded-xl py-2 text-xs font-bold capitalize transition ${
                    kind === k
                      ? "bg-accent text-white"
                      : "border border-line bg-inset/40 text-mist hover:text-ink"
                  }`}
                >
                  {k === "text" ? `✍️ ${t("Text")}` : k === "photo" ? `📷 ${t("Photo")}` : `🎵 ${t("Music")}`}
                </button>
              ))}
            </div>

            {/* Live Preview Card */}
            <div
              className="relative flex min-h-56 flex-col items-center justify-center overflow-hidden rounded-3xl p-5 text-center text-white shadow-lg"
              style={{ background: bgGradient }}
            >
              {kind === "photo" && mediaUrl && (
                // eslint-disable-next-line @next/next/no-img-element
                <img
                  src={mediaUrl}
                  alt=""
                  className="max-h-56 rounded-2xl object-contain"
                />
              )}
              {kind === "music" && pickedTrack && (
                <div className="flex items-center gap-3 rounded-2xl bg-black/45 p-3 text-start backdrop-blur-md">
                  <Artwork track={pickedTrack} size={52} />
                  <div className="min-w-0">
                    <div className="truncate text-sm font-bold text-white">
                      {pickedTrack.title}
                    </div>
                    <div className="truncate text-xs text-white/75">
                      {pickedTrack.artist}
                    </div>
                  </div>
                </div>
              )}
              {caption.trim() && (
                <p className="mt-3 max-w-xs break-words text-base font-bold drop-shadow">
                  {caption}
                </p>
              )}
            </div>

            {/* Background Gradient Swatches */}
            <div className="flex items-center gap-2">
              {STORY_GRADIENTS.map((g) => (
                <button
                  key={g}
                  type="button"
                  onClick={() => setBgGradient(g)}
                  className={`h-7 w-7 rounded-full border-2 ${
                    bgGradient === g ? "border-white scale-110" : "border-transparent"
                  }`}
                  style={{ background: g }}
                  aria-label={t("Story background")}
                />
              ))}
            </div>

            {kind === "photo" && (
              <div>
                <input
                  ref={fileRef}
                  type="file"
                  accept="image/*"
                  onChange={handlePhotoPick}
                  className="hidden"
                />
                <button
                  type="button"
                  disabled={uploading}
                  onClick={() => fileRef.current?.click()}
                  className="w-full rounded-xl border border-line bg-inset/50 py-2 text-xs font-bold text-ink hover:bg-hover"
                >
                  {uploading
                    ? t("Uploading…")
                    : mediaUrl
                      ? t("Change Photo")
                      : t("Choose Photo")}
                </button>
              </div>
            )}

            {kind === "music" && (
              <div>
                <button
                  type="button"
                  onClick={() => setShowMusicPicker((v) => !v)}
                  className="w-full rounded-xl border border-line bg-inset/50 py-2 text-xs font-bold text-ink hover:bg-hover"
                >
                  {pickedTrack
                    ? `🎵 ${pickedTrack.title} — ${pickedTrack.artist}`
                    : t("Choose Song from Library")}
                </button>
                {showMusicPicker && (
                  <div className="mt-2 flex justify-center">
                    <MusicPicker
                      onPick={(track) => {
                        setPickedTrack(track);
                        setShowMusicPicker(false);
                      }}
                      onClose={() => setShowMusicPicker(false)}
                    />
                  </div>
                )}
              </div>
            )}

            <textarea
              value={caption}
              onChange={(e) => setCaption(e.target.value.slice(0, 280))}
              rows={2}
              dir="auto"
              placeholder={t("Write a caption or status…")}
              className="mc-input w-full resize-none"
            />

            <button
              type="button"
              disabled={submitting || uploading}
              onClick={() => void handlePublishStory()}
              className="w-full rounded-2xl bg-accent py-2.5 text-sm font-bold text-white shadow hover:opacity-95 disabled:opacity-50"
            >
              {submitting ? t("Posting…") : t("Share to 24h Story")}
            </button>
          </div>
        </Modal>
      )}

      {/* Story Viewer Modal */}
      {activeRing && activeStory && (
        <Modal
          open={Boolean(activeStory)}
          onClose={() => setViewerRingIndex(null)}
          label={t("Story Viewer")}
          abovePlayer
          size="md"
        >
          <div
            className="relative flex min-h-[420px] flex-col justify-between overflow-hidden rounded-2xl p-4 text-white"
            style={{
              background: activeStory.bgGradient || STORY_GRADIENTS[0],
            }}
          >
            {/* Top Progress Segments + Author */}
            <div className="space-y-3">
              <div className="flex gap-1">
                {activeRing.stories.map((s, idx) => (
                  <span
                    key={s.id}
                    className={`h-1 flex-1 rounded-full ${
                      idx <= viewerStoryIndex ? "bg-white" : "bg-white/30"
                    }`}
                  />
                ))}
              </div>
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-2">
                  <Avatar
                    label={activeRing.displayName || activeRing.username}
                    src={activeRing.image}
                    size={34}
                    decoration={activeRing.avatarDecoration}
                  />
                  <div>
                    <div className="text-xs font-extrabold">
                      {activeRing.displayName || activeRing.username}
                    </div>
                    {activeStory.userId === currentUserId && (
                      <div className="text-[10px] text-white/75">
                        👁 {activeStory.viewCount} {t("views")}
                      </div>
                    )}
                  </div>
                </div>
                <div className="flex items-center gap-2">
                  {activeStory.userId === currentUserId && (
                    <button
                      type="button"
                      onClick={() => void handleDeleteStory(activeStory.id)}
                      className="rounded-lg bg-black/40 px-2.5 py-1 text-xs font-bold text-rose-300 hover:bg-black/60"
                    >
                      {t("Delete")}
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => setViewerRingIndex(null)}
                    className="rounded-full bg-black/40 px-2.5 py-1 text-xs font-bold text-white"
                  >
                    ✕
                  </button>
                </div>
              </div>
            </div>

            {/* Story Body */}
            <div className="my-4 flex flex-1 flex-col items-center justify-center gap-3 text-center">
              {activeStory.mediaUrl && (
                // eslint-disable-next-line @next/next/no-img-element
                <img
                  src={activeStory.mediaUrl}
                  alt=""
                  className="max-h-64 rounded-2xl object-contain shadow-xl"
                />
              )}
              {activeStory.musicTrack && (
                <div className="flex items-center gap-3 rounded-2xl bg-black/50 p-3 text-start backdrop-blur-md">
                  <Artwork track={activeStory.musicTrack} size={54} />
                  <div className="min-w-0">
                    <div className="truncate text-sm font-bold text-white">
                      {activeStory.musicTrack.title}
                    </div>
                    <div className="truncate text-xs text-white/75">
                      {activeStory.musicTrack.artist}
                    </div>
                  </div>
                </div>
              )}
              {activeStory.caption && (
                <p className="max-w-sm break-words text-lg font-extrabold drop-shadow">
                  {activeStory.caption}
                </p>
              )}
            </div>

            {/* Prev / Next + Emoji Reactions */}
            <div className="flex items-center justify-between gap-2">
              <button
                type="button"
                onClick={() => stepStory(-1)}
                className="rounded-full bg-black/40 px-3 py-1.5 text-xs font-bold text-white hover:bg-black/60"
              >
                ← {t("Prev")}
              </button>
              {activeStory.userId !== currentUserId && (
                <div className="flex items-center gap-1 rounded-full bg-black/45 px-2.5 py-1 backdrop-blur-md">
                  {STORY_REACTIONS.map((em) => (
                    <button
                      key={em}
                      type="button"
                      onClick={() => void markViewed(activeStory.id, em)}
                      className={`rounded-full px-1.5 py-0.5 text-base transition hover:scale-125 ${
                        activeStory.myReaction === em ? "bg-white/25" : ""
                      }`}
                    >
                      {em}
                    </button>
                  ))}
                </div>
              )}
              <button
                type="button"
                onClick={() => stepStory(1)}
                className="rounded-full bg-black/40 px-3 py-1.5 text-xs font-bold text-white hover:bg-black/60"
              >
                {t("Next")} →
              </button>
            </div>
          </div>
        </Modal>
      )}
    </>
  );
}
