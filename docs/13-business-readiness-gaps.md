# 13 — Business Readiness: Gaps Before a Live Shop Depends on It

The design (docs 01–12) is complete enough to build. This list is what still stands between "built" and "a running business can rely on it". Status column: **Designed** = in docs, needs building · **Partial** = mentioned, not designed · **Missing** = not in docs yet. Recommended phase is my suggestion; change as you decide.

## A. India compliance

| # | Gap | Status | Recommended | Notes |
|---|---|---|---|---|
| A1 | **Interstate GST**: IGST vs CGST/SGST by place of supply | **Designed** (modules/tax-and-invoice-templates.md — tax rules engine) | **v1** | state codes on locations/addresses, supply type resolved & frozen per document, breakup per line |
| A2 | **GSTR-1 / GSTR-3B export** (B2B, B2C large/small, CDNR, HSN summary sheets) in the government Excel/JSON layout | **Built 2026-11-24** (JSON, not the Excel template) | **v1** | modules/reports.md §GST returns; confirm with one real portal upload. Outside India the same engine runs VAT (tax-and-invoice-templates.md §Tax systems; ZATCA Phase 1 QR for Saudi, Phase 2 not built) |
| A3 | E-invoice (IRN via GSP) and e-way bill | Missing | v1.5 (only if turnover crosses the threshold) | Needs `documents.irn`, `ack_no`, signed QR on invoice |
| A4 | TDS/TCS on purchases/sales; RCM purchases | Missing | v2 | |
| A5 | HSN mandatory digits by turnover, invoice fields required by GST rules (place of supply, reverse charge flag) | Partial | v1 | Invoice template checklist |

## B. Operational must-haves

| # | Gap | Status | Recommended | Notes |
|---|---|---|---|---|
| B1 | **Offline-tolerant POS** — bill during internet outage, sync later | Partial (v2) | **v1-lite**: cart survives refresh + "queue completed sales in IndexedDB and sync with idempotency key"; full offline catalog/stock in v2 | Biggest real-world risk for a retail counter |
| B2 | **Print agent** (LAN program for IP thermal printers) | Designed (kitchen-orders.md) | v1 | Separate small app (Node/Go); must be built and packaged for Windows/Android box/Raspberry Pi |
| B3 | **Migration script from UltimatePOS** (`aipos` MySQL → NextPOS) with validation | Designed (doc 09 outline) | v1 (before go-live) | Years of data exist; run repeatedly until totals match |
| B4 | **Backup + tested restore** procedure | Partial (pg_dump to R2 in docs 10/11) | v1 | Write the restore runbook and do a timed restore drill |
| B5 | User manual / onboarding checklist, demo data | Missing | v1 | |
| B6 | Notifications beyond low-stock/dues (payment received, production finished, KOT failed, job failed) | Partial | v1 | Notification table + Realtime + optional WhatsApp |

## C. Money-handling edges

| # | Gap | Status | Recommended | Notes |
|---|---|---|---|---|
| C1 | **Multi-currency purchases** with FX gain/loss and foreign-currency supplier ledger (China imports) | Partial (`exchange_rate` only) | v1.5 | `documents.currency_code`, amounts in both currencies, realised FX on payment |
| C2 | Partial payment + partial return + credit note on one invoice | Designed | v1 | Needs explicit test cases before trusting it |
| C3 | **Tally / Zoho export** (XML/CSV of sales, purchases, payments, ledgers) so the accountant doesn't re-enter | Missing | v1.5 | Cheap substitute for double-entry |
| C4 | Cheque clearing status, bounced cheques | Partial | v1.5 | |
| C5 | Round-off and tax rounding rules verified against real invoices | Designed | v1 | Unit tests with known invoices from `aipos` |

## D. Non-functional

| # | Gap | Status | Recommended | Notes |
|---|---|---|---|---|
| D1 | **FIFO concurrency test** (two cashiers, same item, last unit) | Mentioned | v1 | Playwright/SQL test; `for update` on layers ordered by `received_at` |
| D2 | **Tenant isolation test** (Worker uses service role → no RLS in app path) | Mentioned | v1 | `withTenant()` wrapper + lint rule + test that every table query includes `business_id` |
| D3 | Load test: 100k products / 1M documents list & report timings | Missing | v1 | Target < 300 ms lists, < 3 s reports |
| D4 | Monitoring/alerts: printer offline, job failures, DB size near free-tier limit, error rate | Partial | v1 | Sentry + Workers Logs + a daily health WhatsApp |
| D5 | Security review: rate limiting on login/public invoice, signed R2 URLs, KDS PIN brute-force lockout, audit of permission checks | Partial | v1 | |
| D6 | Data retention/archival for `stock_movements`, `audit_logs`, `print_jobs` | Partial (purge + partition note) | v2 | |

## E. Intentionally out of scope (accepted)
Loyalty/reward points, subscriptions/recurring invoices, e-commerce storefront, HR/payroll, double-entry accounting, restaurant floor map & reservations, repair jobs.

## Go-live minimum (my recommendation)
A1, A2, B1-lite, B2, B3, B4, C2 tests, C5 tests, D1, D2, D5. Everything else after launch.
