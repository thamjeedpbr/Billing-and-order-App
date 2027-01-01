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
Deploy: the website runs on the VPS (`deploy/vps`). Tag a commit on `main` with `web-v1.2.3` (website) or `v1.2.3` (website and apps); `.github/workflows/ci.yml` updates the databases and deploys to the VPS. Nothing deploys to Cloudflare or Vercel any more.

## Tests
`pnpm test` runs the unit tests. The database suites (stock engine, stock through the services, sale edit) run only against
`TEST_DATABASE_URL` (shell or `.env.local`), a disposable database. They never use `DATABASE_URL`, and they refuse to run if
the two match. Each test is rolled back, but it still takes row locks and uses up id sequence values, so never point it at production. Build one once:
```bash
createdb billing_test   # plus Supabase's auth schema/roles, e.g. a `supabase start` database
DATABASE_URL=postgresql://…/billing_test DATABASE_DIRECT_URL=postgresql://…/billing_test pnpm db:migrate
DATABASE_URL=postgresql://…/billing_test DATABASE_DIRECT_URL=postgresql://…/billing_test pnpm db:seed   # + one row in `users`
TEST_DATABASE_URL=postgresql://…/billing_test pnpm test
```
The suite sets `STOCK_SELF_CHECK=1`, which makes the stock engine check stock level = Σ ledger = Σ batches after every call.

## Status
See [`docs/17-implementation-status.md`](docs/17-implementation-status.md). Phases 0–2 complete; Phase 3 (sales & POS) core complete — POS, invoices, returns, customer ledger/statements, cash register. Next: sales orders + kitchen stations (3c).
