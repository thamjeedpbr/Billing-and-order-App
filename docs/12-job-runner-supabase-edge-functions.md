# 12 — Job Runner: `jobs` table + Cloudflare Cron + Supabase Edge Functions

Laravel-style database queue (`dispatch()` → `queue:work`) rebuilt for Cloudflare Free + Supabase. Cloudflare **Queues** is paid-only; Cloudflare gives **5 Cron Triggers** free, Supabase gives **pg_cron**, **Database Webhooks** and **Edge Functions** (Deno, ~2 s CPU/invocation on free, 500k invocations/month).

## 1. Design

```
App (Worker) ── enqueue() ──▶ jobs table ◀── claim/run ── ┬─ Cloudflare Cron (1/min): LIGHT jobs (≤10 ms CPU)
                                                          └─ Supabase Edge Function `job-runner`: HEAVY jobs
                                                               triggered by pg_cron (1/min) + DB webhook on insert
```

- **One table, two runners.** Each job `kind` is tagged `light` or `heavy`; each runner only claims its class.
- **Light** (Worker cron): mark overdue invoices, refresh small caches, send one WhatsApp/email message, generate a KOT reprint, purge old rows.
- **Heavy** (Edge Function): CSV/Excel imports, bulk price updates, Excel/PDF exports, ledger PDFs, bulk WhatsApp reminders, nightly stock recompute drift check, backups trigger.
- Either runner can be switched to **Cloudflare Queues** later: `enqueue()` is the only producer API.

## 2. Table

```sql
create type job_status as enum ('queued','running','done','failed','cancelled');
create table jobs (
  id            bigint generated always as identity primary key,
  business_id   bigint references businesses(id),
  kind          text not null,                       -- 'import_products', 'export_report', 'send_whatsapp', ...
  class         text not null default 'heavy',       -- 'light' | 'heavy'
  payload       jsonb not null default '{}',
  progress      jsonb not null default '{}',         -- {done: 1500, total: 20000, cursor: '...'}
  status        job_status not null default 'queued',
  priority      smallint not null default 5,         -- 1 = highest
  attempts      int not null default 0,
  max_attempts  int not null default 3,
  run_after     timestamptz not null default now(),
  locked_at     timestamptz, locked_by text,
  last_error    text,
  result        jsonb,                               -- {file_url: ...} etc.
  idempotency_key text,
  created_by    bigint references users(id),
  created_at    timestamptz not null default now(), started_at timestamptz, finished_at timestamptz
);
create index jobs_claim_idx on jobs (class, priority, run_after) where status = 'queued';
create unique index jobs_idem_uq on jobs (idempotency_key) where idempotency_key is not null;

-- Claim N jobs atomically (Laravel's "reserve")
create or replace function claim_jobs(p_class text, p_worker text, p_limit int default 5, p_lock_seconds int default 300)
returns setof jobs language sql as $$
  with picked as (
    select id from jobs
    where status = 'queued' and class = p_class and run_after <= now()
    order by priority, run_after
    for update skip locked
    limit p_limit
  )
  update jobs j set status = 'running', locked_at = now(), locked_by = p_worker,
                    attempts = attempts + 1, started_at = coalesce(started_at, now())
  from picked where j.id = picked.id
  returning j.*;
$$;

-- Release stuck jobs (worker died) — run by pg_cron every 5 min
create or replace function release_stuck_jobs() returns void language sql as $$
  update jobs set status = case when attempts >= max_attempts then 'failed' else 'queued' end,
                  locked_at = null, locked_by = null,
                  last_error = coalesce(last_error, 'lock expired')
  where status = 'running' and locked_at < now() - interval '10 minutes';
$$;

-- Realtime: enable so the UI can show progress bars
alter publication supabase_realtime add table jobs;
```

Job lifecycle helpers used by both runners: `complete(id, result)`, `fail(id, error)` → if `attempts < max_attempts` set `queued` with `run_after = now() + (30s × 2^attempts)` (exponential backoff), else `failed`. `requeue(id, progress)` → keeps `attempts`, sets `queued`, `run_after = now()` (used for chunked jobs).

## 3. Producer (app side)

```ts
// lib/jobs/queue.ts
export async function enqueue(kind: JobKind, payload: object, opts?: { businessId?: number; priority?: number; runAfter?: Date; idempotencyKey?: string; userId?: number }) {
  const cls = JOB_REGISTRY[kind].class;            // 'light' | 'heavy'
  if (env.JOBS_QUEUE) {                            // Cloudflare Queues binding present (paid) → use it
    await env.JOBS_QUEUE.send({ kind, payload, ...opts });
    return;
  }
  await db.insert(jobs).values({ kind, class: cls, payload, ...opts }).onConflictDoNothing();
}
```
`JOB_REGISTRY` maps `kind → { class, handler }` so both runners share the same handler code (published as a small internal package `@nextpos/jobs` used by the Worker and the Edge Function).

## 4. Runner A — Cloudflare Cron (light jobs)

```ts
// worker scheduled() via OpenNext custom worker wrapper
export default {
  ...openNextHandler,
  async scheduled(event, env, ctx) {
    if (event.cron === '* * * * *') ctx.waitUntil(runLightJobs(env));
    if (event.cron === '30 20 * * *') ctx.waitUntil(fetch(`${env.APP_URL}/api/health`)); // keep Supabase awake
  },
};
async function runLightJobs(env) {
  const claimed = await sql`select * from claim_jobs('light', ${'cf-cron'}, 5, 120)`;
  for (const job of claimed) {
    try { const r = await JOB_REGISTRY[job.kind].handler(job, env); await complete(job.id, r); }
    catch (e) { await fail(job.id, String(e)); }
  }
}
```
Rules: ≤ 5 jobs per tick, each handler must finish in a few ms of CPU (network waits are free). If a light job grows, reclassify it as heavy.

**Deployed shape (since the UI moved to Vercel).** The app is served from Vercel (`vercel.json` pins functions to
`bom1`, next to Supabase ap-south-1); Cloudflare keeps only the clock. `workers/cron/` is a standalone Worker with
no app bundle that calls the app over HTTP:

| Schedule | Calls | Purpose |
| --- | --- | --- |
| `*/5 * * * *` | `POST /api/cron` with `Authorization: Bearer $JOB_RUNNER_SECRET` | drain light jobs |
| `0 21 * * *` | `GET /api/health` | keep the free Supabase project from pausing |

Two reasons the clock is not `pg_cron`: the keep-alive must be **external** to the database it wakes (a paused
project pauses `pg_cron` with it), and Vercel Hobby crons cannot run more than once a day. The root
`wrangler.jsonc` therefore has **no** `triggers` — two schedulers would drain `jobs` twice.

Deploy: `pnpm cron:deploy` · logs: `pnpm cron:tail` · secret:
`wrangler secret put JOB_RUNNER_SECRET --config workers/cron/wrangler.jsonc` (must match the Vercel value).

**Current shape (VPS, deploy/vps).** The Worker's `crons` are empty; the VPS keeps the clock with two systemd timers,
both calling the app on 127.0.0.1 with `Authorization: Bearer $JOB_RUNNER_SECRET`:

| Timer | Schedule | Calls | Purpose |
| --- | --- | --- | --- |
| `billing-cron.timer` | every 5 min | `POST /api/cron` | drain light jobs in the control DB and every business DB, move waiting log lines, add log partitions |
| `billing-keepalive.timer` | 02:30 Asia/Kolkata nightly | `POST /api/cron/keepalive` | `select 1` on the control DB, every cloud business DB and every log DB (`services/keepalive.ts`), whatever their status, so no Supabase project pauses; 503 + a failed unit when one doesn't answer |

Logs: `journalctl -u billing-cron -n 20` · `journalctl -u billing-keepalive -n 40`. Every job is `light` today: nothing
uses the Supabase Edge Function or pg_cron below.

## 5. Runner B — Supabase Edge Function `job-runner` (heavy jobs)

`supabase/functions/job-runner/index.ts` (Deno):
```ts
import { createClient } from 'npm:@supabase/supabase-js@2';
import { JOB_REGISTRY, complete, fail, requeue } from '../_shared/jobs.ts';

Deno.serve(async (req) => {
  if (req.headers.get('authorization') !== `Bearer ${Deno.env.get('JOB_RUNNER_SECRET')}`) return new Response('forbidden', { status: 403 });
  const sb = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!);
  const { data: claimed } = await sb.rpc('claim_jobs', { p_class: 'heavy', p_worker: 'edge', p_limit: 2, p_lock_seconds: 300 });
  const started = Date.now();
  for (const job of claimed ?? []) {
    try {
      // handler processes ONE chunk (e.g. 1,000 rows), returns {done:true,result} or {done:false,progress}
      const out = await JOB_REGISTRY[job.kind].handler(job, { sb, r2: r2Client(), budgetMs: 20_000 - (Date.now() - started) });
      out.done ? await complete(sb, job.id, out.result) : await requeue(sb, job.id, out.progress);
    } catch (e) { await fail(sb, job.id, String(e)); }
  }
  return Response.json({ ran: claimed?.length ?? 0 });
});
```
Chunking keeps each invocation well inside Edge Function limits (wall-clock ~150 s free / CPU ~2 s): a 20k-row import runs as ~20 invocations, progress visible in `jobs.progress` via Realtime.

**Triggering the Edge Function**
1. **pg_cron every minute** (steady drain):
   ```sql
   select cron.schedule('job-runner-heavy', '* * * * *', $$
     select net.http_post(
       url := 'https://<project>.functions.supabase.co/job-runner',
       headers := jsonb_build_object('Authorization','Bearer <JOB_RUNNER_SECRET>','Content-Type','application/json'),
       body := '{}'::jsonb);
   $$);
   select cron.schedule('release-stuck-jobs', '*/5 * * * *', $$ select release_stuck_jobs(); $$);
   ```
   (`pg_net` extension must be enabled.)
2. **Database Webhook on `insert into jobs where class = 'heavy'`** → same URL, for near-instant start instead of waiting up to 60 s. Both can coexist; `claim_jobs` makes double-triggers harmless.
3. Manual/ops: `supabase functions invoke job-runner` or a "Run now" button in the app that POSTs with the secret.

Edge Function secrets: `supabase secrets set JOB_RUNNER_SECRET=... R2_ACCESS_KEY=... R2_SECRET=... WHATSAPP_TOKEN=... RESEND_API_KEY=...`.

## 6a. Platform email (welcome, plan reminders, password reset)

Set up in **Super admin › Integrations › Email** (`platform_settings`, the API key sealed; else the server's `MAIL_*`
variables): provider (`brevo` today — another is one entry in `PROVIDERS`, `lib/mail/send.ts`, over HTTP), API key,
from email (a verified sender), from name, reply-to; **Send a test email** checks it. Templates: `lib/mail/templates.ts`.

| When | What | How |
| --- | --- | --- |
| Super admin › New business succeeds | welcome to the owner: business name, sign-in link, plan / trial end (never the password) | `queueWelcome` → `mail_send` job, key `welcome:<business>:<email>` |
| daily (`/api/cron`, control database, key = UTC date) | `subscription_reminders`: every `trial`/`active` subscription with an end date 0–30 days away (in the business's time zone) gets the step at or above its days left — **30, 15, 7, 5, 3, 2, 1, 0** — once per step and end date, to each Admin with an email (fallback: its logins) | `services/mail-notices.ts` → `mail_send`, key `expiry:<sub>:<end day>:<step>:<email>`; a missed day catches up with the next step, a renewal moves the end date so the steps start over |
| `/forgot-password` (website only) | a one-time recovery link (Supabase `generateLink`, sent by our mail, not Supabase's mailer), 60 min, one a minute per login, same answer whether or not the email has a login | `services/password-reset.ts` → `/reset-password?token_hash=…` → `verifyOtp` + `updateUser` |

`mail_send` is light: a failure retries with back-off (`attempts` / `max_attempts`); "not set up" fails the same way, so
queued mails go out once the settings are saved — until they run out of attempts.

## 6b. File storage (platform default + a business's own store)

Files (buckets `products`, `attachments`, `exports`, `statements`) go through `lib/files/storage.ts` (`uploadFile`, `signedUrl`, `readFile`, `deleteFile`). Keys start with the owner: `<business_id>/…`, or anything else (`log-trim/…`) for the platform (0).

- **Where a file goes** (`lib/files/config.ts` `resolveStorage`): the business's own store (Settings › Storage, permission `settings.storage`, not on Manager) → else the platform default (Super admin › Storage) → else the server's own Supabase Storage. Config lives in the control table `storage_configs` (business_id 0 = platform); the secret is sealed with `DB_CRED_KEY`.
- **Kinds** (`lib/files/drivers.ts`): `supabase` (one bucket per logical bucket) or `s3`, any S3-compatible store — Cloudflare R2, Amazon S3, Supabase S3, Backblaze B2, Wasabi, DigitalOcean Spaces, MinIO — signed with `aws4fetch`. In S3 the logical buckets are folders in one bucket: `<bucket>/<bucket name>/<key>`. Links are presigned GETs.
- **Save = test first**: a small file is written, read back, listed and deleted under the owner's `.storage-check/` folder. A business's address must be public https (no localhost/private/link-local); the super admin may use http/private (own MinIO).
- **Changing store**: the store before is kept sealed in `previous_sealed`; reads fall back to it (one existence check per link, only while a copy is pending) and the `storage_copy` job copies the owner's files across (the platform's copy skips businesses with their own store), a slice per run. When done, `previous_sealed` is cleared; nothing is deleted from the old store. On failure the screen offers Try again / Stop copying.
- Desktop: unchanged — files stay in the install's data folder.

## 6c. Daily backups

- **What**: each business's complete data, the same restorable `.backup.gz` as Super admin › Export data (docs/20 §6; restores with the desktop app's Restore or `boot.cjs restore`), named `<bid>/backups/business-<bid>-<yyyymmdd-hhmm>.backup.gz`.
- **Where** (docs/31 §A2): Super admin sets each business's destinations on its Storage & backup tab (`backup_targets`, control):
  - `primary`, by default the business's file store (§6b);
  - an optional `secondary` second copy.
  - An S3 destination keeps files in a folder of its bucket (`prefix`, default `quikpair-backups`).
  - A destination may encrypt the file with a passphrase (`lib/files/backup-format.ts`: AES-256-GCM, PBKDF2 100 000 rounds). The passphrase is kept sealed, so Download and Check still work.
  - Each run records the destination's `target_ref`. A copy made in a store that has since been replaced is never read or deleted from the new one.
- **When**: the control cron tick queues `backup_daily` every hour. The job backs up the businesses whose own time of day has come (`backup_settings.run_at`, in the business's time zone; default 02:00) and that have no good primary copy since. It goes business by business (~2 minutes per run, then continues with `progress`). A failure is tried again at the next hours, three times a day at most. Offline (desktop-only) businesses are skipped: their PCs back themselves up.
- **Made once, saved to each place**: the export is read back before it is kept (`readBackup`: every table present and closed, rows counted), and the counts and SHA-256 are stored on each run. One `backup_runs` row per destination, so a failing second copy doesn't hide a good first one; the destination shows its last error.
- **Keeping**: `backup_settings` (control):
  - 0 = platform: on/off, default time, keep days, keep monthly (Super admin › Storage).
  - A business's row: its own time, keep days and monthly copies, and on/off (Super admin; keep days also in Settings › Backups, permission `settings.backup`, unless Super admin manages it).
  - After each backup, copies older than the keep time are deleted, except the first good copy of each month while keep-monthly lasts, and the newest good copy of each destination.
- **Check** (`backup_check`, Super admin): the copy is fetched from its store, opened, its checksum compared and every table read; the rows must match what it held when it was made. The live data isn't touched.
- **By hand**: Back up now queues `backup_now` (Settings: once per 30 minutes). Download hands out a 10-minute signed link. An encrypted copy is opened by the server at `/api/backups/<id>` (business) or `/api/admin/backups/<id>` (Super admin). Downloads are logged.
- Limits: the file is built in memory, and encryption holds a second copy of it; Supabase's free plan refuses files over 50 MB (use R2/S3 or Supabase Pro for big businesses). The control database's own platform tables (plans, subscriptions, logins) are not in these files — that's Supabase's own backups.

## 6. Job kinds (initial registry)

| kind | class | handler summary | result |
|---|---|---|---|
| `import_contacts`, `import_products`, `import_opening_stock`, `import_price_list` | heavy | read CSV from R2 in 1,000-row chunks, validate with Zod, upsert, collect row errors into `imports.errors` | `{ok_rows, error_rows, errors_file_url}` |
| `bulk_price_update` | heavy | apply % / fixed change to filtered variations per price group | counts |
| `export_report` | heavy | run report SQL page by page, build XLSX with SheetJS, upload to R2 | `{file_url, expires_at}` |
| `render_pdf` (invoice / ledger / batch sheet) | heavy | HTML → PDF: Browser Rendering if available, else `pdfmake` in Deno | `{file_url}` |
| `send_whatsapp`, `send_email` | light (single) / heavy (bulk reminders) | Meta Cloud API / Resend | provider id |
| `payment_reminders_daily` | heavy | find overdue invoices → enqueue `send_whatsapp` per customer | count |
| `mark_overdue` | light | `update documents set … where due_date < today` | count |
| `stock_drift_check` | light | once a day (`/api/cron` enqueues it, key = UTC date): check level = Σ movements = Σ batches per business, write drift to `audit_logs` — report only, no overwrite | drift count per business |
| `purge_old_rows` | light | print_jobs > 30 d, kitchen_events > 90 d, jobs done > 14 d | counts |
| `daily_summary_refresh` | light | `refresh materialized view concurrently daily_sales_summary` | — |
| `backup_pg_dump` | — | not a job: GitHub Actions cron `pg_dump → R2` (Edge Functions can't run pg_dump) | — |

## 7. Observability & UI
- `/settings/jobs` page: queued/running/failed counts, retry/cancel buttons, per-job progress from Realtime.
- Failed jobs after `max_attempts` raise an in-app notification to admins; `last_error` shown.
- Edge Function logs in Supabase dashboard; Worker cron logs in Workers Logs.

## 8. Upgrade path
Workers Paid → add `[[queues.producers]]`/`[[queues.consumers]]`; `enqueue()` detects the binding and stops writing to `jobs` for new jobs; the Queue consumer calls the **same** `JOB_REGISTRY` handlers (with the full 30 s+ CPU, so chunking becomes optional). Edge Function runner can stay for anything you prefer to run close to the DB.
