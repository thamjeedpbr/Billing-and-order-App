import type { NextConfig } from "next";
import { initOpenNextCloudflareForDev } from "@opennextjs/cloudflare";

// Makes Cloudflare bindings (Hyperdrive, R2) available in `next dev` via getCloudflareContext().
initOpenNextCloudflareForDev();

const nextConfig: NextConfig = {
  reactStrictMode: true,
  experimental: {
    optimizePackageImports: ["lucide-react", "date-fns"],
  },
  // Keep the Cloudflare Worker under the free-tier 3 MiB gzip limit (docs/11 §2.1): drop Next's OG-image engine
  // (resvg/yoga wasm, unused — we render PDFs elsewhere), the "experimental" duplicate runtimes and the pages-router runtime.
  outputFileTracingExcludes: {
    "*": [
      "./node_modules/next/dist/compiled/@vercel/og/**",
      "./node_modules/next/dist/compiled/next-server/*experimental*",
      "./node_modules/next/dist/compiled/next-server/pages*",
    ],
  },
};

export default nextConfig;
