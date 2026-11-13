# 14 — Ideas Adopted from Quikpair

Second reference: `~/Herd/Quikpair` (Laravel 12 API + Vue 3 PWA, repair-shop SaaS). Its repair / rent / used-device modules are planned separately in doc 25; the following are, and have been merged into NextPOS.

| Quikpair feature | Adopted as | Where |
|---|---|---|
| **Lanes** (van-sales routes, stops, reps, nearby customers, lane/rep report with sale-vs-collection axes) | Lanes module (+ trips, stop visits) | modules/lanes-field-sales.md |
| **Customer & supplier statements** (`CustomerStatementService`: carried-forward opening, sale/return/refund/payment rows, grouped payments as one row, wallet kept out of the balance, export window & row cap, permanent UUID public link, throttled) + WhatsApp sharing (text+link / PDF), message templates with fallback | Contacts §Statement + §Sharing (permanent `public_token` magic link + scoped links) | modules/contacts.md |
| **Staff commission system** — rules per user × module × basis (order total / paid / payment collected / profit), snapshotted ledger, sync-to-target deltas, payouts, pending balance | Commissions module | modules/commissions.md |
| **Customer / supplier wallets** — explicit ledger of money the business holds on a contact's behalf (advances, credit notes, deposits), `balance_after`, manual adjust with reason, "held totals" | `contact_wallet_transactions` — every unallocated payment / credit note / refund writes a wallet row; "Apply from wallet" on invoices; wallet balance on contact header | modules/contacts.md §Wallet, modules/payments.md §3 |
| **Payment groups** — one collection spread over many payables shares a `group_id` | already covered by `payment_allocations` (one payment, many documents) | modules/payments.md |
| **Account books reports** — Day book (all receipts & payments per day), Cash book, Bank book with running balances | added to reports | modules/reports.md (Payments group) |
| **Product serials** as a table with lifecycle (in_stock / sold / held / returned, linked to purchase & sale lines, holds) instead of a text array | `product_serials` table | modules/products.md §Serials |
| **Product cost batches (FIFO) + return reversal** | same as our `stock_layers` / allocations — confirms the design | 03 §6 |
| **Purchase `receive` step** (ordered → received) with files attached | already: purchase status + attachments | modules/purchases.md |
| **Returnable-items endpoint** (`sales/{id}/returnable-items`) | `returnableLines(documentId)` service | modules/returns.md |
| **Dashboard**: per-user **layout** (widget order/visibility), stats cached 3 min, revenue chart by period, **credit analysis** (who owes, ageing), pending payments, low stock, recent sales/expenses, top performers | Dashboard spec | modules/dashboard.md |
| **Module toggles per company** (`company.modules` JSON gating menus *and* permissions; plans define modules) | `businesses.enabled_modules jsonb`; permission check = `hasModule(prefix) && hasPermission` | 05, modules/settings.md |
| **Multi-branch switching** (user switches company/branch; `accessible` list) | location switcher + `user_locations` (already); group-level admin for multi-business owners → `business_groups` (v2 SaaS) | 02 |
| **Print templates per doc_type × format** stored per company | already: `document_templates` | modules/tax-and-invoice-templates.md |
| **Public sale / purchase pages by UUID** + print links | already: `share_links` | modules/contacts.md §Sharing |
| **Customer ID-proof images**, per-customer report page (sales, payments, pending) | `attachments` with `kind = id_proof`; contact Overview KPIs | modules/contacts.md |
| **Supplier opening-balance pay** endpoint, customer/supplier pending-payments list | pay contact due + open documents list (already) | modules/payments.md |
| **Recurring expenses "due" list**, expense statistics, top expenses | already in expenses module; add "Recurring due" list | modules/expenses.md |
| **Stock ageing** (how long stock has been sitting, by layer age), **stock valuation**, **stock movement** reports | Stock ageing added | modules/reports.md |
| **P&L with credit ageing** | ageing already; link from P&L | modules/reports.md |
| **Forgot password via WhatsApp OTP**, phone-number validation by country | Supabase Auth phone OTP / custom OTP via Cloud API (v1.5) | modules/settings.md |
| **PWA** (installable, offline indicator, version management, update prompt) | PWA shell in v1 (manifest, install prompt, offline banner); offline-lite POS queue per doc 13 | 13 |
| **Country/currency tables**, phone validation | `countries` seed (code, dial code, currency) for contacts & business | 03 |
| **SaaS layer**: plans, subscriptions, trial, superadmin, company groups, referral earnings | v2 (hosted SaaS offering) — not in the single-business v1 | 08 |
| **Rent, Repair, Used devices** | planned as optional modules (2026-11-12) | 25-repair-rental-used-devices.md, modules/repair.md, modules/used-devices.md, modules/rental.md |

## Design lessons taken
1. Attribute records from the **source model's own columns**, never from the logged-in user inside observers — branch switching and background jobs break `auth()`-based attribution. (Our services take `userId` explicitly.)
2. Reports: **two date axes** (sale date vs payment date) and **two people** (seller vs collector) — apply to lanes, commissions, dashboards.
3. Commission/ledger-style features should use **snapshot + signed delta** entries, not recalculation of history.
4. A new module needs: registry entry → permissions seeded → module enabled per business → default roles granted. Document this as our "add a module" checklist.
