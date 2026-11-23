# 29 — A separate log database

Plan, 2026-11-23. **L1 (plumbing) and L2 (switch-over) built 2026-11-23**: see §9–§10. L3–L5 to do.

Decided with the owner (2026-11-23):
- **Separate log database.** The system log goes to its own database, so a company can have **two databases**: its main one and a log one. The super admin can have one too.
- **Optional.** A company or the super admin without a log database keeps its logs in its main database, as today. The super admin can add, change or remove one at any time.
- **Write straight.** A log line is written to the log database right after the save it records, not in the same transaction.
- **Super admin menu:** grouped drop-down menus in the top bar (§7).

## 1. Today
- The system log is the `audit_logs` table. It holds who did what, to which record, when, and the changes.
  - It feeds Reports › Activity, and in Super admin the Dashboard feed, Activity, and each business's Activity tab.
- It sits in the **same database** as the data:
  - in a company's own database (docs/20);
  - in the control database, for the super admin and for companies not moved yet.
- About 55 service files write a log line **inside the save's transaction**, with `tx.insert(auditLogs)`.
- Three security checks **count recent log rows under a lock** to stop guessing:
  - wrong KDS PINs (`kitchen-actions.ts`);
  - failed desktop sign-ins (`desktop/login.ts`);
  - licence activation tries (`licensing.ts`).

## 2. The shape

```
 Control database ──── (optional) Platform log database
   logins, directory,      super admin's own actions, platform events
   plans, addresses of
   every database below

 Company A: main database ──── (optional) Company A log database
 Company B: main database ──── (optional) Company B log database
 Company C: control database (not moved) ── (optional) Company C log database
```

- **A log database is independent of the main database.** A company still in the control database can have one too.
- **One log database per company, never shared.** Two companies may use the same PostgreSQL server, but each gets its own database on it.
- **The addresses** are kept in the control database, encrypted with `DB_CRED_KEY`, like main database addresses. New table `log_databases`:
  - `business_id` (`0` = the platform log);
  - sealed address, host, status (`ready` / `failed` / `needs_attention`), schema version;
  - last error, last write time.
- **The log database's tables:** only `audit_logs`, with the same columns and indexes, plus its own small migration set (`pnpm db:migrate:logs`, also run in CI after `db:migrate:tenants`).

## 3. Writing a log line
- Services call **`logEvent(tx, row)`** instead of `tx.insert(auditLogs)` (about 155 calls in 55 files).
- `logEvent` keeps the row with the transaction. After the transaction **commits**:
  - with a log database: the rows go to it in one insert;
  - without one: they go to the main database, as today.
- **A save that fails writes no log line.** Its rows are dropped with the rollback.
- **Log database down, or not ready:** the rows go to a small `log_outbox` table in the main database. Each cron run moves them to the log database.
  - Super admin shows "N log lines waiting" on that business.
- **The one remaining gap:** if the server stops in the moment between the commit and the log write, those lines are lost. This is the price of "write straight", which you chose.
- **Security counters stay in the main database**, because they must be counted under the same lock as the check:
  - New small table `security_attempts` in the main database: what was tried (entity, id), the IP, when.
  - The three checks count it in place of `audit_logs`.
  - Each attempt still goes to the system log as a normal line.

## 4. Reading the log
- **Reports › Activity** reads the company's log database when it has one, plus any fallback rows still waiting.
  - **Opening a record from the log keeps working:** the record ids are the same.
  - The log can't be joined to the main database in SQL, so the user names are filled in from the main database after the query.
- **Super admin › System log** (today's Activity):
  - reads the platform log database (or the control database);
  - filters by business, which then reads that business's log.
  - Today this feed only reads the control database, so it misses actions logged inside companies with their own database. Reading each company's log fixes that.
- **Business › Activity tab** reads that business's log.

## 5. Super admin: managing log databases
In each **business › Data** tab, a **Log database** box:
- **Add log database:**
  - paste the address, then the app tests it (PostgreSQL ≥ 15, TLS, create rights, empty or already ours);
  - it creates the log table, then switches the business over;
  - it offers to **copy the existing log** from the main database. The copy runs in the background, checks counts, and removes the old rows only after you confirm.
- **Change address:** test the new one, copy the log across, check counts, switch. The old database is never deleted.
- **Update:** re-run its migrations, when it is behind or "needs attention".
- **Stop using it:** new lines go back to the main database. The lines already in the log database stay there, and you can copy them back.
- The box shows the host, status, number of lines, last write time, and lines waiting (§3).

**Databases › Platform log database:** the same box, for the super admin's own log.

**Databases › Databases:** one list of every business:
- main database: where it is, status, version;
- log database: where it is, status, lines waiting;
- filters: "No log database", "Needs attention".

## 5a. Size limits and cleanup
Asked for 2026-11-23: a size limit per database, set in Super admin, for log databases and main databases. 500 MB is Supabase's free-tier limit.

**Log databases: the oldest lines are removed automatically**
- **The limit is set per log database:** a size (e.g. 450 MB) and a minimum to keep (e.g. "always keep the last 90 days").
  - A default for new ones lives in Super admin › Databases › Platform log database.
  - The platform log database has the same two settings.
- **The log table is split by month** (a PostgreSQL partition per month), so removing old lines is fast and gives the space back at once.
  - Deleting rows one by one doesn't shrink a PostgreSQL database; dropping a whole month does.
- **The nightly check:** if the log database is above 90% of its limit, it drops the oldest months until it is under 80%.
  - It never drops anything inside the "always keep" window.
  - If that window alone is over the limit, it stops and shows a red "Log database full" on the business.
- Each trim writes one line to the system log: "removed log lines from Jan–Mar 2026, 212 MB".
- **Before a month is dropped**, it can optionally be exported to a file in storage (CSV, gzip), so nothing is lost for good. On by default.
- **A business without a log database:** the same limit applies to the log rows in its main database, removed in batches. The space is reused, but the database file doesn't shrink.

**Main databases: warn, never delete by themselves**
- **The limit is set per business** (default from the plan, e.g. 450 MB). The nightly check stores each database's size.
  - A business with its own database: `pg_database_size()`.
  - A business still in the shared database: the sum of its rows' sizes, an estimate.
- **Super admin shows the size against the limit:** a bar in the Data tab, the size and a red pill in Databases › Databases, and a count on the Databases menu.
  - Above 80% it is marked "Getting full"; above 95%, "Full".
- **Data is never removed automatically.** At 80% the super admin chooses one of:
  1. **Move it to a bigger database:** copy everything to a new address, check counts and totals, then switch. The same check as today's move tool, from one own database to another.
  2. **Move the log out:** add a log database (§5). This is often the biggest win, because the log grows fastest.
  3. **Clean up:** remove the housekeeping data below, with a preview of rows and space before anything is removed.

**What can be cleaned up safely.** None of this is part of the books (sales, purchases, payments, stock, accounts):

| Data | Rule (default) | What you lose |
|---|---|---|
| Finished background jobs (`jobs`) | done or failed, older than 30 days | nothing the shop sees |
| Print jobs (`print_jobs`) | printed, older than 30 days | the reprint-from-queue history |
| Kitchen tickets (`kitchen_tickets`, `_lines`, `kitchen_events`) | served or cancelled, older than 90 days | kitchen timing reports for those days. Bills are kept. |
| Store sign-in codes and sessions (`ecom_otp_requests`, `ecom_customer_sessions`) | expired | nothing |
| AI sign-in codes (`oauth_codes`) | used or expired | nothing |
| Store API errors (`store_api_errors`) | older than 30 days | old error history |
| AI assistant call history (`ai_tool_calls`) | older than 90 days | which tools the AI called back then |
| Parked bills and drafts never billed | older than 90 days, and no number given | the unfinished carts |
| Old sign-in records (`auth_audit`) | older than 1 year | old sign-in history |

**Never offered for cleanup:**
- **Sales, purchases, returns, payments, journals, stock movements and stock layers.** These are the books, and tax rules require keeping them for years (in India, GST records for 6–8 years). Removing them would also break balances and FIFO costs.
- **Cancelled bills that have a number:** a gap in the bill numbers has to be explained.
- **Repair, rental and serial-number history:** customers ask about warranties.

**Later, if needed: archive old years**
- Close a financial year: carry the balances, stock and outstanding bills forward as opening entries, and move that year's documents into a read-only **archive database**.
- Reports for the archived year open that database.
- This is the one way to make the books themselves smaller. It is big work, so it is only planned here.

## 6. Other places that touch the log
- **Move to its own database** (`tenant-move.ts`): `audit_logs` rows move with the business. If the business has a log database, its log rows are already there and stay put.
- **Per-business export / backup:** includes the log database's rows.
- **Merge duplicate products** (`duplicates.ts`): it rewrites product ids in the log. That rewrite must also run in the log database.
- **Delete business:** its log database is listed for the super admin, never dropped automatically.
- **Desktop app:** unchanged. A PC keeps its log in its own database. Log lines synced up from a PC go through `logEvent`, so they land in the log database too.

## 7. Super admin menu
The 10 flat tabs become grouped drop-downs in the blue top band:

| Menu | Items |
|---|---|
| Dashboard | — |
| Customers ▾ | Businesses · Plans · Payments |
| Devices & connections ▾ | PCs & keys · AI assistants · Integrations |
| Databases ▾ | Databases · Platform log database · Updates |
| System log | — (today's Activity) |
| Guide | — |

- The search box, + New business, F2 and F3 stay as they are.
- The business count and payment-due badges move onto **Customers**.
- The menus work with the keyboard: Enter or ↓ opens a menu, Esc closes it.

Mock-up: `docs/mockups/super-admin-log-db.html`.

## 8. Order of work
1. **L1 — plumbing:**
   - the `log_databases` table and log migrations;
   - `getLogDb(businessId)`, `logEvent()`, the after-commit write, the fallback and the cron mover;
   - the `security_attempts` table.
2. **L2:** replace the ~155 `tx.insert(auditLogs)` / raw `insert into audit_logs` calls with `logEvent`, and move the three security counters to `security_attempts`.
3. **L3 — readers:** Reports › Activity, Super admin System log / Dashboard feed / business Activity tab; merge and export.
4. **L4 — Super admin:** the new menu, Databases list, the Log database box (add / change / update / stop / copy log), Platform log database.
5. **L4b — size limits (§5a):**
   - monthly log partitions, the nightly size check, auto-trim with export first;
   - main database size bars and warnings;
   - the Clean up screen;
   - move from one own database to a bigger one.
6. **L5 — tests** (`tests/log-db.test.ts`):
   - two companies with two log databases, and neither can read the other's log;
   - a rolled-back save writes no log line;
   - log database down → fallback rows → the mover moves them;
   - change address with copy;
   - a company without a log database behaves as today;
   - auto-trim drops the oldest months, never inside "always keep";
   - cleanup removes only the listed housekeeping rows.

## 9. L1 as built (2026-11-23)
- **Tables:**
  - control: `log_databases` (sealed address, host, status, schema version, last error; `limit_mb` / `keep_days` / `export_before_trim` ready for §5a);
  - every main database: `log_outbox` (lines waiting, each with a `ref`) and `security_attempts` (not used yet, L2).
  - Migration `0046`. All three are local to their database: they are in sync's `LOCAL_TABLES` and in `0004_sync.sql`, and `log_databases` is control-only for the move tool.
- **The log database's schema:** `src/lib/db/log-migrate.ts`.
  - `audit_logs` partitioned by month (`audit_logs_YYYY_MM`), plus `ref` with a unique index on (`ref`, `created_at`);
  - `ensure_log_partition()`, `log_owner`, `log_schema_migrations`;
  - `LOG_SCHEMA_VERSION` = 1.
- **Holding lines until commit:** `src/lib/db/log-frame.ts`.
  - Every client from `client.ts` has its `transaction()` wrapped; a frame per transaction collects the lines.
  - Savepoints (`tx.transaction`) drop their lines when they roll back.
  - A transaction inside another database's transaction hands its lines to the outermost one, which writes them when it is done.
- **Writing:** `src/lib/db/log.ts`.
  - `logEvent(tx, row, { to })`, `flushLogs` (log database → outbox → main `audit_logs`; never throws), `getLogDb`, `logTargetById`;
  - `moveWaitingLogs(db)` (the mover; lines of a stopped log database go back to the main `audit_logs`);
  - `prepareLogDatabases()` (the coming months' partitions).
- **Service:** `src/lib/services/log-databases.ts`.
  - `checkLogDatabase`: never a main database; only one owner per log database;
  - `setupLogDatabase`, `markLogDatabase`, `migrateLogDb`, `logDatabasesToMigrate`, `waitingLogLines`.
- **Cron** (`api/cron`): runs the mover in the control database and in every business database, then `prepareLogDatabases`.
- **`pnpm db:migrate:tenants`** also migrates every log database.
- **Switched over in L2 (§10).**
- **Tests:** `tests/log-db.test.ts` covers:
  - where a line lands: log database, outbox or main database;
  - a rolled-back save or savepoint logs nothing;
  - log database down → outbox → mover, safe to repeat;
  - "needs attention" → lines wait;
  - an old month's partition is made on demand;
  - a line written outside a transaction;
  - stopped;
  - the platform log with `to: "both"`;
  - one owner per log database, and a main database refused.

## 10. L2 as built (2026-11-23)
- **Every system-log write goes through `logEvent` or `logPlatform`:**
  - the 156 `insert(auditLogs)` calls in 58 files;
  - the raw SQL ones: product and customer merge (`duplicates.ts`), and bill take-over (`reviews.ts`, now logged by `takeOverSale` after it commits).
  - `repair.ts` already has its own `logEvent` (the job's status timeline), so it imports the system-log one as `auditLog`.
- **Who goes where:**
  - **The platform log** (`logPlatform`), for Super admin and platform lines: `platform.ts`, `ai-admin.ts`, `licensing.ts`, `app-updates.ts`, `platform-settings-admin.ts`, `tenant-move.ts`, `licence/http.ts`, and the end of "Log in as" (`auth/session.ts`).
    - Without a platform log database they land in the control database, as before, so Super admin › Activity reads them as it does today.
  - **The business's log** for everything else.
- **Security counters:** they read and write `security_attempts`, with tries older than a day cleared as they go. Each try still writes a system-log line.
  - KDS station PIN: per device and per station;
  - desktop sign-in: per login name (`subject`) and per device;
  - licence activation: per address.
  - Migration `0047` adds `security_attempts.subject`.
- **What changes for the shops:** nothing, while no business has a log database: every line lands where it did, just after the commit instead of inside it.
  - Once a business has a log database, Reports › Activity shows its new lines only after L3 teaches the readers to look there.
- **Cost:** one control-database lookup (`log_databases`) per request that logs something; it is cached for the request.
- **Tests:** `tests/security-attempts.test.ts` covers the three caps and that each try is still logged.
