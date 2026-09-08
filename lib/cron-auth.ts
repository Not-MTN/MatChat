import { NextRequest, NextResponse } from "next/server";
import { timingSafeEqual } from "node:crypto";
import { logger } from "@/lib/log";

/**
 * The one gate every sessionless, mutating cron endpoint stands behind.
 *
 * WHY IT IS SHARED — `/api/cron/cleanup` and `/api/cron/scheduled` are both
 * endpoints that change data with no user in front of them. When that check lived
 * inside one route file, adding the second job meant copying forty lines, and a
 * copied gate is a gate that drifts: the copy that forgets the fail-closed branch
 * is an open mutation endpoint on a public URL. Both endpoints now refuse for
 * exactly the same reasons, in the same order, and the test suite can assert it in
 * one place.
 *
 * ── FAIL CLOSED, IN EVERY ENVIRONMENT ───────────────────────────────────────
 * A development exception used to live in the cleanup route ("no secret is fine
 * outside production"). It was wrong twice: `npm run dev:demo` binds 0.0.0.0 and is
 * handed out as a preview URL, and a dev process is routinely pointed at a real
 * Neon branch — so the "local only" button was reachable by whoever held the URL,
 * against a real database. The cost of refusing is one env var in `.env.local`; the
 * cost of allowing it is a stranger triggering deletions, or deliveries, or both.
 *
 * ── HEADER FIRST, QUERY LAST ────────────────────────────────────────────────
 * `Authorization: Bearer` is the documented way. A `?key=` fallback exists for
 * schedulers that cannot set a header, and it is tried last and never logged:
 * URLs end up in access logs, proxies and browser history, which is precisely why a
 * secret should not live there.
 *
 * ── CONSTANT TIME ───────────────────────────────────────────────────────────
 * The compare is `timingSafeEqual` after an explicit length check. On a public
 * endpoint that a scheduler hits every minute, "how long did the compare take" is
 * not a measurement an attacker gets to make usefully — but a secret compare that
 * is cheap to do right should not be done wrong.
 */
export function requireCronSecret(req: NextRequest, localCommand: string): NextResponse | null {
  const secret = (process.env.CRON_SECRET || "").trim();
  if (!secret) {
    logger.error("cron endpoint has no CRON_SECRET configured", { code: "cron_secret_missing" });
    return NextResponse.json(
      {
        error: "Scheduled jobs are not configured on this deployment.",
        hint: `Set CRON_SECRET, or run \`${localCommand}\` locally instead of hitting the endpoint.`,
      },
      { status: 503 }
    );
  }

  const header = req.headers.get("authorization") || "";
  const bearer = /^Bearer\s+(.+)$/i.exec(header.trim())?.[1] ?? null;
  const presented = bearer ?? req.nextUrl.searchParams.get("key");
  if (presented === null) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const a = Buffer.from(presented);
  const b = Buffer.from(secret);
  // Length is compared before the constant-time call, because timingSafeEqual
  // throws on unequal lengths — and a throw here would answer 500 instead of 401.
  if (a.length !== b.length || !timingSafeEqual(a, b)) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  return null;
}
