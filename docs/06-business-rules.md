# 06 — Business Rules

Extracted from the reference (`app/Utils/ProductUtil.php`, `TransactionUtil.php`) and cleaned.

## 1. Price resolution (selling price for a line)

Order of precedence, first hit wins:

1. **Manual override** by cashier (needs `sale.edit_price`; cannot go below cost if `settings.min_price = cost`).
2. **Contact's own price group** (`contacts.price_group_id`).
3. **Customer group's price group** (`customer_groups.price_group_id`).
4. **Price group chosen on the sale** (POS dropdown / `documents.price_group_id`).
5. **Location default price group** (`locations.default_price_group_id`).
6. **Variation default** `sell_price_inc`.

Within a price group (`variation_prices`):
- `price_type = fixed` → `value` is the price **inc. tax**.
- `price_type = percentage` → price_inc = `sell_price_inc × (1 − value/100)` (reference: `calc_percentage`). Negative value = markup.
- Missing row → fall through to next level.

Then **customer group discount** (`customer_groups.discount_percent`) applies as an order-level percentage discount if the group has no price group (reference behaviour: either, not both).

Then **scheduled discounts** (`discounts`): active by date, matching location, and (brand OR category OR explicit variation), optionally restricted to a price group; highest `priority` wins; applied as a line discount with `discount_id` recorded.

Tax exclusive price: `price_exc = price_inc / (1 + rate/100)`. Store both on the line.

## 2. Tax
> Resolution is rule-based — see modules/tax-and-invoice-templates.md Part 1 (components, categories, rules by supply type/customer type/date; breakup stored per line in `document_line_taxes`). The notes below remain valid for inclusive/exclusive math and rounding.

- Product-level tax (`products.tax_id`, `tax_mode`). Group tax = sum of members (CGST 9 + SGST 9 = 18). Report tax by member for GST reports.
- Order-level tax (`documents.tax_id`) applies on `subtotal − discount`.
- If business `sell_price_tax = inclusive`, entered prices are inc. tax; else exc. tax. The line always stores both.
- Rounding: per line to 4 dp, grand total rounded to `currency_precision` with `round_off` stored (Indian practice: round to nearest rupee optional setting).
- The bill's tax is money (review L2): each `tax_breakup` component is rounded to 2 dp and `tax_amount` = Σ those components (`computeTotals`). The sub-cent stays in the taxable value. `taxDiscountFactor` treats a gap of up to ½ cent per component as rounding, not a bill discount.

## 3. Totals
```
line_total     = qty × unit_price_inc
subtotal       = Σ line_total
discount_amount= type=fixed ? value : subtotal × value/100
taxable        = subtotal − discount_amount
tax_amount     = taxable × order_tax_rate/100
grand_total    = round(taxable + tax_amount + shipping + Σ other_charges) ; round_off = grand_total − unrounded
               (VAT businesses: shipping + other charges are VAT-inclusive at the principal supply's rate; that VAT is charges_tax, inside tax_amount)
```

## 4. Stock
- Only products with `manage_stock = true` create stock movements.
- Quantities are converted to the **base unit** using `document_lines.unit_multiplier` before writing movements/levels.
- Inbound (`purchase received`, `opening`, `adjustment_in`, `transfer_in`): insert movement (+qty), update level, **create a stock layer** with unit_cost = purchase price exc. tax (+ proportional share of other charges if `settings.landed_cost = true`).
- **Sale return**: insert movement (+qty) and **restore the original layers** the sale consumed, last-consumed first (increment their `qty_remaining`, write negative allocation rows against the return line referencing the same layers). The sale's COGS falls by exactly the cost of the returned units; FIFO order is preserved. If the original layer was deleted/edited, fall back to a new layer at the allocation's frozen cost.
- Outbound (`sale final`, `adjustment_out`, `transfer_out`, `purchase_return`): insert movement (−qty), update level, **allocate FIFO** from open layers ordered by `received_at` (reference: `mapPurchaseSell`) — or by `expiry_date` first if product expiry is enabled (FEFO). Purchase return allocates from the specific purchase's layer.
- Overselling: allowed by default (`settings.pos.allow_overselling`, Settings → Business → POS & billing); when off, finalise fails with `STOCK` "short by X". When allowed the level goes negative, the sale line is costed at the last known layer cost (this location's latest receipt first, then any location's; review L8), and the **next receipt** (purchase / production / opening) takes the backlog out of the new batch immediately — `stock_layer_allocations` row pinned to the receiving line — so Σ layer `qty_remaining` always equals the level (`receiveStock`, tested).
- Expired stock: if `enable_product_expiry` and `on_expiry = stop_selling`, POS search hides layers past expiry − `stop_selling_before_days`.
- A sale never takes stock from an expired batch. If the only stock left is expired, the sale is refused with `STOCK` "Only expired stock left", even when overselling is on: selling below zero while an expired batch still has quantity would leave the batches out of step with the level. Write the expired batch off with a stock adjustment first. Write-offs, production and transfers still take expired batches.
- Stock tracking can't be switched off on a product, or pointed at another product's stock (cut to order), while the product still has stock at any location. Adjust the stock to zero first; otherwise the level and batches would be left behind with nothing moving them.
- Editing/cancelling a document reverses its movements and allocations (insert opposite movements; restore `qty_remaining`), never deletes ledger rows. Units handed back (cancel, sale return) while the level is below zero cover that backlog first, like a receipt does (`settleBacklog`).
- Invariant per variation + location: level = Σ movements, and Σ batch `qty_remaining` = max(level, 0) (`stockDrift`). The test suite runs the engine with `STOCK_SELF_CHECK=1`, which asserts it after every call (`tests/stock-invariants.test.ts`). The database refuses UPDATE/DELETE on `stock_movements` and TRUNCATE on the ledger / document tables (`drizzle/0013`); a reviewed repair sets `app.allow_ledger_rewrite = 'on'` locally.
- Nightly job `stock_drift_check` (enqueued daily by `/api/cron`): **reports** drift to `audit_logs` (`entity = 'stock_levels'`, `action = 'drift_detected'`). It does not overwrite levels — drift means an edit outside the engine and the batches need a reviewed repair too (`recomputeLevels` is the manual tool for the level half).

**Worked example (FIFO)**
```
Day 1 purchase 5 @ ₹10  → L1 (remaining 5)          stock value 50
Day 2 purchase 2 @ ₹12  → L2 (remaining 2)          stock value 74
Sell 6 @ ₹15            → alloc L1×5@10 + L2×1@12    COGS 62, revenue 90, profit 28 ; L1=0, L2=1
Return 2 from that sale → restore L2 +1 (@12), L1 +1 (@10)   COGS 40, profit 20 ; stock value 34
Purchase-return 1 to supplier against Day-2 bill → from L2 @12 ; supplier due −12 ; L2=1
```
**Serialised products (doc 25 M0):** each received serial gets its **own layer of qty 1** (`product_serials.layer_id`). A sale or transfer of a serialised line consumes the layer of the scanned serial (specific identification), not FIFO, so the cost of a used phone or an IMEI unit is exact. A serial must be `in_stock` at the document's location; qty = number of serials. Returns restore that same layer.

Stock value report = Σ(layer.qty_remaining × layer.unit_cost). Profit reports read frozen allocations, never the latest purchase price. Editing a purchase price rewrites that layer's `unit_cost` and re-derives affected sales' COGS.

## 5. Purchase flow & status transitions
One `purchase` document: `ordered` (PO, no stock) → **receive/approve** → `received` (stock in with batch/expiry per line; partial receipts allowed → `partially_received`). Optional `pending` (bill before goods) if enabled. Reverting a receipt reverses stock (blocked if consumed). The separate `purchase_order` document type and `purchase_requisition` exist only when the optional approval add-ons are switched on (purchases.md, Optional add-ons).

## 6. Sale flow
- `draft` → `final` (assigns invoice number, stock out, payments). Drafts use a separate `draft` sequence.
- `quotation` (`sub_type quotation` → `proforma`) → **Convert to invoice** creates a new `sale` with `parent_id`; quotation marked `final`.
- Suspended sale = draft with `meta.suspended = true` (shown in POS side sheet).
- Credit limit: on finalising with unpaid balance, if `contact.credit_limit` set and `customer_due + this_due > credit_limit` → error `CREDIT_LIMIT` (override with permission `sale.credit_override`).
- Editing a final sale allowed within `transaction_edit_days` unless returns exist against it; deleting (cancelling) it and undoing / cancelling a received purchase use the same window. **Edit / delete window (2026-12-15):** Settings › Business "Edit / delete bills for (days)" (`transaction_edit_days`, 0 = off) limits editing *and* deleting (cancelling) a billed sale and undoing the receipt of / cancelling a received purchase — checked in `cancelSale`, `editFinalSaleTx` and `changePurchaseStatus` (`lib/sale-rules.ts inEditWindow`); drafts and purchase orders not yet received are not limited. A bill sent to a tax portal (ZATCA signed, IRN / e-way bill, UAE ASP sent/delivered) never shows Edit / Delete (`services/edit-window.ts portalLockedSql`, server: `assertNotWithZatca`). The sales and purchases lists show Edit / Delete as row buttons when allowed.
- **Edit limit by role (2026-12-31):** a role can have its own days (`roles.edit_days`, modules/permissions-roles.md §Scopes); Admin has no limit. It covers billed sales, repair bills, rental bills, received purchases, and correcting or removing their payments (counted from when the payment was entered). A day is 24 hours. Returns, signed e-invoices and locked months still stop everyone, Admin too.
- **Fix payment:** a wrong method, account, amount or reference is corrected on the bill (modules/payments.md §Fix payment). A counted register or a locked month is never rewritten; the accounts are put right with entries dated today.

## 7. Payments & status
```
paid_total     = Σ payment_allocations.amount for the document
payment_status = paid_total >= grand_total ? 'paid' : paid_total > 0 ? 'partial' : 'due'
```
- POS payments create a `payment` + allocation in the same tx; change returned creates a second `payment` with `is_change_return = true` (reference: `is_return`).
- **Pay contact due**: create one payment, auto-allocate to that contact's open documents oldest-first (FIFO); remainder stays unallocated as advance and shows in ledger as credit. (Reference: `payContact` with `parent_id` child payments.)
- Deleting a payment removes allocations → status recomputed.
- Amounts keyed in (payments, receipts, voucher rows, journals) are rounded to the cent before they are checked (`moneyAmount`, `src/lib/money-input.ts`; review L4).
- Change (`postPayments`): what was handed over (tendered, else the keyed amount) minus what the bill actually took after the cap. An amount keyed above what is due comes back as change (review L7).
- Due date = `doc_date + pay_term` (contact's terms, overridable per document). "Overdue" filter uses it.

## 8. Returns
- **Sale return**: pick invoice → lines pre-filled with `max = quantity − quantity_returned` → creates `sale_return` with `parent_id`, `sub`-lines referencing `source_line_id`; stock **in** at original cost; `quantity_returned` incremented; refund recorded as payment `direction = out` to the customer, or left as credit note (unallocated negative due) to offset future invoices.
- **Purchase return**: against a purchase (lines limited to qty remaining in that purchase's layer) or **combined/free** (any product, no parent — reference `CombinedPurchaseReturnController`). Stock out from the specific layer; supplier due reduced.

## 9. Document numbering
Pattern tokens `{prefix}{yyyy}{yy}{mm}{dd}{fy}{fy2}{fyy}{seq}`; `fy` = "2025-26", `fy2` = "25-26", `fyy` = "25" (the year the FY starts), computed from `fy_start_month`. Default series: `INV-26-0001` on the website, `INV-26-S1-0001` on a PC (docs/18 §3) — GST allows at most 16 characters. `reset_period` decides when `next_number` returns to 1 (key stored in `last_reset_key`). Sequence row is locked (`for update`) within the document transaction; numbers are never reused, cancelled documents keep their number.

Journals and receipt / payment vouchers are numbered by **their own date** (`nextUniqueNumber` with `at`; review L6). A date in the period the series is counting now takes the next number as usual. A date in an earlier period (a backdated entry across a year / FY / month reset) takes the first free number of that period's series, and the live counter is not touched. Bills are still numbered on the day they are finalised.

## 10. Contact statement (ledger)
Rows = union of final documents and payments with the sign rules in modules/contacts.md §Statement (sale = debit, credit note = credit, refund = debit, payment received = credit, one row per grouped payment; purchase = credit, debit note = debit, payment made = debit). Opening balance carried forward for any window; wallet shown separately, never netted; closing balance = `contact_balances` due. Public magic link per contact (permanent, rotatable, throttled) plus scoped expiring links; PDF/Excel/WhatsApp.

## 11. Multi-location
Every document has `location_id`. Users see only `user_locations` unless `location.access.all`. Stock transfer = pair of documents: `stock_transfer` at source (status final, movements out) and receipt at destination (movements in), `meta.to_location_id`, optional transfer charges.

## 11a. Stock adjustments
- Every adjustment has a **reason** (configurable) that fixes direction, normal/abnormal category, note/photo/approval requirements and the P&L head.
- Out-lines consume specific batches/layers (FEFO default, manual pick) and freeze the cost; in-lines create a new layer with the entered batch/expiry/cost.
- Physical counts post a single `count_correction` adjustment after review.

## 10b. Purchase requisitions (optional add-on, off by default)
- No stock or money effect; approval chain from `approval_rules` by value/location/category (auto-approve below threshold); approved lines convert to POs (by supplier) or to transfer requests; `quantity_fulfilled` counts **received** purchases; closes when all approved qty received or remaining cancelled.

## 11b. Stock transfer requests
- A request has no stock effect; approval (full/partial/substitute/redirect to another source) is by the source location or a central approver; transfers created from a request carry `parent_id` and keep `quantity_fulfilled`; the request closes when all approved quantities are received.

## 11c. Stock transfers
- Send: `transfer_out` per batch/layer at the source (FEFO/FIFO or manual batch pick); goods held in an in-transit bucket.
- Receive: `transfer_in` creates destination layers with the **same batch, expiry and unit cost** (+ optional transfer-charge share); partial receipts leave the rest in transit; discrepancies are adjustments with reasons.
- Cancel before receipt restores the source layers. `transfer.auto_receive` merges send+receive.

## 12. Units & sub-units
Product base unit = `products.unit_id`. Sub-units are `units` with `base_unit_id` = base and a multiplier. Line stores `unit_id` + `unit_multiplier`; stock always in base unit. Prices in the price list are per base unit; UI shows converted price for the selected sub-unit.

## 12a. Sales orders & reservation
- Anything not sold straight off the shelf is a **Sales Order** first (`draft → confirmed → in_progress → ready → invoiced → delivered/served → completed`). With `reserve_stock` on, confirm increases `qty_reserved`; available = on_hand − reserved; released on cancel/invoice/expiry. Invoices created from an order carry `parent_id` and use the confirmed quantities.

## 12b. Kitchen fulfilment — confirmation before invoicing
- Cancelling a prepared/confirmed kitchen line needs only the cashier's `kitchen.cancel_after_prep`; one dialog asks which product (from recipes that use the ordered item as ingredient) and how much; the system posts a **stock_conversion** (ordered raw item out, chosen products in, cost-neutral) so the cut goods are sellable stock; write-off is an explicit tick, gated only by value.
- A sales order is a *kitchen order* if `is_kitchen_order` or any line's product/category is `requires_processing`; it can take a prepayment.
- Kitchen lines carry `ordered_quantity`; the station may set the actual `quantity` if the product is `qty_editable_in_kitchen`, within tolerance (product → station → location default) or with `kitchen.confirm_outside_tolerance`.
- `finalise` is refused while any kitchen line is not `ready`/`voided` (`KITCHEN_PENDING` error) unless `sale.finalise_without_kitchen_confirmation`.
- Stock, tax, totals and COGS are computed from the **confirmed** quantities at finalise; ordered quantities are kept for the variance report.
- Every kitchen order has `promised_at` (default now + location minutes, or longest product prep time); editable; advance orders are fired to the KDS at `promised_at − lead time`.
- Direct (non-kitchen) sales are unaffected.

## 13. Manufacturing / production
```
scaled_qty_i     = recipe_qty_i × produce_qty / recipe.output_quantity
gross_qty_i      = scaled_qty_i × (1 + ingredient_waste_%/100)          -- consumed from stock
ingredients_cost = Σ FIFO allocation cost of gross_qty_i
production_cost  = fixed | ingredients_cost × % | per_unit × produce_qty
batch_cost       = ingredients_cost + production_cost
for each output o (primary + by-products):
  share_o        = manual % | sale_value_o / Σ sale_value | 100 % primary / 0 % others
  good_qty_o     = actual_qty_o − wasted_qty_o
  unit_cost_o    = batch_cost × share_o / good_qty_o        -- rounding remainder → primary output
```
- Σ share = 100 % is validated; an output with `good_qty = 0` gets no cost (its share is redistributed to the others proportionally) and no stock layer.
- Finalise is blocked if any ingredient is short at the location (unless `settings.manufacturing.allow_negative`). Draft has no stock effect.
- Each output is added as its own FIFO layer at `unit_cost_o` with its own lot/expiry; ingredients consumed FIFO/FEFO.
- Optional: update finished product's purchase price to `unit_cost` on finalise.
- Editing/cancelling a finalised production reverses both ingredient and output movements (blocked if output layer already partially sold — must return/adjust first).

## 14. Repair (modules/repair.md)
- Statuses and allowed moves come from one map (`REPAIR_TRANSITIONS`); `delivered`, `cancelled`, `returned_unrepaired` are final and read-only. A delivered job's bill is corrected with Edit bill, under the same limits as any billed invoice (edit window, no returns, not a signed e-invoice); otherwise a sales return on the job bill.
- The job bill is a draft `sale` (`sub_type repair`) with `stock_on_draft = true`: **parts leave stock when added** (`issueStock` in the line's transaction) and come back when removed or the job is cancelled. This is the only draft that moves stock; revenue reports still ignore drafts.
- Advance = unallocated receipt (`ref_type repair_job`) — i.e. wallet money — set against the bill on Deliver. Allowed before any price exists.
- Deliver (one transaction): finalise the sale (INV number) → apply advance → payment or credit (credit-limit rules as any sale) → job `delivered` → `warranty_until` = today + warranty days → commission accrual for the technician at delivery.
- Bill above estimate by more than the setting % → `waiting_approval` until marked approved.
- Charges (Repairs › Repair prices) and parts use the price group of the customer → customer group → branch, else Normal. An empty group price means Normal; no Normal price either = staff type the amount. The server decides; another amount needs `repair.edit_price`. A saved job keeps its amounts.
- Internal job (refurbish): not billed; its part cost (+ labour cost entered) is added to the linked serial's layer (`addCostToLayer`).
- Loyalty points: the job bill earns like any sale (parts + labour after discount), at the sales rate or at the repair rate from Settings › Loyalty points. Once per bill; a refund, return or cancelled bill takes them back (modules/loyalty.md §5a).
- Lock secret encrypted (pgcrypto); revealing it needs `repair.view_lock` and writes an audit row. Never printed or shown on `/t/[token]`.

## 15. Used devices (modules/used-devices.md)
- Buy = `purchase` `sub_type used_buy`, received at once, in **one transaction** with the serial, details, photos, ID proof and payment.
- IMEI: 15 digits + Luhn for phones; an IMEI already `in_stock` is refused; one sold before warns.
- Cost = price paid + refurbish (each refurbish raises the serial layer's `unit_cost` via `addCostToLayer`; a cash refurbish is an expense with `capitalised = true`, excluded from P&L expenses).
- Price paid editable only while unsold; cancel buy only while in stock with no refurbish.
- Sale below `min_price` needs `used_devices.sell_below_min`.
- **Margin scheme** (serial `margin_scheme = true`): `taxable_value = max(0, line price − used_device_details.buy_price)`; tax on that; invoice wording "Second-hand goods — tax on margin". Refurbish is not part of the tax base.

## 16. Rental (modules/rental.md)
- Prices are computed only on the server: hours = ceil(duration); cheapest cover over active tiers (unbounded knapsack, `decimal.js`); grace minutes; optional business-hours preset; add-on tier price follows the longest tier in the current breakdown. Manual override needs `rental.edit_price` and is logged.
- Availability: unit-tracked — exclusion constraint on `(serial_id, period)` for `held`/`out`; an overdue `out` booking keeps blocking (its `period` upper bound is pushed to now by the daily job and on return). Bulk — fleet qty − overlapping held/out qty, checked under a row lock.
- Fleet units sit in an `is_rental_fleet` location; sales, POS and sales orders never issue stock from it. Draft rental bills move no stock.
- Late return beyond grace adds a late-fee line automatically; waiving needs `rental.waive_late_fee` + reason. Early return: setting (charge full booked period by default, or re-quote).
- Deposit = receipt with `purpose = 'deposit'`, excluded from the wallet balance. Settle either refunds it or allocates it to the bill; damage/late/loss charges are bill lines, so kept deposit is income. A rental closes only with the bill finalised, the deposit settled and nothing due (or due on credit with permission).
- Lost unit: stock adjustment "Rental loss" at the fleet location + replacement charge line.
- Cancel while units are out is refused until they are taken back.

## 17. Phone numbers (`src/lib/phone.ts`, country master docs/03 §2a)
- A mobile number belongs to the **business's country** unless typed with `+` or `00`. Rules come from the country's
  `phone_validation`: exact length or a min/max, and a pattern that also fixes the allowed leading digits (UAE mobiles
  start 50/52/54/55/56/58…, Indian ones 6–9).
- **Stored** with its country code, in E.164: `+919876543210`, `+971501234567`, `+447400123456`. A number typed
  without a code belongs to the business's country; one typed with `+` or `00` keeps its own and is checked against
  that country's rules. "050 123 4567", "+971 50 123 4567", "00971501234567" and "971501234567" all store as
  `+971501234567` in a UAE business. Migration `0037_phones_with_code` gave the numbers saved before this rule
  (contacts' mobile and alternate, staff and shop mobiles) their business's code; placeholders (`-`, zeros) and free
  text were left as they were. So changing the business's country later never changes what a saved number means.
- Checked on the server for contacts (form, import, POS quick add, Buy stock "+ New supplier"), staff and shop (location) mobiles.
- **Every phone field** (`components/phone/PhoneInput`) has a country-code button that starts on the business's country
  (+91 for an Indian business, +966 for a Saudi one). Only that country is loaded with the screen; the list of all
  countries (`CountryCodeList`) is fetched the first time the button is clicked. The field runs the same check as the server when it is left (`lib/phone-core.ts`, list-free).
- **Shown** as `+971 501234567` (`formatPhone`). **WhatsApp** links (`waNumber` / `waLink`) put the business's dialling
  code in front of a home number — never an assumed 91; a value that already carries the code is not given it twice.
- **Shown everywhere** through `<PhoneText>` / `showPhone` (lists, POS sheets, rentals, lanes, repairs, prints and public
  pages), so a number always reads `+<code> <number>`.
- Duplicate-mobile warnings compare the normalised digits.
- **Sending** (`components/phone/WhatsAppSend`): every WhatsApp share — invoice, statement, payment reminder, rental
  messages and reminders, repair messages — opens one dialog. The contact's saved numbers (mobile, alternate) are chips
  to pick from, plus "Other number"; the chosen number sits in the normal phone field (country code + number) and can be
  changed for this message only — it is never saved. The text is editable; WhatsApp (click-to-chat), SMS or Copy.
- The country-code list floats above the page (a portal), so a sheet or modal never clips it.

## 18. Time zone (`src/lib/format.ts`)
- Every date and time on screen, on prints, in CSV exports and on the kitchen screen is shown on the **business's clock**:
  `businesses.time_zone` (filled from its country — UAE → Asia/Dubai — and editable in Settings › Business). Stored
  timestamps stay UTC (`timestamptz`); only the display changes.
- Server components: `getSession()` sets the request's zone and `fmtDate` / `fmtDateTime` / `fmtTime` use it. Client
  components pass it: `const tz = useTimeZone(); fmtDate(x, tz)` (so server and browser print the same text). Route
  handlers and jobs pass the business's zone explicitly (`toCsv(…, tz)`). No business (super admin) → India.
- A calendar day (`YYYY-MM-DD`, a `date` column) prints as it is in every zone. "Today", ranges and dates typed on forms
  already use the business clock (`lib/dates.ts`).

### 18a. The shop's day (docs/43 §3.5)
- `businesses.settings.day_start` (hour 0 to 11, 0 = midnight, `dayStartOf`): a bill made before that hour counts in the day before.
- Use `lib/shop-day.ts` in SQL (`shopDaysWhere`, `shopDayOf`), `dayDate` / `dayClock` / `dayBegins` / `window` in reports (`f.dayStart`), `shopDay` / `presetRange` in code. Never write `at time zone` by hand for "today": `tests/shop-day.test.ts` lists the files that keep the calendar date, with the reason.
- **Calendar date:** the date on a bill, bill numbers, tax returns and e-invoices, account books, month lock, investor accounts, days overdue. **Shop's day:** everything that says today, yesterday, this week or this month about selling, paying, expenses and the kitchen, and token numbers.

## 19. Currency signs (`src/lib/format.ts`, `src/lib/currency-signs.ts`)
- The symbol is the business's own (`businesses.currency_symbol`, filled from its country, editable in Settings ›
  Business). Defaults: ₹ India, ⃁ Saudi Arabia (the official SAMA riyal sign, since migration 0104 — before
  that ﷼), د.إ UAE. `placeSymbol` keeps an Arabic symbol on the right side of the digits.
- The new signs — Saudi riyal **⃁ U+20C1** (Unicode 17, 2025; the Saudi default) and UAE dirham **U+20C3** (Unicode 18,
  2026; a business's choice) — are missing from many devices' fonts, so:
  - **In the app and on printed pages** our own font draws them: `src/app/fonts/currency-signs.woff2` ("Quikpair
    Currency", only those two glyphs, `unicode-range` so it loads only where used), first in `--font-sans`, the print
    template fonts and label sheets. The riyal glyph is SAMA's official artwork (`scripts/assets/saudi-riyal-sama.svg`);
    the dirham is drawn in the script. Rebuild it with `scripts/build-currency-font.py`. Label-printer pictures call
    `loadGlyphFonts()` before drawing.
  - **Text that leaves the app** (wa.me / SMS links, Copy, the share sheet, WhatsApp template parameters) goes
    through `plainSigns()`: ⃁ → "SAR", U+20C3 → "AED".
  - **Plain-ASCII output** (jsPDF, text-mode thermal receipts) prints the currency code (`asciiMoney`, `toAscii`).
  - **What the system draws, not the page** — dropdown lists (`<option>`) and hover tooltips (`title`) use the phone's
    or Mac's own fonts, so amounts there use `fmtPlain()` / `plainSigns(sym)` (SAR / AED). Everything else on screen
    — tables, forms, POS, totals, inputs, toasts, charts — is page text and gets our font.
