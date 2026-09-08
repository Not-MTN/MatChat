import { logger } from "@/lib/log";
import { assertAuthSecretConfigured } from "@/lib/secrets";

/**
 * Next.js instrumentation (runs once, and is awaited before the server handles
 * requests).
 *
 * ── FAIL CLOSED FIRST ───────────────────────────────────────────────────────
 * `register()` is awaited before the server accepts a single request, so it is
 * the right place to refuse to boot. The assertion at the top checks the
 * authentication signing key: previously a production deploy without
 * BETTER_AUTH_SECRET started happily and signed every session cookie with a
 * value committed to this repository. That is not a warning condition, it is an
 * authentication bypass, so it now throws and the deployment reports
 * unhealthy instead of silently minting forgeable sessions.
 *
 * `next build` is exempt (NEXT_PHASE=phase-production-build): a build
 * prerenders pages that import lib/auth.ts and signs nothing, so demanding the
 * secret there would only break CI. See lib/secrets.ts.
 *
 * When no DATABASE_URL is configured we boot an in-memory, pre-seeded Postgres
 * (PGlite) and stash it on globalThis, where lib/db picks it up the first time
 * a real query runs. This lets the whole UI be explored locally / in a preview
 * without a Neon connection:
 *   • explicitly with MATCHAT_DEMO=1 (`npm run dev:demo`), or
 *   • automatically in development (`npm run dev`) — a missing DATABASE_URL
 *     must never again leave the app with an inert db stub, because that is
 *     exactly what makes "log in" and "send a file" fail with no useful error.
 *
 * Production is untouched: `next build` / `next start` run with
 * NODE_ENV=production and never boot the demo database. If DATABASE_URL is
 * missing there, the app still fails loudly (health route 503, layout redirect)
 * instead of pretending data exists.
 *
 * IMPORTANT: do NOT import @/lib/db here. Doing so would snapshot `db` (an
 * inert stub) before the demo handle is installed.
 */
export async function register() {
  // Demo booting needs Node APIs (fs + PGlite), so only run in the Node.js
  // runtime. The Edge copy of instrumentation does nothing.
  if (process.env.NEXT_RUNTIME === "edge") return;

  // Refuse to serve traffic without a real signing key (throws in production;
  // in development the caller gets a random per-process key instead).
  assertAuthSecretConfigured();
  if (process.env.DATABASE_URL) return;

  const explicitlyRequested = process.env.MATCHAT_DEMO === "1";
  // Local dev / previews fall back automatically; production never does.
  const devFallback = process.env.NODE_ENV !== "production";
  if (!explicitlyRequested && !devFallback) return;

  try {
    const { bootstrapDemo } = await import("@/lib/demo-db");
    const db = await bootstrapDemo();
    (globalThis as Record<string, unknown>)["__MATCHAT_DEMO_DB__"] = db;
    // Warn, not info, when production asked for this: a deployment serving seeded
    // demo accounts is either a preview (fine) or a forgotten env var (in which
    // case every row disappears on the next restart, quietly). The difference is
    // worth being above the noise floor, and only MATCHAT_LOG_LEVEL=error silences it.
    logger[process.env.NODE_ENV === "production" ? "warn" : "info"](
      explicitlyRequested
        ? "demo database ready (seeded in-memory PGlite)"
        : "DATABASE_URL is not set — booted the seeded in-memory demo database (dev fallback); set DATABASE_URL for real persistence",
      { code: "demo_db_ready", production: process.env.NODE_ENV === "production" }
    );
  } catch (err) {
    logger.error("failed to boot the demo database", err, { code: "demo_db_failed" });
  }

  startMaintenanceLoop();
}

/**
 * Opt-in in-process maintenance loop.
 *
 * The primary trigger for the cleanup job is the platform's scheduler (a Vercel
 * cron, see vercel.json), which is the right tool: it runs whether or not anyone
 * is loading the site, and it costs nothing per invocation. This loop exists for
 * the hosts that have no scheduler at all — a single container, a VM behind
 * nginx, someone's long-running `npm start` — where "expired media is deleted
 * eventually" would otherwise mean "never".
 *
 * Three properties make it safe to leave on beside a real cron:
 *   • Off unless MATCHAT_RUN_JOBS_IN_PROCESS=1. No surprise background work.
 *   • Never on Vercel, even if the variable is set: platform functions are frozen
 *     between requests, so a timer there is a timer that fires late or never and
 *     a job that starts inside a request's budget. Cron is the only correct answer.
 *   • Claims the same database lease as the HTTP endpoint, so an overlap is
 *     skipped rather than duplicated. That is the whole reason the lease lives in
 *     a table instead of in process memory.
 */
function startMaintenanceLoop() {
  if (process.env.MATCHAT_RUN_JOBS_IN_PROCESS !== "1") return;
  if (process.env.VERCEL) {
    logger.warn(
          "MATCHAT_RUN_JOBS_IN_PROCESS is set but this is Vercel — the in-process loop is ignored; schedule the endpoints from outside instead (docs/JOB_SCHEDULING.md explains why Vercel's own cron is not the default here)",
          { code: "jobs_loop_refused" }
        );
    return;
  }
  const env = process.env as Record<string, string | undefined>;
  if (process.env.NODE_ENV === "production" && !process.env.DATABASE_URL) {
    // No database to prune; the demo handle would only delete demo rows.
    return;
  }
  const minutes = Math.max(5, Number(env.MATCHAT_JOB_INTERVAL_MINUTES) || 60);

  // Kept off the request path entirely: a dynamic import means a failure in the
  // job module can never break the boot sequence that awaits this function.
  void import("@/lib/jobs")
    .then(({ runCleanup, runScheduledDelivery }) =>
      import("@/lib/db").then(({ db }) => ({ runCleanup, runScheduledDelivery, db }))
    )
    .then(({ runCleanup, runScheduledDelivery, db }) => {
      const tick = () => {
        // The minute-granularity job cannot be promised by a loop whose floor is
        // five minutes, so this fallback delivers late rather than never: a
        // self-hosted box that sets the flag gets its scheduled sends, and the
        // composer's own copy of the queue is what tells the person when.
        runScheduledDelivery(db).catch(() =>
          logger.warn("scheduled delivery tick failed", { code: "job_tick_failed" })
        );
        runCleanup(db)
          .then((result) => {
            if (result.outcome === "skipped-locked") {
              logger.info("cleanup skipped: another instance holds the lease", { code: "job_skipped" });
            } else if (result.outcome === "failed") {
              logger.error("cleanup failed", undefined, { code: "job_failed", reason: result.error });
            }
          })
          .catch((err) => logger.error("cleanup threw", err, { code: "job_threw" }));
      };
      const timer = setInterval(tick, minutes * 60 * 1000);
      // A timer that keeps the event loop alive would prevent a graceful shutdown.
      timer.unref?.();
      logger.info(`in-process maintenance loop every ${minutes}m (opt-in via MATCHAT_RUN_JOBS_IN_PROCESS)`, {
              code: "jobs_loop_started",
              minutes,
            });
      // Run once shortly after boot so a restart does not mean "the first sweep
      // happens in an hour". The lease makes this cheap to duplicate.
      setTimeout(tick, 15_000).unref?.();
    })
    .catch((err) => logger.error("failed to start the maintenance loop", err, { code: "jobs_loop_failed" }));
}
