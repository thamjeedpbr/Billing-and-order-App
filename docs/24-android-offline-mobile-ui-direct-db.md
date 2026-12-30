# 24 — Android offline, phone screens, and "Direct to own database"

Status (2026-11-06): phone mock-ups approved (`docs/mockups/phone.html`); **M2 phone layout in progress** (§4.5). **A0 trial run 2026-11-18/19 on the Mac and an Android emulator (§3.3a–§3.3c): it works; a real tablet, storage flushing and start-up time decide the date.**
**D: offered two ways** (§7 Q1 answered) — plain D (no offline copy, §2.1–§2.4) and D+ with an offline copy, hub or every PC (§2.5). **Plain D for PCs built (2026-11-07, §2.4a)**; D+ and Android D not started. Three requests, one licensing change that ties them together:

1. **Android works offline** like the Windows / Mac app (docs/18).
2. **Phone screens** that are pleasant to use — today the app is fine on a tablet, cramped on a phone.
3. A new setup, **D. Direct to own database**: the installed app (PC, later phone) talks straight to the business's
   own remote Postgres (Supabase or any other) — **no website / server in between**.
4. All of it is **chosen per plan by the super admin**, delivered to the device at activation, and limited in time by
   the plan (1 year, unlimited, …) through the existing signed licence (docs/19).

Builds on: docs/18 (setups A/B/C, sync), docs/19 (plans, licences, activation), docs/20 (one database per business),
docs/23 (Android shell).

---

## 1. The setups after this change

| Setup | Data lives in | Internet | Our website in the path? | Devices |
|---|---|---|---|---|
| **Cloud** (today) | business DB, via website | always | yes | browser, tablet, phone |
| **A. Offline hub** (today) | one shop PC | never (after activation) | no | PC + tablets/phones on the Wi-Fi |
| **B. Hub + cloud sync** (today) | hub PC + cloud | for sync only | yes, for sync | PC + tablets/phones on the Wi-Fi |
| **C. Every PC + cloud sync** (today) | every PC + cloud | for sync only | yes, for sync | PCs (+ **phones as nodes**, §3) |
| **D. Direct to own database** (new) | the business's own remote Postgres only | **always** (no offline copy) | **no** — only for activation and licence renewal | PCs (+ phones later, §3.4) |

**Where D fits.** D is for a business that wants its data in *its own* Supabase / Postgres account, wants to keep
working if our website is down, and has steady internet. It is the simplest to run: one database, no sync, no
conflicts, no bill series per PC. The trade-off is plain: **no internet → no billing.**

> **Changed 2026-11-06:** the owner answered §7 Q1 — D must keep an offline copy. So D is "B / C without our website":
> each PC keeps its own database and syncs straight to the customer's database. §2.1–§2.4 below still hold for the
> credentials, plans and activation; §2.5 says what the offline copy changes and replaces the D1 / D2 phases.

---

## 2. Setup D — Direct to own database

### 2.1 How it works
```
 Super admin ── sets plan (setup D) + business DB address ──▶ Control DB (address encrypted, docs/20 §3)
                                                                   │
 PC first start ── activate (sign-in / key / offline code) ────────┘
        │   receives: signed licence  +  DB connection (encrypted for this device)
        ▼
 Desktop app's local server ── TLS ──▶ Business's own Postgres (Supabase pooler / direct)
        ▲
 tablets / phones on the Wi-Fi (optional, same as hub mode)
```
- The desktop app already runs its own Next server (B2). In D its `getDb()` points at the **remote** business database
  instead of embedded Postgres. Everything else (local session, PIN login, printing, scale) stays as in B2.
- Our website is touched **only** for activation and licence renewal. If our server is down the shop keeps billing
  until `graceUntil`.

### 2.2 Getting the credentials to the device safely
- Only for a business with its **own dedicated database** (docs/20). Never for a shared database — refused at
  plan / business level.
- The super admin creates a **restricted database role per business** (Guide shows the SQL): owner of the app's
  tables, no superuser, no access to other databases. The app never receives the `postgres` / service-role password.
- At activation the server returns the connection string **encrypted with a key derived from the device token**
  (AES-GCM). The app stores it with the OS secret store: Electron `safeStorage` (Keychain / DPAPI); Android Keystore.
  It never appears in a screen, log or the installer.
- **Rotation:** Super admin › Business › Data › *Change database address* (exists) → the new address goes to every PC
  at its next licence renewal (≤ check-in days, or at once with "Push now").
- **Honest limit:** someone with admin rights on that PC can dig the password out of memory. Acceptable because it is
  the business's own database holding only its own data — which is exactly why shared databases are refused.
- Offline activation (BOACT- code) can carry the encrypted address too, so a PC with no internet at install time
  can still be set up (it then needs internet to bill, of course).

### 2.3 What changes in the app
| Area | D behaviour |
|---|---|
| `src/lib/db/client.ts` | `APP_RUNTIME=desktop` + `setup=D` → small `pg` pool (≤ 5) to the remote address, TLS required, short statement timeout. Supabase: use the **session** pooler (5432) or direct; transaction pooler breaks `FOR UPDATE`/advisory locks. |
| Login | local password / PIN hashes on `users` (already in the business DB from B2) — no Supabase Auth call. |
| Live updates | Postgres `LISTEN/NOTIFY` across PCs instead of the in-process bus (several PCs share one DB). |
| Jobs | each PC tries `pg_try_advisory_lock(<jobs>)`; the winner runs `runLightJobs()` — one runner, no duplicates. |
| Bill numbers | `nextNumber()` row lock in the shared DB — **one series** (no `S1` suffix needed, like Cloud). |
| Schema version | at start the app compares its migration version with the DB's. App newer → runs migrations (role owns the tables) under an advisory lock; DB newer → "Update this app" screen, read-only. |
| Connection lost | status chip "No connection to your database" + writes blocked with a clear message; reads from the open page stay. A bill being saved either commits or shows "not saved — try again" (transaction), never half-saved. |
| Backups | the customer's provider (Supabase daily backups) + an optional `pg_dump` from one PC to a folder. |

### 2.4 Super admin
- **Plans:** new setup checkbox **D. Direct to own database** next to Cloud / A / B / C.
- **New business / Data tab:** for a D business the database address is required, tested (existing *Test the
  connection only*), and the **restricted role** check is added ("this login is not a superuser").
- **PCs & keys:** shows each PC's setup and last database contact (reported at renewal).


### 2.4a As built — plain D for PCs (2026-11-07)
Where it differs from §2.2–§2.4, this is what runs:
- **The PCs' login** is set apart from the business's own address: Super admin › Business › Data › *Setup D · PCs
  straight on the database* (`components/admin/DirectDatabaseLogin.tsx`), stored sealed in
  `tenant_databases.device_url_sealed` (+ `device_host` for display; migration 0028). Only for a business on its
  own database (kind `cloud`); the audit log records the host only.
- **The check** (`checkDeviceLogin`, `services/tenants.ts`): not a superuser, not the owner's login (owns tables / can
  create roles or databases — Supabase's `postgres` isn't a superuser); **`bypassrls`** (the tables keep row
  security on for tablets / the Data API, and without it the login sees no business at all); can write `documents`
  and `number_sequences`; reaches this business and only it. The guide's SQL: `create role billing_pcs login
  bypassrls …` + grants on `public` / `drizzle` + default privileges. The role owns **no** table.
- **Delivery:** returned over HTTPS by activation (`db`) and every renewal; **never in the BOACT code** (codes travel
  by chat) — a D PC activated offline gets it at its first online renewal. A D-only plan refuses activation until the
  login is set. Revoked PC → renewal returns no login. The PC keeps it in `direct.bin` with `safeStorage`; no OS
  secret store → it refuses to save it.
- **The PC** (`desktop/src/main.ts` `startDirect`): no embedded Postgres, sync, local backups or cron; boot.cjs
  `direct` checks the schema — same version → start; DB newer → exit 3 "update this app"; DB older → migrate under
  `pg_advisory_lock(7344,1)`, which the restricted login normally can't (exit 4 "your database needs updating" — the
  website's migration run updates it, as for Cloud). Renews every 6 h; a changed login restarts the server.
  Hub mode (tablets on the Wi-Fi) works as in B2. Menu › This PC shows the database host and "Backups: kept by your
  database provider".
- **Jobs:** not run on the PCs — the website's cron already covers every tenant database (docs/12).
- **Live updates:** `LISTEN/NOTIFY` on channel `bo_live` (`lib/desktop/bus.ts`), one listening connection per PC.
- **Passwords:** a password reset / change on the website clears that user's local hash in the business DB, so the
  PCs fall back to checking on the website (not the old password).
- **From D to a shop PC:** Super admin › Move to offline makes one D PC the shop PC and the others its counters (docs/40 §13).
- Tests: `tests/setup-d.test.ts` (login check; schema gate 0 / 3 / 4 on a throwaway database). Real-machine trial:
  `docs/setup/setup-d-trial.md`.

### 2.5 D with an offline copy (owner's answer, 2026-11-06)

**In one line:** D becomes setup B / C where the PC's sync partner is the customer's own database instead of our
website. The PC always reads and writes its **local** (embedded) Postgres, exactly as in B / C today; the remote
database takes the place of the website's database (node `W`). No internet → billing carries on locally, bills go up
when it is back.

**Why this is smaller than "moving the sync engine into the app".** The engine is already split cleanly:
`collect` / `snapshot` / `apply` / `logPosition` (`src/lib/sync/engine.ts`) take any `Sql` connection, and the
website's side (`src/lib/services/sync.ts` `syncPull` / `syncPush`) is ~40 lines around them. The PC's side
(`src/lib/sync/client.ts` `runSync`) calls the website only through one `call(appUrl, path, token, body)` helper. So
D + offline is mostly **a second transport**: instead of HTTP to `/api/sync/pull|push`, the PC's local server opens a
connection to the remote database and runs the same four functions there itself. `apply` needs no superuser
(`set_config('app.sync_origin')`, upserts, the derived rebuild), so the restricted per-business role of §2.2 is enough.

**Hub or every PC — both (owner, 2026-11-06).** A D business picks per shop, exactly like B and C (docs/18 §0):
- **D-hub** (like B): one PC per shop holds the copy and syncs with the remote; the shop's other PCs, tablets and
  phones use that hub over the Wi-Fi. One node per shop, so no "two PCs in one shop" cases; the hub's series is the
  shop's series.
- **D-every-PC** (like C): each PC holds its own copy and syncs on its own; each has its own series.
- Mixing shops (one hub shop, one every-PC shop) is allowed, as in B / C. The existing rules carry over unchanged: in a
  hub shop a second data-holding PC can't be registered; changing between them needs every node fully synced first.
- Stored the same way: `businesses.settings.setup` plus the `sync_nodes` role (`hub | pc`); the plan's setups list
  gets **D** and the shop picks hub or every-PC under it. With no website in the path, the B rule "the cloud refuses
  stock-moving bills for a hub's shop while the hub is online" has nobody to enforce it — there is no web billing in D,
  so it isn't needed.

**What changes, against the plain D of §2.1–§2.4:**

| Area | Plain D (as designed) | D + offline copy |
|---|---|---|
| Where the app reads / writes | remote DB (`client.ts` remote pool) | **local embedded Postgres** — `startLocal` and `getDb()` unchanged from B2 / B3; no remote `getDb()` switch |
| Remote connection | every request | only the sync runner (and the online-only actions below): one small pool (≤ 2), TLS, session pooler / direct |
| Sync transport | — | new `DirectTransport` beside the HTTP one in `runSync`: pull = `snapshot` / `collect` on the remote with `origin ≠ this node`; push = `apply(remote, node, changes, bid, { seen: sync_peers row })`; the `sync_peers` upsert moves from `syncPull` into the transport. Remote DB gets node `W` (`ensureWebNode`) when the super admin provisions it |
| Licence gate for sync | — | `deviceForSync` runs on our server today; in D the PC checks its **signed licence** locally (plan has setup D, not read-only, not revoked at last renewal). Expired / read-only → pull only, no push (same rule as today) |
| Live updates between PCs | `LISTEN/NOTIFY` for page refresh | `LISTEN/NOTIFY` on the remote replaces the Supabase Realtime ping (`notify.ts`, `desktop/src/realtime.ts`): after a push the PC sends `pg_notify('sync_<bid>', '')`; every PC keeps one listening connection and pulls at once. The 3 s "pending" check (`/api/sync/pending`) stays as is |
| Bill numbers | one series (row lock in the shared DB) | **per-PC series** (`INV-26-S1-0001`), exactly as setup C — a PC offline can't take the next shared number. Node code still comes from the licence |
| Jobs | advisory-lock winner runs light jobs on the remote | light jobs run **on each PC's local DB** as in B / C (they are derived / local); nothing to lock on the remote. The remote has no job runner of its own (no website), so any job that today only the website runs for B / C (reminders, scheduled reports, the nightly stock check) needs one chosen PC — `pg_try_advisory_lock` on the remote picks it |
| Schema version | migrate remote at start, or "Update this app" | **two** schemas: the local one migrates with the app (as now); the remote is migrated by the first PC with a newer app, under an advisory lock. A PC whose app is **older** than the remote stops syncing ("Update this app to sync") but keeps billing locally — not read-only. Needs the batch version check of docs/18 §7 (designed, not built yet) |
| Users, roles, settings ("cloud-owned", docs/18 §2) | edited straight in the remote DB | today they are edited on the website and pushed down; with no website they must be **edited on a PC while it reaches the remote**, written to the remote first and then pulled. New: an `online-only` mark on those actions in `action()` that runs the service against the remote connection; offline they say "Needs your database — check the internet" |
| Signing in | checked against `users` in the remote | first sign-in on a PC: today `/api/sync/login` asks our Supabase Auth. In D the customer's DB has no our-Auth: the PC checks the password against the remote's `users.password_hash` (new: that column is kept on the remote — it is in `LOCAL_COLUMNS` today, so it never syncs), then keeps its own hash as now. Offline sign-in with PIN / saved hash unchanged |
| Owner on the web | — | there is no website view of a D business. The owner sees everything on any PC (each PC has every shop's data after sync), or on a hub on the LAN |
| Conflicts, merge, oversold, ownership | none (one DB) | the full B3c / B3d machinery comes with it — Conflicts screen, merge duplicates, "made on S1" ownership, oversold list. Already built; nothing new, but it now matters for D customers |
| First download | — | as B3b: snapshot of the remote into the empty local DB, resumable (`sync_meta`). Needs internet once at setup (already true) |
| Moving an existing business | super admin provisions the remote | same, plus: a business that ran **B / C on our website** can switch to D by moving its cloud DB to the customer's server (`tenant-move.ts`, docs/20) — PCs keep their local data and cursors only if the move keeps `xid` order, which it doesn't, so each PC re-downloads once (pending changes pushed first) |
| Credentials on the PC | needed for every request | needed only by the sync runner — still encrypted for the device (§2.2), still never in a screen / log |

**What stays exactly as in §2.1–§2.4:** the plan checkbox, "dedicated database only", the restricted role + "not a
superuser" check, the encrypted delivery at activation (also in the BOACT- code), `safeStorage`, rotation at renewal,
the signed licence as the time limit (§5.3).

**New risks to know about:**
- **The customer's database is the only meeting point.** If it is slow or far away, sync is slow — billing isn't
  (it is local). If the customer restores an old backup of it, the cursors (`xid8`) point past the database's present;
  the PCs must detect "remote went back in time" (stored `logPosition` > remote's current) and re-download after
  pushing what they have — new check.
- **Version skew:** two PCs on different app versions both talking straight to one DB. The schema gate above handles
  the DB; the batch version check (docs/18 §7, to build in DO3) handles the data — older PC stops pushing until updated.
- **No referee.** On our website, every push goes through our server's code version. In D, each PC applies its own
  changes to the remote with its own code: a bug or a tampered PC can write bad rows. Same trust as plain D (own data,
  own database); the remote role still can't reach other databases.
- The xid cursor horizon is server-wide (docs/18 §7b): on a customer's shared Postgres server a long transaction by
  someone else delays sync. Fine on a dedicated Supabase project.

**Phases (replace D1 / D2 in §6):**

| Phase | What | Size |
|---|---|---|
| **DO1** | Plan checkboxes "D. Direct" and "D+. Direct with offline copy", super admin Data tab: address required + tested + "not a superuser" check, refuse shared DB; provision the remote (migrations, node `W`) | ~2 days |
| **DO2** | Activation returns the encrypted connection (server + BOACT- code), `safeStorage` on the PC, never logged | ~2 days |
| **DO3** | `DirectTransport` in `runSync` (pull / push / `sync_peers` against the remote), local licence gate, remote schema gate, LISTEN/NOTIFY ping, "remote went back in time" check; tests: two local DBs + one "remote" DB in the test suite, the same scenarios as B3c (offline bills, ownership, oversold) | ~5–7 days |
| **DO4** | Online-only actions for users / roles / settings against the remote; first sign-in by the remote's `password_hash`; one PC runs the remote's scheduled jobs (advisory lock) | ~3–4 days |
| **DO5** | (was D2) rotation push, connection status chip "Synced / Offline — 12 waiting" (exists for B / C), PC health in Super admin | ~2 days |

Roughly **2½–3 weeks** against ~1½ for plain D. Most of the cost is DO3 / DO4 — the rest is shared with plain D.
**Both are offered (owner, 2026-11-06):** two setup checkboxes on a plan — **D. Direct to own database** (no offline
copy, §2.1–§2.4, the cheaper one) and **D+. Direct with offline copy** (this section, hub or every PC). Stored as
`direct` and `direct_offline` in `plans.setups` / `businesses.settings.setup`. Order of work: DO1 + DO2 serve both;
then **D-core** (the old D1 runtime items: remote `getDb()` pool, LISTEN/NOTIFY page refresh, job lock, one bill
series, schema gate — ~4–5 days) ships plain D; then DO3–DO5 add D+. A business can move D → D+ (each PC downloads
a copy, gets its series) or D+ → D (every PC fully synced first, then local copies retired).

### 2.6 D+ hub-only first (owner, 2026-12-05)

**Decision:** build D+ for **one data-holding PC per shop** (the hub) first. Counters, tablets and phones in the shop
use the hub over the Wi-Fi. "Every PC keeps a copy" comes later, if a customer needs it.

**What the code shows (2026-12-05):** a D business is already a tenant of our website (`tenant_databases.kind =
cloud`); the website and the PCs share that one database. The sync engine runs against any business database:
`syncPull` / `syncPush` (`services/sync.ts`) open it with `withBusiness`, and every tenant database is node `W`
(`migrate.ts` → `ensureWebNode`). So **a hub that syncs through our website already lands in the business's own
database**. Setup B, for a business in its own database, is D+ hub. The only thing missing is the PC talking to the
database *directly*, which matters only if our website is down.

So D+ hub is done in two stages:

**Stage 1 — D+ hub through the website (~3–4 days).** Reuses B's sync unchanged.
| Piece | Change |
|---|---|
| Setup key | `direct_offline` = "D+ · Own database + offline hub" in `SETUPS`, plan checkbox, company Setup box, Settings › Business card |
| Own database only | `setCompanySetup` and activation refuse D+ unless the business is in its own database (`kind = cloud`) |
| Which PC does what | new `devices.mode` (`direct` / `hub`), chosen at activation and in Super admin › business › Devices; the licence carries it. A `hub` PC never gets the direct login (`directDatabase` returns null for it), so it starts its local database, not `startDirect`. This also closes "a saved Setup D login always wins" (docs/17). |
| Sync gate | `deviceForSync` and the desktop's `startSync` accept `direct_offline` like `hub_sync` |
| One hub per shop | a second `hub` PC for the same location is refused at activation (the rule B describes but nothing enforces yet) |
| Bill numbers | the hub has its own series (`S1`…), as in B. Plain-D PCs and the website keep the shared series |
| Web billing for the hub's shop | as B: the website refuses stock-moving bills for that shop while its hub is online |
| Tests | a hub on a business in its own database: offline bills, push on reconnect, pull of website edits |

**Stage 2 — direct transport, no website in the path (~1½–2 weeks, only if wanted).** `DirectTransport` beside the HTTP
`call` in `runSync`: pull / push / `sync_peers` against the business database over the PC's login. It also needs:
- a local licence gate in place of `deviceForSync`;
- a `LISTEN/NOTIFY` ping in place of Supabase Realtime;
- a remote schema-version gate;
- a check for a remote that went back in time (`logPosition` behind the stored cursor);
- first sign-in by the remote's `password_hash`.

DO4's "online-only edits" (§2.5) isn't needed: the website still edits users, roles and settings in the shared
database.

**Order:** Stage 1, try it on a real shop, then decide on Stage 2.

---

## 3. Android offline

### 3.1 What exists (docs/23)
The APK is a WebView shell: website full-screen, falling back to the shop PC on the Wi-Fi. So Android is already
"offline" **when a shop PC is on the same Wi-Fi**. What's missing is a phone/tablet that works with **no PC and no
internet** — a phone as its own node.

### 3.2 Options considered
| Option | What | Verdict |
|---|---|---|
| **(a) Phone runs the real app server** | Bundle the Next standalone server with an embedded Node runtime (nodejs-mobile) and **PGlite** (Postgres compiled to WASM) as the local DB. Same code, same rules, same sync as a PC (setup C node). | **Recommended, after a spike.** One code base; PGlite's single connection is fine for one phone. Costs: APK +60–100 MB, ~300–500 MB RAM, slower first start. |
| (b) Offline POS queue in the WebView | Cache products/prices/customers in IndexedDB; save bills locally; push when online. | Fallback only. Re-implements pricing, tax and stock rules in browser JS → two versions of the business rules. |
| (c) Native Android rewrite (Kotlin + SQLite) | — | No. A second app to maintain; SQLite lacks the Postgres features we rely on (docs/18 B2). |

### 3.3 Plan for (a)
1. **Spike (≈ 3 days, go / no-go):** on a mid-range phone (4 GB RAM, Android 10), boot nodejs-mobile → Next
   standalone → PGlite with all migrations + `drizzle/custom/*`. Measure: APK size, cold start, RAM, time to save a
   bill, battery over 8 h. **Go** if cold start < 8 s and a bill saves < 500 ms. Check PGlite against our SQL:
   plpgsql, triggers, `jsonb`, `numeric(18,4)`, identity columns, `FOR UPDATE SKIP LOCKED`.
2. **Android node:** a foreground service runs the server on `127.0.0.1`; the WebView loads it. Data in app-private
   storage; daily export to the phone's Downloads (or Drive share) as the backup.
3. **Joins sync as a node** exactly like a PC in setup C: device registration (`devices`), its own bill series
   (`INV/26-27/P3/0001`), outbox, conflicts screen. No new sync protocol.
4. **Activation** the same three ways (sign-in, key, offline code); machine id = Android ID hashed with the app's
   signing cert.
5. **Licence check** the same: Ed25519 verify on start + hourly, clock-rollback guard, read-only after grace.

If the spike fails → ship (b) for **POS only** (Simple POS, docs/22) with the rule logic moved into a shared pure-TS
module used by both server and client, so there is still only one copy of the pricing / tax code.

### 3.3a Trial results so far (A0, 2026-11-18)
Tooling and how to run it again: `spikes/android-offline/`. Everything below was measured **on the Mac** (Apple
Silicon, Node 22). No tablet or emulator was at hand, so the four numbers the go / no-go rests on — cold start, time
per bill, RAM and battery **on a tablet** — are not measured yet.

**The database (PGlite 0.5.16 = PostgreSQL 18.6 as WebAssembly) — works.** The app's driver (postgres.js) connects to
it through `@electric-sql/pglite-socket` on 127.0.0.1, so no app code changed.

| Check | Result |
|---|---|
| Schema, as a shop PC builds it (`bootSchema`: 39 migrations, `custom/*.sql`, 446 permissions) | loads unchanged in 0.7–1.4 s (native Postgres 17: 0.8 s) — 111 tables, 99 triggers, 25 policies |
| The app's test suites | native Postgres 17: 368 of 368. PGlite: **362 of 368** (read with §3.3c: four suites that make their own database ran inside the shared one) — every billing, stock, FIFO, accounts, purchase, rental, repair, numbering and manufacturing suite, and 5 of the 6 sync suites (engine, client, capture, reviews, inbox). The 6 misses are below — none is a wrong result |
| Sync between two PGlite databases (one as the website, one as the device) | `sync-engine`, `sync-client`, `sync-reviews` pass: first download, push, pull, ownership, reviews |
| One bill (3 lines + cash, `saveSaleTx`, own transaction; a back-office invoice, **not flushed to storage** — §3.3c) | **20 ms** median, 26 ms p95 — native Postgres 17 on the same Mac: 15 ms / 27 ms |
| Opening the database | first time 1.0–1.8 s; afterwards **0.2 s** |
| Killed (`kill -9`) in the middle of billing (once, by hand) | reopens in 0.2 s; 255 bills, no gap in the numbers, every bill has its stock moves, levels = ledger. Says nothing about a **power cut** — §3.3c |
| The real server (the 2026-11-06 desktop build, Next 16 standalone) on PGlite | `boot.cjs` 1.1 s, server answering in 0.8 s, `/api/health` → `db: up`, `/` → `/login` → `/setup` |
| Memory | server ≈ 110 MB. PGlite: 560–700 MB for a moment on its very first start, 200–320 MB at later starts, 70–150 MB while working |
| Size | server bundle 67 MB (18 MB of it is `sharp` for the Mac, which Android can't use anyway); PGlite 26 MB unpacked; data folder 66 MB with the schema and 255 bills |

**What PGlite does differently — to design around (the serious one, storage flushing, is in §3.3c):**
- **One session.** Several connections may be open, but while one has a transaction open the others wait. So on the
  tablet the pool is 1, and nothing may query outside a transaction's own connection while it is open — on a PC
  that works, here it waits for ever. (`sync-conflicts` fails for exactly this: the *test* inserts through a second
  connection inside a transaction.) A1 needs a guard in development that throws when this happens, and a pass over
  the services.
- **LISTEN / NOTIFY** doesn't arrive through the socket. Only setup D uses it (`bo_live`), and there the listening is
  on the remote, real Postgres.
- **Backup:** `tests/desktop-backup.test.ts` hangs (`COPY … TO STDOUT` works; the restore's `COPY … FROM STDIN` is the
  likely cause, not isolated). The tablet's backup should be PGlite's own `dumpDataDir()` instead of `boot.cjs
  backup / restore`.
- **Not rerun, website-only:** `tenants`, `tenant-move`, `platform-overview` and one case of `setup-d` need several
  real databases or restricted logins in one server; a tablet has neither.
- PGlite is Postgres **18**, the PCs' is 17. Sync moves rows, not files, and the suites pass across the two.

**The runtime (Node on Android) — nodejs-mobile is out; the replacement is not yet tried on a tablet.**
- nodejs-mobile's last release is Node **18.20.4** (October 2024). The app is on Next 16.3.5, which needs Node
  **≥ 20.9**. So §3.2 (a) can't use it.
- Current Node does run on Android: Termux builds Node 26 for Android arm64 from the official source
  (`--dest-os=android`), and Node's own `android-configure` does the same with the NDK. The plan: a `node` built for
  arm64 shipped inside the APK as a native library (Android only runs programs from there), started by the foreground
  service of §3.3 step 2. For the trial Termux's build is the fastest way; for a release we build our own in CI.
- `sharp` has no Android build → the Android bundle sets `images.unoptimized`.

**Still to measure, on a real mid-range tablet** (USB debugging on): Node starts inside our APK; cold start (< 8 s);
one bill (< 500 ms — a tablet's cores are several times slower than this Mac, so 20 ms should leave room); RAM, with
PGlite's first-start peak the number to watch on 4 GB; battery over 8 h; APK size. **Go / no-go waits for these.**

### 3.3b On Android (emulator, 2026-11-18) — and the independent check
Android 14 emulator, 4 GB RAM, 4 cores, on an Apple Silicon Mac — **faster than a real mid-range tablet**, so these
show that it works, not how fast it will be in a shop. Node 24.22.3 for Android arm64 came from Termux (trial only).

| Check | Result |
|---|---|
| Node 24 + PGlite + the desktop server build inside an **installed app** (`spikes/android-offline/apk`, targetSdk 36, `untrusted_app` sandbox) | works: the app starts Node from its native-library folder and the WebView shows the server's "Set up this PC" page (`setup-page-on-android.png`) |
| Features (`03-features.ts`) | 11 of 13, the same two misses as on the Mac |
| One bill, inside the app sandbox | **40 ms** median, 93 ms p95, 178 ms max |
| Start, three processes in turn (as the PC does) | first ever 16.5 s (unpack 3.7 s + new database 8.2 s + schema 3.3 s + server 1.3 s); later **4.3–7.8 s** |
| Start, **one Node process** (`one-process.mjs`: database + server together, schema step skipped when current) | **1.4–3.6 s** to the first page, also after a kill |
| Memory | default V8: a 1.3 GB spike for ~2 s after each start (optimising WebAssembly compiler). With `--liftoff-only`: no spike, bill time unchanged — database ≈ 270–330 MB, server ≈ 130 MB, one process ≈ 320–335 MB; the app with its WebView ≈ 220 MB more |
| APK | 62 MB debug build (Node 46 MB → ~18 MB packed, the rest JS) |

**Independent check (9 agents: code sweep of every transaction, Android's rules, a review of this trial's tooling).**
- *One-session limit in the app's code:* 218 transaction sites read. **3 places to fix for the tablet**:
  `services/contacts.ts:72` and `:287` (`nextCode()` queries outside the open transaction — pass `tx`), and
  `lib/desktop/login.ts:40` (`checkOnWebsite()` reads `sync_meta` and waits on the website inside a transaction).
  Two more in `tenant-move.ts` are website-only. Everywhere else helpers take `tx`.
- *Android rules to design for:* (1) Android 12+ can kill child processes ("phantom processes") — supervise and
  restart, use one Node process, or host Node in-process; (2) put Node's libraries in the native-library folder too,
  not app storage (allowed today, being tightened); (3) every native file 16 KB-aligned (ours is) and re-tested on a
  16 KB image — the Android 14 emulator used here has 4 KB pages; (4) no `dataSync` service (6 h/day limit on
  Android 15) — start with no foreground service and a fast, safe restart on resume; (5) the 127.0.0.1 ports are
  reachable by other apps — put PGlite in the server's process with no listener, and a per-launch secret on the web
  port; (6) keep the database out of Android's app backup; (7) Play: Node + JS must come inside the Play-delivered
  app, not from our server.

### 3.3c What the tooling review changed (2026-11-19)
The review went looking for ways the numbers above could mislead. What it found, and what was re-checked:

| Finding | Checked? | What it means |
|---|---|---|
| **PGlite never flushes to storage.** It starts Postgres with `-F` (`fsync = off`), its `fdatasync` is an empty stub and its Node file layer has no `fsync`. | **Measured** (`04-durability.mjs`): 20 commits → 22 writes, **0 flushes**. | A bill that "saved" is in the tablet's memory cache, not yet on the flash. A killed app loses nothing (so the kill test passed); a **power cut or hard reset can lose the last bills or damage the database**. The 20 ms / 40 ms bill times also leave the flush out. |
| …and it can be fixed in a few lines. | **Measured**: start without `-F`, `wal_sync_method=fsync`, and give the Node file layer an `fsync` → 20 commits, **20 flushes**, 3.4 ms per commit on the Mac. | A1 must ship this and then test a real power cut on a tablet (pull the battery / hold power while billing). The flush will cost more on tablet flash than on the Mac — unmeasured. |
| With several connections, queries can cross **outside** a transaction too (the driver sends a query in two steps; the socket bridge shares one session). | From reading the code — not run. | A pool of 1 is needed for correct answers, not only to avoid waiting. Better: PGlite inside the server's process with no socket (`one-process.mjs` direction). The server-on-PGlite runs here only loaded `/`, `/login`, `/setup` and `/api/health`. |
| The socket bridge hangs for ever after one internal PGlite error (its queue never recovers). | From reading the code (`pglite-socket/src/index.ts`, the `catch` in `processQueue`). | Probably why `tests/desktop-backup.test.ts` hung. Another reason not to ship the socket bridge. |
| Four suites that make their own database (`countries`, `licensing`, `impersonation`, `security-review`) ran inside the one shared PGlite database. | From reading the tests. | "362 of 368" stands for the billing and stock suites; those four did not test their from-empty paths. |
| `sync-conflicts` is one test and it does not pass. | Known (§3.3a). | Sync on PGlite is **5 of 6** suites. Conflict handling is unproven until that test is changed to use one connection and passes. |
| The bill benchmark is the lightest case: a back-office invoice with every permission, three products with one stock layer each, a few hundred bills, the first five bills not counted. | From reading `02-bill-bench.ts`. | It times the posting transaction, not what the cashier feels after tapping Bill, and says nothing about a year of data. |
| "Android" here is an emulator on Apple Silicon. | — | Tablet cores are several times slower: expect roughly 120–320 ms for the same transaction, and a three-process start well over 8 s. Only the one-process start (1.4–3.6 s here) leaves room. |
| `--liftoff-only` is a V8 testing flag. | Our own run: `--no-wasm-tier-up` did **not** remove the 1.3 GB spike; only `--liftoff-only` did. | Fine for the trial; for a release we need a supported way to avoid the spike, and to time reports and the first sync download with it (they are CPU-heavy; a bill is not). |
| The trial app (`apk/`) is not a base for the real one: children are only stopped in `onDestroy`, an update can lose the data folder, any app on the tablet can reach the database port. | From reading `MainActivity.kt`. | It proves "an installed app can start Node and serve the app". A1 writes this part properly. |

**Verdict.** Feasible — and worth going on, on a different shape than §3.2 (a): our own Node 24 build for Android
(not nodejs-mobile), **one Node process** holding PGlite and the server with no database socket, storage flushing
switched on, and a pool of one connection. **Not yet a go with a date.** Three things decide that, all on a real
mid-range tablet: (1) start-up and the Bill tap, timed with flushing on; (2) a power cut while billing loses nothing
that was confirmed; (3) 8 hours of battery. Then A1 starts with the three code fixes above and `sync-conflicts`.

### 3.3d As built — A1, first slice: "This tablet" (2026-11-19)
The shape the verdict asked for, built on branch `feat/android-offline`. **Debug builds only** until activation and
the licence check (§3.3 steps 4–5) exist: `OfflineHost.included()` needs `BuildConfig.OFFLINE && BuildConfig.DEBUG`.

**The back end, one Node process** (`tablet/`, packed by `pnpm build:android`):
- `tablet/database.ts` — `openDatabase()`: PGlite started **without `-F`** and with `wal_sync_method=fsync`, and its
  Node file layer given a real `fsync`. A fresh database is flushed file by file once. Every open **proves** it: one
  COMMIT (`pg_logical_emit_message`, so nothing is left in the shop's tables) must reach `fsync`, or it refuses to
  open ("would not survive a power cut").
- `tablet/bridge.ts` — `PgBridge`: our own wire-protocol listener in place of `pglite-socket`. One connection owns
  PGlite's single session until the backend reports idle (ReadyForQuery 'I'), so nothing can land inside someone
  else's transaction **or** between the two round trips of a query with parameters. A connection that drops while it
  owns the session is rolled back. An engine crash ("Program terminated") ends the process so it can be restarted.
  Development warns when a connection has waited 15 s (the shape of a query made outside its transaction). It listens
  on a **Unix socket** (`data/run/pg.sock`, mode 0600) — no network port another app could reach.
- `tablet/host.ts` — the database, the bridge, the schema step (`scripts/boot-schema.ts`, split out of
  `desktop-boot.ts`; **run only when the build has more migrations than the data**, with `synchronous_commit` off for
  the run) and the **same** Next standalone server a shop PC runs (`APP_RUNTIME=desktop`), all in one process. It
  takes `data/run/host.pid` (a second host exits 5), keeps its secrets in `data/secret` (0600), exits 3 if the data
  is from a newer app, runs `/api/cron` every 5 min, prints one `{"ready":true,…}` line, and on stdin closing (the app
  died) or SIGTERM closes the bridge, checkpoints and closes the database.
- App code: `lib/db/local-socket.ts` — with `DESKTOP_DB_SOCKET` set, `getDb()` dials the socket with a pool of
  **one** connection. The three one-session hazards of §3.3b are fixed (`nextCode(tx, …)` in `contacts.ts`,
  `checkOnWebsite(tx, …)` in `desktop/login.ts`), and `tests/sync-conflicts.test.ts` no longer writes through a
  second connection inside a transaction.
- `pnpm build:android [--reuse-server] [--node <folder>]` — the desktop server build without `sharp`, `drizzle/`,
  `host.cjs` (esbuild) and PGlite's runtime files (`pg_trgm` only), load-checked from the payload alone, scanned for
  every secret in `.env*`, zipped to `android/app/src/offline/assets/payload.zip` + `payload.version`; `--node` copies
  an arm64 Node to `android/offline/jniLibs/arm64-v8a/libnode.so`.

**The Android side** (`android/`, `-Poffline=true`, arm64 only):
- `OfflineHost.kt` — unpacks the payload once per version into `noBackupFilesDir/offline/code`; the shop's data is
  `offline/data`, apart from the code and out of Android's backup. Stops a stale host, picks a free port (3017–3026),
  starts `libnode.so --liftoff-only host.cjs` from the native-library folder, waits up to 180 s for the ready line,
  restarts it up to 3 times in 2 minutes if Android kills it, logs to `data/logs/host.log`. Its stdin is held open, so
  the host never outlives the app.
- `MainActivity.kt` / `connect.html` — a third choice, **This tablet**, beside Online and Shop PC (shown only in an
  offline build); `starting.html` while the host starts; the connection switch and offline screen know the mode.

**Checked (on the Mac):**
| Check | Result |
|---|---|
| `tests/tablet-database.test.ts` (7) | flushes per commit, reopen, two connections with different statements never cross, a waiting connection gets its turn after COMMIT, a dropped connection's transaction is rolled back, errors keep the session usable, a pool of 4 |
| The whole test suite on the tablet's database (`pnpm tablet:db` — the same `openDatabase` + `PgBridge`, one PGlite per database name) | **369 of 373** (364 in one full run; the five sync / tenant tests that timed out connecting there — the Mac was also building, 8 GB — pass when run alone). `sync-conflicts` passes. `setup-d` can't run: its roles are made in one database and granted in another, which the harness keeps as two engines — setup D is PC-only anyway |
| `tests/tablet-host.test.ts` — `host.cjs` as packed, started the way the app starts it | passes: first start on an empty folder builds the schema (39 migrations, 1,355 flushes) and serves `/api/health` → `db: up`, `/` → `/login`, `/setup`; the socket and `secret` are 0600; a second host on the same data exits 5; after `kill -9` the next start finds the data whole with no schema work; closing stdin stops it cleanly and removes the pid file. On the Mac: **3.7 s** first start (database 1.7 s + schema 1.9 s), **0.7 s** after a kill, 315–450 MB. A data path too long for a socket (Mac 104 bytes) exits 2 with a plain message |
| Payload | 4,369 files, 124 MB unpacked (incl. Termux's 9 loose libraries), `payload.zip` **38.7 MB**; secret scan clean |
| APK (`assembleDirectDebug -Poffline=true`) | **58 MB** debug APK: `libnode.so` 46 MB (17 MB packed, extracted on install — legacy packaging), `payload.zip` stored; `zipalign -c -P 16` passes. **Not installed anywhere yet** (no tablet or emulator at hand). The full suite on Postgres 17: 376 of 376 (`--no-file-parallelism`; in parallel, files deadlock on the shared demo business — as before this change) |

**Not done yet — before any shop uses it:**
- On a real mid-range tablet: start-up and the Bill tap **with flushing on**, a **power cut** while billing, 8 h of
  battery, a 16 KB-page image (§3.3c verdict).
- Our own Node build for Android (the trial's is Termux's, with 9 loose libraries in the payload).
- ~~Activation + licence, joining sync as a node (A2)~~ — **built, §3.3f**; then lift the debug-only gate; backup with
  `dumpDataDir()` (§3.3a); the APK split of §3.5.

### 3.3e On a real phone — Galaxy S24 (2026-11-19)
Samsung Galaxy S24 (SM-S9210, Snapdragon 8 Gen 3, 7 GB RAM), Android 17, 4 KB pages, f2fs. The offline trial build
installs as its own app — **`com.quikpair.billing.offline`, "Quikpair ERP (offline trial)"** — beside the installed
release app, which a debug-signed build could not update without wiping it. A flagship phone: **faster than the
mid-range tablet** the verdict asks for, so these are the best case.

| Check | Result |
|---|---|
| First ever start (This tablet) | **7.3 s** to the set-up page: unpack 1.2 s, new database 3.2 s, schema (39 migrations, 1,355 flushes) 2.4 s. Memory peak 759 MB during it, 316–395 MB after |
| Later starts (app force-stopped, opened again) | **3.0–4.3 s** to the first page, almost all of it opening the database (2.4–3.5 s; the Mac: 0.6 s). App window up in ~0.5 s |
| Android kills only the engine (`kill -9` of the Node child) | the app starts a new one: ready again in **2.0 s**, data whole |
| One bill, **storage flushing on** (`saveSaleTx`, 3 lines + cash, 2 × 100 bills, a throwaway database in `/data/local/tmp` with the same Node, `openDatabase` and bridge) | **51 ms** median, 72 ms p95, < 100 ms max |
| The database killed (`kill -9`) in the middle of billing, 4 times | reopens in 0.6–1.4 s; 662 bills, **no gap** in the numbers, every bill has its stock moves, levels = ledger |
| Billing cut off without warning 3 more times (USB dropped: the phone's debug service restarted and killed the processes — once the database too) — every bill number recorded **on the Mac** as soon as its COMMIT returned | 7,048 confirmed bills recorded, **all present**; 7,770 bills in all, no gap, none half-saved, levels = ledger |

A process kill leaves the phone's write cache intact, so this still says nothing about a **power cut**. Still open
from the verdict: a **forced restart** while billing — tried on the S24 (Power + Volume down) but the phone
never restarted, so it moves to the mid-range tablet, with the same off-device record of confirmed bills — 8 h of
battery, and a 16 KB-page device.

Found on the phone: the trial offered the store version as an "update" (now off in offline builds); the set-up page
says "Set up this PC" on a phone (needs the server to know it runs on a tablet — next server build).

### 3.3f As built — the tablet in cloud sync (A2, first slice, 2026-11-19)
A "This tablet" install now activates and joins the business's cloud sync **exactly as a shop PC in setup C does** —
same website endpoints, same licence, same sync engine. No new protocol, no new website code.

**Activation** (`Activation.kt`, `assets/activate.html`) — shown after choosing This tablet, until done:
- **Sign in** (the business admin's email + password) or **Activation key**, posted to `/api/licence/activate` with
  `platform: "android"` and the tablet's name (`"<maker> <model>"`). The tablet takes a device slot of the plan like
  a PC (no separate phone limits yet — P0) and gets its node: bills numbered `…-S1-…`.
- **The tablet's id**: SHA-256 of `android | ANDROID_ID | signing-cert SHA-256 | package` — the same across
  reinstalls of the same build, so a reinstalled tablet keeps its slot and series.
- **The signed licence** goes in `offline/data/licence.txt`; **the device token** is sealed with AES-GCM under a key
  in the **Android Keystore** (`offline/device.token`) — it never leaves the tablet, and is unsealed only to start the
  engine. The licence's public key is built into the APK (`-PlicenceKey`, else `desktop/app.json`).
- Debug builds keep a **Try it without activating** link (the A1 trial); no licence file = the engine runs with no
  licence check, as before.

**The engine** (`tablet/cloud.ts`, used by `tablet/host.ts`) — the desktop shell's `startSync` + `renew`, done here
because on a tablet this program is the shell's other half:
- reads and **verifies** the licence (signature + this tablet's id) before anything starts; the node goes to the
  schema step and `setNode`, so the database has the tablet's series **before** anything is billed. The app server
  gets `DESKTOP_LICENCE_FILE` and checks the licence as on a PC (read-only after the grace days).
- on a plan with cloud sync (`hub_sync` / `per_pc`): **downloads the whole business before the app is shown** — an
  empty tablet must never offer to set up a business of its own. The start screen shows "Downloading your business…
  N records"; with no internet it keeps trying every 30 s and says so. **Only the first start waits**: once the
  business is on the tablet (`sync.state.pull` in `sync_meta`), a start with no internet opens at once and syncs
  when it can — found by the tests below; before that fix an offline restart sat on "Can't download" for ever.
- then keeps in step through the app server's `/api/sync/run` (the same code a PC runs): the tablet's own saves are
  looked for every 3 s and go up at once; the website's changes come down every minute (no ping channel yet).
- renews the licence at start and every 6 h whenever the website answers.
- **A tablet set up on its own before activation** can't take the website's business ("already has its own data"):
  the start screen offers **Start empty and download**, behind a confirm that says the tablet's data will be deleted
  and can't be undone. Only the database and files go; the activation and server secret stay.

**Checked:**
| Check | Result |
|---|---|
| `tests/tablet-sync.test.ts` — `host.cjs` as packed, against a fake website (the real activate / renew / pull / push services on a second database) | passes (~85 s): activation by key; ready with `sync: true`, node `S1`, the business downloaded, a progress line; `/` → `/login`; on the tablet: node S1, the business, stock 25; a customer made on the tablet reaches the website with origin S1; a product renamed on the website arrives within 90 s; the licence was renewed; after `kill -9` the next start downloads nothing again; closing stdin stops it cleanly |
| `tests/tablet-sync-more.test.ts` — the same packed host and fake website, two tablets and a third set up on its own | passes (6 tests, ~45 s). **Bills:** a bill made on the tablet through the app's bill code (`saveSaleTx`, paid in cash) reaches the website by itself within seconds, numbered in the S1 series, origin S1, stock 40 → 38 on the website too, the tablet's levels = its ledger + FIFO layers. **Two tablets:** the second is S2; each gets the other's bill; its own bill is numbered S2. **Edited on both while one was cut off:** the cut-off tablet keeps its version, and the clash goes to the website as an open review with both names (docs/18 §7g) — nothing overwritten silently. **Restart with no internet:** ready with nothing to download in ~1 s, bills, and the bill goes up once the internet is back (the same test **fails** on the engine without the fix — times out). **Blocked** on the website (Settings › Devices): its syncs are refused ("blocked"), what it makes stays on it, and its next renewal brings a revoked licence → the signed-in page says "blocked … read-only". **Expired** (offline past the grace days): "licence has ended — read-only"; back online, the renewal at start lifts it. **Set up on its own, then activated:** a `{"ownData":true}` progress line and it never opens on the wrong business; cleared as `restart(clearData = true)` clears it (pg, files, run — licence and secret kept), it downloads the website's business with the bills of all tablets |
| The whole suite on Postgres 17 (`--no-file-parallelism`) | **383 of 383** |
| **Galaxy S24** (§3.3e), against a test website on the Mac (`adb reverse`), activated with a key | first download of **824 records**, the app up in **5.6 s** from the tap; licence renewed; a customer added on the phone on the website in **2 s**; a product renamed on the website on the phone in **61 s** (the minute pull); a customer added with the link cut stayed queued ("Offline — will sync when the internet is back") and reached the website **2 s** after the link came back |

**Not done yet:**
- **Offline activation code** (the third way, §3.3 step 4) on the tablet.
- A **ping channel** for near-instant pulls (the website's changes now take up to a minute).
- Plan fields for phones (**P0**) — tablets now use the plan's PC slots.
- The debug-only gate (`OfflineHost.included()`) stays until the mid-range tablet checks of §3.3e (power cut, 8 h
  battery, 16 KB pages) and our own Node build; then a release build can offer This tablet.
- Setup A on a tablet (standalone, no cloud sync, with a licence) works through the same code but has no test of its
  own yet; backup with `dumpDataDir()`.
- Not tested here: **activation by sign-in** and a website user's **first sign-in on the tablet** (both go through
  Supabase on the website — the tablet side is the PC's code), the **Start empty and download** button and its
  confirm in the app itself (the engine side is tested), and anything against the **real website**.
- Wording: the read-only banner and the set-up page say "This PC" on a tablet.

### 3.4 Android + setup D
Needs the same on-phone server as (a) (the WebView alone can't hold a database connection). So D on Android comes
**after** the Android node works; then it is only the `client.ts` switch of §2.3.

### 3.5 What the Android build looks like
- Two flavours stay (`direct`, `play`). The node runtime makes the APK larger; consider a **split: "Quikpair ERP"
  (shell, small) and "offline pack" downloaded on activation** when the plan includes an offline setup — keeps the
  Play listing light for Cloud customers.
- Play policy: a foreground service needs a declared type (`dataSync`) and a visible notification ("Billing running
  offline").

---

## 4. Phone screens (mobile UI)

Rule from the UI refresh (blue / white, compact, top bar + ☰, Actions panel): **mock-ups first, then code.** All
changes are responsive CSS / layout in the same web app — one code base for browser, tablet, phone, desktop.

### 4.1 Breakpoints
- **Phone** < 640 px · **Tablet** 640–1024 · **Desktop** > 1024. Design phone-first for POS, orders and lists.

### 4.2 Screen by screen
| Screen | Phone layout |
|---|---|
| **Top bar** | logo, page title, one primary action; ☰ opens the sidebar as a full-height drawer. The dock becomes a **bottom tab bar** (Sell · Orders · Bills · More). |
| **POS / Simple POS** | product grid 3 per row with big tiles + search on top; **sticky bottom bar** "3 items · ₹450 · **Bill**"; tapping it opens the cart as a **bottom sheet** (qty steppers, swipe to remove). Bill / Send / Park / Cancel as full-width buttons in the sheet. Weight / qty keypad as a sheet. |
| **Lists** (`InfiniteTable`) | rows become **cards** (2 lines: name + key figure; status chip); filters in a sheet; KPIs as a horizontal scroll strip. Pinned header stays. |
| **Detail** (`RecordHeader`) | header collapses to title + amount + status; actions in a ⋯ sheet; tabs scroll sideways. |
| **Create / edit** (`EditorLayout`) | side panel stacks under the form; footer **Save** fixed at the bottom above the keyboard. |
| **Modal** | full-screen sheet with a top "Close" and bottom primary button. |
| **Actions panel** | becomes a bottom sheet. |
| **Kitchen / orders board** | one column per status as swipeable tabs instead of side-by-side columns. |
| **Reports** | charts full width; tables scroll sideways with the first column pinned. |

### 4.3 Rules
- Touch targets ≥ 44 px; no hover-only actions; number inputs open the numeric keypad (`inputmode="decimal"`).
- Safe areas / keyboard: reuse `keepClearOfSystemBars` (docs/23) and `env(safe-area-inset-*)`.
- Hotkeys (F2/F3/F4…) stay for keyboards; every hotkey action also has a visible button.
- Test widths: 360, 390, 412 px (common Android phones) + 768 tablet.

### 4.4 Order of work
1. Mock-ups (`docs/mockups/phone.html`): POS sell + cart sheet, orders board, a list, a bill detail, an edit form.
2. Shared layout pieces: bottom tab bar, `Sheet`, card-row mode for `InfiniteTable`, `EditorLayout` stacking.
3. POS + orders (daily use), then lists / details, then settings and reports.

### 4.5 As built (M2, 2026-11-06)
- **Shell** (`shell/AppShell.tsx`): below 640 px a bottom tab bar — Home · Sell · Orders · Bills (each only with
  permission) · More (= the ☰ drawer). The drawer is wider on phones and shows business, user and shop on top; rows are
  44 px. The dock sits above the tab bar.
- **Pop-ups** (`ui/Modal.tsx`, `pos/Sheet.tsx`): bottom sheets on phones (grab handle, sticky title, safe-area
  padding). The Actions panel is full width, one column.
- **Lists** (`ui/InfiniteTable.tsx`): a card per row on phones. Columns say where they go with `mobile:` (title / sub /
  value / badge / actions / hide); without it the card is worked out (`mobileSlots`). Sales list and Orders list set it.
  Cards with a page open it on tap (`data-card-href`, same handler as table rows).
- **Create / edit** (`ui/EditorLayout.tsx`): one scrolling column, side sections under the form, footer pinned at the
  bottom. `RecordHeader` hides code/meta and scrolls its buttons sideways.
- **POS:** Simple — items full width, a blue bar with the total and PAY / ✂ SEND under them, the cart full screen from
  the bar (closes itself when it empties). Classic — the Products / Cart tabs became the same total bar (Bill, or Send ›
  for an order) and "‹ Add more items" in the cart.
- **Simple POS on phones, as the mock-up** (screens 1–4): blue band (☰ = MORE, Sell + shop, Online / Offline from
  the browser, customer), search inside the band, small category chips, 3 tiles per row with the cart quantity as a
  badge; an item sold by weight opens the weight keypad (QtySheet) when tapped; cart lines with − qty + (0.5 kg steps
  for weighed items, below the minimum removes), "Clear" at the top, one row Keep · Send · Pay; the pay sheet sized for
  a phone with DONE & PRINT kept in view. Checked at 375 px on the live data (cart only, nothing billed).
- **Bills** (screens 6–8): sales cards are two lines (`Col.card` gives a shorter cell for the card); the bill page has a
  blue header (amount, customer, status), an item list, a ⋯ actions sheet (`ui/ActionsSheet.tsx`) and a sticky
  Print · Share · Receive bar. List figures scroll as one strip (`STAT_STRIP`).
- **Orders board** (screen 5): Waiting · Cutting · Ready · Done tabs with counts (service filters `waiting` /
  `cutting` / `handover` split the active orders with no overlap); opens on Ready when something is ready; token cards
  (`InfiniteTable mobileCard`) with the one next step (Bill / Delivered) as a big button.
- **Forms** (screen 9): 48 px fields with 16 px text; number fields open the number keypad; `<Select buttons>` shows
  2–4 choices as big buttons (`ui/ChoiceSelect.tsx`); the editor is one scroll area with Save stuck to the bottom;
  3+ column grids become two columns (`.phone-form`); key hints hidden; `interactiveWidget: resizes-content`.
- **Receive money** (screen 11): the shared payment sheet (`payments/CollectPaymentModal.tsx`) is a bottom sheet with
  the customer and what they owe, one big amount + quick "All", method tiles, one reference / cash-given field,
  "Add another" to split, and one button repeating the amount. Customer / supplier cards have Receive / Pay on them.
- **Reports** (screen 12): date chips with "Pick dates" (date boxes only for a custom window), figures as a strip,
  tables scroll sideways with the first column pinned. No chart yet — reports have none on desktop either.
- Not yet: lists that are plain tables (not `InfiniteTable`) still scroll sideways; settings; the sync chip on phones;
  swipe-to-remove; the "Token ready" note and Orders tab count; "pay this bill" quick amount and WhatsApp receipt
  switch on Receive money; a report chart and Share (PDF / Excel) button.

### 4.6 Phone screens redone after Quikpair (2026-12-10)
Same structure as the owner's other app, in our blue; 640 px and wider is unchanged.
- **Header** (`ui/PhoneBar.tsx`): the page's name, not the shop's; back arrow on detail pages; + for the page's main action; ⋮ for the rest.
- **Lists**: a search box and one filter button. Everything else — tabs, status, dates, sort, switches — is inside the filter sheet (`ui/phone.tsx` `FilterSheet`; `Toolbar` fills it by itself). A dot shows that a filter is on.
- **Cards** (`ui/PhoneCard.tsx`): name, number, amount, what is due, then up to five equal buttons in one row; the rest under More.
- **Plain tables** (`ui/PhoneTables.tsx`) turn into cards by themselves; `dt-plain` opts out.
- **Sheets**: a window opened from a sticky bar is lifted above the bottom menu (`globals.css`).

### 4.7 No POS on phones (2026-12-11)
A phone sells on **New bill** (`/sales/new`) only. Tablets and desktop keep the POS.
- Links to the POS stay `/pos…` in the code; on a phone `lib/phone-sale.ts` opens the same customer, kept bill or device on the bill screen. The `/pos` page itself does the same, so a cashier whose start screen is the POS lands on New bill.
- Hide a POS button on phones with `data-phone="hide"`; `data-phone="new"` marks the page's + there.
- Staff with `pos.access` but not `sale.create` (orders only) keep the POS on a phone: they have no other way to sell.
- Money taken on New bill on a phone goes to the biller's open cash register, and "Cash register must be open before billing" holds for counter staff there. On desktop New bill stays outside the register, as before.
- The app fills exactly the visible height (`dvh`) and the page behind it does not scroll (`globals.css`); `100vh` showed a grey strip under the app when the address bar was visible.

---

### 4.8 Orders on phones (2026-12-30)
Stage tabs New · Preparing · Ready · Done, one next step per card, an order page with its step pinned at the bottom, and the new-order alert: modules/sales-orders.md §Phone board, alerts and accepting.

## 5. Plans, setup and expiry — the super admin flow

### 5.1 Plan fields (adds to docs/19 §2)
| Field | New / changed |
|---|---|
| **setups allowed** | + **D. Direct to own database**; + **Android offline node** (phones/tablets as nodes in C, or alone in A) |
| **devices** | count PCs and phones together, or separate limits: `max_pcs`, `max_phones` |
| **period** | monthly / quarterly / yearly / **lifetime** (no end date). Lifetime = licence never expires; updates still limited by `updates_months` if set. |
| **offline licence days** | how long a device may go without contacting us (exists) — e.g. 365 for pure offline |

### 5.2 First-time setup (needs internet once, or the offline code)
1. **Super admin:** creates the business, picks the plan and setup; for D enters and tests the database address;
   for A/B/C nothing more.
2. **Customer:** downloads the app (PC installer or APK / Play) and opens it → **Activate**: sign in, key, or offline
   code.
3. **Server returns** (one signed package): licence (plan, setup, features, dates), device token, and depending on
   setup:
   - **A (pure offline):** the business record, first shop, owner login (password + PIN hashes), roles, number
     series → written into the local database. From now on it **signs in without internet**.
   - **B / C:** the same, then the first sync downloads the rest (docs/18 §7a).
   - **D:** the encrypted database connection (§2.2). Login is checked against the business database.
4. **Afterwards:** licence renews silently when online; offline devices renew with the code steps before
   `offline licence days` run out. Expiry → read-only (docs/19 §6), data never locked away.

### 5.3 What enforces the time limit
The **signed licence** on each device (docs/19 §5) — same for every setup and platform. In D the database itself
would still answer an expired PC, so the app's `action()` wrapper (already the enforcement point) is what blocks
writes; the super admin can additionally **rotate the database password** to cut off a PC for good.

---

## 6. Phases

| Phase | What | Depends on |
|---|---|---|
| **M1** | Phone mock-ups → approval | — |
| **M2** | Phone layout: shared pieces + POS + orders | M1 |
| **M3** | Phone layout: lists, details, forms, reports, settings | M2 |
| **DO1–DO2** | Setup D / D+: plan checkboxes, Data-tab checks, encrypted delivery (§2.5) — **plain D done (§2.4a)** | — |
| **D-core** | Plain D runtime: remote `getDb()`, LISTEN/NOTIFY, one series, schema gate (§2.3) — **done for PCs (§2.4a)** | DO1–DO2 |
| **DO3–DO5** | D+ (offline copy): direct sync transport, online-only edits, rotation / health (§2.5) | DO1–DO2 |
| **P0** | Plan fields: lifetime period, phone limits, "Android offline" setup | — |
| **A0** | Android offline spike (go / no-go) | — |
| **A1** | Android node: runtime, PGlite, activation, licence, local backup — **first slice built (§3.3d)**: runtime + PGlite + "This tablet"; activation, licence, backup to do | A0 go, P0 |
| **A2** | Android node in sync (setup C) + standalone (setup A) — **first slice built (§3.3f)**: activation (sign-in / key), licence, first download, push / pull; offline code, ping channel to do | A1 |
| **A3** | Android + setup D | A1, DO3 |

M-, D- and A0 tracks are independent and can run in parallel.

## 7. Open questions for the owner
1. ~~Setup D: is "no internet → no billing" acceptable, or must D also keep an offline copy?~~ **Answered 2026-11-06:
   D must keep an offline copy** → §2.5. Follow-ups: (a) ~~B-style (one hub per shop) or C-style (every PC)?~~
   **Both, 2026-11-06** — chosen per shop as in B / C today. (b) ~~Still offer plain D (no offline copy)?~~
   **Yes, both, 2026-11-06** — "D. Direct" (no offline copy, §2.1–§2.4) and "D+. Direct with offline copy" (§2.5) as
   two setup checkboxes on a plan; plain D can ship first (DO1 + DO2 + the remote `getDb()` switch).
2. Android offline: OK to spend ~3 days on the spike before committing, and accept a larger download for offline
   plans?
3. Device limits: one shared count for PCs + phones, or separate?
4. Phone UI: start with POS + orders only, or the whole app?
