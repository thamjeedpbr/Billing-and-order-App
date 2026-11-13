# 08 — Roadmap

> Delivery status is tracked in [17-implementation-status.md](17-implementation-status.md) (Phases 0–2 ✅, Phase 3 core ✅ as of 2026-09-14).

## Phase 0 — Foundation (week 1–2)
- Repo, Next.js 15 + `@opennextjs/cloudflare`, TS strict, Tailwind, shadcn, Drizzle, Supabase project (Mumbai) + local `supabase start`, Hyperdrive, R2, Queues, Supabase Auth + RBAC + RLS, GitHub Actions deploy (doc 10), app shell, ⌘K, DataTable component, NumberInput/Combobox/DateRange components, seed script.
- Tables: businesses, locations, users, roles, permissions, sessions, audit_logs, number_sequences, custom_field_definitions.

## Phase 1 — Master data (week 3–4)
- Settings: business, locations, tax rates (+groups), units (+sub-units), brands, categories, customer groups, payment accounts, invoice numbering, custom fields.
- Contacts CRUD, import, addresses, opening balance.
- Products CRUD (single/variable/combo), attribute sets, variations, images, racks, price groups & variation prices, discounts, labels, import, bulk edit.

## Phase 2 — Inventory & purchases (week 5–6)
- Stock engine (movements, levels, layers, FIFO allocation, reversal), opening stock, adjustments, transfers, stock history.
- Purchase orders, purchases (ordered/pending/received), purchase returns, supplier payments.
- Expenses: categories, entry with payments/attachments, recurring, approval (optional), expense report.

## Phase 3 — Sales & POS (week 7–9)
- Invoice screen with line editor, drafts, quotation/proforma → invoice, sales returns, credit limit, payments & allocations, pay contact due, receipts/PDF, public invoice link.
- POS screen (keyboard + touch), payment modal, suspend/recall, cash register open/close.

## Phase 3b — Manufacturing (week 9–10)
- Recipes/BOM with **multi-output** (primary + by-products, cost allocation), groups & live costing, production orders with actual yields (draft → finalise → stock in/out via stock engine), shortage check, batch sheet print, settings, production + ingredient consumption reports.

## Phase 3c — Kitchen orders (week 10–11)
- Stations, printers, print agent + job queue, send-to-kitchen on POS/sale, KOT rendering (ESC/POS), KDS stream + status actions, orders screen, token display, kitchen reports, settings.

## Phase 3d — Sharing & lanes (week 11–12)
- Message templates, share links + public invoice/statement pages, WhatsApp click-to-chat (text/PDF) for customer & supplier statements, invoices, receipts, reminders; share logs. Lanes: lanes/stops/reps, trips with stop visits, sell/collect at stop, lane report. Cloud API automation after the SaaS integration is ready.

## Phase 3e — Commissions, wallets, serials (week 12)
- Commission rules/ledger/payouts/report; contact wallets + apply-from-wallet; product serials with holds.

## Phase 4 — Reports & dashboard (week 12–13)
- All reports in `modules/reports.md`, Excel/PDF export, dashboard, notifications (low stock, dues).

## Phase 5 — Polish & launch (week 14)
- Go-live minimum from doc 13: IGST place-of-supply + GSTR-1 export, offline-lite POS queue, print agent packaged, UltimatePOS migration run & reconciled, restore drill, FIFO concurrency + tenant isolation tests, security review.
- Playwright e2e, performance pass (100k rows), backups, Sentry, docs, demo data, data migration script from UltimatePOS (see 09).

## Phase 9 — Shop-type modules (doc 25)
- **M0** serials table + IMEI scan everywhere, one module registry, shop types, plan templates, Technician role, deposit payments, attachments table.
- **M1** Repair (+ M1b board, commission basis, re-entry, estimate approval).
- **M2** Used devices (one-transaction buy, grade, refurbish, resell, margin scheme, KYC register).
- **M3** Rental (rates, bookings with exclusion constraint, fleet location, deposit, hand over / take back, calendar).
- **M4** widgets per shop type, POS shortcuts, phone screens, Cloud API messages, rental interim bills.

## v1.5
- WhatsApp share & reminders, email invoices, multi-currency purchases, warranties, ageing report, e-invoice/e-way bill (India) if needed.

## v2
- Offline POS (PWA + sync), sales orders with stock reservation, reward points, recurring invoices, double-entry accounting export, mobile app (React Native / Expo) using the same services via API routes.
