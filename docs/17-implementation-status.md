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
