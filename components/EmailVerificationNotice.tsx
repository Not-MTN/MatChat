"use client";

import { Trans as PersianText, useT as usePersianText } from "@/lib/i18n";
import React, { useEffect, useState } from "react";
import { ResendVerificationButton } from "@/components/auth/RecoveryForms";
import { useRealtimeStatus } from "@/lib/realtime-client";

/**
 * The "confirm your email address" nudge.
 *
 * ── WHY A SEPARATE FETCH ────────────────────────────────────────────────────
 * `/api/me` is a profile payload used all over the app; giving it a security
 * flag means every consumer starts treating verification as profile data.
 * `/api/me/email-verification` returns exactly { email, verified, canResend },
 * and this component is the only reader.
 *
 * ── WHY IT IS DISMISSIBLE, NOT BLOCKING ─────────────────────────────────────
 * MatChat does not *require* a verified address to chat (`requireEmailVerification`
 * stays off in lib/auth.ts — flipping it on would lock every existing account
 * out at their next sign-in, since all of them are unverified in the current
 * data). So the honest UI is a persistent, closable notice explaining what
 * verification is FOR — password recovery — rather than a wall that blocks a
 * feature nobody asked to gate.
 *
 * It also disappears by itself once the link is clicked in another tab: the
 * query is refetched on window focus, which costs one request and saves the user
 * from arguing with a stale banner.
 *
 * ── DEMO MODE ───────────────────────────────────────────────────────────────
 * When the deployment has no mail provider (`canResend: false`, e.g. the seeded
 * demo build) the notice says the address cannot be confirmed here at all,
 * instead of offering a button that would fail. A promise you cannot keep is
 * worse than no promise.
 */
export function EmailVerificationNotice() {
  const translateStaticLabel = usePersianText();
  const [state, setState] = useState<{ email: string | null; verified: boolean; canResend: boolean } | null>(
    null
  );
  const [dismissed, setDismissed] = useState(false);
  const status = useRealtimeStatus();

  useEffect(() => {
    let cancelled = false;
    const load = async () => {
      try {
        const res = await fetch("/api/me/email-verification", { cache: "no-store" });
        if (!res.ok) return;
        const json = (await res.json()) as { email?: string | null; verified?: boolean; canResend?: boolean };
        if (!cancelled) {
          setState({ email: json.email ?? null, verified: !!json.verified, canResend: !!json.canResend });
        }
      } catch {
        /* A failed lookup must not nag: leave the banner as it was. */
      }
    };
    void load();
    const onFocus = () => void load();
    window.addEventListener("focus", onFocus);
    return () => {
      cancelled = true;
      window.removeEventListener("focus", onFocus);
    };
  }, []);

  // Re-check when the realtime stream (re)connects: that is exactly when a
  // session may have been refreshed or a verification completed in another tab,
  // and the stream is the app's own "something changed" signal. One extra
  // request per connection, never per event.
  useEffect(() => {
    if (!status) return;
    let cancelled = false;
    void (async () => {
      try {
        const res = await fetch("/api/me/email-verification", { cache: "no-store" });
        if (!res.ok || cancelled) return;
        const json = (await res.json()) as { email?: string | null; verified?: boolean; canResend?: boolean };
        if (!cancelled) setState({ email: json.email ?? null, verified: !!json.verified, canResend: !!json.canResend });
      } catch {
        /* as above: a failed lookup leaves the banner as it was */
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [status]);

  if (dismissed || !state || state.verified) return null;

  return (
    <div
      role="status"
      className="flex flex-wrap items-center gap-x-3 gap-y-2 border-b border-accent/20 bg-accent/[0.07] px-4 py-2.5 text-[13px] text-ink"
    >
      <span className="flex-1">
        {state.email ? (
          <>
            Confirm <span className="font-semibold">{state.email}</span> so we can send you a password reset
            link. Without a verified address there is no way to recover this account.
          </>
        ) : (
          <>Add and confirm an email address so this account can be recovered.</>
        )}
        {!state.canResend && (
          <span className="ms-1 text-mist"><PersianText text={"(This deployment has no email provider configured.)"} /></span>
        )}
      </span>
      {state.canResend && <ResendVerificationButton compact />}
      <button
        type="button"
        onClick={() => setDismissed(true)}
        className="rounded-lg px-2 py-1 text-mist hover:bg-panel-2 hover:text-ink"
        aria-label={translateStaticLabel("Dismiss for now")}
      >
        <PersianText text={"Later"} />
      </button>
    </div>
  );
}
