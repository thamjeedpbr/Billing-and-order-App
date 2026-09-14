import { defineCloudflareConfig } from "@opennextjs/cloudflare";
// No persistent ISR cache (all app pages are dynamic); files live in Supabase Storage, not R2.
// buildCommand is pinned to `next build` so `pnpm build` (= opennextjs-cloudflare build) never re-invokes itself.
export default { ...defineCloudflareConfig({ incrementalCache: "dummy" }), buildCommand: "pnpm exec next build" };
