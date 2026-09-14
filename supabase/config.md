# Supabase setup (docs/10 §3, docs/11)
1. `pnpm dlx supabase init && pnpm dlx supabase start` for local dev (Postgres on 54322, Studio on 54323), or create a cloud project in `ap-south-1`.
2. Enable extensions: `pg_trgm`, `pg_cron`, `pg_net`, `pgcrypto`.
3. `pnpm db:generate && pnpm db:migrate && pnpm db:seed` (seed applies `drizzle/custom/0001_functions_and_rls.sql`).
4. Create the first user in Studio → Authentication, set `app_metadata: {"business_id": 1}`, then `SEED_ADMIN_AUTH_USER_ID=<uuid> pnpm db:seed`.
5. **Storage** → New bucket (private) × 4: `products`, `attachments`, `exports`, `statements`. Uploads go through the server (`src/lib/files/storage.ts`, service role); clients receive signed URLs. Free tier 1 GB — move to R2 only if that fills.
6. pg_cron jobs (heavy runner + stuck jobs) — see docs/12 §5.
