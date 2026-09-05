import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  // instrumentation.ts is supported by default in Next.js 16; no experimental
  // flag is needed (the old `instrumentationHook` key now warns).
};

export default nextConfig;
