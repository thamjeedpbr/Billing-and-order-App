import type { NextConfig } from "next";
import { initOpenNextCloudflareForDev } from "@opennextjs/cloudflare";

// Makes Cloudflare bindings available in `next dev` via getCloudflareContext(). Only in dev: with a Hyperdrive
// binding present it demands a local connection string and would abort `next build` (CI / Workers Builds).
if (process.env.NODE_ENV === "development") void initOpenNextCloudflareForDev();

const nextConfig: NextConfig = {
  reactStrictMode: true,
  experimental: {
    optimizePackageImports: ["lucide-react", "date-fns"],
    // App-like router cache: revisiting a screen within 60 s is instant; data refreshes on the next visit / after mutations (revalidatePath).
    staleTimes: { dynamic: 60, static: 300 },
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
