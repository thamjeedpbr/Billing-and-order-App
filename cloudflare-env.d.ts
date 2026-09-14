// Bindings declared in wrangler.jsonc, typed for getCloudflareContext().env
interface CloudflareEnv {
  HYPERDRIVE: Hyperdrive;
  R2: R2Bucket;
  NEXT_INC_CACHE_R2_BUCKET: R2Bucket;
  ASSETS: Fetcher;
  APP_URL: string;
  JOB_RUNNER_SECRET?: string;
}
