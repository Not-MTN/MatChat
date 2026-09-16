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
 * When no DATABASE_URL is configured we boot a pre-seeded Postgres (PGlite) and
 * stash it on globalThis, where lib/db picks it up the first time a real query
 * runs. It keeps its files in .data/demo-pg, so a restart does not throw away
 * the accounts — or the sessions — created in it. This lets the whole UI be
 * explored locally / in a preview without a Neon connection:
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
 * A production build goes one step further than not *running* the demo path: it
 * does not *contain* it. `MATCHAT_DEMO_BUILD` (inlined from next.config.ts) gates
 * the import below at build time, so PGlite never enters the function graph of a
 * deployment that did not ask for a demo database. See bootDemoDatabaseIfWanted.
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

  /*
   * The database is settled FIRST, and the in-process timers start after it —
   * not before, and not (as they used to be) only on the demo path.
   *
   * Order matters because `export const db = createDb()` in lib/db.ts is
   * evaluated the first time that module is imported, and it reads the demo
   * handle off globalThis at that moment. A loop that imports @/lib/db before
   * the demo database exists captures the inert stub forever, and every tick
   * fails with "DATABASE_URL is not set" — which is what the first version of
   * the scheduled-send loop did, and why the file below still says not to import
   * @/lib/db from here.
   *
   * Starting them unconditionally matters too: they used to sit after the
   * `if (process.env.DATABASE_URL) return`, so a container or VM with a real
   * database — precisely the deployment with no platform scheduler — never
   * started them at all.
   */
  if (!process.env.DATABASE_URL) {
    await bootDemoDatabaseIfWanted();
  }

  // The operator bootstrap runs here, after the database is settled and before a
  // single request is served, so the first page load already has an owner to
  // render. Awaited deliberately: on the grant route's first request the owner
  // must exist, not "exist after this other thing finishes".
  await applyOwnerBootstrap();

  startMaintenanceLoop();
  startScheduledLoop();
}

/**
 * Promote MATCHAT_OWNER_USERNAMES to owner. See lib/bootstrap-owner.ts for why
 * this is an env var applied at boot rather than a route anybody can call.
 *
 * The dynamic import is the same discipline as the loops below: @/lib/db must not
 * be evaluated from this module at top level, or `db` is snapshotted before the
 * demo handle exists and every query afterwards fails with "DATABASE_URL is not
 * set". And nothing here may throw — a boot broken by a typo'd handle is worse
 * than a boot that logs the typo.
 */
async function applyOwnerBootstrap(): Promise<void> {
  if (!process.env.MATCHAT_OWNER_USERNAMES) return;
  try {
    const [{ db }, { bootstrapOwners }] = await Promise.all([
      import("@/lib/db"),
      import("@/lib/bootstrap-owner"),
    ]);
    await bootstrapOwners(db);
  } catch (err) {
    logger.error("owner bootstrap could not run", err, { code: "owner_bootstrap_unavailable" });
  }
}

/**
 * Boot the seeded in-memory Postgres when this deployment asked for one (or is
 * simply a development server with no DATABASE_URL). Production never falls
 * back: it fails loudly instead of serving somebody else's demo rows.
 */
async function bootDemoDatabaseIfWanted(): Promise<void> {
  const explicitlyRequested = process.env.MATCHAT_DEMO === "1";
  // Local dev / previews fall back automatically; production never does.
  const devFallback = process.env.NODE_ENV !== "production";
  if (!explicitlyRequested && !devFallback) return;

  /*
   * ── BUILD-TIME gate, and the reason it is not just the two checks above ─────
   * MATCHAT_DEMO_BUILD is inlined by the `env` block in next.config.ts, so the
   * bundler knows its value while it is still deciding what to include. When a
   * build did not ask for the demo database the constant is "", this branch is
   * provably dead, and @/lib/demo-db is eliminated from the module graph —
   * taking PGlite's ~20 MB of WASM and data with it.
   *
   * The runtime checks above cannot do that, however correct they are: they run
   * after bundling, by which point the module is already in the function trace.
   * That single dynamic import was what put PGlite into every serverless
   * function of every production deployment.
   *
   * Reaching this line means something asked for a demo database at runtime in a
   * build that was compiled without one — a stale build, or MATCHAT_DEMO added
   * to the environment after the deploy. Say so loudly rather than failing with
   * an opaque "DATABASE_URL is not set" from deep inside a query.
   */
  if (process.env.MATCHAT_DEMO_BUILD !== "1") {
    logger.warn(
      "demo database requested at runtime, but this build was compiled without it — rebuild with MATCHAT_DEMO=1 to include the seeded demo database",
      { code: "demo_db_not_in_build" }
    );
    return;
  }

  try {
    const { bootstrapDemo, demoDataDir } = await import("@/lib/demo-db");
    // Read the location before booting: bootstrapDemo falls back to memory when
    // the directory is unusable, and the line below is the operator's only
    // record of what this process actually ended up with.
    const persisted = !demoDataDir().startsWith("memory://");
    const db = await bootstrapDemo();
    (globalThis as Record<string, unknown>)["__MATCHAT_DEMO_DB__"] = db;
    // Warn, not info, when production asked for this: a deployment serving seeded
    // demo accounts is either a preview (fine) or a forgotten env var, in which
    // case real people are writing into a database no backup has ever heard of.
    // The difference is worth being above the noise floor, and only
    // MATCHAT_LOG_LEVEL=error silences it.
    const where = persisted
      ? "persisted on disk, so accounts and sessions survive a restart"
      : "in memory, so every row (including sessions) is lost on restart";
    logger[process.env.NODE_ENV === "production" ? "warn" : "info"](
      explicitlyRequested
        ? `demo database ready (seeded PGlite, ${where})`
        : `DATABASE_URL is not set — booted the seeded demo database (dev fallback, ${where}); set DATABASE_URL for real persistence`,
      { code: "demo_db_ready", production: process.env.NODE_ENV === "production", persisted }
    );
  } catch (err) {
    logger.error("failed to boot the demo database", err, { code: "demo_db_failed" });
  }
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
    .then(({ runCleanup }) =>
      import("@/lib/db").then(({ db }) => ({ runCleanup, db }))
    )
    .then(({ runCleanup, db }) => {
      const tick = () => {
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

/**
 * In-process delivery of scheduled messages.
 *
 * ── WHY THIS EXISTS ──────────────────────────────────────────────────────────
 * Queueing a message worked; sending it did not. Nothing ran the job: the
 * platform cron is not declared (Vercel Hobby rejects a sub-daily expression at
 * deploy time, see docs/JOB_SCHEDULING.md), the maintenance loop above only ever
 * ran the cleanup sweep, and the CLI needs a human. A queue nobody drains is the
 * worst shape a feature can fail in, because queueing succeeds — the row sits
 * there marked `pending` and the message simply never arrives.
 *
 * Three triggers now exist and any one of them is enough:
 *   • this timer, for hosts that keep a process alive (a container, a VM, dev);
 *   • the realtime stream's own tick (app/api/events), which is what covers a
 *     serverless deployment with no scheduler at all;
 *   • the HTTP endpoint and the CLI, for an operator with a real scheduler.
 * All of them share the `job_runs` lease, so overlapping triggers deliver a
 * message once rather than twice.
 *
 * ── WHY NOT ON VERCEL ────────────────────────────────────────────────────────
 * Platform functions are frozen between requests, so a timer there fires late or
 * never and can start work inside an unrelated request's budget. The stream tick
 * is the correct mechanism on that platform, because it runs inside a request
 * that is genuinely alive.
 */
function startScheduledLoop() {
  if (process.env.MATCHAT_SCHEDULED_LOOP === "0") return;
  if (process.env.VERCEL) return;
  if (process.env.NODE_ENV === "production" && !process.env.DATABASE_URL) {
    // Nothing to deliver: the demo store is not anybody's queue.
    return;
  }
  const seconds = Math.max(
    5,
    Number(process.env.MATCHAT_SCHEDULED_TICK_SECONDS) || 20
  );

  void import("@/lib/scheduled")
    .then(({ flushDueScheduled }) =>
      import("@/lib/db").then(({ db }) => ({ flushDueScheduled, db }))
    )
    .then(({ flushDueScheduled, db }) => {
      const tick = () => {
        flushDueScheduled(db).catch((err) =>
          logger.error("scheduled send tick threw", err, { code: "scheduled_tick_threw" })
        );
      };
      const timer = setInterval(tick, seconds * 1000);
      // Never hold the event loop open for a background job.
      timer.unref?.();
      // A restart should not mean "the first delivery happens in 20 seconds".
      setTimeout(tick, 2_000).unref?.();
      logger.info(`scheduled-send loop every ${seconds}s (disable with MATCHAT_SCHEDULED_LOOP=0)`, {
        code: "scheduled_loop_started",
        seconds,
      });
    })
    .catch((err) =>
      logger.error("failed to start the scheduled-send loop", err, {
        code: "scheduled_loop_failed",
      })
    );
}
