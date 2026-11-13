"use client";

import React, { useEffect, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useT } from "@/lib/i18n";
import { Avatar } from "@/components/ui/Avatar";
import { subscribeRealtime } from "@/lib/realtime-client";
import type { VoiceParticipantSummary } from "@/lib/voice-rooms";
import {
  CameraStoryIcon,
  CloseXIcon,
  DeafenOffIcon,
  HeadphonesPartyIcon,
  MicMutedIcon,
  MicVocalIcon,
  ScreenShareIcon,
  SlidersFxIcon,
  SoundSfxIcon,
  SparklePrismIcon,
} from "@/components/ui/AppIcons";
import {
  SOUNDBOARD_PADS,
  acceptIncomingCall,
  checkChatForIncomingCall,
  declineIncomingCall,
  flipVoiceCamera,
  getVoiceCameraStream,
  getVoiceScreenStream,
  joinGroupVoiceRoom,
  leaveGroupVoiceRoom,
  refreshActiveVoiceRoster,
  sendVoiceFloatingReaction,
  sendVoiceSoundboardEffect,
  setPushToTalkPressed,
  startVoiceCamera,
  startVoiceScreenShare,
  stopVoiceCamera,
  stopVoiceScreenShare,
  toggleNoiseGate,
  togglePushToTalkMode,
  toggleVoiceDeafen,
  toggleVoiceDjMode,
  toggleVoiceMute,
  useVoiceRoomState,
} from "@/lib/voice-room-rtc";

const QUICK_VOICE_REACTIONS = ["🔥", "😂", "❤️", "👏", "🎉", "🤯"] as const;

function formatCallDuration(connectedAt: number | null, nowMs: number): string {
  if (!connectedAt) return "00:00";
  const sec = Math.max(0, Math.floor((nowMs - connectedAt) / 1000));
  const m = Math.floor(sec / 60);
  const s = sec % 60;
  return `${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
}

function LiveCameraTile({
  userId,
  label,
  isSelf,
  mirrored,
  speaking,
}: {
  userId: string;
  label: string;
  isSelf: boolean;
  mirrored: boolean;
  speaking: boolean;
}) {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const stream = getVoiceCameraStream(userId);

  useEffect(() => {
    const el = videoRef.current;
    if (!el) return;
    if (stream) {
      el.srcObject = stream;
      void el.play().catch(() => {});
    } else {
      el.srcObject = null;
    }
  }, [stream]);

  if (!stream) return null;

  return (
    <div
      className={`relative aspect-video overflow-hidden rounded-2xl border bg-black shadow-md transition ${
        speaking
          ? "border-emerald-400 ring-2 ring-emerald-400/60"
          : "border-white/15"
      }`}
    >
      <video
        ref={videoRef}
        autoPlay
        playsInline
        muted={isSelf}
        style={mirrored ? { transform: "scaleX(-1)" } : undefined}
        className="h-full w-full object-cover"
      />
      <div className="pointer-events-none absolute inset-x-2 bottom-1.5 flex items-center justify-between">
        <span className="max-w-[75%] truncate rounded-full bg-black/65 px-2 py-0.5 text-[10px] font-bold text-white backdrop-blur-sm">
          {label} {isSelf ? "(You)" : ""}
        </span>
        {speaking && (
          <span className="h-2 w-2 rounded-full bg-emerald-400 shadow-[0_0_8px_#34d399]" />
        )}
      </div>
    </div>
  );
}

/**
 * Global Incoming Call Banner — watches SSE chat events across all conversations
 * and surfaces a sleek accept/decline banner whenever a peer rings in 1:1 or group.
 */
export function IncomingCallBanner({
  currentUserId,
  onAcceptOpenChat,
}: {
  currentUserId: string | null;
  onAcceptOpenChat: (chatId: string) => void;
}) {
  const t = useT();
  const voice = useVoiceRoomState();

  useEffect(() => {
    if (!currentUserId) return;
    return subscribeRealtime((ev) => {
      if (ev.type === "chat" && ev.chatId) {
        void checkChatForIncomingCall(ev.chatId, currentUserId);
      }
    });
  }, [currentUserId]);

  if (!currentUserId || !voice.incomingCall) return null;
  const inc = voice.incomingCall;

  return (
    <div
      data-incoming-call=""
      className="fixed inset-x-3 top-3 z-[90] mx-auto flex max-w-md items-center justify-between gap-2.5 rounded-2xl border border-emerald-400/40 bg-panel/95 px-3.5 py-2.5 shadow-2xl backdrop-blur-2xl sm:inset-x-auto sm:end-5 sm:top-4 sm:w-[380px]"
    >
      <div className="flex min-w-0 items-center gap-2.5">
        <div className="relative shrink-0">
          <span className="absolute -inset-1 animate-ping rounded-full bg-emerald-400/35" />
          <Avatar label={inc.callerName} src={inc.callerImage} size={38} />
        </div>
        <div className="min-w-0">
          <div className="truncate text-sm font-extrabold text-ink">
            {inc.callerName}
          </div>
          <div className="text-[11px] font-semibold text-emerald-400">
            {inc.withVideo
              ? t("Incoming Video Call…")
              : t("Incoming Voice Call…")}
          </div>
        </div>
      </div>

      <div className="flex shrink-0 items-center gap-1.5">
        <button
          type="button"
          onClick={() => {
            void acceptIncomingCall(currentUserId, false).then((cid) => {
              if (cid) onAcceptOpenChat(cid);
            });
          }}
          className="flex h-9 items-center gap-1 rounded-xl bg-emerald-500 px-2.5 text-xs font-extrabold text-white shadow hover:bg-emerald-600"
          title={t("Accept audio")}
        >
          <MicVocalIcon size={14} />
          <span className="hidden xs:inline">{t("Accept")}</span>
        </button>
        {inc.withVideo && (
          <button
            type="button"
            onClick={() => {
              void acceptIncomingCall(currentUserId, true).then((cid) => {
                if (cid) onAcceptOpenChat(cid);
              });
            }}
            className="flex h-9 items-center gap-1 rounded-xl bg-accent px-2.5 text-xs font-extrabold text-white shadow hover:brightness-110"
            title={t("Accept with video")}
          >
            <CameraStoryIcon size={14} />
            <span>{t("Video")}</span>
          </button>
        )}
        <button
          type="button"
          onClick={() => void declineIncomingCall()}
          aria-label={t("Decline call")}
          className="flex h-9 w-9 items-center justify-center rounded-xl bg-danger text-white hover:opacity-90"
        >
          <CloseXIcon size={14} />
        </button>
      </div>
    </div>
  );
}

export function GroupVoiceLounge({
  chatId,
  groupName,
  isDirect = false,
  currentUserId,
  expanded,
  onClosePanel,
}: {
  chatId: string | null;
  groupName?: string | null;
  isDirect?: boolean;
  currentUserId: string | null;
  expanded: boolean;
  onClosePanel: () => void;
}) {
  const t = useT();
  const qc = useQueryClient();
  const voice = useVoiceRoomState();
  const [showSoundboard, setShowSoundboard] = useState(false);
  const [minimized, setMinimized] = useState(false);
  const [nowMs, setNowMs] = useState(() => Date.now());
  const screenVideoRef = useRef<HTMLVideoElement | null>(null);

  const isConnectedHere =
    !!chatId && voice.activeChatId === chatId && voice.status === "connected";
  const isJoiningHere =
    !!chatId && voice.activeChatId === chatId && voice.status === "joining";
  const isConnectedElsewhere =
    !!voice.activeChatId &&
    voice.activeChatId !== chatId &&
    voice.status === "connected";

  useEffect(() => {
    if (!isConnectedHere && !isConnectedElsewhere) return;
    const id = setInterval(() => setNowMs(Date.now()), 1000);
    return () => clearInterval(id);
  }, [isConnectedHere, isConnectedElsewhere]);

  const { data: roomPreview } = useQuery({
    queryKey: ["group-voice-preview", chatId],
    enabled: !!chatId && (expanded || isConnectedHere),
    refetchInterval: expanded && !isConnectedHere ? 20_000 : false,
    queryFn: async () => {
      const res = await fetch(`/api/groups/${encodeURIComponent(chatId!)}/voice`, {
        cache: "no-store",
      });
      if (!res.ok) return { participants: [] as VoiceParticipantSummary[] };
      return (await res.json()) as { participants: VoiceParticipantSummary[] };
    },
  });

  useEffect(() => {
    const targetId = voice.activeChatId ?? chatId;
    if (!targetId) return;
    return subscribeRealtime((ev) => {
      if (ev.chatId === targetId && ev.type === "chat") {
        if (voice.activeChatId === targetId) {
          void refreshActiveVoiceRoster();
        } else {
          void qc.invalidateQueries({ queryKey: ["group-voice-preview", targetId] });
        }
      }
    });
  }, [chatId, voice.activeChatId, qc]);

  useEffect(() => {
    if (!isConnectedHere || !voice.pushToTalk) return;
    const isEditable = (el: EventTarget | null) => {
      if (!(el instanceof HTMLElement)) return false;
      const tag = el.tagName;
      return tag === "INPUT" || tag === "TEXTAREA" || el.isContentEditable;
    };
    const onDown = (e: KeyboardEvent) => {
      if (e.code === "Space" && !isEditable(e.target)) {
        e.preventDefault();
        setPushToTalkPressed(true);
      }
    };
    const onUp = (e: KeyboardEvent) => {
      if (e.code === "Space") setPushToTalkPressed(false);
    };
    window.addEventListener("keydown", onDown);
    window.addEventListener("keyup", onUp);
    return () => {
      window.removeEventListener("keydown", onDown);
      window.removeEventListener("keyup", onUp);
      setPushToTalkPressed(false);
    };
  }, [isConnectedHere, voice.pushToTalk]);

  const screenStream = getVoiceScreenStream(voice.activeScreenUserId);
  useEffect(() => {
    const el = screenVideoRef.current;
    if (!el) return;
    if (screenStream) {
      el.srcObject = screenStream;
      void el.play().catch(() => {});
    } else {
      el.srcObject = null;
    }
  }, [screenStream, voice.activeScreenUserId]);

  if ((isConnectedElsewhere && !expanded) || (isConnectedHere && minimized)) {
    return (
      <div
        className="flex items-center justify-between gap-2 border-b border-emerald-500/30 bg-emerald-950/55 px-3 py-1.5 text-xs"
        data-voice-lounge-bar=""
      >
        <button
          type="button"
          onClick={() => setMinimized(false)}
          className="flex min-w-0 items-center gap-2 text-start"
        >
          <span className="h-2 w-2 shrink-0 animate-pulse rounded-full bg-emerald-400" />
          <span className="truncate font-bold text-emerald-300">
            {isDirect ? t("In Call") : t("Voice Connected")} ·{" "}
            {formatCallDuration(voice.connectedAt, nowMs)}
          </span>
        </button>
        <div className="flex shrink-0 items-center gap-1">
          {isConnectedHere && (
            <button
              type="button"
              onClick={() => setMinimized(false)}
              className="rounded-lg bg-white/10 px-2 py-1 text-[11px] font-semibold text-white"
            >
              {t("Expand")}
            </button>
          )}
          <button
            type="button"
            onClick={toggleVoiceMute}
            className={`rounded-lg px-2 py-1 text-[11px] font-semibold ${
              voice.muted ? "bg-rose-500/25 text-rose-200" : "bg-white/10 text-white"
            }`}
          >
            {voice.muted ? t("Unmute") : t("Mute")}
          </button>
          <button
            type="button"
            onClick={() => void leaveGroupVoiceRoom()}
            className="rounded-lg bg-rose-500/30 px-2 py-1 text-[11px] font-bold text-rose-100 hover:bg-rose-500/45"
          >
            {t("End")}
          </button>
        </div>
      </div>
    );
  }

  if (!chatId || (!expanded && !isConnectedHere && !isJoiningHere)) return null;

  const roster = isConnectedHere
    ? voice.participants
    : roomPreview?.participants ?? [];
  const natBlockedCount = Object.values(voice.peerStatuses).filter(
    (s) => s === "nat_blocked"
  ).length;
  const screenPresenter = roster.find((p) => p.userId === voice.activeScreenUserId);
  const peerCount = roster.filter((p) => p.userId !== currentUserId).length;

  const canScreenShare =
    typeof navigator !== "undefined" &&
    typeof navigator.mediaDevices?.getDisplayMedia === "function";

  return (
    <div
      className="relative border-b border-line bg-panel-2/95 px-2.5 py-2 backdrop-blur-xl sm:px-3.5 sm:py-3"
      data-voice-lounge=""
    >
      {/* Floating Spatial Reactions */}
      {voice.reactions.length > 0 && (
        <div className="pointer-events-none absolute end-3 top-2 z-20 flex items-center gap-1">
          {voice.reactions.slice(-5).map((r) => (
            <span
              key={r.id}
              className="animate-bounce rounded-full border border-line bg-panel/90 px-2 py-0.5 text-sm shadow-lg"
            >
              {r.emoji}
            </span>
          ))}
        </div>
      )}

      {/* Top Row: Title + Timer + Compact Controls */}
      <div className="flex flex-wrap items-center justify-between gap-1.5">
        <div className="flex min-w-0 flex-wrap items-center gap-1.5">
          <span
            className={`h-2.5 w-2.5 shrink-0 rounded-full ${
              isConnectedHere ? "animate-pulse bg-emerald-400" : "bg-fog"
            }`}
          />
          <span className="inline-flex min-w-0 items-center gap-1.5 text-xs font-extrabold uppercase tracking-wider text-ink">
            <MicVocalIcon size={14} className="shrink-0 text-emerald-400" />
            <span className="truncate">
              {isDirect
                ? isConnectedHere && peerCount === 0
                  ? `${t("Calling")} ${groupName ?? ""}…`
                  : `${groupName ?? t("Direct Call")}`
                : `${groupName ? `${groupName} · ` : ""}${t("Voice Lounge")}`}
            </span>
          </span>
          <span className="rounded-full border border-emerald-500/30 bg-emerald-500/10 px-2 py-0.5 text-[10px] font-bold text-emerald-400">
            P2P 2.0
          </span>
          {isConnectedHere && (
            <span className="rounded-full bg-white/10 px-2 py-0.5 font-mono text-[10px] font-bold tabular-nums text-ink">
              {formatCallDuration(voice.connectedAt, nowMs)}
            </span>
          )}
          {voice.djMode && (
            <span className="inline-flex items-center gap-1 rounded-full border border-fuchsia-500/40 bg-fuchsia-500/15 px-2 py-0.5 text-[10px] font-bold text-fuchsia-300">
              <HeadphonesPartyIcon size={11} />
              <span>{t("DJ Auto-Duck")}</span>
            </span>
          )}
        </div>

        <div className="flex max-w-full flex-wrap items-center gap-1">
          {isConnectedHere ? (
            <>
              <button
                type="button"
                onClick={toggleVoiceMute}
                className={`inline-flex items-center gap-1 rounded-xl px-2 py-1.5 text-xs font-bold transition sm:px-2.5 ${
                  voice.muted
                    ? "bg-rose-500/20 text-rose-300"
                    : "border border-line bg-panel text-ink hover:bg-hover"
                }`}
              >
                {voice.muted ? <MicMutedIcon size={13} /> : <MicVocalIcon size={13} />}
                <span className="hidden sm:inline">
                  {voice.muted ? t("Muted") : t("Mute")}
                </span>
              </button>

              {/* Live Camera Video Toggle */}
              <button
                type="button"
                onClick={() =>
                  voice.cameraEnabled
                    ? void stopVoiceCamera()
                    : void startVoiceCamera()
                }
                className={`inline-flex items-center gap-1 rounded-xl px-2 py-1.5 text-xs font-bold transition sm:px-2.5 ${
                  voice.cameraEnabled
                    ? "bg-accent/25 text-accent ring-1 ring-accent/50"
                    : "border border-line bg-panel text-ink hover:bg-hover"
                }`}
                title={voice.cameraEnabled ? t("Turn off camera") : t("Turn on camera")}
              >
                <CameraStoryIcon size={13} />
                <span className="hidden sm:inline">
                  {voice.cameraEnabled ? t("Cam On") : t("Video")}
                </span>
              </button>

              {voice.cameraEnabled && (
                <button
                  type="button"
                  onClick={() => void flipVoiceCamera()}
                  className="rounded-xl border border-line bg-panel px-2 py-1.5 text-[11px] font-bold text-mist hover:text-ink"
                  title={t("Flip camera")}
                >
                  ↻
                </button>
              )}

              <button
                type="button"
                onClick={toggleVoiceDeafen}
                className={`inline-flex items-center gap-1 rounded-xl px-2 py-1.5 text-xs font-bold transition sm:px-2.5 ${
                  voice.deafened
                    ? "bg-amber-500/20 text-amber-300"
                    : "border border-line bg-panel text-ink hover:bg-hover"
                }`}
              >
                {voice.deafened ? <DeafenOffIcon size={13} /> : <HeadphonesPartyIcon size={13} />}
                <span className="hidden md:inline">
                  {voice.deafened ? t("Deafened") : t("Deafen")}
                </span>
              </button>

              {(canScreenShare || voice.screenSharing) && (
                <button
                  type="button"
                  onClick={() =>
                    voice.screenSharing
                      ? void stopVoiceScreenShare()
                      : void startVoiceScreenShare()
                  }
                  className={`inline-flex items-center gap-1 rounded-xl px-2 py-1.5 text-xs font-bold transition sm:px-2.5 ${
                    voice.screenSharing
                      ? "bg-sky-500/25 text-sky-300 ring-1 ring-sky-400/50"
                      : "border border-line bg-panel text-ink hover:bg-hover"
                  }`}
                >
                  <ScreenShareIcon size={13} />
                  <span className="hidden md:inline">
                    {voice.screenSharing ? t("Stop Share") : t("Share Screen")}
                  </span>
                </button>
              )}

              {!isDirect && (
                <>
                  <button
                    type="button"
                    onClick={toggleVoiceDjMode}
                    className={`hidden items-center gap-1 rounded-xl px-2.5 py-1.5 text-xs font-bold transition sm:inline-flex ${
                      voice.djMode
                        ? "bg-fuchsia-500/25 text-fuchsia-300 ring-1 ring-fuchsia-400/50"
                        : "border border-line bg-panel text-ink hover:bg-hover"
                    }`}
                  >
                    <SlidersFxIcon size={13} />
                    <span className="hidden lg:inline">{t("DJ Mode")}</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => setShowSoundboard((v) => !v)}
                    className={`inline-flex items-center gap-1 rounded-xl px-2 py-1.5 text-xs font-bold transition sm:px-2.5 ${
                      showSoundboard
                        ? "bg-brand/20 text-brand"
                        : "border border-line bg-panel text-ink hover:bg-hover"
                    }`}
                  >
                    <SoundSfxIcon size={13} />
                    <span className="hidden lg:inline">{t("SFX")}</span>
                  </button>
                  <button
                    type="button"
                    onClick={togglePushToTalkMode}
                    className={`hidden rounded-xl px-2 py-1.5 text-xs font-bold transition md:inline-flex ${
                      voice.pushToTalk
                        ? "bg-indigo-500/25 text-indigo-300"
                        : "border border-line bg-panel text-mist hover:text-ink"
                    }`}
                  >
                    {voice.pushToTalk ? t("PTT (Space)") : t("PTT")}
                  </button>
                  <button
                    type="button"
                    onClick={toggleNoiseGate}
                    className={`hidden items-center gap-1 rounded-xl px-2 py-1.5 text-[11px] font-bold transition md:inline-flex ${
                      voice.noiseGate
                        ? "border border-emerald-500/30 bg-emerald-500/10 text-emerald-300"
                        : "border border-line bg-panel text-fog"
                    }`}
                  >
                    <SparklePrismIcon size={12} />
                    <span>{t("Gate")}</span>
                  </button>
                </>
              )}

              <button
                type="button"
                onClick={() => setMinimized(true)}
                className="rounded-xl border border-line bg-panel px-2 py-1.5 text-[11px] font-bold text-mist hover:text-ink"
                title={t("Minimize bar")}
              >
                —
              </button>

              <button
                type="button"
                onClick={() => void leaveGroupVoiceRoom()}
                className="rounded-xl bg-danger px-2.5 py-1.5 text-xs font-bold text-white hover:opacity-90 sm:px-3"
              >
                {isDirect ? t("End") : t("Disconnect")}
              </button>
            </>
          ) : (
            <>
              {currentUserId && (
                <>
                  <button
                    type="button"
                    disabled={voice.status === "joining"}
                    onClick={() =>
                      void joinGroupVoiceRoom(chatId, currentUserId, { withVideo: false })
                    }
                    className="inline-flex items-center gap-1.5 rounded-xl bg-emerald-500 px-3 py-1.5 text-xs font-bold text-white shadow hover:bg-emerald-600 disabled:opacity-50"
                  >
                    <MicVocalIcon size={13} />
                    <span>
                      {voice.status === "joining"
                        ? t("Connecting…")
                        : isDirect
                          ? t("Voice Call")
                          : t("Join Voice Lounge")}
                    </span>
                  </button>
                  <button
                    type="button"
                    disabled={voice.status === "joining"}
                    onClick={() =>
                      void joinGroupVoiceRoom(chatId, currentUserId, { withVideo: true })
                    }
                    className="inline-flex items-center gap-1.5 rounded-xl bg-accent px-3 py-1.5 text-xs font-bold text-white shadow hover:brightness-110 disabled:opacity-50"
                  >
                    <CameraStoryIcon size={13} />
                    <span>{t("Video")}</span>
                  </button>
                </>
              )}
              <button
                type="button"
                onClick={onClosePanel}
                aria-label={t("Close")}
                className="flex h-7 w-7 items-center justify-center rounded-lg text-mist hover:bg-hover hover:text-ink"
              >
                <CloseXIcon size={13} />
              </button>
            </>
          )}
        </div>
      </div>

      {/* Hold-to-Talk mobile/desktop button when PTT is active */}
      {isConnectedHere && voice.pushToTalk && (
        <div className="mt-2 flex items-center gap-2">
          <button
            type="button"
            onPointerDown={(e) => {
              e.currentTarget.setPointerCapture?.(e.pointerId);
              setPushToTalkPressed(true);
            }}
            onPointerUp={(e) => {
              e.currentTarget.releasePointerCapture?.(e.pointerId);
              setPushToTalkPressed(false);
            }}
            onPointerCancel={() => setPushToTalkPressed(false)}
            onPointerLeave={() => setPushToTalkPressed(false)}
            className={`touch-none select-none rounded-xl px-4 py-1.5 text-xs font-extrabold transition ${
              voice.pttHolding
                ? "bg-emerald-500 text-white shadow-lg"
                : "border border-indigo-400/40 bg-indigo-500/15 text-indigo-200"
            }`}
          >
            {voice.pttHolding
              ? t("Transmitting…")
              : t("Hold Space or Press Here to Talk")}
          </button>
        </div>
      )}

      {/* Soundboard + Floating Emoji Reactions Drawer */}
      {isConnectedHere && showSoundboard && (
        <div className="mt-2 flex flex-wrap items-center justify-between gap-2 rounded-2xl border border-line bg-panel/80 p-2">
          <div className="flex flex-wrap items-center gap-1">
            {SOUNDBOARD_PADS.map((pad) => (
              <button
                key={pad.id}
                type="button"
                onClick={() => sendVoiceSoundboardEffect(pad.id)}
                className="flex items-center gap-1 rounded-xl border border-line bg-panel-2 px-2 py-1 text-[11px] font-bold text-ink transition hover:border-brand/50 hover:bg-hover active:scale-95"
              >
                <span>{pad.emoji}</span>
                <span>{t(pad.label)}</span>
              </button>
            ))}
          </div>
          <div className="flex items-center gap-1">
            {QUICK_VOICE_REACTIONS.map((em) => (
              <button
                key={em}
                type="button"
                onClick={() => sendVoiceFloatingReaction(em)}
                className="rounded-lg px-1.5 py-1 text-sm transition hover:bg-hover active:scale-110"
              >
                {em}
              </button>
            ))}
          </div>
        </div>
      )}

      {/* Live P2P Camera Video Grid (1:1 or Multi-Peer) */}
      {isConnectedHere && voice.cameraUserIds.length > 0 && (
        <div
          className={`mt-2.5 grid gap-2 ${
            voice.cameraUserIds.length === 1
              ? "max-w-sm grid-cols-1"
              : "grid-cols-2 sm:grid-cols-3"
          }`}
        >
          {voice.cameraUserIds.map((uid) => {
            const p = roster.find((x) => x.userId === uid);
            const label = p
              ? p.displayName || p.name || p.username
              : uid === currentUserId
                ? t("You")
                : t("Participant");
            const isSelf = uid === currentUserId;
            return (
              <LiveCameraTile
                key={uid}
                userId={uid}
                label={label}
                isSelf={isSelf}
                mirrored={isSelf && voice.cameraFacing === "user"}
                speaking={voice.speakingIds.includes(uid)}
              />
            );
          })}
        </div>
      )}

      {/* P2P Live Screen / Tab Stage */}
      {isConnectedHere && screenStream && (
        <div className="mt-2.5 overflow-hidden rounded-2xl border border-sky-500/30 bg-black/90">
          <div className="flex items-center justify-between border-b border-white/10 px-3 py-1.5 text-[11px] font-bold text-sky-300">
            <span className="inline-flex items-center gap-1.5 truncate">
              <ScreenShareIcon size={13} />
              <span className="truncate">
                {screenPresenter
                  ? `${screenPresenter.displayName || screenPresenter.name || screenPresenter.username} · ${t("Live Screen")}`
                  : t("Live Screen Share")}
              </span>
            </span>
            <div className="flex shrink-0 items-center gap-1.5">
              <button
                type="button"
                onClick={() => {
                  const v = screenVideoRef.current as (HTMLVideoElement & {
                    webkitEnterFullscreen?: () => void;
                  }) | null;
                  if (v?.requestFullscreen) {
                    void v.requestFullscreen().catch(() => {});
                  } else if (v?.webkitEnterFullscreen) {
                    v.webkitEnterFullscreen();
                  }
                }}
                className="rounded bg-white/10 px-1.5 py-0.5 text-[10px] font-bold text-white hover:bg-white/20"
              >
                {t("Fullscreen")}
              </button>
              <span className="rounded bg-rose-500/80 px-1.5 py-0.5 text-[10px] font-extrabold text-white">
                LIVE
              </span>
            </div>
          </div>
          <video
            ref={screenVideoRef}
            autoPlay
            playsInline
            muted={voice.activeScreenUserId === currentUserId}
            className="max-h-52 w-full object-contain sm:max-h-64"
          />
        </div>
      )}

      {voice.error && (
        <p className="mt-2 text-xs font-semibold text-danger">{voice.error}</p>
      )}

      {natBlockedCount > 0 && (
        <p className="mt-2 rounded-lg border border-amber-500/30 bg-amber-500/10 px-2.5 py-1.5 text-[11px] text-amber-300">
          {t(
            "Strict symmetric NAT/firewall prevented direct P2P media with one or more peers on this network."
          )}
        </p>
      )}

      {/* Participant Avatars with Discord Green Speaking Rings & DJ / Screen badges */}
      <div className="mt-2 flex flex-wrap items-center gap-2 sm:mt-2.5 sm:gap-3">
        {roster.length === 0 ? (
          <p className="text-xs text-fog">
            {isDirect
              ? t("Ready for a private P2P voice or video call.")
              : t("No one is in the voice lounge right now — hop in and friends can drop in!")}
          </p>
        ) : (
          roster.map((p) => {
            const label = p.displayName || p.name || p.username;
            const speaking = voice.speakingIds.includes(p.userId);
            const peerLink =
              p.userId === currentUserId ? "connected" : voice.peerStatuses[p.userId];
            return (
              <div
                key={p.userId}
                className="flex items-center gap-2 rounded-2xl border border-line bg-panel px-2 py-1 sm:px-2.5 sm:py-1.5"
              >
                <div
                  className={`rounded-full p-0.5 transition ${
                    speaking
                      ? "ring-2 ring-emerald-400 shadow-[0_0_12px_rgba(52,211,153,0.75)]"
                      : ""
                  }`}
                >
                  <Avatar
                    label={label}
                    src={p.image}
                    size={28}
                    decoration={p.avatarDecoration}
                  />
                </div>
                <div className="min-w-0">
                  <div className="flex items-center gap-1">
                    <span className="max-w-24 truncate text-xs font-bold text-ink sm:max-w-28">
                      {label}
                    </span>
                    {p.screenSharing && (
                      <span className="rounded bg-sky-500/20 px-1 text-[9px] font-extrabold text-sky-300">
                        LIVE
                      </span>
                    )}
                    {p.djMode && (
                      <span className="rounded bg-fuchsia-500/20 px-1 text-[9px] font-extrabold text-fuchsia-300">
                        DJ
                      </span>
                    )}
                  </div>
                  <div className="text-[10px] text-fog">
                    {p.deafened
                      ? t("Deafened")
                      : p.muted
                        ? t("Muted")
                        : speaking
                          ? t("Speaking")
                          : peerLink === "connecting"
                            ? t("Connecting…")
                            : peerLink === "nat_blocked"
                              ? t("NAT blocked")
                              : t("Connected")}
                  </div>
                </div>
              </div>
            );
          })
        )}
      </div>
    </div>
  );
}
