# 02 — Architecture & Tech Stack

## Stack (recommended)

| Layer | Choice | Why |
|---|---|---|
| Framework | **Next.js 15+ (App Router, React Server Components, Server Actions)** | One codebase for UI + API, streaming, great DX |
| Language | **TypeScript (strict)** | Shared types DB → server → client |
| DB | **PostgreSQL (Supabase)**, accessed via **Cloudflare Hyperdrive → Supavisor pooler** | JSONB, RLS, pg_cron, pg_trgm; see doc 10 |
| ORM | **Drizzle ORM** + `drizzle-kit` migrations | SQL-close, type-safe, no runtime engine, easy raw SQL for reports. (Prisma is fine too; Drizzle is lighter and handles Postgres features better.) |
| Validation | **Zod** (shared schemas for forms + server actions) | Single source of truth |
| UI | **Tailwind CSS + shadcn/ui (Radix)** | Accessible primitives, fully ownable components |
| Tables | **TanStack Table** (server-side pagination/sort/filter) | Handles 100k+ rows |
| Forms | **react-hook-form** + Zod resolver | Fast, uncontrolled, nested line items |
| Client data | **TanStack Query** for POS/search; RSC + `revalidatePath` for pages | Fast interactive screens, simple pages |
| Auth | **Supabase Auth** (`@supabase/ssr`), claims `business_id`/roles in `app_metadata` | Works on Workers, powers RLS + Realtime auth |
| Permissions | Own RBAC (`roles`, `permissions`, `role_permissions`) checked in a `can()` helper on server | Mirrors reference permission names |
| Charts | **Recharts** | Dashboard + reports |
| PDF / print | HTML receipts via browser/print agent; **Cloudflare Browser Rendering** for A4 PDFs → R2 | Thermal 58/80 mm + A4 |
| Excel | **SheetJS (`xlsx`)** — pure JS, Workers-safe | Import & export |
| Background jobs | **Cloudflare Queues** (+ Cron Triggers) and **Supabase pg_cron** for SQL-only jobs | PDF, exports, imports, WhatsApp/email; nightly stock recompute |
| File storage | **Supabase Storage** (private buckets, signed URLs; 1 GB free) — R2 only if it outgrows | Product images, attachments, PDFs, exports |
| Real-time | **Supabase Realtime** (Postgres changes + broadcast) | KDS, print agent, token display |
| Caching | none persistent (all pages dynamic); Cache API/KV later if needed | Keep infra minimal |
| Testing | Vitest (unit), Playwright (e2e POS flow) | |
| Hosting | **Cloudflare Workers via `@opennextjs/cloudflare`** + **Supabase** (decided) | Full plan in doc 10 |
| Observability | Workers Logs + `@sentry/cloudflare` + `audit_logs` table | |

## High-level architecture

```
Browser (React) ──RSC/Server Actions──▶ Next.js on Cloudflare Workers (OpenNext)
        │                                    │
        │  TanStack Query (POS, search)      ├── /lib/services/*  (business logic, transactions)
        │                                    ├── /lib/db (Drizzle) ──Hyperdrive──▶ Supabase Postgres
        │                                    ├── /lib/auth (Supabase Auth, RBAC)
        │                                    ├── R2 (files) · Queues (jobs) · Browser Rendering (PDF)
        │                                    └── Supabase Realtime ──▶ KDS / token display / print agent → LAN printers
```

Rules:
- **All writes go through service functions** in `lib/services` that run inside a DB transaction. Server actions and API routes are thin wrappers that validate input (Zod) → check permission → call the service.
- **Reports are SQL** (Drizzle `sql` templates or SQL views / materialised views), not ORM loops.
- **Tenant scoping**: every tenant table has `business_id`; every query goes through a `withBusiness(db, businessId)` helper. Consider Postgres RLS later.
- **Money** as `numeric(18,4)`; never JS floats — use `decimal.js` or integer minor units on the server.

## Folder layout

```
src/
  app/
    (auth)/login, forgot-password
    (app)/                      # authenticated shell (sidebar + topbar)
      dashboard/
      pos/                      # full-screen POS (no sidebar)
      sales/         [list, new, [id], returns, quotations, drafts]
      purchases/     [list, new, [id], orders, returns]
      contacts/      [customers, suppliers, [id] (ledger, payments, docs)]
      products/      [list, new, [id], variations, price-groups, import, labels]
      inventory/     [stock, adjustments, transfers, opening-stock]
      payments/      [list, accounts, cash-register]
      reports/       [one folder per report]
      settings/      [business, locations, taxes, units, brands, categories, invoice, users, roles, custom-fields]
    api/                        # only for webhooks, printing, public invoice links
  components/
    ui/            # shadcn primitives
    data-table/    # reusable server-driven table
    forms/         # field wrappers, money/qty inputs, combobox with quick-create
    pos/           # cart, product grid, payment modal, keypad
  lib/
    db/            # drizzle schema (one file per domain), client, migrations
    services/      # contacts.ts, products.ts, pricing.ts, purchases.ts, sales.ts, returns.ts, stock.ts, payments.ts, numbering.ts, reports/*.ts
    auth/          # session, rbac, permissions list
    validation/    # zod schemas shared with client
    utils/         # money, dates, tax math, barcode
  workers/         # pg-boss job handlers
```

## Multi-tenancy model
Same as the reference: `businesses` (tenant) → `locations` (branches) → data. A `user` belongs to one business; a `super_admin` flag allows a hosted SaaS control panel later. All unique constraints include `business_id`.

## Environments
Secrets via `wrangler secret` (`SUPABASE_*`, `RESEND_API_KEY`, `WHATSAPP_*`); bindings (Hyperdrive, R2, Queues, Browser) in `wrangler.toml`. Migrations run in CI against the Supabase direct connection (`drizzle-kit migrate`) before `wrangler deploy`. See doc 10.
