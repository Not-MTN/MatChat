"use client";
import { useEffect } from "react";

/**
 * The line between one signed-in account and the next.
 *
 * ── THE BUG THIS EXISTS FOR ────────────────────────────────────────────────
 * Signing in and signing out used to be `router.push(...)` — an in-page
 * navigation. That keeps the document alive, and with it everything the
 * previous account had loaded into memory: the TanStack Query cache (created
 * once per tab in components/providers.tsx, which wraps the login screen too),
 * the realtime stream, the typing store, the player.
 *
 * So on a shared browser: A signs out, B signs in on the same tab, and B's
 * screen is painted from A's cache — A's chat list, and A's conversations if B
 * opens one — until B's own requests come back. The server was never fooled
 * (it answered 403 for A's chats), but the pixels were already on B's screen.
 * On a slow connection or a cold start that is seconds, not a flash.
 *
 * The same in-page navigation is what left realtime dead after every sign-in:
 * the stream had been opened, and refused, on the login screen, and nothing in
 * a document that never reloads asked for it again.
 *
 * ── THE RULE ───────────────────────────────────────────────────────────────
 * When the signed-in account changes, the document is replaced. Not "the
 * caches we remembered to clear are cleared" — every module-level variable,
 * every store and every component state goes at once, including the ones
 * added next year by somebody who has never read this file. A full page load
 * at the one moment a person expects to wait is a small price for that.
 *
 * `replace`, not `assign`: the login form should not sit behind the app in
 * history, and the app should not sit behind the login form.
 */

/**
 * Bumped on every sign-in and sign-out in this browser. Other tabs (and pages
 * restored from the back/forward cache) compare it with the value they loaded
 * under; a difference means their account is no longer the browser's account.
 *
 * It names no user and holds no secret — only "something changed, at about
 * this time" — so it is safe in localStorage, which is what lets other tabs
 * hear about it through the `storage` event.
 */
export const AUTH_EPOCH_KEY = "matchat:auth:epoch";

/**
 * The two navigations this module performs, behind one object.
 *
 * A seam, and only that: jsdom cannot navigate, so scripts/ui-verify.ts swaps
 * these for recorders to assert WHERE the app goes and WHEN it reloads. The
 * app itself never replaces them.
 */
export const authNavigation = {
  replace: (path: string): void => window.location.replace(path),
  reload: (): void => window.location.reload(),
};

/**
 * The path a post-auth navigation may go to: a root-relative path on this
 * site, or "/". One leading slash and not a second slash or backslash after
 * it — browsers read `/\host` as `//host`, which is another site.
 */
export function safeLeaveTarget(target: string): string {
  return /^\/(?![/\\])/.test(target) ? target : "/";
}

function readAuthEpoch(): string | null {
  try {
    return window.localStorage.getItem(AUTH_EPOCH_KEY);
  } catch {
    // Storage disabled (private mode, strict settings): this tab still gets a
    // fresh document below; only the cross-tab notice is lost.
    return null;
  }
}

function bumpAuthEpoch(): void {
  try {
    window.localStorage.setItem(AUTH_EPOCH_KEY, `${Date.now()}.${Math.random().toString(36).slice(2, 10)}`);
  } catch {
    /* as above */
  }
}

/**
 * Leave this document because the signed-in account just changed.
 *
 * Call it AFTER the sign-in or sign-out request has completed, with a path on
 * this site. Anything that is not a plain root-relative path goes to "/" — the
 * login page passes a `?redirect=` value through here, and although
 * lib/safe-redirect.ts has already vetted it, a navigation sink should not
 * depend on every caller remembering to.
 */
export function leaveAfterAuthChange(target: string): void {
  bumpAuthEpoch();
  authNavigation.replace(safeLeaveTarget(target));
}

/**
 * Reload this document if the browser's account changed underneath it.
 *
 * Mounted once in the authenticated shell (components/AppSessionBridge.tsx).
 * It covers the two ways a document can outlive its account without anybody
 * navigating in it:
 *
 *   • another tab signed out, or signed in as someone else — heard through
 *     the `storage` event, which fires in every OTHER tab of the origin;
 *   • the browser restored this page from its back/forward cache after the
 *     account changed — `pageshow` with `persisted`, the only event a frozen
 *     page is given on the way back.
 *
 * Reloading is the right answer in both: the server then decides what this
 * tab may show, which is the only place that decision is ever correct.
 */
export function useAccountChangeGuard(): void {
  useEffect(() => {
    const loadedUnder = readAuthEpoch();
    const reloadIfChanged = () => {
      if (readAuthEpoch() !== loadedUnder) authNavigation.reload();
    };
    const onStorage = (event: StorageEvent) => {
      if (event.key === AUTH_EPOCH_KEY) reloadIfChanged();
    };
    const onPageShow = (event: PageTransitionEvent) => {
      if (event.persisted) reloadIfChanged();
    };
    window.addEventListener("storage", onStorage);
    window.addEventListener("pageshow", onPageShow);
    return () => {
      window.removeEventListener("storage", onStorage);
      window.removeEventListener("pageshow", onPageShow);
    };
  }, []);
}
