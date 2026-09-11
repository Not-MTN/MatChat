/**
 * Deliver due scheduled messages once, from the command line.
 *
 *   npm run jobs:scheduled            # normal run (respects the lease)
 *   npm run jobs:scheduled -- --force # claim regardless of a held lease
 *
 * The same reason the cleanup job has a CLI: a Vercel cron is the primary
 * trigger, a self-hosted deployment does not have one, and "run it now" should
 * not mean waiting for the next minute. This is the same code path as
 * GET /api/cron/scheduled, so the two cannot disagree about what "due" means.
 *
 * There is no --dry-run here on purpose. A dry run of a delivery job would have
 * to simulate authorization at send time (membership, blocking, channel
 * permissions) to say anything true, and a preview that is wrong about whether a
 * message would be delivered is worse than no preview.
 */
import { runScheduledSends, SCHEDULED_JOB_NAME } from "@/lib/scheduled";

async function loadDb() {
  const url = process.env.DATABASE_URL;
  if (url) {
    const { db } = await import("@/lib/db");
    return db;
  }
  if (process.env.NODE_ENV === "production") {
    throw new Error("DATABASE_URL is required in production; refusing to run against the demo store.");
  }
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
  const db = await loadDb();
  const result = await runScheduledSends(db, { force });
  console.log(`${SCHEDULED_JOB_NAME}: ${result.outcome} in ${result.durationMs}ms`);
  console.log(`stats: ${JSON.stringify(result.stats ?? {})}`);
  if (result.error) {
    console.error(`error: ${result.error}`);
    process.exitCode = 1;
  }
  if (result.outcome === "skipped-locked") {
    console.error("another run holds the lease; nothing was sent (use --force to override)");
    process.exitCode = 2;
  }
}

main().catch((err) => {
  console.error("scheduled send job failed to start:", err instanceof Error ? err.message : err);
  process.exit(1);
});
