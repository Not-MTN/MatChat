// Vercel build-time migration runner.
// This is intentionally tolerant: it never fails the build, it just logs.
// On this sandbox (E2B) outbound TLS to Neon is blocked, so it will be skipped there.
// On Vercel, outbound TLS to Neon is allowed and it will actually create the tables.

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
        if (msg.includes("already exists") || msg.includes("duplicate key") || /already exists/i.test(msg)) {
          skipped++;
        } else if (msg.includes('relation') && msg.includes('already exists')) {
          skipped++;
        } else {
          // For idempotency, many migrations will fail with "already exists" on re-run, which is fine.
          // Only log the first few failures to avoid spam.
          if (failed < 5) console.warn(`[migrate] statement failed (continuing): ${msg.slice(0, 300)}`);
          failed++;
          // If it's a syntax / permission error we keep going; next statements may still succeed.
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
  // Don't fail the build
} finally {
  try { await client.end(); } catch {}
}

// Always exit 0 so `next build` succeeds even if DB not reachable here
process.exit(0);
