"use client";
import { useT } from "@/lib/i18n";
import { useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { getPlaybackPositionMs, getPlayerState, pause, play, resume, seek, usePlayerPosition, usePlayerState, type MusicTrack } from "@/lib/player";
import { subscribeRealtime } from "@/lib/realtime-client";
import { useCurrentUserId } from "@/lib/current-user";

type Follow = { chatId: string; hostId: string };
type Presence = { track: MusicTrack; playing: boolean; positionMs: number; updatedAt: number };
const jsonHeaders = { "Content-Type": "application/json" };

/** Opt-in, chat-scoped listening. The existing audio engine remains the only player. */
export function ListeningBridge() {
  const t = useT();
  const userId = useCurrentUserId();
  const player = usePlayerState();
  const { positionMs } = usePlayerPosition();
  const [hosting, setHosting] = useState<string | null>(null);
  const [following, setFollowing] = useState<Follow | null>(null);
  const [waiting, setWaiting] = useState(false);
  const [pulse, setPulse] = useState(0);
  const current = player.current;
  const status = player.status;
  const generation = useRef(0);
  const writes = useRef<Promise<void>>(Promise.resolve());
  const last = useRef<{ at: number; pos: number; key: string; playing: boolean } | null>(null);

  useEffect(() => {
    const host = (event: Event) => {
      const id = (event as CustomEvent<{ chatId?: string }>).detail?.chatId;
      if (!id) return;
      generation.current++;
      setFollowing(null);
      setHosting((old) => {
        if (old && old !== id) {
          writes.current = writes.current.then(async () => { await fetch("/api/music/listening", { method: "DELETE", headers: jsonHeaders, body: JSON.stringify({ chatId: old }) }); }).catch(() => {});
        }
        return id;
      });
      last.current = null;
      toast("Live listening is shared with this chat");
    };
    const join = (event: Event) => {
      const detail = (event as CustomEvent<Follow>).detail;
      if (!detail?.chatId || !detail.hostId) return;
      generation.current++;
      setHosting((old) => {
        if (old) writes.current = writes.current.then(async () => { await fetch("/api/music/listening", { method: "DELETE", headers: jsonHeaders, body: JSON.stringify({ chatId: old }) }); }).catch(() => {});
        return null;
      });
      setWaiting(true); setFollowing(detail);
    };
    window.addEventListener("matchat:listen-host", host);
    window.addEventListener("matchat:listen-join", join);
    return () => { window.removeEventListener("matchat:listen-host", host); window.removeEventListener("matchat:listen-join", join); };
  }, []);

  useEffect(() => {
    if (!hosting) return;
    const timer = window.setInterval(() => setPulse((value) => value + 1), 10_000);
    return () => window.clearInterval(timer);
  }, [hosting]);

  useEffect(() => {
    if (!hosting || !userId || !current) return;
    const track = current;
    const key = `${track.provider}:${track.trackId}`;
    const playing = status === "playing" || status === "loading";
    const now = Date.now();
    const previous = last.current;
    const predicted = previous ? previous.pos + (previous.playing ? now - previous.at : 0) : 0;
    const changed = !previous || previous.key !== key || previous.playing !== playing || Math.abs(positionMs - predicted) > 1800;
    if (previous && !changed && now - previous.at < 10_000) return;
    if (previous && changed && previous.key === key && previous.playing === playing && now - previous.at < 1000) return;
    last.current = { at: now, pos: positionMs, key, playing };
    const version = generation.current;
    writes.current = writes.current.then(async () => {
      if (version !== generation.current) return;
      const response = await fetch("/api/music/listening", { method: "POST", headers: jsonHeaders, body: JSON.stringify({ chatId: hosting, track: { provider: track.provider, trackId: track.trackId }, playing, positionMs: Math.round(getPlaybackPositionMs()) }) });
      if (!response.ok) throw new Error("This track cannot be shared live");
    }).catch(() => { if (version === generation.current) toast.error("Couldn't update live listening. Check the track and connection."); });
  }, [hosting, userId, current, status, positionMs, pulse]);

  useEffect(() => {
    if (!following || !userId) return;
    let cancelled = false;
    let busy = false;
    let again = false;
    const refresh = async () => {
      if (busy) { again = true; return; }
      busy = true;
      try {
        const qs = new URLSearchParams(following);
        const res = await fetch(`/api/music/listening?${qs}`, { cache: "no-store" });
        if (!res.ok) throw new Error("unavailable");
        const data = await res.json() as { session: Presence | null; serverNow: number };
        if (cancelled) return;
        if (!data.session) { setWaiting(true); return; }
        setWaiting(false);
        const state = data.session;
        const target = Math.max(0, state.positionMs + (state.playing ? Math.max(0, data.serverNow - state.updatedAt) : 0));
        let current = getPlayerState();
        if (current.current?.provider !== state.track.provider || current.current?.trackId !== state.track.trackId) {
          void play(state.track, target, "chat");
          current = getPlayerState();
        }
        if (Math.abs(getPlaybackPositionMs() - target) > 1500) seek(target);
        if (!state.playing && (current.status === "playing" || current.status === "loading")) pause();
        else if (state.playing && current.status === "paused") await resume();
      } catch { if (!cancelled) setWaiting(true); }
      finally { busy = false; if (again && !cancelled) { again = false; void refresh(); } }
    };
    void refresh();
    const unsubscribe = subscribeRealtime((event) => { if (event.type === "music" && event.chatId === following.chatId) void refresh(); });
    const interval = window.setInterval(() => void refresh(), 15_000);
    return () => { cancelled = true; unsubscribe(); window.clearInterval(interval); };
  }, [following, userId]);

  const stopHosting = () => {
    const chatId = hosting;
    generation.current++;
    setHosting(null); last.current = null;
    if (chatId) writes.current = writes.current.then(async () => { await fetch("/api/music/listening", { method: "DELETE", headers: jsonHeaders, body: JSON.stringify({ chatId }) }); }).catch(() => {});
  };
  if (!userId || (!hosting && !following)) return null;
  return <div className="fixed bottom-4 end-4 z-[65] flex max-w-[90vw] items-center gap-3 rounded-xl border border-line bg-panel p-3 text-xs shadow-lg" role="status" data-live-listening="">
    <span className="text-ink">{t(hosting ? "Sharing live playback with a chat" : waiting ? "Waiting for the host…" : "Listening together")}</span>
    <button type="button" className="font-bold text-accent" onClick={() => { if (hosting) stopHosting(); else { generation.current++; setFollowing(null); setWaiting(false); } }}>{t(hosting ? "Stop sharing" : "Leave")}</button>
  </div>;
}
