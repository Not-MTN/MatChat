// Vercel build-time migration runner.
//
// Repairs first, and only fails when the result would be a broken app:
//
//   1. No DATABASE_URL / database unreachable (sandbox, preview with no
//      network) → exit 0. Nothing was proven either way.
//   2. Statements are applied in repeating passes, so a statement that failed
//      only because of ordering succeeds once its dependency exists.
//   3. `file_objects` still missing → created directly. It is a pure byte
//      store with no relational state, so rebuilding it is always safe and
//      always better than shipping an app whose uploads 502.
//   4. Schema complete → exit 0, even if some replay statements failed
//      (reported as warnings).
//   5. A table holding REAL DATA is still missing → exit 1. This is the only
//      failure left, because inventing an empty `users` or `messages` would
//      hide data loss instead of surfacing it.
//
// Everything except (5) used to be a silent exit 0, which is how a database
// missing `file_objects` shipped green and turned into "every storage backend
// is unavailable" on every upload. Set MIGRATE_ALLOW_INCOMPLETE=1 to override.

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

  /** 42P07 duplicate_table, 42710 duplicate_object, 42701 duplicate_column. */
  const isAlreadyApplied = (e) =>
    e.code === "42P07" || e.code === "42710" || e.code === "42701" ||
    /already exists|duplicate key/i.test(e.message || String(e));

  // Every statement, in file order, as one flat queue.
  let pending = [];
  for (const file of files) {
    const sql = readFileSync(path.join(migrationsDir, file), "utf8");
    const statements = sql.split("--> statement-breakpoint").map(s => s.trim()).filter(Boolean);
    console.log(`[migrate] ${file}: ${statements.length} statements`);
    for (const stmt of statements) pending.push({ file, stmt });
  }
  totalStatements = pending.length;

  /*
   * Apply in repeating passes rather than one linear sweep.
   *
   * Most "failures" here are ordering artefacts, not broken SQL: an ALTER that
   * references a table created by a later file, or an index on a column added
   * further down. A single pass reports those as errors and gives up; replaying
   * only the still-failing statements lets each pass satisfy the previous
   * pass's dependencies. We stop as soon as a pass fixes nothing new, so a
   * genuinely bad statement costs one extra pass, not an infinite loop.
   */
  const MAX_PASSES = 5;
  for (let pass = 1; pass <= MAX_PASSES && pending.length; pass++) {
    const stillFailing = [];
    let passProgress = 0;

    for (const item of pending) {
      try {
        await client.query(item.stmt);
        ok++;
        passProgress++;
      } catch (e) {
        if (isAlreadyApplied(e)) {
          skipped++;
          passProgress++;
        } else {
          stillFailing.push({ ...item, msg: (e.message || String(e)).slice(0, 200) });
        }
      }
    }

    if (pass > 1) {
      console.log(`[migrate] repair pass ${pass}: ${passProgress} resolved, ${stillFailing.length} remaining`);
    }

    // Nothing moved this pass — another identical pass cannot help.
    if (!passProgress) {
      pending = stillFailing;
      break;
    }
    pending = stillFailing;
  }

  failed = pending.length;
  for (const item of pending.slice(0, 10)) {
    console.error(`[migrate] ❌ ${item.file}: ${item.msg}`);
    firstFailures.push(item.msg);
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
  const listTables = async () =>
    new Set(
      (await client.query("SELECT tablename FROM pg_tables WHERE schemaname='public'")).rows
        .map((r) => r.tablename)
    );

  let present = await listTables();
  let missing = REQUIRED_TABLES.filter((t) => !present.has(t));

  /*
   * Last-resort repair for the one table the app can always rebuild on its own.
   *
   * `file_objects` is the zero-config attachment store: it holds no relational
   * state, has no foreign keys, and lib/storage.ts already creates this exact
   * shape at runtime. If the migration that should have created it did not run
   * — the situation that broke every upload — recreating it here is strictly
   * better than failing the deploy, because the alternative is shipping an app
   * whose uploads 502.
   *
   * Deliberately limited to this table. Anything relational (users, messages)
   * must NOT be conjured up by the build: an empty stand-in would mask real
   * data loss, so those still fail the build below.
   */
  if (missing.includes("file_objects")) {
    console.warn("[migrate] file_objects missing — creating it directly (self-repair).");
    try {
      await client.query(`
        CREATE TABLE IF NOT EXISTS "file_objects" (
          "key" text PRIMARY KEY NOT NULL,
          "content_type" text NOT NULL,
          "size" integer NOT NULL,
          "data" bytea NOT NULL,
          "created_at" timestamp with time zone DEFAULT now() NOT NULL
        )
      `);
      console.log("[migrate] ✅ file_objects created — uploads have a working fallback store.");
      present = await listTables();
      missing = REQUIRED_TABLES.filter((t) => !present.has(t));
      // The statement that failed to create it is now moot.
      if (missing.length === 0) failed = 0;
    } catch (e) {
      console.error("[migrate] self-repair of file_objects failed:", (e.message || String(e)).slice(0, 200));
    }
  }

  /*
   * Only a missing table can fail the build now.
   *
   * Leftover failed statements with the full schema present are almost always
   * replay artefacts of a hand-patched database (an index whose column was
   * renamed, a constraint already satisfied). Those do not stop the app from
   * running, so they are reported as warnings rather than blocking a deploy —
   * "prevent any fail" is honoured wherever the result is genuinely usable.
   */
  if (missing.length) {
    console.error("");
    console.error("[migrate] ═══════════ MIGRATION FAILED ═══════════");
    console.error(`[migrate] Required tables are missing: ${missing.join(", ")}`);
    console.error("[migrate] These hold real data and cannot be safely recreated by the");
    console.error("[migrate] build — an empty stand-in would hide data loss. Check that");
    console.error("[migrate] DATABASE_URL points at the right database and that the role");
    console.error("[migrate] has CREATE privileges.");
    if (failed > 0) {
      console.error(`[migrate] ${failed} statement(s) failed:`);
      for (const f of firstFailures) console.error(`[migrate]   • ${f}`);
    }
    console.error("[migrate] ══════════════════════════════════════════");
    schemaBroken = true;
  } else {
    console.log("[migrate] ✅ All required tables present.");
    if (failed > 0) {
      console.warn(`[migrate] ⚠️ ${failed} statement(s) did not apply, but the schema is complete —`);
      console.warn("[migrate] continuing. Details:");
      for (const f of firstFailures) console.warn(`[migrate]   • ${f}`);
    }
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
