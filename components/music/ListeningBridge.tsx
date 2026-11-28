"use client";
import { useT } from "@/lib/i18n";
import { useEffect, useRef, useState } from "react";
import { toastBad, toastInfo, toastOk } from "@/lib/ui-toast";
import {
  getPlaybackPositionMs,
  getPlayerState,
  isVoiceMessageTrack,
  pause,
  play,
  resume,
  seek,
  usePlayerPosition,
  usePlayerState,
  type MusicTrack,
} from "@/lib/player";
import { useDspState } from "@/lib/audio-dsp";
import { subscribeRealtime } from "@/lib/realtime-client";
import { useCurrentUserId } from "@/lib/current-user";
import { CustomEmojiInline } from "@/components/chat/CustomEmoji";
import { CloseXIcon, HeadphonesPartyIcon } from "@/components/ui/AppIcons";

type FollowChat = { chatId: string; hostId: string };
type FollowProfile = { hostId: string; hostName?: string };

type PartyQueueItem = {
  id: string;
  track: MusicTrack;
  addedBy: string;
  addedByName: string;
  votes: string[];
};
type PartyReactionItem = {
  id: string;
  emoji: string;
  userId: string;
  userName: string;
  createdAt: string;
};
type PartyListenerItem = {
  userId: string;
  name: string;
  image: string | null;
};
type Presence = {
  track: MusicTrack;
  playing: boolean;
  positionMs: number;
  updatedAt: number;
  partyQueue?: PartyQueueItem[];
  reactions?: PartyReactionItem[];
  listeners?: PartyListenerItem[];
};

const jsonHeaders = { "Content-Type": "application/json" };
const PARTY_REACTIONS = [
  { code: "nitro_fire", token: "🔥" },
  { code: "tg_heart_pink", token: "💜" },
  { code: "nitro_disco", token: "🪩" },
  { code: "nitro_bolt", token: "⚡" },
  { code: "tg_star", token: "🥹" },
  { code: "vibe_notes", token: "🎧" },
] as const;

/**
 * Opt-in Chat Listening Party Rooms + Discord Profile-Wide "Listen Along" +
 * Live Profile Activity Broadcaster.
 */
export function ListeningBridge() {
  const t = useT();
  const userId = useCurrentUserId();
  const player = usePlayerState();
  const dsp = useDspState();
  const { positionMs } = usePlayerPosition();

  const [hosting, setHosting] = useState<string | null>(null);
  const [following, setFollowing] = useState<FollowChat | null>(null);
  const [profileFollow, setProfileFollow] = useState<FollowProfile | null>(null);
  const [waiting, setWaiting] = useState(false);
  const [pulse, setPulse] = useState(0);
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [actionBusy, setActionBusy] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  const actionInFlight = useRef(false);
  const [partyState, setPartyState] = useState<{
    partyQueue: PartyQueueItem[];
    reactions: PartyReactionItem[];
    listeners: PartyListenerItem[];
  }>({ partyQueue: [], reactions: [], listeners: [] });

  const current = player.current;
  const status = player.status;
  const generation = useRef(0);
  const writes = useRef<Promise<void>>(Promise.resolve());
  const last = useRef<{ at: number; pos: number; key: string; playing: boolean } | null>(null);

  // Automatic solo Discord Profile live listening broadcast (when not following someone else)
  useEffect(() => {
    if (!userId || hosting || following || profileFollow) return;
    if (!dsp.broadcastProfileActivity) return;
    if (!current || isVoiceMessageTrack(current)) return;

    const sendBroadcast = () => {
      const st = getPlayerState();
      if (!st.current || isVoiceMessageTrack(st.current)) return;
      const isPlaying = st.status === "playing" || st.status === "loading";
      if (!isPlaying) {
        void fetch("/api/music/profile-listening", { method: "DELETE" }).catch(() => {});
        return;
      }
      void fetch("/api/music/profile-listening", {
        method: "POST",
        headers: jsonHeaders,
        body: JSON.stringify({
          track: { provider: st.current.provider, trackId: st.current.trackId },
          playing: true,
          positionMs: Math.round(getPlaybackPositionMs()),
        }),
      }).catch(() => {});
    };

    sendBroadcast();
    if (status !== "playing" && status !== "loading") return;
    const id = window.setInterval(sendBroadcast, 25_000);
    return () => window.clearInterval(id);
  }, [
    userId,
    hosting,
    following,
    profileFollow,
    dsp.broadcastProfileActivity,
    current,
    status,
  ]);

  useEffect(() => {
    const host = (event: Event) => {
      const id = (event as CustomEvent<{ chatId?: string }>).detail?.chatId;
      if (!id) return;
      generation.current++;
      setFollowing(null);
      setProfileFollow(null);
      setHosting((old) => {
        if (old && old !== id) {
          writes.current = writes.current
            .then(async () => {
              await fetch("/api/music/listening", {
                method: "DELETE",
                headers: jsonHeaders,
                body: JSON.stringify({ chatId: old }),
              });
            })
            .catch(() => {});
        }
        return id;
      });
      last.current = null;
      toastInfo("Live listening is shared with this chat");
    };
    const join = (event: Event) => {
      const detail = (event as CustomEvent<FollowChat>).detail;
      if (!detail?.chatId || !detail.hostId) return;
      generation.current++;
      setProfileFollow(null);
      setHosting((old) => {
        if (old) {
          writes.current = writes.current
            .then(async () => {
              await fetch("/api/music/listening", {
                method: "DELETE",
                headers: jsonHeaders,
                body: JSON.stringify({ chatId: old }),
              });
            })
            .catch(() => {});
        }
        return null;
      });
      setWaiting(true);
      setFollowing(detail);
      void fetch("/api/music/listening/party", {
        method: "POST",
        headers: jsonHeaders,
        body: JSON.stringify({
          action: "join",
          chatId: detail.chatId,
          hostId: detail.hostId,
        }),
      }).catch(() => {});
    };
    const joinProfile = (event: Event) => {
      const detail = (
        event as CustomEvent<{
          hostId?: string;
          hostName?: string;
          track?: MusicTrack | null;
          positionMs?: number | null;
        }>
      ).detail;
      if (!detail?.hostId) return;
      generation.current++;
      setFollowing(null);
      setHosting((old) => {
        if (old) {
          writes.current = writes.current
            .then(async () => {
              await fetch("/api/music/listening", {
                method: "DELETE",
                headers: jsonHeaders,
                body: JSON.stringify({ chatId: old }),
              });
            })
            .catch(() => {});
        }
        return null;
      });
      if (detail.track) {
        void play(detail.track, detail.positionMs ?? 0, "chat");
        setWaiting(false);
      } else {
        setWaiting(true);
      }
      setProfileFollow({ hostId: detail.hostId, hostName: detail.hostName });
      toastOk(
        detail.hostName
          ? `Listening along with ${detail.hostName}`
          : "Listening along"
      );
    };

    window.addEventListener("matchat:listen-host", host);
    window.addEventListener("matchat:listen-join", join);
    window.addEventListener("matchat:listen-profile", joinProfile);
    return () => {
      window.removeEventListener("matchat:listen-host", host);
      window.removeEventListener("matchat:listen-join", join);
      window.removeEventListener("matchat:listen-profile", joinProfile);
    };
  }, []);

  useEffect(() => {
    if (!hosting) return;
    const timer = window.setInterval(() => setPulse((value) => value + 1), 10_000);
    return () => window.clearInterval(timer);
  }, [hosting]);

  // Host heartbeat + party state refresh
  useEffect(() => {
    if (!hosting || !userId || !current) return;
    const track = current;
    const key = `${track.provider}:${track.trackId}`;
    const playing = status === "playing" || status === "loading";
    const now = Date.now();
    const previous = last.current;
    const predicted = previous ? previous.pos + (previous.playing ? now - previous.at : 0) : 0;
    const changed =
      !previous ||
      previous.key !== key ||
      previous.playing !== playing ||
      Math.abs(positionMs - predicted) > 1800;
    if (previous && !changed && now - previous.at < 10_000) return;
    if (previous && changed && previous.key === key && previous.playing === playing && now - previous.at < 1000) return;
    last.current = { at: now, pos: positionMs, key, playing };
    const version = generation.current;
    writes.current = writes.current
      .then(async () => {
        if (version !== generation.current) return;
        const response = await fetch("/api/music/listening", {
          method: "POST",
          headers: jsonHeaders,
          body: JSON.stringify({
            chatId: hosting,
            track: { provider: track.provider, trackId: track.trackId },
            playing,
            positionMs: Math.round(getPlaybackPositionMs()),
          }),
        });
        if (!response.ok) throw new Error("This track cannot be shared live");
      })
      .catch(() => {
        if (version === generation.current) {
          toastBad("Couldn't update live listening. Check the track and connection.");
        }
      });
  }, [hosting, userId, current, status, positionMs, pulse]);

  // Host listens to SSE updates on their own party queue / reactions / listeners
  useEffect(() => {
    if (!hosting || !userId) return;
    let cancelled = false;
    const refreshHostParty = async () => {
      try {
        const qs = new URLSearchParams({ chatId: hosting, hostId: userId });
        const res = await fetch(`/api/music/listening?${qs}`, { cache: "no-store" });
        if (!res.ok || cancelled) return;
        const data = (await res.json()) as { session: Presence | null };
        if (data.session && !cancelled) {
          setPartyState({
            partyQueue: data.session.partyQueue ?? [],
            reactions: data.session.reactions ?? [],
            listeners: data.session.listeners ?? [],
          });
        }
      } catch {}
    };
    void refreshHostParty();
    const unsub = subscribeRealtime((ev) => {
      if (ev.type === "music" && ev.chatId === hosting) void refreshHostParty();
    });
    return () => {
      cancelled = true;
      unsub();
    };
  }, [hosting, userId]);

  // Chat follower sync
  useEffect(() => {
    if (!following || !userId) return;
    let cancelled = false;
    let busy = false;
    let again = false;
    const refresh = async () => {
      if (busy) {
        again = true;
        return;
      }
      busy = true;
      try {
        const qs = new URLSearchParams(following);
        const res = await fetch(`/api/music/listening?${qs}`, { cache: "no-store" });
        if (!res.ok) throw new Error("unavailable");
        const data = (await res.json()) as { session: Presence | null; serverNow: number };
        if (cancelled) return;
        if (!data.session) {
          setWaiting(true);
          return;
        }
        setWaiting(false);
        const state = data.session;
        setPartyState({
          partyQueue: state.partyQueue ?? [],
          reactions: state.reactions ?? [],
          listeners: state.listeners ?? [],
        });
        const target = Math.max(
          0,
          state.positionMs + (state.playing ? Math.max(0, data.serverNow - state.updatedAt) : 0)
        );
        const cur = getPlayerState();
        if (
          cur.current?.provider !== state.track.provider ||
          cur.current?.trackId !== state.track.trackId
        ) {
          void play(state.track, target, "chat");
          if (!state.playing) pause();
        } else {
          if (Math.abs(getPlaybackPositionMs() - target) > 1500) seek(target);
          if (!state.playing && (cur.status === "playing" || cur.status === "loading")) pause();
          else if (state.playing && cur.status === "paused") await resume();
        }
      } catch {
        if (!cancelled) setWaiting(true);
      } finally {
        busy = false;
        if (again && !cancelled) {
          again = false;
          void refresh();
        }
      }
    };
    void refresh();
    const unsubscribe = subscribeRealtime((event) => {
      if (event.type === "music" && event.chatId === following.chatId) void refresh();
    });
    const interval = window.setInterval(() => void refresh(), 15_000);
    return () => {
      cancelled = true;
      unsubscribe();
      window.clearInterval(interval);
    };
  }, [following, userId]);

  // Profile-wide "Listen Along" follower sync
  useEffect(() => {
    if (!profileFollow || !userId) return;
    let cancelled = false;
    const syncProfile = async () => {
      try {
        const res = await fetch(
          `/api/music/profile-listening?hostId=${encodeURIComponent(profileFollow.hostId)}`,
          { cache: "no-store" }
        );
        if (!res.ok || cancelled) return;
        const data = (await res.json()) as { session: Presence | null; serverNow: number };
        if (cancelled) return;
        if (!data.session) {
          setWaiting(true);
          return;
        }
        setWaiting(false);
        const state = data.session;
        const target = Math.max(
          0,
          state.positionMs + (state.playing ? Math.max(0, data.serverNow - state.updatedAt) : 0)
        );
        const cur = getPlayerState();
        if (
          cur.current?.provider !== state.track.provider ||
          cur.current?.trackId !== state.track.trackId
        ) {
          void play(state.track, target, "chat");
          if (!state.playing) pause();
        } else {
          if (Math.abs(getPlaybackPositionMs() - target) > 2000) seek(target);
          if (!state.playing && (cur.status === "playing" || cur.status === "loading")) pause();
          else if (state.playing && cur.status === "paused") await resume();
        }
      } catch {
        if (!cancelled) setWaiting(true);
      }
    };
    void syncProfile();
    const id = window.setInterval(() => void syncProfile(), 8_000);
    return () => {
      cancelled = true;
      window.clearInterval(id);
    };
  }, [profileFollow, userId]);

  const activePartyChatId = hosting ?? following?.chatId ?? null;
  const activePartyHostId = hosting ? userId : following?.hostId ?? null;

  const sendPartyAction = async (payload: Record<string, unknown>) => {
    if (!activePartyChatId || !activePartyHostId || actionInFlight.current) return null;
    actionInFlight.current = true;
    setActionBusy(true);
    setActionError(null);
    try {
      const res = await fetch("/api/music/listening/party", {
        method: "POST",
        headers: jsonHeaders,
        body: JSON.stringify({
          chatId: activePartyChatId,
          hostId: activePartyHostId,
          ...payload,
        }),
      });
      if (!res.ok) {
        setActionError(t("Could not update the listening party"));
        toastBad("Could not update the listening party");
        return null;
      }
      const data = (await res.json()) as {
        poppedTrack?: MusicTrack | null;
        session?: Presence;
      };
      if (data.session) {
        setPartyState({
          partyQueue: data.session.partyQueue ?? [],
          reactions: data.session.reactions ?? [],
          listeners: data.session.listeners ?? [],
        });
      }
      return data;
    } catch {
      setActionError(t("Could not update the listening party"));
      toastBad("Could not update the listening party");
      return null;
    } finally {
      actionInFlight.current = false;
      setActionBusy(false);
    }
  };

  const stopHosting = () => {
    const chatId = hosting;
    generation.current++;
    setHosting(null);
    setDrawerOpen(false);
    last.current = null;
    if (chatId) {
      writes.current = writes.current
        .then(async () => {
          await fetch("/api/music/listening", {
            method: "DELETE",
            headers: jsonHeaders,
            body: JSON.stringify({ chatId }),
          });
        })
        .catch(() => {});
    }
  };

  if (!userId || (!hosting && !following && !profileFollow)) return null;

  const recentReactions = partyState.reactions.slice(-5);

  return (
    <div
      className="fixed bottom-4 end-4 z-[65] mb-[var(--mc-mini-player-b,0px)] flex max-w-[92vw] flex-col items-end gap-2"
      data-live-listening=""
    >
      {/* Interactive Party Room Drawer */}
      {drawerOpen && activePartyChatId && (
        <section id="listening-party-panel" aria-label={t("Listening Party")} data-party-panel="" className="w-80 max-w-[90vw] rounded-2xl border border-line bg-panel p-3.5 text-xs shadow-modal">
          <div className="flex items-center justify-between border-b border-line/60 pb-2">
            <span className="inline-flex items-center gap-1.5 font-bold text-ink">
              <HeadphonesPartyIcon size={14} className="text-accent" />
              <span>{t("Listening Party")}</span>
            </span>
            <button
              type="button"
              onClick={() => setDrawerOpen(false)}
              className="flex h-6 w-6 items-center justify-center rounded-full text-fog hover:bg-hover hover:text-ink"
              aria-label={t("Close")}>
              <CloseXIcon size={13} />
            </button>
          </div>

          <p className="mt-2 text-fog">{hosting ? t("You are hosting") : waiting ? t("Waiting for the host…") : t("Following the host")}</p>
          {actionError ? <p role="alert" className="mt-2 text-danger">{actionError}</p> : null}
          {current && !isVoiceMessageTrack(current) && (
            <p className="mt-2 truncate text-mist">{status === "playing" ? t("Now playing") : status === "loading" ? t("Buffering…") : t("Paused")}: <span className="font-semibold text-ink">{current.title}</span> · {current.artist}</p>
          )}
          <p className="mt-2 text-fog" data-party-listeners="">
            {partyState.listeners.length ? `${t("Listeners")}: ${partyState.listeners.map((listener) => listener.name).join(", ")}` : t("No other listeners yet")}
          </p>

          {/* Beat-Drop Reactions */}
          <div className="mt-2.5 flex items-center justify-between gap-1">
            {PARTY_REACTIONS.map((item) => (
              <button
                key={item.code}
                type="button"
                aria-label={`${t("React")} ${item.code.replace(/_/g, " ")}`}
                disabled={actionBusy}
                onClick={() => void sendPartyAction({ action: "react", emoji: item.token })}
                className="flex flex-1 items-center justify-center rounded-xl border border-line bg-inset/50 py-1.5 transition hover:scale-110 hover:bg-hover"
              >
                <CustomEmojiInline shortcode={item.code} size={20} />
              </button>
            ))}
          </div>

          {recentReactions.length > 0 && (
            <div className="mt-2 flex flex-wrap gap-1">
              {recentReactions.map((r) => (
                <span
                  key={r.id}
                  className="inline-flex items-center gap-1 rounded-full bg-accent/15 px-2 py-0.5 text-[10px] font-semibold text-accent"
                >
                  {r.emoji.startsWith(":") && r.emoji.endsWith(":") ? (
                    <CustomEmojiInline shortcode={r.emoji.slice(1, -1)} size={13} />
                  ) : (
                    <span>{r.emoji}</span>
                  )}
                  <span>{r.userName}</span>
                </span>
              ))}
            </div>
          )}

          {/* Shared Upvoted Party Queue */}
          <div className="mt-3">
            <div className="mb-1.5 flex items-center justify-between">
              <span className="text-[11px] font-bold uppercase tracking-wider text-mist">
                {t("Upvoted Party Queue")} ({partyState.partyQueue.length})
              </span>
              {hosting && partyState.partyQueue.length > 0 && (
                <button
                  type="button"
                  disabled={actionBusy}
                  onClick={async () => {
                    const res = await sendPartyAction({ action: "popNext" });
                    if (res?.poppedTrack) {
                      void play(res.poppedTrack, 0, "chat");
                    }
                  }}
                  className="rounded-full bg-accent px-2.5 py-0.5 text-[10px] font-bold text-white"
                >
                  {t("Play #1 Next")}
                </button>
              )}
            </div>

            {partyState.partyQueue.length === 0 ? (
              <p className="py-2 text-[11px] text-fog">
                {t("No songs queued yet — suggest what plays next!")}
              </p>
            ) : (
              <div className="max-h-36 space-y-1 overflow-y-auto">
                {partyState.partyQueue.map((item) => {
                  const voted = item.votes.includes(userId);
                  return (
                    <div
                      key={item.id}
                      className="flex items-center justify-between gap-2 rounded-xl border border-line bg-inset/40 px-2.5 py-1.5"
                    >
                      <div className="min-w-0 flex-1">
                        <div className="truncate font-semibold text-ink">
                          {item.track.title}
                        </div>
                        <div className="truncate text-[10px] text-fog">
                          {item.track.artist} · {item.addedByName}
                        </div>
                      </div>
                      <button
                        type="button"
                        aria-pressed={voted}
                        disabled={actionBusy}
                        aria-label={`${t("Vote")} ${item.track.title}`}
                        onClick={() =>
                          void sendPartyAction({ action: "vote", itemId: item.id })
                        }
                        className={`shrink-0 rounded-lg px-2 py-1 text-[11px] font-bold ${
                          voted
                            ? "bg-accent text-white"
                            : "border border-line bg-panel text-mist hover:text-ink"
                        }`}
                      >
                        ▲ {item.votes.length}
                      </button>
                    </div>
                  );
                })}
              </div>
            )}

            {current && !isVoiceMessageTrack(current) && (
              <button
                type="button"
                disabled={actionBusy}
                onClick={() =>
                  void sendPartyAction({
                    action: "enqueue",
                    track: { provider: current.provider, trackId: current.trackId },
                  })
                }
                className="mt-2 w-full rounded-xl border border-dashed border-accent/50 bg-accent/10 py-1.5 text-[11px] font-bold text-accent hover:bg-accent/20"
              >
                + {t("Add Current Track to Party Queue")}
              </button>
            )}
          </div>
        </section>
      )}

      {/* Compact Status Pill */}
      <div className="flex items-center gap-2.5 rounded-xl border border-line bg-panel p-3 text-xs shadow-lg">
        <span className="text-ink">
          {hosting
            ? t("Sharing live playback with a chat")
            : profileFollow
              ? waiting
                ? t("Waiting for the host…")
                : profileFollow.hostName
                  ? `${t("Listening along with")} ${profileFollow.hostName}`
                  : t("Listening together")
              : waiting
                ? t("Waiting for the host…")
                : t("Listening together")}
        </span>
        {activePartyChatId && (
          <button
            type="button"
            onClick={() => setDrawerOpen((v) => !v)}
            aria-expanded={drawerOpen}
            aria-controls="listening-party-panel"
            className="rounded-lg bg-accent/15 px-2 py-1 text-[11px] font-bold text-accent hover:bg-accent/25"
          >
            {t("Party")}
            {partyState.partyQueue.length > 0 ? ` (${partyState.partyQueue.length})` : ""}
          </button>
        )}
        <button
          type="button"
          className="font-bold text-accent"
          onClick={() => {
            if (hosting) {
              stopHosting();
            } else {
              if (following) {
                void fetch("/api/music/listening/party", {
                  method: "POST",
                  headers: jsonHeaders,
                  body: JSON.stringify({
                    action: "leave",
                    chatId: following.chatId,
                    hostId: following.hostId,
                  }),
                }).catch(() => {});
              }
              generation.current++;
              setFollowing(null);
              setProfileFollow(null);
              setDrawerOpen(false);
              setWaiting(false);
            }
          }}
        >
          {t(hosting ? "Stop sharing" : "Leave")}
        </button>
      </div>
    </div>
  );
}
