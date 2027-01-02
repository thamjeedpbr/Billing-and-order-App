# 43 — Orders on the POS: order first, pay later; cash register first; the shop's day

> **Status:** built 2027-01-01, on both the Simple and the Classic POS. Mock-up: [mockups/simple-pos-orders.html](mockups/simple-pos-orders.html).
> Builds on docs/22 (Simple POS), modules/kitchen-orders.md, modules/sales-orders.md, modules/payments.md (Fix payment).

The shop: the customer orders at the counter, gets an **order bill** with prices and a QR code to pay, and the kitchen gets its own slip (KOT). The money is taken then or later. The shop may work past midnight.

## 1. What was there before

| Asked for | Today |
|---|---|
| Make an order without payment from the Simple POS | **Only for kitchen items.** The cart shows *SEND TO KITCHEN* when an item "goes through a kitchen station". Any other cart only has PAY. No setting changes this |
| Print the order with items and prices | **By hand.** The screen after sending has *Print*: token, items, quantity, amount, total (`t80-token.tsx`). It does not print by itself and has no heading to choose |
| Heading "Estimate" | No |
| QR code to scan and pay on the thermal print | **No.** The UPI ID is stored (payment account, per branch) and the shared web bill has a Pay by UPI button, but no print carries it. The only QR codes on bills are the tax ones (ZATCA, IRN) |
| Kitchen slip (KOT) | **Yes, on the station's own printer.** It can't print on the counter's printer after the order bill |
| Pay from Orders | **Yes** — *COLLECT ₹…* opens the normal pay sheet |
| Print after payment is optional | **Per device only** — More › Print the receipt |
| Preparing → ready → completed | **Partly.** Preparing and ready come from the kitchen screen or the weigh sheet; *HANDED OVER* completes a billed order. The counter has no plain *Ready* button |
| Different colours | Nearly the same blue for all |
| WEIGH button | Shown on every waiting order to anyone with the permission `kitchen.confirm_from_counter`, **even when nothing in it is sold by weight** |
| Sales history in the Simple POS | No. It is in Sales › All sales, outside the POS |
| Edit, return, refund, change cash to UPI | **Yes, on the bill's page** (Edit, Return, Fix payment), not in the Simple POS |
| The day ends at 4 am | No. Every "today" is midnight to midnight |

## 2. How to use

Everything here works the same on the **Simple** and the **Classic** POS. The choices are on one page: **Settings › POS settings** (permission `settings.business`).

### Set it up once

1. **The ORDER button**: *Off* (bills only), *ORDER and PAY*, or *ORDER only* (every customer orders first and pays from ORDERS).
2. **Print an order bill for the customer**: on or off. Type its **heading**, such as *Estimate* or *Order bill*.
3. **QR code to pay** (India): on or off. It uses the branch's UPI ID (Settings › Payment accounts). The page says so when there is none.
4. **Kitchen slip (KOT)**: *No slip*, *On the kitchen's own printer*, or *On this counter's printer, after the order bill*. Then choose whether it lists the kitchen's items or every item.
5. **Print the bill after payment**: *Always*, *Ask each time* or *Never*. With *Always*, the payment screen has two buttons: **DONE & PRINT** and **DONE, NO PRINT** (Classic: *Bill and print* and *Bill, no print*).
6. **WEIGH button on orders**: *Only for items sold by weight*, *For every kitchen order* or *Never*.
7. **Open the cash register before billing**: on = nothing is ordered or billed until the register is open. New companies start with this on; an existing company switches it on here.
8. **The day starts at**: 12 midnight, or an hour up to 11 am for a shop open past midnight.

To send an item to the kitchen: tick *Goes through a kitchen or preparation station* on the product, or the same on its category. To weigh it: choose *By weight* on the product.

### Every day

1. **Open the register.** The panel opens by itself. Press *Use the balance of Cash in hand*, or type what is in the drawer. Opening moves no money between accounts.
2. **Take an order.** Tap the items and press **ORDER**. The order gets a token, and the order bill and kitchen slip print as set.
3. **ORDERS** shows each one by colour: **orange** is being prepared, **red** is ready and not paid, **green** is ready and paid.
4. Press **READY** when it is made (or the kitchen presses it on its screen). An item sold by weight shows **WEIGH** first. Tap the item, type the real weight, and the price follows.
5. Press **PAY** when the customer pays. PAY goes away once it is paid. A QR payment does not mark the order paid by itself: check the money, then press PAY.
6. Press **COMPLETED** when the customer has it. It leaves the list.
7. **SALES** lists the bills made, latest first. Tap one to **print again**, **change payment** (cash to bank, UPI to bank), **edit**, or **return / refund**. Each button shows only to someone with the permission.
8. **Close the register** at the end: count the drawer, and the report shows what was sold between opening and closing. Signing out with the register open, or coming back the next day, asks to close it.

**Kept for later:** tap a kept bill to bring it back to the cart. To delete one, press **Remove** on it and confirm; it can't be brought back. Works in the Kept for later window on both screens, and under ORDERS on the Simple screen.

Good to know: an order made into a bill, and a bill with kitchen items, can't be edited afterwards (the rule was there before). Return the items and bill again. An item sold by its IMEI, or from a batch the cashier picked, is always paid at once.

## 3. How it is built

### 3.1 Settings › POS settings (new page)

Stored in `businesses.settings.pos.orders`, `settings.pos.require_register` and `settings.day_start` (`savePosSettings`, `lib/pos-orders.ts`). The ORDER button is **off** until the shop turns it on.

| Setting | Choices | Default |
|---|---|---|
| Order button on the sell screen | Off · Beside PAY · Order only (pay from Orders) | Off |
| Print the order bill when an order is taken | on / off | on |
| Heading on the order bill | text | Order bill |
| QR code to pay on the order bill | on / off; uses the branch's UPI ID | off |
| Kitchen slip (KOT) | Off · Kitchen's own printer · This counter's printer, after the order bill | Kitchen's own printer |
| Print the preparation instructions | On · Off: the recipe's *How to prepare* under each item on every kitchen slip (shown when Manufacturing is on) | Off |
| What goes on the kitchen slip | Kitchen items only · Every item | Kitchen items only |
| Print the bill after payment | Always · Ask · Never (More on a device can still change it) | Always |
| Weigh button on orders | Only for items sold by weight · Always · Never | Only for items sold by weight |
| Open the cash register before billing | on / off | on for a new company; an existing one keeps its choice |
| The day starts at | 12 midnight … 11 am | 12 midnight |

### 3.2 Selling

- **Beside PAY**: the cart has *ORDER* and *PAY*. **Order only**: *ORDER* alone.
- ORDER saves a confirmed sales order with a token (the existing `createSalesOrder`), prints the order bill, then the KOT. One print job with a cut between the two when both go to the counter's printer.
- While the bill prints by itself, the pay sheets, Multi-pay and the already-paid order panel also offer *no print* (`payOnly` → `meta.noPrint`, 2027-01-01). Not on a kitchen cart paid before it is sent: that prints the order slips, not the bill. The bill can still be printed from the last screen or SALES.
- The order bill shows each item's discount under it and, with a discount on the whole order, *Items total* and *Discount* above the total.
- The order bill is not a tax invoice: it carries no invoice number. The bill is made when the money is taken, as now.
- The QR carries the amount still to pay (`upi://pay`). A scan does not mark the order paid: the cashier checks the money and taps PAY. No UPI ID on the branch = no QR, and the settings page says so. Outside India there is no UPI, so the switch is not offered.

### 3.3 ORDERS

| State | Colour | Buttons |
|---|---|---|
| Preparing, not paid | orange | PAY · READY |
| Preparing, paid | orange, with a "Paid" mark | READY |
| Ready, not paid | red | PAY |
| Ready, paid | green | COMPLETED |
| Completed | leaves the list | — (found in SALES) |

- **Simple POS, many orders** (2027-01-02): buttons with counts stay above the scrolling list: *All · Ready to pay · Paid, to give · Preparing* (and *Kept for later* when there are any). *Find token* opens the number keypad; it looks in every state.
- An unpaid order can't be completed, unless it is billed on credit to a named customer (existing rule and permission).
- READY at the counter closes the kitchen's part as it is; it needs the permission to mark orders ready. It is not offered while an item still has to be weighed.
- **Edit** (2027-01-01): *✎ Edit* on a card (*Edit* in Orders on the Classic screen) puts an order that is not billed yet back into the cart: items, quantities, prices, discounts, notes, customer. *SAVE ORDER* keeps the same order and token; *Leave as it was* changes nothing. While it is open the cart can't be paid, kept or sent as another order. Service: `order-edit.ts` (`loadOrderForEdit`, `updateSalesOrder`), permission `sales_order.update`.
  - The kitchen hears only what changed. More of an item: an *added* ticket for the rest. Fewer: the ticket shows the new amount, and a station that prints gets a CANCEL slip for the difference. An item taken off, another weight, or a new note on an item not started: a CANCEL, then the item again as *added*. Taking off something the kitchen has needs `sales_order.cancel` or `kitchen.cancel_sent`.
  - An item taken off stays on the order at quantity 0, as when the kitchen cancels it. An order with nothing at a station goes back to *Preparing* when something is added to it.
  - Agreed prices and discounts stay; only what this person changes needs `pos.edit_price` / `pos.discount`.
  - Money already taken stays on the order. If the new total is lower, the rest goes back when the order is billed, as for a lower weight; the customer can't be changed then.
  - Two screens: an order changed on another screen since it was opened is not overwritten; it has to be opened again.
  - The slips of Settings › POS settings print again, marked *CHANGED ORDER* (`?changed=all|bill`); the counter's kitchen slip only when something changed for the kitchen.
- Colours are these four states only; the rest of the screen stays blue and white.

### 3.4 SALES

Simple: a fourth tab, ORDERS · SELL · SALES · MORE. Classic: *Sales* in the top band. Latest bill on top, today by default, with yesterday / dates, search and way of paying. Tapping a bill opens a panel at the side:

- **Pay** — what is still due, in full or in part, in one or several ways (`sale.add_payment`); also on the bill's row
- **Print again**
- **Change payment** — the existing Fix payment (`payment.update`). A counted register or a verified day is not rewritten: the correction is entered today, as now.
- **Edit** — existing rules: edit days, tax-submitted bills can't be edited
- **Return / refund** — the existing return

**All · Paid · Due** (2027-01-01) filters the list, All by default. Due looks at every day until a day is picked, and the total is then what is due. ORDERS on the Simple screen has *Bills still to pay*, which opens it. No money is taken while the register must be opened first, or in practice mode.

Buttons show only with the permission for them. A cashier without "see all sales" sees their own bills.

### 3.5 The day starts at

With 4 am, a bill made at 1:30 am on 2 January belongs to **1 January**.

- **Follows the shop's day:** today / yesterday / week / month in the POS, sales list, dashboard, sales, payment and expense reports, the Daily money report, product sales, kitchen tokens and the token display, MCP periods. Reports print "Day starts 4:00 am" beside the dates.
- **Stays on the calendar date:** the date and time printed on a bill, bill numbers, GST / VAT / ZATCA returns and e-invoices, the account books and the month lock. The tax office counts by calendar date.
- So for a night that crosses a month end, a sales report and a tax return can differ by that night's bills. 
- How: one helper for SQL and one in `lib/dates.ts` give the business day. About 120 places in 51 files work out a local day; each is sorted into one of the two lists above; `tests/shop-day.test.ts` fails on a new one that isn't. An entry dated another day and typed in the small hours is stored at midday, so it stays on the day picked.
- Changing it later moves old bills between days in reports. It can't be changed while the Daily money report has an open day.

### 3.6 The cash register first

- `settings.pos.require_register`: the server refuses a POS order (`createSalesOrder` with `fromPos`) and a counter bill until the cashier's register is open. Both screens open the panel by themselves and show *Open the cash register* in place of ORDER / PAY.
- `cashInHand` gives the balance of the branch's cash account to fill the box. It moves no money.
- One register per cashier, as before. Its report runs from opening to closing, whatever the clock says.

## 4. Tests

`tests/pos-orders.test.ts` (settings, buttons, QR), `tests/pos-orders-db.test.ts` (the real services: order → ready → pay → completed, paid early, weigh, register first, cash in hand, 1:30 am bill, tokens, the lock on changing the day), `tests/shop-day.test.ts` (ranges, month end, midnight unchanged, no unclassified day).
