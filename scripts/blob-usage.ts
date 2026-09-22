/**
 * How full is each Vercel Blob store? — from the command line.
 *
 *   npm run storage:usage                 # the ledger as the app sees it
 *   npm run storage:usage -- --reconcile  # recount every store from the store itself, then print
 *
 * Needs DATABASE_URL and the store credentials in the environment (the same
 * variables the deployment has; `vercel env pull .env.local` gives you both).
 *
 * WHY THIS EXISTS — the "which store takes the next upload" decision
 * (lib/blob-usage.ts) is made from a ledger the app keeps itself. The ledger
 * starts at zero for a store that already holds a gigabyte, and the nightly
 * reconciliation that corrects it only runs where something triggers the
 * cleanup job (docs/JOB_SCHEDULING.md). `--reconcile` is that correction, on
 * demand: run it once after connecting stores that already have content, and
 * whenever the numbers look wrong.
 */
import { loadEnvConfig } from "@next/env";

// The same .env.local / .env resolution the dev server uses.
loadEnvConfig(process.cwd());

async function main() {
  const { blobUsageReport, blobEnvName, reconcileBlobStores, allBlobStores, storeEnvSource } = await import("@/lib/storage");
  const { db } = await import("@/lib/db");

  const stores = allBlobStores();
  if (stores.length === 0) {
    console.log("no Vercel Blob store is configured (no *BLOB_READ_WRITE_TOKEN* — or, on Vercel, *BLOB_STORE_ID* — in the environment)");
    return;
  }

  if (process.argv.includes("--reconcile")) {
    if (!process.env.DATABASE_URL) throw new Error("DATABASE_URL is required to write the ledger");
    console.log(`recounting ${stores.length} store(s) from the store itself…`);
    const stats = await reconcileBlobStores(db);
    console.log(`  ${JSON.stringify(stats)}`);
  }

  const report = await blobUsageReport(db);
  const mb = (n: number) => (n / 1024 / 1024).toFixed(1).padStart(8);
  console.log("\n  store        env                              auth    used MB   budget MB   full   reconciled");
  for (const r of report) {
    const ref = { pool: r.pool, index: r.index };
    const budget = Number.isFinite(r.capacityBytes) ? mb(r.capacityBytes) : "unlimited".padStart(8);
    const pct = Number.isFinite(r.capacityBytes) && r.capacityBytes > 0 ? ` (${Math.round((r.bytes / r.capacityBytes) * 100)}%)` : "";
    console.log(
      `  ${r.store.padEnd(12)} ${(storeEnvSource(ref) ?? blobEnvName(ref, "READ_WRITE_TOKEN")).padEnd(32)} ${(r.auth ?? "-").padEnd(6)} ${mb(r.bytes)}${pct.padEnd(7)} ${budget}   ${
        r.fullAt ? "yes " : "no  "
      }   ${r.reconciledAt ? r.reconciledAt.toISOString() : "never — run with --reconcile"}`
    );
  }
  console.log();
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
