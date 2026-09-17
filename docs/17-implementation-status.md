# 17 — Implementation status

Living page: what is **built and verified**, what is designed but not built, and where the code lives. Update with every phase commit. Specs stay authoritative in `modules/*.md`; this page only tracks delivery. Last update: **2026-09-17**.

Live: https://billing-and-order-app.adamclientdata1.workers.dev (Cloudflare Workers + Supabase Mumbai, Hyperdrive `billing-db`). Demo logins: `pnpm db:seed:users` → `owner@demo.local` … `viewer@demo.local` / `Demo@12345`.

## By phase (docs/08)

| Phase | Status | Notes |
|---|---|---|
| 0 Foundation | ✅ done | tenant/auth/RBAC (344 keys, 7 roles), jobs table + cron, numbering, app shell, CI, Workers deploy |
| 1 Master data | ✅ done | business/locations/tax engine/units/brands/categories/attributes/warranties/price groups/customer groups/payment methods+accounts/expense categories; contacts (+addresses, "also a supplier/customer"); products (single/variable, price-group columns, kitchen flags); users & roles screens with per-user overrides |
| 2 Inventory & purchases | ✅ done | stock engine (ledger, FIFO/FEFO layers = batches, allocations, reversal), purchases (order → receive with batch/expiry/landed cost → pay → return), stock/history/batches screens, adjustments (reasons), transfers (send → receive with discrepancies), opening stock, expenses |
| 3 Sales & POS | 🟡 core done | POS (tiles, cart, customer, park, pay: cash/UPI/card/split/credit, receipt), sales list/view/cancel/receive payment, sales returns, contact ledger + receive/pay dues + public statement link, cash register. **Not yet:** non-POS invoice editor/quotations, sales-returns list page, drafts list |
| 3b Manufacturing | ✅ v1 done | recipes/BOM (multi-output, by-products, cost shares manual / by sale value / primary-only, ingredient groups, waste %, live cost preview, recursive cycle check, default recipe per product, duplicate), productions (from a recipe with batch multiplier **or ad-hoc — pick inputs and outputs directly**, draft → finalise, FIFO ingredient cost + production overhead → per-output unit cost with rounding remainder on the primary, actual yield / wasted, lot + expiry per output, stock shortage check per location, cancel = full reversal). Module toggle in Business settings. **Not yet:** production report / yield report, batch sheet print, auto-update product purchase price, product page "Produced by / Used in" tab, make-to-order link |
| 3c Sales orders & kitchen | 🟡 core flow verified | stations CRUD (`settings/kitchen-stations`), kitchen schema (stations, scopes, tickets, ticket lines, events, printers, print jobs, agents, tables, zones, screens, cancel reasons), services (`kitchen.ts`, `sales-orders.ts`, `print.ts`), KOT/bill plain-text renderers, product station assignment. POS order mode (type chips, send KOT, pending orders, collect balance on actual weight), **cutter screen** `/kds/[id]` (two-pane: queue left, one order right; weight from Web-Serial scale or on-screen keypad; confirm weight = in process (order line re-priced), Complete = ready to deliver, cancel item with confirmation zeroes the order line; Done clears; undo clear), `/kds` station picker, location switch in header, KDS auth = signed-in `kitchen.kds.access` **or** station PIN cookie, role landing (cutter → own KDS, no dashboard), permission-gated dashboard widgets, `/logout`. **Orders board** `/sales/orders` shows sales orders **and** direct-paid kitchen sales until **Delivered ✓** (Active / In kitchen / Ready / To deliver / Delivered filters, `delivery_status`+`delivered_at`); invoices raised from an order reuse the order's token and never create a second KOT; paid orders lock weights on the KDS (PAID badge). **Not yet:** dine-in tables / delivery details, print agent, station reassignment UI, upcoming-orders tab, kitchen reports, per-location kitchen settings |
| 3d Sharing & lanes | 🟡 partial | statement magic link + WhatsApp click-to-chat done; templates, share logs, PDF, lanes not started |
| 3e Commissions / wallets / serials | ⬜ | |
| 4 Reports & dashboard | ⬜ | dashboard has live counts + today's sales only |
| 5 Polish & launch | ⬜ | GST reports, offline-lite POS, print agent, migration from aipos, tests |

## Where things live

| Area | Service (`src/lib/services`) | Screens (`src/app/(app)`) |
|---|---|---|
| Auth / RBAC | `auth/session.ts` (1-query session), `auth/permissions.ts`, `roles.ts`, `users.ts` | `settings/users`, `settings/roles` |
| Masters (generic CRUD) | `crud/simple.ts` + `crud/configs` | `settings/*`, `products/{units,brands,categories,attributes,warranties,price-groups}`, `contacts/groups`, `payments/*` |
| Tax engine | `tax.ts`, `tax-rules.ts` | `settings/taxes*` |
| Contacts | `contacts.ts`, `ledger.ts` (ledger, settle, public token) | `contacts/*`, public `/s/[token]` |
| Products | `products.ts` | `products/*` |
| Documents core | `documents.ts` (line/total maths, insert, paid refresh, form parsing) | — |
| Stock engine | `stock.ts` (receiveStock / issueStock / reverseDocumentStock / lotsForLine) | — |
| Purchases | `purchases.ts` (+ returns), `purchase-options.ts` | `purchases/*` |
| Inventory | `inventory.ts` | `inventory/{stock,history,batches,adjustments,transfers,opening-stock}` |
| Expenses | `expenses.ts` | `expenses/*` |
| Sales / POS | `sales.ts` (saveSale, cancel, payments, returns, POS catalog, customers) | `pos`, `sales/*`, print `/print/sales/[id]` |
| Cash register | `register.ts` | `register` |
| Kitchen & Orders | `kitchen.ts` (resolve station, sendToKitchen, confirm qty, status rollup, token), `sales-orders.ts` (create, confirm, cancel, invoiceFromOrder), `print.ts` (job queue, KOT/bill formatters), `kitchen-actions.ts` (KDS actions) | `settings/kitchen-stations`, `settings/printers`, `sales/orders`, `kds/[stationId]`, `queue/[locationId]` |
| Manufacturing | `manufacturing.ts` (saveRecipe, listRecipes, getRecipe(+ForProduction), saveProduction, cancelProduction, listProductions, getProduction, manufacturingOptions, client loaders), `manufacturing-cost.ts` (allocateBatchCost, unit-tested) | `manufacturing/recipes`, `manufacturing/recipes/{new,[id]}`, `manufacturing/productions`, `manufacturing/productions/{new,[id],[id]/edit}` |
| Lists (infinite scroll) | `list-actions.ts` (one page per grid) | `components/tables/*` + `components/ui/InfiniteTable.tsx` |

## UI building blocks (see docs/16 §Desktop UI conventions)
`AppShell` (title bar · menu bar · sidebar · status bar · hotkeys · progress bar) · `EditorLayout` + `SideSection` (create/edit workspace) · `RecordHeader` (detail pages) · `InfiniteTable` (server-paged grids) · `RowActions` · `Modal` / `ConfirmDialog` · `toast()` · `SearchBox`/`Segmented`/`Stat`/skeletons.

## Data & ops facts
- Migrations: `drizzle/0000…0003` + `drizzle/custom/*.sql` (functions, RLS, type/status check) applied by `pnpm db:seed`.
- Workers runtime: DB client is created **per request** (`src/lib/db/client.ts`); Hyperdrive binding preferred over `DATABASE_URL`.
- Build: `pnpm build` = `opennextjs-cloudflare build` with `buildCommand` pinned to `next build` (never chain both — it recurses).
- Deploy: Cloudflare Workers Builds on push to `main`; GitHub Actions deploy job is secrets-gated (skips unless `CLOUDFLARE_API_TOKEN`/`ACCOUNT_ID` exist).

## Runtime limits (measured 2026-09-14)
- Warm request: 5–130 ms CPU. **First request on an isolate: 700–1,600 ms CPU** (Next.js route chunk evaluation) → sporadic **error 1102** on the Workers **Free** plan (10 ms CPU). Not fixable in app code; **Workers Paid ($5/mo, 30 s CPU)** removes it. Smart Placement enabled to cut DB round-trip wall time.
- Intl formatters are cached (`src/lib/format.ts`); grid links don't prefetch.

## Known gaps / follow-ups
- POS: no customer display yet. Scale: Web Serial on the KDS only (Chrome/Edge); POS counter scale not wired.
- Purchase/sale PDFs and email/WhatsApp *sending* (3d); only click-to-chat links today.
- Reports module (Phase 4); dashboard widgets.
- Settings → Business → *POS & billing* holds `pos.allow_overselling` (default **on**; next receipt absorbs the negative backlog from the new batch), `pos.require_register`, `pos.round_to_whole`.
- Order/kitchen/payment hardening (2026-09-17): invoicing an order is one locked transaction (no double bill); cancelled items are left off the bill; advance above the re-weighed total is refunded; credit bills stay "due" on the board; order advances and counter-billed orders go to the cashier's register; billed sales can't lose items at the station and cancelling one from the POS reverses stock (`sale.cancel`); weights must be > 0 and respect `qty_editable_in_kitchen` / tolerance; KDS Done needs every item ready; KDS PIN cookie is HMAC-signed with a 5-tries/15-min limit; queue display links are signed (`/queue/{id}?k=…`, today's tokens only); session-taking read helpers in `"use server"` files reject browser-supplied sessions (`assertServerSession`). Optional secret `APP_SECRET`.
- Kitchen ↔ POS ↔ board ↔ queue sync is push (2026-09-17): after a commit the server sends a data-free "changed" ping to the location's Supabase Realtime **broadcast** channel (`lib/live.ts`, topic `orders-{locationId}-{hmac}`); screens refetch via their own actions (`useLiveUpdates` in `lib/live-client.ts`). No timer polling at all: one re-sync after a socket reconnect or when a hidden tab returns; overlapping refreshes (own action + ping) collapse into one request.
- Hot-path indexes (`drizzle/0008_perf_indexes.sql`, applied 2026-09-17): open orders per location, payment allocations by document, payments by register, kitchen tickets by order, ticket lines by ticket.

## Full review, 2026-09-17 (code + plan)
Fixed in code (typecheck, 14 tests and `build:next` pass). **Needs applying to the database BEFORE this code runs anywhere: `pnpm db:migrate` (0009 + 0010 — 0010 adds `products.stock_from_*`, which the code now selects, and backfills return credit) then `pnpm db:seed` (custom/0003) — not run yet.**
- **Tenant isolation:** client-supplied `variationId` / `locationId` / `stationId` / tax category / payment method / account / group / category ids are validated against the session business (`insertDocument`, `insertLines`, `newDoc`, `addLine`, `resolveStation`, `assertRefs` in the CRUD layer and products, expenses). Stock layer queries filter by `business_id`. `updateContact` can no longer rewrite another business's addresses.
- **Money:** `advancePaid` / `fromOrder` are server-only (they skipped the credit gate); price and discount permissions (`pos.edit_price`, `pos.discount`, `sale.*`) are enforced in `assertPricing`, line discounts count toward the user's discount cap, header discount can't exceed the items total; payments, returns, settlements, register open/close and every purchase/transfer/production/expense state change take a row lock; `credit` methods are never recorded as money; refund-now is capped at what was received; cancelling a bill only voids payments that paid that bill alone (a shared settlement payment stays, as unallocated advance); cancelling the bill of an order cancels the order and clears its tickets; later payments / expenses carry the cashier's open register and the method's default account.
- **Stock:** returns skip non-stock products and non-resalable units never come back on hand; cancelling an oversold sale after a receipt keeps Σ layers = level (tested); purchase returns draw on every receipt layer of the line; stock history shows the newest 500 with a true running balance; supplier ledger / open bills now see `received` purchases.
- **Kitchen:** line status changes carry their precondition in the UPDATE; weight confirm / item cancel lock the order first (same order as billing); an order whose kitchen items were all cancelled is billable; `served` only via Done; Undo-clear is limited to 30 min and live orders; counter confirm works with `kitchen.confirm_from_counter`; PIN attempts are counted under a lock, per device, constant-time; KDS falls back to the PIN prompt when its cookie expires; queue display forgets tokens that left the board.
- **POS:** one submit at a time, the cart survives a dropped connection, and every cart carries an idempotency key (`findByClientKey`) so a retry returns the bill already posted; Esc no longer leaves the POS; hotkeys are off while a sheet is open; half-typed discounts don't crash the screen; resuming a parked bill asks before replacing the cart, keeps its customer, prices and kitchen context; back-office drafts billed at the counter keep their ex-tax pricing, shipping and other charges; the collect sheet follows the live order total; over-entered tenders are rejected (cash excess becomes change); one-tap Credit asks first; staff wording.
- **Platform:** unexpected errors never reach the browser (`action()`, routes, KDS); print claim/ack authenticate the agent (SHA-256 key), are business-scoped, single-statement, with a 2-minute re-issue; cron fails closed without its secret; health hides driver errors; `user.update` no longer grants roles / overrides / locations / other people's passwords, nobody edits their own access, only an Admin touches an Admin, the last Admin can't be removed; open redirect on login closed; security headers + `noindex`/no-referrer on public links; session-only actions now check a permission; document numbers, tokens and "today / this month" KPIs run on `businesses.time_zone`; live updates have a safety poll (30 s up / 8 s down) and coalesce ping floods; RLS enabled on every table, Data API roles are read-only (`custom/0003_lockdown.sql`).

Decided and built the same day (owner's choices):
- **Credit / debit notes clear their invoice.** A return's value first settles what is still owed on its parent (`documents.meta.creditApplied`, counted in `paid_total` by `refreshPaid` → `applyReturnCredit`); only the rest stays as the contact's open credit, so the outstanding-balance formula is unchanged. `paid_total` therefore means "settled", not "cash received" — money received is Σ `payment_allocations` (the refund caps use that). Migration 0009 backfills existing returns. Purchase refunds are capped at what was paid, like sale refunds.
- **Returns go back into the batches they were sold from**, last consumed first, at the cost they left with (`returnStock`, `stock_layer_allocations.qty_returned`); units sold below zero (no batch) come back as a new batch at the sold cost. Tested against the DB.
- **Pay first on a kitchen cart = advance.** "Pay" sends the order and records the money as an advance (change is shown); the cutter confirms the real weight and the bill is raised at hand-over for that weight — balance collected or excess refunded by `invoiceFromOrder`. "Pay & complete" still bills immediately. docs/16 §B2 is the rule; the "removed" note in sales-orders.md is obsolete.
- **Cut / prepared items draw stock from the raw product** (docs/15): Product → Stock → "Stock comes from" + "raw quantity used per 1 sold" (`products.stock_from_variation_id`, `stock_from_factor`). Selling 1.8 kg curry cut issues 1.8 × factor from Chicken (raw)'s FIFO batches at their real cost (so COGS is real), returns put it back there, the POS tile shows the raw stock ÷ factor, and the cut product itself is non-stock. **One-time setup: open each cut product and pick its raw product** — until then it behaves as before.

Still open:
- Header discount does not reduce taxable value per line (GST); customer-group discount and the location default price group are not applied; `kitchen.cancel_after_prep` / "add to stock" on cancel; KDS PIN stored in plaintext (settings form shows it); 56 px touch targets and the qty/weight keypad (docs/16 C3/C7); KOT printing is not wired (`enqueueJob` has no caller) and no screen creates print agents; Worker `scheduled()` handler is missing so cron jobs and `recomputeLevels` never run; docs 02/03/06 still describe the old tax model, enum and storage choices.
