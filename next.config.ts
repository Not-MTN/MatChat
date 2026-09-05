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
};

export default nextConfig;
