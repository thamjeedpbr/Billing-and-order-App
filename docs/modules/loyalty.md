# Module — Customer loyalty points (plan, 2026-12-07)

Status: **L1 (earning) is built** (docs/17), with a rate for repairs since 2026-12-28 (§5a). **Paying with points is built** for repair bills (§6a), on the POS (§6b) and on the sale screen and saved bills (§6c), all 2027-01-01; L3–L5 are still a plan. Decisions in §11 settled 2026-12-07 (the recommended answers). Mock-up: `docs/mockups/loyalty.html`.

Customers earn points on what they buy, see them on the bill, at the counter and in the online store, and spend them:
on a bill, or by moving them into their wallet as money. Each business sets its own rates, and can give more (or no)
points on some categories.

Optional module `loyalty` ("Loyalty points"), switched on per business in Settings › Modules like any other
(`lib/modules/registry.ts`). With it off nothing below shows, nothing is earned, and the Store API answers `404` for the
loyalty endpoints. Switching it off later keeps the points ledger; switching it back on carries on from there.

## 1. Words

| Word | Meaning |
|---|---|
| **Points** | What the customer holds. Whole numbers or 2 decimals (setting); stored `numeric(18,4)`. |
| **Point value** | What 1 point is worth when spent, in the business's currency (e.g. 1 point = ₹1, or = ₹0.25). |
| **Earn rule** | "X points for every Y spent". One for the whole business, plus optional category rules. |
| **Redeem** | Spend points on a bill: they pay part of it, at the point value. Staff word on the POS: **Points**. |
| **To wallet** | Turn points into money in the customer's wallet (the advances in `customer-balance.ts walletBalance`). |

## 2. Settings (Settings › Loyalty, permission `loyalty.settings`)

Stored in `businesses.settings.loyalty` (JSON) except category rules (table, §4).

**Earning**
- **Base rate**: `earnPoints` points for every `earnPer` spent — e.g. 1 point for every ₹100. A bill of ₹1,050 gives
  10.5 → rounded by **Rounding**: down to whole points (default) / to 2 decimals.
- **Counted amount**: bill total **before tax, after discounts** (default) / total with tax. Delivery charges, rental
  deposits, gift-card / advance lines never count. The part paid with points never earns points.
- **Earn when**: the bill is **finalised** (default) / the bill is **fully paid** (credit customers earn only once they
  pay; part-paid bills earn nothing until fully paid).
- **Minimum bill** for earning (optional) — below it the bill earns nothing.
- **Which bills**: counter + POS + online orders (default all); per sale channel switches (counter / POS / online /
  lanes / repair / rental).
- **Who**: any named customer (default). Walk-in never earns. Optional: only customers marked "Loyalty member"
  (`contacts.loyalty_member`), so a shop can enrol people on request.

**Spending**
- **Point value**: 1 point = `pointValue` (e.g. 1.00).
- **Points needed before they can redeem** (e.g. 100, or 1,000): below this the customer only sees their points;
  there is no way to pay with them. Once the balance reaches it they can redeem, any amount up to the balance (and
  the max share below). Also **Redeem in steps of** (e.g. 10; 1 = any amount).
- **Max share of a bill paid with points** (e.g. 50 %). 100 % allowed.
- **Allow transfer to wallet**: off (default) / on. With on: **minimum points to transfer**, and whether the customer may do
  it themselves in the online store, or only staff.
- **Expiry**: never (default) / after N months from the day they were earned. Oldest points are spent first.

**Promotions** (optional, later phase): a date range with a multiplier ("double points this weekend") — an earn rule
with `valid_from` / `valid_to` (§4) covers it.

## 3. Category rules

A table under the base rate: **Category** (and optional sub-category) · **points for every amount** · **Mode** ·
**From / To dates** · Active.

- **Mode = Replace** (default): lines in that category earn at this rate instead of the base rate. A rate of 0 =
  "this category earns no points" (e.g. cigarettes, gold coins, recharges).
- **Mode = Extra**: earn the base rate **and** this one on top (e.g. +2 points per ₹100 on accessories).
- Most specific wins: product's sub-category rule → its category rule → base rate. Two active rules for the same
  category and dates are refused.
- The bill-level header discount is spread over the lines by value (as tax does) before the per-line count.
- Each line's points are added, then the bill total is rounded once (so many small lines don't each round to 0).

## 4. Data (migration `00xx_loyalty`)

```sql
create table loyalty_rules (              -- category rules; the base rate lives in settings.loyalty
  id bigint generated always as identity primary key,
  business_id bigint not null references businesses(id),
  category_id bigint references categories(id),          -- null = whole business (only for a dated promotion)
  sub_category_id bigint references categories(id),
  earn_points numeric(18,4) not null, earn_per numeric(18,4) not null,
  mode text not null default 'replace' check (mode in ('replace','extra')),
  valid_from date, valid_to date,
  is_active boolean not null default true,
  created_by bigint references users(id), created_at timestamptz not null default now(), deactivated_at timestamptz
);

create table loyalty_entries (            -- the points ledger: append-only, signed
  id bigint generated always as identity primary key,
  business_id bigint not null references businesses(id),
  contact_id bigint not null references contacts(id),
  kind text not null check (kind in ('earn','redeem','to_wallet','adjust','expire','return')),
  points numeric(18,4) not null,                         -- + in, − out
  value numeric(18,4),                                   -- money value for redeem / to_wallet (snapshot of point value)
  source_type text,                                      -- document | payment | manual | job
  source_id bigint,
  rate_snapshot jsonb,                                   -- the rules used (earn) — later rule changes never rewrite history
  base_amount numeric(18,4),                             -- earn rows: the amount the points were counted on
  entry_date date not null,
  note text,
  created_by bigint references users(id), created_at timestamptz not null default now()
);
create index loyalty_entries_contact_idx on loyalty_entries (business_id, contact_id, entry_date);
create index loyalty_entries_source_idx on loyalty_entries (source_type, source_id);
-- Built in L1 (migration 0091). Expiry lots (expires_on / remaining) come with L5.

alter table contacts add column loyalty_member boolean not null default false;
```

- **Balance** = Σ `points` for the contact, always worked out from the ledger (index on business, contact). There is
  no stored balance column: rows sync between counters and a stored total would be overwritten (derived numbers are
  rebuilt, never synced, docs/18 §B3c).
- Tenant-scoped (`business_id`) like every table; added to the tenant move / per-business DB copy lists
  (`tenant-move.ts`, `tenants.ts`) and to the desktop/hub sync tables (§9).

## 5. Earning engine (`lib/services/loyalty.ts`)

Same pattern as commissions (`commissions.ts syncDocumentCommissions`): **sync to target**.

`syncDocumentLoyalty(tx, biz, docId)` — after any change to a sale: work out how many points the bill *should* have
given now (0 if cancelled, draft, walk-in, below minimum, not yet paid when "earn when paid"), compare with the Σ of its
`earn` / `return` entries, and write one signed delta entry. Called in the document's own transaction from the same
places that call `syncDocumentCommissions` today: `sale-post.ts` (save, cancel, edit final), `return-post.ts`,
`notes-post.ts`, `sale-merge-post.ts`, `documents.ts refreshPaid` (for "earn when paid"), `repair.ts`,
`rental-desk.ts` / `rental-extras.ts`. One idempotent path handles edits, returns, cancel and un-cancel.

- Rates are taken from the rules in force on the **bill date** and stored in `rate_snapshot` on the first earn
  entry; later syncs of the same bill reuse the snapshot, so changing a rate never changes old bills.
- A return earns back a negative delta for the returned lines (`kind = 'return'`).
- Earn entries get `expires_on` and `remaining = points`. A negative delta first takes from that bill's own
  `remaining`; if those points were already spent the balance can go below zero (§11 Q3).
- No backfill when the module is switched on: only bills made after that earn. Super admin / owner can run
  "Give points for past bills from <date>" once (same sync over the range), as commissions' "Recalculate period".

## 5a. Points on repairs (2026-12-28)
- A repair earns through its bill, by the same path as a sale, into the same balance. Settings › Loyalty points › Earning
  › **Points on repairs**: *Same as sales* (default) or *Own rate* (N points for every amount of the repair bill). In
  `businesses.settings.loyalty`: `repairRate`, `repairEarnPoints`, `repairEarnPer` (`baseRate()` in `lib/loyalty-config.ts`).
- Everything else is shared with sales: before / after tax, rounding, minimum bill, billed or paid, who earns. The
  "Repair" chip under Bills that earn still decides whether repairs earn at all.
- Parts and labour both count, after the job's discount. A category rule applies to the parts of its category as on a
  sale. An inspection charge is a repair bill and earns; a job cancelled without a charge has no bill and earns nothing.
- Given at delivery (or when fully paid). The rate is frozen on the bill, so a new rate touches only new bills. A
  refund, a returned part or a cancelled bill takes points back by the same recalculation, so nothing is given twice.
- Shown (`loyalty.view`): the customer's points on the job and in the new-job customer list, "Points on delivery" /
  "Points earned" in the job's money panel (`repairLoyalty()`), the delivery receipt (when points print on bills), and
  the repair number beside the bill on the customer's Loyalty tab.
- Sync: `loyalty_entries.source_id` is a bill's id without a foreign key; it travels as the bill's uid (docs/18,
  `TYPED_REFS` in `lib/sync/meta.ts`).

## 6. Spending points on a bill

Points are a **way of paying**, not a discount (§11 Q1): the bill's lines, discount and tax stay as they are, and part
of the total is paid with points.

- A built-in payment method **Points** (`payment_methods.kind = 'loyalty'`), created by the seed when the module is
  switched on, not editable, no cash/bank account. Its payment has `ledger_key = 'loyalty'` → in the books it is
  **Dr Loyalty rewards (expense) / Cr customer**, so cash and bank books and the register don't move
  (`docs/modules/accounting.md` "the other side of a payment").
- **Points is one more payment method in the existing multi-pay** (`components/payments/CollectPaymentModal.tsx`):
  a **Points** button next to Cash / UPI / Card in "How is it paid?", and a **Points** row in the split ("Paid with")
  next to the others — e.g. Points ₹1,000 + Cash ₹500 + UPI ₹2,450. Same on the sale screen (SaleForm "Multi-pay", was "Split across
  methods"), the POS, the tablet and Android.
- **Shown only when the customer can redeem**: module on, a named customer (not walk-in), balance ≥ "Points needed
  before they can redeem", and the counter online. Otherwise there is no Points button or row at all; the customer's
  points still show (customer card in the payment window, POS customer chip: "60 points · can use from 100").
- Picking Points fills the most allowed (balance × value, capped by the max share and what is still due, in steps);
  staff can lower it. The row shows the money amount and "= 1,000 points" under it. On save: a `payments` row (method Points, amount = value) allocated to the bill, and a
  `loyalty_entries` row `kind = 'redeem'`, `points = −n`, `source = payment`, taking points from the oldest lots.
- Checks again on the server, in the transaction, on the locked contact: enough points, balance ≥ the minimum, steps, max share, module on. Errors are
  `AppError` on field `points`.
- Cancelling the bill, deleting that payment, or a refund of it (`payment-reverse.ts`, `voidDocumentPayments`) puts
  the points back (`kind = 'redeem'`, `+n`, with the lots restored if not expired) instead of refunding money.
- A return on a bill paid partly with points refunds in the same proportion: the points part goes back as points,
  the rest as money (`refund-cap.ts`).
- The points part of a bill never earns points (§2).

## 6a. Points on a repair bill (2027-01-01)
What is built of §6, for repairs. Service: `lib/services/loyalty-pay.ts`; rules: `redeemLimit`, `pointsPart` in
`lib/loyalty-config.ts`; row in the payment window: `components/loyalty/UsePoints.tsx` (`points` prop of
`CollectPaymentModal`, so the POS and sale screen can take it over).

- **Where**: Deliver (a "Use points" row, never ticked by itself) and **Use points** in the Money panel of a delivered
  job that still owes. Needs `loyalty.redeem` (and `sale.add_payment` on a delivered job). Cashier, Manager and *Repair manager*
  have it by default (Repair manager since 2027-01-01: a role made before that needs both loyalty ticks in Settings › Roles). The row shows only when points can be used.
- **The Points method** is made the first time points are used and kept **inactive**, so no payment screen, settings list
  or import can pick it: `paymentMethodsFor` refuses it. Points are only taken by `checkPointsTx` + `spendPointsTx`.
- **Max share** holds for the whole bill: points already on it count (`used`).
- **Ledger**: every move is a `redeem` entry that names its payment (`source_type = 'payment'`): −n spent, +n given back.
- **Refund, return, price credit**: `returnPointsTx` gives the same share back as points, all that is left when the whole
  bill goes back. On a note that first clears what is owed only the rest counts. The refund limit is for the money part.
- **Cancelled bill**: points always go back as points, whatever is chosen for the money (`putPointsBack`). Cancelling a
  return takes the points again. A Points payment is never left unallocated, or it would read as an advance.
- **Bill made cheaper**: points come off first; only the rest is kept as advance or handed back.
- **Payment correction** is refused on a Points payment.
- **Offline**: a PC that keeps its own copy of the data cannot take points (§11 Q5); one on the website's database can.
- **Books**: as §7a, decided by the method's kind in `gl.ts` (no `ledger_key`: that names the customer's side).
- **Reports**: "Loyalty points used" in Profit & loss, by day, by module and by branch. Points are not counted as money
  collected (dashboard, staff performance, sales summary, day closing); they stay a line of their own by method.

**Deliver whole batch** (2027-01-01): the payment window of a batch offers Use points too. The points are split over the
ready jobs' bills, first bill first (`splitPoints`): the max share and the step hold for **each** bill, so the most that can
be used is the sum of the bills' own limits (`redeemLimitOver`), not the limit of one big bill. The minimum balance is checked
once, for the whole payment. Money paid now is not an advance, so it does not lower a bill's limit; an advance taken before
does. Each bill gets its own Points payment, so returns and cancels work per job as above.

## 6b. Points on the POS (2027-01-01)
The same service and rules as §6a; only the ways in are new.

- **Where**: the payment window of a cart billed now, of a kept bill and of an order being billed, on the Classic and the
  Simple screen (`PointsRow`; Simple: `pos/simple/SimplePoints.tsx`, one big button, then − / + by the shop's step). The
  POS also runs in the Android app, which shows the same pages.
- **Look-up**: the window asks `customerPoints` for the balance and rules when it opens (`PointsAsk` + `usePointsOffer`).
  Null = no row: walk-in, module off, no `loyalty.redeem`, or a PC that keeps its own copy of the data.
- **Posting**: `points` on `saveSale` and `invoiceFromOrder` → `saveSaleTx(…, { points })`. They are not part of
  `saleSchema`, so the API and AI connector cannot send them. A cart sent twice (`clientKey`) spends them once.
- **Max share** is measured on what is left after an advance and the wallet.
- **Order added to today's bill**: its Points payment moves with it, like the money.
- **Not offered** on money taken before the kitchen has the order, or on an advance for a later day, as with the wallet:
  the weight, so the bill, may still change. They can be used when that order is billed. Practice mode offers none.

## 6c. Points on the sale screen and on saved bills (2027-01-01)
- **New bill** (`SaleForm`, also a draft being billed): a "Use points" row under the wallet, never ticked by itself. The
  payment choices settle what is left. The tick belongs to the picked customer; picking another clears it. A draft keeps
  no points. Not in *Take order*, and not while editing a billed invoice (use Receive payment after saving).
- **Receive payment** on a saved bill (`SalePaySheet`: the bill, the sales list, repairs, used devices): the window asks
  `billPoints` for the balance, the rules, the bill's total and the points already on it. Points may pay alone.
- **Posting**: `points` on `saveSale` (from `saleFormAction`) and on `addSalePayments`: wallet, then points, then money,
  all or nothing. A saved bill goes through `payBillPointsTx` (sale-post.ts), which repairs use too. Needs
  `sale.add_payment` and `loyalty.redeem`. The API's `addSalePayment` takes no points.
- **Not on a rental's bill**: a rental gives its money back in its own way.

## 7. Points to wallet

Customer page › Loyalty › **Move to wallet** (permission `loyalty.transfer`), or the customer themselves in the online
store when the setting allows (§8).

- Takes n points (≥ minimum, ≤ balance) → `loyalty_entries` `kind = 'to_wallet'`, `−n`, `value = n × point value`,
  **and** a customer payment in of that value, method Points, `ledger_key = 'loyalty'`, not set against any bill — so
  it is an advance and shows in the wallet (`walletBalance`) at once, spendable on any bill, never taken out as cash (§11 Q4,
  decided): the payment is flagged `meta.fromPoints`, and wallet withdraw / money back count only the rest.
- Books: Dr Loyalty rewards (expense) / Cr customer. Statement shows "Loyalty points → wallet, 500 points".
- Reversible by staff with `loyalty.adjust` while the wallet still has that money (deletes the payment, writes a +n
  entry).

## 7a. Books and reports: how points are recorded (decided 2026-12-07)

**Points are a way of paying, not a discount.** The bill keeps its full price, discount and tax. The cost of the
points is a business expense, **Loyalty rewards**, booked when the points are *used* (spent on a bill or moved to the
wallet), not when they are earned.

| Event | Books (double entry, Accounts) | Money? |
|---|---|---|
| Points **earned** on a bill | nothing, only the points ledger. The points customers hold are shown in the Loyalty report as **Points outstanding (value)**, the amount the shop may still have to give | no |
| Points **spent** on a bill (L2) | Dr **Loyalty rewards** (expense) / Cr customer: the points pay part of the bill like any payment | no |
| Points **moved to wallet** (L3) | Dr **Loyalty rewards** / Cr customer (an advance, spend-only) | no |
| Spent points **put back** (bill cancelled, payment removed, refund) | the reverse entry, Dr customer / Cr Loyalty rewards | no |
| Manual **add / deduct**, **expiry** | nothing, only the points ledger (no money until spent) | no |

Example: bill ₹ 3,950 (tax included), paid ₹ 1,000 with points + ₹ 2,950 cash → Sales and tax are on ₹ 3,950 as usual;
Cash +₹ 2,950; Loyalty rewards (expense) ₹ 1,000; the customer owes 0.

How each report shows it:

| Report | What changes |
|---|---|
| **Accounts › Profit & Loss, Trial balance, Balance sheet** (gl.ts) | a built-in ledger `sys:loyalty_rewards` under Expenses. A Points payment has no cash / bank account: gl.ts posts its "account side" to `sys:loyalty_rewards` instead of `account:none` (one `case` on the payment method kind `loyalty`) |
| **Reports › Profit & loss / Profit by day** (reports/profit.ts) | a line **Loyalty points used** below Expenses (Σ value of `redeem` + `to_wallet` entries, net of put-backs, by local day), so net profit matches the books |
| **Cash book, bank book, day book by account** | unchanged: a Points payment has no account, so it is never cash or bank money |
| **Register close / cash count** (register.ts) | Points shows as its own method line; it is not cash (`is_cash = false`), so the expected cash in the drawer does not include it |
| **Payments / collections by method, sales summary** | **Points** is a method of its own beside Cash, UPI, Card ("collected" totals per method; cash and bank totals exclude it) |
| **Sales reports, tax / GST / VAT returns** | unchanged: sales and tax are on the full bill (the decision in §11 Q1) |
| **Customer statement / ledger** | the Points payment is a credit like any payment, labelled "Paid with points (1,000 points)"; points to wallet: "Loyalty points → wallet" |
| **Dashboard** | "Points outstanding" (value) on the loyalty widget; sales figures unchanged |
| **Loyalty reports** (new, L3) | Points summary per period (opening, earned, used on bills, to wallet, added / deducted, expired, closing: points and value), points by customer, points by category, outstanding value |

Notes:
- Booking the cost when points are used keeps the books simple and right for a small shop. A business that wants the
  cost when points are *earned* (accrual: Dr Loyalty rewards / Cr **Loyalty points payable** at earn, cleared when
  used) can get it as a setting later. The points ledger already has everything that needs.
- On a ZATCA / GST invoice the points are a payment means, shown as "Paid with points" in the payments part of the
  printed bill. They are not a line discount, so the e-invoice XML is unchanged.

## 8. Online store (Store API, docs/27)

All under the existing customer sign-in (`Authorization: Bearer`, WhatsApp code). Guests never see points.

| Endpoint | What |
|---|---|
| `GET /store` | adds `loyalty: { enabled, pointValue, earnText ("1 point for every ₹100"), minRedeem, maxShare, toWallet }` — `null` when the module is off |
| `GET /me/loyalty` | `{ points, value, expiringSoon: { points, on }, canRedeem, canTransfer }` |
| `GET /me/loyalty/history?page=` | entries newest first: date, kind, points, bill / order number, note; 50 a page |
| `POST /cart/quote` | gains `loyalty: { willEarn, maxRedeemPoints, maxRedeemValue }`; accepts `redeemPoints` and returns the total after it |
| `POST /orders` | accepts `redeemPoints`: checked like the POS, then **held** on the order (`loyalty_entries` `kind = 'redeem'`, source = the sales order) so they can't be spent twice; on **Bill** the hold moves to the bill as the Points payment; on order **Cancel** they come back |
| `POST /me/loyalty/to-wallet` | `{ points }` → as §7; only when the setting lets customers do it themselves; idempotency key header as other POSTs |
| `GET /orders/{id}`, `GET /me/bills/{id}` | add `pointsEarned`, `pointsRedeemed` |

- With Razorpay (docs/27 §7d) the online amount is the total **after** points.
- Points earned on an online order arrive when it is billed (and paid, under "earn when paid"), not when ordered —
  the order screen says "You'll earn about 12 points".
- `openapi.json` and the developer pack (docs/27 §5a) updated; test keys see test customers' points only.

## 9. Counters, offline and other apps

- **Earning** always runs where the bill is finalised, inside its transaction — on the website, and on the hub /
  desktop when the bill is made there; the ledger rows sync up with the bill like commission entries.
- **Spending offline** (§11 Q5, decided): v1 — the Points button is disabled while the counter is offline ("Points
  need a connection"); the last synced balance still shows. Later (L5): spend up to the synced balance offline, with
  a shortfall landing on Settings › Conflicts as "Points spent twice".
- Android POS and the tablet: same Points button, same API as the POS.
- AI connector (docs/26): `get_customer_loyalty` and points shown in `fetch` of a customer; spending stays a POS action.

## 10. Screens, prints, reports, permissions

- **Customer page** › tab **Loyalty**: balance and its value, expiring soon, history (date · bill · earned / spent /
  to wallet / adjusted / expired · balance after), buttons **Add points** / **Deduct points** (reason required,
  `loyalty.adjust`) and **Move to wallet**. Customers list: optional "Points" column and filter.
- **POS / sale screen**: points next to the customer's name; the Points tender (§6); after saving, "Earned 12 points ·
  balance 1,252".
- **Bill print** ✅ (2027-01-01: used points too): one line, "You used 300 points, earned 2 · balance 1,302"; only the part
  that is there, no line when neither. On every built-in bill template, the plain-text receipt and the repair delivery
  receipt, from `PrintDoc.loyalty` (`printLoyalty`; words: `LoyaltyWords`, `loyaltyText`). The balance is the one at the
  time of printing. Settings › Loyalty › Print points on the bill; the person printing needs `loyalty.view`. Share / WhatsApp bill message gets an optional line.
- **Reports**: Points summary (opening, earned, spent, to wallet, adjusted, expired, closing — count and value) per
  period; Points by customer (balance, value, last activity, expiring); Points by category (what earned them);
  Outstanding points value = the shop's liability (also a line on the dashboard widget).
- **Expiry job**: daily light job (`enqueue('loyalty.expire')`, VPS cron) writes `expire` entries for lots past
  `expires_on`; optional WhatsApp reminder 7 days before (WhatsApp module).
- **Permissions** (`lib/auth/permissions.ts`, module gate `loyalty`): `loyalty.view` (see points and history),
  `loyalty.redeem` (use Points on a bill), `loyalty.adjust` (add / deduct / reverse), `loyalty.transfer` (to wallet),
  `loyalty.settings` (rates, category rules), `loyalty.reports`. Default roles: cashier view + redeem; manager all.

## 11. Decisions (settled 2026-12-07: the recommended answer in each)

1. **Points on a bill = payment or discount?** Recommended **payment** (tax stays on the full price; no change to
   ZATCA / GST invoice lines; works the same for wallet transfer). A discount lowers the taxable value — some shops want
   that; it would be a second mode later.
2. **Earn when billed or when paid?** Recommended a setting, default **when billed**.
3. **A return after the points were spent**: recommended **balance may go below zero** (no more spending until it is
   back above), shown in red; the alternative is to take the points' value off the money refund.
4. **Wallet money from points**: may the customer take it out as cash, or only spend it on bills? Recommended **spend
   only** (flag on the payment, wallet withdraw skips it).
5. **Spending while a counter is offline**: recommended v1 = **disabled offline**, conflicts flow later.
6. **Expiry**: recommended off by default, per-business setting.

## 12. Phases

| Phase | What |
|---|---|
| L1 ✅ built 2026-12-07 | Module, settings, category rules, ledger, earning engine on all sale paths, customer Loyalty tab, add / deduct, POS display, bill print fields, permissions, tests |
| L2 ✅ 2027-01-01 (§6a repairs, §6b POS, §6c sale screen) | Points tender on POS / sale screen / Android, cancel / return / refund paths, books (Loyalty rewards ledger) |
| L3 | Move to wallet (staff), reports, dashboard liability |
| L4 | Store API (§8) incl. held points on orders, self-service to wallet, openapi + developer pack |
| L5 | Expiry job + reminders, promotions with dates, offline spending conflicts, past-bills backfill |

Tests (each phase): earn on base / category replace / extra / zero rule; header discount spread; edit, cancel,
un-cancel, return, merge = right deltas; earn-when-paid follows payments; redeem limits; redeem reversed on cancel and
refund; to-wallet shows in `walletBalance` and the statement; Store API hides everything from guests and other customers.
