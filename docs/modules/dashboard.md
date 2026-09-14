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
| Register | open registers, cash expected | registers |
| Jobs / system | failed jobs, printer offline, backup status | jobs, print agents |

## Rules
- Location switcher and date-range presets apply to all widgets; "All locations" for admins.
- Every widget is permission-gated (`dashboard.<widget>`), like Quikpair's dashboard permissions.
- Server-side cached for 3 minutes per (business, location, range) (Quikpair) — Cloudflare Cache API / KV keyed on those params.
- Layout stored per user (`user_dashboard_layouts jsonb`), with a business default set by admin (aipos `dashboard_configurations`).
