"use client";
import { Trans, useT } from "@/lib/i18n";
import { useEffect, useState } from "react";

/**
 * The install prompt — offered once, at a moment that is not an interruption.
 *
 * ── WHAT WAS WRONG ──────────────────────────────────────────────────────────
 * The manifest has been installable for a while and nothing in the app ever
 * said so. On Android that means the browser's own mini-infobar, which appears
 * at a moment of its choosing, in its own words, and cannot be styled; on iOS
 * it means nothing at all, because Safari has no prompt — the only way in is
 * Share → "Add to Home Screen", which nobody discovers by accident.
 *
 * ── WHY IT IS A STRIP AND NOT A MODAL ──────────────────────────────────────
 * "Install our app" is an advert. It gets one line, at the bottom, dismissible,
 * and it never blocks the thing the person came to do. It also only appears
 * after the app has been used for a while (see `afterMs`) rather than on first
 * paint — a first-run install prompt asks someone to commit to an app they have
 * not used yet.
 *
 * ── WHY iOS GETS A DIFFERENT SENTENCE ──────────────────────────────────────
 * There is no `beforeinstallprompt` on iOS, so a button would be a lie. iOS gets
 * the instruction, in the shape of the icon it is talking about. Everything
 * else gets the real prompt.
 *
 * Dismissal is remembered in localStorage — permanently, not for a day. If
 * somebody says no to an install prompt, asking again is just nagging.
 */
const DISMISS_KEY = "matchat.install.dismissed";

type PromptEvent = Event & { prompt: () => Promise<void>; userChoice?: Promise<{ outcome: string }> };

export function InstallPrompt({ afterMs = 90_000 }: { afterMs?: number }) {
  const t = useT();
  const [deferred, setDeferred] = useState<PromptEvent | null>(null);
  const [iosHint, setIosHint] = useState(false);
  const [show, setShow] = useState(false);

  useEffect(() => {
    let dismissed = true;
    try {
      dismissed = localStorage.getItem(DISMISS_KEY) === "1";
    } catch {
      /* storage off: treat as dismissed rather than nag every load */
    }
    if (dismissed) return;

    // Already installed: a standalone display mode means this IS the app.
    const standalone =
      window.matchMedia?.("(display-mode: standalone)").matches ||
      (navigator as Navigator & { standalone?: boolean }).standalone === true;
    if (standalone) return;

    const onBeforeInstall = (event: Event) => {
      // Chrome fires this when it decides the app is installable. Preventing the
      // default keeps its own mini-infobar away so ours is the only one.
      event.preventDefault();
      setDeferred(event as PromptEvent);
    };
    window.addEventListener("beforeinstallprompt", onBeforeInstall);

    const ua = navigator.userAgent;
    // iPadOS 13+ reports as a Mac; the touch points are what give it away.
    const isIos = /iPad|iPhone|iPod/.test(ua) || (/Macintosh/.test(ua) && navigator.maxTouchPoints > 1);
    // Set on a timer rather than synchronously: the effect's job is to subscribe
    // and schedule, and React's rule against setState-in-effect-body exists
    // because a synchronous write cascades a second render for something that
    // is not derived from this render at all. A zero-delay timer is honest
    // about that — and the strip appears 90 s later anyway.
    const iosTimer = isIos ? window.setTimeout(() => setIosHint(true), 0) : null;

    // A timer, not a render-time decision: the point is that it is LATE.
    const timer = window.setTimeout(() => setShow(true), afterMs);

    return () => {
      window.removeEventListener("beforeinstallprompt", onBeforeInstall);
      window.clearTimeout(timer);
      if (iosTimer !== null) window.clearTimeout(iosTimer);
    };
  }, [afterMs]);

  const dismiss = () => {
    setShow(false);
    try {
      localStorage.setItem(DISMISS_KEY, "1");
    } catch {
      /* nothing to remember it with; it will reappear next session */
    }
  };

  const install = async () => {
    if (!deferred) return;
    try {
      await deferred.prompt();
      await deferred.userChoice;
    } catch {
      /* the prompt can be refused; that is not an error worth showing */
    }
    dismiss();
  };

  if (!show) return null;
  // Nothing to offer: no saved prompt (desktop Firefox, iOS) and no iOS hint.
  if (!deferred && !iosHint) return null;

  return (
    <div
      role="status"
      data-install-prompt=""
      className="fixed inset-x-2 bottom-2 z-[85] mx-auto mb-[var(--mc-mini-player-b,0px)] flex max-w-md items-center gap-3 rounded-[var(--radius-md)] border border-line bg-pop px-3 py-2 shadow-pop sm:inset-x-auto sm:end-3"
    >
      <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-[10px] bg-accent text-white">
        <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <path d="M12 3v12M7 10l5 5 5-5M4 21h16" />
        </svg>
      </span>
      <p className="min-w-0 flex-1 text-[12px] leading-snug text-ink">
        {deferred ? (
          <Trans text="Add MatChat to your home screen for quick access." />
        ) : (
          <Trans text="Add to Home Screen: Share → “Add to Home Screen”." />
        )}
      </p>
      {deferred ? (
        <button
          type="button"
          onClick={() => void install()}
          className="shrink-0 rounded-full bg-accent px-3 py-1 text-[12px] font-semibold text-white transition-colors hover:bg-accent-strong"
        >
          {t("Install")}
        </button>
      ) : null}
      <button
        type="button"
        onClick={dismiss}
        aria-label={t("Not now")}
        className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full text-fog transition-colors hover:bg-hover-2 hover:text-ink"
      >
        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" aria-hidden="true">
          <path d="M18 6 6 18M6 6l12 12" />
        </svg>
      </button>
    </div>
  );
}
