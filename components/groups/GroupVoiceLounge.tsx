"use client";

import React, { useEffect, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useT } from "@/lib/i18n";
import { Avatar } from "@/components/ui/Avatar";
import { subscribeRealtime } from "@/lib/realtime-client";
import type { VoiceParticipantSummary } from "@/lib/voice-rooms";
import {
  SOUNDBOARD_PADS,
  getVoiceScreenStream,
  joinGroupVoiceRoom,
  leaveGroupVoiceRoom,
  refreshActiveVoiceRoster,
  sendVoiceFloatingReaction,
  sendVoiceSoundboardEffect,
  setPushToTalkPressed,
  startVoiceScreenShare,
  stopVoiceScreenShare,
  toggleNoiseGate,
  togglePushToTalkMode,
  toggleVoiceDeafen,
  toggleVoiceDjMode,
  toggleVoiceMute,
  useVoiceRoomState,
} from "@/lib/voice-room-rtc";

const QUICK_VOICE_REACTIONS = ["🔥", "😂", "❤️", "👏", "🎉", "🤯"] as const;

export function GroupVoiceLounge({
  chatId,
  groupName,
  currentUserId,
  expanded,
  onClosePanel,
}: {
  chatId: string | null;
  groupName?: string | null;
  currentUserId: string | null;
  expanded: boolean;
  onClosePanel: () => void;
}) {
  const t = useT();
  const qc = useQueryClient();
  const voice = useVoiceRoomState();
  const [showSoundboard, setShowSoundboard] = useState(false);
  const screenVideoRef = useRef<HTMLVideoElement | null>(null);

  const isConnectedHere =
    !!chatId && voice.activeChatId === chatId && voice.status === "connected";
  const isConnectedElsewhere =
    !!voice.activeChatId &&
    voice.activeChatId !== chatId &&
    voice.status === "connected";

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

  // Wake up WebRTC signaling & roster immediately on SSE chat event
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

  // Space-bar Push-to-Talk listener when not typing in an input/textarea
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

  // Bind active P2P screen-share video stream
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

  if (isConnectedElsewhere && !expanded) {
    return (
      <div
        className="flex items-center justify-between gap-3 border-b border-emerald-500/30 bg-emerald-950/50 px-3.5 py-2 text-xs"
        data-voice-lounge-bar=""
      >
        <div className="flex min-w-0 items-center gap-2">
          <span className="h-2.5 w-2.5 animate-pulse rounded-full bg-emerald-400" />
          <span className="truncate font-bold text-emerald-300">
            {t("Voice Connected")} · {voice.participants.length} {t("in lounge")}
          </span>
        </div>
        <div className="flex items-center gap-1.5">
          <button
            type="button"
            onClick={toggleVoiceMute}
            className={`rounded-lg px-2.5 py-1 font-semibold ${
              voice.muted ? "bg-rose-500/20 text-rose-300" : "bg-white/10 text-white"
            }`}
          >
            {voice.muted ? t("Unmute") : t("Mute")}
          </button>
          <button
            type="button"
            onClick={() => void leaveGroupVoiceRoom()}
            className="rounded-lg bg-rose-500/25 px-2.5 py-1 font-bold text-rose-200 hover:bg-rose-500/40"
          >
            {t("Disconnect")}
          </button>
        </div>
      </div>
    );
  }

  if (!chatId || (!expanded && !isConnectedHere)) return null;

  const roster = isConnectedHere
    ? voice.participants
    : roomPreview?.participants ?? [];
  const natBlockedCount = Object.values(voice.peerStatuses).filter(
    (s) => s === "nat_blocked"
  ).length;
  const screenPresenter = roster.find((p) => p.userId === voice.activeScreenUserId);

  const canScreenShare =
    typeof navigator !== "undefined" &&
    typeof navigator.mediaDevices?.getDisplayMedia === "function";

  return (
    <div
      className="relative border-b border-line bg-panel-2/90 px-3.5 py-3 backdrop-blur-xl"
      data-voice-lounge=""
    >
      {/* Floating Spatial Reactions */}
      {voice.reactions.length > 0 && (
        <div className="pointer-events-none absolute end-4 top-2 z-20 flex items-center gap-1.5">
          {voice.reactions.slice(-5).map((r) => (
            <span
              key={r.id}
              className="animate-bounce rounded-full border border-line bg-panel/90 px-2 py-0.5 text-base shadow-lg"
            >
              {r.emoji}
            </span>
          ))}
        </div>
      )}

      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2">
          <span
            className={`h-2.5 w-2.5 rounded-full ${
              isConnectedHere ? "animate-pulse bg-emerald-400" : "bg-fog"
            }`}
          />
          <span className="text-xs font-extrabold uppercase tracking-wider text-ink">
            🎙 {groupName ? `${groupName} · ` : ""}
            {t("Voice Lounge")}
          </span>
          <span className="rounded-full border border-emerald-500/30 bg-emerald-500/10 px-2 py-0.5 text-[10px] font-bold text-emerald-400">
            P2P 2.0
          </span>
          {voice.djMode && (
            <span className="rounded-full border border-fuchsia-500/40 bg-fuchsia-500/15 px-2 py-0.5 text-[10px] font-bold text-fuchsia-300">
              🎧 {t("DJ Auto-Duck")}
            </span>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          {isConnectedHere ? (
            <>
              <button
                type="button"
                onClick={toggleVoiceMute}
                className={`rounded-xl px-2.5 py-1.5 text-xs font-bold transition ${
                  voice.muted
                    ? "bg-rose-500/20 text-rose-300"
                    : "border border-line bg-panel text-ink hover:bg-hover"
                }`}
              >
                {voice.muted ? `🔇 ${t("Muted")}` : `🎙 ${t("Mute")}`}
              </button>
              <button
                type="button"
                onClick={toggleVoiceDeafen}
                className={`rounded-xl px-2.5 py-1.5 text-xs font-bold transition ${
                  voice.deafened
                    ? "bg-amber-500/20 text-amber-300"
                    : "border border-line bg-panel text-ink hover:bg-hover"
                }`}
              >
                {voice.deafened ? `🔕 ${t("Deafened")}` : `🎧 ${t("Deafen")}`}
              </button>
              {(canScreenShare || voice.screenSharing) && (
                <button
                  type="button"
                  onClick={() =>
                    voice.screenSharing
                      ? void stopVoiceScreenShare()
                      : void startVoiceScreenShare()
                  }
                  className={`rounded-xl px-2.5 py-1.5 text-xs font-bold transition ${
                    voice.screenSharing
                      ? "bg-sky-500/25 text-sky-300 ring-1 ring-sky-400/50"
                      : "border border-line bg-panel text-ink hover:bg-hover"
                  }`}
                >
                  🖥 {voice.screenSharing ? t("Stop Share") : t("Share Screen")}
                </button>
              )}
              <button
                type="button"
                onClick={toggleVoiceDjMode}
                className={`rounded-xl px-2.5 py-1.5 text-xs font-bold transition ${
                  voice.djMode
                    ? "bg-fuchsia-500/25 text-fuchsia-300 ring-1 ring-fuchsia-400/50"
                    : "border border-line bg-panel text-ink hover:bg-hover"
                }`}
                title={t("DJ Mode: ducks background music automatically when someone speaks")}
              >
                🎛 {t("DJ Mode")}
              </button>
              <button
                type="button"
                onClick={() => setShowSoundboard((v) => !v)}
                className={`rounded-xl px-2.5 py-1.5 text-xs font-bold transition ${
                  showSoundboard
                    ? "bg-brand/20 text-brand"
                    : "border border-line bg-panel text-ink hover:bg-hover"
                }`}
              >
                🔊 {t("SFX")}
              </button>
              <button
                type="button"
                onClick={togglePushToTalkMode}
                className={`rounded-xl px-2.5 py-1.5 text-xs font-bold transition ${
                  voice.pushToTalk
                    ? "bg-indigo-500/25 text-indigo-300"
                    : "border border-line bg-panel text-mist hover:text-ink"
                }`}
              >
                ⌨️ {voice.pushToTalk ? t("PTT (Space)") : t("PTT")}
              </button>
              <button
                type="button"
                onClick={toggleNoiseGate}
                className={`rounded-xl px-2 py-1.5 text-[11px] font-bold transition ${
                  voice.noiseGate
                    ? "border border-emerald-500/30 bg-emerald-500/10 text-emerald-300"
                    : "border border-line bg-panel text-fog"
                }`}
                title={t("Studio Noise Gate & Voice Compressor")}
              >
                ✨ {t("Gate")}
              </button>
              <button
                type="button"
                onClick={() => void leaveGroupVoiceRoom()}
                className="rounded-xl bg-danger px-3 py-1.5 text-xs font-bold text-white hover:opacity-90"
              >
                {t("Disconnect")}
              </button>
            </>
          ) : (
            <>
              {currentUserId && (
                <button
                  type="button"
                  disabled={voice.status === "joining"}
                  onClick={() => void joinGroupVoiceRoom(chatId, currentUserId)}
                  className="rounded-xl bg-emerald-500 px-3.5 py-1.5 text-xs font-bold text-white shadow hover:bg-emerald-600 disabled:opacity-50"
                >
                  {voice.status === "joining"
                    ? t("Connecting…")
                    : t("Join Voice Lounge")}
                </button>
              )}
              <button
                type="button"
                onClick={onClosePanel}
                className="rounded-lg px-2 py-1 text-xs text-mist hover:text-ink"
              >
                ✕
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
              ? `🎙 ${t("Transmitting…")}`
              : t("Hold Space or Press Here to Talk")}
          </button>
        </div>
      )}

      {/* Soundboard + Floating Emoji Reactions Drawer */}
      {isConnectedHere && showSoundboard && (
        <div className="mt-2.5 flex flex-wrap items-center justify-between gap-2 rounded-2xl border border-line bg-panel/80 p-2.5">
          <div className="flex flex-wrap items-center gap-1.5">
            {SOUNDBOARD_PADS.map((pad) => (
              <button
                key={pad.id}
                type="button"
                onClick={() => sendVoiceSoundboardEffect(pad.id)}
                className="flex items-center gap-1 rounded-xl border border-line bg-panel-2 px-2.5 py-1 text-[11px] font-bold text-ink transition hover:border-brand/50 hover:bg-hover active:scale-95"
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

      {/* P2P Live Screen / Tab Stage */}
      {isConnectedHere && screenStream && (
        <div className="mt-3 overflow-hidden rounded-2xl border border-sky-500/30 bg-black/90">
          <div className="flex items-center justify-between border-b border-white/10 px-3 py-1.5 text-[11px] font-bold text-sky-300">
            <span>
              🖥{" "}
              {screenPresenter
                ? `${screenPresenter.displayName || screenPresenter.name || screenPresenter.username} · ${t("Live Screen")}`
                : t("Live Screen Share")}
            </span>
            <div className="flex items-center gap-1.5">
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
                ⛶ {t("Fullscreen")}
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
            className="max-h-64 w-full object-contain"
          />
        </div>
      )}

      {voice.error && (
        <p className="mt-2 text-xs font-semibold text-danger">{voice.error}</p>
      )}

      {natBlockedCount > 0 && (
        <p className="mt-2 rounded-lg border border-amber-500/30 bg-amber-500/10 px-2.5 py-1.5 text-[11px] text-amber-300">
          {t(
            "Strict symmetric NAT/firewall prevented direct P2P audio with one or more peers on this network."
          )}
        </p>
      )}

      {/* Participant Avatars with Discord Green Speaking Rings & DJ / Screen badges */}
      <div className="mt-3 flex flex-wrap items-center gap-3">
        {roster.length === 0 ? (
          <p className="text-xs text-fog">
            {t("No one is in the voice lounge right now — hop in and friends can drop in!")}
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
                className="flex items-center gap-2 rounded-2xl border border-line bg-panel px-2.5 py-1.5"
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
                    size={30}
                    decoration={p.avatarDecoration}
                  />
                </div>
                <div className="min-w-0">
                  <div className="flex items-center gap-1">
                    <span className="max-w-28 truncate text-xs font-bold text-ink">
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
