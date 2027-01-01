# Module — Expenses

Reference: UltimatePOS `ExpenseController`, `transactions.type = 'expense'` (fields `expense_category_id`, `expense_sub_category_id`, `expense_for` (staff), `tax_id`, `document`, `is_recurring`, `recur_*`, `additional_notes`), `expense_categories` (parent/child, code), payments via `transaction_payments`, reports `expense-report`, `sales-representative-total-expense`. Quikpair: expenses with status workflow (`useExpenseStatus`), payment accounts.

## Purpose
Record money going out that is not a purchase of stock: rent, salaries, electricity, transport, fuel for the van, packing material, marketing, bank charges, etc. Feeds P&L, cash/bank account ledgers, register close, GST input (where applicable), and staff/lane reports.

## Features
1. **Expense entry** — date, location, category → sub-category, amount, tax (input GST via the tax engine, optional), payee (free text or a supplier contact), **expense for** (staff user — e.g. fuel advance to a rep; feeds rep reports), **lane/trip** (van running cost), reference no, notes, attachment (bill photo/PDF), payment: paid now (method + account) / unpaid (payable) / partial.
   - **Kind buttons** (2026-11-30): Add expense shows the *favourite* kinds (`expense_categories.is_favourite`) as buttons — by default Salaries & wages, Transport & fuel (travel), Rent, Food; the rest sit under **More kinds**. "Change buttons" (expense.categories.manage) toggles a kind in or out with a tap, as does the "Show as a button on Add expense" box under Settings › Expense categories. A kind added with "+ New kind" is a button. No favourites at all → every kind is a button. The POS expense sheet lists favourites first.
2. **Categories** — two-level tree with codes (e.g. `ADM-RENT`), active flag, optional mapping to an accounting head for Tally export.
3. **Recurring expenses** — interval (days/weeks/months/years), repetitions or end date, auto-create as *draft* or *final* on schedule (job runner), stop/pause.
4. **Approval workflow (optional, per business setting)** — draft → submitted → approved/rejected → paid; approvers and value thresholds from the shared `approval_rules` table (purchases.md §Requisitions); staff can submit their own (`expense.add_own`), approvers approve (`expense.approve`).
5. **Payments** — same `payments` + `payment_allocations` as purchases (direction `out`); unpaid expenses show in payables ageing; pay several expenses of one payee at once.
6. **Register link** — cash expenses paid from the POS drawer during an open register reduce expected cash at close (reference `cash_register_transactions` type `expense`).
7. **Imports / bulk** — CSV import (date, category, amount, account, note); duplicate detection by (date, amount, payee).
8. **Who, on the counter** — Simple POS › Add expense always offers an optional **Who** (search any customer, supplier or staff member), as the expense form's Paid to / Expense for: a contact is stored as `contact_id`, a staff member as `expense_for_user_id` (Money-window expense rows carry it as `payeeContactId` / `forUserId`). A salary / wage / staff head lists staff only and needs one. Naming who a paid expense went to moves no balance.
9. **On credit from the counter** — Simple POS › More › Add expense › **Credit**: nothing leaves the drawer; the expense goes on someone's account, like a credit sale. A supplier (or customer & supplier) is owed more and a customer owes less: the expense posts as usual (Cr Expenses Payable) plus a linked journal Dr Expenses Payable, Cr the contact (`meta.creditJournalId`), and counts as settled (`meta.onAccount` → `refreshPaid`) so it is never paid again from Expenses. A staff member gets an unpaid expense "for" them (Cr their staff ledger), cleared when they are paid; an advance they hold is set against it. Cancelling the expense cancels its journal; the journal can't be cancelled on its own, and the expense's amount / contact can't be edited (cancel and enter again). `services/expense-credit.ts`.
10. **Reports** — Expense report by category / sub-category / location / month / user / payee; expense vs budget (v1.5: `expense_budgets` per category per month); expenses in P&L; input-tax report; rep expense total (lanes).

## Buying an asset (2026-12-26)
Expenses › **Buy an asset** (`/expenses/buy-asset`) records something the shop keeps and uses (computer, furniture, vehicle) with its GST / VAT in one entry. Goods for sale are entered in Purchases.
- It is an `expense` document (EXP- number) with `documents.asset_ledger_id` (a ledger in the group Fixed Assets) in place of `expense_category_id`. Paying, unpaid, edit, cancel and Lock books work as for any expense; the permissions are the same (`expense.*`). "+ New asset type" adds a Fixed Assets ledger (`account.chart.manage`).
- Books: Dr the asset (price before tax), Dr Input tax, Cr Expenses Payable. **Tax** is entered only when it can be claimed back; otherwise it is part of the price.
- It is not a cost: left out of the profit reports, the expense reports, the dashboard's Expenses, "This month" and the staff activity report (`reports/sql.ts NOT_ASSET`). It stays **in** the tax reports (Tax report, GSTR-3B, VAT return), what is owed, payments and the register report.
- An asset can't become an expense or the other way round: cancel it and enter it again. It can't be put on a staff member's account. A ledger that assets were bought on can't be deleted, and it stays under Fixed Assets while it holds one.
- Sync: the asset ledger travels as its uid like any link. A shop PC on an app version before 0106 drops it (the asset shows there as a cost with no category); once updated, it takes the assets bought once more (`lib/sync/client.ts` REFRESH 2).
- A purchase is listed under Accounts › **Fixed assets** by itself, where the owner sets its depreciation (modules/accounting.md §Fixed assets). Its name there is the first line of the note, else the asset type. A later change of the price carries over; the type and a price below what is charged already are refused once depreciation is posted. Cancelling takes the asset off the list and its depreciation back.
- Not included: serial numbers of single assets, and selling or scrapping an asset.

## Data model (uses existing tables)
```sql
-- documents: type='expense', status final|draft|cancelled (+ 'submitted'|'approved'|'rejected' when approvals on),
--   contact_id = payee (optional), expense_category_id, expense_for_user_id, lane_id/trip_id, tax via document_line_taxes on a single pseudo-line or order-level,
--   grand_total, paid_total, payment_status, attachment_url, notes
alter table documents add column expense_sub_category_id bigint references expense_categories(id);
alter table documents add column payee_name text;                       -- when no contact
alter table documents add column approval_status text;                  -- null | submitted | approved | rejected
alter table documents add column approved_by bigint references users(id), add column approved_at timestamptz;
alter table documents add column is_recurring boolean not null default false,
                      add column recur_interval int, add column recur_unit text,      -- days|weeks|months|years
                      add column recur_repetitions int, add column recur_until date,
                      add column recur_parent_id bigint references documents(id), add column recur_next_at date, add column recur_stopped_at timestamptz;
alter table expense_categories add column is_active boolean not null default true, add column accounting_code text;
-- expense lines (optional itemisation: e.g. one bill with rent + maintenance): document_lines with product_id null
alter table document_lines alter column product_id drop not null, alter column variation_id drop not null;
alter table document_lines add column expense_category_id bigint references expense_categories(id);
```
Doc-type/status check constraint extended: `expense` → `draft, submitted, approved, rejected, final, cancelled`.

## Rules
- Only `final` (and `approved`→`final`) expenses hit P&L and account ledgers.
- Recurring: job `recurring_expenses_daily` creates the next occurrence when `recur_next_at <= today`, links `recur_parent_id`, advances `recur_next_at`; stops after repetitions/until.
- Cancelling a paid expense requires deleting/re-allocating its payments (permission `payment.delete`).
- Expense paid from register → `payments.cash_register_id` set; register close subtracts.
- Tax: expense with GST input → `document_line_taxes` rows; appears in input-tax and GSTR-3B ITC summary (flag `itc_eligible`).

## Permissions
`expense.view_all | view_own | add | add_own | edit | delete | approve | pay | categories.manage | report`.

## Services
`expenses.ts`: createExpense, updateExpense, submit/approve/reject, cancel, createRecurring/stopRecurring, runRecurring (job), importCsv, expenseReport(filters).
