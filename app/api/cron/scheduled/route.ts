import { NextRequest, NextResponse } from "next/server";
import { db } from "@/lib/db";
import { enterRequestScope } from "@/lib/log";
import { requireCronSecret } from "@/lib/cron-auth";
import { runScheduledDelivery, SCHEDULED_JOB_NAME } from "@/lib/jobs";

/**
 * GET|POST /api/cron/scheduled — deliver the messages people have queued.
 *
 * Same gate, same response shape and same lease discipline as /api/cron/cleanup
 * (see lib/cron-auth.ts); what differs is only the job it runs and the schedule it
 * is given in vercel.json — every minute rather than hourly, because "send this at
 * 09:00" is a promise about a minute, not about an hour.
 *
 * The response reports counts and nothing else: how many rows were delivered,
 * failed, or reclaimed. It never contains message text, chat ids or the cause of a
 * failure, because a scheduler endpoint is a public URL and a driver error quotes
 * the query it failed on — which here would be a query containing somebody's
 * message. The cause goes to the log with a correlation id.
 *
 * Idempotency is the job's, not the endpoint's: the sweep claims rows in one
 * statement and the send is keyed by the queue row's id, so two overlapping
 * invocations deliver a message once. That is also why this route has no rate
 * limit of its own — the `job_runs` lease answers "already running" with 409.
 */

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
/** A batch of sends, each with a realtime and push fan-out, is not a 10-second job. */
export const maxDuration = 60;

async function handle(req: NextRequest) {
  enterRequestScope(req);
  const refused = requireCronSecret(req, "npm run jobs:scheduled");
  if (refused) return refused;

  const result = await runScheduledDelivery(db);
  const status =
    result.outcome === "ran" ? 200 : result.outcome === "skipped-locked" ? 409 : 500;

  return NextResponse.json(
    {
      job: SCHEDULED_JOB_NAME,
      outcome: result.outcome,
      stats: result.stats ?? {},
      durationMs: result.durationMs,
      ...(result.outcome === "failed" ? { error: "delivery sweep failed" } : {}),
    },
    { status, headers: { "Cache-Control": "no-store" } }
  );
}

export async function GET(req: NextRequest) {
  return handle(req);
}

// audit-limit: exempt — authenticated by CRON_SECRET, and the job_runs lease already refuses to run twice at once (409 while locked); the claim inside the sweep is what makes a repeat call deliver nothing twice
export async function POST(req: NextRequest) {
  return handle(req);
}
