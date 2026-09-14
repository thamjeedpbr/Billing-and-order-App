import { defineCloudflareConfig } from "@opennextjs/cloudflare";
// Step 2 (after R2 subscription): swap "dummy" for r2IncrementalCache
//   import r2IncrementalCache from "@opennextjs/cloudflare/overrides/incremental-cache/r2-incremental-cache";
// Until then a no-op cache keeps the bundle small — all app pages are dynamic anyway.
export default defineCloudflareConfig({ incrementalCache: "dummy" });
