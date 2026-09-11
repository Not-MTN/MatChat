import { NextRequest, NextResponse } from "next/server";
import { db } from "@/lib/db";
import { requireCronSecret } from "@/lib/cron-auth";
import { enterRequestScope } from "@/lib/log";
import { runScheduledSends, SCHEDULED_JOB_NAME } from "@/lib/scheduled";

/**
 * GET|POST /api/cron/scheduled — deliver the messages whose time has come.
 *
 * This is the half of scheduled sending that makes the feature real: queueing a
 * message writes a row, and this endpoint is what turns that row into a message.
 * Point a scheduler at it every minute.
 *
 * ── WHY IT IS A SEPARATE JOB FROM /api/cron/cleanup ──────────────────────────
 * Different cadence and different consequences. Cleanup is a sweep that can run
 * hourly and loses nothing by being late; this delivers things people are waiting
 * for, so it runs often and is cheap when the queue is empty. They share the
 * authentication gate (lib/cron-auth.ts) precisely so that "is this the
 * scheduler" has one answer rather than two that can drift.
 *
 * ── DELAY IS BOUNDED BY THE SCHEDULER, NOT BY THIS CODE ──────────────────────
 * A row is delivered on the first run after its time arrives. On a one-minute
 * schedule that is up to a minute late, which is what "send this at nine" means
 * in practice; a deployment that needs it tighter points a scheduler at this
 * endpoint more often. Nothing here polls or sleeps, so there is no long-lived
 * process to keep warm on a scale-to-zero platform.
 *
 * ── THE LEASE ────────────────────────────────────────────────────────────────
 * Overlapping invocations return 409 rather than both sending the same rows. A
 * duplicated message is the one failure a scheduler must never have, and the
 * lease is enforced in the database rather than in process memory — which a
 * scale-to-zero platform does not have.
 */

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
/** A batch is small, but a slow database should not turn into a timeout. */
export const maxDuration = 120;

async function handle(req: NextRequest) {
  enterRequestScope(req);

  const refused = requireCronSecret(req, "npm run jobs:scheduled");
  if (refused) return refused;

  const result = await runScheduledSends(db);
  const status =
    result.outcome === "ran" ? 200 : result.outcome === "skipped-locked" ? 409 : 500;

  return NextResponse.json(
    {
      job: SCHEDULED_JOB_NAME,
      outcome: result.outcome,
      // Counts only. Never the message text or who it was for: this response can
      // end up in a scheduler's log, and the queue is other people's words.
      stats: result.stats ?? {},
      durationMs: result.durationMs,
      ...(result.outcome === "failed" ? { error: "scheduled send run failed" } : {}),
    },
    { status, headers: { "Cache-Control": "no-store" } }
  );
}

export async function GET(req: NextRequest) {
  return handle(req);
}

// audit-limit: exempt — authenticated by CRON_SECRET, and the job_runs lease refuses to run twice at once (409 while locked), which bounds the cost of hammering it better than a counter would
export async function POST(req: NextRequest) {
  return handle(req);
}
