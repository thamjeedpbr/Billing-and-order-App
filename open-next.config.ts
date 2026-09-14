import { defineCloudflareConfig } from "@opennextjs/cloudflare";
// No persistent ISR cache (all app pages are dynamic); files live in Supabase Storage, not R2.
export default defineCloudflareConfig({ incrementalCache: "dummy" });
