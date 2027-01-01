# 39 — More than one company on one PC (plan, 2026-12-08)

Mock-up: [mockups/desktop-companies.html](mockups/desktop-companies.html).

## 1. Why

Today one desktop install = **one company**. The first start activates a licence for one business, makes one local
database, and from then on the app always opens that company. *File › Change setup* only changes **how** this PC
works (shop PC / counter / website) — when it comes back to "shop PC" it opens the same company's data again.

Uninstalling does not help either: the Windows uninstaller keeps the app-data folder (database, licence, backups,
secrets), so a reinstall opens the old company again. The only way out today is to uninstall **and** delete that folder
by hand — and the old company's data is lost unless someone backed it up first.

Shops and accountants need:

- one PC that works for **two or more companies** (an owner with two shops, a sister company, a trading + a service
  company), each with its **own data, kept apart**;
- **switch** between them without losing anything;
- **add** a company by entering **its** activation key (or signing in, or the offline code);
- **remove** a company from the PC cleanly when it no longer uses it (with a backup first).

The standard way desktop accounting apps do it (Tally "companies", QuickBooks company files): a list of companies on
the PC, one open at a time, open / add / remove from a **Companies** screen.

## 2. What it is

- **A company on this PC** = its own **database**, its own **licence** (activation), its own **secrets**, its own
  **backups** and its own **settings** (setup, Wi-Fi sharing, backup folder, offline hosts…). Nothing is shared between
  two companies except the app itself, the PostgreSQL program and the printers.
- **One company is open at a time.** Switching closes the open one (safely, as on quit) and opens the other. Two at
  once would need two app servers, two hubs on the Wi-Fi and double the memory — not worth it on a shop PC.
- Each company keeps **its own users and sign-in**. Switching lands on that company's sign-in page; a cashier of one
  company can't see the other.
- **Identified by its licence**: the business's global id and name from the activation (docs/19 §5). Adding the same
  company twice opens the existing one instead.

## 3. Where things live

```
<app data>/
  companies.json            list of companies: id, business global id, name, country, setup, added, last opened
  pgdata/                   one PostgreSQL for all companies (as today)
     database "postgres"    the company this install had before this update (left where it is)
     database "co_<id>"     each company added after
  companies/<id>/
     licence.txt, device.bin, direct.bin   its licence, device token, setup-D login (as today, per company)
     secrets.bin            its appSecret, jobSecret, credKey (ZATCA keys are sealed with it)
     config.json            its setup, Wi-Fi sharing, LAN port, backup folder, offline hosts, shop PC…
     backups/               its backup folder (unless the shop picked another)
     logs/
  config.json               the app's own: printers, last company, "ask at start"
```

- **The first company stays where it is.** An existing install is read as company #1 with its files where they are
  today (`licence.txt`, `secrets.bin`, `pgdata/…/postgres`, `backups/`): nothing is moved or copied on update, so an
  update can't lose data. Only new companies use `companies/<id>/`.
- **One PostgreSQL, one database per company.** Cheaper than one server per company (one port, one process, one set
  of memory). The database password stays the install's own. A company's database is its own: dropping it removes that
  company only.
- **Secrets per company** because `credKey` seals that company's ZATCA device keys and Backups places (docs/38): one
  company can never read another's.

## 4. Screens

**Only in the desktop app, from its own menu bar.** The switching lives in the window's menu (beside File, View,
This PC, Printers, Help) — a new **Company** menu. Nothing is added to the web app's screens, its top bar or
Settings: the website and the tablets never show it.

### 4a. Companies window (Company › Companies…, `Ctrl+Shift+O`, and at start when asked)
A desktop window of its own (`static/companies.html`, like the welcome and activation screens), not a page of the app.
A list: name, country flag, setup (*This PC keeps the data* / *Counter of a shop PC* / *Website* / *Works on the
company's own database*), licence state (*Active until …*, *Renew by …*, *Expired*), last backup, size on disk, last
opened. The open one is marked **Open now**.

- **Open** on another company → §5.
- **+ Add a company** → §4b.
- **⋯ › Remove from this PC…** → §6. **⋯ › Show its backup folder**, **Rename on this PC** (a local label only).
- *When the app starts:* **Open the last company** (default) · **Ask which company**.

### 4b. Add a company
1. **Activate** — the same three ways as the first start (docs/19 §4): sign in with the business account, **activation
   key**, or **offline code** (PC code → support → activation code). The website checks the subscription has a free PC
   slot, as today; this PC's machine id is the same for every company, which is fine — each business has its own slot.
2. **How this PC works for it** — the same choices as the welcome screen: *This PC keeps the data* (A), *Sync with the
   website* (B/C), *Works on the company's own database* (D, if the licence allows), *Counter of a shop PC*.
3. **Start** — new data (first-run setup: business, country, user), or **Restore a backup** (a file today; Google Drive /
   Supabase / S3 after docs/38 DB3).

The company opens when it is ready; the one that was open was closed first (§5). **No backup is made on adding** (since
2026-12-09): the new company gets a database of its own (`co_<id>`) beside the old one and never touches its data, so
there is nothing to protect — the old company's daily / set-time backups go on as usual whenever it is open.

### 4c. The Company menu (menu bar of the desktop window)

```
File  View  Company  This PC  Printers  Help
            ├ ✓ Al Noor Grocery            ← the open one
            ├   Darb Al Ebil Trading       ← one click switches (§5)
            ├   Green Valley Repairs
            ├ ─────────────
            ├ Companies…            Ctrl+Shift+O
            ├ Add a company…
            ├ Remove a company from this PC…
            ├ ─────────────
            └ When the app starts ▸ Open the last company / Ask which company
```

- Shown on every desktop install (also with one company — that's where *Add a company…* is).
- The window title says the open company: *Quikpair — Al Noor Grocery*.
- On a counter (*client* setup) or the website setup the menu is the same: each company keeps its own setup.

## 5. Switching

1. If counters or tablets on the Wi-Fi are using this company (shop PC dashboard, docs/18 §7h): *"3 devices are using
   Al Noor Grocery on the Wi-Fi. They will show 'The shop PC is closed' until it is opened again."* → **Switch anyway**
   / **Cancel**.
2. Unsent work: parked sales stay (they are in the database). Sync queue / ZATCA queue wait and go when the company is
   opened again.
3. **Back up the company being closed — in the background** (since 2026-12-09). When its last backup is over an hour
   old the question offers *Back up Al Noor Grocery (in the background, once Darb Al Ebil is open)*, ticked. Nobody
   waits for it: the other company opens first, then the closed one is copied from the same PostgreSQL (every company's
   database is on this PC's one server; nothing writes to the closed one) into its own backup folder, with its own
   *last backup* time. Its percentage shows in the window (strip, title, taskbar, Company menu — docs/38 §5a);
   *done* goes by itself, *failed — why* stays until closed and blocks nothing. The copy off the PC (docs/38) follows
   when that company is next opened (its app server isn't running before then). When the other company doesn't run a
   database on this PC (website / counter setup) the box reads *Back up … first* and it is done before closing, on the
   **Backing up…** screen, as before.
   - Switching (again), restarting the app server, or closing the app while it runs: it finishes first, on the
     **Backing up…** screen — switching back to that very company waits for it the same way.
   - Adding a company never backs up (§4b).
4. Stop the sync, the hub, the app server; switch database; start the app server with the other company's secrets,
   licence and settings; its licence is checked as at start (an expired one goes to its renew screen, the others are
   untouched).
5. The window opens the other company's sign-in. Takes about 10–20 s; a progress screen says what is happening.

Counters (*client* setup) on other PCs are bound to their shop PC's business (`ShopPc.business`); when the hub now
serves another business they show **"The shop PC has another company open"** with *Wait* and *Choose another
setup* — they never mix data.

## 6. Removing a company from this PC

- **Back up first** (required): to a folder / USB, or to its Backups places (docs/38) — the screen shows the newest
  copy off the PC; with none, *Save a backup to…* is the only way forward.
- Type the company's name to confirm. Removes its database, `companies/<id>/` and its backups folder (unless kept by
  choice: *Keep its backups folder*).
- **Frees its PC slot** at the website (`/api/licence/release` with its device token; offline → done at next online
  start of any company, or the owner frees it in Devices › Remove).
- The open company can't be removed — switch first. The last company can be removed; the app then shows the first-run
  welcome screen. That is the clean replacement for "uninstall and reinstall to change the company".

## 7. Licence and plans

- Each company is activated and paid for on **its own** subscription (one PC slot each). No change to plans.
- Optional for Super admin: a plan feature **"Companies on one PC"** (default unlimited) — no need for now (§10 q1).
- The licence check (docs/19 §6) runs per company; one expired company never blocks another.
- A company's licence names its machine; copying a company's folder to another PC still fails the machine check.

## 8. What changes in the code

| Area | Change |
|---|---|
| `desktop/src/companies.ts` (new) | `companies.json` read/write; `currentCompany()`; paths per company (`licenceFile`, `tokenFile`, `secretsFile`, `configFile`, `backupDir`, `logs`); company #1 = legacy paths |
| `licence.ts`, `secrets.ts`, `config.ts`, `backup.ts` | take the company's folder instead of `app.getPath("userData")`; config split into app-wide (printers, last company, ask at start) and per company |
| `postgres.ts` | `databaseUrl(companyDb)`; `create database co_<id>` on add; `drop database` on remove |
| `main.ts` | `openCompany(id)` = today's `startLocal`/`startDirect`/client/remote for that company; `switchCompany(id)` = `shutdown()` minus quitting, then `openCompany`; the new **Company** menu in `buildMenu()`; window title; IPC for the Companies window |
| Web app | **no change** — no switcher in the app's screens, top bar or Settings |
| `static/companies.html` (new) | §4a list and §4b add (activation reuses `activate.html` steps, setup reuses `welcome.html`) |
| `api/licence/release` (website, new) | frees the device row of a removed company (device token) |
| `lib/desktop/hub-gate.ts` | counters see "another company open" when `business` differs |
| Backups | `pcBusinessId()` is already the database's own business — unchanged |

## 9. Phases

| Phase | What |
|---|---|
| **CO1** ✅ built 2026-12-08 (§11) | `companies.ts` + per-company paths with company #1 on the legacy paths (no data moved); Companies screen; add a company (activation → setup → new data / restore from a file); switch (with backup first and the devices warning); the Company menu in the desktop menu bar. Tests: legacy install reads as company #1 unchanged; add → separate database and secrets; switch keeps both companies' data; licence of one doesn't block the other. |
| **CO2** | Remove a company (backup first, confirm, drop, release the slot online or later); "ask at start"; counters' "another company open" screen. |
| CO3 (later) | Restore a company from Google Drive / Supabase / S3 (with docs/38 DB3); optional plan limit. |

## 10. Open questions

1. Limit how many companies one PC may hold (a plan feature), or no limit? Proposed: no limit for now — each one needs
   its own paid activation anyway.
2. At start: open the **last** company (proposed default) or **always ask**? Both offered; the question is the default.
3. Should switching ask for a **PIN / password** (the PC is shared by two businesses' staff)? Proposed: no — each
   company has its own sign-in, so switching only shows the other company's sign-in page.
4. Removing: free the PC slot automatically (proposed) or leave it to the owner in Devices?

## 11. As built — CO1 (2026-12-08)

- **List of companies**: `desktop/src/companies-core.ts` (no Electron; tested) and `companies.ts` — `companies.json` in
  the app-data folder: id (`c1`, `c2`…), name, licence business id, last opened, which is open, "ask at start", and the
  PC's printers. An install from before reads as **c1 (legacy)**: its files and its `postgres` database stay where they
  are. A new company gets `companies/<id>/` and the database `co_<id>` (made by `boot.cjs createdb`, only
  `co_c<digits>`).
- **Per company** (`dataDir()`): `licence.txt`, `device.bin`, `direct.bin` (licence.ts), `secrets.bin` (appSecret,
  jobSecret, credKey — the PostgreSQL password stays the install's, secrets.ts), `config.json` (setup, Wi-Fi sharing,
  backup folder, offline hosts, shop PC…), `backups/`, `print-agent.key`, `hub-status.json`, and the app server's
  `DESKTOP_DATA_DIR` (its files, licence clock). **App-wide**: `companies.json`, `pgdata/`, `logs/`, `hub-device.bin`
  (this PC's device id), the printers.
- **Company menu** in the desktop window's menu bar: the companies with a tick on the open one (one click switches),
  *Companies…* (`Ctrl+Shift+O`), *Add a company…*, *When the app starts ▸ Open the last company / Ask which company*.
  Nothing in the web app. The window title names the open company.
- **Companies window** (`static/companies.html`): the list with *Open*, *Rename* (a label on this PC), *+ Add a
  company*, the start choice; with `?start=1` it is the **Which company?** screen at start.
- **Switching** (`main.ts switchCompany`): asks first while a company runs here (warns about counters on the Wi-Fi when
  shared; *Back up …* ticked when the last backup is over an hour old), stops the app server and PostgreSQL, opens the
  other company through the normal start (its licence check, sync, hub, backups), then backs the closed one up in the
  background (`backupClosedCompany`; before closing only when the other one has no database here — §5). A company that
  was added and never set up is forgotten when you switch away from it.
- **Adding**: a new empty company opens on the welcome screen → activation (its key / sign-in / offline code) → setup,
  as on a first start. When the activation turns out to be a business already on this PC, that company opens instead and
  the new copy is forgotten.
- **Tests**: `tests/desktop-companies.test.ts` (legacy install = company #1 unmoved, new folder + database name, list
  kept, folder never reused, same business found, broken list, `createdb` once and only for company names).
- **Not yet (CO2)**: remove a company from this PC (backup first, release the PC slot); counters' "another company
  open" screen (today they show the shop PC as unreachable / refused); a company switched to on a *counter* setup needs
  one app restart for the scale and camera on the shop PC's plain-http address (Chromium reads that list at start).

- **Checked in the app (2026-12-08)**, with a separate test profile (`DESKTOP_PROFILE=cotest`): set up company #1 →
  *Company › Add a company…* → welcome → set up company #2 (its own database `co_c2` next to `postgres`, its own
  `companies/c2/` folder) → switched back and forth from the Company menu and from the Companies window (backup of the
  company being closed when due, then sign-in: each company has its own users) → each opened with its own data →
  *Ask which company* showed the **Which company?** screen at start. Without a licence (development) a company keeps
  the name "This PC's company" / "New company" until renamed; an activated PC takes the business's name from the licence.

## 12. Every company verified by us and kept in step with Super admin (plan, owner 2026-12-08)

**Owner's rules.** A company can't be added on a PC by itself: we create it in **Super admin** first (details, plan,
setup, validity), and the PC needs the internet **once** to be verified and to fetch it. The app checks the company
with our server **at every start** and **every hour** while online. A **Company › Sync company details** menu item
fetches changes straight away. Whatever we change in Super admin (company details, plan, modules, validity, setup —
even fully local → online, or the database) reaches the PC.

### 12.1 What already does this (docs/19, docs/18 §0, docs/24)
| Rule | Today |
|---|---|
| No company without us | ✅ A data-holding PC must be **activated** (sign-in, activation key, or our offline code). The business, plan and PC slot must exist in Super admin. |
| Validity | ✅ The signed licence carries plan, modules, setups, status and dates. The PC checks it **offline** at start and every hour. Expired / suspended / blocked → read-only. |
| Check with our server | ⚠️ At start and **every 6 h** (renewal), when the website can be reached. |
| Changes reach the PC | ✅ plan, modules, users / shops limits, validity, block (next renewal); ✅ cloud sync on / off (asks to restart); ✅ setup D's database login (restarts). |
| Data from us at first start | ✅ **Cloud companies (B / C)**: the first sync downloads the business; the PC never makes its own. ❌ **Offline-only companies (A)**: the PC's setup form makes the business from what is typed there. |
| Fully local → online (A → B) | ❌ By hand today: we load the PC's backup into the cloud. |

### 12.2 What is new
- **V1 — check every hour, and Sync now** (desktop + one website route)
  - The online check runs at every start and **every hour** while online (instead of 6 h). It is quiet; failures
    count only as offline.
  - **Company › Sync company details** (also on the Companies window): checks with us now and applies what changed.
    Then it says what it found: *"Alpha Traders — Shop Pro, valid until 31 Mar 2027, setup A. Changed: plan,
    modules."*, or *"No internet — last checked 2 h ago"*.
  - The Companies window shows each company's state: valid / renews soon / read-only, and when it was last checked.
  - Website: `POST /api/licence/check` (device token) returns the licence **and** the company's **details version**,
    so an unchanged company costs one small request.
- **V2 — company details come from Super admin** (offline-only companies, setup A)
  - Super admin › business keeps the **registered details**: name, legal name, country, address, phone, tax / VAT /
    GST numbers, shop(s), shop type, currency, first owner login. A **details version** goes up on every change.
  - **First start:** after activation, the PC downloads them (signed with the licence key). The setup form becomes
    **"Confirm and start"**: the details are shown, not typed. The owner sets only their password and PIN on the PC.
  - **Later:** a newer version (hourly check or Sync now) is written into the local company: name, address, tax
    numbers, shops, modules. The PC shows *"Company details updated by Quikpair"*.
  - On the PC these fields are read-only, with "Changed in your Quikpair account" (needs the owner's choice, §12.3).
- **V3 — setup changes from Super admin, done by the app**
  - **A → B (fully local → online):** when we tick cloud sync for an offline-only company, the hub **uploads its
    whole history** as its first sync (bills keep their numbers and series). The website then holds the company.
    Today this is done by hand.
  - B / C on and off and setup D's database: already automatic. They also move to the hourly check.
  - Moving the other way (→ A) stays by hand: the cloud copy stops updating.

### 12.3 Decided (owner, 2026-12-08)
1. **The offline code stays** as a fallback that only we can give (Super admin › Offline activation). Otherwise a new
   company goes online once.
2. **Company details are read-only on the PC.** Only Super admin changes them; the PC takes them on the next check or
   Sync.
3. **Without internet** the rule stays as today: normal until the licence's renew-by date, then the grace days, then
   read-only.
4. **V1 first** (mock-up, then code).

### 12.4 Phases
| Phase | What |
|---|---|
| V1 ✅ built 2026-12-08 (§12.5) | Hourly check, Company › Sync company details, state on the Companies window, `/api/licence/check`. |
| V2 | Registered details in Super admin, signed download at activation, "Confirm and start", later updates, read-only fields. |
| V3 | A → B by itself (first sync uploads the history). |
Mock-ups for the Sync result, the Companies window state and "Confirm and start" come before V1 / V2 code.

### 12.5 As built — V1 (2026-12-08)
- **Website:** `POST /api/licence/check` (device token; body `{ appVersion, lid }`) → `checkLicence()` in
  `services/licensing.ts`. It drafts what the PC's licence would say today (`draft()`, split out of `issue()`) and
  signs a new one only when the terms differ from the licence the PC holds (business name, series, plan, setups,
  cloud, modules and limits, status, updates, paid period), or half its renewal period has passed, or the PC sends an
  unknown id. So the hourly check adds no licence rows. It also answers the PC count (`pcs: { used, allowed }`) and
  setup D's database login. The licence now carries `paidUntil` (the end of the paid period).
- **Desktop:**
  - `licence.ts check()`: calls it. A website without the route (404) falls back to the old renewal, so a new app
    works with an older website.
  - `main.ts scheduleChecks()`: runs at every start, then **every hour**. After a failed try it runs again in 5
    minutes, so it catches up soon after the internet is back. It replaces both 6-hour renewals. Their follow-ups are
    kept: the cloud sync on / off restart prompt, and the restart on setup D's new database login.
  - The licence file is read by the app server on every request: plan, modules, limits, read-only and the business
    name apply without a restart. The window title follows a renamed business.
- **Company › Sync company details** (and **↻ Sync now** on the open company in the Companies window): checks now
  and says what it found, in a native dialog:
  - up to date (plan, valid until, setup, PCs used);
  - "Company details updated" with each change (`company-check-core.ts changesBetween`: name, plan, status, setup,
    modules ±, users, shops, valid until);
  - can't reach Quikpair, with *Try again* (worded for valid / grace / read-only);
  - read-only (suspended / ended / PC removed);
  - the website's refusal.
  For a website or counter company it explains that there is nothing to sync on this PC.
- **Companies window:** each company shows plan · valid until (or read-only) and "Checked with Quikpair …", with a
  *Read-only* or *Connect to the internet* badge. Kept in `companies.json` (`standing`, `checkedAt`), so companies
  that aren't open show their last state.
- **Tests:** `tests/desktop-company-check.test.ts`:
  - what changed (in the shop's words) and valid / grace / read-only;
  - on its own control database: no new licence when nothing changed (and no new rows); a new one after a plan,
    modules, payment, suspension or rename in Super admin; quiet again afterwards; an unknown token refused.
- **Checked in the app:** test profile against a stand-in licence server (`DESKTOP_APP_URL`,
  `DESKTOP_LICENCE_PUBLIC_KEY`):
  - activate by key → the check at start;
  - Sync: up to date;
  - plan / modules / users / paid period changed → applied; renamed → the window title follows;
  - suspended → read-only dialog and the app's read-only banner (and a newly allowed module in the menu);
  - no internet → *Try again* → "Status: Suspended → Active";
  - a restart picked up a suspension by itself.

### 12.6 V2 design — company details from Super admin (2026-12-08)
**Which companies:** offline-only companies (setup A, "Offline (PCs)" in Super admin). A cloud company's PCs already
download its data (B / C), and setup D works on its own database: for those, details stay where they are edited
today (the website's Settings › Business).

**What Super admin holds** — the **registered details**:
- on the control record: business name, country, tax label / number 1 and 2;
- in `businesses.settings.registered`: first shop name, address, phone, GST state / state code (India), owner name and
  email, and **`v`**, the details version, raised on every change.
- Today New business already asks for most of these; the shop name and state were thrown away for offline companies.
  They are kept from now on.
- **Super admin › business › Overview › Company details** shows them with **Edit** (a modal). The country can't
  change once a PC has activated: the PC's currency, taxes and bills depend on it. The card also says which version
  each PC holds ("Sent to 2 of 2 PCs").

**How the PC gets them:** inside the signed licence (`company`: the fields above + `v`). So they come at activation, at
every check and on Sync, and a change in Super admin makes the next check sign a new licence (V1). The PC reports the
version it has applied (`detailsV` in the check), so Super admin shows what reached which PC.

**First start — "Confirm and start"** (`/setup` when the licence has `company`):
- The details are shown, not typed: name, country, tax number, shop, address, phone.
- The owner sets only their **sign-in name, password and PIN** on this PC. The email is the registered one.
- The business is created from the licence (with its shop type), and the setup form is gone for these companies. A
  wrong detail: "Ask Quikpair to correct it" — and Sync brings the correction.

**Later changes:** the app server applies a newer `company.v` to the local business when it reads the licence (name,
tax label / number, the registered shop's name, address, phone, state). It applies them once, on the next request
after the licence changes, and records the version applied in `settings.registeredV`. The Sync result lists them
("GSTIN: … → …").

**Read-only on the PC:** Settings › Business shows name, country and tax label / number as read-only, with "Set by
Quikpair — ask us to change it". Settings › Shops does the same for the registered shop's name, address, phone and
state. The server refuses changes to those fields too. Everything else (currency format, POS options, other shops)
stays editable.

### 12.7 As built — V2 (2026-12-08)
- **Super admin:** `src/lib/platform/company-details.ts` (the shape, `companyDetailsOf`, the Edit schema) and
  `src/lib/services/company-details.ts` (`saveCompanyDetailsIn`: offline companies only; the country is locked once a PC
  has activated; the phone is normalised for the country; `v` + 1; logged `company_details_saved`). New business saves
  `settings.registered` (v 1) for an offline company. The **Company details** box (`components/admin/CompanyDetails.tsx`)
  sits on the Overview of offline companies, with Edit and a "On its PCs" list.
- **Which version a PC holds** is read from its newest licence (`payload->'company'->>'v'`), not reported by the PC as
  planned: a PC gets a licence only after it checked in, so it is the same thing without a new field in the check.
  The tax label is not part of the details (only the number); the label follows the country as today.
- **Licence:** `company` is in the payload for offline companies and in `sameTerms`; the comparison is canonical
  (sorted keys, nulls dropped) because jsonb gives the stored payload back with its keys reordered.
- **PC:** `/setup` shows **Confirm your company** when the licence carries `company` (not cloud): the details read-only,
  and only sign-in name, password and PIN to type; `createBusinessOnPc` builds the business from them and records
  `settings.registeredV` and `registeredLocationId`. The plain setup form refuses such a PC.
  `lib/desktop/company-details.ts` `applyCompanyDetails` runs when the licence file changes (licence-state): a newer
  `v` updates the business name and tax number and the registered shop's name, address, phone and state (India); the
  same or an older `v` does nothing. A business set up by hand before V2 takes its first shop as the registered one.
- **Read-only:** Settings › Business shows name, country and tax number locked with "Set by Quikpair", and
  `saveBusiness` refuses a change to them. Settings › Shops: the registered shop's name, address, mobile and state are
  kept as they are on save (`beforeSave` now gets the row id) — the form doesn't mark them yet.
- **Sync result** lists the changed details (`GSTIN: … → …`, Shop, Shop address, Phone, State, Owner); the first copy
  of them on an older licence isn't a change.
- Tests: `tests/company-details.test.ts` (licence carries the details, no reissue when unchanged, a change reissues,
  the country lock, the PC applies newer versions only) and `tests/desktop-company-check.test.ts`.
