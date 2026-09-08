/**
 * Run the scheduled maintenance job once, from the command line.
 *
 *   npm run jobs:cleanup            # normal run (respects the lease)
 *   npm run jobs:cleanup -- --force # claim regardless of a held lease
 *   npm run jobs:cleanup -- --dry-run
 *
 * WHY A CLI AT ALL — the Vercel cron is the primary trigger, but it is not
 * available on a self-hosted deployment, is invisible when you are debugging a
 * fresh database, and cannot be run "right now" without waiting for the schedule.
 * This is the same code path as the HTTP endpoint, so "works locally, fails in
 * production" cannot be a job-shaped surprise.
 *
 * `--dry-run` reports what the sweeps WOULD find rather than what they removed.
 * It is honest about its own limits: an expired-media sweep cannot be predicted
 * without running it, so the dry run counts candidates and changes nothing.
 */
import { runCleanup, maintenanceCounts, CLEANUP_SWEEPS, sweepTimedMedia } from "@/lib/jobs";

async function loadDb() {
  const url = process.env.DATABASE_URL;
  if (url) {
    const { db } = await import("@/lib/db");
    return db;
  }
  if (process.env.NODE_ENV === "production") {
    throw new Error("DATABASE_URL is required in production; refusing to run against the demo store.");
  }
  // Same in-memory Postgres the dev server uses, so "why did nothing get
  // deleted" can be answered locally without a Neon project.
  const { PGlite } = await import("@electric-sql/pglite");
  const { drizzle } = await import("drizzle-orm/pglite");
  const { migrate } = await import("drizzle-orm/pglite/migrator");
  const client = new PGlite();
  await migrate(drizzle(client) as never, { migrationsFolder: "db/migrations" });
  const { installDemoDb } = await import("@/lib/db");
  installDemoDb(drizzle(client));
  const { db } = await import("@/lib/db");
  return db;
}

async function main() {
  const force = process.argv.includes("--force");
  const dryRun = process.argv.includes("--dry-run");
  const wantScheduled = process.argv.includes("--scheduled");
  const db = await loadDb();

  const before = await maintenanceCounts(db);
  console.log(wantScheduled ? "scheduled-delivery job" : `maintenance job: ${CLEANUP_SWEEPS.length} sweeps`);
  console.log(`candidates before: ${JSON.stringify(before)}`);

  if (dryRun) {
    // Expiry is the one sweep whose user-visible effect is worth previewing, and
    // it is the only one that can be counted without a delete.
    console.log("dry run: nothing is deleted; expiring timed media is NOT simulated");
    return;
  }

  // `--scheduled` runs the OTHER job in this file's machinery: the scheduled-send
  // sweep, which is due work rather than maintenance and has its own lease. Same
  // database, same flags, one CLI — so a self-hosted deployment can put either (or
  // both, on different schedules) in a crontab without a second script to drift.
  const result = wantScheduled
    ? await (await import("@/lib/jobs")).runScheduledDelivery(db, { force })
    : await runCleanup(db, { force });
  const after = await maintenanceCounts(db);
  console.log(`outcome: ${result.outcome} in ${result.durationMs}ms`);
  console.log(`stats:   ${JSON.stringify(result.stats ?? {}, null, 0)}`);
  console.log(`after:   ${JSON.stringify(after)}`);
  if (result.error) {
    console.error(`error:   ${result.error}`);
    process.exitCode = 1;
  }
  if (result.outcome === "skipped-locked") {
    console.error("another run holds the lease; nothing was done (use --force to override)");
    process.exitCode = 2;
  }
  void sweepTimedMedia;
}

main().catch((err) => {
  console.error("maintenance job failed to start:", err instanceof Error ? err.message : err);
  process.exit(1);
});
