import type { NextConfig } from "next";
import { PREVIEW_DEV_ORIGINS, extraDevOrigins } from "./lib/dev-origins";

const nextConfig: NextConfig = {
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
  allowedDevOrigins: [...PREVIEW_DEV_ORIGINS, ...extraDevOrigins()],

  /**
   * PGlite has to stay outside the server bundle.
   *
   * It is an embedded Postgres that loads a WASM binary, and when the bundler
   * inlines it the module's `instantiateWasm` export is lost — the demo database
   * then fails to boot under `next start` with "h.instantiateWasm is not a
   * function" while working fine under `next dev` (which does not bundle). Keeping
   * it as a plain `require` from node_modules is the only way the WASM resolves.
   */
  serverExternalPackages: [
    "@electric-sql/pglite",
    // Nodemailer opens a Node TCP/TLS socket for the optional Gmail transport;
    // leave it as a native require rather than attempting to bundle it.
    "nodemailer",
  ],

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
