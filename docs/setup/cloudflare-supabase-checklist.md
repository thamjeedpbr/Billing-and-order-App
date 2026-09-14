# Setup checklist — Supabase `fnxzwjmfzivafrkojgxu` + Cloudflare Worker `billing-and-order-app`

The Worker is already connected to this repo through **Workers Builds** (account `3d02d83e…`, service `billing-and-order-app`). Everything below is what remains; items marked 🔑 involve a secret and must be done by you.

## A. Supabase (once)
1. 🔑 Pooler host is `aws-0-ap-south-1.pooler.supabase.com:6543` (user `postgres.fnxzwjmfzivafrkojgxu`), migrations use the **session pooler** `aws-0-ap-south-1.pooler.supabase.com:5432` (the direct `db.<ref>` host is IPv6-only) — already in `.env.example`; only `[PASSWORD]` is missing in `.env.local`. ✅ Project region is **Mumbai (ap-south-1)** (recreated 2026-09-14; the old Tokyo project `hyrlguuvnttkrtsiryse` is to be deleted).
2. ✅ Publishable key `sb_publishable_…` is already in `.env.example`, `wrangler.jsonc` and the Cloudflare build variables. 🔑 Copy the **secret key** (`sb_secret_…`, Project Settings → API keys → Secret keys) into `.env.local` as `SUPABASE_SERVICE_ROLE_KEY` and into the Worker as a secret.
3. Database → **Extensions**: enable `pg_trgm`, `pg_cron`, `pg_net`, `pgcrypto`.
4. Authentication → Providers: Email enabled; disable public sign-ups (admins create users). Optional: Phone/OTP later.
5. Run from this repo: `pnpm db:migrate` then `pnpm db:seed` (creates permissions, demo business, roles, sequences, RLS, `claim_jobs()`).
6. Authentication → Users → **Add user** (your email/password). Copy its UUID → `SEED_ADMIN_AUTH_USER_ID=<uuid> pnpm db:seed` → you are Admin of the demo business. Set the user's **app_metadata** to `{"business_id": 1}` (Users → … → edit) so RLS/Realtime clients work later.
   - Shortcut for testing: `pnpm db:seed:users` creates 7 demo logins (`owner@demo.local` … `viewer@demo.local`, one per default role, password `Demo@12345`; override with `SEED_DUMMY_PASSWORD` / `SEED_DUMMY_DOMAIN`). Dev/demo projects only — never on production.
7. Database → **Cron** (pg_cron): add `release-stuck-jobs` every 5 min → `select release_stuck_jobs();`. The heavy Edge Function runner comes with Phase 1 jobs (docs/12 §5).

## B. Cloudflare (once)

**Current state (2026-09-14):** Worker deployed and healthy; DB via the `DATABASE_URL` Worker secret (Supabase pooler); files via Supabase Storage; no R2; Hyperdrive optional later. Bundle is ~2.6 MiB gzip (limit 3 MiB on free) — `resvg.wasm` from Next's OG-image support is the big item; trim later.

1. 🔑 **Hyperdrive** → Create → origin = Supabase *pooler* host, port 6543, database `postgres`, user `postgres.fnxzwjmfzivafrkojgxu`, your DB password → copy the Hyperdrive **ID** into `wrangler.jsonc` → `hyperdrive[0].id` (replace `REPLACE_WITH_HYPERDRIVE_ID`). Commit.
2. ~~R2~~ — **not used**: files go to **Supabase Storage** (decision 2026-09-14). Create private buckets in Supabase → Storage: `products`, `attachments`, `exports`, `statements`.
3. 🔑 Worker → **Settings → Variables and Secrets** → add secret **`DATABASE_URL`** = `postgresql://postgres.fnxzwjmfzivafrkojgxu:<PASSWORD>@aws-0-ap-south-1.pooler.supabase.com:6543/postgres` (needed until Hyperdrive is on). Then:
   - Variables (plain): none needed beyond `wrangler.jsonc` vars, but set `APP_URL` to the real `*.workers.dev` URL (or custom domain) and `NEXT_PUBLIC_SUPABASE_ANON_KEY` if you prefer the dashboard over the file.
   - 🔑 Secrets: `SUPABASE_SERVICE_ROLE_KEY`, `JOB_RUNNER_SECRET` (any long random string).
4. Worker → **Settings → Build** (Workers Builds): ✅ build command `pnpm run build` (= `opennextjs-cloudflare build`, which runs `next build` once — see open-next.config.ts `buildCommand`; **never** put `opennextjs-cloudflare build` inside the `build` script together with `next build`, it recurses forever), deploy `npx wrangler deploy`, build variables `NEXT_PUBLIC_SUPABASE_URL` + `NEXT_PUBLIC_SUPABASE_ANON_KEY` added. Once `DATABASE_DIRECT_URL` is added as a build secret, change the build command to:
   - Build command: `pnpm run db:migrate && pnpm run build`
   - Deploy command: `pnpm exec wrangler deploy`
   - Root directory: `/` · Node version: 22 (add a `.node-version` file or set in build settings)
   - 🔑 Build variables/secrets: `DATABASE_DIRECT_URL` (direct 5432 URI with password) — used only by `db:migrate` during the build; `NEXT_PUBLIC_SUPABASE_URL`, `NEXT_PUBLIC_SUPABASE_ANON_KEY` (needed at build time by Next).
5. Worker → **Triggers → Cron**: the two crons in `wrangler.jsonc` deploy automatically. Health check: Cloudflare → Notifications/Health Checks → `https://<worker>/api/health`.
6. Optional now, required later: custom domain; Rate limiting rule on `/login` and `/s/*`.

## C. How schema changes flow (your question)
- You change the Drizzle schema in `src/lib/db/schema/*.ts` → `pnpm db:generate` writes a SQL migration in `drizzle/` → commit + push.
- **Cloudflare does not touch Postgres by itself.** The migration is applied by `pnpm db:migrate` which runs **inside the Workers Build** (step B4 build command) against `DATABASE_DIRECT_URL` **before** the new Worker is deployed. So: push to `main` → build → migrate Supabase → deploy Worker. Same order in `.github/workflows/ci.yml` if you use GitHub Actions instead.
- Data changes made in the Supabase dashboard (Table Editor) are live immediately but not tracked; do schema changes only through migrations.
- Local dev: `pnpm db:migrate` against your `.env.local` URLs (cloud project or `supabase start`).

## D. Verify
`curl https://<worker>.workers.dev/api/health` → `{"ok":true,"db":"up"}` · open `/login` → sign in with the user from A6 → Dashboard shows your permission count.

## Hyperdrive (done 2026-09-14)
- Config `billing-db` (id `b7b436ed4c5a4be29f35bb9f1a50fcc3`) → Supabase **session pooler, port 5432**; bound as `HYPERDRIVE` in wrangler.jsonc. The app prefers it over the `DATABASE_URL` secret (`src/lib/db/client.ts`), which can now be removed from the Worker.
- Local Workers runtime (`wrangler dev` / `pnpm cf:preview`) needs `CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_HYPERDRIVE=<DATABASE_DIRECT_URL>` in the shell; `next dev` keeps using `.env.local`.
- `initOpenNextCloudflareForDev()` runs only in development, otherwise `next build` aborts asking for that local string.
