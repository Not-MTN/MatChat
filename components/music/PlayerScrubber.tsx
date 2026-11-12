"use client";
import { useT } from "@/lib/i18n";
import { useEffect, useRef, useState } from "react";
import { getPlaybackPositionMs, seek, unlockAudio } from "@/lib/player";
import { formatDuration } from "@/components/chat/uploads";

/** Native range semantics with a custom rail; dragging previews and seeks only on release. */
export function PlayerScrubber({ positionMs, durationMs, bufferedAheadSec, playing }: { positionMs: number; durationMs: number; bufferedAheadSec: number; playing: boolean }) {
  const t = useT();
  const root = useRef<HTMLDivElement>(null);
  const dragging = useRef(false);
  const dragValue = useRef(0);
  const [preview, setPreview] = useState<number | null>(null);
  const [hover, setHover] = useState<{ pct: number; ms: number } | null>(null);
  const max = Math.max(1, durationMs);
  const value = Math.max(0, Math.min(max, preview ?? positionMs));
  useEffect(() => {
    const node = root.current;
    if (!node) return;
    let frame = 0;
    const paint = () => {
      const ms = dragging.current ? dragValue.current : getPlaybackPositionMs();
      node.style.setProperty("--progress", `${Math.max(0, Math.min(100, ms / max * 100))}%`);
      if (playing) frame = requestAnimationFrame(paint);
    };
    paint();
    return () => cancelAnimationFrame(frame);
  }, [max, playing, positionMs, preview]);
  const end = (commit: boolean) => {
    if (!dragging.current) return;
    dragging.current = false;
    if (commit) seek(dragValue.current);
    setPreview(null);
  };
  return <div className="mt-6 w-full" ref={root} data-player-scrubber="" style={{ "--progress": `${value / max * 100}%`, "--buffer": `${Math.min(100, (positionMs + bufferedAheadSec * 1000) / max * 100)}%` } as React.CSSProperties}>
    <div dir="ltr" className="scrub-wrap relative flex h-7 items-center" onPointerMove={(e) => {
      if (e.pointerType === "touch") return;
      const rect = e.currentTarget.getBoundingClientRect();
      const pct = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width));
      setHover({ pct, ms: pct * max });
    }} onPointerLeave={() => setHover(null)}>
      <div className="scrub-rail absolute inset-x-0 h-2 overflow-visible rounded-full" aria-hidden="true">
        <div className="scrub-buffer absolute h-full rounded-full" />
        <div className={`scrub-progress absolute h-full rounded-full ${playing ? "scrub-playing" : ""}`}><span className="scrub-orb absolute" /></div>
      </div>
      {hover && preview === null && <span className="pointer-events-none absolute -top-5 rounded bg-panel px-1.5 py-0.5 text-[10px] text-ink" style={{ left: `${hover.pct * 100}%`, transform: "translateX(-50%)" }}>{formatDuration(hover.ms)}</span>}
      <input type="range" min={0} max={max} step={250} value={value} aria-label={t("Seek")} aria-valuetext={`${formatDuration(value)} of ${durationMs ? formatDuration(durationMs) : "unknown"}`} disabled={!durationMs}
        className="absolute inset-0 h-full w-full cursor-pointer opacity-0 disabled:cursor-not-allowed"
        onPointerDown={(e) => { unlockAudio(); dragging.current = true; dragValue.current = value; e.currentTarget.setPointerCapture(e.pointerId); }}
        onChange={(e) => { const v = Number(e.target.value); if (dragging.current) { dragValue.current = v; setPreview(v); } else seek(v); }}
        onPointerUp={() => end(true)} onPointerCancel={() => end(false)} onLostPointerCapture={() => end(false)} />
    </div>
    <div className="mt-1 flex justify-between text-[11px] tabular-nums text-fog"><span>{formatDuration(value)}</span><span>{durationMs > 0 ? formatDuration(durationMs) : "—"}</span></div>
    <style>{`
      .scrub-rail{background:var(--color-inset,#2a2f3a)}.scrub-buffer{width:var(--buffer);background:color-mix(in srgb,var(--color-mist,#9298a5) 40%,transparent)}
      .scrub-progress{width:var(--progress);background:linear-gradient(90deg,var(--color-accent,#10b981),#a855f7);box-shadow:0 0 12px color-mix(in srgb,var(--color-accent,#10b981) 65%,transparent)}
      .scrub-orb{right:-5px;top:50%;width:11px;height:11px;transform:translateY(-50%);border-radius:50%;background:white;box-shadow:0 0 10px var(--color-accent,#10b981)}
      .scrub-playing .scrub-orb{animation:scrubPulse 2s ease-in-out infinite}@keyframes scrubPulse{50%{box-shadow:0 0 17px 4px var(--color-accent,#10b981)}}
      .scrub-wrap:focus-within .scrub-rail{outline:2px solid var(--color-accent,#10b981);outline-offset:4px}@media(prefers-reduced-motion:reduce){.scrub-playing .scrub-orb{animation:none}}
    `}</style>
  </div>;
}
