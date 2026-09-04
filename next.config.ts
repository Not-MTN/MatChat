import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  // Arena live previews are served from https://{port}-{sandboxId}.e2b.app.
  // Allow that development origin so Next's dev-only origin checks don't block
  // page assets, HMR, or API calls in the preview iframe.
  allowedDevOrigins: ["*.e2b.app"],
};

export default nextConfig;
