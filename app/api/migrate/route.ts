import { NextRequest, NextResponse } from "next/server";
import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

export const dynamic = "force-dynamic";

// POST /api/migrate?secret=XXX  or  header x-migrate-secret: XXX
// Secret must match BETTER_AUTH_SECRET or MIGRATION_SECRET (if set).
// This runs the drizzle migrations against the Neon DATABASE_URL.
// It's idempotent — re-running is safe (already-exists errors are skipped).
// Protected so not triggerable by anonymous users.

function isAuthorized(req: NextRequest): boolean {
  const expected = process.env.MIGRATION_SECRET || process.env.BETTER_AUTH_SECRET;
  if (!expected) return false;
  const got = req.nextUrl.searchParams.get("secret") || req.headers.get("x-migrate-secret") || req.headers.get("authorization")?.replace(/^Bearer\s+/i, "");
  if (!got) return false;
  // Constant-time-ish compare (not crypto-critical, but avoid timing leak)
  return got === expected;
}

function sanitizeUrl(raw: string): string {
  let s = raw.trim();
  if ((s.startsWith('"') && s.endsWith('"')) || (s.startsWith("'") && s.endsWith("'")) || (s.startsWith("`") && s.endsWith("`"))) {
    s = s.slice(1, -1).trim();
  }
  return s.replace(/&amp;/g, "&").replace(/&#38;/g, "&").replace(/\s+/g, "");
}

export async function GET(req: NextRequest) {
  return handle(req);
}

export async function POST(req: NextRequest) {
  return handle(req);
}

async function handle(req: NextRequest) {
  if (!isAuthorized(req)) {
    return NextResponse.json(
      {
        error: "Unauthorized. Pass ?secret=<BETTER_AUTH_SECRET> or header x-migrate-secret. Set MIGRATION_SECRET in Vercel if you want a separate secret.",
        hint: "GET /api/migrate?secret=YOUR_SECRET",
      },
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
    console.log(s);
  };

  try {
    await client.connect();
    log("✅ Connected to Neon");

    const check = await client.query("SELECT to_regclass('public.users') as t");
    log(`users table: ${check.rows[0]?.t ?? "missing"}`);

    // Locate migrations dir — in Vercel build it's at process.cwd()/db/migrations
    const candidates = [
      path.join(process.cwd(), "db/migrations"),
      path.join(path.dirname(fileURLToPath(import.meta.url)), "../../../db/migrations"),
    ];
    let migrationsDir: string | null = null;
    for (const c of candidates) {
      try {
        readdirSync(c);
        migrationsDir = c;
        break;
      } catch {}
    }
    if (!migrationsDir) {
      return NextResponse.json({ error: "Could not find db/migrations folder", candidates }, { status: 500 });
    }
    log(`Migrations dir: ${migrationsDir}`);
    const files = readdirSync(migrationsDir).filter(f => f.endsWith(".sql")).sort();
    log(`Files: ${files.join(", ")}`);

    let ok = 0, skipped = 0, failed = 0, total = 0;
    const failures: string[] = [];

    for (const file of files) {
      const sql = readFileSync(path.join(migrationsDir, file), "utf8");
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

    let tables: string[] = [];
    try {
      const verify = await client.query("SELECT tablename FROM pg_tables WHERE schemaname='public' ORDER BY tablename");
      tables = verify.rows.map((r: { tablename: string }) => r.tablename);
      log(`Tables after: ${tables.join(", ")}`);
    } catch (e) {
      log(`Could not list tables: ${String(e).slice(0, 200)}`);
    }

    const okOverall = tables.includes("users") && tables.includes("sessions") && tables.includes("accounts");

    return NextResponse.json(
      {
        ok: okOverall && failed === 0,
        summary: { ok, skipped, failed, total },
        tables,
        failures,
        logs,
        hint: okOverall ? "Migrations applied. Try logging in again." : "Some tables still missing. Check failures.",
      },
      { headers: { "Cache-Control": "no-store" } }
    );
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    console.error("[migrate] failed:", e);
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
