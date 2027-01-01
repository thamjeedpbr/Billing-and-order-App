# Module — Payments, Payment Methods, Payment Accounts, Cash Register

Reference (aipos): `TransactionPaymentController`, `AccountController` (+ `AccountReportsController`: balance sheet, trial balance, cash flow, payment account report, link account), `AccountTypeController`, `CashRegisterController`; tables `transaction_payments`, `payment_types` (business-defined methods: name, is_cash, is_online, active, position), `accounts` (name, account_number, account_type_id, note, is_closed), `account_types` (parent/child), `account_transactions` (type debit/credit, sub_type opening_balance/fund_transfer/deposit, linked to payment or transfer), `cash_registers`, `cash_register_transactions`; `Util::payment_types()` (cash, card, cheque, bank_transfer, other, custom_pay_1..7, advance) with labels from `business.custom_labels`.

## 1. Payment methods (how money moves)
Business-defined list, not a fixed enum (reference: hard-coded 5 + `custom_pay_1..7` + `payment_types` table → we merge into one table).

```sql
create table payment_methods (
  id bigint generated always as identity primary key,
  business_id bigint not null references businesses(id),
  name text not null,                        -- 'Cash', 'UPI', 'Card', 'Cheque', 'Bank transfer', 'Credit', 'Swiggy payout' ...
  code text not null,                        -- stable key: cash | card | upi | cheque | bank_transfer | credit | other | custom
  kind text not null default 'other',        -- cash | card | upi | bank | cheque | wallet | credit | other   (drives register & report grouping)
  is_cash boolean not null default false,    -- counts in cash register drawer
  requires_reference boolean not null default false,   -- cheque no / UTR / card txn id
  reference_label text,                      -- 'UTR', 'Cheque no.'
  allowed_in_pos boolean not null default true,
  allowed_in_purchase boolean not null default true,
  is_system boolean not null default false,  -- seeded rows can't be deleted, only deactivated
  is_active boolean not null default true,
  sort_order int not null default 0,
  options jsonb not null default '{}',       -- {charge_percent: 1.5} for card MDR, {gateway: 'razorpay'} ...
  deleted_at timestamptz
);
create unique index payment_methods_code_uq on payment_methods (business_id, code) where deleted_at is null;
-- payments.method (enum) → payments.payment_method_id bigint references payment_methods(id)
-- a branch's own methods and accounts: locations.default_payment_accounts (§3d)
```
Seeded per business: Cash (is_cash), Card, UPI, Bank transfer, Cheque, Credit (customer credit/advance applied), Other. Admin adds more (wallets, aggregator payouts, "Credit card EMI"). Per-method defaults: account, whether it opens in POS keypad, position in the POS payment modal. `advance` in the reference is not a method — it is a payment with no allocation (see §3).

## 2. Payment accounts (where money sits) — reference `accounts`
```sql
create table account_types (                 -- reference: account_types (2-level)
  id bigint generated always as identity primary key,
  business_id bigint not null references businesses(id),
  parent_id bigint references account_types(id),
  name text not null,                        -- Cash, Bank, In hand, Petty cash, Wallet, Payment gateway
  deleted_at timestamptz
);
create table payment_accounts (
  id bigint generated always as identity primary key,
  business_id bigint not null references businesses(id),
  location_id bigint references locations(id),        -- null = shared across locations
  name text not null, account_number text, bank_name text, ifsc text, upi_id text,
  account_type_id bigint references account_types(id),
  opening_balance numeric(18,4) not null default 0, opening_date date,
  note text,
  is_closed boolean not null default false,
  created_by bigint references users(id),
  created_at timestamptz not null default now(), updated_at timestamptz, deleted_at timestamptz
);
create table account_transactions (          -- reference: account_transactions (the account ledger)
  id bigint generated always as identity primary key,
  business_id bigint not null references businesses(id),
  account_id bigint not null references payment_accounts(id),
  type text not null,                        -- debit (money in) | credit (money out)
  sub_type text not null,                    -- opening_balance | payment | fund_transfer | deposit | withdrawal | adjustment | bank_charge | interest
  amount numeric(18,4) not null,
  operation_date timestamptz not null,
  payment_id bigint references payments(id),             -- when sub_type = payment
  transfer_id bigint,                                     -- pairs the two legs of a fund transfer
  reference_no text, note text,
  created_by bigint references users(id),
  created_at timestamptz not null default now(), deleted_at timestamptz
);
create index account_transactions_acc_idx on account_transactions (account_id, operation_date);
```
Every `payment` writes one `account_transactions` row automatically (in = debit, out = credit) — keeps the account ledger append-only and reconcilable. Balance = opening + Σ debit − Σ credit.

Features (all from the reference): list accounts with balance; **activate / close**; **deposit** (money in from outside: owner capital, loan, cash from safe); **withdrawal**; **fund transfer** between accounts (two legs, one `transfer_id`); edit/delete a manual account transaction (permission `account.edit_transaction`, `account.delete_transaction`); **link a payment to an account** after the fact (reference `link-account`) — "unlinked payments" list; account ledger with running balance; **bank reconciliation** (new, v1.5: mark transactions reconciled against a statement upload).

## 3. Payments & allocations
- `payments` (direction in/out, `payment_method_id`, `account_id`, amount, paid_at, reference, note, attachment, register id) + `payment_allocations` (many invoices per payment). Unallocated remainder = **advance**; "Apply advance" on the contact's open invoices (reference `is_advance` + `payment_for`).
- Add payment from sale/purchase/expense/contact; **pay contact due** auto-allocates oldest first (reference `pay-contact-due` with child payments); **change returned** at POS = payment with `is_change_return`.
- **Opening balance** (built 2026-09-28): a contact payment can clear the contact's opening balance; the part set against it is `payments.opening_amount` (drizzle/0015), so opening still owed = `contacts.opening_balance` − Σ `opening_amount` and advance = amount − opening_amount − Σ allocations. Order is **opening first, then oldest invoices/bills** by default — Settings → Business → Payments (`settings.payments.opening_first`, unset = on); the Collect / Pay sheet shows an "Opening balance first / Invoices first" switch when opening is owed. Invoices-first still puts any remainder on the opening balance before it becomes an advance.
- Edit/delete payment recomputes document `paid_total`/status and rewrites its `account_transactions` row.
- **Refunds**: `payments` with `is_refund`, `refund_of_payment_id`, direction out; limits per user (`max_refund_amount`, enforced by `services/refund-cap.ts` on a sale return refunded now, a price credit paid out, held money given back, a cancelled bill's payments reversed and a wallet withdrawal — automatic refunds such as an order deposit over its bill or a gateway refund are not capped; review H6), `payment.refund_override` for supervisors, original-method rule, refund slip, register impact; used by cancelled orders, sales returns and deposit returns.
- Card details (last 4, type, holder), cheque no. + cheque status (issued/cleared/bounced, v1.5), UTR for UPI/bank.
- Payment links (public `/s/[token]` with UPI intent/QR; gateway later) — reference `/pay/{token}`, `paid_through_link`, `gateway`.
- **Import payments** CSV (v1.5).

## 3a. Money window — Receive / Pay vouchers (built 2026-10-06)
`/money?tab=receive|pay` (dashboard chips **Receive payment** / **Make payment**, `payment.create`). One screen, Excel-style rows (`components/grid/useGridNav.ts` + `TypeAheadCell.tsx`): **who** (type-ahead over customers & suppliers, expense heads, staff, cash/bank accounts; "+ New expense head" quick-add) · **what** · amount · paid via (method · account) · ref/cheque · narration · balance after. Enter moves to the next cell, a new row starts by itself, Ctrl+Delete removes a row, Ctrl+S saves. The right panel follows the focused row: balance, advance held, open bills (oldest first), last entries.

| Who | Receive | Pay | Posts through |
|---|---|---|---|
| Customer | Against dues (opening/oldest first, excess → advance) · Advance only · Opening balance | Refund | `settleContactTx` (`advanceOnly`) / `refundContactTx` |
| Supplier | Refund from supplier | Against dues · Advance · Opening balance | same |
| Expense head | — | Expense (document created **and** paid in the row) | `createExpenseTx` (`expense-post.ts`) |
| Staff | — | Salary · Salary advance · Other — an expense under the category of that name (created on first use) with `expense_for_user_id` | `createExpenseTx` |
| Cash / bank account | Transfer from (party account → paid-via account) | Transfer to | `transferFundsTx`: two contact-less payments sharing `payments.transfer_id` |

All rows of a save are **one voucher** (`money_vouchers`, numbers `RV-{fy}-{seq}` / `PV-{fy}-{seq}`, drizzle/0019) in **one transaction**: a failing row rolls the whole voucher back and the error names the row. `payments.voucher_id` links each payment; expenses created by a voucher carry `documents.meta.voucherId`. **Cancel voucher** (`payment.delete`) soft-deletes its payments, reopens what they paid and cancels the expenses it created. Services: `money-post.ts` (posting, server-only), `money.ts` (actions: party search, side panel, entries of the day, statements).

**Method + account:** each row picks the method (cash, UPI, card, bank…) and then the account the money comes from or goes to. The account list is the method's linked accounts, or every open account when none is linked. It is pre-picked when there is exactly one (or it is the method's default); otherwise "— pick account —" must be chosen before saving.

**Statement button** (dashboard chip + Money header) opens one modal for every statement: customer / supplier (bill-wise, PDF/CSV via the contact statement export), expense head (all entries with running total), staff (salary, advances, other money given), cash / bank account (`paymentAccountStatement`; transfers labelled "Transfer in/out"). `partyStatement()` returns one shape (opening → rows → closing). It sends 100 entries at a time ("Load more"); totals are the whole period's. Every kind pages in SQL: customer / supplier via `contactLedger(…, { page })` (newest first), ledger and staff via `ledgerStatement`, cash / bank via `paymentAccountStatement(…, { page })` (the per-payment details are read only for the page), expense heads with a window-function running total; the Money window's contact and account cards read only the latest 6 (`{ last: 6 }`).

## 3b. Quick windows — Receive payment, Make payment, Add expense (built 2026-11-28)

- Any in-app link to `/money/receive`, `/money/pay` or `/expenses/new` (Home keys, Actions panel, menus, contact pages, the simple POS) opens that screen as a pop-up over the current page instead of a page of its own (`components/shell/QuickWindows.tsx`, store `lib/quick-windows.ts`). `?contact=<id>` picks that person. Save closes it and the page underneath refreshes; "Many payments at once" / "Full expense page" in its header still open the full pages. Reload, a new tab or a bookmark open the full page as before.
- Data comes from the same loader the pages use (`services/money-setup.ts` → `moneySetupFor`; `services/quick-windows.ts` checks the permission).
- **Minimise** (button or **Alt+M**) parks it in the dock with everything typed; one window of each kind at a time; opening another kind minimises the one showing. Quick windows live as long as the page — a reload closes them. The Money window ("Many payments at once") minimises to the dock the usual way (rows kept for the browser tab).
- **Esc / ✕** closes; when something is typed it asks first ("Close without saving"; Minimise keeps it). Clicking outside minimises when something is typed, else closes.
- **Keys:** Alt+R Receive payment · Alt+P Make payment · Alt+X Add expense (from any page, when the user may use them) · Alt+M minimise · Ctrl+S save · F3 search · in Make/Receive payment: type to search, ↓/Enter to pick, type the amount, Enter saves. While a window is open the global keys (and the POS's F-keys and Esc) act inside it, Tab stays inside it. Alt, not Ctrl+M: the desktop app's Window menu minimises the whole program with Ctrl+M on Windows.

## 3c. Multi-pay — one bill, several ways of paying (built 2026-12-15)

Mock-up: `docs/mockups/multi-pay.html`. Two ways in, the same window (`components/payments/MultiPay.tsx`):

1. **Type less, tap another method.** ₹1,000 bill, Cash, 100 → "₹900 left. Pay the rest with UPI / Card …" (or just tap UPI): the window opens with Cash 100 and UPI 900 filled in.
2. **➗ Multi-pay** beside the methods: every method in one list with an amount box, **+ Balance** puts what is left on that method, one button.

Rules (`lib/payments/multi-pay.ts`, shown and posted from the same sums):
- The amounts must cover the total. The rest may stay open only where it can be owed: a named customer's bill (goes on their account), a document's dues, a purchase.
- More than the total is refused, except cash from a customer (change to give back: the cash payment is net, the cash handed over is kept in `tendered` on bills) and a contact's dues (kept as an advance).
- Credit is never a row. Each method's usual account is picked; office screens can change it and add a reference.
- No amount typed yet: what is entered in the window becomes the amount.
- New bill: cash received that does not cover the bill blocks Save until the rest is paid another way (Part now still puts it on account).

Screens: Classic POS and every Collect / Pay window (`CollectPaymentModal`), Simple POS pay sheet, Receive / Pay money, Add expense, Buy stock; New bill and "Collect now" on an edited bill; Purchases; Add expense; Receive / Make payment; rental settle and interim bill; repair advance; used devices (buy, pay the seller); lanes and rounds. Forms use `MultiPayField` (button → window → list with Edit / Remove).

Posting: the form sends `split` (`paySplit` on form posts) and the service makes one payment per method with `payLinesOf()` (`lib/payments/split.ts`), in the same transaction, refusing amounts that do not add up. A purchase or an expense stays one document. At the counter a contact's money is one voucher with a row per method; an expense or salary is one row with several payments (`postRow`), and cancelling the voucher takes them all back.

One method only, as before: refunds and returns, rental deposits and advances, salary runs (Payroll, Salary due), commission payouts, investors, transfers between accounts. Tests: `tests/multi-pay.test.ts`, `tests/multi-pay-db.test.ts`, `tests/used-devices.test.ts`.

## 3d. Branch accounts — a branch on the master accounts, or its own (built 2026-12-31)
Settings › Branch payment accounts (`/settings/branch-accounts`, mock-up `docs/mockups/branch-payment-accounts.html`). Each branch either **uses the master accounts** (Settings › Payment methods, as before) or **sets up its own**: which methods it uses, and the account each one's money goes into. "+ New account" adds an account only that branch can use. *All branches* shows every branch side by side.

- **Stored** in `locations.default_payment_accounts` (no migration): `{ own, methods: [{ methodId, accountId, off }] }`. `accountId` null = where the master sends it; a method not listed follows the master. Going back to the master keeps the picks for next time.
- **Rules** (`lib/payments/branch-accounts.ts`, shared by screens and server): a method switched off is not offered and is refused; the branch's account is the method's usual one there; an account of a branch with its own setup is refused at every other branch. With no setup anywhere nothing changes. Credit has no account and is always kept.
- **Which branch:** the branch of the bill, purchase, expense, repair, rental or voucher. Money not tied to one (a contact's dues, wallet, payroll, settlements) uses the paying user's own branch (`payingBranch`). Transfers between accounts, online payments (Razorpay) and investors' money are not limited by it.
- **Only new payments** follow the setup. Past payments, edits of them and cancellations keep the account they had.
- **Shared bills** (`/i/…`) ask to be paid on the UPI ID of that branch's own UPI account, else the business's; none when the branch takes no UPI.
- **Guards:** at least one method besides Credit; an account a branch uses can't be closed, deleted or moved to another branch until that branch picks another.
- **Permission:** `account.methods.manage`, for the person's own branches; adding an account also needs `account.create`.
- **Tests:** `tests/branch-accounts.test.ts`, and the setup's ids across PCs in `tests/sync-links.test.ts`.

## 3e. Transfer money — with the reason for it (built 2026-12-31)
Accounts › Transfer money, Actions › Transfer money and the tile on Make payment (`/money/transfer?branch=`, mock-up `docs/mockups/daily-money-report.html`, "Transfer"). The reason comes first and decides which accounts can be picked (`lib/payments/transfers.ts`, shared by the screen and the server):

| Reason | From → to | What is posted |
|---|---|---|
| Self transfer | two accounts of the same branch | both legs at once (`transfer_id`) |
| To another branch | this branch → another branch's account | the money leaves now; it lands when that branch presses **Confirm**. Until then the books hold it in Transfers in Transit, and it can be **taken back** |
| Master account | own account ↔ a master account | both legs at once |
| Adjustment | one account, up or down, reason required | against `sys:cash_short_excess`, as a register that counts short. It does show in Profit & Loss |
| Profit sharing | account → an owner or partner, period required | against their ledger in the Capital group ("+ New person" makes one). Never an expense |

- **Stored** as one payment voucher (an upward adjustment is a receipt voucher) with `reason`, `to_location_id`, `to_account_id`, `confirmed_at`, `confirmed_by` on `money_vouchers` (migration 0120). Always dated now. Code: `services/transfers.ts`.
- **Accounts:** a branch with its own accounts moves those; a branch without any uses the master's. Someone who works in every branch can also adjust, or pay a share from, a master account. Two branches that both use the master accounts have nothing to send each other.
- **Balance:** no more than the account holds can leave it (the account row is locked, so two people can't spend the same money). An account whose opening balance was never set is put right with an Adjustment first. A branch's people are not shown what a master account holds.
- **Confirming:** needs `payment.create` and the receiving branch. Home shows "₹… sent to <branch> is waiting to be confirmed" until then. Once confirmed it is cancelled like any voucher, by someone who works in both branches.
- **Permissions:** `account.transfer` for the first three, `account.adjust`, `account.share_profit` (Manager and Accountant; roles that held `account.transfer` got both when they were added). Someone with none of them sees only what was sent to their branch.
- **Register:** the cash leg is on the open register of the cashier who does it, when the account is the one their branch's cash goes into, so the drawer does not close short.
- **Not limited by this:** a transfer row on "Many payments at once" still moves money straight away, without a reason.
- **Shop PCs:** two PCs offline at once could confirm and take back the same transfer; the second change is applied over the first, so check the In Transit ledger if that happens.
- **Tests:** `tests/transfers.test.ts`.

## 3f. Daily money report: start, close and verify the day (built 2026-12-31)
Reports › Daily money report, also in the Accounts menu and Actions › Start or close the day (`/reports/daily-money?branch=&date=&step=start|close|verify`, `?branch=all`; mock-up `docs/mockups/daily-money-report.html`). One branch on one day of the business's clock: its own accounts (opening, received, paid out, profit shared, moved, adjusted, closing; tap one for its entries), what it put into or took from the master accounts, the day's transfers and the daily check. "All branches" adds up every branch and shows how much of each master account came from which one. Print and CSV.

| Step | Who | What happens |
|---|---|---|
| Start | `account.day_count` | Counts the cash. It is compared with the last closing plus the cash entered since. The very first count has nothing to compare with, so it posts nothing |
| Close | `account.day_count` | Refused while a cash register of the branch is open. Counts the cash ("Count by notes" adds it up) and checks the day's receipts of every other method against the UPI app, card machine or bank. A difference needs a reason |
| Verify | `account.day_verify` | Marks it verified, or sends it back: the closing difference is taken off and staff count again (not once a later day has started) |
| Open again | `account.day_verify` | Unlocks a verified day for corrections. The count stays |

- **Stored** in `money_days`, one row per branch and day (migration 0122): the counts as they were (`checks`), the notes, and the entry each difference made. Code: `services/money-days.ts`, `services/day-lock.ts`, `lib/payments/money-day.ts`.
- **Cash differences** are posted against `sys:cash_short_excess` on the branch's cash account. A difference in UPI or card is only written down, nothing is posted.
- **The cash expected** is this branch's own cash from count to count, by the time it was entered, so branches sharing the master cash account do not see each other's money.
- **Lock:** nothing can be dated into a verified day of a branch, and its payments can't be changed or removed (`assertOpenPeriod` with the branch). A customer paying today is always served: money taken after closing is recorded and shown as "added after closing". Transfers wait for the next day once a branch has closed.
- **One at a time:** a day left open is closed before the next one starts. A branch that never starts a day sees the same report without the check, and nothing is locked.
- **Permissions:** `account.day_view`, `account.day_count` (also Cashier), `account.day_verify`. Roles that could close a register or transfer money got them when they were added. Someone who can only count sees the steps, not the accounts.
- **Shop PCs:** a day started on two PCs while both were offline becomes one, with the counts of the one changed last, and is listed on Conflicts. Cash differences posted by both stay in the books, so start and close a branch's day on one PC.
- **Tests:** `tests/money-days.test.ts`, `tests/sync-money-days.test.ts`.

## 4. Cash register
Open (opening cash) → all POS payments by `is_cash` methods tagged to the register → close: expected per method vs counted (denominations), variance, note; expenses paid from drawer subtract; **register report** per user/date (totals by method, refunds, expenses, opening/closing) — reference `register-report`, `cash_register_transactions` (we derive from `payments.cash_register_id` instead of a separate table).

**Counted once (2026-12-04, accounting review C3 / C4).** Every payment a cashier posts carries their open register:
POS bills, Receive / Pay dues (`settle-post.ts`), staff advances and ledger rows on a Money voucher (`money-post.ts`),
supplier payments (`payPurchaseTx`, unless the caller names a register or passes `null`), refunds and expenses. Only
transfer rows on a Money voucher stay off the register (both legs carry one method); Transfer money puts its cash leg on it (§3e). Cancelling a bill, a return or an expense, or
editing a walk-in bill down, never deletes or shrinks the original payment: `reversePaymentsTx`
(`services/payment-reverse.ts`) posts a mirror payment today on the current register (`refund_of_payment_id` → the
original), and both stay allocated to the cancelled document (an edit's `sale_revision` record), which `refreshPaid`
reads as 0 paid. So a closed register keeps its totals, a locked month does not move, and the close of the register the
money leaves from expects it. Test: `tests/cash-register-refunds.test.ts`.

**Register first (2027-01-01, docs/43 §3.6).** *Open the cash register before billing* is now in Settings › POS settings. It also covers orders, and is on for new companies. Opening can start from the balance of the branch's Cash in hand account (`cashInHand`) or a typed amount; it moves no money. Both POS screens open and close the register in place, and ask to close one left open from an earlier day or at sign-out.

**SALES on the POS** lists the counter's bills with Change payment (§Fix payment), Edit and Return.

## 5. Reports (reference names)
| Report | Reference | Content |
|---|---|---|
| Payment account report | `account/payment-account-report` | all payments in a period with account, method, contact, document; filter account/method; totals |
| Account ledger / statement | `account/{id}` | opening, debits, credits, running balance, export |
| **Cash flow** | `account/cash-flow` | per account per period: opening, inflows by sub_type/method, outflows, closing; daily/weekly/monthly |
| **Balance sheet (simple)** | `account/balance-sheet` | assets = account balances + receivables + stock value; liabilities = payables; equity = difference — a management view, not a statutory one |
| **Trial balance (simple)** | `account/trial-balance` | account balances, receivables, payables, capital/deposits — sanity check that Σ debits = Σ credits |
| Sell payment report / Purchase payment report | `reports/sell-payment-report`, `purchase-payment-report` | payments by customer/supplier, method, invoice |
| Cash register report | `reports/register-report` | |
| Unlinked payments | new | payments with no account (should be zero) |
| Method-wise collection | new | by method / day / location (feeds lanes & KDS reports) |

## 6. Settings
Payment methods (add/edit/order/activate), account types, accounts, default account per location per method, register denominations, allow "Credit" method in POS (needs `sale.credit`), MDR/charge % per method (auto-expense, v1.5).

## 7. Permissions
`payment.view|create|update|delete`, `payment.pay_contact_due`, `account.view|create|update|close|deposit|transfer|edit_transaction|delete_transaction|link`, `payment_method.manage`, `cash_register.open|close|view|view_all`, `report.accounts`.

## Reference mapping
`payment_types` + hard-coded methods + `custom_labels.payments` → `payment_methods`; `accounts` → `payment_accounts`; `account_types` → `account_types`; `account_transactions` → `account_transactions` (kept as the account ledger, now auto-written from payments); `transaction_payments` → `payments` + `payment_allocations`; `cash_register_transactions` → derived from `payments`; `AccountReportsController` reports → §5.

## Guards (review M1–M4)
- **Register** (M1): `openRegisterFor` reads the cashier's open register `FOR SHARE`, so a close (which locks it `FOR UPDATE`) waits for money being stamped on it and the next payment sees it closed.
- **One voucher per form** (M2): the Money window and the counter money sheets send a `clientKey` per form; a second submit with the same key gets the first voucher back (advisory lock + unique `money_vouchers (business_id, client_key)`).
- **Never over-allocated** (M3): constraint triggers on `payment_allocations` and `payments` (deferred to commit) refuse a payment whose allocations exceed its amount less its opening part.
- **Reasons and reversals** (M4): cancelling a voucher or deleting a supplier payment needs a reason (3+ characters), stored on `money_vouchers.cancel_reason` / `cancelled_by` and in the log. When an expense on a voucher is cancelled and its money given back, `money_vouchers.reversed_amount` grows, and the voucher lists the payment as "Given back".

## Edits and payouts (review H5, H7)
- Editing a wallet top-up or withdrawal needs `payment.update` (and the right to take or give back that money); the contact page shows the edit only to those who have it.
- A payroll payout (`payRunTx`) and a settlement payout (`paySettlementTx`) are dated in the business's time zone and refused when that day is in locked books.

## Fix payment (built 2026-12-31)
**Fix** next to a payment on a sale, a delivered repair job and a purchase (`services/payment-correct.ts`): method, account, amount, reference, with a reason (audit log `payment` / `corrected`, before and after).
- **Rights:** `payment.update` (sales, repairs); `purchase.edit_payment` + `payment.pay_supplier` (purchases). Within the person's edit limit, counted from when the payment was entered; Admin any time.
- **Register open, day not verified, month not locked:** the payment itself changes, so its old account drops, the new one rises, and the register expects the right cash.
- **Register closed, day verified (§3f) or month locked:** that day stays as it was. Today: the wrong payment is taken out of its account and the right one goes in. Neither entry is on a register, as no cash moved today. The wrong payment and its reversal are parked on a revision record, off the bill. If the close already posted a cash shortage or excess because of the mistake, that entry stays and is corrected by hand.
- **Amount:** never above what the bill needs. Lower leaves the rest due: `sale.credit_sale`, the credit limit, and never on a walk-in bill. Not when the bill has a return, or part of the money is used elsewhere (then method and account only).
- **Not here:** refunds, Money window vouchers (cancel the voucher), online payments, investors' money, an advance with a ZATCA advance invoice. An advance on an open repair job is corrected from the customer's Wallet.
