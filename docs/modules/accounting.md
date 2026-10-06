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
- **Post salaries** (button on `/accounts` and the Journal tab, `components/money/PostSalaries.tsx`): pick the month, the date and the salary head, then enter an amount per active staff member. Each person's balance is shown, and the amount is pre-filled from the last salary posted to them. A person already posted this month is flagged, and their amount is left empty. The result is **one** journal, "Salary for <Month YYYY>", with a row per person: Dr salary head, Cr staff.
- The Statement modal's staff statement is this ledger.

## Pay / Receive from a ledger
On `/accounts` rows and the ledger page, **↑ Pay** / **↓ Receive** open `/money?tab=pay|receive&party=<key>` with that ledger already in row 1 (`partyOptionForKey`). This works for customers / suppliers, cash / bank, expense heads (Pay only), staff and chart ledgers. Built-in and tax ledgers are adjusted by journal only.

## Journal (`/money?tab=journal`)
Numbers: journals (JV-) and receipt / payment vouchers (RV- / PV-) are unique across the business. They use one business-wide sequence, and a number already taken is skipped (`nextUniqueNumber`).

SherAcc-style rows: Debit account · Credit account · Amount · Narration, saved as one **JV-{fy}-{seq}** voucher (`journals`, `journal_lines`, drizzle/0020), and cancellable. Accounts are picked with a type-ahead over parties (per side), cash / bank, chart ledgers, expense heads and built-in ledgers.
- **Customer paid our supplier directly:** Dr supplier, Cr customer. Both dues drop and cash is untouched.

Journals also count in the **trade balances**: `balanceSql` / `journalSideSql` (lists, KPIs), `customerBalanceSql` (sale screen, POS) and `contactLedger` (statement, public link, PDF). They show there as "Journal" rows.

## Money window
Receive / Pay rows can name a chart ledger: capital brought in, a loan taken / repaid, drawings, other income. The row posts a payment with no contact and `ledger_key`.

## Screens
- `/accounts`: Chart of accounts = Trial balance by group (opening · Dr · Cr · closing, Dr = Cr check), plus new / edit / delete chart ledger (`account.chart.manage`; delete only while unused).
- `/accounts/ledger?key=`: any ledger's statement with running balance; vouchers link to their documents.
- `/accounts/profit-loss`: Trading account (opening stock + purchases + direct expenses vs sales + direct incomes + closing stock → gross profit) and P&L account (indirect items → net profit). Groups open into ledgers.
- `/accounts/balance-sheet`: liabilities & capital (incl. profit to date) | assets (incl. closing stock). A customer in credit moves to *Advances from Customers*, a supplier in debit to *Advances to Suppliers*.
- Statement modal: a **Ledgers** group (chart and built-in ledgers).

## Permissions
`account.view` (chart, ledger statements), `account.chart.manage`, `account.journal.view / create / cancel`, `report.profit_loss`, `report.trial_balance`, `report.balance_sheet`. The Accountant role gets them with `account.*` / `report.*` (run `pnpm db:seed` to grant them to existing non-admin roles).

## Checking the books
`pnpm gl:probe [from=] [to=]` (read-only) prints Σ Dr = Σ Cr, every ledger's balance and each contact's GL balance against its statement balance.

## Not built yet
- Custom groups (the group list is fixed).
- An opening-balance entry grid (opening balances are set on contacts, payment accounts and chart ledgers).
- GL-based day book / cash book (the existing payment-based ones remain).
- Year-end closing (all reports work on date ranges).
- A scheduled integrity check.
- Customer advances held in journals are not part of the wallet figure.
