# 10 — Hosting Plan: Cloudflare + Supabase

Target: **Next.js on Cloudflare Workers** (via OpenNext) + **Supabase** (Postgres, Auth, Storage, Realtime). This replaces the earlier generic choices (Auth.js, pg-boss, Puppeteer, SSE) with equivalents that actually run on Workers.

## 1. What runs where

| Concern | Service | Notes |
|---|---|---|
| Next.js app (RSC, server actions, route handlers) | **Cloudflare Workers** via `@opennextjs/cloudflare` | `nodejs_compat` flag; one Worker for the whole app |
| Database | **Supabase Postgres** | Region: `ap-south-1` (Mumbai) for Kerala users |
| DB connections from Workers | **Cloudflare Hyperdrive → Supabase pooler (Supavisor, port 6543, transaction mode)** | Workers are stateless; Hyperdrive keeps warm pooled connections near the DB |
| ORM | Drizzle + `postgres` (postgres.js) driver, `prepare: false` | Transaction-mode pooler does not support prepared statements |
| Auth | **Supabase Auth** (email/password, optional OTP/magic link, phone OTP later) | `@supabase/ssr` for cookies in Next.js; our `users` table = profile keyed by `auth.users.id` |
| Multi-tenant security | `business_id` on every table + **Postgres RLS** using a JWT claim (`app_metadata.business_id`) | Defense-in-depth; service layer still scopes every query |
| Files (product images, attachments, PDFs, exports) | **Cloudflare R2** (S3-compatible) via Worker binding | Zero egress fees; Supabase Storage is an acceptable alternative if you want one vendor |
| Real-time (KDS, print agent, token display, POS order badges) | **Supabase Realtime** (Postgres Changes on `kitchen_tickets`, `print_jobs`, `document_lines`; Broadcast for ephemeral events) | Removes the need for SSE/WebSockets on Workers |
| Background jobs (PDF, Excel export, imports, WhatsApp sends) | `jobs` table + **Cloudflare Cron** (light) + **Supabase Edge Function** (heavy) — doc 12; **Cloudflare Queues** once on Workers Paid | Same handlers on both |
| Scheduled jobs (nightly stock recompute, drift report, token reset, summary refresh) | **Supabase `pg_cron`** for pure-SQL jobs; **Cloudflare Cron Triggers** for jobs that need app code | |
| PDF (A4 invoice, ledger, batch sheet) | **Cloudflare Browser Rendering** (Puppeteer API on Workers) → PDF → R2 → signed URL | Thermal receipts stay HTML/ESC-POS, no PDF needed |
| Excel import/export | **SheetJS (`xlsx`)** — pure JS, runs on Workers | exceljs is Node-stream heavy; avoid |
| Cache / ISR | OpenNext incremental cache on **R2** (or KV), tag cache on **D1/KV** per OpenNext docs | Most pages are dynamic anyway |
| Sessions / rate limits | Supabase Auth cookies; Cloudflare **Rate Limiting** rules on `/login`, `/api/print/*` | |
| Images | R2 + **Cloudflare Images** transformations (resize on the fly) | |
| Email | Resend / Brevo via Queue consumer | |
| WhatsApp | your existing Meta Cloud API integration, called from Queue consumer | |
| Domain, TLS, WAF, DDoS | Cloudflare | |
| Observability | Workers Logs + Sentry (`@sentry/cloudflare`) + Supabase logs; `audit_logs` table | |
| Errors/uptime | Cloudflare Health Checks on `/api/health` (checks DB via Hyperdrive) | |

## 2. Architecture

```
Browser / POS / KDS tablet / Token TV
   │  HTTPS (Cloudflare edge, WAF, cache)
   ▼
Cloudflare Worker (Next.js via OpenNext)
   ├─ Hyperdrive ──▶ Supabase Supavisor (6543) ──▶ Postgres (RLS, pg_cron, views)
   ├─ R2 (files, PDFs, exports, ISR cache)
   ├─ Queues ──▶ same Worker queue() handler (PDF, Excel, imports, WhatsApp/email)
   ├─ Browser Rendering (PDF)
   └─ Supabase Auth (JWT in cookies)

Supabase Realtime ◀── Postgres changes ──▶ KDS tablets, Token display, POS badges
                                         └▶ Print Agent (shop LAN) ──▶ IP thermal printers (ESC/POS :9100)
```

**Print agent on Cloudflare+Supabase**: the agent (Node/Go on a shop PC or Raspberry Pi) logs in with a Supabase service key scoped by RLS to its `print_agents` row, subscribes to `INSERT on print_jobs where printer_id in (its printers)` via Realtime, sends bytes to the printer, then `UPDATE print_jobs set status` (also via Supabase client). No inbound ports, no polling. Fallback: poll `/api/print/queue` every 3 s if Realtime disconnects.

**KDS**: subscribes to `kitchen_tickets` / `document_lines` changes filtered by `station_id` via Realtime; status actions go through server actions (which enforce permissions). Device login = Supabase anonymous sign-in + station PIN exchange for a scoped JWT.

## 3. Supabase setup

1. Project in `ap-south-1`; enable extensions: `pg_trgm`, `pg_cron`, `pgcrypto`, `pg_stat_statements`.
2. Schema from `03-database-schema.md` in a `public` schema; Drizzle owns migrations (`drizzle-kit migrate` in CI against the **direct** connection, port 5432 — never the pooler).
3. **Auth**: email/password; disable public sign-up (admin creates users) or allow sign-up = new business onboarding. Store `business_id`, `role_ids`, `location_ids` in `app_metadata` via a Postgres trigger/Edge Function on user creation and on role change (`auth.jwt() -> 'app_metadata' ->> 'business_id'`).
4. **RLS** on every tenant table:
   ```sql
   alter table documents enable row level security;
   create policy tenant_isolation on documents
     using (business_id = (auth.jwt() -> 'app_metadata' ->> 'business_id')::bigint);
   ```
   The app Worker connects with a **role that respects RLS** and sets the JWT claims per request (`set_config('request.jwt.claims', …)`) — or, simpler, uses the service role from the Worker and relies on the service layer + keeps RLS for Realtime/direct clients (KDS, print agent, future mobile app). **Recommendation**: service role in the Worker (performance, no per-request `set_config`), RLS enforced for every non-Worker client.
5. **Realtime**: enable publication `supabase_realtime` for `kitchen_tickets`, `document_lines` (kitchen columns), `print_jobs`; RLS policies decide who can subscribe.
6. **pg_cron** jobs: `recompute_stock_levels()` nightly 02:00 IST; `refresh materialized view daily_sales_summary` every 15 min; daily token sequence reset 04:00; purge `print_jobs` > 30 days.
7. Backups: Supabase daily backups (Pro) + weekly `pg_dump` to R2 via Cron Trigger.
8. Storage: if using Supabase Storage instead of R2, buckets `products`, `attachments`, `exports` with RLS by `business_id` path prefix.

## 4. Cloudflare setup

- `wrangler.toml` (Workers):
  ```toml
  name = "nextpos"
  main = ".open-next/worker.js"
  compatibility_date = "2025-09-01"
  compatibility_flags = ["nodejs_compat"]
  [assets] directory = ".open-next/assets"
  [[hyperdrive]] binding = "HYPERDRIVE"  id = "<hyperdrive-id>"
  [[r2_buckets]] binding = "R2"  bucket_name = "nextpos-files"
  [[r2_buckets]] binding = "NEXT_INC_CACHE_R2_BUCKET"  bucket_name = "nextpos-cache"
  [[queues.producers]] binding = "JOBS"  queue = "nextpos-jobs"
  [[queues.consumers]] queue = "nextpos-jobs"  max_retries = 5  dead_letter_queue = "nextpos-jobs-dlq"
  [browser] binding = "BROWSER"
  [triggers] crons = ["0 21 * * *"]          # 02:30 IST backup/exports
  [limits] cpu_ms = 30000
  ```
- Hyperdrive config points at the Supabase pooler URL (transaction mode). Drizzle client:
  ```ts
  import postgres from 'postgres'; import { drizzle } from 'drizzle-orm/postgres-js';
  export const db = () => drizzle(postgres(env.HYPERDRIVE.connectionString, { prepare: false, max: 5 }));
  ```
- Secrets via `wrangler secret put`: `SUPABASE_URL`, `SUPABASE_ANON_KEY`, `SUPABASE_SERVICE_ROLE_KEY`, `RESEND_API_KEY`, `WHATSAPP_TOKEN`, `SENTRY_DSN`.
- Environments: `preview` (per-branch Workers, Supabase **branching** or a second dev project) and `production`.
- CI (GitHub Actions): lint/test → `drizzle-kit migrate` (direct URL) → `opennextjs-cloudflare build` → `wrangler deploy`.
- Custom domain + Access policy (Cloudflare Zero Trust) in front of `/kds/*` and `/settings/*` optional.

## 5. Workers constraints and how the design handles them

| Constraint | Impact | Mitigation |
|---|---|---|
| No long-lived processes / websockets server (practical) | No SSE loop, no pg-boss | Supabase Realtime for push; Queues for jobs |
| CPU time limit (30 s default, raise via `limits`), 128 MB memory | Big Excel exports / imports | Process in Queue consumer in chunks (500 rows/message); stream results to R2; > 20k rows → async export with download link |
| No filesystem, no native modules | No sharp, no node-canvas, no Puppeteer binary | Cloudflare Images for resizing; Browser Rendering for PDF; SheetJS for Excel; pure-JS ESC/POS builder |
| Worker bundle size (10 MB compressed on paid) | Heavy deps | Keep report/PDF templating light; lazy `import()` in route handlers |
| Pooled connections only (no LISTEN/NOTIFY from the Worker) | Can't use Postgres NOTIFY from app | Realtime replaces it |
| Request body limit 100 MB (paid) | Large imports fine | Direct-to-R2 presigned uploads anyway |
| Cold start ~ms | none | — |

## 6. Local development
- `supabase start` (Docker) for local Postgres/Auth/Realtime, or a cloud dev project.
- `npm run dev` (Next.js dev server) with `DATABASE_URL` to local Supabase; `npm run preview` (`opennextjs-cloudflare preview`) to test inside the Workers runtime before deploy. Hyperdrive has a local-dev connection-string override.
- Print agent tested against a printer emulator (e.g. `python-escpos` dummy or a Rongta/Epson on LAN).

## 7. Free tier?
See [11-free-tier-deployment.md](11-free-tier-deployment.md) — workable for dev/demo/pilot with workarounds; upgrade for live shops.

## 8. Cost estimate (INR-ish, small business, 1–5 shops)
- Cloudflare Workers Paid: $5/mo (includes Queues, R2 10 GB, Browser Rendering allotment, Hyperdrive).
- Supabase Pro: $25/mo (8 GB DB, daily backups, no pausing, Realtime 500 concurrent). Free tier is OK for development only (project pauses after inactivity).
- Domain + email API: ~$5/mo. **Total ≈ $35/mo** for production; scales without re-architecture.

## 9. Changes to earlier docs caused by this decision
- 02: Auth.js → Supabase Auth; pg-boss → Cloudflare Queues + pg_cron; Puppeteer → Browser Rendering; S3 → R2; SSE → Supabase Realtime; exceljs → SheetJS.
- 05: KDS/print/display endpoints become Realtime subscriptions; HTTP endpoints remain as fallback.
- modules/kitchen-orders.md: print agent and KDS transport = Supabase Realtime.
- 08: Phase 0 includes Cloudflare + Supabase project setup, Hyperdrive, R2, Queues, CI deploy pipeline.
