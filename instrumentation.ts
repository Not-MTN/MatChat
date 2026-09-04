/**
 * Next.js instrumentation (runs once, and is awaited before the server handles
 * requests).
 *
 * In demo mode (MATCHAT_DEMO=1 and no DATABASE_URL) we boot an in-memory,
 * pre-seeded Postgres (PGlite) and stash it on globalThis, where lib/db picks
 * it up the first time a real query runs. This lets the whole UI be explored
 * locally / in the preview without a Neon connection. Production is untouched:
 * this is a no-op there.
 *
 * IMPORTANT: do NOT import @/lib/db here. Doing so would snapshot `db` (an
 * inert stub) before the demo handle is installed.
 */
export async function register() {
  // Demo booting needs Node APIs (fs + PGlite), so only run in the Node.js
  // runtime. The Edge copy of instrumentation does nothing.
  if (process.env.NEXT_RUNTIME === "edge") return;
  if (process.env.MATCHAT_DEMO !== "1" || process.env.DATABASE_URL) return;

  try {
    const { bootstrapDemo } = await import("@/lib/demo-db");
    const db = await bootstrapDemo();
    (globalThis as Record<string, unknown>)["__MATCHAT_DEMO_DB__"] = db;
    console.log("✅ MatChat demo database ready (seeded in-memory PGlite).");
  } catch (err) {
    console.error("❌ Failed to boot the MatChat demo database:", err);
  }
}
