# 01 — Product Vision & Scope

## What we are building

**NextPOS**: a multi-location, multi-business (tenant-aware) inventory + billing + POS web application for small/medium trading businesses (wholesale + retail). Built with Next.js and PostgreSQL. Optimised for India (GST, ₹, HSN) but currency/tax-agnostic.

## Who uses it

| Persona | Needs |
|---|---|
| **Owner / Admin** | Dashboard, profit, dues, stock value, user & role control, settings |
| **Cashier (POS)** | Extremely fast billing: barcode scan → pay → print. Keyboard only. |
| **Sales staff / Back office** | Invoices, quotations, customer ledger, follow-ups on dues |
| **Purchase / Store keeper** | Purchase entry, GRN, supplier dues, stock adjustments, low-stock alerts |
| **Accountant** | Payment reports, GST reports, ledgers, export to Excel |

## Modules (v1 scope — "the basic modules")

1. **Contacts** — customers, suppliers, both; groups; ledger; opening balance; credit limit; pay terms; **share customer/supplier statements, invoices, receipts and reminders on WhatsApp** (click-to-chat text+link or PDF, Cloud API automation later), message templates, public statement links.
2. **Products** — single & variable products, variations (size/colour), units + sub-units, brands, categories (2-level), tax, SKU/barcode, images, HSN, alert qty, expiry, racks/rows.
3. **Pricing** — selling price groups (wholesale / retail / distributor …), per-variation group prices (fixed or % off), customer-group default price group, location default price group, scheduled discounts.
4. **Purchases** — purchase orders → purchases (received/pending/ordered), supplier returns, purchase payments, lot/expiry.
5. **Sales** — POS screen, standard invoice, quotation → proforma → invoice, drafts, sales returns, credit sales, partial payments, multi-method payment, print/PDF/WhatsApp share.
6. **Returns** — sales return (against invoice), purchase return (against purchase or combined/free-form).
7. **Inventory** — stock per location, stock adjustments, stock transfers between locations, opening stock, stock history per item.
8. **Expenses** — categorised expenses (2-level), payee/staff/lane attribution, attachments, unpaid/partial/paid via payment accounts, cash-register link, recurring expenses, optional approval workflow, expense reports & budgets. See `modules/expenses.md`.
9. **Payments** — receive / pay against invoices, pay contact due (allocate one payment across many invoices), payment accounts (cash / bank / UPI), cash register open/close.
10. **Reports** — see `modules/reports.md` (≈ 25 reports).
11. **Manufacturing (Production)** — recipes / bill of materials with **multiple outputs** (e.g. copra → coconut oil + oil cake, cost split by %, sale value, or primary-only), ingredient groups, production orders with actual yields per output, finished goods stocked at computed cost (ingredients + labour/overhead − waste), production / yield / ingredient-consumption reports. See `modules/manufacturing.md`.
12. **Kitchen Orders** — mark a sale/lines as kitchen order, route to stations, auto-print KOT to network thermal printers via a print agent, live Kitchen Display with status feedback (sent → preparing → ready → served), token display, kitchen performance reports. See `modules/kitchen-orders.md`.
13. **Staff commissions** — rules per user (order total / paid / payment collected / profit; % or fixed), automatic ledger, payouts, pending balance, staff commission report. See `modules/commissions.md`.
14. **Dashboard** — configurable widgets (KPIs, revenue chart, credit ageing, dues, low stock, top products/reps, production, kitchen, lanes). See `modules/dashboard.md`.
15. **Lanes (field sales)** — van-sales / collection routes: lanes with ordered customer stops, reps, trips with visit outcomes, sell & collect at each stop, nearby customers, lane/rep collection reports. See `modules/lanes-field-sales.md`.
16. **Access control** — permission for every action of every module (~300 keys), roles created in-app with a permission matrix, per-user overrides, location and own-only scopes, module toggles, service PIN. See `modules/permissions-roles.md`.
17. **Settings** — business, locations, tax rates, units, invoice numbering schemes, invoice templates, users, roles & permissions, custom fields.

### Kept from the reference, simplified
- Multi-location stock, FIFO costing, tax inclusive/exclusive prices, quotation/proforma flow, cash register.

### Dropped from v1 (reference has them; out of scope)
- **Excluded by decision:** ZATCA, WooCommerce, Repair, HRM/Essentials (attendance, leave, payroll), Projects, CRM, Asset management, Rent, Used devices, full restaurant (floor map, reservations, waiter timers). Deferred: reward points (v2), subscriptions/recurring invoices (v2).

### New in NextPOS (not in reference)
- Immutable **stock ledger** (`stock_movements`) — stock is derived, never "fixed".
- **Payment allocation** — one receipt can settle N invoices; unapplied credit is tracked.
- **Number sequences** with per-location/per-type/yearly reset, race-safe.
- **Custom fields as JSONB** with definitions (no `custom_field1..20`).
- **Audit log** on every write.
- **Print queue + print agent** for LAN thermal printers from a cloud-hosted app; real-time KDS via Supabase Realtime.
- CSV import wizards with preview, saved list views, bulk actions. (UI specifics deferred.)
- **Offline-tolerant POS** (queue sales locally, sync when back) — v2.
- WhatsApp sharing (statements, invoices, reminders) — v1 via click-to-chat, Cloud API automation ties into your existing WhatsApp SaaS work.

## Non-goals
- Not a full accounting ledger (no double-entry GL in v1). We expose enough (payments, dues, expenses, P&L summary) to hand to an accountant. Double-entry is a v2 add-on.
- Not an e-commerce storefront.

## Success criteria
- POS sale from scan to printed receipt in **< 5 seconds** and **zero mouse use**.
- Any list page renders **< 300 ms** at 100k rows (server-side pagination, indexed).
- Any report exports to Excel/PDF.
- New user can create a product, purchase it, and sell it in < 10 minutes without a manual.
