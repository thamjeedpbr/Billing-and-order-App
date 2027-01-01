# CPU and memory: how the app uses them, and what was found (2026-11-24)

A review of where the app spends CPU and memory on Cloudflare Workers and on the VPS (`deploy/vps`), with the problems
found and what was done. Live figures for the VPS are on **Super admin › Server**.

## How it runs

### Cloudflare Workers
- Every request runs in a V8 isolate. Only CPU time counts against the Worker's limit; time spent waiting on the
  database or Supabase Auth does not. `placement: smart` runs the Worker near the database.
- `getDb()` is per request (`lib/db/client.ts`): sockets can't cross requests, so each request opens one postgres-js
  client with **one** connection (`max: 1`) to Hyperdrive, which keeps the real pool to Supabase. Queries a request
  sends at once (`Promise.all`) wait their turn on that one connection.
- Each page or server action checks the sign-in twice with Supabase Auth (`getUser()` in `proxy.ts` and in
  `lib/auth/session.ts`). That is two network round trips per request: time, not CPU.
- The cron Worker's schedule is off; light jobs run from the VPS (below). Static files are served by Workers Assets.

### The VPS
| What | How it is held back | Normal use |
|---|---|---|
| `billing@3101`, `billing@3102`: two Node servers behind nginx (round-robin, keep-alive) | `billing.slice`: 1 core in all, `MemoryHigh=3G`, `MemoryMax=4G`; each `--max-old-space-size=1536`; CPU weight half of Quikpair's | Each copy holds a pool of up to 5 database connections (10 in all) |
| nginx serves `/_next/static` from disk | — | No Node CPU for build files |
| `billing-cron.timer`: every 5 minutes, `curl` → `/api/cron` | runs in `billing.slice` | Per database: 6 daily/hourly job inserts (most hit their unique key and do nothing), up to 5 light jobs, the log mover; then each log database's partitions. A few dozen queries |
| `billing-update.service`: the self-update | `Nice=19`, idle disk priority, `CPUQuota=100%`, `MemoryMax=4G`, build heap 3 GB | About 10 minutes of one core and up to ~3.5 GB while `next build` runs: the biggest load this app puts on the machine |

## Findings

| # | Finding | Measured | Done |
|---|---|---|---|
| 1 | **The build copied the whole project into the server bundle.** `services/app-updates.ts` opened the update log by a path the build couldn't see through (`path.join(SPOOL(), run.log)`), so Next traced *every* file in the project into every server bundle. | Here: `.next/standalone` **2.7 GB** (desktop/ 1.8 GB, android/ 436 MB, spikes/ 368 MB) and the same again in `.open-next`. On the VPS (clean checkout): ~42 MB of docs, migrations, source and tests in every release, packed with gzip and unpacked on one core. | Fixed: `turbopackIgnore` on that call, and `outputFileTracingExcludes` in `next.config.ts` for folders never read at runtime. The standalone bundle is now **79 MB**; the build warning is gone. |
| 2 | **Stuck jobs were never released.** `release_stuck_jobs()` exists (drizzle/custom/0001) but nothing called it. A job whose run was cut off (an instance restarted during a deploy, a timeout) stayed `running` forever: a ZATCA submission, a Razorpay refund or a WhatsApp message never sent. | — | Fixed: `runLightJobs` calls it first (jobs locked over 10 minutes go back to the queue, or to failed once out of attempts). Super admin › Server shows stuck jobs. |
| 3 | **Every POS polled the kitchen-print problems twice.** `KitchenPrintAlert` ran its own 30 s timer next to the 30 s safety poll `useLiveUpdates` already runs. | 4 requests a minute per open POS instead of 2 (each a server action: session check + a query). | Fixed: its own timer only runs when there is no live channel (as `RepairBoard` already does). |
| 4 | Update clean-up: old release folders were chosen **by date**, so a release after a rollback deleted the good release and kept the bad one. Build files of the previous release could be deleted after 7 days, so Roll back could serve pages with missing files. `dist/`, `.next/` and the pnpm store in `/var/lib/billing-build` were never cleaned; `history.jsonl` grew forever. | — | Fixed: see UPDATES.md › What is kept. Tested on a fake release tree (release, release, release, rollback, release after the rollback, a failed release, a rollback to a release whose files were cleaned). |
| 5 | The light queue runs at most **5 jobs per database every 5 minutes** (60 an hour). A burst of WhatsApp messages or ZATCA submissions waits. | — | Not changed (throughput, not CPU). Super admin › Server shows how many wait and for how long; raise the `limit` in `runLightJobs` if it backs up. |
| 6 | **Workers: route handlers and server actions opened a database client on every `getDb()` call.** `getDb()` kept its per-request client with React `cache()`, which memoises only inside a page (RSC) render; route handlers (`/api/*`) and server actions run outside one, so every call opened its own postgres-js client and connection to Hyperdrive. | `pnpm cf:preview` with a counter in `make()`, against a throwaway Postgres. Before: 5 `getDb()`/`getControlDb()` calls → page render **1** client, route handler **5**, server action **5**; one `/api/cron` tick **31**. After: **1** in each (cron 1, `/api/health` 1); 6 requests at once → 6 clients, one each. | Fixed: `lib/db/client.ts` keeps the request's clients (control + one per business/log database) in a WeakMap keyed by OpenNext's per-request context (`getCloudflareContext()`, a new object per fetch in its AsyncLocalStorage). Nothing at module scope outlives the request. Watch for: with one connection per database per request, code that calls `getDb()` inside a transaction instead of using `tx` now waits forever in actions and routes too (it already did in pages); the services pass `tx` (`enqueueTx`, `enqueueJob`), and the cron tick ran its jobs fine. |
| 7 | Two Supabase Auth round trips per request (`proxy.ts` and `session.ts` both call `getUser()`). | — | Not changed: latency, not CPU. `getClaims()` (local JWT check) in the proxy would remove one. |
| 8 | Database queries: the job queue has its claim index; the log databases' `max(created_at)` uses `audit_logs_created_idx`. A full slow-query review needs `pg_stat_statements` on the live database. | Not measured | Left as a follow-up (read-only, needs an OK to look at the live database). |
| 9 | **Signed-in pages hung while `/api/health` still answered (2026-11-28).** Over Supabase's transaction pooler (port 6543), postgres.js queries sometimes got no answer: the database showed them `active`, waiting on `ClientRead`, for over 85 minutes, so its 2-minute `statement_timeout` never fired. Each one held one of a copy's 5 pool connections for good. One also held a read lock on `businesses`, so `db:custom` (`alter table … enable row level security`) timed out and stopped an update. | Literal-SQL bursts through 6543: **51 of 72** stuck. Through the session pooler (5432): **0 of 72**, and 0 of 180 Storage-page bursts. | Fixed: `/etc/billing/billing.env` uses port **5432**. Also `lib/db/query-limit.ts`: every statement the app sends (each one inside a transaction too) fails after `DB_QUERY_TIMEOUT_MS` (default 60 s, 0 = off), and `client.ts` closes that pool so the next `getDb()` opens fresh connections. To clear a stuck one by hand: `pg_terminate_backend` on `pg_stat_activity` rows that are `active` + `ClientRead` for over 10 minutes. |
| 10 | **Missing indexes (2026-12-14).** No index on `stock_movements.document_line_id` (profit reports, commissions, product sales, `reverseDocumentStock` read the whole ledger per line), none on `stock_movements` by business, `payments` by business + date or by account, `stock_layers` by source document / line, `document_lines.product_id`; lists sorted by `id desc` had no matching index. | Read from code; not measured on the live database | Fixed: migration 0098 (9 indexes). `EXPLAIN ANALYZE` on the live database would confirm the gain. |
| 11 | **React `cache()` does nothing in server actions**, so one bill save ran the sign-in check (Supabase Auth over HTTPS), the login-directory and tenant lookups 4–5 times (every `getDb()` repeats them), and `setDisplayTimeZone` / `setDisplayCurrency` were lost inside actions. Finding 7 is still open: the proxy and the session each call `getUser()` once. | Read from React's source: `cache` calls straight through with no render dispatcher | Fixed: `lib/request-cache.ts` — `action()` runs inside a per-call store; `requestCache` replaces `cache` in session.ts, tenant.ts, log.ts and format.ts. `forgetRequestCache()` after a sign-in cookie changes. `/api/version` skips the proxy. |
| 12 | **Every POS bill re-rendered the POS twice.** Any `revalidatePath` in an action makes Next re-render the calling page in the action's response (before the cashier sees "done"), and the POS then calls `router.refresh()` itself. The page carried up to 2,000 items (~1 MB). | — | Fixed: `saveSale` from the POS and `createSalesOrder` don't revalidate (the POS refreshes itself); `POS_PRELOAD` 2000 → 500; a scan tries the indexed exact barcode / SKU before the ORed name search. |
| 13 | **Browser bundle**: Zod (~390 KB) reached the POS through `barcode/scan.ts` and `print/picture.ts`; supabase-js (~250 KB) was on every screen through `live-client.ts`; the Malayalam and Hindi words loaded for everyone. | `.next/diagnostics/route-bundle-stats.json` (Dec 10 build) | Fixed: the schemas moved to `scan-settings.ts` / `picture-schema.ts`; supabase-js is imported when a channel first opens; the POS page sends only its language's words (`i18n/dicts.ts`). |
| 14 | **POS typing**: each key re-filtered the catalog with `toLowerCase()` ×3 per item and redrew the whole grid; the cart was written to localStorage on every change. | — | Fixed: search keys built once per catalogue, the grid follows a deferred value and is `memo`ised, the in-cart map is memoised, the cart is saved 300 ms after the last change (at once when the page hides). |

Other polling, checked and fine: live screens poll every 30 s (8 s while their channel is down) and only while
visible; the repair board polls only without a live channel; Super admin › Updates polls every 3 s only while an update
runs; Super admin › Server refreshes every 10 s only while it is open and visible.

## Super admin › Server

Reads `/proc/stat` (two samples 0.4 s apart: busy, disk wait, VPS steal), `/proc/meminfo`, `/proc/mounts` + `statfs`
per disk, `os.loadavg()`, and the systemd cgroups of `billing.slice` (each copy's memory, CPU and start time, the
slice's limits, whether `billing-update.service` is building). Each copy is checked through its own `/api/health`.
Nothing runs a command or needs root. From the database: its size, the six biggest tables, and the job queue
(waiting, later, running, stuck, failed today). On Workers only the database and the queue are shown.
