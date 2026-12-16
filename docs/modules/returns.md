# Module — Sales Returns & Purchase Returns

Reference: `SellReturnController` (`addSellReturn`), `PurchaseReturnController`, `CombinedPurchaseReturnController`.

## Sales return
1. Open from invoice (Return action) or `/sales/returns/new` → enter invoice number (validate exists, not fully returned).
2. Lines: each original line with Sold qty · Already returned · **Return qty** (≤ remaining) · Unit price (from invoice, editable with permission) · Tax · Line total.
3. Footer: discount, total return value, **refund**: now (method/account) or **credit note** (unapplied credit for the customer).
4. On save: `sale_return` document (`parent_id` = invoice), lines with `source_line_id`, stock **in** by **restoring the original FIFO layers** (last consumed first) so the sale's COGS drops by exactly the cost of the returned units and stock value is exact; `quantity_returned` updated on invoice lines, invoice `return due` shown.
5. Print credit note; ledger shows credit.

## Purchase return
- **Against purchase**: lines limited to qty still in that purchase's layer (`qty_remaining`); stock out from that layer; supplier due reduced; refund received or offset.
- **Combined** (no parent): choose supplier, location, any products; cost = current FIFO layer cost; used for returning goods across many bills.
- Debit note print.

## Amounts on screen (2026-12-15)
- **Return value = items less their share of the bill discount.** A credit note / debit note takes off the returned lines' proportional share of the bill-level discount (share = discount ÷ items total × returned value, rounded to the cent). The return forms show it under the lines (Items · Share of the bill discount · Return value) and in the confirm window, worked out by the same function the server posts with (`src/lib/return-value.ts returnValue`), so the cashier hands back exactly what the credit note says. The refund-too-big check uses that value too. Simple POS has no return screen of its own; it opens the same form.
- **A note set against its bill is already in `paid_total`** (`applyReturnCredit` → `meta.creditApplied`, counted by `refreshPaid`). The invoice and purchase pages split it out (`billMoney`): *Return credited* (set against this bill), *Returned, refunded or kept as credit* (the rest), *Paid* = money only, and *Still to pay* = grand total − paid total (the return is never taken off a second time). The pay-supplier form and the pay-with-investors button get that same amount. A cancelled note drops its credit, so the bill is due again.

## Reports
Sales return list, purchase return list, returns in Sales report totals, item-wise returns.

## Edge cases
- Returning a combo returns its children.
- Returning a serial-numbered item requires the serial.
- Returns after the product was transferred to another location: allowed at the location of the original sale only.
