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

## Reports
Sales return list, purchase return list, returns in Sales report totals, item-wise returns.

## Edge cases
- Returning a combo returns its children.
- Returning a serial-numbered item requires the serial.
- Returns after the product was transferred to another location: allowed at the location of the original sale only.
