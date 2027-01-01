# Module — Dashboard

Reference: aipos `HomeController` (sales last 30 days, current FY monthly, product stock alerts, sales/purchase payment dues, `dashboard_configurations`), Quikpair `DashboardController` (stats cached 3 min, revenue chart by period, credit analysis, pending payments, low stock, recent sales/expenses, top performers, per-user layout).

## Widgets (each = one server function + one card; user can show/hide/reorder → `user_dashboard_layouts`)
| Widget | Data | Source |
|---|---|---|
| KPI tiles | today / this month vs previous: sales, purchases, expenses, gross profit, receivables, payables, stock value, cash in accounts | `daily_sales_summary`, `contact_balances`, `stock_report`, account balances |
| Revenue chart | sales (and optionally purchases, expenses, profit) by day/week/month for a period; per location | `daily_sales_summary` |
| Credit analysis | receivables by ageing bucket, top 10 debtors, overdue today, average days to pay | ageing view |
| Pending payments | invoices due/overdue (customers) and bills due (suppliers), sorted by due date, quick "Pay/Collect" | documents |
| Low stock / out of stock | items under alert qty at the selected location, quick "Create PO" or "Request from other location" | `stock_levels` |
| Approvals | pending requisitions / expenses / transfer requests awaiting me, SLA overdue | documents |
| Transfer requests | pending approvals (for source/approver), my open requests (for branch), overdue | documents |
| Expiring stock | layers expiring within N days | `stock_layers` |
| Recent sales / purchases / expenses | last 10 with status | documents |
| Top products / top customers / top reps | by qty or value for the period | sales views |
| Production today | batches planned/finalised, yield | production docs |
| Kitchen live | open tickets, late count | kitchen tickets |
| Lanes today | trips in progress, collected so far, stops left | trips |
| Repair (module) | jobs in shop, ready to deliver (with phone), overdue, received / delivered today, revenue this month | `repair_jobs` |
| Rental (module) | going out today, due back today, overdue, units out / total, deposits held | `rental_bookings`, deposit payments |
| Used phones (module) | in stock count and value, oldest in stock, sold this month with profit | `used_device_details`, serials |

Default layout per shop type (doc 25 M4): a Mobile shop starts with KPI tiles, Repair, Used phones, Low stock, Recent sales.
| Register | open registers, cash expected | registers |
| Jobs / system | failed jobs, printer offline, backup status | jobs, print agents |

## Rules
- Location switcher and date-range presets apply to all widgets; "All locations" for admins.
- Every widget is permission-gated (`dashboard.<widget>`), like Quikpair's dashboard permissions.
- Server-side cached for 3 minutes per (business, location, range) (Quikpair) — Cloudflare Cache API / KV keyed on those params.
- Layout stored per user (`user_dashboard_layouts jsonb`), with a business default set by admin (aipos `dashboard_configurations`).

## What is built (2026-09-21)
- **Service** `src/lib/services/dashboard.ts`: one function per widget. Figures reuse the owning report's rules (same statuses, local-midnight windows, `locScope`), so a tile equals the report it links to.
- **Filters**: range presets (today / 7 / 30 days / this month / 90 days / FY) drive the sales chart and top sellers; the location select drives every widget. Both live in the URL (`?range=&locationId=`).
- **Widgets** (`src/components/dashboard/widgets.tsx`, each in its own `<Suspense>`):
  | Widget | Key | Also needs |
  |---|---|---|
  | KPI tiles: sales today (vs yesterday), sales this month (vs same days last month), gross profit, purchases, expenses, to collect, to pay, stock value | `dashboard.widget.kpis` | per tile: `sale.view_all`/`report.sales`, `report.profit_loss`, `purchase.view_all`/`report.purchases`, `expense.view_all`/`report.expenses`, ageing / contact view, `report.stock_value` |
  | Sales chart: net sales per day (per week above 62 days, per month above 190), tooltip with bills and collected, table view | `widget.revenue` | sales |
  | Money to collect: ageing buckets and top 5 debtors | `widget.credit` | `report.ageing_receivable` |
  | Pending payments: oldest open invoices / supplier bills with days overdue | `widget.dues` | receivable or payable |
  | Stock alerts: low / out / expiring in 30 days | `widget.stock` | `report.stock` or `stock.view` |
  | Recent activity: last 8 sales / purchases / expenses | `widget.recent` | each type's `view_all` |
  | Top sellers: products by value and top customers | `widget.top` | `report.sales_items` or `report.sales` |
  | System & registers: failed / stuck / waiting jobs, open registers | `widget.system` | `settings.jobs.view` / `cash_register.view_all` |
- **Not yet:** per-user show / hide / reorder (`user_dashboard_layouts`), 3-minute cache, approvals, transfer requests, production / kitchen / lanes widgets.

## Home shortcuts (2026-12-28)
Settings › Home shortcuts (`/settings/home-shortcuts`, `settings.business`) chooses the big start keys at the top of Home and their order.
- **Default:** the standard six (Sell at counter, New bill, Receive payment, Make payment, Add expense, Buy stock) until a business saves its own choice.
- **What can be added:** every action in the Actions panel (repair job, rental, sales order, add product…) and the main module screens (repair jobs, technician board, rental calendar, attendance…). A module's shortcuts are offered only while it is on. The list is `lib/home-shortcuts.ts`; actions come from `nav.ts` `QUICK_NEW`, screens take their name, icon and permission from the menu.
- **1 to 8 shortcuts**, reached with the number keys 1–8. The first is the blue one.
- **For the whole business:** each person sees only the ones they may open. If that leaves none, they get the standard ones they may open.
- **Phones** have no POS: New bill stands in for Sell at counter, also when New bill itself was not chosen.
- Saved in `businesses.settings.homeShortcuts` as addresses, in order (empty = the standard six), so it syncs to the shop's PCs. No migration, no new permission. Test: `tests/home-shortcuts.test.ts`.
