"use client";

import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Avatar } from "@/components/ui/Avatar";
import { Modal } from "@/components/ui/Modal";
import { Artwork } from "@/components/music/MiniPlayerBar";
import { MusicPicker } from "@/components/music/MusicPicker";
import { uploadFile } from "@/components/chat/uploads";
import { playQueue, type MusicTrack } from "@/lib/player";
import { useFormat, useT } from "@/lib/i18n";
import { toastBad, toastOk } from "@/lib/ui-toast";
import type { StoryRingDto } from "@/lib/stories";
import {
  CameraStoryIcon,
  CloseXIcon,
  CommentBubbleIcon,
  EyeViewsIcon,
  MusicNoteIcon,
  PenComposeIcon,
  SparklePrismIcon,
  StarBadgeIcon,
} from "@/components/ui/AppIcons";

const STORY_GRADIENTS = [
  "linear-gradient(135deg, #6366f1 0%, #a855f7 50%, #ec4899 100%)",
  "linear-gradient(135deg, #10b981 0%, #06b6d4 50%, #3b82f6 100%)",
  "linear-gradient(135deg, #f59e0b 0%, #ef4444 55%, #db2777 100%)",
  "linear-gradient(135deg, #0f172a 0%, #312e81 55%, #06b6d4 100%)",
  "linear-gradient(135deg, #ec4899 0%, #8b5cf6 55%, #06b6d4 100%)",
  "linear-gradient(135deg, #065f46 0%, #0d9488 55%, #1e293b 100%)",
  "linear-gradient(135deg, #7c2d12 0%, #ea580c 50%, #facc15 100%)",
  "linear-gradient(135deg, #1e1b4b 0%, #4c1d95 50%, #be185d 100%)",
] as const;

const STORY_REACTIONS = ["🔥", "❤️", "😂", "😍", "👏"] as const;
const STORY_DURATION_MS = 6_500;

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
  const fmt = useFormat();
  const qc = useQueryClient();
  const [composerOpen, setComposerOpen] = useState(false);
  const [archiveOpen, setArchiveOpen] = useState(false);
  const [viewerRingIndex, setViewerRingIndex] = useState<number | null>(null);
  const [viewerStoryIndex, setViewerStoryIndex] = useState(0);
  const [storyProgress, setStoryProgress] = useState(0);
  const [viewerPaused, setViewerPaused] = useState(false);
  const [viewersOpen, setViewersOpen] = useState(false);
  const gestureY = useRef<number | null>(null);
  const [replyFocused, setReplyFocused] = useState(false);
  const holdStarted = useRef<number | null>(null);
  const suppressStoryTap = useRef(false);
  const [replyDraft, setReplyDraft] = useState("");
  const [sendingReply, setSendingReply] = useState(false);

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

  const archiveQ = useQuery({
    queryKey: ["story-archive", currentUserId], enabled: archiveOpen && !!currentUserId,
    queryFn: async ({ signal }) => {
      const response = await fetch("/api/stories/archive", { signal, cache: "no-store" });
      if (!response.ok) throw new Error("Could not load archive");
      return await response.json() as { stories: { id: string; caption: string | null; kind: string; mediaUrl: string | null; bgGradient: string | null; createdAt: string; expiresAt: string }[] };
    },
  });

  const rings = useMemo(() => storiesQ.data?.rings ?? [], [storiesQ.data?.rings]);
  const activeRing = viewerRingIndex != null ? rings[viewerRingIndex] ?? null : null;
  const activeStory = activeRing?.stories[viewerStoryIndex] ?? null;
  const viewersQ = useQuery({
    queryKey: ["story-viewers", activeStory?.id],
    enabled: viewersOpen && !!activeStory && activeStory.userId === currentUserId,
    queryFn: async ({ signal }) => {
      const response = await fetch(`/api/stories/${encodeURIComponent(activeStory!.id)}`, { signal, cache: "no-store" });
      if (!response.ok) throw new Error("Could not load viewers");
      return await response.json() as { viewers: { id: string; username: string; name: string | null; displayName: string | null; image: string | null; reaction: string | null }[] };
    },
  });

  const markViewed = useCallback(
    async (storyId: string, reaction?: string) => {
      try {
        await fetch(`/api/stories/${encodeURIComponent(storyId)}`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(reaction ? { reaction } : {}),
        });
        void qc.invalidateQueries({ queryKey: ["stories", currentUserId] });
        if (reaction) toastOk(`${t("Sent")} ${reaction}`);
      } catch {}
    },
    [qc, currentUserId, t]
  );

  const openRing = useCallback(
    (idx: number) => {
      const ring = rings[idx];
      if (!ring || ring.stories.length === 0) return;
      setViewersOpen(false);
      setViewerRingIndex(idx);
      setViewerStoryIndex(0);
      setStoryProgress(0);
      setReplyDraft("");
      setViewerPaused(false);
      setReplyFocused(false);
      holdStarted.current = null;
      const first = ring.stories[0]!;
      void markViewed(first.id);
      if (first.musicTrack) {
        void playQueue([first.musicTrack], 0, "library");
      }
    },
    [rings, markViewed]
  );

  const stepStory = useCallback(
    (delta: 1 | -1) => {
      if (!activeRing || viewerRingIndex == null) return;
      setViewersOpen(false);
      const nextIdx = viewerStoryIndex + delta;
      if (nextIdx >= 0 && nextIdx < activeRing.stories.length) {
        setViewerStoryIndex(nextIdx);
        setStoryProgress(0);
        setReplyDraft("");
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
    },
    [activeRing, viewerRingIndex, viewerStoryIndex, rings.length, markViewed, openRing]
  );

  // Auto-advance story timer + keyboard Left/Right navigation
  useEffect(() => {
    if (!activeStory) return;
    const onKey = (e: KeyboardEvent) => {
      if (document.activeElement?.tagName === "INPUT") return;
      if (e.key === "ArrowRight") stepStory(1);
      else if (e.key === "ArrowLeft") stepStory(-1);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [activeStory, stepStory]);

  useEffect(() => {
    if (!activeStory || viewerPaused || viewersOpen || replyFocused || replyDraft.trim().length > 0) return;
    const interval = window.setInterval(() => {
      if (document.hidden) return;
      setStoryProgress((prev) => {
        const next = prev + 100 / (STORY_DURATION_MS / 100);
        if (next >= 100) {
          queueMicrotask(() => stepStory(1));
          return 0;
        }
        return next;
      });
    }, 100);
    return () => window.clearInterval(interval);
  }, [activeStory, viewerPaused, viewersOpen, replyFocused, replyDraft, stepStory]);

  if (!currentUserId) return null;

  const handlePhotoPick = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setUploading(true);
    try {
      const uploaded = await uploadFile(file, { kind: "photo" });
      setMediaUrl(uploaded.url);
    } catch (err) {
      toastBad((err as Error).message || t("Could not upload photo"));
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
        toastBad(data?.error || t("Could not publish story"));
        return;
      }
      toastOk("Story posted for 24 hours!");
      setCaption("");
      setMediaUrl(null);
      setPickedTrack(null);
      setComposerOpen(false);
      void qc.invalidateQueries({ queryKey: ["stories", currentUserId] });
    } catch {
      toastBad("Could not publish story");
    } finally {
      setSubmitting(false);
    }
  };

  const handleDeleteStory = async (storyId: string) => {
    try {
      await fetch(`/api/stories/${encodeURIComponent(storyId)}`, {
        method: "DELETE",
      });
      toastOk("Story deleted");
      setViewerRingIndex(null);
      void qc.invalidateQueries({ queryKey: ["stories", currentUserId] });
    } catch {}
  };

  const handleSendStoryReply = async () => {
    if (!activeStory || !activeRing || !replyDraft.trim() || sendingReply) return;
    setSendingReply(true);
    try {
      const chatRes = await fetch("/api/chats", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ userId: activeStory.userId }),
      });
      if (!chatRes.ok) {
        toastBad("Could not open DM for story reply");
        return;
      }
      const { id: dmChatId } = (await chatRes.json()) as { id: string };
      const storySummary =
        activeStory.caption?.slice(0, 60) ||
        activeStory.musicTrack?.title ||
        t("24h Story");
      const msgRes = await fetch("/api/messages", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          chatId: dmChatId,
          content: `> **${t("Replied to Story")}:** ${storySummary}\n\n${replyDraft.trim()}`,
        }),
      });
      if (!msgRes.ok) {
        toastBad("Could not send story reply");
        return;
      }
      toastOk("Reply sent to Direct Messages!");
      setReplyDraft("");
      void qc.invalidateQueries({ queryKey: ["chats"] });
    } finally {
      setSendingReply(false);
    }
  };

  return (
    <>
      {/* Compact Phone-First Story Tray */}
      <div
        className="flex items-center gap-2 overflow-x-auto px-3 pb-1.5 pt-0.5 sm:gap-2.5 sm:pb-2 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
        data-stories-bar=""
      >
        {/* Add Story Button */}
        <button
          type="button"
          onClick={() => setComposerOpen(true)}
          className="group flex shrink-0 flex-col items-center gap-0.5 sm:gap-1"
          data-add-story=""
        >
          <span className="relative flex h-11 w-11 items-center justify-center rounded-full border-2 border-dashed border-accent/60 bg-panel-2 p-0.5 transition group-hover:border-accent sm:h-12 sm:w-12">
            <Avatar
              label={currentUserLabel || "Me"}
              src={currentUserImage}
              size={36}
            />
            <span className="absolute -bottom-0.5 -end-0.5 flex h-4 w-4 items-center justify-center rounded-full bg-accent text-[11px] font-black text-white shadow sm:h-5 sm:w-5 sm:text-xs">
              +
            </span>
          </span>
          <span className="max-w-13 truncate text-[10px] font-semibold text-mist sm:max-w-14 sm:text-[10px]">
            {t("Your Story")}
          </span>
        </button>

        <button type="button" onClick={() => setArchiveOpen(true)} className="min-h-11 shrink-0 rounded-xl border border-line px-3 text-xs text-mist hover:bg-hover-2">{t("Archive")}</button>

        {/* Active Story Rings */}
        {rings.map((ring, idx) => {
          const label = ring.displayName || ring.username;
          return (
            <button
              key={ring.userId}
              type="button"
              onClick={() => openRing(idx)}
              className="flex shrink-0 flex-col items-center gap-0.5 sm:gap-1"
              data-story-ring={ring.username}
            >
              <span className="mc-story-ring block transition" data-seen={ring.hasUnseen ? "false" : "true"}>
                <span className="block">
                  <Avatar
                    label={label}
                    src={ring.image}
                    size={36}
                    decoration={ring.avatarDecoration}
                  />
                </span>
              </span>
              <span className="max-w-13 truncate text-[10px] font-semibold text-ink sm:max-w-14 sm:text-[10px]">
                {ring.userId === currentUserId ? t("My Story") : label}
              </span>
            </button>
          );
        })}
      </div>

      {archiveOpen && <Modal open onClose={() => setArchiveOpen(false)} label={t("Story archive")} abovePlayer>
        <div className="max-h-[85dvh] space-y-4 overflow-y-auto p-4">
          <div className="flex items-center justify-between"><h2 className="text-lg font-bold">{t("Story archive")}</h2><button type="button" onClick={() => setArchiveOpen(false)} className="min-h-11 px-3">{t("Close")}</button></div>
          <p className="text-sm text-mist">{t("Only you can see these stories. They are kept for 30 days.")}</p>
          {archiveQ.isPending ? <p role="status">{t("Loading…")}</p> : archiveQ.isError ? <p role="alert">{t("Could not load archive")}</p> : !archiveQ.data?.stories.length ? <p>{t("No stories yet")}</p> : <ul className="space-y-2">{archiveQ.data.stories.map((story) => <li key={story.id} className="flex items-center gap-3 rounded-xl border border-line p-3">
            {story.mediaUrl && (
              // eslint-disable-next-line @next/next/no-img-element -- signed, deployment-specific media URLs (blob stores) cannot be statically optimized by next/image.
              <img src={story.mediaUrl} alt="" loading="lazy" decoding="async" className="h-14 w-14 rounded-lg object-cover" />
            )}
            <div className="min-w-0 flex-1"><p className="truncate font-semibold">{story.caption || (story.kind === "music" ? t("Music story") : t("Photo story"))}</p><time className="text-xs text-mist" dateTime={story.createdAt}>{fmt.dateTime(story.createdAt)}</time></div>
            <button type="button" className="min-h-11 px-2 text-danger" onClick={async () => { const response = await fetch(`/api/stories/${encodeURIComponent(story.id)}`, { method: "DELETE" }); if (!response.ok) { toastBad("Could not delete story"); return; } void qc.invalidateQueries({ queryKey: ["story-archive", currentUserId] }); void qc.invalidateQueries({ queryKey: ["stories", currentUserId] }); }}>{t("Delete")}</button>
          </li>)}</ul>}
        </div>
      </Modal>}

      {/* Story Composer Modal */}
      {composerOpen && (
        <Modal
          open={composerOpen}
          onClose={() => setComposerOpen(false)}
          label={t("Post 24-Hour Story")}
          abovePlayer
          size="md"
        >
          <div className="max-h-[86dvh] space-y-3.5 overflow-y-auto p-4 sm:space-y-4 sm:p-5">
            <div className="flex items-center justify-between">
              <h3 className="inline-flex items-center gap-2 text-base font-extrabold text-ink">
                <SparklePrismIcon size={17} className="text-accent" />
                <span>{t("Post 24-Hour Story")}</span>
              </h3>
              <button
                type="button"
                onClick={() => setComposerOpen(false)}
                className="flex h-7 w-7 items-center justify-center rounded-full text-mist hover:bg-hover hover:text-ink"
                aria-label={t("Close")}>
                <CloseXIcon size={15} />
              </button>
            </div>

            <div className="flex gap-1.5">
              {(["text", "photo", "music"] as const).map((k) => (
                <button
                  key={k}
                  type="button"
                  onClick={() => setKind(k)}
                  className={`inline-flex flex-1 items-center justify-center gap-1.5 rounded-xl py-2 text-xs font-bold capitalize transition ${
                    kind === k
                      ? "bg-accent text-white"
                      : "border border-line bg-inset/40 text-mist hover:text-ink"
                  }`}
                >
                  {k === "text" ? (
                    <>
                      <PenComposeIcon size={13} />
                      <span>{t("Text")}</span>
                    </>
                  ) : k === "photo" ? (
                    <>
                      <CameraStoryIcon size={14} />
                      <span>{t("Photo")}</span>
                    </>
                  ) : (
                    <>
                      <MusicNoteIcon size={13} />
                      <span>{t("Music")}</span>
                    </>
                  )}
                </button>
              ))}
            </div>

            {/* Live Preview Card */}
            <div
              className="relative flex min-h-48 flex-col items-center justify-center overflow-hidden rounded-3xl p-4 text-center text-white shadow-lg sm:min-h-56 sm:p-5"
              style={{ background: bgGradient }}
            >
              {kind === "photo" && mediaUrl && (
                // eslint-disable-next-line @next/next/no-img-element
                <img
                  src={mediaUrl}
                  alt=""
                  className="max-h-48 rounded-2xl object-contain sm:max-h-56" loading="lazy" decoding="async" />
              )}
              {kind === "music" && pickedTrack && (
                <div className="flex items-center gap-3 rounded-2xl bg-black/45 p-3 text-start backdrop-blur-sm">
                  <Artwork track={pickedTrack} size={50} />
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
            <div className="flex flex-wrap items-center gap-2">
              {STORY_GRADIENTS.map((g) => (
                <button
                  key={g}
                  type="button"
                  onClick={() => setBgGradient(g)}
                  className={`h-7 w-7 rounded-full border-2 transition ${
                    bgGradient === g ? "scale-110 border-white" : "border-transparent"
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
                  className="flex w-full items-center justify-center gap-2 rounded-xl border border-line bg-inset/50 px-3 py-2 text-xs font-bold text-ink hover:bg-hover"
                >
                  <MusicNoteIcon size={14} className="text-accent" />
                  <span className="truncate">
                    {pickedTrack
                      ? `${pickedTrack.title} — ${pickedTrack.artist}`
                      : t("Choose Song from Library")}
                  </span>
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

      {/* Stories 2.0 Viewer Modal (Auto-advance + Hold-to-Pause + Edge Tap + Direct DM Reply) */}
      {activeRing && activeStory && (
        <Modal
          fullscreen
          open={Boolean(activeStory)}
          onClose={() => setViewerRingIndex(null)}
          label={t("Story Viewer")}
          abovePlayer
          size="md"
        >
          <div
            className="relative mx-auto flex h-[100dvh] w-full max-w-2xl flex-col justify-between overflow-hidden p-3.5 text-white select-none sm:p-4"
            style={{
              background: activeStory.bgGradient || STORY_GRADIENTS[0],
            }}
          >
            {/* Top Animated Progress Segments + Author */}
            <div className="relative z-10 space-y-2.5">
              <div className="flex gap-1">
                {activeRing.stories.map((s, idx) => {
                  const fill =
                    idx < viewerStoryIndex
                      ? 100
                      : idx === viewerStoryIndex
                        ? storyProgress
                        : 0;
                  return (
                    <span
                      key={s.id}
                      className="h-1 flex-1 overflow-hidden rounded-full bg-white/30"
                    >
                      <span
                        className="block h-full rounded-full bg-white transition-[width] duration-100"
                        style={{ width: `${fill}%` }}
                      />
                    </span>
                  );
                })}
              </div>

              <div className="flex items-center justify-between gap-2">
                <div className="flex min-w-0 items-center gap-2">
                  <Avatar
                    label={activeRing.displayName || activeRing.username}
                    src={activeRing.image}
                    size={32}
                    decoration={activeRing.avatarDecoration}
                  />
                  <div className="min-w-0">
                    <div className="truncate text-xs font-extrabold">
                      {activeRing.displayName || activeRing.username}
                    </div>
                    {activeStory.userId === currentUserId && (
                      <button type="button" onClick={() => setViewersOpen((open) => !open)} aria-expanded={viewersOpen} className="inline-flex min-h-11 items-center gap-1 text-xs text-white/85">
                        <EyeViewsIcon size={13} />
                        <span>{activeStory.viewCount} {t("views")}</span>
                      </button>
                    )}
                  </div>
                </div>

                <div className="flex shrink-0 items-center gap-1.5">
                  {activeStory.userId === currentUserId && (
                    <>
                      <button
                        type="button"
                        onClick={async () => {
                          try {
                            const meRes = await fetch("/api/me");
                            if (!meRes.ok) return;
                            const meData = (await meRes.json()) as {
                              profileStyle?: {
                                storyHighlights?: Array<{
                                  id: string;
                                  title: string;
                                  emoji?: string | null;
                                  mediaUrl?: string | null;
                                  caption?: string | null;
                                }>;
                              };
                            };
                            const existing = meData.profileStyle?.storyHighlights ?? [];
                            if (existing.length >= 8) {
                              toastBad("Maximum 8 highlights pinned");
                              return;
                            }
                            const nextStyle = {
                              ...(meData.profileStyle ?? {}),
                              storyHighlights: [
                                ...existing,
                                {
                                  id: `st_${activeStory.id.slice(0, 8)}`,
                                  title:
                                    activeStory.caption?.slice(0, 24) ||
                                    activeStory.musicTrack?.title?.slice(0, 24) ||
                                    "Story",
                                  emoji: activeStory.musicTrack ? "🎵" : "✨",
                                  mediaUrl:
                                    activeStory.mediaUrl ||
                                    activeStory.musicTrack?.artworkUrl ||
                                    null,
                                  caption: activeStory.caption || null,
                                },
                              ],
                            };
                            const saveRes = await fetch("/api/me", {
                              method: "PATCH",
                              headers: { "Content-Type": "application/json" },
                              body: JSON.stringify({ profileStyle: nextStyle }),
                            });
                            if (saveRes.ok) {
                              toastOk("Pinned permanently to Profile Highlights!");
                              void qc.invalidateQueries({ queryKey: ["me"] });
                              void qc.invalidateQueries({ queryKey: ["user-profile"] });
                            }
                          } catch {
                            toastBad("Couldn't pin highlight");
                          }
                        }}
                        className="inline-flex items-center gap-1 rounded-lg bg-amber-500/30 px-2 py-1 text-[11px] font-bold text-amber-200 hover:bg-amber-500/45"
                      >
                        <StarBadgeIcon size={12} />
                        <span className="hidden sm:inline">Pin Highlight</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => void handleDeleteStory(activeStory.id)}
                        className="rounded-lg bg-black/40 px-2 py-1 text-[11px] font-bold text-rose-300 hover:bg-black/60"
                      >
                        {t("Delete")}
                      </button>
                    </>
                  )}
                  <button
                    type="button"
                    onClick={() => setViewerRingIndex(null)}
                    className="flex h-7 w-7 items-center justify-center rounded-full bg-black/40 text-white hover:bg-black/60"
                    aria-label={t("Close")}>
                    <CloseXIcon size={14} />
                  </button>
                </div>
              </div>
            </div>

            {/* Edge-Tap Navigation Zones + Story Body */}
            <div
              onPointerDown={(e) => {
                if (!e.isPrimary) return;
                holdStarted.current = Date.now();
                gestureY.current = e.clientY;
                suppressStoryTap.current = false;
                setViewerPaused(true);
              }}
              onPointerUp={(e) => {
                const swipeUp = gestureY.current !== null && gestureY.current - e.clientY > 60;
                gestureY.current = null;
                if (swipeUp && activeStory.userId === currentUserId) { setViewersOpen(true); suppressStoryTap.current = true; }
                else if (holdStarted.current !== null) suppressStoryTap.current = Date.now() - holdStarted.current >= 350;
                holdStarted.current = null;
                setViewerPaused(false);
              }}
              onPointerCancel={() => { holdStarted.current = null; suppressStoryTap.current = true; setViewerPaused(false); }}
              onPointerLeave={() => { if (holdStarted.current !== null) { holdStarted.current = null; suppressStoryTap.current = true; setViewerPaused(false); } }}
              onClick={(e) => {
                if (suppressStoryTap.current) { suppressStoryTap.current = false; return; }
                const rect = e.currentTarget.getBoundingClientRect();
                const ratio = (e.clientX - rect.left) / Math.max(1, rect.width);
                if (ratio < 0.3) stepStory(-1);
                else if (ratio > 0.7) stepStory(1);
              }}
              role="presentation"
              onKeyDown={(e) => {
                // Arrow keys step stories — keyboard parity for edge-tap zones.
                if (e.key === "ArrowLeft") {
                  e.preventDefault();
                  stepStory(-1);
                } else if (e.key === "ArrowRight") {
                  e.preventDefault();
                  stepStory(1);
                }
              }}
              className="my-3 flex flex-1 cursor-pointer flex-col items-center justify-center gap-3 overflow-y-auto text-center touch-pan-x"
            >
              {activeStory.mediaUrl && (
                // eslint-disable-next-line @next/next/no-img-element
                <img
                  src={activeStory.mediaUrl}
                  alt=""
                  className="max-h-56 rounded-2xl object-contain shadow-xl sm:max-h-64" loading="lazy" decoding="async" />
              )}
              {activeStory.musicTrack && (
                <div className="flex max-w-full items-center gap-3 rounded-2xl bg-black/50 p-3 text-start backdrop-blur-sm">
                  <Artwork track={activeStory.musicTrack} size={48} />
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
                <p className="max-w-sm break-words px-2 text-base font-extrabold drop-shadow sm:text-lg">
                  {activeStory.caption}
                </p>
              )}
            </div>

            {viewersOpen && activeStory.userId === currentUserId && (
              <section className="relative z-20 max-h-48 overflow-y-auto rounded-xl bg-black/80 p-3" aria-label={t("Story viewers")}>
                <div className="flex items-center justify-between"><h3 className="font-semibold">{t("Story viewers")}</h3><button type="button" onClick={() => setViewersOpen(false)} className="min-h-11 px-2">{t("Close")}</button></div>
                {viewersQ.isPending ? <p role="status">{t("Loading…")}</p> : viewersQ.isError ? <p role="alert">{t("Could not load viewers")}</p> : viewersQ.data?.viewers.length ? <ul>{viewersQ.data.viewers.map((viewer) => <li key={viewer.id} className="flex items-center gap-2 py-2"><Avatar label={viewer.displayName || viewer.name || viewer.username} src={viewer.image} size={30} /><span className="min-w-0 flex-1 truncate">{viewer.displayName || viewer.name || viewer.username}</span><span>{viewer.reaction}</span></li>)}</ul> : <p>{t("No views yet")}</p>}
              </section>
            )}

            {/* Reactions + Direct Story Reply Input */}
            <div className="relative z-10 space-y-2">
              <div className="flex items-center justify-between gap-2">
                <button
                  type="button"
                  onClick={() => stepStory(-1)}
                  className="rounded-full bg-black/40 px-2.5 py-1 text-xs font-bold text-white hover:bg-black/60"
                >
                  ← {t("Prev")}
                </button>
                {activeStory.userId !== currentUserId && (
                  <div className="flex items-center gap-1 rounded-full bg-black/45 px-2 py-0.5 backdrop-blur-sm">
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
                  className="rounded-full bg-black/40 px-2.5 py-1 text-xs font-bold text-white hover:bg-black/60"
                >
                  {t("Next")} →
                </button>
              </div>

              {activeStory.userId !== currentUserId && (
                <div className="flex items-center gap-1.5 rounded-full bg-black/45 px-3 py-1.5 backdrop-blur-sm">
                  <input
                    value={replyDraft}
                    onFocus={() => setReplyFocused(true)}
                    onBlur={() => setReplyFocused(false)}
                    onChange={(e) => setReplyDraft(e.target.value.slice(0, 240))}
                    onKeyDown={(e) => {
                      if (e.key === "Enter" && replyDraft.trim()) {
                        e.preventDefault();
                        void handleSendStoryReply();
                      }
                    }}
                    placeholder={`${t("Reply to")} ${
                      activeRing.displayName || activeRing.username
                    }…`}
                    className="min-w-0 flex-1 bg-transparent text-xs text-white placeholder:text-white/65 focus:outline-none"
                  />
                  {replyDraft.trim() && (
                    <button
                      type="button"
                      disabled={sendingReply}
                      onClick={() => void handleSendStoryReply()}
                      className="inline-flex items-center gap-1 rounded-full bg-accent px-2.5 py-1 text-[11px] font-bold text-white"
                    >
                      <CommentBubbleIcon size={11} />
                      <span>{t("Send")}</span>
                    </button>
                  )}
                </div>
              )}
            </div>
          </div>
        </Modal>
      )}
    </>
  );
}
