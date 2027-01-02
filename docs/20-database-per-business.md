# 20 — A separate database for every business

Decided 2026-10-16: every business gets **its own database** instead of sharing one with `business_id` on every row.

Status (2026-10-16): **D1 and D2 built**: control / business split, supplied databases, offline-only, subdomains, migrations, moving existing businesses, per-business export.

## 1. The shape: one control database + one database per business

```
                    ┌──────────────── Control database (today's Supabase project) ────────────────┐
  sign-in ────────▶ │ Supabase Auth (logins) · directory: login → business · businesses           │
  super admin ────▶ │ plans · subscriptions · payments · devices · activation keys · licences      │
  public links ───▶ │ link directory: /i/<publicId>, /s/<token> → business                         │
                    │ each business's database address (encrypted)                                 │
                    └───────────────┬──────────────────────┬──────────────────────┬──────────────────┘
                                    │                      │                      │
                         ┌──────────▼─────────┐ ┌──────────▼─────────┐ ┌──────────▼─────────┐
                         │ Business 1 database│ │ Business 2 database│ │ Business 3 database│
                         │ users, roles,       │ │ (same tables)      │ │ …                  │
                         │ products, bills,    │ │                    │ │                    │
                         │ stock, payments …   │ │                    │ │                    │
                         └────────────────────┘ └────────────────────┘ └────────────────────┘
```

- **Control database:** the existing Supabase project. It keeps the logins (Supabase Auth), the super admin data (plans, subscriptions, devices, licences), a **directory** saying which business each login and each public link belongs to, and each business's database address, encrypted.
- **Business database:** every table the shop uses — users / roles / permissions, products, contacts, bills, stock, payments, accounts, kitchen, jobs. The same schema and migrations as today. `business_id` stays on the rows, so the code doesn't change, but each database only ever holds one business.

## 2. How a request finds its database
1. **Signed-in pages and actions.** The login is looked up in the control directory, which gives the business and its database. `getDb()` returns that business's database for the rest of the request.
   - `getDb()` is the single entry point (about 314 calls in 79 files), so the 300+ call sites don't change.
   - One cached lookup per request.
2. **Public links** (`/i/<publicId>`, `/s/<token>`, the token queue screen): the link is looked up in the control directory first.
3. **Cron / jobs:** the job runner loops over the active businesses and runs each one's due jobs in its own database.
4. **Super admin:** it reads the control database, plus each business's database when it opens one (usage counts, owners).
5. **Desktop app:** unchanged. A PC already has its own database. With sync (B3), a PC talks to its business's database through the website.

## 3. Creating a business (Super admin › New business)

Decided 2026-10-16: the super admin **supplies the database** for each business. It can be any PostgreSQL that is reachable over the internet with TLS: a Supabase project, our own hosted Postgres, or any other provider.

**New business form:**
- **Data setup:**
  - **Cloud database:** paste its connection address (and a direct address for migrations, if the provider uses a pooler).
  - **Offline only (desktop):** no cloud database at all.
- **Subdomain**, optional: e.g. `rahmanstores` → `rahmanstores.quikpair.com`.
- The rest as today: business, first shop, owner login, plan / trial.

**What happens on Create (cloud database):**
1. **Test the connection.** It must be PostgreSQL 15 or newer, the login must be able to create tables, and the database must be **empty or already ours** — the app never overwrites someone else's tables.
2. Save the address **encrypted** (AES-GCM with a server secret, `DB_CRED_KEY`). It is shown masked afterwards.
3. Bring the database up to date: migrations, custom SQL, permissions — the same steps as the desktop boot script.
4. Create the first shop, owner, roles, defaults and number series in that database.
5. Create the owner's login (Supabase Auth, control) and its directory row.

The business shows **"Setting up…"** until it's ready. If a step fails, nothing is left half-made: the login and directory rows are removed. Tables we created in the supplied database are listed for the super admin; they are never dropped automatically.

**Offline-only businesses:**
- The control database holds only the business record, plan, subscription, devices and licences. There is **no cloud database**.
- The desktop app activates against it (L2) and keeps all data on the PC.
- On the website, that business's users see "This business runs on its own PCs".
- **Going hybrid later:** connect a cloud database to the business; the hub / PCs then push their data up the first time they sync (B3).

**Subdomain** (optional, per business):
- `<name>.quikpair.com` (wildcard DNS `*.quikpair.com` routed to the app). The host name points straight at the business.
  - The sign-in page shows its name and logo.
  - Only that business's logins work there.
- `erp.quikpair.com` stays the shared address, where the login is looked up in the directory.
- A business's own domain uses the same mechanism (docs/45, which also covers DNS and certificates).

**Still possible later:** a "create a database for me" button, using a separate database inside our own Supabase project or a new Supabase project, for customers who don't bring one.

## 4. Updates (migrations)
- A deploy migrates the **control database**, then **every business database**, one at a time, recording the schema version per business.
- A business whose migration fails is marked **"needs attention"** in Super admin. The others carry on, and a retry button re-runs it.
- A business whose database **can't be connected to** is not marked: nothing in it was changed, so it stays open on the version that is live. The error is kept (Super admin › Business › Data) and the run still ends as failed, so the new version isn't deployed until that database is reached. (2026-12-23: two businesses were closed for 40 minutes because GitHub's runner has no IPv6.)
- The app refuses to open a business whose database is behind, with a "being updated" screen, so old and new code never meet.

## 5. Where the databases live — decided
- **Supabase's Direct connection (`db.<project>.supabase.co`) is refused** wherever an address is saved (`directAddressError`, `services/tenants.ts`): it is IPv6 only and the release runner can't reach it. Use the pooler: port 6543 for the business, 5432 for updates. Addresses saved before keep working on the website.
- **The super admin supplies a PostgreSQL address per business** (§3): Supabase or any other PostgreSQL. Isolation is complete; each business can be on a different server.
- **Reaching it from the website:**
  - On Cloudflare Workers the app opens a TCP connection to the supplied host (Cloudflare sockets; any port except 25), using TLS.
  - Expect a slower first query per request than with Hyperdrive. A Hyperdrive config per business can be added later through the Cloudflare API, for speed.
  - On Vercel / Node, a small connection pool per business.
- **Requirements we check on Create:** PostgreSQL ≥ 15, TLS, a role that can create tables / functions / triggers, empty or ours.
- **Cost:** whatever the business's database costs its host. Our control database stays small.

## 6. Moving today's businesses
- A **move tool** (Super admin › business › Move to its own database) copies one business's rows into a new database, using the `business_id` filter and the same COPY approach as the desktop backup.
  - It checks counts and totals (trial balance, stock value) before switching the directory.
  - The old rows stay until it is confirmed, then they are removed.
- **New businesses get their own database from day one.**

## 7. What changes in the code
- **`src/lib/db/client.ts`:** `getDb()` becomes tenant-aware (request context → directory → connection), and gains `getControlDb()`.
- **New control-plane tables:** `tenant_databases` (address, status, schema version), `login_directory`, `public_link_directory`. Plans and subscriptions move here; they already have no `business_id` scoping.
- **Session:** the login is resolved in control first, then the user and permissions in the business database, in the same single query as today.
- **Public pages, cron / jobs, super admin, provisioning, migrations runner, move tool, per-business export.**
- **Tests:** two businesses in two databases, checking that neither can ever read the other.

## 8. Order of work
1. **D1:**
   - control / tenant split: a tenant-aware `getDb`, the directory, encrypted database addresses;
   - Create business with a supplied database or offline-only;
   - a migrations runner across business databases;
   - subdomain routing.
2. **D2:** move tool for existing businesses + per-business export.
3. **L2** activation: devices, keys and licences live in the control database.
4. **L3**, then sync **B3** (a PC syncs with its business's database).
5. A "create a database for me" button and custom domains, when needed.

## D1 as built
- **Routing:**
  - `src/lib/db/client.ts`: `getDb()` (business-aware) and `getControlDb()`.
  - `src/lib/db/tenant.ts`: explicit `withBusiness()` scope → subdomain (`APP_BASE_DOMAIN`) → signed `bo_b` hint from shared screen links (set by `proxy.ts`) → login directory.
  - A business that can't be used now (offline only / setting up / behind / failed) raises `TenantUnavailableError`, and the app shows `/unavailable`.
- **Control tables:**
  - `tenant_databases`: kind, sealed address, host, status, schema version, last error.
  - `login_directory`.
  - `businesses.subdomain`.
- **Addresses** are sealed with AES-GCM (`src/lib/db/secret-box.ts`, secret `DB_CRED_KEY`).
- **Migrations are embedded** (`scripts/gen-migrations.mjs` → `src/lib/db/migrations.generated.ts`, run by `pnpm db:generate`). `src/lib/db/migrate.ts` applies them with drizzle-kit's bookkeeping.
  - `pnpm db:migrate:tenants` runs after `db:migrate` (also in CI).
  - Super admin › business › **Update database** does it for one business.
- **New business** (`platform.ts` `createBusinessAdmin`, `services/tenants.ts`) supports two setups:
  - **cloud:** check the database (PostgreSQL ≥ 15, CREATE rights, empty or ours) → migrate → create the business with the same id → directory;
  - **offline-only:** no cloud database.
  - On failure, the login and control records are removed.
- **Things that must not collide** between business databases (every database numbers from 1):
  - public invoice / statement links are `<businessId>-<ulid>`, and old links still open in the control database;
  - KDS PIN cookies, live topics and queue / KDS screen links carry the business, but only for businesses with their own database, so existing ones keep their tokens.
- **Plans and subscriptions** are always read from the control database; the session does this for businesses with their own database.
- **Cron** runs the job queue in the control database, then in every ready business database.
- **Tests:** `tests/tenants.test.ts` builds a control database + two business databases. It checks migrations, the database check, routing, isolation (a product in A is invisible in B) and the "being updated" gate.
- **Set up on the live site:**
  - the `DB_CRED_KEY` secret (Worker + GitHub);
  - `APP_BASE_DOMAIN`;
  - a wildcard DNS `*.quikpair.com` with a Worker route for it.

## D2 as built
- **`src/lib/services/tenant-move.ts`:** every table is mapped to a business — its own `business_id`, through a parent (`VIA_PARENT`), or control-only. An unmapped table stops the run.
- **Move** (Super admin › business › Data › Move to its own database):
  1. The business is paused (status provisioning).
  2. The empty database is migrated and the permission registry seeded.
  3. Rows are copied with COPY in one transaction, with FKs held off; identities continue after the copied ids.
  4. Counts are checked per table.
  5. Then the directory points every login of the business at the new database.
  - On any failure it stays where it was.
- **Remove old copy** deletes the business's rows from the control database; its directory record stays.
- **Export data** (`/api/admin/export/<id>`) streams the business's rows plus the permission registry, gzipped, in the desktop backup format. It restores with the desktop app's Restore, or `boot.cjs restore`.
- **Tests:** `tests/tenant-move.test.ts`: move, switch, the other business untouched, sequences, refusal to move twice, remove old copy, export → restore.
