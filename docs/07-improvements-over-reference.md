# 07 — Suggested Improvements over the Reference (UltimatePOS)

## Data model
| Reference problem | NextPOS change | Benefit |
|---|---|---|
| `transactions` has ~150 columns (restaurant, repair, HRM, manufacturing, ZATCA…) | Slim `documents` + `meta jsonb`; modules removed | Readable, fast, fewer nulls |
| `custom_field1..10` on contacts, `product_custom_field1..20`, `shipping_custom_field_1..5`, `additional_expense_key_1..4` | `custom_fields jsonb` + `custom_field_definitions`; `other_charges jsonb[]` | Unlimited fields, labelled, searchable |
| `variation_location_details.qty_available` mutated in place; `purchase_lines.quantity_sold/adjusted/returned` counters; mismatch "fix" tool exists because it drifts | Append-only `stock_movements` + cached `stock_levels` + `stock_layers`/`allocations` | Auditable stock, recompute anytime |
| `contacts.balance` counter | Derived `contact_balances` view | Never wrong |
| `transaction_payments.parent_id` for "pay contact due" | `payment_allocations` (many-to-many) | Real advance/credit handling, partial allocation |
| `invoice_schemes` + `reference_counts` with PHP-side `invoice_count+1` (race-prone) | `number_sequences` with row lock, FY reset, patterns | No duplicate invoice numbers |
| `invoice_layouts` with ~80 boolean/label columns | `template` + `config jsonb` | Add templates without migrations |
| Enum status stored as free `varchar` (`type`, `status`) | Postgres enums + type→status check | Integrity |
| `double(5,2)` for customer group amount | `numeric` everywhere | No float rounding |
| Location permission as `location.N` rows in `permissions` | `user_locations` table | Clean RBAC |
| Selling price group permission as `selling_price_group.N` | `price_group.access.{id}` + table | Same |
| Shipping address as one text blob | `contact_addresses` (billing/shipping) | Multi-address customers |
| No HSN code | `products.hsn_code` + GST reports by HSN | India compliance |
| Tax = flat rate or group on the product; no interstate logic | **Tax rules engine** (components + categories + rules by supply type/customer type/date), breakup stored per line | IGST/CGST/SGST automatic, rate changes by date, any country |
| Invoice layouts = fixed Blade templates + 80 boolean columns | **Admin-editable Liquid templates**, versions, per location/doc type/output assignment, print snapshot | New formats without deploys; old invoices print as they were |
| Categories `parent_id = 0` | nullable FK | Proper hierarchy |
| MySQL `LIKE` search | Postgres FTS + `pg_trgm` | Fast POS search |

## Functional
1. **Payment allocation & credit notes** — a sale return can sit as a credit note and offset the next invoice.
2. **Due dates & overdue** — computed from pay terms; ageing report (0–30/31–60/61–90/90+).
3. **Landed cost** — spread freight/other charges into layer cost (optional).
4. **FEFO** for expiry-managed products.
5. **Import wizards** with column mapping, preview, per-row errors, and re-run (reference imports fail whole-file).
6. **Bulk price update** by % per price group / category / brand with preview.
7. **Quotation → proforma → invoice** kept, plus **sales orders with reservation** (v2).
8. **Barcode labels** with configurable sticker sheets (keep reference `barcodes` idea as `label_templates` in settings jsonb).
9. **WhatsApp invoice share** (public link + PDF) and payment reminders for dues — fits your WhatsApp SaaS work.
10. **Audit trail** on everything, visible on each document's Activity tab.
11. **Register close with variance** by payment method, denominations counted.
12. **Saved list views**, column chooser, Excel export on every list and report.
13. **Idempotent POS submit** (client UUID) — no duplicate invoices on flaky networks.
14. **Undo-able cancel** (cancel reverses stock; document stays with number for audit).

15. **Manufacturing**: single `production` document instead of paired `production_purchase`/`production_sell`; **multi-output recipes** (oil + oil cake) with cost allocation — reference supports one output only; cost from real FIFO consumption; shortage check + PO creation; batch sheet with lot traceability; recipe snapshot per batch. (Details in modules/manufacturing.md.)

16. **Kitchen orders**: ticket-based KOT (only new/added/void lines print), station routing by product/category, print **queue + LAN print agent** (works from cloud hosting; reference needs the PHP server on the LAN), SSE instead of polling, per-line timestamps for performance reports, KDS device PIN login, customer token display.

## UX
- Keyboard-first line editor and POS (F-keys); ⌘K palette; inline create in comboboxes; side sheets instead of modals; detail pages instead of modal views; dark mode; mobile-friendly POS.
- Dashboard with actionable lists (dues today, low stock) rather than only charts.
- One consistent action menu per document; consistent status colours.

## Engineering
- Types shared end-to-end (Drizzle → Zod → forms).
- Reports as SQL views/queries with tests on fixture data (reference reports are 4,000 lines of PHP DataTables code).
- Postgres queue (pg-boss) — no Redis, no cron server.
- Migrations in CI; seed script creates demo business with sample data.
- Playwright e2e for: create product → purchase → sell → return → check stock & profit.

## Things to decide (your call)
| Decision | Options | Recommendation |
|---|---|---|
| ORM | Drizzle vs Prisma | Drizzle |
| Auth | — | **Decided: Supabase Auth** |
| Hosting | — | **Decided: Cloudflare Workers + Supabase** (doc 10) |
| Costing | FIFO default (as reference) vs AVCO | FIFO default, AVCO switch per business |
| IDs in URLs | numeric vs ULID | numeric internally, ULID `public_id` on documents |
| Multi-tenant | single DB + `business_id` (as reference) vs schema-per-tenant | single DB + RLS later |
| PDF | — | Cloudflare Browser Rendering (HTML → PDF → R2) |
| Thermal print | browser print vs QZ Tray | browser first, QZ Tray optional |
