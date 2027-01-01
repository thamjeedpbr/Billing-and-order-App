# Module — Purchases, Purchase Orders, Purchase Returns

Reference: `PurchaseController`, `PurchaseOrderController`, `PurchaseReturnController`, `CombinedPurchaseReturnController`, `purchase_lines`.

## The default flow (simple — one document)

```
Create Purchase Order  ──▶  status: ordered      (no stock, no money; printable/sendable PO to supplier)
        │  goods arrive
        ▼
Receive / Approve receipt ──▶  status: received  (enter actual qty, batch no., mfg/expiry per line → stock IN, FIFO cost layers created)
        │
        ▼
Record the supplier bill & payments any time (paid / partial / due)
```
- It is **one `purchase` document** whose status moves `ordered → received` (exactly like aipos's purchase with status *ordered / pending / received*). No separate PO + purchase pair.
- **Ordered**: header (supplier, date, expected date, reference, location, terms, notes, attachment) + lines (product, qty, unit, price, discount, tax). Printable/WhatsApp-able as a **Purchase Order**. Editable freely. Zero stock effect.
- **Receive (approve)**: `purchase.receive` permission. The receiver sees each ordered line and enters **received qty** (default = ordered), **batch no.**, **mfg date**, **expiry date** (mandatory for tracked products), rack, serials, and can add a line the supplier sent extra or short-receive. On confirm → status `received`, stock movements + one cost layer per line/batch; short/over quantities kept on the line (`quantity_ordered` vs `quantity`) for the supplier report. **Partial receiving** (`partially_received`): receive some lines now, the rest later → each receive is logged; the document is `received` when all done or the remainder is cancelled.
- **Pending** (optional, aipos): bill received but goods not yet — money only, no stock. Enable per business if you need it; otherwise the status list is just ordered → received.
- **Line grid** (built 2026-10-06): same Excel-style grid as sales (modules/sales.md). Rate = unit cost: the list shows the product's last cost and this supplier's earlier rates. **Custom (non-stock) lines** — transport, packing, a one-off item — post on the hidden custom product with the typed name; receiving bills them but moves no stock and leaves the placeholder's prices alone.
- **Supplier bill no.** (`documents.reference_no`, built 2026-10-06): Settings → Business → Purchases — *required* (default off) and *unique per supplier per financial year* (default on; `settings.purchases.supplier_bill`). Checked in `purchases.ts` (`assertSupplierBill`, supplier row locked, case/space-insensitive, cancelled purchases ignored, returns not checked); the form warns on blur before Save. Index `documents_supplier_ref_idx` (drizzle/0018).
- **Supplier's bill (files)** (built 2026-11-28): one PDF, several photos or several PDFs on a purchase — on **Buy stock** (`PurchaseForm`, under the bill number), on the **purchase page** (`SupplierBills`: view, download, add, remove) and on **Simple POS › More › Buy stock** (Bill photo / Attach bill). On the forms the files wait until the purchase is saved, then go up one by one; a failed upload keeps the purchase and says so (add it again on the purchase page).
  - **Shrunk in the browser before upload** (`components/purchases/shrinkBill.ts`, rules in `lib/purchase-bills.ts`): photos → long side 2000 px (small print on an A4 bill stays readable, ~170 dpi), WebP at 0.8 (JPEG 0.85 where the browser can't write WebP); a 3–12 MB phone photo comes down to a few hundred KB. HEIC is converted where the browser can open it (Safari), else sent as it is. **PDFs:** every large plain-JPEG image inside (phone scans, photographed pages — what makes a PDF big) is decoded, fitted into 2000 px and saved again as JPEG 0.8, then the PDF is rewritten with compressed object streams (`lib/pdf-shrink.ts` on `pdf-lib`, loaded only when a PDF is picked). Text and vector pages, CMYK / masked / Flate / JBIG2 images are left byte-for-byte — so a PDF from the supplier's billing software stays as it was; we don't rasterise pages (that would lose the text and often grow the file). The original is kept whenever shrinking saves under 5 %. After shrinking a file must be ≤ 5 MB (server action limit 6 MB); 12 files per purchase.
  - **Stored in the business's selected store** (Settings › Storage → platform default → built-in Supabase, `lib/files/storage.ts`), `attachments` bucket, key `<business_id>/purchases/<supplier>/<purchase date>/<purchase no>-<random>.<ext>` — names made folder-safe (accents dropped, anything else → `-`, no `..`), the date on the business clock, the random part so two files never collide. Rows in the shared `attachments` table (entity `purchase`, kind `bill`, `entity_id` = the purchase document); no migration.
  - **Permissions:** `purchase.attach_bill` to add / remove (given on first seed to every role and override holding `purchase.create`), `purchase.view_attachments` (or `attach_bill`) to see them. Removing checks the file belongs to that purchase. Download links are signed for an hour and save under the file's name.
- **New product from a purchase** (2026-12-31, `product.create`): a typed name no product has offers two choices, use it as a custom item (Enter, as before) or create it as a new product; a custom line already on the purchase has **+ Create product**. A small window (`products/NewItemModal`) asks for name, cost, selling price, unit and tax, with the name, cost and tax from the line filled in. The product tracks stock and takes the line's place, keeping quantity, discount and note (`lib/new-item-line.ts`). On phones too; not on sales or Simple POS. Enter pressed before the search has answered waits for it (`TypeAheadCell`), so an existing product never goes in as a custom item.
- **Items that don't track stock** (2026-12-31): the purchase is received but nothing goes into stock, and every screen says so: a warning on Buy stock (phone too) and on Receive, the message after saving, and a "Not added to stock" note on the purchase page. Custom items are left out.
- **Bill & payment**: the supplier's invoice number/date and the payments can be added at ordered or received stage; the due appears in payables on `received` (setting: or on bill entry).
- Batch/expiry therefore lives on the **purchase line at receive time** (see inventory.md §Batch & expiry) — the same line becomes the stock layer; nothing extra to fill in elsewhere.
- Going back `received → ordered` reverses stock (blocked if any of that batch is already sold).
- **Posting date = first receipt date** (2026-12): the books post a purchase from its first receipt on, so that receipt moves `doc_date` from the order date to the receipt date (the order date is kept in `meta.orderedOn`). The supplier bill, input tax and the stock then land in the period the goods came in, and the books lock is checked against that date — a PO dated in a locked month can still be received in an open one. Later partial receipts don't move it; going back to `ordered` puts the order date back.

- **Cancel a purchase** (built 2026-12-06, `changePurchaseStatusTx` in purchase-post.ts): received stock is reversed (refused if a batch was already used), the purchase number stays, marked cancelled. Refused while it has an open return to the supplier (cancel the return first) or investors' money on it (Undo investment first). When something was paid the dialog asks what happens to it, like cancelling a sale: **Supplier pays it back** (a mirror refund payment into cash / bank; the original payment is never deleted), **Use it for their other bills** (their received purchases, oldest first; the rest stays as advance), or **Keep as advance with the supplier** (their wallet). A purchase with no supplier can only be refunded. Once stock is in, cancelling or reverting the receipt is allowed only inside Settings › Business "Edit / delete bills for (days)" (`transaction_edit_days`, from the receipt date); a purchase order not yet received can be edited or deleted any time.

## Screens
- **/purchases** — table: Date · No. · Supplier · Location · Status (ordered / partially received / received / cancelled) · Payment status · Grand total · Paid · Due · Added by. Filters: supplier, status, payment status, location, date, expected-date overdue. Row actions: View, Edit, **Receive**, Add payment, Return, Print PO/GRN, Cancel. KPIs: open POs value, due, count; with any filter on, the purchases shown are added up instead (docs/44 §4).
- **/purchases/new** — header: Supplier (combobox + quick add, shows due & pay terms) · Expected date · Supplier reference · Date · Location · Pay term · Attach quotation/bill · Currency & exchange rate (if enabled). Lines: Product (search by name/SKU/barcode; quick add) · Qty · Unit · Unit cost (exc/inc linked) · Discount % · Tax · Line total · **Selling price** (optional, updates product) · Profit %. Footer: discount, order tax, shipping, other charges (labelled), grand total. Buttons: Save (ordered) · Save & print PO · Save & receive now (goods already here — asks batch/expiry immediately).
- **/purchases/[id]/receive** — receive screen: per line ordered qty · **received qty** · **batch no.** (auto/free, suggests existing) · **mfg** · **expiry** (auto from shelf life) · rack · serials · note; add extra line; "Receive all as ordered" shortcut; scan barcode to jump to a line; confirm → stock in. Prints **GRN** (goods received note) with batches.
- **/purchases/[id]** — tabs Overview · Receipts (each receive event) · Payments · Returns · Activity; actions as above.
- **Simple POS › More › Buy stock** — the counter's quick purchase (`services/counter-purchase.ts` → `purchase-post.ts quickPurchaseTx`): supplier (search or + New with name & phone, shows what we owe), items as tiles (last cost shown), each as quantity × price paid per unit with tax (the product's tax category splits it), optional supplier's bill no., then Cash / UPI / Card or **Credit**. One transaction: the purchase, received in full into stock, and either paid in full out of the cashier's open register (shows under "Money paid out" on the day report) or left unpaid on the supplier's account. Batch / expiry-tracked products and shared-stock variants go through /purchases. Only stock-tracked products are listed: when nothing shows because the matching items don't track stock, the list (and a scan) says to turn on Track stock in Products; when loading fails it says so with **Try again**. Needs `purchase.create` + `purchase.receive`; paying now needs `purchase.add_payment`.
- **/purchases/returns** — list; **/purchases/[id]/return** (against purchase: lines limited to returnable qty) and **/purchases/returns/new** (combined return: any supplier, any product, current cost).
## Rules
- Stock & layers only on receive (`received` / each partial receipt). Reverting a receipt is blocked if any of its batch is consumed.
- **The bill follows what came in** (review H1, `purchase-post.ts rebillPurchase`): after every receipt each line's `quantity` is its received quantity (`quantity_ordered` keeps the order) and the totals are worked out again — a part-received purchase owes the supplier only for what arrived, and receiving more than ordered (up to 150%) owes for the extra, so the supplier's balance, the ledger and the stock agree. Unit prices and tax per unit never change; shipping and other charges stay whole; a fixed bill discount is shared in proportion to the value billed. Reverting the receipt puts the ordered quantities and totals back. Paid ahead for more than arrived → the purchase shows overpaid.
- **Batch cost is net of the bill discount** (review H10): a received batch costs the unit price less the line's share of the bill discount (percentage, or the fixed amount over the ordered value), plus its share of shipping / other charges.
- **Paying a supplier** needs `purchase.add_payment` **and** `payment.pay_supplier` (review H4) — on the purchase, at the counter (Buy stock) and with investors' money. The Store keeper role no longer gets the purchase payment keys by default. Buying a used phone from a walk-in seller is not a supplier payment and keeps its own rights.
- **Edit a received purchase** (built 2026-12-15, `purchase-post.ts editReceivedPurchaseTx`): Edit on a fully received purchase saves in one step — its stock comes out, the form's supplier / date / lines / prices are written, and every line is received again on the purchase date with the batch, expiry and serials its item had (a new batch- or expiry-tracked item can't be added this way). Allowed inside Settings › Business "Edit / delete bills for (days)", while none of its stock is sold or used, with no open return or investors' money, and not below what was already paid; needs `purchase.update` + `purchase.revert_receipt` + `purchase.receive`. The lines it had move to a `purchase_revision` document (status `superseded`, drizzle/0099) so the stock ledger rows that name them stay as they were — this also fixed editing an order whose receipt was reverted. Part-received purchases: revert the receipt first. *Later:* editing after some stock is sold (rewrite that layer's cost and re-derive COGS).
- Supplier due = grand_total − paid_total; purchase return reduces supplier due (allocation of return as negative, or refund payment `direction = in`).
- Purchase in foreign currency: line prices stored in business currency after `exchange_rate`; original kept in `meta`.
- Landed cost option spreads shipping/other charges over lines by value.
- **A different cost at receipt reprices the line** (review M5, `purchase-post.ts repriceLine`): its price before discount, tax, price with tax, a fixed line discount and its tax breakup scale to the new cost, so the bill (and what the supplier is owed) is what the stock came in at.

## Permissions
`purchase.view|view_own|create|update|delete|update_status|payments`, `purchase.view_attachments`, `purchase.attach_bill`, `purchase_order.*`, `purchase_return.*`.

---

# Optional add-ons (OFF by default — enable per business when needed)

These exist in the design for larger multi-branch set-ups. A single business that just orders and receives never sees them.

## A. Purchase order approval before sending (setting `purchase.po_approval = on`)

Reference aipos POs go straight to `ordered` with no approval. NextPOS adds an approval gate using the shared `approval_rules` (entity `purchase_order`).

**Flow**
```
Purchase user                      Approver(s)                              Supplier
──────────────                     ───────────                              ────────
Create PO (draft) ──▶ Submit ──▶   Review: lines, prices vs last price /     Send (email / WhatsApp / print)
                                   price list, supplier terms & dues,         ◀── only allowed when status = approved
                                   budget, requisition link
                                   Approve · Approve with changes ·
                                   Reject (reason) · Return for edits
                                       │
                                   status = approved ──▶ Send ──▶ status = ordered (sent_at, sent_via)
                                                                 ──▶ supplier acknowledges (optional) ──▶ partially received / completed
```
- **Statuses**: `draft → pending_approval → approved | rejected | returned → ordered (sent) → partially_received → completed | cancelled`. Editing an *approved* PO (price/qty/lines) resets it to `pending_approval` unless the change is within the "minor change" tolerance in settings (e.g. ±2 % value, delivery date only).
- **Rules** (`approval_rules`, entity `purchase_order`): by **PO value** thresholds, by location, by supplier (new supplier or supplier over credit → always approve), by category; multi-level (buyer → manager → owner); **auto-approve** below a value or when created from an already-approved requisition with no price/qty increase; SLA reminders; delegate approver (out of office).
- **What the approver sees**: line prices vs last 3 purchase prices and the supplier's price list (highlight increases), quantity vs requisition/reorder need, supplier outstanding & pay terms, open POs with the same supplier, budget usage for the category/month, attachments (quotation from supplier), comments thread.
- **Sending**: "Send to supplier" button enabled only on `approved`; records `sent_at`, `sent_via` (email/WhatsApp/print/manual), the PDF snapshot sent (R2) and the message log (share_logs); supplier public link lets them **acknowledge** and enter an expected date (optional, `supplier_ack_at`).
- **Receiving against an unapproved PO is blocked**; goods received without a PO must be a direct purchase (permission `purchase.create_without_po` if the business enforces PO-only buying — setting `purchase.require_po`).
- **Audit & reports**: approval chain stored in `meta.approval_chain`; reports: POs awaiting approval by age/approver, approval turnaround, price increases approved, PO value by supplier/period, PO → receipt lead time.

**Data**: `documents` type `purchase_order` statuses as above; `approval_status`, `approved_by`, `approved_at` (already on documents), `meta.approval_chain`, `sent_at`, `sent_via`, `supplier_ack_at`; `po_comments` via `document_comments (document_id, user_id, body, created_at)` (also used by requisitions/expenses).

**Permissions**: `purchase.order.submit`, `purchase.order.approve`, `purchase.order.reject`, `purchase.order.send`, `purchase.order.edit_after_approval`, `purchase.create_without_po`, `settings.approval_rules`.

## B. Purchase requisitions from locations with approval (setting `purchase.requisitions = on`)

Reference aipos `PurchaseRequisitionController` (`purchase_requisition` transactions with `required_by`, statuses ordered/partial/completed, lines converted into POs via `purchase_requisition_ids` / `purchase_requisition_line_id`) — no approval step there; NextPOS adds approval, budgets and better sourcing.

**Flow**
```
Branch / store keeper                Approver (manager / purchase head)            Purchase team
──────────────────────               ───────────────────────────────────          ───────────────────
Create requisition (draft)  ──▶      Review: item, qty, current stock at the       Convert approved lines into
  lines: item, qty, unit,             location, other locations' stock, last        one or more POs (grouped by
  required-by date, priority,         purchase price/supplier, est. value            supplier), or into a transfer
  reason, preferred supplier            │                                            request if another location
Submit ─────────────────────▶       Approve (full / partial / change qty /          has stock
                                     suggest transfer instead) · Reject (reason)     │
                                     · Return for changes                        PO → purchase received
                                                                                   ▶ requisition lines fulfilled
```
- **Statuses**: `draft → submitted → approved | partially_approved | rejected | returned → in_procurement (PO created) → partially_fulfilled | fulfilled → closed | cancelled`.
- **Approval rules** (settings): approver = location manager and/or business purchase approver; **value thresholds** (≤ ₹5,000 auto-approve, ≤ ₹50,000 manager, above → owner) — multi-level chain; per-category approvers optional; SLA reminder if not actioned in N hours.
- **Sourcing help** for the approver: current stock & sales velocity (last 30/90 days) at the requesting location, stock in other locations (→ "convert to transfer request"), last 3 purchase prices & suppliers, open POs for the item, estimated total value; **budget check** against expense/purchase budget per category/month (v1.5).
- **Conversion**: "Create PO" picks approved lines (select all / by supplier), pre-fills the PO with supplier, prices (last price or price list), required-by; multiple POs from one requisition; a PO line keeps `source_line_id` → requisition line; `quantity_fulfilled` updated when the purchase is **received**, not when the PO is placed (aipos tracks at PO). Remaining qty can be re-sourced or cancelled.
- **Auto-requisition** (optional): nightly job proposes a draft requisition per location from low-stock items (reorder level & reorder qty per product/location) for the store keeper to review.
- **Notifications**: submitted → approvers; approved/rejected/returned → requester; PO placed / received → requester; overdue required-by → both.
- **Reports**: open requisitions by location/age/value, approval turnaround, requisition → PO → receipt lead time, rejected lines, requested vs approved vs received, requisitions by category.

**Data**
```sql
-- documents type 'purchase_requisition': location_id = requesting location, status as above, promised_at = required_by,
--   meta: {priority, reason, preferred_supplier_id, approval_chain: [{level, user_id, status, at, note}], estimated_value}
-- document_lines: quantity = requested; quantity_approved; quantity_fulfilled (from received purchases); unit_price_exc = estimated price;
--   preferred_supplier_id; reject_reason; converted_to = 'po' | 'transfer_request'
alter table document_lines add column preferred_supplier_id bigint references contacts(id), add column converted_to text;
alter table products add column reorder_level numeric(18,4), add column reorder_quantity numeric(18,4);   -- per product (per-location overrides in product_locations)
alter table product_locations add column reorder_level numeric(18,4), add column reorder_quantity numeric(18,4);
create table approval_rules (                                   -- shared with expenses / transfer requests
  id bigint generated always as identity primary key,
  business_id bigint not null references businesses(id),
  entity text not null,                                         -- purchase_requisition | expense | stock_transfer_request | purchase_order
  location_id bigint references locations(id),                  -- null = all
  category_id bigint,                                           -- optional scope
  min_value numeric(18,4) not null default 0, max_value numeric(18,4),
  level smallint not null default 1,
  approver_role_id bigint references roles(id), approver_user_id bigint references users(id),
  auto_approve boolean not null default false,
  sla_hours int, is_active boolean not null default true
);
```
`purchase_requisition` added to `doc_type`; PO lines/purchase lines link via `source_line_id`.

**Permissions**: `purchase.requisition.view_own_location`, `view_all`, `create`, `submit`, `approve`, `reject`, `convert_to_po`, `cancel`, `settings`, `settings.approval_rules`.


