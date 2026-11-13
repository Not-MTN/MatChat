import { NextRequest, NextResponse } from "next/server";
import { eq, gt, sql } from "drizzle-orm";
import { db } from "@/lib/db";
import { forbidden, gateTwoStep, requireUser, unauthorized } from "@/lib/api";
import { can, getPlatformRole } from "@/lib/permissions";
import { currentRequestId, metricsSnapshot } from "@/lib/log";
import { subscriberCount } from "@/lib/realtime";
import { blobUsageReport } from "@/lib/storage";
import { CLEANUP_JOB_NAME, CLEANUP_SWEEPS } from "@/lib/jobs";
import { jobRuns, messages, pushSubscriptions, sessions, users } from "@/db/schema";

/**
 * GET /api/staff/ops — the staff health page (backlog 5.11).
 *
 * ── WHY IT IS NOT /api/health ───────────────────────────────────────────────
 * `/api/health` is a liveness probe: unauthenticated, coarse, cheap, and safe to
 * hit from a monitor every ten seconds. This is the opposite on all four counts.
 * It reads the job table, walks the blob ledger and reports per-instance stream
 * counts — work that would be wasteful in a probe and numbers that would be a
 * map of the deployment in a public response. Two questions, two routes.
 *
 * ── WHY THE NUMBERS ARE SHAPED THE WAY THEY ARE ─────────────────────────────
 *   • error rate   — `metricsSnapshot()` counters are per-process and reset on
 *                    deploy. That is stated in the payload (`since`) instead of
 *                    being dressed up as a global figure, because an operator
 *                    who believes these are totals will misread a healthy box.
 *   • connections  — the number of SSE subscribers this instance is holding.
 *   • job lag      — how long ago the cleanup job last finished, plus anything
 *                    still holding its lease. A job that has stopped is the one
 *                    failure mode where every other number here looks fine.
 *   • blob usage   — the same ledger `/api/health` reports, per store.
 *
 * Deliberately absent: any secret value, any user's content, and any per-user
 * metric. A health page answers "is the machine well", not "what are people
 * saying" — and the second question already has a place, behind its own gate.
 */
export const dynamic = "force-dynamic";

/** Counters that mean "the app is in trouble", grouped for the error-rate tile. */
const ERROR_COUNTER_PREFIXES = ["job.failed", "storage.blob_store_failed", "storage.blob_ledger_failed", "owner_bootstrap.failed"];

function summariseErrors(counters: Record<string, number>) {
  const byKind: Record<string, number> = {};
  let total = 0;
  for (const [key, value] of Object.entries(counters)) {
    if (!ERROR_COUNTER_PREFIXES.some((p) => key.startsWith(p))) continue;
    byKind[key] = value;
    total += value;
  }
  return {
    total,
    byKind,
    requests: null,
    /** HTTP request totals are not instrumented, so no rate can be calculated. */
    rate: null,
  };
}

async function jobHealth() {
  try {
    const [row] = await db
      .select({
        name: jobRuns.name,
        lastStartedAt: jobRuns.lastStartedAt,
        lastFinishedAt: jobRuns.lastFinishedAt,
        lastError: jobRuns.lastError,
        consecutiveFailures: jobRuns.consecutiveFailures,
        lockedUntil: jobRuns.lockedUntil,
        lockedBy: jobRuns.lockedBy,
        totalRuns: jobRuns.totalRuns,
      })
      .from(jobRuns)
      .where(eq(jobRuns.name, CLEANUP_JOB_NAME))
      .limit(1);
    if (!row) {
      return {
        name: CLEANUP_JOB_NAME,
        hasRun: false,
        /** Never having run is itself the finding — a cron nobody configured. */
        lagSeconds: null,
        sweeps: CLEANUP_SWEEPS.length,
        running: false,
        lastError: null,
        consecutiveFailures: 0,
        totalRuns: 0,
      };
    }
    const finished = row.lastFinishedAt ? row.lastFinishedAt.getTime() : null;
    return {
      name: row.name,
      hasRun: finished !== null || row.lastStartedAt !== null,
      lagSeconds: finished === null ? null : Math.max(0, Math.round((Date.now() - finished) / 1000)),
      sweeps: CLEANUP_SWEEPS.length,
      running: !!row.lockedUntil && row.lockedUntil.getTime() > Date.now(),
      lockedBy: row.lockedBy ?? null,
      lastStartedAt: row.lastStartedAt?.toISOString() ?? null,
      lastFinishedAt: row.lastFinishedAt?.toISOString() ?? null,
      lastError: row.lastError ?? null,
      consecutiveFailures: row.consecutiveFailures ?? 0,
      totalRuns: row.totalRuns ?? 0,
    };
  } catch {
    // A missing table during a first deploy must not turn the health page into
    // an error page — the point of this page is to be readable when things are
    // wrong, so an unreadable database is reported as an absence.
    return { name: CLEANUP_JOB_NAME, hasRun: false, lagSeconds: null, sweeps: CLEANUP_SWEEPS.length, running: false, unavailable: true };
  }
}

async function counts() {
  try {
    const [[u], [m], [active], [push]] = await Promise.all([
      db.select({ n: sql<number>`count(*)::int` }).from(users),
      db.select({ n: sql<number>`count(*)::int` }).from(messages),
      db
        .select({ n: sql<number>`count(*)::int` })
        .from(sessions)
        .where(gt(sessions.expiresAt, new Date())),
      db
        .select({ n: sql<number>`count(*)::int` })
        .from(pushSubscriptions),
    ]);
    return {
      users: u?.n ?? 0,
      messages: m?.n ?? 0,
      liveSessions: active?.n ?? 0,
      pushEndpoints: push?.n ?? 0,
    };
  } catch {
    return null;
  }
}

async function blobStores() {
  try {
    const report = await blobUsageReport();
    return report.map((r) => ({
      store: r.store,
      auth: r.auth,
      usedMb: Math.round((r.bytes / 1024 / 1024) * 10) / 10,
      capacityMb: Number.isFinite(r.capacityBytes) ? Math.round(r.capacityBytes / 1024 / 1024) : null,
      full: !!r.fullAt,
      reconciledAt: r.reconciledAt ? r.reconciledAt.toISOString() : null,
    }));
  } catch {
    return [];
  }
}

export async function GET(req: NextRequest) {
  const user = await requireUser(req);
  if (!user) return unauthorized();
  const locked = await gateTwoStep(req, user.id);
  if (locked) return locked;

  const role = await getPlatformRole(db, user.id);
  // `staff.read` — the same rung that can already see who holds power. An ops
  // page about the deployment is not more sensitive than the roster.
  if (!can(role, "staff.read")) return forbidden();

  const snapshot = metricsSnapshot();
  const startedAt = Date.now() - Math.round(process.uptime() * 1000);

  const body = {
    generatedAt: new Date().toISOString(),
    requestId: currentRequestId() ?? null,
    /**
     * The window these counters cover. Per-process and deploy-scoped, so it is
     * reported rather than implied — see the note at the top.
     */
    since: new Date(startedAt).toISOString(),
    instance: {
      uptimeSeconds: Math.round(process.uptime()),
      nodeEnv: process.env.NODE_ENV ?? "unknown",
      /** Live SSE subscribers held by THIS instance. Not a global count. */
      streamConnections: subscriberCount(),
    },
    errors: summariseErrors(snapshot.counters),
    timings: snapshot.durations,
    jobs: await jobHealth(),
    counts: await counts(),
    storage: await blobStores(),
  };

  return NextResponse.json(body, { headers: { "Cache-Control": "no-store" } });
}

