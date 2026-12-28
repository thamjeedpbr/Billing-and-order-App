# Branch reports (main branch users)

For the people who run several branches: each module's figures, branch by branch.
**Built** 2026-12-28 as the report `/reports/branches` (Reports › Branch reports), like the approved mock-up `docs/mockups/all-branches.html`. Files: `src/lib/services/reports/branches.ts` (tabs, columns), `src/lib/services/branches.ts` (`branchScope`, summary figures), test `tests/branch-overview.test.ts`.

- **Screen:** one page in the standard report layout, a tab per module (Summary, Sales, Repairs, Payments, Profit & loss, Purchases, Expenses, Stock, Used devices, Rental). A tab shows only when its module is on and the user has the permission of its figures.
- **Who:** `location.overview`. A user sees **the branches they are given**: every branch with `location.access_all`, else the locations ticked on their user (6 of 8 ticked = those 6, and totals of those 6). `report.view_all_locations` does not widen it.
- **Sales:** final bills less returns, tax included, as on the dashboard. **Customers owe:** what is open on final bills today, whatever the period.
- **Repairs:** received and delivered in the period; in the shop and overdue now; jobs by status (open now + closed in the period; a cancelled job is dated by its last change). Refurbish jobs are left out.
- **Payment collected:** money received less change and refunds given back, by method. Transfers between accounts, capital and loans are left out.
- **Profit:** the Profit & loss figures run for that branch (`moduleBreakdown` with its location).
- **Not tied to a branch:** rent for the whole business, payments without a shop, and a deleted branch's rows, so the lines add up to the business. Only someone with every branch sees this line.
- **Picker:** "All my branches (n)", or one of them. Asking for a branch that isn't theirs (in the address) is ignored: they get their own branches.
- **Links:** a branch name opens the module's own report for that branch and the same dates. Used devices and Rental don't link: their pages have no branch filter.
- **Print, CSV and the AI assistant** use the same run, so they show the same branches and figures. Phones get a card per branch.
- **After an update:** run `pnpm db:seed` (or `db:permissions`) so existing databases get `location.overview`.
