# Module — Sales, POS, Quotations, Drafts

Reference: `SellController`, `SellPosController`, `transaction_sell_lines`.

## Screens
- **/sales** — table: Date · Invoice no · Customer · Location · Status · Payment status · Total · Paid · Due · Return due · Shipping status · Payment methods · Added by. Filters incl. "Due only", "Overdue", "Direct sale vs POS", agent. Row actions: View, Edit, Payment, Return, Print, PDF, Share, Duplicate, Convert to draft, Cancel. Footer totals. **Tiles:** Today, This month, Still to collect and Kept for later; with any filter on, they add up the bills shown (docs/44 §4).
- **/sales/new** (invoice form) — header: Customer (search by name/mobile; shows due, credit limit, group, price group) · Price group · Date · Invoice scheme/layout (if multiple) · Location · Sales agent · Due date · Reference · Shipping (address, charges, status). Lines grid (see UI doc). Footer: discount (order + customer group auto), order tax, shipping, other charges, round-off, **grand total**, Payments (multi), balance due. Buttons: Save draft · Save as quotation · **Finalise** · Finalise & print.
- **/sales/[id]** — invoice view + tabs (Payments, Returns, Activity, Attachments); share panel (copy public link, WhatsApp, email, download PDF).
- **/sales/drafts**, **/sales/quotations** — lists; quotation actions: Edit, Convert to proforma, Convert to invoice, Copy, Print, Send.
- **/sales/returns** — list; **/sales/[id]/return** — lines pre-filled with returnable qty; refund now (payment out) or keep as credit.
- **/sales/import** — import sales from CSV/Excel (reference `import-sales` with preview): invoice no, date, customer (by mobile/code), lines by SKU, prices, payments; validates stock & numbering; used for migrating from another system or offline sheets.
- **/sales/orders** — **Sales Orders** (the order-taking feature: token, order type, delivery, promised time, station, quantity confirmation, reservation, invoice-from-order) — full spec in sales-orders.md.
- **/sales/shipments** — deliveries board by shipping status (ordered → packed → shipped → delivered) — v1.5.
- **/pos** — see 04-ui-ux-guidelines §POS.

**Line grid** (built 2026-10-06, `components/documents/LineGrid.tsx`, shared with purchases): Excel-style rows. Type in the item cell of the next row — Enter picks the product, or "Add … as a custom item" keeps the text as a non-stock line (`variationId 0` → the hidden custom product, name in `description`). Enter moves cell to cell and past the last cell to the next row; ↑/↓ rows; Ctrl+Delete removes, Ctrl+D copies a line. Focusing **Rate** opens the price list (default + each price group) and this customer's earlier rates for the item (date · qty · rate · disc, `line-rates.ts` `lastRatesAction`); ↓ + Enter applies one. Same item twice = two rows. Picking a customer switches the bill to their price group (contact's, else their customer group's), re-pricing lines whose rate wasn't typed by hand. Search works for sale-only users too (cost prices blanked).

## POS specifics
- Register must be open (opening cash). Cashier's location fixed by `default_location_id`.
- Add by scan (scanner, or the camera button next to the search — products.md §Scanning)/search/click; qty edit inline; **weighable items** open the scale capture widget (live weight from a connected scale — Web Serial/Bluetooth/agent — or a weight-embedded barcode from a label scale; see kitchen-orders.md §4c); per-line discount & price edit gated by permissions.
- **Park / resume** direct carts (one tap; parked carts shown as chips) for serving several walk-ins; kitchen orders never need parking.
- **Order mode** (Sales Order) vs **direct sale**: a direct sale invoices immediately; anything needing kitchen/packing/delivery/future date is a Sales Order first (sales-orders.md).
- **Order type** on the header: Dine-in (table, covers), Takeaway (token, packing charge), **Delivery** (address from the customer's saved addresses or new with map pin, phone, zone → **delivery charge** auto (zone/distance/free-above), rider, COD/prepaid, delivery status pipeline, delivery slip) — see kitchen-orders.md §1. Works for direct sales too (a shop delivering groceries without a kitchen).
- Kitchen orders: **Ready-by / delivery date-time** field on the order header, default now + 10 min (location setting / product prep time), quick chips (+10, +30, +1 h, tomorrow…), editable later from the orders table; printed on KOT & receipt.
- Actions: Cash (F10), Card (F8), Multi-pay (F9), Credit sale (checks limit), Draft (F4), Quotation (F5), Suspend (F6), Recent (F7), Cancel (Esc twice).
- Express checkout: exact cash, print, auto new sale.
- Receipt: 80/58 mm layout, business logo, GST breakup by rate, payment methods, change, footer text.
- Customer display mirrors the cart / payment / thank-you on a counter-facing screen (see §Customer display screen).
- Post-sale: "Print again", "Share WhatsApp", "New sale" toast.

## Customer display screen (counter-facing second screen)
Reference aipos `/customer-display` (`SellPosController@posDisplay`, `pos_settings.enable_customer_display`) — a bare page mirroring the cart. NextPOS makes it a proper, configurable **customer-facing display (CFD)**.

**What the customer sees**
| State | Content |
|---|---|
| Idle | Business logo/name, promo slideshow (images/video from R2), today's offers, QR to WhatsApp/catalogue; optional live **token board** (kitchen orders ready/preparing) for shops that also run a kitchen. |
| Cart in progress | Line items as they are added (name, qty × unit, price, line total; weighable items show the **live scale weight**), running subtotal, discounts, tax, **grand total** in large type; customer name/points if identified; item images optional. |
| Payment | Amount due, tendered, **change**; for UPI: **dynamic UPI QR** (amount-embedded intent) / gateway QR; card prompt; "Pay by credit" note. |
| Done | "Thank you", invoice/token number, saved amount, optional **rating prompt** (1–5 tap → `customer_feedback`), WhatsApp invoice link QR. |
| Order taken (kitchen sale) | Token number in large type, estimated ready time, "we will call your number". |

**How it connects (two set-ups, same page `/cfd/[terminalId]`)**
1. **Second monitor on the POS PC**: the POS opens the CFD in a second browser window; state syncs instantly via the browser `BroadcastChannel` (no network) — works offline.
2. **Separate device** (tablet/TV on the counter): the POS publishes cart events to Supabase Realtime **Broadcast** channel `cfd:<terminalId>` (ephemeral, no DB rows); the CFD device logs in once with a **device PIN** (like KDS). Fallback to BroadcastChannel when both run on the same device.
Events: `cart.updated {lines, totals, customer}`, `payment.started {due}`, `payment.tendered {method, amount, change}`, `sale.completed {invoice_no, token, total, share_url}`, `idle`, `scale.reading {weight, unit, stable}`.

**Terminals**
```sql
create table pos_terminals (
  id bigint generated always as identity primary key,
  business_id bigint not null references businesses(id),
  location_id bigint not null references locations(id),
  name text not null,                         -- 'Counter 1'
  default_station_id bigint references kitchen_stations(id),
  printer_id bigint references printers(id),  -- receipt printer
  scale_id bigint references scales(id),
  cfd_enabled boolean not null default false,
  cfd_device_pin text,                        -- hashed
  cfd_settings jsonb not null default '{}',   -- {show_images, show_tax, idle_media: [...], idle_after_seconds: 30, rating_prompt: true, upi_qr: true, theme, language}
  is_active boolean not null default true
);
-- users.default_terminal_id; cash_registers.terminal_id; documents.terminal_id (which counter billed)
create table customer_feedback (
  id bigint generated always as identity primary key,
  business_id bigint not null, location_id bigint, terminal_id bigint, document_id bigint,
  rating smallint, comment text, created_at timestamptz not null default now()
);
```
**Settings** (per terminal): enable, idle timeout & media playlist, show line images / tax breakup / savings, UPI QR (business UPI ID or gateway), rating prompt, language (customer-facing labels can differ from the POS language), theme colours/logo, token board on idle.
**Privacy**: the CFD never shows cost, margin, other customers' data, or the cashier's screen; customer name shown only as first name/mobile masked (setting).
**Permissions**: `pos.customer_display` (open/pair a CFD), `settings.devices` (terminals). **Reports**: feedback ratings by terminal/cashier/day.

## Rules
- Finalise assigns number from sequence, writes stock out + FIFO allocations, payments & allocations, computes payment status, due date.
- Edit and delete (cancel) window `transaction_edit_days` (Settings › Business "Edit / delete bills for", 0 = off); blocked if returns exist, and never once the bill is with ZATCA / has an IRN or e-way bill / was sent to the UAE ASP (make a return).
- Cancel: reverses stock and unallocates payments (payments stay as unapplied credit, or deleted with permission).
- Commission agent: `sale.commission_agent_id`, % from user; report only.
- Round-off rule from settings (none / nearest 1 / nearest 0.5).

## Merge invoices
Several billed invoices of one customer (typically one per order on the same day) become one — **Merge invoices** on the invoice page (`sale.merge`). The invoice being viewed is kept: its number, date and customer. Service: `sale-merge-post.ts` (`mergeSalesTx`), action/picker: `sale-merge.ts`.
- **Criteria**: same customer (not walk-in), same location, same trip; every invoice billed (`final`), no active returns, and an order / kitchen bill must be delivered first. **Same day** (business time zone) merges straight away; another day shows a warning (sales move to the kept invoice's date in sales / day book / profit / GST reports — flagged harder when the month differs) and needs an explicit "merge anyway" (`allowOtherDates`).
- **Lines move as they are** (renumbered after the kept invoice's lines). The same product on two invoices stays two lines (e.g. broiler 10 kg + broiler 2 kg): every report sums lines, each line keeps its own FIFO allocations (exact COGS / batch) and its own returnable quantity. Nothing is re-priced, re-taxed or re-issued.
- **Stock**: no new movements. The ledger is append-only, so the moved lines' movements stay filed under their original invoice (stock history shows the number the goods left on); `reverseDocumentStock` finds them through the line, and files each reversal under the same document id so pairs keep netting (edit after merge, cancel after merge).
- **Locked periods and e-invoices** (2026-12): every invoice in the merge — the kept one and the merged ones — must be dated after the books lock (`assertOpenPeriod`), and none may already be with an e-invoice authority (ZATCA-signed, IRN generated, sent to a UAE ASP: `assertNotWithZatca`). With ZATCA Phase 2 on, final bills are signed when saved, so merging (and continuing a running bill that is already signed) is refused there — correct it with a credit note instead.
- **Money**: payment allocations move to the kept invoice (one payment across two of them becomes one allocation); header totals are the plain sum (subtotal, tax + tax breakup, discount — several header discounts become one fixed amount — shipping / delivery / packing, other charges, round-off, grand total), so the merged total is exactly what was billed; paid/status refreshed. Customer balance unchanged.
- **The merged-away invoices** are `cancelled` with `cancelled_reason = "Merged into …"` and `meta.mergedInto {id, docNo}`; number kept in the register, totals kept for the record. The kept invoice records `meta.mergedFrom[]`. Orders that pointed at a merged-away invoice (`sales_order.parent_id`) now point at the kept one, and cancelling the kept invoice cancels all of them.
- Not undone automatically: to split again, cancel the merged invoice and bill again. Register totals (`meta.registerId`) count the merged invoice under the kept invoice's register.

## Permissions
`pos.access`, `sale.view|view_own|create|update|delete|cancel|merge|payments|edit_price|edit_discount|credit|credit_override|sell_below_cost|edit_number`, `quotation.*`, `draft.*`, `sale_return.*`, `print.invoice`.
