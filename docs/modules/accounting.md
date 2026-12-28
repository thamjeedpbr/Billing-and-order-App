# Module — Accounting (chart of accounts, double-entry ledger, journal, financial statements)

Built 2026-10-06. Tally-style books for a shop that bills in this app: every sale, return, purchase, expense, payment and journal is in the general ledger, and the Trial Balance, Profit & Loss and Balance Sheet come from it.

## Design: a derived ledger
The ledger is **computed in SQL** (`services/gl.ts` → `glSql` / `glView`) from what the app already records. It is not posted into a table. So it can't drift from the operational screens, and nothing has to "rebuild" it. Every source yields signed rows (+ debit, − credit) that sum to zero:

| Source | Debit | Credit |
|---|---|---|
| Sale (final) | Customer = grand total · Discount Allowed | Output tax per GST component · Delivery & Other Charges Collected · Round Off (±) · **Sales** = balancing figure (net taxable sales) |
| Sale return | Sales Return (balancing) · Output tax | Customer |
| Purchase (received / part received) | **Purchase** (balancing, freight included) · Input tax · Round Off (±) | Supplier · Discount Received |
| Purchase return | Supplier | Purchase Return · Input tax |
| Expense (final) | Expense head (net) · Input tax (a tax amount with no breakup → "Input Tax") | Expenses Payable |
| Asset bought (an expense with `asset_ledger_id`, expenses.md §Buying an asset) | Fixed Assets ledger (net) · Input tax | Expenses Payable |
| Payment in / out | Cash / bank account ↔ the other side | |
| Journal | as entered | as entered |
| Opening balances (contacts, payment accounts, chart ledgers) | ledger | Opening Balance Difference |

The other side of a payment is, in order: the chart ledger a Money-window row named (`payments.ledger_key`), Contra for a transfer, Expenses Payable when it paid an expense, the contact, otherwise Suspense. A walk-in sale debits the walk-in customer and its payment credits it back. Cancelled documents, deleted payments and cancelled journals post nothing.

**Stock is periodic.** No stock postings. Opening and closing stock come from the stock ledger (`stock_movements`, Σ qty × FIFO unit cost up to a date). Stock brought in as *opening stock* (no purchase behind it) is shown on the capital side, not counted as profit.

## Ledgers and keys (`lib/accounts/chart.ts`)
- `contact:<id>`: customer / supplier. A journal line names the side (`:c` / `:s`) so it lands on the right trade balance of a contact that is both.
- `account:<id>`: payment account. Cash-in-hand if its type or name says cash / drawer, else Bank Accounts.
- `expense:<id>`: expense head (Indirect Expenses).
- `ledger:<id>`: rows in the `ledgers` table. These are created on the chart: Capital, Drawings, Loans Taken, Other Income, Furniture & Equipment by default (seeded on first visit), plus any you add. Each has a group and an opening balance Dr / Cr.
- `tax:out:<component>` / `tax:in:<component>`: Duties & Taxes.
- `sys:<key>`: built-in ledgers. These are Sales, Sales Return, Purchase, Purchase Return, Delivery & Other Charges Collected, Discount Allowed / Received, Round Off, Expenses Payable, Contra, Suspense and Opening Balance Difference.

The groups (Tally-style) are fixed in code (`GROUPS`), with nature asset / liability / equity / income / expense and the trading flag for gross profit.

## Staff ledgers
Every staff member is a ledger, `staff:<userId>`. It sits under **Salary & Staff Payable** while in credit (salary due to them) and under **Staff Advances** while in debit (they owe us).
- **Expense for a staff member** (Money › Pay › staff › *Salary (paid now)* or *Other expense*, or an expense with "for user"): Dr expense head, Cr staff. Paying it: Dr staff, Cr cash. A salary paid on the spot therefore nets to 0 on their ledger, and both lines show on it.
- **Pay balance / advance** (Pay tab): Dr staff, Cr cash (`payments.ledger_key = staff:<id>`). This clears salary due or creates an advance. **Advance returned** (Receive tab): Dr cash, Cr staff.
- **Salary due:** a journal row Dr Salaries & wages, Cr the staff member. Staff are in the journal picker.
- **Post salaries** (button on `/accounts` and the Journal tab): pick the month, date and salary head, then enter an amount per active staff member. Each person's balance and last salary are shown; their last salary pre-fills the amount.
  - It creates one **unpaid salary expense per person** (`meta.salaryMonth`, "for" that person). In the books this is Dr salary head, Cr their staff ledger, and it also shows in Expenses and the expense reports.
  - Any advance they already took is set against the new salary (`applyStaffAdvance`).
  - A month can be posted only once per person.
  - Paying a staff member (*Pay balance / advance*) settles their oldest unpaid salary first (`allocateStaffPayment`); what is left stays an advance.
  - Cancelling a salary expense keeps the staff payments: they simply become the person's balance again.
- The Statement modal's staff statement is this ledger.

## Pay / Receive from a ledger
On `/accounts` rows and the ledger page, **↑ Pay** / **↓ Receive** open `/money?tab=pay|receive&party=<key>` with that ledger already in row 1 (`partyOptionForKey`). This works for customers / suppliers, cash / bank, expense heads (Pay only), staff and chart ledgers. Built-in and tax ledgers are adjusted by journal only.

## Fixed assets and depreciation (2026-12-26, migration 0108)
Accounts › **Fixed assets** (`/accounts/fixed-assets`; view `account.view`, change `account.chart.manage`) lists each asset with its cost, this month's depreciation and value now. Code: `lib/accounts/depreciation.ts` (the figures, also the form's preview), `services/fixed-assets.ts` (posting), tests `tests/depreciation.test.ts`.
- **On the list:** an asset bought in Expenses › Buy an asset, by itself; an older one with *Add an older asset* (its cost and the depreciation already charged). An older asset only goes on the list: its value is the opening balance of its ledger. The page says when a ledger and its assets on the list differ.
- **Methods:** *Same amount every month* (years of use) = (value left - value at the end) x this month / months left. *Reducing % a year* = value at the start of the financial year x rate / 12, never below the value at the end. *None*. The first month is charged by the day. The owner enters the accountant's years or %: there are no preset tax rates.
- **Posting:** job `depreciation_daily` posts every finished month still owed, and saving an asset does it at once. One journal a month, dated its last day: Dr `sys:depreciation` (Indirect Expenses), Cr the asset's ledger, a row per asset. `depreciation_entries` says which month of which asset a row is (one live entry per asset and month). These journals can't be cancelled from the Journal list.
- **Changes** count from the next month. *Work it out again from the start* takes the posted months back (reversing journals on the same days) and posts them again; refused when one of them is in a locked period.
- **Locked books:** nothing is posted into them. The page names the months left out; equal months spread the amount over the months left.
- **Removed or cancelled:** a reversing journal for each posted month, on that month's last day, or today when it is locked.
- **Who posts:** the website. A shop PC posts only when its licence has no cloud sync setup (`postsDepreciationHere`), so a month is never charged twice. A synced PC can set an asset up; the website posts it. A purchase and its asset share one uid, so both sides make the same row. A PC on an app version before 0108 takes both tables once more after its update (`lib/sync/client.ts`, refresh level 3).
- Reports › Profit is a management view without journals, so depreciation shows in Accounts › Profit & Loss only.
- Not included: selling or scrapping an asset.

## Journal (`/money?tab=journal`)
Numbers: journals (JV-) and receipt / payment vouchers (RV- / PV-) are unique across the business. They use one business-wide sequence, and a number already taken is skipped (`nextUniqueNumber`). They are numbered by their own date: a backdated entry in an earlier year takes the next free number of that year and leaves this year's counter alone (docs/06 §9).

**What a journal can name:** customers and suppliers on their own side (a contact that is both, either side), staff, chart ledgers, built-in ledgers and GST ledgers (to set off input against output). Review L5: Sales, Sales Return, Purchase and Purchase Return are **not** journalled; they move only with bills, so the registers add up to the books (`SYS_NOT_IN_JOURNAL`). A tax ledger must be "Tax", one of the business's tax components or a component its bills already carry (`knownTaxComponents`). A journal only settles tax: output tax may only be debited and input tax only credited (`assertTaxDirection`). Tax charged or claimed comes from bills and expenses. Cash / bank and expense heads are **not** journalled; use Money › Receive / Pay and Expenses, so the cash book and expense reports always show them. Keys are validated strictly (`assertLedgerKeys`).

SherAcc-style rows: Debit account · Credit account · Amount · Narration, saved as one **JV-{fy}-{seq}** voucher (`journals`, `journal_lines`, drizzle/0020), and cancellable. Accounts are picked with a type-ahead over parties (per side), cash / bank, chart ledgers, expense heads and built-in ledgers.
- **Customer paid our supplier directly:** Dr supplier, Cr customer. Both dues drop and cash is untouched.

Journals also count in the **trade balances**: `balanceSql` / `journalSideSql` (lists, KPIs), `customerBalanceSql` (sale screen, POS) and `contactLedger` (statement, public link, PDF). They show there as "Journal" rows.

## Money window
Receive / Pay rows can name a chart ledger: capital brought in, a loan taken / repaid, drawings, other income. The row posts a payment with no contact and `ledger_key`.

## Screens
- `/accounts`: Chart of accounts = Trial balance by group (opening · Dr · Cr · closing, Dr = Cr check), plus new / edit / delete chart ledger (`account.chart.manage`; delete only while unused).
- `/accounts/ledger?key=`: any ledger's statement with running balance; vouchers link to their documents. Entries load 100 at a time as you scroll (`ledgerLinesPage`); the running balance is worked out in SQL over the whole window, so each page carries the earlier pages' balance, and opening / Dr / Cr / closing above the grid are the whole window's.
- Many contacts: in the trial balance and the Balance Sheet a group shows at most `CONTACT_LINES` (100) customer / supplier ledgers one by one, the largest by balance and activity; the rest roll up into one "+ N more customers" line that opens the contact list sorted by due. Group totals and Dr = Cr always count every ledger.
- `/accounts/profit-loss`: Trading account (opening stock + purchases + direct expenses vs sales + direct incomes + closing stock → gross profit) and P&L account (indirect items → net profit). Groups open into ledgers.
- `/accounts/balance-sheet`: liabilities & capital (incl. profit to date) | assets (incl. closing stock). A customer in credit moves to *Advances from Customers*, a supplier in debit to *Advances to Suppliers*.
- Statement modal: a **Ledgers** group (chart and built-in ledgers). It loads 100 entries at a time ("Load more"; customers and suppliers newest first, back in time); totals are the whole period's, and CSV / PDF export the whole period. The Money window's ledger / staff cards read only the latest 6 entries (`ledgerStatement(…, { last: 6 })`).

## Permissions
`account.view` (chart, ledger statements), `account.chart.manage`, `account.journal.view / create / cancel`, `report.profit_loss`, `report.trial_balance`, `report.balance_sheet`. The Accountant role gets them with `account.*` / `report.*` (run `pnpm db:seed` to grant them to existing non-admin roles).

## Checking the books
`pnpm gl:probe [from=] [to=]` (read-only) prints Σ Dr = Σ Cr, every ledger's balance and each contact's GL balance against its statement balance, and the bills that don't add up (review M8, `services/doc-check.ts documentTotalsDrift`): grand total ≠ subtotal − discount + shipping + other charges + round off, Σ tax breakup ≠ tax amount, or Σ line totals ≠ subtotal. The nightly `stock_drift_check` job runs the same check for every business and logs `documents.totals_drift_detected`. Report only — a hit is a write outside `computeTotals` to look at.

## Dates and numbers
- **Dates:** a date picked on any form is stored on the business clock (`lib/dates.ts` `atLocalDate`). The server runs in UTC; before this fix, anything entered between 00:00 and 05:30 IST was stored on the next day.
- **Numbers:** JV / RV / PV are numbered by when they are entered, like every other document, so a backdated entry can't reset the year's sequence.

## Audit (2026-10-09)
- `pnpm gl:probe` reconciles the books on live data. It checks Dr = Cr; every contact against its statement; every cash/bank account against the cash & bank book; every expense head against its expenses; billed sales; unplaced money (no account / suspense / no party); and journals on deleted ledgers.
- **Reports aligned:** the Customer & supplier summary now includes journals and excludes expense-paying payments, matching the statement. The old Profit & Loss report now counts delivery / packing / other charges collected (it matches Accounts › P&L). Payment reports and account statements name staff, ledger and transfer payments.

## Audit fixes (2026-10-14)
- **Returns can be cancelled.** A credit note or debit note can be cancelled from the Returns card on its invoice or purchase (`return-post.ts` `cancelReturnTx`, permissions `sale.return.delete` / `purchase.return.delete`). Cancelling does three things:
  - stock goes back (this is blocked if a returned batch has since been used);
  - the parent lines become returnable again;
  - a refund made for that note alone is voided, and the credit it set against the bill is taken off.

  Once its returns are cancelled, an invoice can be cancelled or edited again.
- **Purchase returns follow the same rules as sales returns.** The refund method and account are checked against the business, "Credit" is refused, and the refund belongs to the open register. The debit note carries its share of the bill-level discount.
- **Lock books** (Accounts › Lock books, `account.lock_books`, `businesses.books_locked_until`): nothing dated on or before the lock date can be created, cancelled, edited or deleted. This covers bills, returns, expenses, purchase receipts and payments, vouchers, journals, wallet entries, and stock adjustments and productions. The check is `period-lock.ts` `assertOpenPeriod`, inside each transaction.
  - **Opening balances (2026-12-25):** they sit before every entry, so while any lock is on, the opening balance of a customer, supplier, cash / bank account or chart ledger can't be changed, and a new or imported one can't bring one in (`assertOpeningOpen`). A chart ledger with an opening balance can't be deleted, and one with an opening balance or an entry in the locked period can't move to another group (`chart-ledger-post.ts`). Chart ledger changes are in the audit log. Merging two duplicate customers still adds their opening balances together: the total doesn't change.
- **Receipt numbers.** Receive dues and Pay supplier on a contact create a Money-window voucher. Each receipt gets an RV / PV number from the same series (`money-post.ts` `stampVoucherTx`) and can be cancelled from the Money window.
- **Cash short / excess.** Closing a register whose counted cash differs from what was expected posts the difference to `sys:cash_short_excess` (Indirect Expenses), on the cash account the register used.
- **Dates.**
  - Contact statements use local days on the business clock, the same days as the ledger.
  - `datetime-local` values (purchase "Received on", payment "paid on") are read as business wall time, not as server UTC (`atLocalDate`).
- **Reports › Profit & Loss** (FIFO-cost management view):
  - expenses now exclude their input tax;
  - purchase discounts and round-off are included;
  - figures are computed in decimal.js.

  The books P&L remains Accounts › Profit & Loss.
- **A bill-level discount lowers GST** (GST §15(3)).
  - **New bills:** on new sales, purchases and orders, the discount's share comes off the tax too (`computeTotals`). The grand total is unchanged: taxable value and tax both drop by the same share. Lines keep their own figures; `documents.tax_amount` / `tax_breakup` are the tax charged.
  - **Ledger:** Discount Allowed / Received takes only the taxable part of the discount.
  - **Tax and GST reports:** these scale each line by the document's factor (tax_amount ÷ Σ line tax).
  - **A4 invoice:** shows Items total → Discount → Taxable value → Tax.
  - **Older bills** keep the old rule (factor 1), and so do their returns.
- `tests/accounts.test.ts` checks every step against the ledger: Σ debit = Σ credit, statement closing = GL contact balance, cancel paths, RV numbering and the lock.

## Review fixes (2026-12-04, high findings)
- **ZATCA advance invoices** (H2): a final `advance` document posts Dr customer, Cr output VAT for its tax; its refund credit note (`sub_type = 'refund'`) reverses that share; a bill that used the advance (`meta.zatcaPrepaid`) reverses the advance's VAT on the bill (Dr output VAT, Cr customer), so the VAT is counted once — when the money came in. Test: `tests/zatca-phase-b2.test.ts`.
- **Purchases bill what was received** (H1) and **one stock valuation** (H10): modules/purchases.md, modules/inventory.md.
- **Period lock** now covers payroll and settlement payouts (H5); **refund cap** and **supplier payments** (H4, H6): modules/payments.md, modules/purchases.md.
- **Capitalised costs** (H8, H9): refurbish parts move as `refurbish_out` (not a stock loss), and a production cost recorded as an expense is `capitalised`, so the FIFO P&L counts each once.

## Review fixes (2026-12-04, medium findings)
- **One customer balance** (M6): `customer-balance.ts customerBalanceSql` (POS due, credit limit, shop-front) is the statement's closing for a both-side contact too — a payable opening and payments on the supplier side are not on the customer's account. It still counts an investor's locked / invested money ("total with us", tests/investment-deals). The dashboard's aging and open-invoice lists stay invoice by invoice: they read open bills, not the balance.
- **Bills that add up** (M8): Checking the books, above.
- **Transfers** (M10): batches carry across at their own cost, transport is not added to stock, goods in transit count as stock, a short receipt is "Stock lost in transfer" — modules/inventory.md.
- **Track stock** (M11) brings past receipts in today as opening stock; **amount recovered** (M12) is a note, not income — modules/inventory.md.
- **Tax class frozen per line** (M13): `document_lines.tax_class` (std · zero · exempt · rc_goods · rc_services) is set when a line posts (`documents.ts freezeTaxClass`, `tax-class.ts`), and the VAT return reads it — renaming a category or changing a customer to export later does not move a filed line. Lines from before fall back to reading the category and contact. An expense's tax in a VAT business is the business's VAT component with its rate (`expense-post.ts expenseTaxBreakup`), so it posts to the same input-VAT ledger as purchases; GST businesses keep the plain "Tax" ledger (an expense does not say CGST + SGST or IGST). GST reverse charge is still not recorded (GSTR-3B 3.1(d) is 0).

## Not built yet
- Custom groups (the group list is fixed).
- An opening-balance entry grid (opening balances are set on contacts, payment accounts and chart ledgers).
- GL-based day book / cash book (the existing payment-based ones remain).
- Year-end closing (all reports work on date ranges; Lock books freezes a closed period). Deliberate (review L1): the balance sheet shows the profit to date, derived from the ledger each time (`balanceSheet` in accounts-reports.ts), so there is no closing entry to post or reverse.
- A scheduled integrity check.
- Customer advances held in journals are not part of the wallet figure.
- Journals are not set against individual bills, so ageing and the dashboard's "receivable" (open invoices) don't reflect them. Statements and balances do.
- Periodic stock timing: a purchase posts on its order date once received, and a cancelled sale / purchase leaves the books retroactively while its stock reversal is dated at cancel time. A past period's P&L can therefore differ slightly from what was shown before.
- A contact that is both customer and supplier: each side's trade balance counts the whole opening balance and all payments (predates the books).
