# Module — Inventory (Stock, Adjustments, Transfers, Opening Stock)

Reference: `StockAdjustmentController`, `StockTransferController`, `OpeningStockController`, `variation_location_details`, `ReportController@getStockReport`.

## Screens
- **/inventory/stock** — per location (or all): Product · Variation · SKU · Unit · Qty on hand · Alert qty · Cost (FIFO avg) · Stock value (cost) · Stock value (sale) · Potential profit · Sold (period) · Adjusted · Transferred. Filters: category, brand, location, low/out of stock, expiring in N days. Row: Adjust, Transfer, History.
- **/inventory/adjustments** — see §Stock adjustments below.
- **/inventory/transfers** — see §Stock transfers below.
- **/inventory/opening-stock** — see §Opening stock below.
- **/inventory/history** — stock movements ledger for a variation/location with running balance and document links; also as tab on product page. **Taken from** (2026-12-31): each stock-out lists the batches it took units from — quantity, batch no., the purchase it came on, received and expiry dates (`inventory.ts batchesTaken`). A cancelled bill lists none: its units went back.
- **/inventory/expiry** — layers with expiry date, days left, qty remaining; action "Remove expired stock" (creates adjustment).
- **/inventory/lots** — lot-wise stock (if lot numbers enabled).

## Batch (lot) numbers & expiry dates

Reference aipos: `enable_lot_number`, `enable_product_expiry`, `expiry_type` (add expiry / add manufacturing date + period), `on_product_expiry` (keep selling / stop selling / auto delete), `stop_selling_before`, `stock_expiry_alert_days`, `purchase_lines.lot_number/mfg_date/exp_date`, lot report, stock-expiry report with "remove expired stock". All kept and extended.

**Settings**
- Business: enable batches, enable expiry; expiry entry mode = *expiry date* or *manufacturing date + product shelf life* (auto-computes expiry); on expiry = keep selling / **stop selling** / auto-adjust out; stop selling N days before; alert N days before; FEFO on/off.
- Product: `track_batches` (batch mandatory on purchase), `track_expiry` (expiry mandatory), `shelf_life` (n days/months), `expiry_alert_days` override. Products without these flags behave as today (plain FIFO).

**Purchase entry** — on each line for a batch/expiry product: **Batch no.** (free text or auto-generated `{yy}{mm}{seq}` if left blank; combobox suggests existing batches of the product), **Mfg date**, **Expiry date** (auto from shelf life, editable), qty and cost. One purchase line = one batch (a bill with two batches of the same item = two lines). Validation: expiry > today (warn), expiry > mfg, batch mandatory when `track_batches`. Same fields on **opening stock**, **stock transfer** (batch travels with the qty), **adjustments** (pick batch), **production output** (batch = production ref by default, expiry from shelf life) and **purchase returns** (pick the batch being returned).

**Storage** — every inbound line creates a `stock_layers` row that *is* the batch: `lot_number`, `mfg_date`, `expiry_date`, `unit_cost`, `qty_remaining`, location. The same batch number received twice (two bills) = two layers with the same `lot_number` (batch-wise stock is their sum). Unique batch identity = (product/variation, lot_number, location).

**Selling**
- Default: **FEFO** (earliest expiry first) for expiry-tracked items, FIFO for the rest; expired (or within *stop-selling-before*) layers are skipped/blocked per setting.
- **Manual batch pick** at POS/invoice line (`sale.choose_batch`): dropdown shows batch, expiry, available qty, cost (if permitted); needed for pharma/food where the customer or invoice must show the batch. The chosen batch's layer is allocated directly. Line stores `lot_number`/`expiry_date` (copied from the layer) so the **invoice/label can print batch & expiry** (template fields).
- **Split across batches** (Sale form only, 2026-11-30, ported from PR 76): "Split across batches…" in the line's batch dropdown opens a window (received, purchase and supplier, lot / expiry, investors' deal, left, cost if permitted) to type how many to take from each batch; the total becomes the line's quantity. The line sends `batches: [{layerId, qty}]`; `issueStock({picks})` takes exactly those amounts (refused if they don't add up, a batch holds less, it is expired / not resalable, or without `sale.choose_batch`). A split of one batch is stored as the line's `layer_id`; a split over several is remembered in the bill's `meta.batchSplit` (line numbers), so editing the bill brings the split back (`lineBatchPicks`) unless the qty changes. Editing a billed invoice counts what it holds as available. The sale view's Batch column lists the batches each line took (with the investors' deal while it was open). The POS keeps the one-batch pick.
- Near-expiry **discount rule** (optional): discount % for items within N days of expiry, applied automatically (scheduled discount scoped by expiry).

**Returns** — sales return puts units back into the same batch layer(s) (see rules §4); if the returned goods are expired/damaged, mark "not resalable" → goes to an adjustment-out instead.

**Reports & screens**
- **Batch-wise stock** (aipos lot report): product · batch · mfg · expiry · days left · location · qty remaining · cost value · sold from batch · returned.
- **Expiry report** (aipos stock-expiry): layers expiring in N days / expired, qty & value; actions: *remove expired* (adjustment-out with reason `expired`), *mark down* (discount), *return to supplier* (purchase return pre-filled with that batch).
- **Batch traceability**: batch → purchases it came from, sales it went to (invoice, customer, date), transfers, adjustments — needed for recalls/complaints.
- **Alerts**: dashboard widget + daily notification for items expiring within alert days; low stock per batch not needed (per product).
- Stock history per batch.

**Permissions**: `stock.batches.view`, `sale.choose_batch`, `stock.expiry.manage`, `product.view_batch_cost`.

## Opening stock (with batches and expiry)

Reference aipos: `OpeningStockController` (per product: variation × location grid with qty, unit cost, lot number, mfg/expiry), `ImportOpeningStockController`, transactions type `opening_stock` status `received`, permission `product.opening_stock`. NextPOS keeps the grid and import, adds batch rows, a go-live "stock take" mode, and valuation checks.

**When it is used**: first go-live (all stock on hand), a new location/branch, a product bought before the system existed, or after migration when the old system's stock is trusted.

**Entry (per product)** — grid **location × batch rows**: for each location add one row per batch: **Batch no.** (auto/free), **Mfg date**, **Expiry date** (auto from shelf life), **qty**, **unit cost** (default = product purchase price; per-batch editable — old stock often has a different cost), rack/row (optional), serial numbers for serialised items. Products without batch tracking = one row per location. Date of opening stock (default = business start date or today; must be before any sale of that item).

**Bulk entry / import** — CSV/Excel with columns `sku, location, batch, mfg_date, expiry_date, qty, unit_cost, rack` (one line per batch), preview with per-row errors (unknown SKU/location, expiry < today warning, duplicate batch row → summed or rejected per setting), then post. Template download. Also a **count-style screen** for go-live: walk the shelves scanning barcodes, enter qty (+ batch/expiry prompts for tracked items), save progressively, post once.

**Storage** — one `documents` row type `opening_stock` per location (status `final`), lines per variation × batch with `lot_number`, `mfg_date`, `expiry_date`, `unit_price_exc` = cost; each line creates a `stock_layers` row (`received_at` = opening date, so opening batches are consumed **first** by FIFO/FEFO as expected) and `opening` stock movements. Opening stock **value** = Σ qty × cost, shown in stock-value and P&L (opening stock of the period).

**Editing** — allowed while the layer is unconsumed (change qty/cost/expiry directly); once partly sold, changes become an adjustment (reason `opening_correction`, abnormal) so history stays consistent; `product.opening_stock` + `stock.opening.edit`.

**Validation & checks** — cost required (> 0 unless free stock), qty > 0, expiry-tracked items need expiry, batch-tracked need batch; a product's opening stock can't be added twice for the same location/batch (edit instead); report "Products without opening stock" and "Opening stock value by location/category" to reconcile with the old system / physical count before go-live.

**Migration from aipos** — `opening_stock` transactions and remaining `purchase_lines` quantities (qty − sold − adjusted − returned) become opening batches with their `lot_number`, `exp_date`, `mfg_date` and `purchase_price` — so FIFO costs carry over exactly (doc 09).

**Permissions**: `stock.opening.create`, `stock.opening.edit`, `stock.opening.import`, `stock.opening.view_value`.

## Stock adjustments (with batches and reasons)

Reference aipos: `StockAdjustmentController` — `adjustment_type` normal/abnormal, `total_amount_recovered`, lines with `unit_price` (last purchase cost), `lot_no_line_id`, `remove-expired-stock`, stock-adjustment report (normal vs abnormal totals, recovered). NextPOS keeps this and adds configurable reasons, batch-level lines, stock counts, and approval.

**Reasons (configurable list, `stock_adjustment_reasons`)** — seeded: `damaged`, `expired`, `theft`, `lost`, `sample_free`, `own_use`, `wastage_production`, `wastage_kitchen`, `count_correction`, `found`, `returned_not_resalable`, `write_off`, `other`. Each reason has: direction (`out`, `in`, `both`), category **normal** (real loss) or **abnormal** (count correction / clerical), whether a **note/photo is required**, whether **approval** is required above a value, and an optional **expense category** mapping (loss posted to P&L under that head, e.g. "Wastage").

**Create**
- Header: location, date, reference, **reason** (drives direction & rules), notes, attachments (photos), amount recovered (insurance/staff), approver (if required).
- Lines: product/variation, **batch** (for batch/expiry items: pick the batch — shows expiry, qty in that batch; FEFO default for outs; "expired" reason pre-filters to expired batches), qty **out** or **in**, unit cost (out = FIFO cost of the batch/layer being consumed, read-only; in = last purchase cost by default, editable with permission), line value, serials if tracked, line note.
- **Quick actions that create adjustments**: *Remove expired stock* from the expiry report (one click per batch), *write off* from a sales return marked not-resalable, *abandoned kitchen order* (setting), production wastage (v1.5), receiving discrepancy on transfers.
- **Stock count (physical stocktake)** — separate screen: pick location (+ category/rack filter), enter counted qty per variation/batch (scan-friendly, mobile), system shows expected qty and difference; **Post** creates one adjustment with reason `count_correction` (in and out lines) after review; counts are saved as `stock_counts` with status draft/posted for audit; freeze sales during count optional.

**Statuses**: `draft` → (`pending_approval`) → `final` → `cancelled`. Stock moves only on `final`.

**Stock effect**
- Out: `adjustment_out` movement per batch/layer; allocation rows freeze the cost → the loss value is exact (not last purchase price).
- In: `adjustment_in` movement creating a **new layer** with the given batch/expiry/cost.
- Cancel reverses (restores layers / removes the created layer if unconsumed; otherwise blocked).

**Accounting/P&L**: normal adjustments (loss) reduce stock value and appear in P&L as "Stock adjustment loss" (or the reason's expense category); the amount recovered is a note on the adjustment, not money in the books — what is actually received is entered as Money in (other income), so the P&L does not net it off the loss (review M12); abnormal (count corrections) are shown separately so they don't distort wastage KPIs (aipos normal vs abnormal).

**Reports**: adjustment report by reason / category / location / batch / user with value and recovered; wastage trend; count variance report (counted vs expected, by rack/category, shrinkage %).

**Data**
```sql
create table stock_adjustment_reasons (
  id bigint generated always as identity primary key,
  business_id bigint not null references businesses(id),
  code text not null, name text not null,
  direction text not null default 'out',        -- out | in | both
  category text not null default 'normal',      -- normal | abnormal
  requires_note boolean not null default false, requires_photo boolean not null default false,
  approval_above numeric(18,4),                 -- null = never
  expense_category_id bigint references expense_categories(id),
  is_system boolean not null default false, is_active boolean not null default true, sort_order int not null default 0
);
-- documents (type='stock_adjustment'): meta.reason_id, meta.category, total_amount_recovered, approval_status/approved_by
-- document_lines: quantity (signed by direction), lot_number/expiry_date/layer_id (batch), unit_price_exc = cost, note
create table stock_counts (
  id bigint generated always as identity primary key,
  business_id bigint not null, location_id bigint not null references locations(id),
  status text not null default 'draft',         -- draft | posted | cancelled
  scope jsonb, counted_by bigint, started_at timestamptz, posted_at timestamptz, adjustment_document_id bigint references documents(id)
);
create table stock_count_lines (
  count_id bigint references stock_counts(id) on delete cascade,
  variation_id bigint not null, lot_number text, expected_qty numeric(18,4), counted_qty numeric(18,4), note text,
  primary key (count_id, variation_id, coalesce(lot_number,''))
);
```
**Permissions**: `stock.adjust.view`, `create`, `update`, `finalise`, `approve`, `cancel`, `delete`, `edit_cost`, `reasons.manage`, `count.create`, `count.post`.

## Stock transfer requests & approval (branch asks, source approves)

A branch that is short of an item **requests** stock from another location (or from the central godown); the source location (or a central approver) **approves / partially approves / rejects**, then fulfils it as a normal transfer. Reference aipos has *purchase requisitions* (branch → purchase) but no inter-location request; Quikpair has neither.

**Flow**
```
Requesting location            Source location / approver                 Both
─────────────────────          ─────────────────────────                  ─────
Create request (draft)  ──▶    Review: sees requested qty vs its own
  lines: item, qty,             available stock (and in-transit),
  needed-by date, priority,     batches/expiry at source
  reason/note                     │
Submit  ──────────────────▶     Approve (full / partial qty / substitute
                                item) · Reject (reason) · Ask for info
                                  │
                                Create transfer from request  ──▶  transfer in_transit
                                (lines pre-filled with approved qty,
                                 batch picked FEFO/manual)
                                                                   Receive at requesting location
                                                                   → request auto-closes when fulfilled
```
- **Who can approve**: `stock.transfer_request.approve` at the **source** location (store keeper/manager), or a business-level approver when `settings.transfer_request.central_approval = true` (head office decides for all branches). Optional auto-approve rules: below N value, or between locations of the same "group" (e.g. two counters of one shop).
- **Statuses**: `draft → submitted → approved | partially_approved | rejected | cancelled → in_fulfilment (transfer created) → fulfilled | partially_fulfilled → closed`. A request can be fulfilled by **several transfers** (split shipments) and from **several source locations** (approver can redirect lines to another location that has stock).
- **Suggestions**: a "Reorder from other locations" screen lists low-stock items at the branch alongside other locations' available stock → one click builds a request. Also from a sale that failed on stock ("not available here — request from Godown?").
- **Notifications**: submitted → source/approver users (in-app, optional WhatsApp); approved/rejected → requester; overdue (needed-by passed, not fulfilled) → both.
- **Auditing**: every state change logged with user, time, note.
- **Reports**: open requests by location/age, fulfilment time (submitted → received), rejection reasons, request vs approved vs received quantities (service level per source).

**Data**
```sql
-- documents type 'stock_transfer_request': location_id = requesting location, meta.from_location_id = preferred source (nullable = any),
--   status as above, needed_by (uses promised_at), priority (meta), notes; approval_status/approved_by/approved_at reused
-- document_lines: quantity = requested; quantity_approved; quantity_fulfilled; substitute_variation_id; reject_reason; source_location_id override
alter table document_lines add column quantity_approved numeric(18,4), add column source_location_id bigint references locations(id), add column substitute_variation_id bigint references variations(id);
-- transfers created from a request: documents.parent_id = request; transfer lines source_line_id = request line (quantity_fulfilled maintained)
alter type doc_type add value 'stock_transfer_request';
```
**Permissions**: `stock.transfer_request.view_own_location`, `view_all`, `create`, `submit`, `approve`, `reject`, `fulfil` (create transfer from request), `cancel`, `settings`.

## Stock transfers between locations (with batches)

Reference aipos: `StockTransferController` — paired `sell_transfer` + `purchase_transfer` transactions, statuses `pending → in_transit → completed`, `shipping_charges`, print transfer note, `updateStatus`. NextPOS keeps the flow, adds batch-level movement, receiving with discrepancies, and an in-transit location.

**Create (source location)**
- Header: from location, to location, date, reference, expected arrival, transporter/vehicle, transfer charges (optional, recorded on the transfer only — enter the carrier's bill as an expense; review M10), notes, attachment; **"From request"** picker pre-fills lines with approved quantities and links the transfer to the request.
- Lines: product/variation, **batch** (for batch/expiry products: default FEFO auto-pick, or manual pick from the source's batches showing expiry/qty), qty (≤ available in that batch at source), unit; non-batch items pick FIFO automatically. Serialised items: pick serials.
- Save as **draft** (no stock effect) or **Send**.

**Statuses**
| Status | Stock effect |
|---|---|
| `draft` | none |
| `in_transit` (sent) | source: `transfer_out` movement per batch; the layer's `qty_remaining` reduced; goods sit in a virtual **in-transit** bucket (`stock_levels` for the transfer, reported as "in transit" per location pair) so neither location can sell them |
| `received` (completed) | destination: `transfer_in` movement per batch; **one new layer per source batch at the destination, with that batch's `lot_number`, `mfg_date`, `expiry_date` and `unit_cost`** (no averaging, no transport added — review M10); batch identity and cost are preserved end-to-end |
| `partially_received` | received qty < sent (a short receipt takes the first batches that left); the rest is the shortfall: it stays out of stock and the P&L shows it as **Stock lost in transfer** (documents with `meta.carriedLayers`) |
| `cancelled` | before receive: reverses `transfer_out` back into the original source layers |
Setting `transfer.auto_receive` = true collapses send+receive into one step for single-owner shops (aipos default behaviour).

**Receive (destination location)**
- Receiver sees the sent lines (batch, expiry, qty) and enters **received qty** per line; shortages/damages become a **discrepancy** line with reason (`short`, `damaged`, `expired`, `excess`) → posted as an adjustment-out at in-transit (loss) or adjustment-in at destination, with a discrepancy report; requires `stock.transfer.receive`.
- Scan-to-receive: scanning the transfer note QR opens it; scanning item barcodes increments received qty.

**Documents & print**
- Transfer note (delivery challan) with batches/expiry, qty, values, QR; e-way bill fields (v1.5). Printable at both ends; WhatsApp share to the receiving branch.

**Data**
- One `documents` row type `stock_transfer` with `location_id` = source, `meta.to_location_id`, `status` as above, `shipping_charges`; lines carry `lot_number`/`expiry_date`/`layer_id` picked at source and `quantity_received`; `stock_layer_allocations` link the out-lines to source layers; the in-lines create destination layers with `source_line_id` → the transfer line (traceability: destination batch → transfer → source purchase).
- `stock_transfer_discrepancies (transfer_line_id, qty, reason, action, note)`.

**Reports**: transfers list by status/location pair, in-transit stock, discrepancy report, batch traceability across locations, stock report "transferred in/out" columns (aipos).

**Permissions**: `stock.transfer.view`, `create`, `update`, `send`, `receive`, `cancel`, `delete`, `view_in_transit`.

## Stock engine (lib/services/stock.ts)
```ts
recordMovement(tx, { variationId, locationId, type, qty, unitCost?, documentId, lineId, at })
  -> insert stock_movements; update stock_levels (row lock)
  -> if qty > 0: insert stock_layers
  -> if qty < 0: allocateFifo(tx, ...) consuming layers (FIFO / FEFO), insert allocations
reverseDocument(tx, documentId) -> opposite movements, restore layers' qty_remaining, delete allocations for lines
recomputeLevels(businessId) -> nightly; logs drift
```

**One valuation** (review H10, `services/stock-value.ts`): the books, the P&L, the stock reports and the dashboard all read Σ `stock_movements.quantity × unit_cost`; the nightly `stock_drift_check` (and STOCK_SELF_CHECK in tests) now also flags any pair whose open batches are worth something else (more than 0.05 apart; oversold pairs skipped).

**Value invariant** — per variation + location, Σ `stock_movements.quantity × unit_cost` (the books' closing stock, gl.ts / reports/profit.ts) = Σ `stock_layers.qty_remaining × unit_cost` (the stock report, dashboard). Two paths keep it:
- **Overselling then receiving** — a sale past zero is issued at the last known cost with no batch. When a receipt (or a return / cancel) covers that backlog, `absorbBacklog` allocates the batch to the oversold sale lines themselves, newest first, and, where the line's cost differs from the batch cost, writes a pair on that line of its own type (+qty @ old cost, −qty @ batch cost, dated the receipt). COGS and the books move to the batch cost in the receipt's period; a later return or cancel of that sale hands the units back to that batch at that cost. Backlog with no oversold line found (history from before 2026-12) stays pinned to the receipt line, as before.
- **Batch cost changes** — `addCostToLayer` (refurbish cost) and `adjustLayerCost` (cost correction) write a `revaluation` pair on the batch's source line: −qty_remaining @ old cost, +qty_remaining @ new cost, net quantity 0, shown as "Cost change" in stock history. It is not a sale, opening stock or a loss, so it only moves the stock value.

**Reversing an edited line** — `reverseDocumentStock` gives units back at the batch costs they left at only for a line whose rows still in effect all come back; a line already reversed once (an edited sale) carries that reversal's rows, written at batch cost, so each row's plain opposite is exact (taking the batch costs again there drifted the value by the difference — tests/sale-edit.test.ts, deterministic since allocations are read in order).

**Goods in transit** (review M10): a sent transfer not yet received still counts as stock — `stock-value.ts inTransitValue` adds it to the books' stock value (gl.ts `stockValues`, Balance Sheet) and to opening / closing stock in the FIFO P&L. Tests: `tests/transfer-carry.test.ts`.

**Turning on "Track stock"** (review M11): purchases received while the product did not track stock come in **today, as opening stock** at their own cost (`product-past-stock.ts`), not on the purchase's date — that period may be closed, and back-dating would change its closing stock and profit. The movement still points at the purchase line.

Tests: `tests/stock-value.test.ts`.

## Alerts
Low stock (≤ alert qty), out of stock, expiring within `stock_expiry_alert_days` — dashboard + bell + optional daily WhatsApp/email digest.

## Permissions
`stock.view|adjust|transfer|opening|view_value`.
