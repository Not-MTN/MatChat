// Vercel build-time migration runner.
//
// Tolerant about REACHING the database, strict about what it finds there:
//
//   • No DATABASE_URL, or the database is unreachable (E2B sandbox, preview
//     build with no network) → log and exit 0. Nothing was proven either way.
//   • Reached the database but required tables are missing, or statements
//     failed for a real reason → exit 1 and fail the build.
//
// The second case used to exit 0 as well. That is how a database missing
// `file_objects` shipped as a green deploy and turned into "every storage
// backend is unavailable" on every upload at runtime — a build-time problem
// surfacing as a user-facing bug. Set MIGRATE_ALLOW_INCOMPLETE=1 to override.

import { readFileSync, readdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";

const rawUrl = process.env.DATABASE_URL;

if (!rawUrl) {
  console.log("[migrate] DATABASE_URL not set — skipping DB migration (expected on preview without DB or local build).");
  process.exit(0);
}

// Sanitize same as lib/db.ts
let url = rawUrl.trim();
if ((url.startsWith('"') && url.endsWith('"')) || (url.startsWith("'") && url.endsWith("'")) || (url.startsWith("`") && url.endsWith("`"))) {
  url = url.slice(1, -1).trim();
}
url = url.replace(/&amp;/g, "&").replace(/&#38;/g, "&").replace(/\s+/g, "");

console.log("[migrate] DATABASE_URL present, attempting migration...");
console.log("[migrate] URL preview:", url.replace(/:[^:@]+@/, ":***@").slice(0, 120));

let pg;
try {
  pg = (await import("pg")).default;
} catch (e) {
  console.warn("[migrate] pg not installed, cannot migrate:", e.message);
  process.exit(0);
}

const client = new pg.Client({
  connectionString: url,
  ssl: { rejectUnauthorized: true },
  // Short timeout so build doesn't hang forever if Neon is down
  connectionTimeoutMillis: 8000,
  query_timeout: 15000,
  statement_timeout: 15000,
});

let connected = false;
/** Set when we reached the database and found the schema incomplete. */
let schemaBroken = false;
try {
  await client.connect();
  connected = true;
  console.log("[migrate] ✅ Connected to Neon");

  const tables = await client.query("SELECT to_regclass('public.users') as t, to_regclass('public.sessions') as s, to_regclass('public.accounts') as a");
  console.log("[migrate] Existing check:", tables.rows[0]);

  // If all three core tables exist, we assume migrations already applied, but we still
  // ensure newer migrations (e.g. contacts, login_events) are applied by running all files idempotently.
  const migrationsDir = path.join(path.dirname(fileURLToPath(import.meta.url)), "../db/migrations");
  const files = readdirSync(migrationsDir).filter(f => f.endsWith(".sql")).sort();
  console.log("[migrate] Found migration files:", files.join(", "));

  let totalStatements = 0;
  let ok = 0;
  let skipped = 0;
  let failed = 0;
  const firstFailures = [];

  for (const file of files) {
    const sql = readFileSync(path.join(migrationsDir, file), "utf8");
    const statements = sql.split("--> statement-breakpoint").map(s => s.trim()).filter(Boolean);
    console.log(`[migrate] ${file}: ${statements.length} statements`);
    for (const stmt of statements) {
      totalStatements++;
      try {
        await client.query(stmt);
        ok++;
      } catch (e) {
        const msg = e.message || String(e);
        // 42P07 duplicate_table, 42710 duplicate_object, 42701 duplicate_column:
        // the expected result of re-running an idempotent migration.
        const alreadyApplied =
          e.code === "42P07" || e.code === "42710" || e.code === "42701" ||
          /already exists|duplicate key/i.test(msg);
        if (alreadyApplied) {
          skipped++;
        } else {
          // A genuine failure. Keep going so the log lists every problem in one
          // build rather than one per redeploy, but remember it — the summary
          // below turns this into a non-zero exit.
          if (failed < 10) {
            console.error(`[migrate] ❌ statement failed: ${msg.slice(0, 300)}`);
            firstFailures.push(msg.slice(0, 200));
          }
          failed++;
        }
      }
    }
  }

  console.log(`[migrate] Done: ${ok} applied, ${skipped} skipped (already exists), ${failed} failed out of ${totalStatements}`);

  // Verify after
  try {
    const verify = await client.query("SELECT tablename FROM pg_tables WHERE schemaname='public' ORDER BY tablename");
    console.log("[migrate] Tables after:", verify.rows.map(r => r.tablename).join(", "));
  } catch {}

  /*
   * Assert the schema actually landed.
   *
   * The reason this script exists in this form: it used to swallow every
   * failure and always exit 0, so a database missing `file_objects` shipped a
   * green build and every upload failed at runtime instead. A migration that
   * did not apply is a broken deploy and should be visible here, not in a
   * user's error toast.
   *
   * Only tables the app cannot function without are listed, so an unrelated
   * partial migration cannot block an otherwise fine deploy.
   */
  const REQUIRED_TABLES = ["users", "sessions", "accounts", "chats", "messages", "attachments", "file_objects"];
  const present = new Set(
    (await client.query(
      "SELECT tablename FROM pg_tables WHERE schemaname='public'"
    )).rows.map((r) => r.tablename)
  );
  const missing = REQUIRED_TABLES.filter((t) => !present.has(t));

  if (missing.length || failed > 0) {
    console.error("");
    console.error("[migrate] ═══════════ MIGRATION FAILED ═══════════");
    if (missing.length) {
      console.error(`[migrate] Required tables are missing: ${missing.join(", ")}`);
      if (missing.includes("file_objects")) {
        console.error("[migrate] Without file_objects, attachment/voice uploads have no fallback store.");
      }
    }
    if (failed > 0) {
      console.error(`[migrate] ${failed} statement(s) failed:`);
      for (const f of firstFailures) console.error(`[migrate]   • ${f}`);
    }
    console.error("[migrate] Failing the build: a green deploy on a broken schema");
    console.error("[migrate] breaks the app at runtime, which is far harder to diagnose.");
    console.error("[migrate] ══════════════════════════════════════════");
    schemaBroken = true;
  } else {
    console.log("[migrate] ✅ All required tables present.");
  }

  // Quick drizzle journal check (optional)
  try {
    const drizzleCheck = await client.query("SELECT * FROM drizzle.__drizzle_migrations LIMIT 1");
    console.log("[migrate] drizzle migrations table present, rows:", drizzleCheck.rowCount);
  } catch {
    console.log("[migrate] Note: drizzle.__drizzle_migrations table not found — using file-based push, not journal (fine).");
  }

} catch (e) {
  console.warn("[migrate] ⚠️ Could not connect/apply migrations — build will continue. Error:", e.message?.slice(0, 500));
  console.warn("[migrate] This is expected in the E2B sandbox (outbound TLS blocked). On Vercel it should succeed. After deploy, visit /api/health to check.");
  // Also try to log hint
  if (!connected) {
    console.warn("[migrate] Hint: Check DATABASE_URL is correct (no &amp;, correct password, host ends with .neon.tech). Check Vercel env var includes the pooled host (with -pooler).");
  }
  // Unreachable ≠ broken. A sandbox or a preview build with no network to the
  // database cannot prove anything about the schema, so it must not fail the
  // build; only a database we DID reach and found incomplete does that.
} finally {
  try { await client.end(); } catch {}
}

if (schemaBroken) {
  // Escape hatch for a deliberate deploy against a known-incomplete schema.
  if (process.env.MIGRATE_ALLOW_INCOMPLETE === "1") {
    console.warn("[migrate] MIGRATE_ALLOW_INCOMPLETE=1 set — continuing despite the errors above.");
    process.exit(0);
  }
  console.error("[migrate] Set MIGRATE_ALLOW_INCOMPLETE=1 to deploy anyway.");
  process.exit(1);
}

process.exit(0);
