# 11 — Free-Tier Deployment (Cloudflare Free + Supabase Free)

Goal: run NextPOS end-to-end at **₹0/month** for development, demos and pilot use, and know exactly what to flip when moving to paid (Workers Paid $5 + Supabase Pro $25).

> Verdict: free tier is fine for **dev / demo / a single low-traffic pilot shop**. Do **not** keep real billing data of a live business on Supabase Free (no daily backups, project pauses after 7 idle days).

## 1. Limits that matter

| Limit | Cloudflare Workers **Free** | Workers **Paid** | Impact on NextPOS |
|---|---|---|---|
| CPU time per request | **10 ms** | 30 s (configurable up to 5 min) | Heavy pages/reports/Excel can be killed mid-render |
| Compressed bundle size | **3 MB** | 10 MB | OpenNext Next.js bundles are often 3–6 MB → deploy fails |
| Requests | 100k / day | 10M / month included | OK for 1–5 shops if no polling |
| Queues | **not available** | included | No background job service |
| Browser Rendering (PDF) | ~10 min / day | more + pay-as-you-go | Few PDFs/day only |
| Cron Triggers | up to 5 | more | Enough |
| Hyperdrive | available | available | OK |
| R2 | 10 GB storage, 10M reads, 1M writes / month | same + PAYG | OK |
| KV / D1 | available (limits) | | OK for cache |
| Workers Logs | 200k events/day | more | OK |

| Limit | Supabase **Free** | Supabase **Pro** |
|---|---|---|
| Database | 500 MB, shared CPU | 8 GB, dedicated |
| Pausing | **pauses after 7 days inactivity** | never |
| Backups | none | daily (7 days) + PITR add-on |
| Realtime | 200 concurrent, 2M messages/mo | 500+ |
| Storage | 1 GB | 100 GB |
| Auth MAU | 50k | 100k |
| Edge Functions | 500k invocations | 2M |
| pg_cron, pg_trgm, RLS | available | available |

## 2. Workarounds, one per blocker

### 2.1 Bundle size (3 MB) — the first thing that will break
1. Measure: `npx opennextjs-cloudflare build && wrangler deploy --dry-run --outdir dist` and check the reported compressed size.
2. Keep out of the Worker: `exceljs`, `puppeteer`, `pdfkit`, `moment`, `lodash` (full), chart libraries in server code, icon mega-packs. Use `xlsx` (SheetJS) only via dynamic `import()` inside the route that needs it, `date-fns` sub-path imports, `lucide-react` with `optimizePackageImports`.
3. `next.config.ts`:
   ```ts
   experimental: { optimizePackageImports: ['lucide-react', 'date-fns', '@radix-ui/react-icons'] },
   serverExternalPackages: [],   // nothing native
   ```
4. Split rarely-used server code (reports, imports, label PDF) into **separate Workers** if still over: e.g. `nextpos-reports` Worker bound via Service Binding — each Worker gets its own 3 MB.
5. Ship static assets (images, fonts) through the `[assets]` directory, not the bundle.
6. If still over after all that → Workers Paid is the answer; don't fight it further.

**Measured (2026-09-14, Phase 1):** 2.84 MiB gzip unminified → **2.50 MiB with `"minify": true` in wrangler.jsonc**. Next 16's app-page runtime embeds the OG-image engine (satori + resvg.wasm ≈ 0.5 MiB gzip) and cannot be traced out; `outputFileTracingExcludes` has no effect under OpenNext. Headroom ≈ 0.5 MiB; app code itself is small. If the limit is hit → Workers Paid.

### 2.2 CPU time (10 ms)
- I/O waiting (DB, R2, fetch) is **not** counted, only JS execution. So: push aggregation into **SQL views** (`sale_line_profit`, `stock_report`, `daily_sales_summary`) and return small result sets.
- Paginate every list at **25 rows**; no "show all"; no server-side rendering of > 200 rows.
- Prefer **Server Components that render small JSON-ish tables**; keep heavy client rendering in the browser (TanStack Table on the client, data via server action).
- Excel export: build the file **in the browser** with SheetJS from the paginated JSON (loop pages client-side) — zero Worker CPU.
- ESC/POS rendering: tiny; fine. A4 PDF: see 2.4.
- Add `export const dynamic = 'force-dynamic'` only where needed; let static shells be cached.
- Monitor `cpuTime` in Workers Logs; anything > 8 ms gets refactored.

### 2.3 No Queues → Postgres-backed job table + Cron Trigger / pg_cron
```sql
create table jobs (
  id bigint generated always as identity primary key,
  business_id bigint, kind text not null,          -- export_xlsx | import_csv | send_whatsapp | send_email | pdf
  payload jsonb not null, status text not null default 'queued',   -- queued|running|done|failed
  attempts int not null default 0, run_after timestamptz not null default now(),
  last_error text, created_at timestamptz not null default now(), finished_at timestamptz
);
create index jobs_queue_idx on jobs (status, run_after) where status = 'queued';
```
- **Cron Trigger every minute** (`crons = ["* * * * *"]`, counts as 1 of 5) calls `scheduled()` in the Worker → claims up to N jobs (`update … where id in (select … for update skip locked) returning *`) → processes each in **small chunks** (≤ 500 rows) and re-queues itself with progress in `payload` so no single run exceeds 10 ms CPU.
- Alternatively run the consumer as a **Supabase Edge Function** (Deno, 2 s CPU on free) triggered by **pg_cron** every minute or by a **Database Webhook** on `insert into jobs`. Edge Functions have far more CPU headroom than a free Worker — use them for imports and WhatsApp/email sending.
- Recommended split on free tier: **Worker = web app + light jobs via Cron**, **Supabase Edge Function = heavy job runner**, `jobs` table = queue. Full design, DDL, `claim_jobs()` function, runner code and triggers in [12-job-runner-supabase-edge-functions.md](12-job-runner-supabase-edge-functions.md). Switching to Cloudflare Queues later is a 1-file change.

### 2.4 PDFs without Browser Rendering minutes
- Receipts/KOT: never PDF — HTML print or ESC/POS via print agent.
- Invoice/ledger PDF: generate **in the browser** (`window.print()` → "Save as PDF", or client-side `pdfmake`/`@react-pdf/renderer` in a client component) and, for sharing, upload the resulting blob to R2 via presigned URL. Zero Worker CPU, zero Browser Rendering.
- Public invoice link (`/invoice/[publicId]`) serves **HTML** with print CSS; WhatsApp gets the link, not a PDF. Good enough for most customers.
- Keep Browser Rendering for the rare server-side PDF (≤ 10 min/day ≈ 50–100 invoices/day).

### 2.5 Requests / day (100k)
- No polling anywhere: KDS, token display, print agent, POS badges all use **Supabase Realtime** (does not touch the Worker).
- Static assets are served from Cloudflare's asset layer (not counted as Worker requests when using `[assets]` with `run_worker_first = false`).
- Cache GET pages/APIs that are safe (`Cache-Control`, `revalidate`), e.g. product search results for 10 s.
- Rough budget: a busy shop ≈ 3k–6k Worker requests/day. 100k covers ~15 shops.

### 2.6 Supabase Free pausing & backups
- Pausing: the pg_cron jobs and daily app use normally keep it active; add a **Cloudflare Cron Trigger** (daily) hitting `/api/health` which runs a trivial query → project never idles. (Counts as 1 of 5 crons.)
- Backups: weekly `pg_dump` is not possible from a Worker; instead run a **GitHub Actions** scheduled workflow (free) that `pg_dump`s to R2 nightly. Or use Supabase's manual backup download before risky changes.
- 500 MB: audit_logs, stock_movements and print_jobs grow fastest → pg_cron purge of `print_jobs` > 30 days, `kitchen_events` > 90 days; audit_logs kept (they're small).

### 2.7 Images
- Cloudflare Images transformations are paid → resize **client-side before upload** (canvas, max 1200 px, WebP) and store a single size + a 200 px thumb in R2. Free.

### 2.8 Email / WhatsApp
- Email: Resend free (3k/mo) or Brevo free (300/day). WhatsApp: your Meta Cloud API (1k free service conversations/mo). Both sent from Edge Function job worker.

## 3. Free-tier architecture (what changes vs doc 10)

```
Browser ──▶ Cloudflare Worker (Next.js, ≤3 MB, ≤10 ms CPU/request)
              ├─ Hyperdrive ─▶ Supabase Postgres (views do the heavy lifting)
              ├─ R2 (files, client-generated PDFs, cache)
              ├─ Cron Trigger (1/min) ─▶ light job claims       ┐
              └─ /api/health daily keep-alive                   │ jobs table
Supabase Edge Functions (pg_cron / DB webhook) ─▶ heavy jobs    ┘
Supabase Realtime ─▶ KDS, token display, print agent ─▶ LAN printers
GitHub Actions (cron) ─▶ pg_dump → R2 backups, migrations, deploy
```

## 4. wrangler.toml (free)
```toml
name = "nextpos"
main = ".open-next/worker.js"
compatibility_date = "2025-09-01"
compatibility_flags = ["nodejs_compat"]
[assets] directory = ".open-next/assets"
[[hyperdrive]] binding = "HYPERDRIVE"  id = "<id>"
[[r2_buckets]] binding = "R2"  bucket_name = "nextpos-files"
[[r2_buckets]] binding = "NEXT_INC_CACHE_R2_BUCKET"  bucket_name = "nextpos-cache"
[triggers] crons = ["* * * * *", "30 20 * * *"]     # job runner every minute; daily keep-alive 02:00 IST
# no [[queues]], no [browser], no [limits] on free
```

## 5. Guardrails to build in from day 1 (so the paid switch is trivial)
- `lib/jobs/queue.ts` exposes `enqueue(kind, payload)`; implementation picks **Cloudflare Queue if binding exists, else `jobs` table**.
- `lib/pdf.ts` exposes `renderPdf(html)`; implementation picks **Browser Rendering if binding exists, else returns `null`** and the UI falls back to client print.
- `lib/files.ts` always R2 — same on both tiers.
- Every list/report query has `limit` ≤ 200 enforced server-side.
- CI prints bundle size and fails the build above 2.8 MB on the free-tier branch.

## 6. When to move to paid (any one of these)
- Deploy fails on bundle size after the 2.1 checklist.
- Workers Logs show CPU-limit errors on normal pages.
- First real shop goes live (Supabase Pro for backups; Workers Paid for headroom).
- More than ~10 shops or heavy reporting users.

Switch cost: add `[[queues]]`, `[browser]`, `[limits]` to `wrangler.toml`, upgrade Supabase project → no code changes thanks to §5.
