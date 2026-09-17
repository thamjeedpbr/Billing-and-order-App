// Bindings declared in wrangler.jsonc, typed for getCloudflareContext().env
interface CloudflareEnv {
  HYPERDRIVE?: Hyperdrive;          // present after Step 2 (see wrangler.jsonc)
  ASSETS: Fetcher;
  APP_URL: string;
  NEXT_PUBLIC_SUPABASE_URL: string;
  NEXT_PUBLIC_SUPABASE_ANON_KEY: string;
  DATABASE_URL?: string;            // secret (until Hyperdrive)
  JOB_RUNNER_SECRET?: string;
  APP_SECRET?: string;              // secret: HMAC key for KDS PIN cookies + queue display links (falls back to another server secret)
  SUPABASE_SERVICE_ROLE_KEY?: string;
}
