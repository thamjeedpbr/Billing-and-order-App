# Module — Sales Orders (order → fulfil → invoice)

The single "order" concept of NextPOS. A **Sales Order (SO)** is a customer order taken *before* the invoice: at the counter (token), by phone/WhatsApp, for delivery, for a future date, for a wholesale customer, or anything that must be cut / cooked / weighed / packed / produced first. The **kitchen flow** (modules/kitchen-orders.md), **delivery flow** and **quantity confirmation** are all *fulfilment* of a sales order — not separate document types. When the order is fulfilled it becomes an **invoice** (`sale`).

Direct sales (walk-in, take from shelf, pay, go) skip the SO entirely — POS creates the invoice straight away, as before.

## Lifecycle
```
draft ──▶ confirmed ──▶ in_progress ──▶ ready ══▶ [draft bill auto-created] ──▶ invoiced (bill paid/finalised) ──▶ delivered / served ──▶ completed
   │           │  (kitchen: sent/preparing)   (ready_to_bill)                         (delivery: out → delivered)
   └───────────┴───────── cancelled (reservation released, kitchen lines voided) ──────────────────────────────
partially_invoiced : some lines invoiced (split deliveries) — remaining stay reserved
```
| Status | Meaning | Stock |
|---|---|---|
| `draft` | being typed | none |
| `confirmed` | customer committed; token/number assigned; **stock reserved** (if reservation on); kitchen tickets sent (if kitchen lines) | reserved |
| `in_progress` | preparing / packing / producing | reserved |
| `ready` | all lines confirmed (actual qty known). **The system automatically creates a draft bill** (`sale`, status `draft`, `parent_id` = order) with the confirmed quantities, prices and charges, advance attached. It appears in the **Pending bills** panel. | reserved |
| `invoiced` / `partially_invoiced` | invoice(s) created from the order (`sale.parent_id = SO`) | reservation → real stock-out on the invoice |
| `delivered` / `served` → `completed` | handed over; payments settled | — |
| `cancelled` | released; reason logged; stage-dependent permission and stock action; advance refunded / kept as credit (kitchen-orders.md §4d) | released |

## What an SO carries (all fields you already asked for)
- Customer (or walk-in), **order type** dine-in / takeaway / delivery (table & covers, packing charge, **delivery address, zone, delivery charge, rider**), **token no.** (daily sequence), **promised / delivery date-time** (`promised_at`, default now + 10 min, editable, drives KDS sort & escalation, advance orders fire later), **station** default & override, source (pos / phone / whatsapp / web / aggregator), price group, notes, attachments.
- Lines: product/variation, **ordered qty**, unit, price (frozen at order time, or "price at invoice" per setting), discount, tax category, kitchen item flag, modifiers/notes, **actual/confirmed qty** (from the kitchen/scale), batch (optional pre-pick), serials, `quantity_invoiced`, `quantity_delivered`.
- Money: estimated totals; **advance / prepayment** (payment allocated to the SO; moved to the invoice on invoicing; excess → change or wallet); credit-limit check at confirm.

## Real-life rules (see 16-pos-tablet-flow-and-ui.md for the cross-check)
- **One cart = one order = one bill.** Any kitchen item in the cart makes the whole cart an order; non-kitchen lines are not sent to the kitchen and are billed together when the order is ready.
- POS (2026-09-17): **Send (KOT)** (pay at collection, on the actual weight) or **Pay** (= *Send & Pay*: the order is sent and the money is recorded as an advance; the cutter confirms the real weight and the bill is raised at hand-over for that weight — balance collected or excess refunded). **Pay & complete** bills now and marks delivered with no kitchen ticket. (Decided 2026-09-17, replacing the short-lived "billed now, weights locked" behaviour.) Only products with `requires_processing` go to a station.
- **Order unit vs billing unit**: a product may be ordered in pieces / half / quarter and billed in kg (`order_unit`, `billing_unit` on the product); kitchen confirms the billing quantity.
- Adding an item to an open order sends only the new line (ADDED slip); removing an unconfirmed line sends VOID.
- Staff-facing words: Send, Bill, Cancel, Park; numbers: token and bill number only.

## Stock reservation
- Setting per location: `sales_order.reserve_stock = off | on_confirm | on_ready`. With reservation on, `stock_levels.qty_reserved` increases at confirm; **available = on_hand − reserved** is what POS/other orders see (so the 10 kg promised for Tuesday can't be sold to a walk-in).
- Reservation is by quantity; optional **per batch** (`reserve_batch`) for expiry-sensitive promises. Products with `manage_stock = false` are never reserved.
- Released on cancel, on invoicing (becomes the real stock-out), or automatically `release_after_hours` past `promised_at` (with a notification) — setting.
- Shortage at confirm: warn / block / allow (setting); "Cannot fulfil" list feeds purchase requisition / production order / transfer request suggestions.
- Kitchen counters typically run `reserve_stock = off` (stock is cut on demand); wholesale/godown runs `on_confirm`.

## Fulfilment paths (chosen automatically by the lines / order type)
| Path | Trigger | What happens |
|---|---|---|
| **Kitchen / cutting** | any line is a kitchen item | tickets to stations, KDS, quantity confirmation with scale, ready → `ready` (kitchen-orders.md §4b–4c) |
| **Pack & pick** | no kitchen items, takeaway/delivery | optional "packed" step at a packing station or skip straight to `ready` |
| **Delivery** | order type delivery | after invoice: rider assignment, out_for_delivery → delivered, COD collection (kitchen-orders.md §1) |
| **Production (make-to-order)** | product has a recipe and available stock < ordered | "Produce for order" creates a linked production order for the shortage (see §Production for order below) |
| **Wholesale / scheduled** | future `promised_at`, big qty | sits `confirmed` with reservation; picking list on the day; partial invoices per delivery |

## Production for order (make-to-order)
1. On confirm, each line with a recipe and `available < ordered` shows **Short by N → Produce** (products without a recipe show Purchase / Transfer suggestions instead).
2. **Produce** creates a production order in `draft`: default recipe, qty = shortage (or full line qty / rounded to recipe batch size — chooser), `promised_at` = order delivery time − recipe lead time, linked to the SO line. Several lines/orders for the same product can be **grouped into one batch** (`production_order_links` many-to-many with qty per SO line).
3. Production runs normally (ingredients FIFO, actual yield, batch/expiry, real cost). On finalise: `so_line.quantity_produced` += good qty; if reservation is on, the output layer is **reserved for the linked SO lines** (`stock_reservations.layer_id`) so it can't be sold elsewhere; by-products go to free stock.
4. When `quantity_produced + previously available ≥ ordered` the SO line becomes **ready**; the order shows the production reference and actual batch cost → **real margin** on the order.
5. Invoice from order allocates FIFO/FEFO layers (including the new batch); with a batch reservation it allocates exactly that batch.
- Under-yield → line partially ready: invoice the produced part (partial invoice) or run a top-up production. Order cancelled after production → batch released to free stock (production not reversed; warning shown). Production cancelled → line back to *short*. Chained sub-assembly production (copra first) is v2; the shortage check tells the operator.
- Permissions: `sales_order.produce`, `manufacturing.production.create`. Reports: make-to-order backlog (orders waiting on production, due dates), production linked to orders vs stock, margin per order.

## Ready → draft bill → payment (the simple path)
1. Kitchen enters the kg and confirms → order `ready`.
2. **Automatically** a **draft bill** is created from the order (confirmed qty × price, charges, advance) — no cashier action. Order status `ready`, draft status `draft`, linked both ways.
3. The draft shows in the **Pending bills** panel on the cashier's screen (one list: token, name, amount, age — all pending drafts and unpaid orders in one place, ready ones on top).
4. Cashier taps it → **Collect payment** sheet (balance after advance; cash/UPI/card/credit) → on confirm the draft is **finalised into the invoice** (bill number, stock out at actual qty, receipt printed) and the order becomes `invoiced`.
5. If something must change before paying (customer adds an item, wrong item): edit the draft (adds go to the kitchen as ADDED lines and re-confirm; the draft updates itself when re-confirmed).
- Delivery orders: same, payment may be COD → draft finalised on dispatch with payment status *due*, settled by the rider.
- `auto_invoice_on_ready` setting: for fully prepaid orders the draft is finalised automatically (no tap).
- A draft that is never paid (customer left) is cancelled through the order's cancel flow (adds cut goods to stock). Drafts have no stock or number effect until finalised.

## Invoicing from the order (details)
- "**Create invoice**" (counter, `sale.create`) on a `ready` (or `confirmed`, if no kitchen lines) order: pre-fills lines with **confirmed quantities**, prices, charges, customer, delivery details; takes the balance payment (advance auto-applied); finalises → stock out (FIFO/FEFO, actual qty), invoice number, receipt/KOT reprint, token marked served/ready-to-collect.
- Split deliveries: invoice a subset of lines/quantities → `partially_invoiced`; the rest stays reserved.
- Rule: an order with unconfirmed kitchen lines cannot be invoiced (unless `sale.finalise_without_kitchen_confirmation`); `auto_invoice_on_ready` setting for prepaid orders.
- The invoice keeps `parent_id = SO`; SO lines keep `quantity_invoiced`; reports link both.

## Screens (feature level)
- **Orders list** (`/sales/orders`): today's board (token, customer, type, station, promised time countdown/late, status chips, amount/paid, per-line ordered → actual qty with **inline confirm for cashiers who hold `kitchen.confirm_from_counter`**, multi-select confirm) + full list with filters (status, type, station, rider, date, source); actions: Confirm, Send to kitchen, Move station, Edit time, Edit order, Add items, Create invoice, Assign rider, Cancel, Reprint.
- **Order screen** (POS "Order" mode or sales form): same line editor as POS + order header (type, delivery, promised time, station, token); Save draft / **Confirm** / Confirm & send to kitchen / Confirm & take advance.
- Kitchen KDS, queue screen, rider list, customer display: unchanged — they read the SO.

## Data (replaces the earlier "draft sale with sub_type order")
- `documents.type = 'sales_order'` with statuses above; all order fields (`order_type`, `promised_at`, `station_id`, `token_no`, delivery columns, `kitchen_status`, `is_kitchen_order`) live on the SO; `sale` rows created from it carry `parent_id`.
- `document_lines`: `ordered_quantity`, `quantity` (confirmed/actual), `quantity_invoiced`, `quantity_delivered`, `reserved_qty`, `is_kitchen_item`, kitchen note/modifiers.
- `production_order_links (production_document_id, so_line_id, quantity)`; `document_lines.quantity_produced`; production `documents.parent_id` = sales order when single-order batch.
- `stock_levels.qty_reserved` maintained by the service (`reserve/release` in the same transaction as status changes); `stock_reservations (so_line_id, variation_id, location_id, layer_id nullable, qty, expires_at)` for per-batch/expiring reservations.
- Check constraint: `sales_order` statuses = draft, confirmed, in_progress, ready, partially_invoiced, invoiced, delivered, served, completed, cancelled.

## Phone board, alerts and accepting (built 2026-12-30)
Mock-ups: `docs/mockups/phone-orders-and-alerts.html`. No migration and no new permission.

### Stages
New → Preparing → Ready → Done, the same on phones, tablets and desktops (`BOARD_TAB` in `services/sales-orders.ts`).
- **New:** `draft` sales orders. **Accept** gives the token, the ready time and the kitchen's tickets (`acceptOrderTx`); **Reject** is a cancel with a reason.
- **Preparing:** Start preparing, then Ready. An order with kitchen items moves the kitchen's own ticket lines (`kitchen.confirm_from_counter` or `kitchen.kds.access`); one with none, or a shop without the Kitchen module, uses `sales_order.confirm` and `meta.preparingAt`. Items weighed in the kitchen ask for the real weight, and the total follows it.
- **Ready:** bill it (how they paid, or pay later), then Give to customer. Billed orders stay here until given.
- **Give, pay later** (New, Preparing or Ready, not billed yet): accepts the order if nobody had, bills it with no new money, marks it given and leaves the bill due. "Receive payment" opens the bill, and money received there shows on the order too. Needs `sale.credit_sale`; for the walk-in customer also Settings › Accepting orders › "Walk-in orders can be given unpaid" (off by default), which also adds "Pay later" to the bill sheet. Weighed items are weighed first. The POS order lists hold accepted orders and say how many new ones are waiting.
- **Done:** given or rejected, with the reason.

### Phone board
`PhoneOrderCard` shows only the next step; `PhoneOrderView` is the order page. The filter button has When, Came from, Type, Payment and Delivery date. **+** opens the order form (never the POS): on a phone it starts at today, in about 20 minutes, with no advance; on tablets and desktops at tomorrow 10:00.

### Order alerts
Settings › Order alerts (`businesses.settings.orderAlerts`, rules in `lib/order-alerts.ts`): on / off, online and staff orders, until reviewed / one minute / once, sound, roles, shop hours only, tell the owner after some minutes. Each device keeps its own on / off, volume, vibration and "order is ready" chime (Settings › Order alerts › This device, `lib/order-ring.ts`).
- An order from a table's code (docs/41) shows the table in large letters. It rings outside shop hours too.
- Full screen on phones, a pop-up from 640 px, over any page. One minute of silence is per device.
- It stops on every device when somebody opens, accepts or rejects the order (`meta.reviewed`). The person who took an order lands on it straight away; that is not a review, and it never rings for them.
- Travels on the live updates the app already has: Supabase Realtime on the website, the shop PC's own stream (`/api/live`) on the shop Wi-Fi, so it works there without internet. `api/poll/new-orders` is the fallback.
- Rings only while the app is open on the screen. A browser allows sound after the first tap on the page; until then the alert shows without it.
- Online orders older than 24 hours, and staff orders older than 30 minutes, stay on the board without ringing.
- With the app closed, a phone or computer can get a **message** for each new online or QR order: Settings › Order alerts › This device (website in Chrome or Edge, docs/41 §13). It follows the same roles and locations; signing out ends it.
- **Not built:** ringing, or a message, on a locked phone with the Android app. It needs push (Firebase) in the app.

### Accepting orders
Settings › Order alerts › Accepting orders (`businesses.settings.orderAccept`): online orders wait for staff or are accepted by themselves (one to be paid online waits for the money); staff orders go straight to Preparing or wait in New; the usual ready time; the reasons to reject.

## Reports
Orders by status/type/source/station, promised-time on-time %, order → invoice conversion time, reserved stock (by product/location, ageing of reservations), unfulfilled/expired reservations, advance held on orders, cancelled orders with reasons.

## Permissions
`sales_order.view_all | view_own | create | confirm | update | cancel | edit_promised_time | change_station | reserve_override | create_invoice`, plus the kitchen/delivery permissions already defined.

## Reference mapping
aipos `sales_order` (ordered/partial/completed, `so_line_id`, `so_quantity_invoiced`) + restaurant order flow (`is_kitchen_order`, `res_order_status`) → one `sales_order` here; Quikpair has no SO. Earlier NextPOS drafts described the kitchen order as a "draft sale with sub_type order" — superseded by this module.

## Taken on the POS, paid later (built 2027-01-01, docs/43)
- `createSalesOrder` with `fromPos`: a confirmed order with a token, with or without kitchen items.
- An order with no item to weigh may be billed before it is ready when the ORDER button is on. It then stays "being prepared" (`meta.counterPreparing`) until Ready is pressed.
- An order that is not paid, or billed on credit to a named customer, can't be completed.
