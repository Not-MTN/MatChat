"use client";
import React from "react";
import { useOfficialCheck } from "@/lib/staff";

/**
 * The official tick — the account the deployment itself stands behind.
 *
 * ── WHAT IT MEANS, AND WHAT IT MUST NOT ─────────────────────────────────────
 * One tick, one meaning: this is the owner of this installation (see VERIFIED_ROLE
 * in lib/platform-roles.ts). It is not "verified email" — that is a separate,
 * already-shipped fact (`emailVerified`, surfaced as a nudge, not a badge), and the
 * two must never share a glyph, or the badge becomes a reward an account can earn by
 * confirming an inbox. Nor is it "staff": curators and admins have power and
 * deliberately no public marker, because publishing a roster is publishing a target
 * list.
 *
 * ── WHY IT IS RENDER-ONLY ───────────────────────────────────────────────────
 * This component answers "should I draw a badge", from the cached set in
 * lib/staff.ts. It never decides anything about authority, and nothing may be
 * gated on it — a route that trusts a client-rendered tick is the vulnerability
 * this file's existence would create. The tick is also keyed by id OR handle, which
 * is why a search hit with no id still gets it.
 *
 * ── ACCESSIBILITY ───────────────────────────────────────────────────────────
 * Decorative SVG, real text: `aria-label` names it, and `<title>` makes screen
 * readers and the browser tooltip agree that this means "Official MatChat account"
 * rather than "verified", "staff", or nothing at all.
 */
export function VerifiedTick({
  title = "Official MatChat account",
  className = "",
  size = 15,
}: {
  title?: string;
  className?: string;
  size?: number;
}) {
  return (
    <svg
      viewBox="0 0 24 24"
      width={size}
      height={size}
      role="img"
      aria-label={title}
      className={`mc-verified-tick inline-block shrink-0 align-[-2px] ${className}`}
      data-verified-tick=""
    >
      <title>{title}</title>
      {/*
        A scalloped seal with a check cut OUT of it (one path, `evenodd`), which is
        what makes it theme-proof: the check is the surface behind the badge showing
        through, so it cannot pick the wrong colour between a message bubble, a
        popover and the light theme. That is also why there are no two stacked
        paths here — a filled-in check is a second colour to keep in sync forever.

        The geometry is a 12-bump seal (outer r=10.6, inner r=8.9) on a 24 box, and
        a check scaled 0.55 about the centre; it sits inside the inner radius, so it
        never touches a scallop at any rendered size.
      */}
      <path
        fill="currentColor"
        fillRule="evenodd"
        d="M12 1.4L14.3 3.4L17.3 2.82L18.29 5.71L21.18 6.7L20.6 9.7L22.6 12L20.6 14.3L21.18 17.3L18.29 18.29L17.3 21.18L14.3 20.6L12 22.6L9.7 20.6L6.7 21.18L5.71 18.29L2.82 17.3L3.4 14.3L1.4 12L3.4 9.7L2.82 6.7L5.71 5.71L6.7 2.82L9.7 3.4ZM10.35 14.29L8.06 12L7.28 12.78L10.35 15.85L16.95 9.25L16.17 8.47Z"
      />
    </svg>
  );
}

/**
 * The tick, only when the account in question actually has it — so a caller passes
 * an id (or a handle) and gets nothing at all for everybody else. Renders no
 * wrapper, no gap, no space for a member: an absent badge must cost zero layout.
 */
export function OfficialMark({
  id,
  className = "",
  size = 15,
  title,
}: {
  id?: string | null;
  className?: string;
  size?: number;
  title?: string;
}) {
  const isOfficial = useOfficialCheck();
  if (!id || !isOfficial(id)) return null;
  return <VerifiedTick size={size} className={className} title={title} />;
}
