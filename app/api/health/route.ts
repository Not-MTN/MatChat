import { currentRequestId, enterRequestScope, logger, metricsSnapshot } from "@/lib/log";
import { timingSafeEqual } from "node:crypto";
import { NextRequest, NextResponse } from "next/server";
import { emailStatus } from "@/lib/email";
import { blobEnvName, blobUsageReport, storeAuthKind, storeEnvSource } from "@/lib/storage";

async function blobStoreLines(): Promise<
  Array<{
    store: string;
    /** The variable that configured the store: its token, or its id (OIDC). */
    env: string;
    /** How the store is held — "token" (read-write token) or "oidc" (store id + Vercel's runtime token). */
    auth: "token" | "oidc" | null;
    usedMb: number;
    capacityMb: number | null;
    percent: number | null;
    full: boolean;
    reconciledAt: string | null;
  }>
> {
  try {
    const report = await blobUsageReport();
    return report.map((r) => {
      const capacityMb = Number.isFinite(r.capacityBytes) ? Math.round(r.capacityBytes / 1024 / 1024) : null;
      const usedMb = Math.round((r.bytes / 1024 / 1024) * 10) / 10;
      const ref = { pool: r.pool, index: r.index };
      return {
        store: r.store,
        env: storeEnvSource(ref) ?? blobEnvName(ref, "READ_WRITE_TOKEN"),
        auth: r.auth,
        usedMb,
        capacityMb,
        percent: capacityMb ? Math.round((usedMb / capacityMb) * 100) : null,
        full: !!r.fullAt,
        reconciledAt: r.reconciledAt ? r.reconciledAt.toISOString() : null,
      };
    });
  } catch {
    return [];
  }
}

// Environment-dependent response: must never be pre-rendered at build time.
export const dynamic = "force-dynamic";

/**
 * GET /api/health — liveness for monitors, diagnostics for operators.
 *
 * ── WHAT THIS ROUTE USED TO LEAK ────────────────────────────────────────────
 * It answered anonymous requests with the resolved `baseURL`, the whole
 * `trustedOrigins` list, which Vercel hostnames were set, and the raw driver
 * error from a failed connection attempt. That is a free map of the deployment:
 * an attacker learns the exact origin to spoof for a CSRF attempt, which
 * preview URL family exists, and (from the error text) details of a database
 * host. A status page does not need any of that to be useful.
 *
 * ── WHAT IT ANSWERS NOW ─────────────────────────────────────────────────────
 * Public: liveness plus coarse, non-actionable state — enough for an uptime
 * monitor to alert and for the login page to notice the seeded demo database.
 * Full diagnostics: only when `NODE_ENV !== "production"`, or when a caller
 * presents `x-health-token: $HEALTH_REPORT_TOKEN` (compare is constant-time).
 *
 * The database error string is logged server-side (where it belongs) and never
 * returned. Presence booleans for secrets are never returned at all in either
 * mode: "the signing key is missing" is an announcement that this deployment
 * can be forged, and the operator learns that from the startup failure instead.
 */

/**
 * Constant-time compare that does not disclose length through an early exit:
 * a wrong-length guess still burns a comparison so "too short" and "wrong"
 * take the same time.
 */
function tokenMatches(got: string, expected: string): boolean {
  const a = Buffer.from(got);
  const b = Buffer.from(expected);
  if (a.length !== b.length) {
    timingSafeEqual(b, b);
    return false;
  }
  return timingSafeEqual(a, b);
}

type DbState = "ok" | "demo" | "missing" | "error" | "missing_tables";

export async function GET(req: NextRequest) {
  // Bind the correlation id by hand: /api/health is deliberately reachable without a
  // session, so it never passes through the gate in lib/api.ts where the id is
  // normally minted — and a failed probe is exactly the log line you want to be
  // able to tie to the request that asked for it.
  enterRequestScope(req);
  const hasDbUrl = !!process.env.DATABASE_URL;
  const isProduction = process.env.NODE_ENV === "production";

  // The dev/demo fallback may have installed a seeded in-memory Postgres
  // (instrumentation.ts). That is a healthy database for a preview, so report
  // it as such rather than telling the operator to "fix" it.
  const demoHandle = (globalThis as Record<string, unknown>)["__MATCHAT_DEMO_DB__"];
  const demoActive = !hasDbUrl && demoHandle !== undefined;

  let db: DbState = demoActive ? "ok" : hasDbUrl ? "error" : "missing";
  // Kept out of the response body — see the note at the top.
  let dbErrorDetail: string | null = null;

  if (hasDbUrl) {
    try {
      const raw = process.env.DATABASE_URL!;
      const sanitized = raw
        .trim()
        .replace(/^["'`]/, "")
        .replace(/["'`]$/, "")
        .replace(/&amp;/g, "&")
        .replace(/\s+/g, "");
      // Import inside the handler: a missing driver must not make this route
      // (and therefore the whole build graph) unimportable.
      const { neon } = await import("@neondatabase/serverless");
      const sql = neon(sanitized);
      await sql`SELECT 1 as ok`;
      const tbl = await sql`SELECT to_regclass('public.users') as t`;
      const usersExists = (tbl as unknown as { t: string | null }[])?.[0]?.t !== null;
      db = usersExists ? "ok" : "missing_tables";
      if (!usersExists) dbErrorDetail = "public.users not found — run `npm run db:push`";
    } catch (e) {
      db = "error";
      dbErrorDetail = e instanceof Error ? e.message : String(e);
      // Full cause in the runtime log, never in the body.
      logger.error("health database probe failed", e, { code: "health_probe_failed" });
    }
  }

  const authorized = (() => {
    const expected = (process.env.HEALTH_REPORT_TOKEN || "").trim();
    if (!expected) return false;
    const got =
      req.headers.get("x-health-token") ??
      req.headers.get("authorization")?.replace(/^Bearer\s+/i, "") ??
      "";
    return tokenMatches(got, expected);
  })();

  const body: Record<string, unknown> = {
    ok: db === "ok",
    checks: {
      DATABASE_URL: db === "ok" && demoActive ? "demo" : db,
    },
  };

  if (!isProduction || authorized) {
    // Diagnostics. Note what is *not* here: no secret values, no
    // secret-presence booleans, no origin list, no connection strings.
    body.diagnostics = {
      nodeEnv: process.env.NODE_ENV ?? "unknown",
      demoDatabase: demoActive,
      migrationsApplied: db !== "missing_tables",
      email: emailStatus(),
      cron: {
        configured: !!process.env.CRON_SECRET?.trim(),
      },
      storage: {
        backendHint: process.env.STORAGE_BACKEND ?? "auto",
        s3: !!(process.env.STORAGE_BUCKET && process.env.STORAGE_ACCESS_KEY_ID),
        // Configured by token or, on Vercel, by store id (OIDC) — presence only,
        // never a credential value.
        blob: storeAuthKind({ pool: "primary", index: 1 }) !== null,
        songsBlob: storeAuthKind({ pool: "songs", index: 1 }) !== null,
        // One line per configured Vercel Blob store: how full the app believes
        // it is (lib/blob-usage.ts ledger), against its budget. Answers "which
        // store is about to fill up" without opening the Vercel dashboard.
        blobStores: await blobStoreLines(),
      },
      // Per-instance counters, in-process only (see lib/log.ts): two calls to this
      // route on two instances are not a sum, and they reset on every deploy. That
      // is enough to answer "is anything being refused, retried or falling back"
      // while debugging a live box, which is the whole reason it is here.
      metrics: metricsSnapshot(),
      logLevel: process.env.MATCHAT_LOG_LEVEL ?? (isProduction ? "info" : "debug"),
      uptimeSeconds: Math.round(process.uptime()),
      // Lets an operator match this response to the JSON lines the request wrote.
      requestId: currentRequestId() ?? null,
      // Only meaningful, and only safe, in development: what the operator
      // misconfigured. Never in production.
      ...(isProduction ? {} : { databaseErrorDetail: dbErrorDetail }),
    };
  } else if (db !== "ok" && dbErrorDetail) {
    // A production monitor still gets an actionable *category*, not the cause.
    body.hint =
      db === "missing"
        ? "DATABASE_URL is not set."
        : db === "missing_tables"
          ? "Database is empty — apply the migrations."
          : "Database unreachable.";
  }

  // 503 when unhealthy so uptime checks and `vercel deploy` guards can alert.
  return NextResponse.json(body, {
    status: db === "ok" ? 200 : 503,
    headers: { "Cache-Control": "no-store" },
  });
}
