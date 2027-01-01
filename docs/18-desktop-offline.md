# 18 — Desktop app (Windows / Mac) and offline mode

Goal: an installable app for the shop counter. It keeps billing when the internet is down, and it syncs with the cloud so the owner still sees everything on the web.

## Phases

| Phase | What | Status |
|---|---|---|
| **B1** | Electron shell around the hosted app: installers, silent receipt printing, weighing scale, offline screen, auto-update | ✅ scaffolded (`desktop/`) |
| **B2** | **One node, no sync yet = setup A (offline hub).** The desktop runs the app server and its own Postgres; other PCs / tablets use it over the LAN. Local password + PIN login, daily backup, the Setup setting | ✅ done |
| **B3a** | Cloud prep: `uid` on synced tables, node codes, change log, per-node bill series `INV/26-27/S1/0001` | ✅ done (see "As built") |
| **B3b** | First connection: an activated PC downloads its business, then pulls and pushes every minute | ✅ done |
| **B3c** | Bills, payments, stock moves both ways; a bill belongs to the node that made it; stock on hand and paid totals rebuilt on each node | ✅ core done — oversell / overpay checks and FIFO replay not yet |
| **B3d** | Conflicts screen with actions, merge duplicate products / customers, same-name masters taken as one, SKU clashes renamed, oversold list; edit / cancel a bill made on another PC (ownership lease) | ✅ conflicts + merge (§7f), edits made apart and bill requests / take over decided by a person (§7g), 2026-11-04 |
| **B3e** | LAN sync between PCs in the same shop (same protocol, PC ↔ PC), so counters see each other's bills when only the internet is down | planned |
| **B4** | Hardening: file/image sync, replacing a broken PC, multi-day offline soak tests (3 PCs + web) | planned |

## B1 — the shell (`desktop/`)

### Why B1 opens the hosted URL instead of running Next locally
A local Next server pointed at the cloud would need `DATABASE_URL` and `SUPABASE_SERVICE_ROLE_KEY` inside every installer. Anyone with a copy could read every tenant's data.

So in B1 the shell carries **no keys**. It opens `app.json → appUrl` (`DESKTOP_APP_URL` overrides it in development), and the hosted app handles login and data as usual.

In B2 the local server talks only to its **local** database. In B3, sync authenticates with a per-device token (the same SHA-256 pattern as `print.ts` `agentForKey`), never with server keys.

### What it adds over a browser tab
- **Silent printing.** The Printers menu picks a receipt printer (80 mm) and an A4 printer, saved in `config.json` in the user's app-data folder.
  - The web app calls `printPage(kind)` (`src/lib/desktop.ts`). In the desktop app that goes through `window.desktop.print`, straight to the chosen printer. In a browser it is `window.print()`.
  - Auto-print receipts (`/print/sales/[id]`) therefore print with no dialog.
  - **Printer for this counter (2026-12-10).** The same two choices are on screen: POS › Screens (Simple: MORE) and Settings › Printers list this PC's printers for receipts and A4, each with Test print (`window.desktop.printers`: list / set / test; checks in `desktop/src/printers-core.ts`). Both places change the same saved choice, for every company on the PC. A page can only choose a printer the PC has.
  - A failed print says why on the receipt window, with **Print on another printer** (the system dialog once, the choice is kept). Desktop versions without `window.desktop.printers` keep printing as before; the screen points to the Printers menu and asks for an update. Browser and tablet counters: docs/modules/kitchen-orders.md §3a.
- **Weighing scale.** Web Serial is granted to the app's own origin only. One port is picked automatically; with several, the app asks which.
- **Label printer on "USB on this computer".** WebUSB and Web Serial are granted to the app's own origin only (`permissions()` in `desktop/src/main.ts`), so `lib/print/local-device.ts` works as in Chrome / Edge. One device is picked automatically; with several, the app asks which ("Which port is the device on?" — the same question for a scale on a COM port). The Mac build already carries the `com.apple.security.device.usb` entitlement.
- **Camera (Scan button).** Video only, never the microphone, on the app's own pages. macOS asks once (`systemPreferences.askForMediaAccess("camera")` on the first Scan, NSCameraUsageDescription); Windows needs Settings › Privacy › Camera › "Let desktop apps access your camera". When it is refused, `CameraScan.tsx` names that setting for the PC's system instead of "allow the camera for this site".
- **Offline screen.** If the server can't be reached, `static/offline.html` appears and returns to the same page when the connection is back. Billing itself still needs the internet until B2.
- **Single window.** One instance at a time. External links open in the default browser, and nothing navigates the window off the app's origin.
- **Auto-update.** Published builds check `DESKTOP_UPDATE_URL` (`electron-builder.yml` → `publish`).
- **New orders (2027-01-01, from 0.2.140).** The main window isn't slowed down when minimised (`backgroundThrottling: false`), so new orders keep ringing. When it isn't in front, `window.desktop.orderAlert` shows a system notification and flashes the taskbar; a click opens the window. How an order reaches the PC: docs/41 §7.
- **Security.** `contextIsolation` + `sandbox`, no Node in pages, and the preload exposes only `window.desktop`. Permissions are limited to serial, USB, the camera (video only), clipboard write and fullscreen, for the app's origin; other pages get none.

### Running and building
`desktop/` is its own package, so Electron is not installed by the web app's `pnpm install` or by its CI.

```bash
cd desktop && pnpm install --ignore-workspace
```
```bash
cd desktop && pnpm start
```
```bash
cd desktop && DESKTOP_APP_URL=http://localhost:3000 pnpm start
```

### Releasing (download page + auto-update)
- **Public releases repo.** Installers are published as GitHub Releases of **[thamjeedpbr/Billing-App-Release](https://github.com/thamjeedpbr/Billing-App-Release)** (public, no source code: a README with install steps, and one release per version, tag `v<v>`). Each release has:
  - `Quikpair-ERP-Setup-<v>.exe` (`Billing-and-Orders-…` up to 0.2.38, when the app was called Billing & Orders)
  - `Quikpair-ERP-<v>-mac-<arch>.dmg`, plus a `.zip` that auto-update uses
  - the blockmaps and the update feeds (`latest.yml`, `latest-mac.yml`)
  - Old versions stay downloadable. The newest is always at `…/releases/latest`.
- **Public download page:** **`/download`** (no login, e.g. `erp.quikpair.com/download`) shows the newest Windows / Mac installer with install steps, the visitor's own system first. **`/download/windows`** and **`/download/mac`** redirect straight to the newest file — links that never go stale. The release is remembered for 5 minutes per isolate (GitHub's unauthenticated API limit).
- **In the app:** **Settings › Desktop app** (`settings.business`) reads the newest release (GitHub API, falling back to its `latest.yml` / `latest-mac.yml`) and shows the Windows / Mac buttons, version, date and "what changed". `DESKTOP_RELEASES_REPO` overrides the repo.
- **Auto-update:** installed apps check that repo at start and every 4 hours (`desktop/src/updates.ts`, `electron-updater`, `electron-builder.yml` → `publish: github`, no token needed to read) and download a new version in the background. When it is downloaded the PC asks once per version: **Restart now** (closes the database cleanly, then the installer runs and starts the app again) or **Later** (installs when the app is closed); Help › **Restart to install version X** / **Check for updates**. Windows updates itself; an unsigned Mac can't, so it offers the download page instead (Apple requires a signed app). Tablets: docs/23 §Updates (`/download/latest`).
- **Installing over an older version (Windows):** the setup removes the old version's files and installs the new one; the data in `%APPDATA%\Quikpair ERP` stays. **Name:** the app is **Quikpair ERP** since 0.2.39 (it was Billing & Orders, with its data in `%APPDATA%\Billing & Orders`). No shop ran the old name, so nothing carries over: uninstall the old app and install the new one; the data folder, program file and firewall rule all use the new name. 0.2.6 and older can't remove their own server folder (pnpm paths over the 260-character limit → "Failed to uninstall old application files: 2"), so `desktop/build/installer.nsh` clears it with robocopy and installs over it. Since 0.2.7 the server bundle's `node_modules` is plain folders (`scripts/build-desktop.mjs` → `flattenModules`): no links, short paths, and the build fails if next can't load from it. Publisher in Windows *Installed apps*: **Quikpair** (`desktop/package.json` → `author`).
- **Hard stop:** File › **Force stop and quit** (Ctrl+Shift+Q) ends the app server and the database at once (immediate shutdown — PostgreSQL replays its log on the next start, nothing saved is lost) and exits; a normal quit still stopping after a minute does the same. The "could not start" screen has **Try again**, **Open logs folder** and **Stop and quit**.
- **Release tags.** Each is pushed on a commit on `main` (a tag anywhere else is refused); the tag's message is the "what's new". A plain push to `main` only runs the checks.

  | Tag | Releases |
  |---|---|
  | `desktop-v0.2.7` | Desktop app (Mac + Windows) + tablet APK, to the releases repo. Not Google Play |
  | `play-v0.2.7` | Google Play only |
  | `web-v0.2.7` | Website only (`ci.yml`: database updates, Cloudflare, VPS) |
  | `v0.2.7` | All of the above |

  `git tag -a desktop-v0.2.7 -m "What changed" && git push origin desktop-v0.2.7`. Or run **Desktop release** by hand (version, notes, desktop / play / both) or **CI / Deploy** on `main` (the website as `main` is).
  Google Play takes each version once, so a `play-v` / `v` tag must be above every earlier `play-v` / `v` tag; the release stops before building if not.
  Cloudflare Workers Builds deploys every push to `main` by itself: for website-on-tags-only, set `CLOUDFLARE_API_TOKEN` / `CLOUDFLARE_ACCOUNT_ID` in GitHub and turn off Workers Builds' automatic deploys in the Cloudflare dashboard.
- **Publishing a desktop release** (`.github/workflows/desktop-release.yml`, on `desktop-v*` / `v*`):
  - GitHub builds the server (`pnpm build:desktop`, with the secret scan), then the `.exe` on Windows and the `.dmg` on macOS.
  - The `public-release` job creates release `v<v>` in the releases repo (`vars.RELEASES_REPO` overrides the repo) with the tag's notes and the commits since the previous `desktop-v*` / `v*` tag. Re-running a version replaces its files. `desktop/check-release.sh` stops the job before publishing when a file is missing; then use **Re-run all jobs**, not "Re-run failed jobs".
  - **Windows first, Mac follows** (since 2026-12-30, when GitHub had no free Mac runner for hours): `public-release` waits only for Windows and the APK. The new release starts with the previous version's Mac files, so the Mac download and Mac update checks keep working. `mac-release` then puts this version's Mac files in the same release and removes the old ones. If the Mac build was cancelled for want of a runner, **Re-run failed jobs** later on the same run is enough (within a day, before the next desktop release).
- **Secret the workflow needs:** `RELEASES_TOKEN`, a classic token with `public_repo` (or a fine-grained token from the releases repo's owner with Contents read/write). Without it the build runs and the files are under the run's Artifacts, but nothing is published.
- **Optional R2 copy:** with `R2_ACCOUNT_ID`, `R2_ACCESS_KEY_ID`, `R2_SECRET_ACCESS_KEY`, `R2_BUCKET`, `DESKTOP_DOWNLOAD_URL` set, the files also go to R2 with `desktop.json`; with `DESKTOP_DOWNLOAD_URL` in `wrangler.jsonc` vars, the download page reads that instead of GitHub.
- **Signing**, optional, picked up when present:
  - **Mac:** `CSC_LINK`, `CSC_KEY_PASSWORD`, `APPLE_ID`, `APPLE_APP_SPECIFIC_PASSWORD`, `APPLE_TEAM_ID`.
  - **Windows:** `WIN_CSC_LINK`, `WIN_CSC_KEY_PASSWORD`.
  - Without them the installers are unsigned. The download page then tells users how to open them: Windows "More info → Run anyway"; Mac "right-click → Open".
- **Local build** (testing):
```bash
pnpm build:desktop
```
```bash
cd desktop && CSC_IDENTITY_AUTO_DISCOVERY=false npx electron-builder --mac dir -c.mac.identity=null
```

## B2 — local server and database (delivers setup A)
- **Server:** `next build` with `output: "standalone"` behind a `BUILD_TARGET=desktop` switch. The Cloudflare `build` stays as it is.
  - Electron starts the server and loads it.
  - **Hub on:** the server listens on the LAN at a fixed port, so other PCs, tablets and phones in the shop open `http://<hub>:<port>`; the app shows that address and a QR code.
  - **Hub off:** it listens on `127.0.0.1` only.
- **First run:** create the business, first shop and owner (setup A). Later phases add the alternative: sign in to an existing cloud business and register this PC (B3b).
- **Database:** real Postgres via `embedded-postgres`, with binaries per OS and data in app-data. The app relies on Postgres-only SQL: `FOR UPDATE` / `SKIP LOCKED`, plpgsql, triggers, jsonb, `numeric(18,4)`, identity columns. SQLite would mean a rewrite, and PGlite is single-connection.
  - Migrations and `drizzle/custom/*` run at start. A stub `authenticated` role lets the RLS files apply.
- **Adapters** (`APP_RUNTIME=desktop`):
  - `src/lib/db/client.ts`: a local pool.
  - `src/lib/auth/session.ts` + `src/proxy.ts`: a local session (signed cookie, per-install secret). Login checks email + password, or username + PIN, against scrypt hashes on `users`.
  - `src/lib/services/users.ts`: creating a user or setting a password writes the local hash instead of calling Supabase Auth.
  - `src/lib/live.ts` / `live-client.ts`: an in-process event bus + SSE instead of Supabase Realtime broadcast.
  - `src/lib/files/storage.ts`: a local folder, plus an upload queue.
  - Cron: `runLightJobs()` every 5 minutes from the main process.
- **Backup:** daily `pg_dump` to a folder the owner picks.

## Multi-device sync (B3) — the design

Decided 2026-10-14:
- the organisation **chooses its setup** (section 0);
- in the "every PC" setup each PC has **its own database**;
- the **web can bill for any shop** whenever the cloud is in use;
- staff sign in offline with a **PIN**;
- each billing node has its own series, `INV/26-27/S1/0001`.

### 0. Setups an organisation can choose (Settings › Business › Setup)

There is one engine for all of them. A **node** is anything holding a copy of the data: a desktop PC or the cloud. A **hub** is a node that also serves the other screens in the shop over the LAN.

| Setup | Who holds data | Internet | Other screens in the shop | Where users / settings are edited |
|---|---|---|---|---|
| **Cloud** (today) | cloud only | always needed | browsers → cloud | cloud |
| **A. Offline hub** | one hub PC per shop; no cloud | never used | browsers / tablets / other PCs → hub over the LAN | the hub |
| **B. Hub + cloud sync** | one hub per shop + the cloud | only for sync; the shop keeps billing without it | → hub over the LAN | cloud (pushed down); the hub only while it is online |
| **C. Every PC + cloud sync** | every desktop PC + the cloud | only for sync; each PC keeps billing alone and saves on that PC until the internet is back | each PC is its own node; tablets → a PC or the cloud | cloud (pushed down) |

- **There is no "switch to offline mode".** In B and C the app always reads and writes the local database, even with internet. Sync runs in the background, every few seconds and straight after each bill.
  - When the internet drops, billing carries on exactly the same. Changes queue up and go out when it's back; nobody presses anything, and a bill being saved at that moment is never lost.
  - The app shows a status chip: "Synced 10:42", "Offline — 12 waiting", or "Syncing…".
  - Only a few actions need the internet in B / C: editing users, roles and settings, and taking over a bill made on another PC.
- **Live checks when online** (decided 2026-10-14; the alternative was to use the cloud database directly and switch on failure).
  - Bills are always saved on the node first.
  - Before an action that another node could also affect, a node that is online asks the cloud for the current figures, with a short timeout (~1.5 s).
  - These checks are: the item's stock at that shop; the customer's due, credit limit and wallet; an invoice's due before collecting; returnable quantity before a return; a customer already existing with that mobile.
  - **Online**, a check is as exact as working on the cloud directly. **Offline, or on timeout**, the same check uses the local copy, and any clash shows on Conflicts.
  - B uses this only across shops; setup A never does.
- **A is B with sync switched off.** One hub per shop, and every counter shares its database. Inside the shop nothing needs merging; the cross-node rules below only matter between shops. In A, two shops of one business never meet, so each A hub is effectively its own business.
- **C is the fully distributed case**, and the rules below exist for it. B is C with one node per shop, so B never hits the "two PCs in one shop" cases.
- **Mixing:** a business may run B in one shop and C in another. The rules are the same per node.
- **Changing setup** requires every node to be fully synced first:
  - Cloud → B / C: register the hubs or PCs; each pulls a snapshot.
  - A → B: the hub pushes its whole history to the cloud as the first sync. Its bills keep their numbers and its series code.
  - B → C: register the extra PCs; each gets its own series.
  - C → B: pick one PC per shop as the hub. The other PCs push everything, then become plain LAN screens, and their series are closed.
  - Anything → A: allowed only for a single shop, and the cloud copy then stops updating.
- **The setting and its enforcement:**
  - The setup is stored as `businesses.settings.setup` (`cloud | offline_hub | hub_sync | per_pc`), plus a `sync_nodes` row per node with its role (`hub | pc | cloud`) and location.
  - Which setups a company may use comes from its plan's "Setups allowed". **Super admin › business › Plan › Setup** adds or removes setups for one company (stored as the difference in `subscriptions.module_overrides.setupsAdd / setupsRemove`, like modules). Activation, licences and cloud sync use that list (`allowedSetups`, `services/licensing.ts`).
  - **What a company runs is not chosen, it follows from its PCs** (`lib/platform/running-setup.ts` `runningSetup`): no PC synced in the last 30 days → Cloud; syncing PCs that are shop PCs (hubs) → B; any syncing PC that isn't a hub → C; an offline-only business → A. `devices.sync_at` is set on every sync call (any app version); at the end of each run a PC reports `sync_pending` (bills not yet sent) and `is_hub` (shared on the Wi-Fi) through `/api/sync/pull` `{ report }`. The super admin box and Settings › Business › Setup both show it; `businesses.settings.setup` is only the PC's own A marker.
  - **Taking cloud sync away** (unticking B and C) is refused while a syncing PC hasn't reported "nothing waiting" after its last sync (`sendState`), and taking every desktop setup away while PCs are registered is refused too; the super admin can confirm after checking the PCs by hand (older apps never report).
  - **PCs follow by themselves:** the licence (checked with us at start and every hour while online, docs/39 §12) carries the company's setups. When cloud sync is switched on or off the PC asks once to restart (Restart now / Later) so sync starts — downloading the business — or stops.
  - **A PC never starts a separate business for a company on the website:** the licence says `cloud: true` (the business isn't offline-only); then `/setup` shows "ask us to allow cloud sync" instead of the new-business form. Older licences keep the old behaviour.
  - **B → A:** use Super admin › business › Plan › Setup › **Move to offline** (docs/40), not the tick boxes: it shows what is not ready, closes the website first and checks both directions. The "sent everything" check above does not cover what the PC still has to *receive*. **Back again:** the same page shows **Go back online** for a company moved this way (docs/40 §12).
  - **Still by hand:** A → B (a PC that started offline has its own data; sync refuses it — we load its backup into the cloud).
  - **C → B and D → B, as the first step of going offline:** the same Move to offline page makes one PC the shop PC and the others its counters (docs/40 §13). To stay online as B, stop there: untick the old setup once every PC has changed.
  - In A and B, a second data-holding PC can't be registered for a shop that already has a hub.
  - In B, the cloud refuses stock-moving bills for a hub's shop while that hub is online and reachable; the web bills normally when the hub is unreachable.

### 1. Who talks to whom

```
                ┌──────────── Cloud (Supabase Postgres + web app) = node "W" ────────────┐
                │ owner / accountant on the web · all data · change log · FIFO replay      │
                └───────▲─────────────────▲────────────────────────▲──────────────────────┘
          push / pull   │                 │                        │   (internet)
                ┌───────┴──────┐   ┌──────┴───────┐         ┌──────┴───────┐
                │ PC S1 (own DB)│◀─▶│ PC S2 (own DB)│         │ PC S3 (own DB)│
                │ Shop 1 counter│LAN│ Shop 1 counter│         │ Shop 2 counter│
                └──▲───────────┘B3e└──────────────┘         └──────────────┘
                   │ LAN
            kitchen tablet / waiter phone (browser → a PC's server; no DB of their own)
```

- **Every desktop PC is a node** with a full copy of the business's data. It keeps billing with no internet and no LAN.
- **The cloud is a node too** (`W`). Bills made on the web are ordinary facts owned by `W`.
- **Tablets and phones** can't run a database. They open a PC's address on the shop Wi-Fi (or the cloud when online) and use that PC's data.
- **Sync** runs through the cloud in B3c. B3e adds **PC ↔ PC over the LAN**, so the counters in a shop still see each other's bills (and the kitchen sees every counter's orders) when only the internet is down.
  - The protocol is the same, because every change carries its origin and sequence number (section 5). Changes can therefore travel by any route and still be applied exactly once.

### 2. What kind of data, what rule

| Data | Examples | Rule |
|---|---|---|
| **Transactions** ("facts") | bills, credit notes, purchases, payments + allocations, stock movements, journals, vouchers, expenses, registers, kitchen tickets | **Single owner.** Each is created on one node and stamped `origin_node`. Only the owner edits or cancels it; other nodes get copies. A bill travels as one aggregate (header + lines + allocations) with a `version`, and the owner's newest version replaces the old one. To change a bill from another PC, see the lease in section 6. |
| **Derived state** | `stock_levels`, `stock_layers` / FIFO, `paid_total`, `payment_status`, balances, wallet, credit used | **Never synced.** Each node rebuilds it from its facts. Stock quantity is a plain sum of movements, so it always merges. FIFO cost is rebuilt by the deterministic replay in section 4. |
| **Shared master data** | products, variations, prices, contacts, addresses, categories, units | **Anyone edits, merged field by field.** On a clash the latest edit wins per field (by hybrid logical clock); the losing value goes to the **Conflicts** screen with "keep / restore". |
| **Cloud-owned settings** | users, roles, permissions, PINs, business settings, tax rules, number-series setup, books lock | **Edited online only**, then pushed down. Read-only on a PC while it is offline. |

### 3. Bill numbers
- Each PC gets a **node code** when registered (`S1`, `S2`, …), and with it its own series for every document type: `INV-26-S1-0001`, `CN-26-S1-0001`, `PUR-…`, `RV-…` — "26" is the financial year it starts in (2026-27). GST allows several series as long as each is unique and consecutive, and at most **16 characters** (this is 14; room for 5-digit numbers). Every series is gap-free because only that PC uses it.
- The website's series: `INV-26-0001`.
- A PC's series is made the first time it numbers something of that kind (`numbering.ts seriesFor`) — also on a PC that downloaded its business from the cloud (series never sync: they are per machine).
- A number is never changed after the bill is made (it is printed and given to the customer), so numbers can't be "made uniform" after a sync; the node code is what keeps two machines apart.
- Series made before 2026-11-04 keep their format (`INV/26-27/S1/0001` on PCs — 17 characters, one over the GST limit — and `INV-2026-27-0001` on the website) until changed; best done at the start of a financial year.
- A replaced PC gets a new code (`S4`), so a restored backup can never reissue a number.
- Kitchen tokens are per PC per day, with the node code shown on the token where a shop has several billing PCs.

### 4. Stock when several places sell the same shop's stock

**Quantity.**
- On-hand quantity = Σ movements per item and shop. It merges in any order.
- When two places both sell the last unit while apart, the shop goes negative after sync. The item is listed on Conflicts as **oversold** with the bills involved, and is fixed with an adjustment or a purchase.
- While offline, a PC never blocks a sale for "no stock" based on another PC's view: billing on a node allows negative stock for items whose stock is shared.

**Cost (FIFO).**
- Every node costs a sale from its own view straight away. That **provisional cost** is good enough for the bill and the counter.
- Every node, the cloud included, rebuilds a shop's batches with the **same replay**. It takes every movement of that item at that shop and applies them in one fixed order, `(moved_at, hlc, origin_node, seq)`, with the same FIFO rules: explicit batch picks first, expired-batch skip, returns back to their source batch.
- Once all nodes hold the same movements they reach the same layers and the same costs. Each replay touches only the (item, shop) pairs that changed, from the earliest new movement onwards.
- The movement's quantity, item and document never change. Only `unit_cost` and the layer links are rewritten by the replay.
  - The append-only ledger guard (`drizzle/0013`) gets one exception: `unit_cost` may change inside a replay (a transaction flag, `app.fifo_replay`). Nothing else may.
- **Locked books freeze costs.** The replay starts from a saved batch snapshot taken at `books_locked_until`. A movement that arrives late, dated inside a locked period, is accepted (it did happen), costed at the snapshot, and flagged on Conflicts as "entry in a closed period".
- So the gross profit of recent days can move slightly as late bills arrive. Reports on a PC show "costs final up to the last full sync".

**Transfers.** Sent and received are two facts, each owned by whoever entered it.

### 5. Money across PCs
- **A customer pays on PC S2 for a bill made on S1.**
  - The payment and its allocation are new facts owned by S2. They point at the bill by `uid`, and each node recomputes the bill's paid total.
  - If both places collect the same due while apart, the bill ends up overpaid. The extra becomes the customer's **advance** and the case is flagged as "overpaid". The customer's balance comes from bills and payments, so it is right either way.
- **The same advance spent on two PCs offline.** The customer's balance is still right, and they now owe the difference. The payment's allocations can then exceed its amount: the cloud trims the latest allocation, by clock, to what is left. That trim is a correction fact owned by the cloud. The bill it paid becomes partly due again, and it's flagged.
- **Credit limit, wallet and dues** are checked against what the PC knows. The POS shows "balance as of last sync, hh:mm".
- **Registers are per PC.** The day-close of a register only counts that PC's cash.

### 6. Changing a bill made on another PC (ownership lease)
- **Online:** PC S2 asks the cloud for the bill's **lease**. The cloud checks it holds the owner's latest version, moves ownership to S2 (version + 1) and tells S1. S2 can then edit, return against or cancel it.
- **Offline:** no lease, so only the owner can change it. Other PCs show "Made on S1 — open it there, or go online to take it over".
- **Returns and payments** against a bill don't need the lease: they are new facts.

### 7. The sync protocol
- **`uid` on every synced row** (ULID, unique per business). Each node keeps its own integer ids, and payloads refer to rows, and to the rows they reference, by `uid` only.
- **Change log** (`sync_changes`) on every node. Every service write adds one row in the same transaction: `(origin_node, seq, entity, uid, op, payload, hlc)`.
- **Version vectors.** Each node records the highest `seq` it has applied from each origin. Sync is "send me everything you have that I haven't", so it works cloud ↔ PC and PC ↔ PC (B3e) alike, and a change relayed twice is applied once.
- **Push / pull** run in ordered batches, idempotent by `(origin_node, seq)`, every few seconds while online, straight after each bill, and on reconnect.
  - Applying a batch is one transaction: insert or replace the facts, merge master data per field, run the derived rebuild (`refreshPaid`, stock levels, FIFO replay for the touched items), then record the checks (oversold, overpaid, over-allocated, closed period).
- **Auth.** Each PC has a **device token**: issued when an admin registers it online, stored hashed in `sync_nodes`, revocable. LAN peers accept only peers of the same business, using the tokens issued by the cloud. A PC never holds the cloud's database password or service key.
- **Versions.** Every batch carries the app/schema version. An outdated node is told to update (auto-update, B1) before its changes are accepted.

### 7a. Connecting a PC to the cloud (first run)
- **Domain, not database.** The desktop app talks only to the web app's own domain (`app.json → appUrl`, e.g. `https://erp.quikpair.com`), over HTTPS on port 443.
  - The sync endpoints are `/api/sync/register`, `/push`, `/pull`, `/check` and `/events`. The hosted app serves them and runs the same services and validations against Supabase.
  - A PC never connects to Supabase's database and never holds its password or service key.
  - Only outgoing HTTPS is needed: no port forwarding, no static IP, and it works on a mobile hotspot.
- **First-run wizard:**
  1. Choose **"Start an offline business on this PC" (A)** or **"Connect to my cloud business" (B / C)**.
  2. To connect, the server address is pre-filled from the build and can be changed for another domain. Sign in with an admin's email + password.
  3. Pick the shop (location) this PC belongs to and its role, **hub** or **PC**. The cloud refuses a second hub for a shop in setup B.
  4. The cloud creates the `sync_nodes` row and returns a **device token**, a node code (`S1`) and that node's bill series. The token is stored with the OS keychain (Electron `safeStorage`: Windows DPAPI / macOS Keychain), never in a plain file.
  5. **First download**, with a progress bar: settings, users, products, prices, customers / suppliers with opening balances, open bills, and the current financial year's documents and stock movements. FIFO is replayed locally, then the PC is ready.
- **After that:** sync is automatic. The cloud's "changed" ping triggers an immediate pull, with a pull every 5 s as a fallback.
- **Settings › Devices** on the web lists every PC: shop, role, last sync, changes waiting, app version. It also has **Revoke**: the token dies, and the PC stops syncing until it is re-registered.
- **Hub mode:** the hub shows its LAN address and a QR code (`http://192.168.1.20:3017`) for tablets and other screens to open.

### 7b. As built (B3a–B3c, 2026-10-16)
The design above, simplified where the simple form is as safe:
- **Global ids and the change log are in the database itself** (`drizzle/custom/0004_sync.sql`): every synced table has `uid uuid` and `origin_node` (S1, S2… = a PC's licence series, W = the website, L = a PC not activated yet), and one generic trigger logs every insert / update / delete in `sync_changes` — so none of the services had to change. Tables that never sync are listed in `LOCAL_TABLES` (`src/lib/sync/node.ts`; platform rows, permissions, jobs, number series, print queues, `stock_levels`); a test fails if a new table is in neither list.
- **State, not operations.** A change carries the row as it is now. Integer ids never leave a database: every reference (foreign keys, plus the id-like columns without one — `EXTRA_REFS` in `src/lib/sync/meta.ts`, the links described under "Links without a foreign key" below, and the id inside ledger keys such as `contact:12:c`) travels as the referenced row's uid and becomes the receiver's own id on arrival. Applying is an upsert by uid, parents first; a row whose parent hasn't arrived waits in `sync_inbox`; a row that breaks a rule (same mobile on two PCs offline…) goes to `sync_conflicts`. **A change that can't be saved because the database can't save anything right now** (full or read-only, out of memory or connections, a timeout, a dropped connection — `src/lib/sync/transient.ts`, 2026-12-09) is never put in `sync_conflicts`: the whole batch is rolled back and fails with "…Nothing is lost — it will try again", so the sender's cursor stays put and the batch is sent again on the next run (both ways: a PC's upload and its pull). Tests: `tests/sync-transient.test.ts`. Everything stays inside one business: rows outside it are never read, and a received row can't point at, or overwrite, another business's rows.
- **Cursors are transaction ids, not times.** A reader only takes changes of transactions that have all finished, so a long transaction can never be skipped. (The horizon is server-wide, so a long write elsewhere on the same server only delays sync.)
- **Endpoints:** `/api/sync/pull` (full copy page by page, then changes) and `/api/sync/push`, authenticated by the PC's device token from activation (docs/19). The website records each pushed change as coming from that PC, so it is never echoed back. A blocked PC gets nothing; a PC whose plan has ended may still download, not upload. Needs a plan that includes setup B or C, and a business with a cloud database.
- **On the PC:** the shell holds the token and calls the local server's `/api/sync/run` every minute; the first start downloads the business before the app opens (an empty synced PC never offers to create a business of its own). Progress is kept in `sync_meta`, so a run cut short simply continues.
- **Derived numbers are rebuilt, never copied:** stock on hand = Σ movements for the touched items, a bill's paid total from its allocations (`src/lib/sync/derived.ts`). Stock batches travel as rows; a mismatch shows up in the nightly stock check.
- **Signing in on a synced PC:** a website user's first password sign-in on a PC is checked by the website (`/api/sync/login`) — only for a registered PC (its device token, handed to the app server by the shell at start and with each sync run) and only for its own business's logins; any other account answers "wrong". The PC then keeps its own hash of that password (`users.password_hash` never syncs), so later sign-ins work offline. A password changed on the website reaches a PC only when that user signs in there with the new one while online.
- **A bill belongs to the node that made it** (sale, return, expense): a database trigger refuses any other node's change except the money fields, and the app says "This bill was made on PC S1 — change it on that PC".

- **Trimming the change log (2026-12-06, `src/lib/sync/prune.ts`, the nightly `db_housekeep` job):** `sync_changes` is only a to-send list, so a change every reader has read past goes. On the website the readers are the PCs, at their cursors in `sync_peers` (written at each pull, and at the start of a first download so a long first copy holds the log from its start). A PC not heard from for 30 days stops holding the log back; if it returns, its pull answers `behind` ("missed changes — ask us to set this PC up again"), never silently skips, and its own bills still upload. On a PC the reader is its own upload (`sync.state`.push); nothing goes before its first upload. The last 7 days always stay (the ping and Settings › Sync read them). Resolved `sync_conflicts` older than 90 days go too.
- **Links without a foreign key (2026-12-29, `src/lib/sync/links.ts`):** some columns hold another row's id with no foreign key to say so: a photo's repair job (`attachments.entity_id`, by `entity`), a payment's job or rental (`payments.ref_id`), a reopened job, a renewed staff paper… (`TYPED_REFS` in `src/lib/sync/meta.ts`: one or several target tables per column). Others sit inside json: where a stock transfer goes (`documents.meta.toLocationId`), a scale's categories, the shops in a payroll rule, some of `businesses.settings` (`JSON_REFS`). Before this the raw id travelled, and pointed at nothing or at another record on the other side.
  - **On the wire** the uid goes *beside* the raw value (`entity_uid`; `meta_uids: { "receipts/0/by": … }`), so an older version ignores it and works as before.
  - **No uid** (an older sender, or a target that was deleted): the raw id is never used. A new row gets no link, a row already here keeps its own. Where the link can't be empty (`attachments.entity_id`, a key in json) it is a **negative number**, which points at nothing.
  - **Target not here yet:** a link the row can't do without waits in `sync_inbox` with its row, like any parent. Any other lands empty, is kept in `sync_links`, and is filled in when the target arrives. This also covers optional foreign keys: a return copied before its bill used to lose the bill for good (about half of them in a first download).
  - **Adding a column:** a synced `*_id` / `*_by` column without a foreign key goes in `TYPED_REFS`, ids inside a json column in `JSON_REFS`. `tests/sync-links.test.ts` fails for a column, a json column or a kind of photo that is in no list.
  - **Rows from before** hold the raw ids of the node that made them, so only that node can say what they mean. After a PC updates, its next runs send the website the links of its own rows (`links` on `/api/sync/push`, page by page, after its bills), and the website corrects a place that is empty, names no record of the business, or still holds the very id the PC has. Then the PC takes the website's links the same way (REFRESH 8, `refresh: "links"`). The website notes the PC as done (`links.ok.<business>` in `sync_meta`) and only then passes that PC's rows on with uids, so other PCs get them right too; until then their links go without. A PC that has gone missing from the list (its business moved to a new database) sends them again.
  - **What stays as it was:** old Activity lines (new ones are right); rows of a PC that never updates again, and rows refused at the time (Settings › Conflicts still lists them). In a business with its own database the ids of the website and a PC overlap, so where both sides changed one record's json (who received a transfer), an old value can name another real record; the side that made the record decides.
  - **Order of release:** the website first, then the desktop app. A PC that updates first keeps syncing and does this once the website knows it.

**Not yet:** an automatic ownership lease (today a person takes a bill over, §7g); overpay checks; files and images; LAN sync (B3e); moving a business that started offline (A) onto the website — for now we load its backup into the business's cloud database.

### 7c. Near-instant sync (2026-10-19)
- **PC → website within ~3 s:** the shell asks the local server every 3 s whether this PC logged anything not yet sent
  (`/api/sync/pending` — a local query, no internet call) and syncs as soon as it has. Saves from LAN tablets on a hub
  count too.
- **Website → PC within ~1 s:** after a website save that changed data, and after a PC's upload, the website sends a
  data-free "changed" ping on a Supabase Realtime broadcast topic signed per company (`src/lib/sync/notify.ts`; only
  when the company has a PC seen in the last 15 minutes). The shell listens (`desktop/src/realtime.ts`, plain
  WebSocket, Phoenix protocol) and pulls at once through its device token. The pull answer tells the shell the topic.
- **Safety net:** a full run every 5 minutes while the ping channel is up, every minute while it is down — far fewer
  website calls than the old once-a-minute polling.

### 7d. Counters on the website that fall back to the shop PC (2026-11-04)
For a shop whose counters use **Open the website** in the desktop app, with one shop PC running the business locally
(hub, setup B) — the counters stay on the website while it answers, and use the shop PC while it doesn't.
- **The company setting:** Settings › Business › **Shop PC for offline** (`settings.business`): a switch plus up to 5
  addresses (name, IP or PC name, port — 3017 by default), saved in `businesses.settings.offline_hosts`
  (`src/lib/offline-hosts.ts`, `saveOfflineHosts`). On the shop PC itself the card offers **Use this PC (ip:port)**.
  **Check** (desktop app only — a browser on the website can't reach a shop PC) calls the shop PC's `/api/health`
  from this PC and says what is wrong: nothing listening on the port, no answer, wrong business, not the app.
- **Filling it in without typing** (desktop app): on the shop PC, **Use this PC** fills its own Wi-Fi address (private
  addresses only, 192.168.x first; shown while Share on shop Wi-Fi is on). On any counter, **Find shop PC on this
  Wi-Fi** tries every address of the counter's own network (the /24 around it) on the hub ports, keeps the ones whose
  `/api/health` holds this business, and fills name (the PC's name), address and port (`desktop/src/lan-scan.ts`,
  about 2.5 s for 254 addresses × 3 ports).
- **The port:** 3017, with 3018 and 3019 as spares (`HUB_PORTS`). All three are below 49152, the range Windows and
  macOS hand out on their own, and no Windows or macOS service uses them. Still, no port is free on every machine:
  another program can hold one, and Windows reserves blocks of ports for Hyper-V / WSL / Docker (`netsh int ipv4 show
  excludedportrange protocol=tcp`), sometimes in the 3000s. So the shop PC checks before it starts. If its port is
  taken, it moves to the next free spare, saves it, and says so. Counters always look on all three.
- **Handing it to the counters:** every page of the website, inside the desktop app, passes the list to the shell
  (`DesktopHosts` → `window.desktop.rememberHosts`, accepted only from the website's own origin), which keeps it in
  `config.json`, so it is known after the internet is gone. A counter therefore picks up a change the next time it
  opens the website.
- **The switch** (`desktop/src/fallback.ts`): every 5 s the counter asks the website for a static file. After two
  misses, or a page that fails to load, it checks the shop PCs in order; if none of the saved addresses answers (the
  router gave the shop PC a new one), it searches the Wi-Fi as **Find** does, at most every 30 s. It opens the first one that answers and
  holds the same business on the same page (`/pos` stays `/pos`); the shop PC's `/api/health` returns the business's
  global id, so a PC of another business or one never connected to the website is refused. A blue note at the bottom says
  "No internet — working on the shop PC …". If no shop PC answers, the offline screen says so and both are retried.
- **Back to the website:** once the website answers twice in a row and nobody has touched the counter for 15 s (so a
  bill being typed is never cut off), it goes back to the website on the same page. File menu: status, **Switch to
  the shop PC now**, **Back to the website now**.
- **Data:** the counter copies nothing. On the shop PC, bills are saved in its database and synced up by the shop PC
  (§7c, ~3 s after the internet returns). On the website, bills are saved in the cloud and reach the shop PC on its
  next pull. Bills from both carry their own node series, so they never clash; the same last unit sold on both shows as
  oversold (§4).
- **Signing in:** the shop PC has its own session: staff sign in there once with **username + PIN** (set online).
- **Scale:** the shop PCs' `http://` addresses are treated as secure (`unsafely-treat-insecure-origin-as-secure`), so
  Web Serial works there. This is read at start: an address added later takes effect after the app restarts.
- **Limits:** only the desktop and Android apps switch. A plain browser on the website can't (an https page can't
  open an http address on the Wi-Fi), so a browser should open the shop PC's address directly. Closing the shop PC's app
  window still stops it for every counter.

### 7e. One shop PC per Wi-Fi, the rest counters (2026-11-04)
- **Welcome screen** (first start, File › Change setup) has three choices — **This is the shop PC** (local, shared on
  Wi-Fi), **A counter of the shop PC**, **Open the website** — and looks for shop PCs on the Wi-Fi as it opens. When it
  finds one it asks "A shop PC is already running on this Wi-Fi: X — use this PC as a counter of it?" and warns on the
  shop PC choice that one is usually enough. An address can be typed too.
- **Counter of the shop PC** (`config.mode = "client"`, `config.shopPc` with the PC's business id): the shop PC's pages
  in the window — no database, no activation on the counter (like a tablet). Shop PC off → the offline screen; asked
  again every 5 s and looked for by business on the Wi-Fi every 30 s, followed to a new address (`retryShopPc`).
- **Finding shop PCs:** a shop PC that shares on Wi-Fi answers a UDP broadcast (`answerDiscovery`, UDP 3017,
  "BILLING-ORDERS?" → `{app, port, pc}`); `findHosts` combines it with the /24 port scan and checks every answer on
  `/api/health` (which now also gives the business id to the asker). Tablets use the same question (docs/23).
- **Two shop PCs of one business on the Wi-Fi:** 20 s after a shop PC starts sharing, it looks for another one holding
  the same business; if found it asks once: **Make this PC a counter of it** (its own data stays, File › Change setup
  goes back) or **Keep this PC as a shop PC too** (`config.secondHostSeen`).
- **Which PC is the shop PC** is chosen on the PCs themselves (welcome / Change setup) and, for counters and tablets on
  the website, by the admin in Settings › Business › Shop PC for offline (§7d).

### 7f. Conflicts and merging (B3d, 2026-11-04)
What two nodes make while apart is checked on arrival, and anything that needs a person lands on **Settings › Conflicts** (`/settings/conflicts`, permission `settings.conflicts`, on every node; Settings › Business › Cloud sync links to it).
- **Same name = the same thing, for small lists.** A category, brand, unit, tax category / component, price group, customer group, ledger, payment method, kitchen station / cancel reason, adjustment reason, role, recipe, attribute set or custom field that arrives with the name (or code) of one already here is **taken as that one**: its uid becomes an alias of the local row (`sync_aliases`, local to each node), so the products and bills that point at it land on the local row, and its later edits update that row. Listed on Conflicts as "taken as the same" for 30 days, nothing to do. The map of unique indexes → what to do is `src/lib/sync/clash.ts`.
- **Repair prices** (0110): brands, models and charges of the same name, or the same line of a ready-made device list, are one. A price set on both nodes: the latest wins, without a note. A ready-made row nobody edited never replaces an edited one, so a PC that updates or adds the list late can't undo a rename or a removal (`READY_MADE` in `lib/sync/engine.ts`). A PC on an older version has no tables for them; after its update it downloads the list once, page by page (`REFRESH` 4). Issues and their default charges (0111) follow the same rules: one issue added on both nodes keeps the settings changed last, and an updated PC downloads them once (`REFRESH` 5).
- **Repair print layouts** (0112): a PC updated to this version downloads the layouts, their old versions and the choices once (REFRESH 6). Which layout a branch prints, chosen on both nodes: the latest wins, without a note.
- **Another company's job number** (0116): a PC updated to this version downloads the numbers of the jobs that have one, once (REFRESH 9).
- **Repair warranty claims** (0121): a PC updated to this version downloads them once (REFRESH 13).
- **Branch payment accounts:** the setup names methods and accounts by id, so those ids are translated on the way (`JSON_REFS`); a PC updated to this version downloads the shops again once (REFRESH 10).
- **QR menu** (0118): a PC updated to this version downloads the menu and the codes on the tables once (REFRESH 11).
- **Transfers with a reason (0120):** a PC updated to this version downloads those vouchers again once (REFRESH 12), for why, where to and whether they were confirmed.
- **Daily money report (0122):** a PC updated to this version downloads the branches' days once (REFRESH 14).
- **SKU / customer code used twice → renamed, then listed.** The arriving product (variation, contact) is saved with `<code>-<node>` (`0001-S1` — the same every time it arrives; if it was given a new code here, that is kept) and listed as **SKU changed** (Done when looked at). The clash is tried once more after the rest of the batch first, so a product merged and removed elsewhere in the same batch doesn't cause a rename.
- **Possible duplicates** are a live look, not stored flags: products with the same name (trimmed, any case) or the same barcode, customers with the same mobile (last 10 digits). **Merge**: pick the one to keep, the others fold into it. **Not duplicates** remembers the group (`businesses.settings.dismissed_duplicates`, synced) until its members change.
  - *Merge products* (`product.merge`, `services/duplicates.ts`): variations pair one-to-one or by name (a variation with no partner refuses the merge — add it first). Stock at each location moves on one **stock adjustment** (`meta.kind = merge`), batch by batch at its cost and lot, through `stock.ts`; stock sold below zero moves as such. Prices, recipes, racks and everything else that names the product are re-pointed (a row that would clash with the kept one's own stays put); the other product is soft-deleted. Bills and stock history keep their lines (the old name still prints on old bills).
  - *Merge customers* (`contact.customer.merge`): bills, payments, addresses, rounds … are re-pointed, ledger keys `contact:<id>…` rewritten, opening balances added up, the other customer soft-deleted — the kept customer's balance and statement are both together. Re-pointing a bill made on another PC is the one change to another node's bill the guard allows (`app.merging`, contact only).
  - Both are ordinary row changes, so they reach every node by sync; an audit-log entry records each.
- **Sold below zero** lists every item whose stock is negative (with History and Adjust links): two counters each sold what they saw, or stock was billed before its purchase was entered.
- **Rows sync couldn't save** (a real rule broken): **Try again** puts the row back in the inbox for the next sync (after fixing what it clashed with), **Keep this** dismisses it and keeps what is here.
- **Bills never need merging:** each PC numbers from its own series (§3), so two bills never share a number.
- **Two edits of one record made apart** are not merged by a rule — a person decides (§7g).

### 7g. A person decides (2026-11-04)
Where no rule can know what is right, nothing is changed silently: the case waits on **Settings › Conflicts › To decide** (`sync_reviews`, a synced table — it shows on every node and is decided once; `services/reviews.ts`).
- **One record edited on two nodes while apart** (a product, price, customer, category, unit, tax, payment method …, and a bill after it was taken over or re-pointed by a merge — `src/lib/sync/review-rules.ts`). The receiver knows how far the sender had read its log — the PC sends nothing for it: it is its own push position; the website keeps each PC's read position (`sync_peers`, set on every pull). A received edit of a record changed here after that, by anyone but the sender, was made apart: **the version here is kept** and every field that differs is listed with both values (references by name). The person keeps each field or takes the other value; every listed field is saved with its chosen value as an ordinary change, so it reaches every node and makes them one again (on a busy server both sides may see the same clash; the review arriving from the other side is applied first, so it is brought up to date rather than doubled). Fields changed on only one side are listed too — sync keeps no common earlier version — so the screen shows both and the person picks. Money others record on a bill (paid total, status) never counts as a difference.
- **A bill made on another PC** (only the PC that made it may change it, §B3c). On the bill, **Cancel invoice** becomes "Ask PC S1 to cancel" (reason and what to do with the money, as for a normal cancel), and **Ask PC S1 to change it** takes a note of what should change. The request shows on every node; on the PC that made the bill someone **Cancels the bill** (the normal cancel runs there, as asked) or makes the change and marks it **Done** — or **Refuses**. The asker can **Withdraw**.
- **Take over** (`sale.take_over`, dangerous): when that PC is lost, broken or off for long, the bill's ownership moves to this node (guard bypass `app.takeover`, owner column only; audit log), open requests close as taken over, and it is edited / cancelled here as usual. If the old PC was still billing offline and changes the bill before it hears of this, that change comes back as an edit to decide — it never overwrites.

### 7h. Shop PC dashboard: health, devices, network (2026-12-05)
On the shop PC (local or setup D, **Share on shop Wi-Fi** on): **Settings › Shop PC** (`/settings/shop-pc`, permission
`settings.shop_pc`, desktop only; also **This PC › Shop PC dashboard…** in the app menu). Mock-up:
`docs/mockups/shop-pc-dashboard.html`. Finding the shop PC is unchanged (§7d–7e: UDP "who's there?", the /24 scan, following a new address).
- **Who a device is.** Each device brings an id + secret: the desktop app as a counter, or a website counter falling back to the
  shop PC, sends `X-Bo-Device` (+ name, app version; `desktop/src/hub-device.ts`, kept encrypted in `hub-device.bin`); the
  Android app puts `BoDevice/<id>.<secret> BoName/<name>` in its user agent (a WebView can't add a header to every request);
  any other browser (TV, phone) gets the `bo_dev` cookie on its first visit (`src/lib/desktop/hub-id.ts`). The app ids
  survive the shop PC moving to a new address; a browser's cookie belongs to the address, so a browser shows up as new then.
- **The gate.** The Next proxy on a sharing shop PC checks every request from another address (`src/lib/desktop/hub-gate.ts`):
  it asks `/api/hub/gate` (job secret; `gateDevice` in `src/lib/desktop/hub.ts`) and keeps each answer 5 s (2 s while
  waiting / off), so a change reaches the device within seconds. The PC itself (loopback or its own address) is never
  checked. The real address comes from `x-bo-peer`, stamped from the socket by the server's entry
  (`scripts/desktop-entry.cjs`, copied to `desktop/server/app/entry.cjs`), which overwrites anything a device sends —
  `x-forwarded-for` can't be trusted (Next only fills it when missing).
- **Devices** (`hub_devices`, local to the shop PC — `LOCAL_TABLES`): a new device is **allowed automatically** (the default,
  so existing shops keep working after the update) or **waits for approval** ("Ask me first"; `sync_meta` `hub.approval`).
  A waiting / turned-off device sees `/hub-device` (code to match, reason, Check again, Change setup / Change connection)
  for any page and a 403 for anything else; turning off also drops its `bo_session` cookie. The right id with the wrong
  secret is refused as a copy. Owner actions (`services/hub.ts`): approve, refuse, turn off (reason), turn back on, rename,
  remove. Turning off a browser only holds while "Ask me first" is on (otherwise clearing its cookies brings it back as new).
- **Health:** CPU, memory, disk free, devices online (seen in 3 min), database size / connections, last backup, the PC's
  and the app's uptime, last bill, cloud sync (last run, waiting, conflicts, **Sync now**); red notes only when action is
  needed (sleep on, disk under 5 GB / 5 %, memory over 92 %, sync failing, conflicts, no backup in 2 days, a second shop PC,
  devices waiting — `hubAlerts`, `src/lib/desktop/hub-checks.ts`). The shell posts `/api/hub/sample` every minute
  (`hub_metrics`, kept 7 days); the chart shows 1 h / 24 h / 7 days. The page refreshes every 10 s.
- **Network:** address + QR, and checks with the fix for each (`networkChecks`): sharing on, the port answering on each
  Wi-Fi address (tried from the app server), firewall (Windows: a rule for the app on Private, **Fix it** adds one with
  Windows' permission prompt; Mac: the application firewall), discovery answering, address from the router (DHCP → reserve
  it, MAC to copy), Windows network type Private / Public, one shop PC on the Wi-Fi, guest Wi-Fi advice. The OS facts come
  from the shell (`desktop/src/hub-probe.ts` → `<userData>/hub-status.json`, 15 s after start, every 5 min and on
  **Check again**) — the app server can't run OS tools.
- **Not done:** bills per device (bills don't record the device), requests per minute, "test from a device" (asking a
  counter to call the shop PC) and per-device speed from the mock-up.

### 7i. Settings › Sync on a PC, and uploads that can't be starved (2026-12-05)

**The bug.** A PC that had to download a lot (a 6,000-product import made on the website, ~12,000 changes) spent each
whole 45-second run downloading, so step 3 (upload) never ran: the website's changes reached the PC, but bills made on
the PC never reached the website. Now download may use at most 60% of a run, upload always sends at least one batch,
and a run that stops with more to do reports `more` and the shell starts the next run straight away instead of waiting
for the timer (`src/lib/sync/client.ts`, `desktop/src/main.ts`).

**The screen** (`/settings/sync`, desktop app only, permission `settings.business`; also *This PC › Sync with the
website…*). Read from the PC's own database, so it works offline (`src/lib/sync/report.ts`):
- **Status**: last run, what it sent and received, its error; *Sync now* asks the shell (`desktop:sync-now`, which holds
  the sync token) to run at once.
- **Waiting to send**: changes made here after the upload cursor, by kind, with the bills among them; and a warning
  when changes are held back by a database transaction on this PC that never finished (`collect()` only sends what is
  older than the oldest open transaction), with when it started.
- **Held back or refused**: rows that came in but wait for a record this PC doesn't have yet (`sync_inbox`, with what
  each waits for — e.g. a bill item waiting for its product's variant), a *Try again now* button, and rows refused
  (`sync_conflicts`). A bill that shows with 0 items on the PC is this case.
- **Sent / Received** per day over the last 7 days.

Also: a variation's profit % is held at ±999.9999 (`src/lib/profit.ts`) — `profit_percent` is numeric(7,4), and an item
bought for 1 and sold for 50 used to fail the whole product import.

### 8. Logging in on a PC
- Online: email + password, as today. The PC keeps a local session after that.
- Offline: **username + PIN**. The PIN is stored only as a hash on the users table. It is set online (B / C) or on the hub (A), and synced. Permissions are the copy the node last synced.
- Setup A has no cloud login at all: email + password is checked by the hub itself (a scrypt hash on the users table).
- Deactivating a user online reaches the PCs at the next sync.

### 8a. Counters that become derived
Several document fields are running totals today, updated in place by whoever acts on them. On a single node that's fine. Across nodes two places would overwrite each other, so from B3a they are **rebuilt from the facts** on every node, never edited in place or synced:

| Field | Rebuilt from |
|---|---|
| `document_lines.quantity_returned` | Σ quantities of final return lines pointing at the line (`source_line_id` by uid) |
| `document_lines.quantity_received` | Σ the purchase's receipt movements per line |
| `documents.paid_total`, `payment_status` | allocations + return credit (`refreshPaid`, as today) |
| `documents.meta.creditApplied` | recomputed per return against its bill's due, oldest return first |
| `documents.meta.walletPaid` | the bill's allocations from advance payments |
| `stock_levels`, `stock_layers`, `stock_layer_allocations`, `movements.unit_cost` | the FIFO replay (section 4) |
| `cash_registers` totals / expected cash | that register's payments (registers are per node) |
| contact balance, wallet, credit used | bills, returns and payments (as today) |

### 8b. Every transaction, case by case

The **owner** is the node that created the record. An action "needs the owner" when it is allowed on the owner, or on a node holding the lease (section 6, online only). Every row below holds in all setups. In A and B, two counters in one shop share a node, so the cross-PC cases only arise between shops or with the web.

| Action | Offline on a node | When the copies meet | If both sides acted |
|---|---|---|---|
| **POS bill / invoice** (+ collect payment) | Bills and takes money; stock may go negative | Bill, lines, payments, allocations and movements inserted everywhere; stock rebuilt | Same last unit sold twice → **oversold** flag |
| **Edit a billed invoice** | Owner only | Owner's new version replaces the old (lines, revisions, allocations) | Not possible: no lease while apart |
| **Cancel an invoice** (refund / advance / apply) | Owner only | Cancel + released money travel with the bill's version | A **return** or **payment** made elsewhere meanwhile → the return's credit / payment becomes the customer's **advance**, flagged "acted on a cancelled bill" |
| **Merge invoices** | Owner of every source (or leases) | The target and the cancelled sources travel together | n/a |
| **Collect a due on a bill** (any node) | Allowed on any node | New payment + allocation; the bill's paid total rebuilt | Collected twice → bill **overpaid**, extra = advance, flagged |
| **Receive dues / Pay supplier** (contact-level, RV/PV) | Any node; allocated oldest-first against the bills it knows | Payment + allocations + voucher inserted | Overlaps with another node's collection → overpaid bills; the over-allocation is trimmed by the cloud (section 5), the money stays as advance, flagged |
| **Sales return** (credit note), any node | Allowed on any node; the returnable qty is checked against the returns it knows | Return inserted; the bill's `quantity_returned` and `paid_total` rebuilt; stock goes back to the source batch via the replay | Same items returned on two nodes → **over-returned** flag listing both notes; the second can be cancelled |
| **Refund on a return** | Any node, capped by the money it knows was received | Refund payment inserted | Refunds above what was received → flagged |
| **Cancel a return** | Owner of the return | Cancel travels with the return's version; derived fields rebuilt | n/a |
| **Money-only credit / debit note** | Any node | Inserted | n/a |
| **Wallet top-up / withdraw / spend advance** | Any node | Inserted | Same advance spent twice → the later allocation is trimmed, the bill becomes partly due, flagged (section 5) |
| **Purchase order / receive / revert receipt** | Owner (receiving moves stock at that shop) | New version + receipt movements; FIFO replayed | n/a |
| **Supplier payment / remove payment** | Pay: any node. Remove: owner of the payment | Inserted / soft-deleted | Same as "collect a due" |
| **Purchase return** (debit note) + refund | Any node; returnable qty checked against what it knows | Inserted; `quantity_returned` rebuilt; stock out of the source batches via replay | Over-returned → flagged |
| **Expense, salary posting, staff advance** | Any node | Inserted | n/a |
| **Money voucher, transfer, journal** | Create: any node. Cancel: owner | Inserted / new version | n/a |
| **Stock adjustment, opening stock, production** | Any node, for a shop it may access | Movements inserted; FIFO replayed | Negative stock → oversold flag |
| **Stock transfer** send / receive | Send: any node at the source shop; receive: any node at the destination | Two facts, each owner's own | n/a |
| **Cash register** open / close | That node's own registers only | Inserted; the close variance posts as today | n/a |
| **Sales order / kitchen ticket / KDS** | On the node where it was taken; its kitchen screens are that node's LAN screens | Copied for reports | Per-PC (C): another counter's orders reach this kitchen after a sync (cloud or LAN, B3e) |
| **Lanes / trips / stop collections** | The node that started the trip | Inserted | n/a |
| **Products, prices, contacts** | Any node | Merged per field (latest wins) | Shown on Conflicts; duplicate customers → **Merge** |
| **Users, roles, PINs, settings, tax rules, number series** | A: the hub. B / C: online only | Pushed down | n/a (single writer) |
| **Lock books** | A: the hub. B / C: cloud | Pushed down; enforced on every node | A late fact dated in the closed period → accepted, costed at the snapshot, flagged |

Every flag lands on **Conflicts**: a per-business list with the records involved and a one-click fix where there is one (cancel note, merge contacts, adjust stock). The flags are themselves facts owned by the cloud (or the hub in A), so they show the same on every node.

### 9. What can go wrong, and the answer
| Situation | What happens |
|---|---|
| Internet down for days | Each PC keeps billing (and, with B3e, syncs with the other PCs on the LAN). On reconnect it pushes, oldest first. |
| Last unit sold on two PCs | Stock goes negative after sync; the item is listed as **oversold** with both bills. |
| Same price edited in two places | The first version to arrive stays; both wait on Conflicts to pick (§7g). |
| Same new customer created on two PCs | Two contacts with one mobile are flagged with **Merge**. Merging re-points their bills and payments, and balances follow (§7f). |
| Same new product / category on two PCs | A category (unit, brand …) of the same name is taken as one; two products with one name show as duplicates to **Merge**, a SKU used twice is saved as `SKU-S1` and listed (§7f). |
| Cancel a bill made on another PC while offline | Not allowed directly: ask that PC (it approves on Conflicts), or take the bill over if that PC is gone (§7g). |
| Same product / customer edited on two PCs | The version that arrived first stays; both values of each differing field wait on Conflicts for a person to pick (§7g). |
| PC breaks | Install the app on a new PC and register it as a replacement. It pulls everything from the cloud (and LAN peers) and gets a new code / series; anything unsynced comes from its daily backup. |
| PC clock wrong | Ordering uses hybrid logical clocks. A PC warns when its clock is far from the cloud's or its peers'. |
| Books locked online | The lock syncs down; PCs refuse changes in the closed period, and late arrivals are flagged. |

### 10. Checks before it ships
- Three PCs plus the web, billing offline for a day, including the same item and the same customer, then reconnected in different orders. `tests/sync.test.ts` drives this on local databases. Afterwards, on every node:
  - no duplicate bill numbers;
  - every bill exists once;
  - identical stock quantity and FIFO cost per item and shop;
  - trial balance equal everywhere;
  - customer statements equal;
  - oversold / overpaid flagged as expected.
- Kill the connection mid-push and retry: nothing is duplicated.
- Relay the same changes through two routes (cloud and LAN): each is applied once.
