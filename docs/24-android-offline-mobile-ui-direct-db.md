# 24 — Android offline, phone screens, and "Direct to own database"

Status (2026-11-06): phone mock-ups approved (`docs/mockups/phone.html`); **M2 phone layout in progress** (§4.5). D and A tracks not started. Three requests, one licensing change that ties them together:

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

> A later "D + offline" (local copy that syncs straight to the customer's database without our website) is possible,
> but it means moving the sync engine from the website into the app. Not in this plan; revisit after D ships.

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

---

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
| **D1** | Setup D on desktop: plan checkbox, restricted-role check, encrypted delivery, remote `client.ts`, LISTEN/NOTIFY, job lock, schema gate | — |
| **D2** | D: rotation push, connection-lost UX, PC health in Super admin | D1 |
| **P0** | Plan fields: lifetime period, phone limits, "Android offline" setup | — |
| **A0** | Android offline spike (go / no-go) | — |
| **A1** | Android node: runtime, PGlite, activation, licence, local backup | A0 go, P0 |
| **A2** | Android node in sync (setup C) + standalone (setup A) | A1 |
| **A3** | Android + setup D | A1, D1 |

M-, D- and A0 tracks are independent and can run in parallel.

## 7. Open questions for the owner
1. Setup D: is "no internet → no billing" acceptable, or must D also keep an offline copy (bigger job, §1 note)?
2. Android offline: OK to spend ~3 days on the spike before committing, and accept a larger download for offline
   plans?
3. Device limits: one shared count for PCs + phones, or separate?
4. Phone UI: start with POS + orders only, or the whole app?
