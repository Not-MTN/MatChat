import { enterRequestScope, logger } from "@/lib/log";
import { NextRequest, NextResponse } from "next/server";
import { timingSafeEqual } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

export const dynamic = "force-dynamic";

/**
 * POST /api/migrate — applies db/migrations against DATABASE_URL. Idempotent.
 *
 * Security notes (this endpoint mutates the production schema, so it is the
 * most dangerous route in the app):
 *
 *  • POST only. It used to answer GET as well, which meant the secret was
 *    pasted into a URL — landing in browser history, proxy logs and Referer
 *    headers — and made the route reachable by a bare <img src> or a link,
 *    i.e. trivially CSRF-able.
 *  • The secret is read from a header only, never from the query string, and
 *    compared with a constant-time comparison.
 *  • Requires an explicit MIGRATION_SECRET. Falling back to BETTER_AUTH_SECRET
 *    meant one leaked value both forged sessions and rewrote the schema; the
 *    two now have separate blast radii.
 *  • Disabled entirely unless ALLOW_RUNTIME_MIGRATIONS=1. Deploy-time
 *    migrations (scripts/vercel-migrate.mjs) are the supported path; a live
 *    HTTP schema-rewrite endpoint should not simply be sitting there in
 *    production.
 *  • Responses no longer enumerate the schema. The table list was a free map of
 *    the database for anyone probing the endpoint; the route reports counts and
 *    a boolean readiness flag instead.
 */

function migrationsEnabled(): boolean {
  return process.env.ALLOW_RUNTIME_MIGRATIONS === "1";
}

/** Constant-time string compare that does not leak length via early exit. */
function secretMatches(got: string, expected: string): boolean {
  const a = Buffer.from(got);
  const b = Buffer.from(expected);
  if (a.length !== b.length) {
    // Still burn a comparison so the timing profile does not distinguish
    // "wrong length" from "wrong value".
    timingSafeEqual(a, a);
    return false;
  }
  return timingSafeEqual(a, b);
}

function isAuthorized(req: NextRequest): boolean {
  const expected = process.env.MIGRATION_SECRET;
  if (!expected) return false;
  const header =
    req.headers.get("x-migrate-secret") ||
    req.headers.get("authorization")?.replace(/^Bearer\s+/i, "") ||
    "";
  if (!header) return false;
  return secretMatches(header, expected);
}

function sanitizeUrl(raw: string): string {
  let s = raw.trim();
  if ((s.startsWith('"') && s.endsWith('"')) || (s.startsWith("'") && s.endsWith("'")) || (s.startsWith("`") && s.endsWith("`"))) {
    s = s.slice(1, -1).trim();
  }
  return s.replace(/&amp;/g, "&").replace(/&#38;/g, "&").replace(/\s+/g, "");
}

// audit-limit: exempt — authenticated by MIGRATION_SECRET and lease-free by nature (each call re-verifies the journal); it is not a user-facing mutation, so a rate bucket would only hide a stuck deploy
export async function POST(req: NextRequest) {
  enterRequestScope(req);
  // Off unless explicitly switched on for this deployment.
  if (!migrationsEnabled()) {
    return NextResponse.json(
      { error: "Not found" },
      { status: 404, headers: { "Cache-Control": "no-store" } }
    );
  }

  if (!isAuthorized(req)) {
    // No hint about how to authenticate: an unauthenticated caller has no
    // business learning the header name or which env var gates it.
    return NextResponse.json(
      { error: "Unauthorized" },
      { status: 401, headers: { "Cache-Control": "no-store" } }
    );
  }

  const rawUrl = process.env.DATABASE_URL;
  if (!rawUrl) {
    return NextResponse.json({ error: "DATABASE_URL not set on server", code: "MISSING_DATABASE_URL" }, { status: 500 });
  }

  const url = sanitizeUrl(rawUrl);
  let pg;
  try {
    pg = (await import("pg")).default;
  } catch (e) {
    return NextResponse.json({ error: "pg module not installed", details: String(e).slice(0, 400) }, { status: 500 });
  }

  const client = new pg.Client({
    connectionString: url,
    ssl: { rejectUnauthorized: true },
    connectionTimeoutMillis: 10000,
    statement_timeout: 20000,
    query_timeout: 20000,
  });

  const logs: string[] = [];
  const log = (s: string) => {
    logs.push(s);
    // Debug level on purpose: these are the raw migrator's lines, useful when
        // something went wrong and noise on every deploy otherwise.
        logger.debug("migration output", { code: "migrate_output", line: s });
  };

  try {
    await client.connect();
    log("✅ Connected to Neon");

    const check = await client.query("SELECT to_regclass('public.users') as t");
    log(`users table: ${check.rows[0]?.t ?? "missing"}`);

    // Locate migrations dir — in a Vercel build it is at process.cwd()/db/migrations.
    //
    // Every filesystem call below spells its path out inline, with the dynamic
    // segment nested inside a literal prefix. That is deliberate, not verbosity:
    // Turbopack statically analyses these paths, and a path that arrives through
    // a variable or a loop is not provably scoped to a subfolder, so it falls
    // back to tracing THE WHOLE PROJECT into the function output. Turbopack says
    // so itself — "Dynamic filesystem access causes tracing of the whole project"
    // — and the cost was 404 of this repo's 421 tracked files (~15 MB of source,
    // docs, e2e tests, dev scripts and demo audio) copied into every Lambda.
    //
    // Both layouts stay supported exactly as before:
    //   • process.cwd()/db/migrations — the deployed, traced output (Vercel);
    //   • a path resolved from this module's own URL — other bundler layouts.
    //
    // Do not collapse this back into a `candidates` loop, and do not silence the
    // warning with /*turbopackIgnore: true*/ — that would stop the .sql files
    // from being traced at all, and this route would then fail with "Could not
    // find db/migrations folder" on every deployment that relies on it.
    const candidates = [
      path.join(process.cwd(), "db/migrations"),
      path.join(path.dirname(fileURLToPath(import.meta.url)), "../../../db/migrations"),
    ];
    let migrationsDir: string | null = null;
    let fromModuleUrl = false;
    try {
      readdirSync(path.join(process.cwd(), "db/migrations"));
      migrationsDir = candidates[0];
    } catch {
      try {
        readdirSync(
          path.join(path.dirname(fileURLToPath(import.meta.url)), "../../../db/migrations")
        );
        migrationsDir = candidates[1];
        fromModuleUrl = true;
      } catch {}
    }
    if (!migrationsDir) {
      return NextResponse.json({ error: "Could not find db/migrations folder", candidates }, { status: 500 });
    }
    log(`Migrations dir: ${migrationsDir}`);
    const listed = fromModuleUrl
      ? readdirSync(path.join(path.dirname(fileURLToPath(import.meta.url)), "../../../db/migrations"))
      : readdirSync(path.join(process.cwd(), "db/migrations"));
    const files = listed.filter(f => f.endsWith(".sql")).sort();
    log(`Files: ${files.join(", ")}`);

    let ok = 0, skipped = 0, failed = 0, total = 0;
    const failures: string[] = [];

    for (const file of files) {
      // Same rule as above: the dynamic segment (`file`) is nested inside a
      // literal, statically-scoped prefix, so the trace stays on db/migrations.
      const sql = fromModuleUrl
        ? readFileSync(
            path.join(path.dirname(fileURLToPath(import.meta.url)), "../../../db/migrations", file),
            "utf8"
          )
        : readFileSync(path.join(process.cwd(), "db/migrations", file), "utf8");
      const statements = sql.split("--> statement-breakpoint").map(s => s.trim()).filter(Boolean);
      log(`${file}: ${statements.length} statements`);
      for (const stmt of statements) {
        total++;
        try {
          await client.query(stmt);
          ok++;
        } catch (e) {
          const msg = (e instanceof Error ? e.message : String(e)).slice(0, 500);
          if (msg.includes("already exists") || /already exists/i.test(msg) || msg.includes("duplicate key")) {
            skipped++;
          } else {
            failed++;
            if (failures.length < 5) failures.push(`${file}: ${msg.slice(0, 200)}`);
          }
        }
      }
    }

    // Readiness is checked without returning a map of the schema: only the
    // three tables the app cannot start without are probed, and only as a
    // boolean.
    let okOverall = false;
    try {
      const verify = await client.query(
        "SELECT count(*)::int AS n FROM pg_tables WHERE schemaname='public' AND tablename IN ('users','sessions','accounts')"
      );
      okOverall = (verify.rows[0]?.n ?? 0) === 3;
    } catch (e) {
      log(`Could not verify core tables: ${String(e).slice(0, 200)}`);
    }

    return NextResponse.json(
      {
        ok: okOverall && failed === 0,
        summary: { ok, skipped, failed, total },
        coreTablesPresent: okOverall,
        failures,
        logs,
      },
      { headers: { "Cache-Control": "no-store" } }
    );
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    logger.error("migration run failed", e, { code: "migrate_failed" });
    return NextResponse.json(
      {
        error: "Migration failed",
        code: "MIGRATE_FAILED",
        details: msg.slice(0, 800),
        hint: "Check DATABASE_URL is correct (no &amp;, full password, pooled host). Ensure Vercel env var is set for Production.",
        logs,
      },
      { status: 500, headers: { "Cache-Control": "no-store" } }
    );
  } finally {
    try { await client.end(); } catch {}
  }
}
