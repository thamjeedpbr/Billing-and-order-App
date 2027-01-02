import { execSync } from "node:child_process";
import type { NextConfig } from "next";
import { initOpenNextCloudflareForDev } from "@opennextjs/cloudflare";

// Makes Cloudflare bindings available in `next dev` via getCloudflareContext(). Only in dev: with a Hyperdrive
// binding present it demands a local connection string and would abort `next build` (CI / Workers Builds).
if (process.env.NODE_ENV === "development") void initOpenNextCloudflareForDev();

// Desktop app (docs/18 §B2): `pnpm build:desktop` builds a self-contained Node server for Electron to run.
const desktop = process.env.BUILD_TARGET === "desktop";
// VPS (deploy/vps): the same self-contained server, run by systemd behind nginx.
const standalone = desktop || process.env.BUILD_TARGET === "node";

// Which build this is (the commit it was built from), baked into the server and the browser code alike: an open
// screen compares it with /api/version and offers "Reload" once a newer website is out. "dev" turns that off.
function buildId(): string {
  if (process.env.GITHUB_SHA) return process.env.GITHUB_SHA.slice(0, 12);
  if (process.env.NODE_ENV === "development") return "dev";
  try { return execSync("git rev-parse --short=12 HEAD", { stdio: ["ignore", "pipe", "ignore"] }).toString().trim() || "dev"; } catch { return "dev"; }
}

// The key every website release is built with, so server action ids stay the same (deploy/vps/UPDATES.md). Empty = Next
// makes its own. Next accepts any text here and only fails later, when a screen uses it, so a bad value stops the build.
const actionsKey = process.env.NEXT_SERVER_ACTIONS_ENCRYPTION_KEY;
if (actionsKey && !(/^[A-Za-z0-9+/]+={0,2}$/.test(actionsKey) && [16, 24, 32].includes(Buffer.from(actionsKey, "base64").length))) {
  throw new Error("NEXT_SERVER_ACTIONS_ENCRYPTION_KEY isn't a valid key: make one with `openssl rand -base64 32` (no spaces or line breaks).");
}

const nextConfig: NextConfig = {
  reactStrictMode: true,
  env: { NEXT_PUBLIC_BUILD_ID: buildId() },
  // the VPS self-update (deploy/vps/update-runner.mjs) builds on a small shared server: the type check needs ~12 GB, so it
  // runs before pushing (and in CI's check job), not there
  ...(process.env.SKIP_TYPECHECK === "1" ? { typescript: { ignoreBuildErrors: true } } : {}),
  // a second `next dev` beside the usual one (e.g. against a local database, port 3001) needs its own build folder
  ...(process.env.NEXT_DIST_DIR ? { distDir: process.env.NEXT_DIST_DIR } : {}),
  ...(standalone ? { output: "standalone" as const } : {}),
  // VPS: nginx compresses responses (deploy/vps/nginx-billing.conf), so Node doesn't spend its 1-core budget on gzip.
  // The desktop server keeps compressing: tablets reach it over the shop Wi-Fi with no nginx in between.
  ...(process.env.BUILD_TARGET === "node" ? { compress: false } : {}),
  async headers() {
    const base = [
      { key: "X-Content-Type-Options", value: "nosniff" },
      { key: "X-Frame-Options", value: "SAMEORIGIN" },
      { key: "Content-Security-Policy", value: "frame-ancestors 'self'" },
      { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
      // the desktop server is plain http on 127.0.0.1 / the shop LAN: HSTS there would lock tablets out
      ...(desktop ? [] : [{ key: "Strict-Transport-Security", value: "max-age=31536000; includeSubDomains" }]),
      // the microphone only for our own pages: a video-evidence recording has sound (docs/30 §4)
      { key: "Permissions-Policy", value: "camera=(self), microphone=(self), geolocation=()" },
    ];
    return [
      { source: "/:path*", headers: base },
      // Public statement / queue links carry their secret in the URL: never index them, never leak them as a referrer.
      { source: "/s/:path*", headers: [{ key: "X-Robots-Tag", value: "noindex, nofollow" }, { key: "Referrer-Policy", value: "no-referrer" }] },
      // the public QR menu (docs/41): its own, stricter content policy comes from src/proxy.ts. Only the
      // site's name is sent on, never the table's address: Razorpay checks which website a payment comes from
      { source: "/m/:path*", headers: [{ key: "X-Robots-Tag", value: "noindex, nofollow" }, { key: "Referrer-Policy", value: "strict-origin" }] },
      { source: "/queue/:path*", headers: [{ key: "X-Robots-Tag", value: "noindex, nofollow" }, { key: "Referrer-Policy", value: "no-referrer" }] },
    ];
  },
  experimental: {
    optimizePackageImports: ["lucide-react", "date-fns"],
    // App-like router cache: revisiting a screen within 60 s is instant; data refreshes on the next visit / after mutations (revalidatePath).
    staleTimes: { dynamic: 60, static: 300 },
    // photos and ID proofs on repair jobs / used phones / rentals are uploaded through a server action (attachment-actions.ts)
    serverActions: { bodySizeLimit: "6mb" },
    // video evidence kept in the file store goes through a route (up to 90 MB): src/proxy.ts would cut it at Next's 10 MB
    proxyClientMaxBodySize: "95mb",
  },
  // Keep the Cloudflare Worker under the free-tier 3 MiB gzip limit (docs/11 §2.1): drop Next's OG-image engine
  // (resvg/yoga wasm, unused — we render PDFs elsewhere), the "experimental" duplicate runtimes and the pages-router runtime.
  outputFileTracingExcludes: {
    "*": [
      "./node_modules/next/dist/compiled/@vercel/og/**",
      "./node_modules/next/dist/compiled/next-server/*experimental*",
      "./node_modules/next/dist/compiled/next-server/pages*",
      // A runtime file path the build can't see through (services/app-updates.ts read the update logs that way) makes
      // the tracer copy the WHOLE project into every server bundle: 2.7 GB locally (desktop/, android/, spikes/
      // builds), the source, docs and tests in every VPS release. Nothing in these folders is read at runtime.
      ...["android", "desktop", "spikes", "docs", "tests", "src", "scripts", "drizzle", "tablet", "chatgpt-plugin", "workers", "supabase", "deploy", ".claude"]
        .map((d) => `./${d}/**`),
      "./*.tsbuildinfo",
    ],
  },
};

export default nextConfig;
