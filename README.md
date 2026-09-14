# Billing & Order App (NextPOS)

POS + orders + stock + kitchen + manufacturing for small trading businesses. Next.js on Cloudflare Workers, Supabase Postgres.

- **Plan & specs:** [`docs/`](docs/README.md) — start with [`docs/00-feature-overview.md`](docs/00-feature-overview.md)
- **Stack:** [`docs/02-architecture-tech-stack.md`](docs/02-architecture-tech-stack.md) · **Hosting:** [`docs/10-hosting-cloudflare-supabase.md`](docs/10-hosting-cloudflare-supabase.md)

## Local setup
```bash
pnpm install
cp .env.example .env.local            # fill Supabase keys
pnpm dlx supabase start               # local Postgres/Auth (see supabase/config.md)
pnpm db:generate && pnpm db:migrate && pnpm db:seed
pnpm db:seed:users   # demo logins owner/manager/cashier/cutter/store/accounts/viewer @demo.local, password Demo@12345 (dev only)
pnpm dev                              # http://localhost:3000
```
Preview in the Workers runtime: `pnpm cf:preview`. Deploy: `pnpm cf:deploy` (or push to `main` — see `.github/workflows/ci.yml`).

## Status
Phase 0 scaffold (docs/08): tenant/auth/RBAC/jobs schema, Supabase Auth login, permission registry + default roles, numbering service, jobs queue, app shell, health/cron routes, CI. Phase 1 (master data) next.
