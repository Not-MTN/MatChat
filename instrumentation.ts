/**
 * Next.js instrumentation (runs once, and is awaited before the server handles
 * requests).
 *
 * When no DATABASE_URL is configured we boot an in-memory, pre-seeded Postgres
 * (PGlite) and stash it on globalThis, where lib/db picks it up the first time
 * a real query runs. This lets the whole UI be explored locally / in a preview
 * without a Neon connection:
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
 * IMPORTANT: do NOT import @/lib/db here. Doing so would snapshot `db` (an
 * inert stub) before the demo handle is installed.
 */
export async function register() {
  // Demo booting needs Node APIs (fs + PGlite), so only run in the Node.js
  // runtime. The Edge copy of instrumentation does nothing.
  if (process.env.NEXT_RUNTIME === "edge") return;
  if (process.env.DATABASE_URL) return;

  const explicitlyRequested = process.env.MATCHAT_DEMO === "1";
  // Local dev / previews fall back automatically; production never does.
  const devFallback = process.env.NODE_ENV !== "production";
  if (!explicitlyRequested && !devFallback) return;

  try {
    const { bootstrapDemo } = await import("@/lib/demo-db");
    const db = await bootstrapDemo();
    (globalThis as Record<string, unknown>)["__MATCHAT_DEMO_DB__"] = db;
    console.log(
      explicitlyRequested
        ? "✅ MatChat demo database ready (seeded in-memory PGlite)."
        : "✅ DATABASE_URL is not set — booted the seeded in-memory demo database (automatic dev fallback). Set DATABASE_URL for real persistence."
    );
  } catch (err) {
    console.error("❌ Failed to boot the MatChat demo database:", err);
  }
}
