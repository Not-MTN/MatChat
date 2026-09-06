import { NextResponse } from "next/server";

// Environment-dependent response: must never be pre-rendered at build time.
export const dynamic = "force-dynamic";

// No auth required — shows deployment diagnostics.
// Do NOT return DATABASE_URL itself (it contains the password).
export async function GET() {
  const hasDbUrl = !!process.env.DATABASE_URL;
  const hasSecret = !!process.env.BETTER_AUTH_SECRET;
  const hasAuthUrl = !!process.env.BETTER_AUTH_URL;

  // No DATABASE_URL but the dev/demo fallback installed a seeded in-memory
  // Postgres (instrumentation.ts). That is a healthy database for a preview,
  // so report it as such instead of telling the user to "fix" it.
  const demoHandle = (globalThis as Record<string, unknown>)["__MATCHAT_DEMO_DB__"];
  const demoActive = !hasDbUrl && demoHandle !== undefined;

  // Try a cheap DB check if DATABASE_URL exists. We intentionally do NOT
  // import `@/lib/db` or `@neondatabase/serverless` at the top level here
  // beyond this handler so a missing driver doesn't crash the route module.
  let db: "ok" | "missing_url" | "error" | "missing_tables" = demoActive ? "ok" : (hasDbUrl ? "error" : "missing_url");
  let dbError: string | null = null;

  if (hasDbUrl) {
    try {
      const raw = process.env.DATABASE_URL!;
      const sanitized = raw.trim().replace(/^["'`]/, "").replace(/["'`]$/, "").replace(/&amp;/g, "&").replace(/\s+/g, "");
      // Use the same driver the app uses.
      const { neon } = await import("@neondatabase/serverless");
      const sql = neon(sanitized);
      // Cheap probe.
      await sql`SELECT 1 as ok`;
      // Check that migrations have been applied.
      const tbl = await sql`SELECT to_regclass('public.users') as t`;
      const usersExists = (tbl as unknown as { t: string | null }[])?.[0]?.t !== null;
      db = usersExists ? "ok" : "missing_tables";
      if (!usersExists) dbError = "public.users table not found — run `npm run db:push`";
    } catch (e) {
      db = "error";
      const msg = e instanceof Error ? e.message : String(e);
      // Avoid leaking the connection string; truncate.
      dbError = msg.slice(0, 400);
      console.error("[health] DB check failed:", e);
    }
  }

  const body: Record<string, unknown> = {
    ok: db === "ok",
    checks: {
      DATABASE_URL: demoActive
        ? "demo"
        : db === "ok"
          ? "ok"
          : db === "missing_tables"
            ? "missing_tables"
            : hasDbUrl
              ? "error"
              : "missing",
      BETTER_AUTH_SECRET: hasSecret ? "ok" : "missing",
      BETTER_AUTH_URL: hasAuthUrl ? "set" : "auto",
    },
    // Where better-auth will think the app lives (critical for cookies + CSRF).
    baseURL:
      process.env.BETTER_AUTH_URL ||
      (process.env.VERCEL_PROJECT_PRODUCTION_URL ? `https://${process.env.VERCEL_PROJECT_PRODUCTION_URL}` : null) ||
      (process.env.VERCEL_URL ? `https://${process.env.VERCEL_URL}` : null) ||
      "http://localhost:3000",
    trustedOrigins:
      [
        process.env.BETTER_AUTH_URL,
        process.env.NEXT_PUBLIC_BETTER_AUTH_URL,
        process.env.VERCEL_PROJECT_PRODUCTION_URL ? `https://${process.env.VERCEL_PROJECT_PRODUCTION_URL}` : null,
        process.env.VERCEL_URL ? `https://${process.env.VERCEL_URL}` : null,
      ].filter(Boolean),
    dbError,
    hint:
      demoActive
        ? "No DATABASE_URL set — running on the seeded in-memory demo database (automatic in development/preview). Set DATABASE_URL to a Neon connection string for real persistence."
        : db === "missing_url"
          ? "Set DATABASE_URL in Vercel → Project → Settings → Environment Variables (Neon connection string with ?sslmode=require)."
          : db === "missing_tables"
            ? "Neon DB is empty. Locally run: DATABASE_URL='<your-url>' npm run db:push  (then redeploy)."
            : !hasSecret
              ? "Set BETTER_AUTH_SECRET in Vercel to a random 32+ char string (e.g. `openssl rand -base64 32`)."
              : undefined,
    // Not secrets, just runtime for debugging.
    runtime: {
      NODE_ENV: process.env.NODE_ENV,
      VERCEL_URL: process.env.VERCEL_URL || null,
      VERCEL_PROJECT_PRODUCTION_URL: process.env.VERCEL_PROJECT_PRODUCTION_URL || null,
    },
  };

  // Use 503 when DB is not OK so Vercel / uptime monitors can alert.
  const status = db === "ok" ? 200 : 503;
  return NextResponse.json(body, { status, headers: { "Cache-Control": "no-store" } });
}
