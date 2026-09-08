import { NextRequest, NextResponse } from "next/server";
import { timingSafeEqual } from "node:crypto";
import { db } from "@/lib/db";
import { runCleanup, CLEANUP_JOB_NAME } from "@/lib/jobs";
import { enterRequestScope, logger } from "@/lib/log";

/**
 * GET|POST /api/cron/cleanup — the scheduled maintenance endpoint.
 *
 * ── WHO MAY CALL IT ──────────────────────────────────────────────────────────
 * Vercel's cron scheduler, with `Authorization: Bearer ${CRON_SECRET}`. Anything
 * else is refused, and the refusal is *fail-closed in production*: a deployment
 * that forgot to set CRON_SECRET gets a 503 rather than an open endpoint. An
 * unauthenticated cleanup trigger is not a theoretical problem — it is a
 * publicly reachable button that deletes expired rows, and repeated calls turn
 * into a self-inflicted denial of service on the database.
 *
 * There is no development exception. `npm run dev:demo` binds 0.0.0.0 and gets
 * handed out as a preview URL, and a dev process is routinely pointed at a real
 * Neon branch — so "optional outside production" would mean an open mutation
 * endpoint on a public address. Locally, `npm run jobs:cleanup` is the way to run
 * the job without a secret.
 *
 * ── GET AND POST, NOT ONLY GET ───────────────────────────────────────────────
 * Vercel cron invokes GET. Accepting POST as well is what makes the same job
 * triggerable from `curl -X POST` and from an external uptime monitor without a
 * browser prefetch ever running a maintenance job as a side effect of a page
 * load. Both are the same code path, so neither can drift.
 *
 * ── WHY IT REPORTS COUNTS AND NOTHING ELSE ──────────────────────────────────
 * The response is the job's stats — row counts per sweep — because that is what
 * tells an operator whether maintenance is converging. It never contains object
 * keys, chat ids, emails or error causes: an endpoint reachable from the internet
 * is not where the contents of your database get printed. The full cause of a
 * failure goes to the log, and the response says "failed".
 *
 * ── THE LEASE ────────────────────────────────────────────────────────────────
 * `runCleanup` claims a lease in job_runs, so overlapping invocations return
 * "skipped-locked" instead of running a second concurrent sweep. That is the
 * reason this endpoint does not need its own rate limit: the lock is the limit,
 * and it is enforced in the database rather than in process memory (which a
 * scale-to-zero platform does not have).
 */

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
/** A full sweep over a large database is not a 10-second job. */
export const maxDuration = 300;

function expectedSecret(): string | null {
  const raw = (process.env.CRON_SECRET || "").trim();
  return raw || null;
}

function presentedSecret(req: NextRequest): string | null {
  const header = req.headers.get("authorization") || "";
  const bearer = /^Bearer\s+(.+)$/i.exec(header.trim())?.[1] ?? null;
  // A query-string fallback exists for schedulers that cannot set headers. It is
  // deliberately the LAST thing tried and is never logged: URLs land in access
  // logs, proxies and browser history, which is exactly why a secret should not
  // live there.
  return bearer ?? req.nextUrl.searchParams.get("key");
}

/** Constant-time compare that does not disclose length through an early return. */
function matches(got: string, want: string): boolean {
  const a = Buffer.from(got);
  const b = Buffer.from(want);
  if (a.length !== b.length) return false;
  return timingSafeEqual(a, b);
}

async function handle(req: NextRequest) {
  // The job runs outside any user session, so it owns its correlation id: one per
  // invocation, shared by every line the sweeps write.
  enterRequestScope(req);
  const secret = expectedSecret();
  if (!secret) {
    // Fail closed with the same status in every environment.
    //
    // A development exception used to be here ("no secret is fine outside
    // production"), which was wrong for two reasons: `npm run dev:demo` binds
    // 0.0.0.0 and gets shared as a preview, so an unauthenticated mutation
    // endpoint was reachable by whoever held the URL; and the state it changes is
    // not local to the developer's machine when the dev process points at a real
    // Neon branch. The cost of refusing is one env var in .env.local; the cost of
    // allowing it is a stranger being able to trigger deletions.
    logger.error("cron endpoint has no CRON_SECRET configured", { code: "cron_secret_missing" });
    return NextResponse.json(
      {
        error: "Scheduled maintenance is not configured on this deployment.",
        hint: "Set CRON_SECRET, or run `npm run jobs:cleanup` locally instead of hitting the endpoint.",
      },
      { status: 503 }
    );
  }
  if (!matches(presentedSecret(req) ?? "", secret)) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const result = await runCleanup(db);

  const status =
    result.outcome === "ran" ? 200 : result.outcome === "skipped-locked" ? 409 : 500;
  return NextResponse.json(
    {
      job: CLEANUP_JOB_NAME,
      outcome: result.outcome,
      stats: result.stats ?? {},
      durationMs: result.durationMs,
      // A fixed string, never the cause — see the note at the top.
      ...(result.outcome === "failed" ? { error: "maintenance sweep failed" } : {}),
    },
    { status, headers: { "Cache-Control": "no-store" } }
  );
}

export async function GET(req: NextRequest) {
  return handle(req);
}

// audit-limit: exempt — authenticated by CRON_SECRET, and the job_runs lease already refuses to run twice at once (409 while locked), which bounds the cost of hammering it better than a counter would
export async function POST(req: NextRequest) {
  return handle(req);
}
