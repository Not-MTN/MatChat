"use client";
import React, { useEffect, useRef, useState } from "react";

/**
 * Fun game-themed decorative elements — spinners, shapes, animated flourishes.
 * Kept tiny and dependency-free so they don't bloat the bundle.
 */

/** A spinner that looks like a spinning 8-ball, used in loading states. */
export function GameSpinner({ size = 40 }: { size?: number }) {
  return (
    <span
      className="inline-block animate-[spin_1.2s_linear_infinite]"
      style={{ width: size, height: size }}
      aria-hidden
    >
      <svg viewBox="0 0 40 40" width={size} height={size}>
        <defs>
          <radialGradient id="gs-grad" cx="35%" cy="30%" r="70%">
            <stop offset="0%" stopColor="#4b4b4b" />
            <stop offset="100%" stopColor="#080808" />
          </radialGradient>
        </defs>
        <circle cx="20" cy="20" r="18" fill="url(#gs-grad)" stroke="#222" strokeWidth="1" />
        <circle cx="20" cy="20" r="7" fill="#fafaf0" />
        <text x="20" y="23" textAnchor="middle" fontSize="8" fontWeight="800" fill="#111">
          8
        </text>
      </svg>
    </span>
  );
}

/** A skewed, shimmering placeholder box (game-card skeleton). */
export function GameCardSkeleton() {
  return (
    <div className="relative overflow-hidden rounded-2xl border border-white/5 bg-white/[0.04] p-4">
      <div className="flex items-center gap-3">
        <div className="h-14 w-14 rounded-xl bg-white/[0.06]" />
        <div className="min-w-0 flex-1">
          <div className="h-3.5 w-1/2 rounded bg-white/[0.08]" />
          <div className="mt-2 h-2.5 w-3/4 rounded bg-white/[0.06]" />
        </div>
      </div>
      <div className="mt-3 h-2 w-full rounded bg-white/[0.05]" />
      <div className="relative mt-3 h-16 w-full overflow-hidden rounded-lg bg-white/[0.04]">
        <div
          className="absolute inset-y-0 -left-1/3 w-1/3 -skew-x-12 bg-gradient-to-r from-transparent via-white/[0.06] to-transparent animate-[shimmer_1.6s_ease-in-out_infinite]"
        />
      </div>
    </div>
  );
}

/** A soft "live" pulse dot next to "Your turn". */
export function LivePulse() {
  return (
    <span className="relative inline-flex h-2 w-2 items-center justify-center">
      <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-emerald-400/60" />
      <span className="relative inline-flex h-2 w-2 rounded-full bg-emerald-400" />
    </span>
  );
}

/** Numeric value display that counts up to its target — the arcade score
    ticker. Non-numeric values pass through untouched. SSR & the first client
    paint both render 0, then the effect animates up (no hydration drift). */
function CountUp({ value }: { value: React.ReactNode }) {
  const target = typeof value === "number" ? value : null;
  const [shown, setShown] = useState(0);
  const lastTargetRef = useRef(0);

  useEffect(() => {
    if (target === null) return;
    const from = lastTargetRef.current;
    lastTargetRef.current = target;
    const jumpNow = from === target ||
      window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    const DUR = 700;
    let raf = 0;
    if (jumpNow) {
      // Async even here — synchronous setState from an effect cascade-renders.
      raf = requestAnimationFrame(() => setShown(target));
      return () => cancelAnimationFrame(raf);
    }
    const t0 = performance.now();
    const step = (t: number) => {
      const p = Math.min(1, (t - t0) / DUR);
      const e = 1 - Math.pow(1 - p, 3); // ease-out cubic
      setShown(Math.round(from + (target - from) * e));
      if (p < 1) raf = requestAnimationFrame(step);
    };
    raf = requestAnimationFrame(step);
    return () => cancelAnimationFrame(raf);
  }, [target]);

  return <>{target === null ? value : shown}</>;
}

/** Stat tile: a big number + small label, the arcade "high score" look. */
export function StatTile({
  value,
  label,
  accent = "from-accent to-fuchsia-500",
}: {
  value: React.ReactNode;
  label: string;
  accent?: string;
}) {
  return (
    <div className="stat-pop flex flex-col items-center justify-center rounded-xl bg-black/30 px-3 py-2 transition-transform hover:scale-[1.045] hover:-translate-y-0.5">
      <span
        className={`bg-gradient-to-br ${accent} bg-clip-text text-[22px] font-black leading-none tracking-tight text-transparent tabular-nums`}
      >
        <CountUp value={value} />
      </span>
      <span className="mt-0.5 text-[10px] font-semibold uppercase tracking-wider text-white/50">
        {label}
      </span>
    </div>
  );
}

const shimmerKeyframes =
  "@keyframes shimmer { 0% { transform: translateX(0) skewX(-12deg); } 100% { transform: translateX(400%) skewX(-12deg); } }";

// Inject keyframes once on the client.
if (typeof document !== "undefined") {
  const id = "__matchat_game_keyframes__";
  if (!document.getElementById(id)) {
    const s = document.createElement("style");
    s.id = id;
    s.textContent = shimmerKeyframes;
    document.head.appendChild(s);
  }
}
