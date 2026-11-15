"use client";
import { Trans, useT } from "@/lib/i18n";
import { useEffect, useState, useSyncExternalStore } from "react";
import { useRealtimeStatus } from "@/lib/realtime-client";

/**
 * The connection dot — the only chrome the realtime stream is allowed to add.
 *
 * ── WHY IT EXISTS ───────────────────────────────────────────────────────────
 * The stream is the app's update path; polling is the repair pass. That
 * inversion is invisible until it breaks, and when it breaks the app keeps
 * working — slowly, at a much higher request rate, with nothing on screen to
 * explain why a message "took a second". Silence was the old behaviour and it
 * cost the tab its realtime until the next reload.
 *
 * ── WHY IT IS ONE DOT AND NOT A BANNER ──────────────────────────────────────
 * A permanent "Connected" chip is furniture: it says nothing a working app does
 * not already say, and it makes every screen a little louder. So this renders
 * NOTHING at all while the stream is delivering, and appears only when
 * something is genuinely wrong — after a grace period, because a reconnect
 * that resolves in 300 ms is not news.
 *
 * ── TWO DIFFERENT WRONGS ────────────────────────────────────────────────────
 * Being offline is the user's problem and they can fix it; being disconnected
 * with a live network is ours and they cannot. Saying "Reconnecting…" to
 * somebody in a lift is a lie, so `navigator.onLine` picks the sentence.
 */
function subscribeOnline(onChange: () => void) {
  window.addEventListener("online", onChange);
  window.addEventListener("offline", onChange);
  return () => {
    window.removeEventListener("online", onChange);
    window.removeEventListener("offline", onChange);
  };
}

/** Server snapshot assumes online: SSR cannot know, and the dot is hidden then. */
const isOnline = () => navigator.onLine;

export function ConnectionDot() {
  const t = useT();
  const live = useRealtimeStatus();
  const online = useSyncExternalStore(subscribeOnline, isOnline, () => true);
  const [visible, setVisible] = useState(false);

  // Appear late, disappear at once. The delay lives in a timer rather than in
  // `visible` itself so a flicker never paints: a stream that comes back inside
  // the grace period never shows the dot at all.
  useEffect(() => {
    const timer = window.setTimeout(() => setVisible(!live), live ? 0 : 2_500);
    return () => window.clearTimeout(timer);
  }, [live]);

  if (!visible && online) return null;

  return (
    <div
      role="status"
      aria-live="polite"
      // Bottom-start: clear of the mini player (which owns the end side of the
      // bottom edge) and of the composer's send button.
      className="pointer-events-none fixed bottom-3 start-3 z-[90] mb-[var(--mc-mini-player-b,0px)] flex items-center gap-2 rounded-full border border-line bg-pop px-2.5 py-1 text-[11px] font-medium text-mist shadow-pop"
    >
      <span
        aria-hidden="true"
        className={`h-1.5 w-1.5 shrink-0 rounded-full ${online ? "bg-accent" : "bg-fog"}`}
      />
      {online ? <span>{t("Reconnecting…")}</span> : <Trans text="Offline — new messages cannot be loaded" />}
    </div>
  );
}
