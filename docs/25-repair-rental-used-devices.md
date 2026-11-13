# 25 — Repair, Rental and Used devices: separate modules and plans per shop type

**Status (2026-11-12): M0–M4 built — see doc 17 row 9 and the build notes below.** Progress is tracked in doc 17, row "9 Shop-type modules".

Module specs (the detail lives there; this page is the master plan):
- [modules/repair.md](modules/repair.md): service jobs, parts from stock, technician board, tracking link.
- [modules/used-devices.md](modules/used-devices.md): buy, grade, refurbish and resell second-hand phones.
- [modules/rental.md](modules/rental.md): tier pricing, bookings calendar, deposit, hand over and take back.
- Serial/IMEI foundation: [modules/products.md §Serial numbers](modules/products.md).
- Plans: [19-licensing-and-plans.md §13](19-licensing-and-plans.md).

Source: Quikpair (`~/Herd/Quikpair`). The three modules were read in full on 2026-11-12 (backend services, migrations, Vue screens). Doc 14 had left them out. **Lanes** is already built (modules/lanes-field-sales.md) and only appears below in the plan bundles.

---

## 1. Goal

One app that a **mobile shop** can run on end to end:
- sell new phones and accessories by IMEI;
- repair phones;
- buy second-hand phones and resell them;
- optionally rent devices out.

The same app also serves a pure **repair centre**, a pure **rental shop** and a **used-phone dealer**. Each of these is an **optional module** that a plan can include and a business can switch on. When a module is off, its menus, permissions, reports and widgets are gone.

## 2. Decisions

| # | Decision | Why |
|---|---|---|
| D1 | Every final amount is a normal **`documents`** row: repair and rental bills are `sale` with `sub_type`, used-phone buys are `purchase` with `sub_type='used_buy'` | Tax, GST, ledger, day book, P&L, commissions, returns and printing work without new code. Quikpair's separate money columns left rental and used phones out of P&L and GST. |
| D2 | Every phone or unit with an IMEI or serial is a **`product_serials`** row with its own cost | Used phones need cost per unit, rentals need unit-level booking, and repair needs "did we sell this?" lookups. |
| D3 | Repair parts **leave stock when added** to the job (not at billing) | The technician physically takes the part, so stock shows the truth. Removing the part reverses it. *(Answer to Q3, changeable.)* |
| D4 | Advances are ordinary unallocated receipts (that is what the wallet already is). Deposits are receipts marked `purpose = 'deposit'`, kept out of the wallet balance | Advances work before a price exists. A kept deposit is allocated to the bill, whose damage/late lines are income. |
| D5 | Rental units live in a **Rental fleet** location | The POS can't sell a rented camera. Quikpair's rental never touched stock. |
| D6 | **Database exclusion constraint** against double-booking a unit | Correct even under races. Quikpair relied on code checks with gaps. |
| D7 | Rental prices are **computed only on the server** | Quikpair saved whatever breakdown the client sent. |
| D8 | Public tracking by **token link only** (`/t/[token]`) | Quikpair's phone-number search leaked other shops' customers. |
| D9 | Used phones: **generic product per brand by default**, per-model allowed (setting) | Few shops want a product row per model and storage. *(Q1.)* |
| D10 | **GST margin scheme** is built in M2 as an option | Small to add, and dealers need it for unregistered sellers. *(Q2; confirm with a CA.)* |
| D11 | Rental supports both **unit-tracked** (serial) and **bulk** (quantity) items | Phones and cameras are units; chairs and speakers are bulk. *(Q4.)* |
| D12 | **Mobile shop** plan = Repair + Used devices. **Rental** comes only in Mobile shop Pro and Rental shop | Keeps the main plan simple. *(Q5.)* |
| D13 | Plan modules are a **ceiling**. The business switches modules on or off **inside it**. A plan change never wipes the business's own choices | Quikpair overwrote company modules on every renewal. |
| D14 | Each phase starts with an HTML mock-up in `docs/mockups/` that is signed off first (blue/white, compact) | The project's standing rule (UI refresh decisions). |

Every decision marked Q can be changed. If one changes, the module doc and the affected phase change with it.

## 3. Shop types and plan templates

### 3.1 Shop type (`businesses.shop_type`)
It is chosen on Super admin › New business and in first-run setup, and can be changed later in Settings › Business. It is **only a preset**:

| Shop type | Modules switched on | Seeded extras |
|---|---|---|
| `general` (default) | none (as today) | — |
| `restaurant` | kitchen, printer, delivery | (existing restaurant seed) |
| `mobile_shop` | repair, used_devices | Categories Mobiles / Accessories / Spares / Services. Products: "Used mobile – <brand>" for the top 8 brands, "Repair service", "Display fitting", "Battery replacement". Technician role. Repair chips and checklist. Used-phone questions. Serials on for Mobiles. |
| `repair_centre` | repair | Spares / Services categories, Technician role, repair chips |
| `rental` | rental | "Rental fleet" location, rental settings, sample add-ons |
| `used_phones` | used_devices, repair | Used-phone questions, "Used mobile" products, Technician role |

Seeding is idempotent (`seed-defaults.ts` → `seedForShopType(businessId, type)`). Switching a module on later also seeds that module's defaults (number series, chips, roles) if they are missing.

### 3.2 Plan templates (Super admin › Plans › **Start from template**)

| Template | Optional modules in `features.modules` | Suggested limits |
|---|---|---|
| **Shop** (existing style) | printer | 3 users, 1 shop |
| **Restaurant** | kitchen, printer, delivery | 5 users, 1 shop |
| **Mobile shop** | repair, used_devices, printer, commissions | 5 users, 1 shop |
| **Mobile shop Pro** | repair, used_devices, rental, printer, commissions, lanes | 15 users, 3 shops |
| **Repair centre** | repair, printer, commissions | 5 users, 1 shop |
| **Rental shop** | rental, printer, delivery | 5 users, 1 shop |
| **Used-phone dealer** | used_devices, repair, printer | 3 users, 1 shop |
| **Everything** | all | no limit |

- Core (POS, sales, purchases, stock and serials, contacts, payments, accounts, expenses, reports, settings) is in every plan.
- A template fills the plan form; the super admin sets the price, period and setups.
- Existing plans: a migration leaves `features.modules` unchanged. Plans with `modules` absent mean "all" (as today), so old plans gain the new modules automatically. The release note tells the super admin to restrict them if needed.

### 3.3 Gate (one rule everywhere)
```
moduleOn(m) = registry[m].core
           || ( (plan.features.modules == null || m ∈ plan.features.modules)
                && business.enabled_modules[m] == true
                && registry[m].requires.every(moduleOn) )
```
- `can(key)` in `auth/session.ts` already gates by the key's first segment. The new modules use the prefixes `repair.`, `rental.` and `used_devices.`.
- Settings › Modules lists every optional module from the registry with its description:
  - modules outside the plan are greyed out with "Not in your plan";
  - switching one on that requires another shows "This also switches on …".

## 4. How a mobile shop uses it (the end-to-end story)

1. **Buy stock:** a purchase of 10 phones. Receiving scans 10 IMEIs, which creates 10 serials with warranty dates.
2. **Sell:** at the POS, the IMEI is scanned and the serial becomes `sold` with the sale line.
3. **Repair:**
   - The customer comes back with a cracked screen. New job → scan the IMEI → "Sold by us on 3 Oct, warranty till 3 Oct next year".
   - Advance ₹500 goes to the wallet.
   - The technician adds a display (stock −1) and labour.
   - Ready → WhatsApp with the tracking link.
   - Deliver → bill INV-…, the advance is applied, the rest is paid.
   - Technician commission is created.
4. **Buy a used phone:**
   - A walk-in sells an old phone. Buy phone: IMEI check, condition, grade B, photos, ID proof, ₹8,000 cash. That is one purchase (UD-…) and one serial at cost ₹8,000.
5. **Refurbish:** an internal repair job adds a battery (₹900). The serial cost becomes ₹8,900, and nothing is billed.
6. **Resell:** at the POS, the IMEI is scanned at the asking price ₹11,500. Margin scheme gives tax on ₹3,500. Profit ₹2,600 shows on the used-device profit report and in P&L.
7. **Rent (Pro):**
   - A camera kit goes out for 9 days: 1 week + 2 days, deposit ₹5,000.
   - It comes back a day late. The late fee is added automatically, and a lost lens cap is charged ₹300.
   - Settle: the deposit covers the extras and the rest is refunded.

Every step lands in normal sales, purchases, stock value, the day book and P&L.

## 5. Phases

| Phase | Scope | Est. | Depends on |
|---|---|---|---|
| **M0** Foundation | Serials, module registry, shop types, plan templates, Technician role, payment purpose (deposits), attachments table | 1–1.5 wk | — |
| **M1** Repair | modules/repair.md features 1–6, 8, 9, 11, reports, widgets | 2 wk | M0 |
| **M1b** Repair extras | Technician board, commission basis `labour`, warranty re-entry, estimate approval | 3–4 d | M1 |
| **M2** Used devices | modules/used-devices.md (all), `addCostToLayer`, margin scheme | 1–1.5 wk | M0 (M1 for refurbish-by-job) |
| **M3** Rental | modules/rental.md (all, except interim bills) | 3 wk | M0 |
| **M4** Polish | Dashboard widgets per shop type, POS more-menu shortcuts, phone screens (docs/24), Cloud API auto-messages, rental interim bills | 1 wk | M1–M3 |

### M0 — Foundation (task list)
1. **Mock-ups:** serial scan on purchase receive and on POS; Settings › Modules; Super admin plan template picker; New business shop-type step.
2. **Serials** (modules/products.md §Serial numbers):
   - migration `product_serials`, `product_serial_events`, `serial_holds`, `products.is_used`, `products.is_rentable`, `locations.is_rental_fleet`;
   - backfill: an existing `document_lines.serial_numbers text[]` becomes rows (status from the line's document type), keeping the array column read-only for one release;
   - `services/serials.ts`: `receiveSerials`, `issueSerials`, `returnSerials`, `findByImei`, `serialHistory`, `luhnOk`;
   - wire into purchase receive / purchase return / sale post / sale return / sale cancel / stock transfer / stock adjustment (the services already pass through `services/stock.ts`, so the serial calls go next to `receiveStock` / `issueStock`);
   - `issueStock` branch: for a serialised line, consume **that serial's layer** (each serial receipt makes its own layer of qty 1, or it is linked to a shared purchase layer with per-serial cost; chosen: **own layer per serial**, simplest and exact);
   - POS and invoice: IMEI scan in the product search adds the serial; qty = number of serials; refuse a serial not `in_stock` at that location;
   - F3 global search: "IMEI …" → serial page (history);
   - tests `tests/serials.test.ts`.
3. **Module registry** `src/lib/modules/registry.ts`:
   - `{ key, label, description, core, requires, menu, defaultSeed }`;
   - replace both `OPTIONAL_MODULES` constants (`auth/permissions.ts`, `platform/constants.ts`) and `enabledModules()` with registry reads;
   - Settings › Modules screen and the Super admin plan form read it;
   - tests for the gate rule (§3.3).
4. **Shop type:**
   - `businesses.shop_type` column; `seedForShopType`;
   - Super admin › New business step "What kind of shop?" (cards); first-run setup step; Settings › Business field.
5. **Plan templates:** `src/lib/platform/plan-templates.ts` (the table in §3.2), and a "Start from template" button on Super admin › Plans › New.
6. **Roles:** add the **Technician** default role (permission list in modules/repair.md). It is seeded only when `repair` is on.
7. **Payments purpose and reference:**
   - `payments.purpose` (`payment | deposit`), `payments.ref_type`, `payments.ref_id`;
   - `walletBalance` and "Apply from wallet" skip deposits; a `depositsHeld(contactId)` helper;
   - the contact header shows Deposits held when not zero.
8. **Attachments table** (there is none yet; only `attachment_url` columns): `attachments (business_id, entity, entity_id, kind, storage_key, content_type, size, created_by, created_at, deleted_at)` on top of `lib/files/storage.ts uploadFile`, with a staging upload (`entity = 'staging'`) that a save re-points in its transaction; deleting the record deletes its files through a job.
9. **Docs:** doc 17 row; release note for the super admin about modules on existing plans.

**Done when:**
- buying 3 phones with IMEIs, selling 1 by scan, returning it and transferring 1 to another shop all show correct serial status and history;
- the IMEI search finds the phone;
- a Mobile shop business created from Super admin has repair and used devices switched on, with the seeded data;
- a plan without `rental` greys it out in Settings › Modules;
- `pnpm typecheck` and `pnpm test` pass.

**Progress, 2026-11-12 — M0 built (screens follow `docs/mockups/serials-and-shop-types.html`):**
- Screens: IMEI scan box on purchase receive (`components/inventory/SerialEntry.tsx`, Confirm blocked until each phone line has one IMEI per unit); POS search takes an IMEI (`services/serial-actions.ts findSerialForSale`; one cart line per phone, qty locked at 1); Stock › IMEI / serials page (`/inventory/serials`, `services/serials.ts`); Settings › Business: kind of shop + module switches that grey out modules outside the plan (their stored switch is kept); Super admin › New business "Kind of shop" step with a plan warning; Plans › New "Start from a template".
- Still to do in M0 polish: the "which unit?" picker when a phone's product barcode is scanned instead of its IMEI; IMEI on the printed receipt; a parked POS bill forgets its IMEIs (FIFO picks the unit); IMEI tick boxes on the return screens and the transfer / adjustment forms (the services already take `serials`); the product page Serials tab (`productSerialList` is written).
- Done: `product_serials` + `product_serial_events` (migration 0030); serial logic lives in `services/stock.ts` (`receiveStock` / `issueStock` / `returnStock` take `serials`, each serial gets its own qty-1 layer, `syncSerials` keeps status in step with the layer) instead of a separate `services/serials.ts`; wired into purchase receive and return, sale post, sale return, cancel (`reverseDocumentStock`), adjustments, opening stock and transfers (send / receive keep each unit's cost). Helpers in `lib/serials.ts` (normalise, paste-list split, IMEI check digit). Registry `lib/modules/registry.ts` (the plan is a ceiling via `effectiveModules`), `lib/modules/shop-types.ts` + `applyShopType` on create, `lib/platform/plan-templates.ts`, `payments.purpose` / `ref_type` / `ref_id` with deposits left out of the wallet, settle and customer balances. Tests: `tests/serials.test.ts`, `tests/modules-registry.test.ts`.
- No backfill: nothing ever wrote `document_lines.serial_numbers`.
- Not enforced yet: a serialised product can still be sold without serials (FIFO picks the unit and `syncSerials` marks it). Turn on enforcement with the scan UI.
- **Done 2026-11-13 (M0 polish, Quikpair parity):** "Which unit?" picker (`components/inventory/UnitPicker.tsx`, `serials.ts unitsForSale`) on the POS and the sale form when a tracked product is added without its IMEI; Settings › Business › "Require serial when selling tracked products" (`pos.require_serial`, opt-in so shops that never recorded IMEIs keep selling) — when on, `sale-post.ts` refuses an untracked line (bills made from an order are let through: no picker there) and `return-post.ts` a return without the line's units; IMEI / S/N printed on A4, thermal, ESC/POS, the shared invoice and the new purchase print (`/print/purchases/[id]`); returns offer only the units of that line (`returnableUnits`, `components/inventory/ReturnUnits.tsx`), transfer / adjustment pick units at the shop; product page Serials section (`components/products/ProductSerials.tsx`) and the full `/inventory/serials` list (status, partial search, shop, product); fix a mistyped serial / IMEI 2 (`serial.edit`, audit log), add serials to stock already on hand (capped at the untracked qty, no qty change, `stock.ts attachSerialsToStock`), set damaged / lost / in stock by hand with a reason (a lost write-off goes through the adjustment service) — `services/serial-edit.ts`. A parked POS bill still forgets its IMEIs.
- Moved: `serial_holds` → M3 (rental holds); `products.is_used` → M2; `products.is_rentable`, `locations.is_rental_fleet` → M3; Technician role → M1 (needs `repair.*` keys); attachments table → M1 (first user is the repair job photos); `depositsHeld` and the contact header → M3.

### Build notes, 2026-11-12 — M1–M3 v1 (decisions taken while building)
- **Shared:** migration 0031 (`repair_jobs`, `repair_status_events`, `used_device_details`, `rental_rates`, `rental_orders`, `rental_lines`, `rental_bookings`, `rental_events`; `products.is_used / is_rentable / rental_tracking / rental_deposit`, `locations.is_rental_fleet`, `product_serials.margin_scheme`). Schema in `lib/db/schema/shop-modules.ts`. Keys `repair.* / used_devices.* / rental.*`, Technician role, series JOB- / UD- / RENT-, menus. `services/shop-common.ts`: service products ("Repair service", "Rental charges"), "Own shop" contact, advances (wallet) and deposits (held, applied, refunded). `stock.ts addCostToLayer`. `saleSchema.subType` gains `repair | rental`; those drafts are hidden from parked bills / drafts and the public `saveSale` refuses them.
- **Repair parts move stock at Deliver**, not when added (the bill is finalised through the normal sale path, which issues stock). Simpler and safe; the cost: parts on open jobs are not shown as work in progress. Internal (refurbish) jobs issue their parts as an adjustment at Deliver and add the cost to the phone.
- **Rental double-booking** is guarded in the service (row lock on the serial / the fleet stock level, overlap check counting overdue units until returned), not by a Postgres exclusion constraint (btree_gist is not available on every install, e.g. the desktop database).
- **Not in v1:** photos / attachments (ID-proof images, before/after photos), technician board, commissions on repair, WhatsApp Cloud auto-messages (click-to-chat links only), rental add-ons / swaps / maintenance holds / interim bills, margin-scheme GST on used phones (flag stored only), module reports and dashboard widgets (M4).
- **Known gaps (v1):** closed in v2 — see "completing M1–M4" below.

### Build notes, 2026-11-12 — completing M1–M4 (v2)
- **Shared attachments** (`attachments`, migration 0032; `services/attachments.ts`, `lib/attachment-actions.ts`, `components/shared/Attachments.tsx`): private bucket, signed links, images shrunk to 1600 px in the browser, 5 MB cap, per-module edit/view keys; a used phone's ID proof only reaches staff with `used_devices.view_seller`.
- **Migration 0033:** `rental_addons`, `rental_order_addons`, `serial_holds`, `rental_interim_bills`, `used_margin_lines`; rental columns `billed_until`, `quote_accepted_*`, `billed_rent/insurance`, `swapped_to_booking_id`, `bad_qty`, `note`. Repair keeps its new settings in `businesses.settings.repair` (no schema).
- **Margin scheme (D10):** taxable = max(0, price − buy price) at the line's own rates; refurbish cost is not in the tax base; a margin phone is its own line, qty 1. Wording on the receipt / A4 / public invoice ("Margin", rule 32(5) note) — confirm with a CA.
- **ID proof required (used phones):** a new buy is saved unlisted until the ID photo is uploaded; listing needs the photo; a sale is refused only for an unlisted phone, so phones bought before photos existed (already listed) stay sellable.
- **D3 changed:** repair parts still leave stock at Deliver (v1 decision kept).
- **Still open:** commission on money collected (`paid` / `payment_collected` bases), category overrides. Merged bills keep their original earners (2026-11-13, modules/commissions.md). Review fixes 2026-11-12: the capitalised refurbish no longer books a second stock ledger (stock is periodic; it was counted twice), interim / monthly rental bills now earn the rental's commission, the automatic monthly bill follows `monthlyBillDue` after a manual interim bill, signature files must carry their exact moment name, receipts keep the Tax line when a bill has no GST breakup, and network receipts respect the user's shops. (Closed 2026-11-12: **Technician commissions** — the commissions engine (modules/commissions.md, migration 0034): repair rules on `labour` / `bill_total` / `profit`, earned by the technician when the job is delivered, reversed by a return or a cancelled bill; rental rules on `bill_total` for whoever made the rental. **Signature capture** — the customer signs on screen at New job (optional), before Deliver and in the Hand over sheet; stored as attachment kind `signature` (`signature-<intake|delivery|handover>.png`), shown on the job page, the job card and the rental agreement; Settings › Repair "Customer must sign at delivery" and Settings › Rental "Customer must sign at hand over" make it required.) (Closed 2026-11-12: **WhatsApp Cloud auto-messages** — Settings › Messaging (`settings.whatsapp_api`), `services/whatsapp.ts`: repair received / needs approval / ready / delivered and rental quote / due back / overdue enqueue a `whatsapp_send` light job in the record's transaction (key per business + record + event), sent as an approved template through the Graph API, retried with back-off, result on the job / rental timeline; off by default, and while off the click-to-chat prompts stay. **Realtime board** — `services/repair-live.ts`: every repair action pings the job's location on a `repairs-…` topic (Supabase broadcast online, SSE on the desktop app); the board refetches through `boardCardsAction`, the list re-renders; 30 s poll when no live channel.) (Closed 2026-11-12 — see "rental & used-phone gaps" below: ESC/POS margin wording, GL booking of the capitalised refurbish, automatic monthly interim bills, add-ons on the New rental screen, bulk partial return.)

### Build notes, 2026-11-12 — rental & used-phone gaps
- **Automatic monthly interim bills:** the hourly `rental_daily` job (`rental-extras.ts autoMonthlyBillsTx`) bills every rental still out that has a line priced on the month tier, every 30 days from its start (`monthlyBillDue`: the latest passed boundary after `billed_until`, before the end — the last stretch stays on the final bill). It reuses `interimBillTx` (the rental's advance / wallet first, `walletPrefer` the rental), under the rental's row lock and its own savepoint, so a second run finds nothing due and one failure never stops the rest. The job acts as the person who made the rental with every permission; the timeline row says "Monthly bill (automatic)" with no user. Settings › Rental › "Bill monthly rentals every month by themselves" (`settings.rental.autoMonthlyBill`, default on). The rental page shows when the next one is due.
- **Add-ons on the New rental screen:** `saveRentalSchema.addons` (defined add-ons, or a typed one-off with `rental.edit_price`), priced by the server (`addonRowFor`, shared with the rental page's Add-ons card) and shown on the live quote; only on create — afterwards the Add-ons card changes them. Editing a rental re-prices per-tier add-ons.
- **Bulk partial return:** a take-back item takes `qty` (bulk only): the booking is split — what came back is returned (late fee / damage / write-off on that qty only), the rest stays `out` on a new booking of the same line, and the rental stays out. The Take back modal has "Back now" per bulk row and a tick-all box.
- **GL of the capitalised refurbish:** posts like any expense, once. Stock is periodic, so the phone's higher closing stock value offsets it until the phone sells (an earlier version also booked Dr `sys:stock_capitalised` / Cr the expense head, which counted it twice; removed in review). `reports/profit.ts` (FIFO cost of goods) skips capitalised expenses because there the cost is in the phone. Cancelling the expense does not take the cost back off the phone.
- **ESC/POS receipt:** `services/sale-receipt.ts saleReceiptText` (the receipt as printer text, through `print.ts renderBill`) prints "Used device · IMEI · Grade · Margin scheme" under a used line, the GST breakup without margin lines, and `MARGIN_SCHEME_NOTE`; `sales.ts printSaleOnNetworkPrinter` (`sale.print`) queues it as a `bill` print job on a network printer. No button on the screens yet.

### M1 — Repair (task list)
1. Mock-ups: New job, job page, deliver modal, repairs list, job card print, tracking page.
2. Migration: `repair_jobs`, `repair_status_events`, `repair_settings_lists`, `documents.stock_on_draft`, number sequence `repair`, pgcrypto key `REPAIR_LOCK_KEY` (secret).
3. Permissions (`repair.*`) and default roles → `pnpm db:seed`.
4. Services `repair.ts` and `repair-settings.ts`, plus the draft-sale-with-stock path in `documents.ts`, `sale-post.ts` and `stock.ts`.
5. Screens:
   - `/repairs` list (InfiniteTable, tabs, filters in the URL);
   - `/repairs/new`, `/repairs/[id]`, the deliver modal;
   - Settings › Repair;
   - POS more-menu "New job".
6. Print templates: job card A4 / 80 mm, device sticker; a local QR generator (`lib/qr.ts`, no network).
7. Public `/t/[token]` page under `(print)`; add it to the auth-proxy skip list; rate limit.
8. Message templates for repair events (click-to-chat).
9. Reports: Jobs summary, Repair profit, Parts used, Open jobs value, Advances held. Widget "Jobs in shop / Ready".
10. Tests `tests/repair.test.ts` (list in the module doc).

**Done when:** in the browser on the demo business, the story in §4 step 3 works end to end. Stock, the wallet, the sale and the commission are right. The tracking link shows the status and nothing private.

### M1b — Repair extras
- Technician board with Realtime.
- Commission basis `labour` and `profit` for module `repair` (modules/commissions.md).
- Re-entry flow.
- Estimate-overrun approval.
- Reports: Technician performance and Re-entry rate.

### M2 — Used devices (task list)
1. Mock-ups: Buy a phone, used list, device page, buy slip, price tag.
2. Migration: `used_device_details`, `used_device_questions` (seeded), `product_serials.margin_scheme`, `documents.capitalised`, number sequence `used_buy`.
3. `stock.addCostToLayer`, and the internal-job delivery path in `repair.ts` (cost onto the serial).
4. `services/used-devices.ts` (one-transaction buy, refurbish, return to seller, cancel buy).
5. Margin-scheme tax in `line-rates.ts` / `tax.ts` (taxable = max(0, price − buy_price)) and invoice wording.
6. Screens, the POS IMEI lookup showing grade and price, and the below-minimum override.
7. Reports: Used stock, Profit per device, Bought/sold, By brand, Buy register (KYC), Margin-scheme sales.
8. Tests `tests/used-devices.test.ts`.

**Done when:** §4 steps 4–6 work in the browser, and P&L, the stock value and GST figures agree with the device's own profit.

### M3 — Rental (task list)
1. Mock-ups: New rental, rental page (hand over / take back / settle), calendar, availability, product Rental tab.
2. Migration: `btree_gist`, rental tables (modules/rental.md), number sequence `rental`, fleet location seed.
3. `rental-pricing.ts` (pure, unit-tested first), `rental-availability.ts`, `rental.ts`, `rental-holds.ts`.
4. The daily job `rental.daily` on the VPS timer (overdue period extension, holds, reminders).
5. Screens: list, new, page, calendar (a virtualised grid), availability, product tab, Settings › Rental.
6. Print: quote, agreement, handover and return slips.
7. Reports: Summary, Utilisation, Overdue, Deposits held, Revenue by product, Damage & loss, Upcoming. Widget.
8. Tests `tests/rental-pricing.test.ts` and `tests/rental.test.ts`, including the parallel double-booking race.

**Done when:** §4 step 7 works in the browser, a second overlapping booking is impossible, the POS can't sell a fleet unit, and Deposits held matches the open deposit payments.

### M4 — Polish
- Dashboard default layouts per shop type.
- POS more-menu: New job, Buy phone, Rent out.
- Phone screens for technicians (job list and status buttons) and for rental hand-over / take-back (docs/24).
- WhatsApp Cloud API auto-messages through `enqueue()`.
- Rental interim bills for monthly rentals.
- The offline desktop node (docs/18): the new tables join sync like other tenant tables (append-only events; jobs and rentals carry `updated_at` for conflict checks).

## 6. Where the code goes

| Area | Services (`src/lib/services`) | Screens (`src/app/(app)`) | Other |
|---|---|---|---|
| Serials | `serials.ts`, changes in `stock.ts`, `purchase-post.ts`, `sale-post.ts`, `return-post.ts` | serial page under `products/serials/[id]`, scan fields in receive / POS | `tests/serials.test.ts` |
| Modules / plans | `business.ts`, `platform.ts` | `settings/modules`, `admin/plans` | `lib/modules/registry.ts`, `lib/platform/plan-templates.ts` |
| Repair | `repair.ts`, `repair-settings.ts` | `repairs/`, `repairs/new`, `repairs/[id]`, `repairs/board`, `settings/repair` | `(print)/t/[token]`, `lib/qr.ts`, `lib/reports/defs/repair-*.ts` |
| Used devices | `used-devices.ts` | `used-devices/`, `used-devices/buy`, `used-devices/[serialId]`, `settings/used-devices` | `lib/reports/defs/used-*.ts` |
| Rental | `rental.ts`, `rental-pricing.ts`, `rental-availability.ts`, `rental-holds.ts` | `rentals/`, `rentals/new`, `rentals/[id]`, `rentals/calendar`, `rentals/availability`, `settings/rental` | job `rental.daily`, `lib/reports/defs/rental-*.ts` |

All writes follow the house rules (CLAUDE.md):
- `action()` → Zod → `requirePermission` → service, inside a transaction;
- `AppError` for user errors;
- `nextNumber()` for numbers;
- stock only via `stock.ts`;
- `business_id` on every query.

## 7. Quikpair problems designed out (review checklist)

| # | Quikpair problem | Our rule |
|---|---|---|
| 1 | Public repair tracking searches phone numbers across all companies with no login | Token link per job, one business, no search, rate-limited |
| 2 | Many lookups not scoped by company (products, customers, add-ons, bookings, join-batch) | Every lookup filters `business_id`; tenant-isolation tests per module |
| 3 | Permission keys seeded but never checked on the server (repair edit/status/delivery/parts; rental view/collect/images) | Every action names its key in `action()`; the module gate comes from the key prefix |
| 4 | The client sends the rental price breakdown and the server saves it | Server-only pricing; override is a separate permission and logged |
| 5 | Rental never reduces stock, so the POS sells rented units | Fleet location; POS never sells from it |
| 6 | Overdue units look free; extensions skip the availability check | `period` grows while out; exclusion constraint; extend runs the same check |
| 7 | Same serial can be picked twice on confirm | Exclusion constraint |
| 8 | Kept deposit never becomes income; close ignores the held deposit | Deposit payments kept out of the wallet; allocating to the bill makes the charges income; close needs the deposit settled |
| 9 | Repair advance impossible before a price exists | Advance → wallet, applied at delivery |
| 10 | `delivered` status missing from the DB enum; `markAsDelivered` sets `completed` | One status list as a check constraint; one transition map |
| 11 | Delivered repairs still editable; used-device cost editable after sale | Closed records are read-only; corrections via returns |
| 12 | Used-device buy is several calls whose errors are hidden | One transaction |
| 13 | Used devices outside stock, purchases, GST and P&L | Purchase `used_buy` + serial with cost + normal sale |
| 14 | Lock codes in plain text | pgcrypto-encrypted, separate permission, audited reveal |
| 15 | Numbers built from the record id or a per-day count, not unique | `nextNumber()` with unique index |
| 16 | Return time defaults to UTC in the browser | Date-times built in the business timezone (`lib/dates`) |
| 17 | QR codes fetched from an outside service | Generated locally |
| 18 | Plan change wipes the company's modules; group and company copies disagree | One gate rule (§3.3), plan is a ceiling |
| 19 | Invoice and user limits defined but never enforced | Ours are already enforced (doc 19 L1) |

## 8. Risks and open points
- **Margin scheme rules**: confirm the exact treatment and invoice wording with the business's CA before release (M2).
- **Rental assets as stock**: fleet units are valued as stock, with no depreciation. Tell accountants. A fixed-asset register is out of scope.
- **Serial backfill**: old `serial_numbers` arrays may hold duplicates or typos. The backfill reports conflicts instead of failing, and an admin fixes them on a "Serial conflicts" page.
- **Draft bill moving stock** (repair): this is the one exception to "drafts move no stock". It is flagged on the document, and every report that reads drafts must ignore `stock_on_draft` for revenue (they already ignore drafts).
- **Offline desktop (docs/18)**: rentals' exclusion constraint works per database. Two offline PCs booking the same unit would conflict at sync. Rental booking is therefore **online-only or hub-only** (setups A/B); setup C PCs show rentals read-only.
- **Sizes are estimates**: each phase's mock-up review may change the scope.
