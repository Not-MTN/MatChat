"use client";
import { useEffect, useRef, useState } from "react";

/**
 * A dev-only performance HUD (6.13).
 *
 * ── WHY THIS CAME BEFORE THE OPTIMISATIONS ─────────────────────────────────
 * "The app feels laggy" is not a bug report you can fix. The three numbers that
 * turn it into one are here: frames per second (is it the compositor?), long
 * tasks (is it a script?), and in-flight requests (is it the network?). Guessing
 * which of those is responsible costs more time than measuring ever will.
 *
 * ── WHY IT IS OFF UNLESS ASKED FOR, TWICE ──────────────────────────────────
 * It is compiled out of production (`process.env.NODE_ENV`), and even in
 * development it only appears with `?perf=1` in the URL. A HUD that shows up
 * uninvited becomes part of the screenshot and then part of the product.
 *
 * ── WHY IT DOES NOT COUNT RENDERS ──────────────────────────────────────────
 * React DevTools already does that better. What it cannot see is the frame
 * budget and the long tasks — the parts that make a smooth-looking app feel
 * sticky on a mid-range phone — so that is what this measures.
 */
type Stats = { fps: number; longTasks: number; worstMs: number; requests: number };

let inFlight = 0;
const listeners = new Set<(n: number) => void>();

/** Call when a request starts; returns the decrement for when it settles. */
export function trackRequest(): () => void {
  inFlight += 1;
  for (const fn of listeners) fn(inFlight);
  let done = false;
  return () => {
    if (done) return;
    done = true;
    inFlight = Math.max(0, inFlight - 1);
    for (const fn of listeners) fn(inFlight);
  };
}

export function PerfHud() {
  /*
   * Read the gate during the first render rather than in an effect: the URL is
   * available then, and an effect would render the HUD's container once with
   * `null` and then again — a cascade for a value that cannot change.
   */
  const [on] = useState(() => {
    if (typeof window === "undefined") return false;
    if (process.env.NODE_ENV === "production") return false;
    return new URLSearchParams(window.location.search).get("perf") === "1";
  });
  const [stats, setStats] = useState<Stats>({ fps: 0, longTasks: 0, worstMs: 0, requests: 0 });
  const frames = useRef(0);
  const worst = useRef(0);

  useEffect(() => {
    if (!on) return;
    let raf = 0;
    let last = performance.now();
    const tick = () => {
      frames.current += 1;
      const now = performance.now();
      if (now - last >= 1000) {
        setStats((prev) => ({
          ...prev,
          fps: Math.round((frames.current * 1000) / (now - last)),
          worstMs: Math.round(worst.current),
        }));
        frames.current = 0;
        worst.current = 0;
        last = now;
      }
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);

    // Long tasks are the ones over 50 ms — the threshold at which a frame is
    // not merely late, it is visibly missing.
    let observer: PerformanceObserver | null = null;
    try {
      observer = new PerformanceObserver((list) => {
        let count = 0;
        for (const entry of list.getEntries()) {
          count += 1;
          worst.current = Math.max(worst.current, entry.duration);
        }
        if (count) setStats((prev) => ({ ...prev, longTasks: prev.longTasks + count }));
      });
      observer.observe({ entryTypes: ["longtask"] });
    } catch {
      /* Safari has no longtask entry type; the FPS number still works. */
    }

    const onRequests = (n: number) => setStats((prev) => ({ ...prev, requests: n }));
    listeners.add(onRequests);
    onRequests(inFlight);

    return () => {
      cancelAnimationFrame(raf);
      observer?.disconnect();
      listeners.delete(onRequests);
    };
  }, [on]);

  if (!on) return null;

  const tint = stats.fps >= 55 ? "text-emerald-300" : stats.fps >= 40 ? "text-amber-300" : "text-rose-300";
  return (
    <div
      data-perf-hud=""
      className="pointer-events-none fixed bottom-2 end-2 z-[999] rounded-lg border border-white/15 bg-black/75 px-2 py-1 font-mono text-[11px] leading-relaxed text-white/85"
    >
      <div className={tint}>{stats.fps} fps</div>
      <div>
        {stats.longTasks} long · {stats.worstMs}ms worst
      </div>
      <div>{stats.requests} in flight</div>
    </div>
  );
}
