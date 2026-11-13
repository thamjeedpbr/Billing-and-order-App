# Module — Reports

All reports: date range presets, location filter, export Excel/PDF, print, shareable URL with filters, permission per group. Built as SQL (views/CTEs), returning `{columns, rows, totals}` to a shared ReportTable component (sortable, sticky totals, drill-down links).

Reference: `ReportController` (routes `/reports/*`).

| Group | Report | Ref route | Columns / notes |
|---|---|---|---|
| **Sales** | Sales report (invoice-wise) | `sale-report` | date, invoice, customer, location, status, total, paid, due, payment methods, agent; filters customer group, agent, payment status |
| | Sales by item (item-wise sell) | `product-sell-report` | product, variation, customer, invoice, qty, unit price, discount, tax, subtotal; grouped variant by product/category/brand (`product-sell-grouped-report`, `product-sell-grouped-by`) |
| | Item sell with purchase (profit per line) | `product-sell-report-with-purchase`, `items-report` | sale line ↔ FIFO layer: purchase ref, cost, sale price, profit |
| | Trending products | `trending-products` | top N by qty/value, chart, filters category/brand/unit |
| | Customer group sales | `customer-group` | group, total sell |
| | Sales representative | `sales-representative-report` | per user: total sales, expenses, commission |
| | Quotations & drafts summary | new | conversion rate |
| | Sales returns | new | |
| **Purchases** | Purchase report | `purchase-report` | date, ref, supplier, status, total, paid, due |
| | Purchase by item | `product-purchase-report` | product, supplier, ref, qty, adjusted, cost, subtotal |
| | Purchase returns | new | |
| | Purchase requisitions: open by location/age/value, approval turnaround, requisition→PO→receipt lead time, requested vs approved vs received | new | |
| **Purchase & Sale summary** | Purchase & Sale | `purchase-sell` | totals: purchase, purchase inc tax, returns, due; sales, returns, due; net difference |
| **Stock** | Stock report | `stock-report` | per variation/location: qty, cost value, sale value, potential profit, sold, transferred, adjusted; totals |
| | Stock details / product stock details | `stock-details`, `product-stock-details` | |
| | Stock value (cost vs sale) | `get-stock-value`, `get-stock-by-sell-price` | dashboard cards |
| | Stock adjustment report | `stock-adjustment-report` | by reason / category (normal vs abnormal) / location / batch / user, value, recovered; wastage trend |
| | Stock count variance | new | counted vs expected by rack/category, shrinkage % |
| | Stock expiry | `stock-expiry` | layer, expiry, days left, qty; action remove |
| | Batch-wise stock (lot report) | `lot-report` | product · batch · mfg · expiry · days left · qty · value · sold/returned from batch |
| | Transfer requests: open by location/age, fulfilment time, approved vs received, rejections | new | |
| | Stock transfers / in-transit / discrepancies | `stock-transfers` | by status, location pair, batch |
| | Batch traceability | new | batch → purchases, sales (invoice/customer), transfers, adjustments |
| | Stock history (ledger) | `products/stock-history` | movements with running balance |
| | Opening/closing stock (by date) | `get-opening-stock` | |
| | Opening stock value by location/category; products without opening stock | new | go-live reconciliation |
| | Low stock | new | |
| | **Stock ageing** (Quikpair) | `stock-aging` | qty & value by age bucket of FIFO layers (0–30/31–90/91–180/180+ days), slow movers |
| **Contacts** | Customer & supplier summary | `customer-supplier` | contact, total purchase, total sell, opening balance, due, return due |
| | Contact ledger | `contacts/ledger` | statement with running balance, PDF |
| | Receivables ageing (0–30/31–60/61–90/90+) | new | |
| | Payables ageing | new | |
| **Payments** | **Day book** (Quikpair) | `account-books/day-book` | all receipts & payments per day, grouped, net flow |
| | **Cash book / Bank book** | `account-books/cash-book`, `bank-book` | per account, opening/closing, running balance |
| | Held totals (customer advances / supplier credits) | new | wallet balances |
| | Sell payment report | `sell-payment-report` | payment, invoice, method, account, amount |
| | Purchase payment report | `purchase-payment-report` | |
| | Payment account report | `account/payment-account-report` | all payments by account/method/contact/document |
| | Account ledger / statement | `account/{id}` | running balance, export |
| | **Cash flow** | `account/cash-flow` | per account: opening, inflows, outflows, closing by day/week/month |
| | **Balance sheet (simple)** | `account/balance-sheet` | accounts + receivables + stock vs payables |
| | **Trial balance (simple)** | `account/trial-balance` | Σ debits = Σ credits sanity view |
| | Unlinked payments, method-wise collection | new | |
| | Cash register report | `register-report` | per register: user, open/close, totals by method, variance |
| **Tax** | Tax report (input vs output) | `tax-report`, `tax-details` | output tax (sales), input tax (purchases), expense tax, net |
| | GST sales (by rate / HSN) | `gst-sales-report` | taxable value, CGST, SGST, IGST per invoice/line; HSN summary |
| | GST purchase | `gst-purchase-report` | |
| **Profit** | Profit / Loss | `profit-loss` | opening stock, closing stock, purchases, sales, returns, expenses, gross profit, net profit, by location |
| | Profit by product / category / brand / customer / invoice / date / location / agent | `get-profit/{by}` | tabs |
| **Manufacturing** | Production report | `manufacturing/report` | product, batches, produced qty, cost, avg unit cost, sold qty/value, remaining, profit |
| | Ingredient consumption | new | raw material, qty used, cost by period/product |
| | Production variance (recipe vs actual) | new | waste analysis |
| **Lanes** | Lane / rep collection report | Quikpair `/api/lanes/{id}/report` | sales, collected by method/account, stops visited/skipped, by lane/rep/customer |
| | Customer visit history / not visited in N days | new | |
| **Staff** | Staff commission report (Quikpair) | `commission/*` | earned by basis, reversed, payouts, pending per user; drill to entries |
| **Contacts (sharing)** | Share log & reminder effectiveness | new | shares by channel, reminders sent vs paid within 7 days |
| **Kitchen / delivery** | Sales by order type; delivery report (zone, rider, on-time, COD reconciliation) | new | |
| **Kitchen** | Kitchen performance | `restaurant` (none) | avg sent→ready per station/product/hour, late tickets, voids after send, tickets/hour |
| | Order type mix / table turnover | new | |
| **Repair** (module) | Jobs summary · Technician performance · Repair profit · Parts used · Open jobs value · Advances held · Re-entry rate | new (doc 25) | modules/repair.md §Reports; repair bills also appear in Sales / GST / P&L with filter "Sale type = Repair" |
| **Used devices** (module) | Used stock · Profit per device · Bought / sold · By brand / model · Buy register (KYC) · Margin-scheme sales | new | modules/used-devices.md §Reports |
| **Rental** (module) | Rental summary · Utilisation · Overdue · Deposits held · Revenue by product · Damage & loss · Upcoming | new | modules/rental.md §Reports |
| **Expenses** | Expense report | `expense-report` | by category, by user |
| **Activity** | Activity log | `activity-log` | who did what, when, diff |
| **Dashboard** | Sales last 30 days, last FY monthly, top products, dues lists, stock alerts | `home/*` | |

## Report engine notes
- Each report = `lib/services/reports/<name>.ts` exporting `run(filters): Promise<ReportResult>` + a Zod filter schema; page component reads filters from URL.
- Heavy reports (P&L, stock value at date) use `daily_sales_summary` and `stock_movements` window queries; consider materialised views refreshed every 15 min.
- Excel export via job if > 20k rows (email/download link when ready).

## What is built (2026-09-18)

**Engine** — `src/lib/reports/`: `types.ts` (`ReportDef` = slug, group, permission, optional module gate, dated/snapshot, default range, param selects, `run(session, filters) → {columns, rows, totals?, kpis?, note?, truncated?}`), `sql.ts` (`window()` = two *local* midnights for timestamptz columns — the DB session is UTC; `localDay()`; `locScope()` = chosen location, else the user's locations unless `location.access_all` / `report.view_all_locations`; `pick()` guards enum params; `optionRows()` for selects), `range.ts` (today / yesterday / 7 / 30 days / this month / FY from `fy_start_month` / all / custom from–to), `run.ts` (URL → filters, permission + module gate, sort), `format.ts` (sort, totals, CSV), `registry.ts`. One page renders every report: `/reports/[slug]` (`PageHeader` + `ReportToolbar` presets/from–to/location/params + KPI tiles + `ReportTable` with URL-driven sort and a sticky totals row), `/reports/[slug]/export` streams CSV (gated by `report.export`; raw numbers so spreadsheets can sum), `/print/reports/[slug]` is the A4 print view (auto-prints), `/reports` is the hub (only reports the user may open). Filters live in the URL, so any view is a shareable link. `pnpm report:probe <slug> [range=…] [from= to=] [locationId=] [param=value]` runs a report from the CLI as the demo owner — every report below was validated with it against the dev database.

**Reports** (slug — what it answers):
- Sales: `sales` (invoice-wise, status / payment status / source / customer group / user), `daily-sales`, `sales-items` (by product / variation / category / brand / customer / invoice / location / user / day, returns netted or excluded), `sales-profit` (revenue vs frozen FIFO cost, same groupings — this is the "profit by …" tabs), `trending-products`, `customer-groups`, `sales-reps` (sold by vs collected by vs expenses), `sales-returns`.
- Purchases: `purchases`, `purchase-items`, `purchase-returns`, `purchase-sale` (purchase & sale summary).
- Stock: `stock` (snapshot + window movements), `stock-value`, `stock-adjustments` (by reason / normal vs abnormal / location / user / product, loss − gain − recovered), `stock-expiry`, `batches` (lot report), `stock-transfers`, `stock-movements`, `stock-ageing` (0–30 / 31–90 / 91–180 / 180+), `low-stock`, `opening-stock`.
- Contacts: `customer-supplier`, `receivables-ageing`, `payables-ageing` (buckets by due date or document date). The contact ledger stays on the contact page.
- Payments: `payments`, `day-book`, `account-book` (cash book / bank book: per-account opening–in–out–closing, or one account's statement with a running balance), `cash-flow` (day / week / month), `collection-by-method`, `held-balances` (customer advances / supplier credits), `unlinked-payments`, `registers` (cash register variance).
- Tax: `tax` (output vs input per tax category, expenses counted as input), `gst-sales` and `gst-purchases` (by invoice / HSN / rate / party, CGST / SGST / IGST / CESS split from `document_lines.tax_breakup`).
- Profit: `profit-loss` (opening stock → purchases → closing stock → sales → COGS → gross profit → expenses & stock losses → net profit; stock from the ledger at FIFO cost), `profit-by-day`.
- Expenses: `expenses`, `expenses-by` (category / user / location / day / month).
- Manufacturing (module): `production`, `ingredient-consumption`, `production-variance`.
- Kitchen (module): `kitchen-performance` (station / product / hour / day, sent→ready minutes, late, voided), `order-types`.
- Lanes (module): `/reports/lanes` keeps its own tabbed page.
- Activity: `activity-log`.

**Rules every report follows**: business_id first; final documents only (purchases: received or partially received); credit notes netted where the report says so; COGS and stock value read the frozen ledger cost, never the latest purchase price (docs/06 §4); collections are credited to who took the money by `paid_at`, sales to who raised the invoice by `doc_date`; list reports cap at 2,000 rows and say so; every report carries a one-line note on what its figures mean.

**Not built**: dashboard widgets, Excel export via a job for >20k rows, the `daily_sales_summary` materialised view, quotation/draft conversion (no quotation editor yet), share log & reminder effectiveness, delivery report, customer visit history, staff commission report (module not built).

## Quikpair parity reports (2026-11-13) — `lib/services/reports/performance.ts`
`sales-performance` (vs the previous period of the same length; summary / products / customers), `purchase-performance` (summary / suppliers / products), `purchases-by-method`, `top-expenses`, `recurring-expenses` (seen in ≥ N months, avg per month, next due), `credit-aging` (0–30 / 31–60 / 61–90 / 90+ by bill age, credit limit and over-limit, walk-in left out), `top-performers` (staff by sales, credited to the sales agent else the biller). Previous period and buckets: `lib/reports/periods.ts`. Tests: `tests/products-parity.test.ts`.
