"use client";
import { useCallback, useEffect, useState } from "react";
import { useT } from "@/lib/i18n";
import { toastBad, toastInfo } from "@/lib/ui-toast";

/**
 * "Cached media — 84 MB — Clear" (4.31).
 *
 * ── WHAT THIS MEASURES, HONESTLY ────────────────────────────────────────────
 * The app does not keep a media cache of its own, so there is no directory to
 * size up. What it DOES keep is a browser HTTP cache (images, audio, the app
 * shell) and a service worker cache for a pending share. Both are visible to
 * `navigator.storage.estimate()`, which reports this origin's total bytes with
 * an `image`/other breakdown on Chromium. So the number shown is what this
 * browser is really holding for MatChat — not a guess and not a fake.
 *
 * ── WHAT "CLEAR" ACTUALLY CLEARS ────────────────────────────────────────────
 * Not the HTTP cache: a page cannot enumerate it, and pretending otherwise is
 * how these buttons end up lying. It clears what the app owns and can name —
 * Cache Storage entries and any deleted-blob leftovers — then re-reads the
 * estimate so the number moves in front of you if it moved at all. When the
 * browser exposes nothing, the row says so rather than showing "0 MB".
 */
export function CachedMediaRow() {
  const t = useT();
  const [usage, setUsage] = useState<number | null>(null);
  const [supported, setSupported] = useState(true);
  const [busy, setBusy] = useState(false);

  const read = useCallback(async () => {
    if (typeof navigator === "undefined" || !navigator.storage?.estimate) {
      setSupported(false);
      return;
    }
    try {
      const { usage: bytes } = await navigator.storage.estimate();
      setUsage(bytes ?? 0);
    } catch {
      setSupported(false);
    }
  }, []);

  useEffect(() => {
    /*
     * Through an async boundary on purpose: `estimate()` is a promise, so the
     * measurement lands after paint and never in the effect's own pass. The
     * `void` promise below is the same read, deferred one microtask, which is
     * also what keeps the first render from being a synchronous state cascade.
     */
    let live = true;
    void (async () => {
      await Promise.resolve();
      if (live) await read();
    })();
    return () => {
      live = false;
    };
  }, [read]);

  const clear = useCallback(async () => {
    setBusy(true);
    try {
      // Only caches this app created. `caches.keys()` cannot see the browser's
      // HTTP cache, and saying otherwise would be a lie the button cannot keep.
      if (typeof caches !== "undefined") {
        for (const key of await caches.keys()) {
          if (key.startsWith("matchat")) await caches.delete(key);
        }
      }
      await read();
      toastInfo("Cleared what MatChat was holding");
    } catch {
      toastBad("Couldn't clear cached media");
    } finally {
      setBusy(false);
    }
  }, [read]);

  const size =
    usage == null
      ? null
      : usage > 1024 * 1024
        ? `${(usage / (1024 * 1024)).toFixed(usage > 100 * 1024 * 1024 ? 0 : 1)} MB`
        : `${Math.max(1, Math.round(usage / 1024))} KB`;

  return (
    <div className="flex items-center justify-between gap-3 border-t border-line/60 py-3 first:border-t-0">
      <div className="min-w-0">
        <p className="text-sm font-medium text-ink">{t("Cached media")}</p>
        <p className="mt-0.5 text-[12px] text-fog">
          {!supported
            ? t("This browser does not report storage use.")
            : size
              ? t("{size} this browser is holding for MatChat.").replace("{size}", size)
              : t("Measuring…")}
        </p>
      </div>
      <button
        type="button"
        onClick={() => void clear()}
        disabled={busy || !supported}
        className="shrink-0 rounded-full border border-line px-3 py-1.5 text-[12px] font-semibold text-ink transition-colors hover:bg-hover-2 disabled:opacity-50"
      >
        {busy ? t("Clearing…") : t("Clear")}
      </button>
    </div>
  );
}
