// Bindings declared in wrangler.jsonc, typed for getCloudflareContext().env
interface CloudflareEnv {
  HYPERDRIVE?: Hyperdrive;          // present after Step 2 (see wrangler.jsonc)
  R2?: R2Bucket;
  NEXT_INC_CACHE_R2_BUCKET?: R2Bucket;
  ASSETS: Fetcher;
  APP_URL: string;
  NEXT_PUBLIC_SUPABASE_URL: string;
  NEXT_PUBLIC_SUPABASE_ANON_KEY: string;
  DATABASE_URL?: string;            // secret (until Hyperdrive)
  JOB_RUNNER_SECRET?: string;
  SUPABASE_SERVICE_ROLE_KEY?: string;
}
