import type { NextConfig } from "next";
import { LOOPBACK_DEV_ORIGINS, PREVIEW_DEV_ORIGINS, extraDevOrigins } from "./lib/dev-origins";

/**
 * Should THIS build contain the demo database?
 *
 * Evaluated once, at build time, in Node — which is the only moment the answer
 * can still change what ends up in a function bundle. `instrumentation.ts` reads
 * the inlined copy (see the `env` block below) to decide whether `@/lib/demo-db`
 * is in the module graph at all.
 *
 * It mirrors the two conditions instrumentation already applied at runtime:
 *   • MATCHAT_DEMO=1 — an explicit demo instance (`npm run dev:demo`, CI, or a
 *     `next build && next start` preview); or
 *   • NODE_ENV !== "production" — `next dev` with no DATABASE_URL, which boots
 *     the seeded database automatically so login and uploads never fail against
 *     an inert stub.
 *
 * A Vercel production build satisfies neither, so the demo branch is provably
 * dead and the bundler eliminates it — taking PGlite's ~20 MB of WASM out of
 * every serverless function with it. A runtime `if` cannot do this: the guard
 * runs after bundling, by which point the module is already in the trace.
 */
const DEMO_BUILD =
  process.env.MATCHAT_DEMO === "1" || process.env.NODE_ENV !== "production";

/**
 * Are we building on Vercel? Also build-time only.
 *
 * Used for the one exclusion that is genuinely platform-specific: which `sharp`
 * native binaries can possibly load. Self-hosted builds keep every platform so a
 * container on musl (Alpine) or an architecture with no native binary still
 * optimizes images.
 */
const ON_VERCEL = !!process.env.VERCEL;

const nextConfig: NextConfig = {
  poweredByHeader: false,
  // Opt-in trial: compare production builds before enabling for all users.
  reactCompiler: process.env.MATCHAT_REACT_COMPILER === "1",
  async headers() {
    return [{
      source: "/:path*",
      headers: [
        { key: "X-Content-Type-Options", value: "nosniff" },
        { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
        // Browsers ignore HSTS over HTTP. Do not opt other subdomains in.
        ...(process.env.NODE_ENV === "production"
          ? [{ key: "Strict-Transport-Security", value: "max-age=31536000" }]
          : []),
      ],
    }];
  },
  // instrumentation.ts is supported by default in Next.js 16; no experimental
  // flag is needed (the old `instrumentationHook` key now warns).

  /**
   * Next.js 16 blocks cross-origin requests to dev-only assets, which made the
   * sandbox preview (https://<port>-<id>.e2b.app) load a blank shell: the page
   * HTML arrived but every /_next/static chunk was refused. Dev-only setting —
   * it has no effect on a production build.
   *
   * The list itself lives in lib/dev-origins.ts, because lib/auth.ts has to
   * trust exactly the same hosts: the assets loading is not much use if the
   * sign-in POST they carry is then refused as an invalid origin.
   */
  allowedDevOrigins: [...PREVIEW_DEV_ORIGINS, ...LOOPBACK_DEV_ORIGINS, ...extraDevOrigins()],

  /**
   * Inlined at build time so `instrumentation.ts` can branch on a value the
   * bundler knows statically. See DEMO_BUILD above for why this exists and what
   * it keeps out of a production function bundle. Operators should not set it by
   * hand — it is derived, and `.env.example` says so.
   */
  env: {
    MATCHAT_DEMO_BUILD: DEMO_BUILD ? "1" : "",
  },

  /**
   * PGlite has to stay outside the server bundle.
   *
   * It is an embedded Postgres that loads a WASM binary, and when the bundler
   * inlines it the module's `instantiateWasm` export is lost — the demo database
   * then fails to boot under `next start` with "h.instantiateWasm is not a
   * function" while working fine under `next dev` (which does not bundle). Keeping
   * it as a plain `require` from node_modules is the only way the WASM resolves.
   *
   * In a production build the package is no longer reachable at all (see
   * DEMO_BUILD), so this entry is simply inert there; it still governs the demo
   * and development builds that do load it, which is why it stays unconditional
   * rather than being made to depend on the same flag.
   */
  serverExternalPackages: [
    "@electric-sql/pglite",
    // Nodemailer opens a Node TCP/TLS socket for the optional Gmail transport;
    // leave it as a native require rather than attempting to bundle it.
    "nodemailer",
  ],

  /**
   * `sharp` ships an optional native binary for every platform it supports, and
   * the tracer copies all of them into next-server — 45.9 MB of which only one
   * variant can ever load. On Vercel that is glibc x64, so the musl (Alpine) and
   * wasm32 copies are dead weight in every function.
   *
   * Deliberately NOT excluded:
   *   • `sharp` and `@img/sharp-linux-x64` / `@img/sharp-libvips-linux-x64` —
   *     the variant Vercel actually loads. Removing these would break
   *     next/image optimization, which `components/ui/Avatar.tsx` and
   *     `components/chat/LinkPreview.tsx` both use.
   *
   * Gated on ON_VERCEL so a self-hosted build keeps full platform coverage: the
   * app is documented to run in "a container, a VM behind nginx", and an Alpine
   * host silently losing image optimization is a worse outcome than 28 MB.
   *
   * Nothing in app/, lib/ or components/ imports sharp directly — it is here
   * entirely because Next.js's own image optimizer may load it.
   */
  outputFileTracingExcludes: ON_VERCEL
    ? {
        "**": [
          "./node_modules/@img/sharp-wasm32/**/*",
          "./node_modules/@img/sharp-libvips-linuxmusl-x64/**/*",
          "./node_modules/@img/sharp-linuxmusl-x64/**/*",
        ],
      }
    : undefined,

  experimental: {
    /**
     * Because this app routes requests through proxy.ts, Next buffers request
     * bodies and truncates them past 10MB by default — which silently capped
     * every upload far below the per-kind limits in lib/constants.ts (video is
     * 200MB). Keep this at or above MAX_ANY_UPLOAD_BYTES so /api/uploads gets
     * the whole body and can enforce its own limits honestly.
     */
    proxyClientMaxBodySize: 200 * 1024 * 1024,
  },
};

export default nextConfig;
