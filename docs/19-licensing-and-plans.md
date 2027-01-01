# 19 — Plans, licences and activation (super admin)

**Goal.** An installer copied to anyone is useless without us: the desktop app needs an **activation** we issue, tied to a plan the **super admin** sets up. Downloads and updates are private.

Status (2026-10-15): **L1 built**. That covers the super admin area (`/admin`), plans, subscriptions, recorded payments, read-only and plan limits on the website; L2–L4 are not started.

Decided:
- Plans are defined by the super admin, and every pricing style is possible.
- All three activation methods are supported.
- On expiry: read-only after a grace period.

## 1. The pieces

| Thing | What it is |
|---|---|
| **Plan** | Set up by the super admin: pricing style, price, period, PCs included, limits, features. |
| **Subscription** | A business on a plan: status, current period, PCs allowed, payment records. |
| **Device** | One installed PC: its machine ID, node code (`S1` …, docs/18 §3), last seen, app version. This is the same row that sync uses later (`sync_nodes` in docs/18 becomes `devices`). |
| **Licence** | A small document **signed by our server** for one device. It states what the PC may do and until when. |
| **Activation key** | A code we give a customer to activate PCs without signing in, e.g. `BOAPP-7KQ2-M9XD-4H2P`. |

## 2. Plans (Super admin › Plans)

Every pricing style is one plan record:

| Field | Meaning |
|---|---|
| name, description, active | e.g. "Shop Basic", "Restaurant Pro", "Lifetime 1 PC" |
| **pricing style** | `per_business`: subscription, N PCs included. `per_device`: subscription per PC. `one_time`: pay once per PC, with updates for a period. |
| price, currency, **period** | monthly / quarterly / yearly / none (one-time) |
| PCs included, price per extra PC, max PCs | for `per_business`; `per_device` = price × PCs |
| **updates included for** | one-time plans: e.g. 12 months of updates; afterwards it keeps working, with no new versions |
| **setups allowed** | Cloud, A offline hub, B hub + sync, C every PC (docs/18 §0) |
| **features** | modules: kitchen, manufacturing, lanes, delivery, commissions, printer, **repair, used_devices, rental** (doc 25) …, plus max users and max locations |
| **trial days** | e.g. 14 days free on sign-up |
| **licence check-in days** / **grace days** | e.g. renew every 30 days, 15 days grace (offline shops), then read-only |

Plans can be changed at any time. A change applies to subscriptions at their next renewal, unless the super admin pushes it straight away.

## 3. Subscriptions (Super admin › Businesses)
- Each business is listed with its plan, status (`trial`, `active`, `past_due`, `expired`, `cancelled`), period end, and PCs used / allowed.
- Payments are **recorded by the super admin** for now: cash, UPI or bank, with reference and amount, which extends the period. An online payment gateway (Razorpay: auto-renew, invoices) is phase L4.
- Status changes reach the PCs at their next licence renewal.
- The **hosted website** uses the same subscription: limits (users, shops, modules) and expiry also apply to Cloud businesses.

- **A company's own price (2026-11-27).** Super admin › business › *Plan & payments* › **Price for this company**: a price and/or billing period (month, quarter, year) for that company only, plus a note (why — "15% off yearly"). Blank = the plan's. Stored on the subscription (`custom_price`, `custom_period`, `price_note`); `companyPrice()` gives what it pays. Record a payment suggests that amount and extends by that period; the businesses list, dashboard monthly figure and the company's Settings › Subscription show it. Moving the company to a different plan clears it. A one-time plan keeps no period; only its price can change.

## 4. Activating a PC (first start, before anything else)
1. **Sign in with the business account** (erp.quikpair.com admin email + password). The server checks the subscription and that a PC slot is free, registers the device and returns its licence. This is the normal path for setups B / C, and also for A when the shop has internet once.
2. **Activation key.** The super admin creates keys per business: single-use or N uses, with an optional expiry. The customer types the key and the server returns the licence. This suits shops where the owner has no online account yet.
3. **Offline activation (no internet ever).**
   - The app shows a **PC code**: a short text holding its machine ID and a one-time number.
   - The shop sends it to support by WhatsApp or phone.
   - Support pastes it in **Super admin › Offline activation**, picks the business, and gets back an **activation code** (one block of text) to send back.
   - The shop pastes it into the app. That licence is valid for the plan's offline period, e.g. 12 months, and the same steps renew it.

A reinstall on the same PC (same machine ID) reuses its slot. Moving to a new PC: the business admin or super admin **frees** the old PC's slot (Devices › Remove), then activates the new one.

## 5. The licence
- **Contents:** licence id, business, device (machine ID hash, node code), plan, setups and features allowed, max users / shops, `issuedAt`, **`renewBy`** (check-in date), **`graceUntil`**, **`updatesUntil`**.
- **Signed with Ed25519** using our private key (`LICENCE_SIGNING_KEY`, a server secret). The **public key is built into the app**.
  - The app verifies the licence on every start and every hour, **offline too**.
  - Editing a licence breaks the signature, and a licence from another PC fails the machine-ID check.
- **Renewal** is silent: whenever the PC is online and past half its check-in period, it fetches a fresh licence (`/api/licence/renew`, using its device token).
- **Clock tricks:** the app remembers the latest time it has seen. If the PC clock jumps back by more than a day, the licence counts as expired until it renews online.

## 6. What the app does at each stage

| Stage | Behaviour |
|---|---|
| Valid | Normal. |
| Past `renewBy` (offline, in grace) | A yellow banner: "Licence renews when online — n days left". Everything works. |
| Past `graceUntil`, or the subscription expired / cancelled | **Read-only.** A red banner with a "Renew" button (online) or the offline activation steps. |
| Revoked by the super admin (lost / stolen PC) | Read-only at the next check-in, then the activation screen after grace. |

**Read-only:**
- **Blocked:** new bills, payments, returns, purchases, stock changes and settings changes.
- **Still allowed:** viewing everything, reports, reprinting old bills, exporting, backup.
- The business's own records are **never locked away** from them. That's also a legal expectation for accounting data.

**Where it is enforced:**
- In the desktop server's `action()` wrapper (every write goes through it, `src/lib/actions.ts`) and in the write API routes: one check, not per screen.
- The Electron main process checks too, before starting the server.

## 7. Private downloads and updates
- **Private R2 bucket**, no public address. The website hands out **10-minute signed links**:
  - on Settings › Desktop app, for admins of an active business;
  - and from Super admin, to send a link to a customer.
- **Updates go through the website:** the app asks `/api/desktop/update/…` with its device token. The website checks the licence (`updatesUntil` for one-time plans) and redirects to a signed R2 link.
  - A copied or expired install gets **no updates**, and an install from a leaked file can't activate.
- **Assisted install:** support installs and activates it over AnyDesk / TeamViewer. This is a process, not code; we offer it with the plan.
- Later (L4): a **small web installer** (≈2 MB) that asks for an install code before downloading the real app.

## 8. Making cracking harder (we can't make it impossible)
- Code signing (Apple / Windows certificates): a modified app loses our signature and Windows / macOS warn.
- **Electron fuses:** asar integrity, run only from the packed app, Node-mode switch off.
  - This needs the app server started with `utilityProcess` instead of `ELECTRON_RUN_AS_NODE` — a small change in `desktop/src/server.ts`.
- The licence check is bundled and obfuscated in the main process and the server.
- **What really protects the business:** a cracked copy gets **no updates, no cloud sync, no online backup and no support**, and every one of those is checked against the licence on our server.

## 9. Super admin area (`/admin` on the website)
- **Who:** users with `is_super_admin` (no business), signed in through the same login. Every action is in the audit log.
- **Screens** (redesigned 2026-11-04 from docs/mockups/super-admin.html; read models in `services/platform-overview.ts`):
  - **Top band** on every screen: Dashboard · Businesses (count, plus a red count of payments due) · Plans · Payments · PCs & keys · Activity · Guide. Also a search box (F3), **+ New business** (F2) and the account menu.
  - **Dashboard:** six figures: businesses, paying with ₹ per month, on trial, payment due with ₹ outstanding, switched off, collected this month. Below them:
    - **Needs attention**, where each row carries its fix: payment due or read-only, a database that needs updating or failed, a trial ending within 7 days, a PC not seen for 10+ days;
    - plans renewing in the next 30 days, payments in, where the data lives, and recent activity.
  - **Businesses:** search, status tabs with counts (Paying, Trial, Payment due, Read-only, Switched off, No plan), plan and data filters, **Log in as** (owner) and **Open** on every row, and **Export list** (CSV).
    - A business with its own database shows what the control database knows about it: its logins, PCs and plan. Its shops and last sale stay in its own database and are shown on its page.
  - **One business:** a header with **Log in as owner**, **Record payment** and **More** (change plan, update its database, export, switch off / on). Below it, tabs in `?tab=`:
    - Overview: figures, users, data, owner, activity;
    - Plan & payments;
    - Users;
    - Data: export, update, change address, move;
    - PCs & keys, including offline activation;
    - Activity.
  - **Plans:** cards side by side (price, what's included, how many businesses), a comparison table, and On sale / Retired.
  - **New business:** four steps on one page (business, owner's login, plan, where the data lives), a step list, and a pinned **Create** bar (Ctrl+S).
  - **Payments** (all of them, with month and year totals), **PCs & keys** (every PC and activation key; remove / withdraw on the business's tab) and **Activity** (what super admins did).
  - **Guide** (`/admin/guide/database`): how to get a PostgreSQL address from Supabase or your own server, and which field it goes in. Every address field has **Where do I get this address?**, which opens the short version beside the form, and **Test the connection only**.
  - **Releases** (versions on R2; send a download link): not built yet.
  - **Business › Switch off / on:** `businesses.is_active` on the control database. While off, nobody of the business signs in on the website (`/unavailable?r=disabled`; actions get a friendly refusal), and its PCs can't activate, renew or sync. Data is kept.
  - **Business › Data › Change database address:** a new address for a business that has its own cloud database (moved server, new password, pooler). It is accepted only if it reaches a database of ours holding this business and no other; status and schema version stay. The audit log records hosts only.
  - **Business › Users:** every user of the business, read from wherever its data is. Actions: **Log in as**, **Password** (sets a new Supabase password), and **Turn off / on** (`users.is_active`). Roles, shops and PINs stay in the business's own Settings › Users. Offline-only businesses manage users on their PCs.
  - **Log in as (impersonation):** a signed `bo_imp` cookie, `<target auth id>.<super admin auth id>.<expiry>.<hmac>`, valid 60 minutes. Each request it counts only if all of these hold:
    - the signature checks;
    - it hasn't expired;
    - the browser's real sign-in is that super admin;
    - that login is still an active super admin.
    `currentAuthUserId()` then answers the target, so database routing and the session follow that user. A banner on every screen offers **Back to Super admin** (`/admin/impersonate/stop`). Sign-out takes the super admin back to Super admin, and a new sign-in drops the cookie. It works for a business that is switched off, or a user without "allow login", so support can look. Start and end are written to the audit log. Website only.
- **Business admins** get **Settings › Devices**: their PCs, last seen, version, Remove.

## 10. Data model (new tables)
- **`plans`:** id, name, description, pricing_style, price, currency, period, devices_included, extra_device_price, max_devices, setups (jsonb), features (jsonb: modules, max_users, max_locations), trial_days, checkin_days, grace_days, offline_licence_days, updates_months, is_active.
- **`subscriptions`:** id, business_id, plan_id, status, period_start, period_end, devices_allowed, trial_ends_at, notes.
- **`subscription_payments`:** id, subscription_id, amount, method, reference, paid_at, period_added, recorded_by.
- **`devices`:** id, business_id, machine_hash, node_code, name, role (hub / pc), location_id, token_hash, app_version, last_seen_at, activated_via (login / key / offline), revoked_at.
- **`activation_keys`:** id, business_id, key_hash, uses_allowed, uses, expires_at, created_by, revoked_at.
- **`licences`:** id, device_id, payload (jsonb), signature, issued_at, renew_by, grace_until; a history of what was issued.

These are platform tables. Super-admin queries are not scoped by business; business-admin queries are, as everywhere.

## 11. Phases

| Phase | What |
|---|---|
| **L1** ✅ | Super admin area: plans, businesses & subscriptions, recorded payments. Plan limits and expiry enforced on the hosted website. |
| **L2** ✅ (core) | Licences: Ed25519 signing, device registration, activation by **sign-in** and by **key**, licence check in the desktop app, read-only mode, Settings › Devices. Private R2 downloads + licensed updates. |
| **L3** 🟡 | ✅ Offline activation codes, offline licence period, clock-rollback check. Not yet: Electron fuses + `utilityProcess`, obfuscation. |
| **L4** | Online payments (Razorpay), auto-renew, subscription invoices, web installer. |

L2's device registration is the same step as sync registration (docs/18 B3b), so L1–L2 come before B3.

## L1 as built
- **Super admin:** create the auth user in Supabase, then `SEED_SUPER_ADMIN_AUTH_USER_ID=<uuid> pnpm db:seed`. It signs in on the normal login page and lands on `/admin`. A super admin has no business; the area is website-only.
- **`/admin` screens:**
  - dashboard: counts, plus what ends soon;
  - **Plans:** every pricing style, setups, modules, users / shops / PC limits, trial, licence days;
  - **Businesses:** plan, status, paid until, usage;
  - **business page:** assign or change plan, record payment (extends from the later of now and the current end), suspend / cancel / reactivate, payment history, owners;
  - **New business:** business, shop, owner login, plan / trial in one step.
- **Standing** (`lib/platform/subscription.ts`) is worked out from dates, with no cron: trial / active → past due during the plan's grace days → expired.
  - Suspended or cancelled is read-only at once.
  - **No subscription = unmanaged:** full access. That covers existing businesses and desktop setup A.
- **Enforcement** is in `getSession()`, in one place:
  - Read-only keeps only the view / print / export / report / dashboard permissions (and drops POS and KDS).
  - Every write and its button disappears, and refused writes say why (`ReadOnlyError`).
  - Optional modules outside the plan are switched off.
  - Max users (`users.ts`) and max shops (crud `beforeCreate`) refuse new ones.
- **Banners:** trial ending, renewal due, payment due (grace) and read-only, all linking to **Settings › Subscription**, where the business sees its plan and payments.
- **Tests:** `tests/subscription.test.ts`. Checked in the browser: read-only, banner, the hidden write screens, the subscription page, and past due.

## L2 as built (2026-10-16)
- **Keys:** `pnpm licence:keygen` makes the pair.
  - `LICENCE_PRIVATE_KEY` is a website secret.
  - `LICENCE_PUBLIC_KEY` goes into `desktop/app.json` → `licencePublicKey`; the release workflow writes it from the `LICENCE_PUBLIC_KEY` secret and refuses to build without it.
- **Control tables:** `devices` (machine hash, node code, token hash, last seen, revoked), `activation_keys` (hash, uses, expiry, withdrawn), and `licences` (history of what was issued).
- **Website:**
  - `POST /api/licence/activate`, by admin sign-in or key; 20 failures per address per 15 min.
  - `POST /api/licence/renew`, with the device token.
  - **`src/lib/services/licensing.ts`:**
    - **Plan rules:** a plan is required, and it must include a desktop setup; activation is refused when the plan has ended or is suspended.
    - **PC limit:** `min(devicesAllowed, maxDevices)`, under a lock.
    - **Reinstall:** the same PC keeps its slot and series `S<n>`; a new PC never reuses a series.
    - **Keys:** a use is spent only by a successful activation.
    - **Licence dates:** renew-by is the plan's check-in days, never past the paid period, plus grace days.
    - **Blocking:** a blocked PC gets a "revoked" licence (read-only) at its next renewal.
  - **`src/lib/licence/licence.ts`:** the Ed25519 format, signing, checking, and the state for a date.
- **Desktop app (`desktop/src/licence.ts`):**
  - The machine id is hashed: macOS IOPlatformUUID, Windows MachineGuid.
  - The device token is kept encrypted with the OS keychain; the licence in `licence.txt`.
  - Local mode refuses to start without a licence for this PC and shows `static/activate.html` (sign-in / key).
  - It renews at start and every 6 h. **Since 2026-12-08 (docs/39 §12):** it checks at start and every hour while online (`/api/licence/check`), and on Company › Sync company details; a new licence is signed only when something changed.
  - The local server reads the licence (`src/lib/desktop/licence-state.ts`): valid → normal, grace → amber banner, ended / blocked / other PC / forged / missing → read-only.
  - Development: `DESKTOP_NO_LICENCE=1` (unpackaged only).
- **Screens:**
  - **Super admin › business:** desktop PCs (remove) and activation keys (new key shown once; withdraw).
  - **Settings › Devices:** the owner removes a lost or replaced PC.
  - Settings › Subscription shows the licence in the desktop app.
- **Tests:**
  - `tests/licensing.test.ts`: plan rules, PC limit, reinstall, renew, block, ended plan, keys, forging.
  - `tests/desktop-licence.test.ts`: the local server's reading of the licence.
  - End to end on this Mac: activate by key → app starts; block the PC → read-only banner after restart.
- **Still to do (L2b):** private downloads and licensed updates (need the R2 bucket).

## L3 as built (2026-10-16)
- **Offline licence period.** A PC activated by code, or any PC of an offline-only business, gets a licence for the plan's **offline licence days** (Super admin › Plans) instead of its check-in days — still never past the paid period. Online PCs keep the check-in days.
- **Offline activation (no internet on the PC).**
  1. On the PC: Activate → **No internet** shows a **PC code** (`BOPC-…`: the PC's hashed machine id, a one-time number, its name). Copy → WhatsApp.
  2. Super admin › Businesses › the business › **Offline activation**: paste it → **Make activation code** (`BOACT-…`). Same checks as any activation (plan, PC limit, bill series).
  3. Paste it on the PC → activated. The code only fits that PC and only answers its latest PC code. Spaces / line breaks added by a chat app are ignored.
  - **Renewing** without internet: menu **This PC › Renew licence without internet…**, same steps. The code also carries the PC's device token, so if the PC ever gets internet it renews by itself.
- **Clock check.** The app server keeps the latest time it has seen (`clock.json` next to the licence). A clock more than a day behind it — or behind the licence's issue date — makes the PC read-only with "This PC's date and time are behind" until the clock is right.

## 12. Deployment licence — company limit per installation (2026-10-19)
A copy of the website installed for one customer (their server, their domain) must not be resold as a SaaS, so each
installation carries a **signed** limit on how many companies it may hold (`src/lib/platform/deployment.ts`).
- `DEPLOYMENT_LICENCE` (env) = a token signed with our `LICENCE_PRIVATE_KEY`: `{ issuedTo, maxBusinesses (null = no
  limit), domain }`. The public key is built into the code (`PLATFORM_PUBLIC_KEY`, the same as `desktop/app.json`), so
  an edited number breaks the signature.
- No licence, an invalid one, or a request on another domain → the installation holds **1 company**. Deleting the env
  unlocks nothing.
- At the limit, Super admin › Businesses shows "Company limit reached (n of n)" instead of **New business**, the New
  business page explains it, and the server refuses a creation.
- Make one: `pnpm deployment:licence --to "Customer" --max 1 --domain theirdomain.com --keys ~/quikpair-licence-keys.env`
  (`--unlimited` for our own site). erp.quikpair.com carries an unlimited licence for `quikpair.com`.
- Limit: whoever holds the **source code** can remove the check — hand dedicated customers a deployment we build, not
  the repository.

## 13. Shop types, plan templates and the module gate (2026-11-12, doc 25)
- **Plan templates** (Super admin › Plans › New › *Start from template*), defined in `src/lib/platform/plan-templates.ts`. A template only fills the form; price, period and setups are set by the super admin.

| Template | `features.modules` | Limits (suggested) |
|---|---|---|
| Shop | printer | 3 users, 2 locations |
| Restaurant | kitchen, printer, delivery | 5 users, 2 locations |
| **Mobile shop** | repair, used_devices, printer, commissions | 5 users, 2 locations |
| **Mobile shop Pro** | repair, used_devices, rental, printer, commissions, lanes, lane_reports | 15 users, 3 locations |
| **Repair centre** | repair, printer, commissions | 5 users, 2 locations |
| **Rental shop** | rental, printer, delivery | 5 users, 2 locations |
| **Used-phone dealer** | used_devices, repair, printer | 3 users, 2 locations |
| Everything | (absent = all) | any number of users, 2 locations |

- **Shop type** (`businesses.shop_type`: general, restaurant, mobile_shop, repair_centre, rental, used_phones) is a step on Super admin › New business and in first-run setup. It presets modules and seed data (doc 25 §3.1). The super admin is warned when the chosen shop type needs a module that the chosen plan lacks.
- **Gate:** a module is on when it is core, or when it is in the plan (or the plan lists no modules), switched on in `businesses.enabled_modules`, and its required modules are on. **The plan is a ceiling.** Changing plans never rewrites `enabled_modules`; modules outside the new plan simply stop working (data kept) and come back if the plan allows them again.
- **A company's own modules (2026-11-27).** Super admin › Businesses › a business › *Plan & payments* › **Modules** lists every module, ticked from the plan. Ticking one the plan lacks adds it for that company only; unticking one removes it. Stored as the difference (`subscriptions.module_overrides` = `{ add, remove }`), so a later change to the plan still reaches the company. The ceiling becomes plan + add − remove (`allowedModules`, `companyFeatures` in `subscriptionState`); the desktop licence carries the same list. A module added this way is also switched on in the company's `enabled_modules`.
- **Lane reports** are a module of their own (`lane_reports`, needs `lanes`); their permission keys stay `lanes.reports.*` and `moduleOfPermission()` maps them to it. Migration 0055 switched it on for every business and plan that had lanes.
- **Companies switch modules** in Settings › **Modules** (moved out of Business profile), within that ceiling.
- **Existing plans** keep their `features.modules`. Plans with no list mean "all", so they include the new modules; the release note asks the super admin to review them.

## 14. Locations per company (2026-12-28)
- **Everyone can have 2 locations** (`DEFAULT_LOCATIONS`, the first shop included), also a company without a plan. A plan can give more (*Max locations*); a plan with a blank or lower number still gives 2 (`planLocations`).
- **One company's own number:** Super admin › Businesses › a business › *Plan & payments* › **Locations**. Any number from 1; blank = the plan's. Stored in `subscriptions.module_overrides.maxLocations`, so it needs the company to be on a plan and stays when the plan changes. Logged as `locations_changed`.
- **Enforced** when a location is added (`guardInsert` of the locations config, counted inside the transaction). At the limit Settings › Locations shows "2 of 2 used" and why, without the New button. Switched-off locations count; deleted ones don't.
- **Already above the limit:** nothing is closed; the company only can't add more.
- **Shop PCs** get the number in their licence (`features.maxLocations`) at the next online check. PCs still on an older app version keep their old rule until their licence renews.
- **Price per shop (2026-12-29):** same box, *Price per shop* and *Shops already in the price* (blank = 1). The company pays its price (its own, else the plan's) + price per shop × (shops **allowed** − shops already in the price), each billing period; `companyPrice()` works it out, so the payment suggestion, the businesses list, the dashboard's monthly figure and the company's Settings › Subscription all agree. It goes by shops allowed, like PCs, not by shops open: that number is known here even when the data is on the company's own PCs. Stored in `module_overrides` (`locationPrice`, `locationsIncluded`); moving the company to another plan clears both, like its own price, and keeps the number of shops. Logged as `location_price_changed`.
- **Add a shop (2026-12-29):** *Add shop* in the same box (name, code, city, state), within the number allowed. The company fills in the rest and gives its staff access.
- **Turn a shop off / on (2026-12-29):** per shop, in the same box. Stored on the shop (`locations.switched_off`, migration 0113), apart from the company's own *Active* tick, which stops nothing by itself. Off means nothing new can be made there: bills, orders, purchases, expenses, repair jobs, rentals, productions, kitchen tokens, a cash register. It is refused where every record gets its number (`numbering.ts` `assertShopOn`), so no screen, tablet or connector gets round it. Still allowed, to empty the shop: returns, transfers, stock adjustments, receipts and payments, wages. Forms list it last as "(turned off)"; the web store skips it. The last shop that is on can't be turned off (use *Switch off* for the business). It doesn't change the price by itself.
- **On shop PCs:** the switch arrives with the next sync. Only the website sets it: what a PC sends back for that column is ignored (`WEBSITE_COLUMNS`, `sync/meta.ts`). A PC on an older app version doesn't know it and keeps billing until it is updated. A company that works only on its own PCs has no shops here to add or turn off; its number and price can still be set.
