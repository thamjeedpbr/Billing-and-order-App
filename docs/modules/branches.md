# Branch reports (main branch users)

For the people who run several branches: each module's figures, branch by branch.
**Built** 2026-12-28 as the report `/reports/branches` (Reports › Branch reports), like the approved mock-ups `docs/mockups/all-branches.html` and `docs/mockups/branch-targets.html` (targets and the first six tabs, 2026-12-29). Files: `src/lib/services/reports/branches.ts` (tabs, columns), `src/lib/services/branches.ts` (`branchScope`, summary figures), test `tests/branch-overview.test.ts`.

- **Screen:** one page in the standard report layout, a tab per module (Combined, Profit & loss, Sales, Repairs, Rental, Staff, Payments, Purchases, Expenses, Stock, Used devices). A tab shows only when its module is on and the user has the permission of its figures.
- **Who:** `location.overview`, by default the Admin only (2026-12-29); give it to others on their user (*Branches they can open*) or a role. A user sees **the branches they are given**: every branch with `location.access_all` or with every location ticked, else the locations ticked on their user (6 of 8 ticked = those 6, and totals of those 6). `report.view_all_locations` does not widen it.
- **Combined:** each module's total against its target, then a line per branch. *Total billed* is tax included; the Profit & loss income is before tax, so the two differ by the tax.
- **Sales:** final bills less returns, tax included, **without repair and rental bills** (each has its own tab, so sales + repairs + rental = everything billed, which is the dashboard's sales figure). A return follows its bill. Compared with the same days of the period before. **Customers owe:** what is open on final bills today, whatever the period.
- **Repairs:** at the start + received − completed − returned (unrepaired or cancelled, dated by the last change) = pending, for any dates; then pending now by status, by technician, and labour and profit. Refurbish jobs are left out.
- **Staff:** a line per person and branch. A sale counts for who made the bill, a repair for its technician. Totals equal the Sales and Repairs tabs. Rental bills are left out.
- **Payment collected:** money received less change and refunds given back, by method. Transfers between accounts, capital and loans are left out.
- **Profit & loss:** the statement with a column per branch, one for costs not tied to a branch and one for all (`moduleBreakdown` run per location, three at a time). A phone shows one column: the branch picked, or all.
- **Not tied to a branch:** rent for the whole business, payments without a shop, and a deleted branch's rows, so the lines add up to the business. Only someone with every branch sees this line.
- **Picker:** "All my branches (n)", or one of them. Asking for a branch that isn't theirs (in the address) is ignored: they get their own branches.
- **Links:** a branch name opens the module's own report for that branch and the same dates. Used devices and Rental don't link: their pages have no branch filter.
- **Print, CSV and the AI assistant** use the same run, so they show the same branches and figures. Phones get a card per branch.
- **After an update:** run `pnpm db:seed` (or `db:permissions`) so existing databases get `location.overview`.

## Targets

What a branch should reach in a month: sales, repairs completed, repair income, rental income, net profit; only for modules that are on. Files: `src/lib/branch-targets.ts` (which target counts, dates; pure), `src/lib/services/branch-targets.ts` (saving), `tests/branch-targets.test.ts`.

- **Set** in the location form (*Monthly targets*) or for all branches at once in Settings › Branch targets (`/settings/locations/targets`, also *Set targets* on the report). Empty = no target.
- **Repair time targets** are on the same settings page, one rule for every branch: modules/repair.md §Repair time targets.
- **Who:** `location.targets`, the Admin only by default; given to others, for their own branches.
- **Kept** in `locations.targets`: `{ from: { "2026-12": { sales: "850000.00" } }, only: { "2027-01": { … } } }`. `from` = every month from that one on, so a new target does not change past months; months before the first entry use the first one. `only` = one month's own target.
- **Bar:** the period's target (This month and This FY = to their last day; other dates by the day), how much is reached, and a mark where it should be today. *On track* / *Behind by* against the mark; *Reached*; *Short by* when the period is over.
- **Together,** only branches with a target count, on both sides; the bar then says "2 of 3 branches".
