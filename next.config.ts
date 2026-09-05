import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  // instrumentation.ts is supported by default in Next.js 16; no experimental
  // flag is needed (the old `instrumentationHook` key now warns).

  /**
   * Next.js 16 blocks cross-origin requests to dev-only assets, which made the
   * sandbox preview (https://<port>-<id>.e2b.app) load a blank shell: the page
   * HTML arrived but every /_next/static chunk was refused. Dev-only setting —
   * it has no effect on a production build. Add more hosts with
   * MATCHAT_DEV_ORIGINS="a.dev,b.dev".
   */
  allowedDevOrigins: [
    "*.e2b.app",
    ...(process.env.MATCHAT_DEV_ORIGINS ? process.env.MATCHAT_DEV_ORIGINS.split(",").map((s) => s.trim()).filter(Boolean) : []),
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
