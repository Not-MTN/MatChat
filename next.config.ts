import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  /**
   * The local dev database stack (lib/dev-postgres.ts, used only when
   * DATABASE_URL is unset in development) is loaded with dynamic imports and
   * never executes in production. Keep it out of the server bundle:
   *
   *  • embedded-postgres imports one optional package per OS/arch
   *    (@embedded-postgres/linux-x64, darwin-arm64, …) at runtime, and only
   *    the host platform's is installed — bundling them fails the build.
   *  • pg (node-postgres) is resolved from node_modules at runtime instead.
   */
  serverExternalPackages: [
    "embedded-postgres",
    "@embedded-postgres/linux-x64",
    "pg",
  ],
};

export default nextConfig;
