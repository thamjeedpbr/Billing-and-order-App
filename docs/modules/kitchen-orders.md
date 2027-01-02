# Module — Kitchen Orders (KDS, Auto-Print, Order Status)

> **Note:** since the Sales Order module was introduced, a "kitchen order" is a **Sales Order** (`documents.type = 'sales_order'`) whose lines include kitchen items. Everything below (stations, KOT, KDS, quantity confirmation, scales, token display, order types, delivery, promised time) is the *fulfilment* side of a sales order; the invoice is created from the order when it is ready. See [sales-orders.md](sales-orders.md) for statuses, reservation and invoicing.

Subset of the reference **Restaurant** module. Reference: `Restaurant/KitchenController`, `Restaurant/OrderController`, `SellPosController` (`is_kitchen_order`), `transactions.res_order_status`, `transaction_sell_lines.res_line_order_status`, `res_tables`, `res_product_modifier_sets`, `printers` (network ESC/POS via `mike42/escpos-php`), `products.preparation_time_in_minutes`, `users.available_at` (service staff).

Scope here is **only** the order → kitchen → ready → served loop with automatic printing and a kitchen display. Full restaurant features (table map, reservations, waiter timers) are optional add-ons listed at the end.

## Feature list

### 1. Taking an order (in POS / sales)
- A sale can be flagged **"Send to kitchen"** (order-level tick; reference `is_kitchen_order`). Default from location setting (`kitchen.enabled`, `kitchen.default_send = true`).
- Per line, an optional **"kitchen item"** flag: automatically true when the product's category/product is marked `requires_processing`; cashier can untick (e.g. a packaged bottle of water). Only kitchen lines go to the KDS/printer.
- Line **notes/instructions** ("less spicy", "no onion") and **modifiers** (add-ons with price: extra cheese, size) — modifiers are child lines (reference `children_type = modifier`).
- **Order type** (required on kitchen orders, optional on direct sales; per-location setting for which types are enabled and the default):
  | Type | Extra fields | Charges | Flow notes |
  |---|---|---|---|
  | **Dine-in** | table (`tables_`, simple lookup, not a floor map), covers/pax, waiter | optional service charge % | token or table number on KOT; bill at table or counter; table shows "occupied" until the order is served/paid |
  | **Takeaway** | token, customer phone (optional), pickup time = `promised_at` | **packing charge** (per order fixed, or per line from product `packing_charge`) | queue screen shows token; "packed" step optional |
  | **Delivery** | **delivery address** (pick from the customer's saved addresses or type a new one → saved to the contact with lat/lng from map pin), contact phone, landmark, **delivery zone**, delivery person (rider = user), delivery time = `promised_at`, instructions | **delivery charge**: by zone (flat per zone), by distance (₹/km bands from the location), or manual; free above order value threshold; packing charge too | delivery status pipeline `pending → preparing → packed → out_for_delivery → delivered / failed / returned`; rider sees a **delivery list** on mobile (address, phone, map link, amount to collect); **cash on delivery** → rider records the payment (`payments.created_by` = rider, lane/trip optional) or prepaid via link; delivery slip printed with the KOT (address, phone, COD amount) |
  - The order type is printed on the KOT/queue screen with an icon, and stations can be scoped by type (e.g. a packing station only sees takeaway/delivery).
  - Changing the type after creation (e.g. takeaway → delivery) re-prices charges and reprints a slip (`kitchen.change_order_type`).
  - Aggregator/online orders (Swiggy/Zomato/own website) enter as `delivery` with `source` = channel — v1.5.
- **Token number**: short daily sequence per location (e.g. 042) printed big on KOT and shown on the display; separate from invoice number.
- **Delivery / ready date-time (`promised_at`)** on every kitchen order:
  - **Default = now + 10 minutes** (location setting `kitchen.default_ready_minutes`, overridable per product via the longest `preparation_time_minutes` in the order — e.g. a whole-chicken roast pushes it to +40).
  - Editable at order time (date-time picker with quick chips: +10, +20, +30, +1 h, Today 18:00, Tomorrow…) and later from the orders table (`kitchen.edit_promised_time`); changes are logged and re-printed to the station as an "UPDATED TIME" slip.
  - Stored on the sale (`documents.promised_at`), shown on the **KOT** (big: "READY BY 12:40" / "TOMORROW 10:00"), on the **KDS card** (countdown to promised time, colour by remaining time rather than by elapsed time), on the **orders table** (sortable column, "late" badge), on the **customer receipt / CFD** ("Ready by 12:40"), and on the phone status link.
  - **Advance orders** (promised time far ahead, e.g. tomorrow): the ticket is created immediately but shown on the KDS only from `fire_at = promised_at − lead time` (product prep time or station default); until then it sits in an **"Upcoming"** tab on the KDS and orders table, with a reminder notification at fire time. Stations can "fire early" manually.
  - KDS sorting: by `promised_at` (earliest first), then by sent time; escalation thresholds (`amber` at 5 min before, `red` when past promised) — configurable.
  - Reports: on-time % (ready before promised), average lateness by station/product/hour; late orders list.
- **Sales by order type** (dine-in / takeaway / delivery), **delivery report** (orders per zone/rider, charges collected, delivered on time %, failed/returned, COD collected per rider vs handed over), packing/delivery charge income.
- Order can be **saved/sent before payment** (draft with `kitchen_status`) or **paid first then sent** — location setting `kitchen.pay_before_send`. Reference sends on finalise only; we support both.
- **Adding items later** to an open order sends **only the new lines** as a new KOT (ticket) — each send creates a `kitchen_tickets` row; nothing is re-printed.
- Cancelling/void of a line after it was sent creates a **"VOID"** ticket to the same station so the kitchen stops.

### 2. Multiple kitchens / stations, default selection and switching
- **Any number of stations per location** (`kitchen_stations`): e.g. Cutting station 1, Cutting station 2, Cutting station 3, Marination, Fry counter. Each has: name, code, colour, **printer** (optional), **display** (KDS) yes/no, sort order, active flag, **capacity hint** (max open tickets), and optional **product/category scope** (what it is allowed to prepare).
- **Default station when an order is created** — resolved in this order, first match wins:
  1. Line override chosen by the cashier (per line).
  2. Order override chosen by the cashier (**Station selector on the order header**, pre-filled with the default below; one click to switch).
  3. Product's `kitchen_station_id` → 4. category's station → 5. **cashier's default station** (`users.default_station_id`, e.g. counter 2 always feeds cutting station 2) → 6. **location's default station** (`locations.default_station_id`) → 7. **auto-balance** (station with the fewest open tickets, if enabled) → 8. first active station.
- The station is stored on the order (`documents.station_id`) and on every kitchen line (`kitchen_ticket_lines.station_id`), so one order can still be split across stations when products demand it.
- **Switching before send**: on the order screen change the station on the header (applies to all unsent kitchen lines) or on a single line.
- **Switching after send (reassignment)** — from the **Orders table / order page / KDS**, "Move to station…" on the whole ticket or on selected lines:
  - If the line is `sent` (not started): the old ticket line is marked `moved`, a new ticket (kind `moved`) is created at the target station and printed there; the old station's KDS drops it and (optionally) prints a "MOVED → Station 2" slip so nobody cuts it twice.
  - If `preparing`: allowed only with `kitchen.reassign_in_progress`; both stations are notified.
  - If `ready`/`served`: not movable.
  - Every move is a `kitchen_events` row (from, to, who, reason); reassignment counts appear in the kitchen report.
- **Station status**: a station can be set **paused/closed** (break, staff absent) — new orders skip it in auto-balance and the cashier gets a warning if they pick it; its open tickets can be bulk-moved.
- **Station view filters**: a KDS can show one station or a group of stations (e.g. supervisor screen showing all cutting stations) — `kds/[stationId]` or `kds?stations=1,2,3`.
- Permissions: `kitchen.choose_station` (cashier may override the default), `kitchen.reassign_station`, `kitchen.reassign_in_progress`, `kitchen.stations.manage`.

### 3. Printing (KOT — Kitchen Order Ticket)
- On send, for each station with a printer: enqueue a **print job** (`print_jobs`) with rendered ESC/POS bytes (or plain text) — token, table/order type, time, items with qty and notes/modifiers, "NEW / ADDED / VOID" header, server name.
- **Printer types**: network thermal (IP:port, default 9100, ESC/POS 58/80 mm, char-per-line, cut, beep/buzzer on new order), USB via local agent, browser print (fallback).
- **How the print reaches the LAN printer** (design constraint: the Next.js server may be in the cloud and cannot open a TCP socket to a printer on the shop's Wi-Fi):
  - **Print Agent** — a tiny app installed on any PC/Android box/Raspberry Pi in the shop (Node or Go, or bundled into the KDS device). It authenticates with an agent key (Supabase JWT scoped by RLS to its `print_agents` row), subscribes via **Supabase Realtime** to `INSERT on print_jobs` for its printers, sends bytes to `printer.ip:9100`, and updates the job to `printed` / `failed`; falls back to polling `/api/print/queue` if Realtime drops. Handles retries and prints a reconnect test.
  - **Self-hosted on-prem** deployment: server itself sends to the printer directly (same job table, agent role runs inside the server).
  - **Cloud print**: a customer receipt/KOT can also be printed from the KDS browser via `window.print()` with a silent-print kiosk setup (Chrome `--kiosk-printing`) — fallback only.
- **Auto-print rules** per station: on new ticket, on void, reprint on demand from KDS/orders screen. Also the **customer bill** can auto-print to the counter printer on finalise (existing POS receipt path reuses the same job queue).
- Job statuses: `queued → sent → printed | failed (retry n) | cancelled`; failures raise an alert on the POS ("KOT not printed — printer offline") so staff can reprint or hand-write.

#### What is built (2026-10-23)
- **Station output:** Settings › Kitchen stations — "Show orders on the kitchen screen" and "Kitchen printer" → Screen,
  Printer only, or Screen + printer (at least one; list column "Output").
- **Tickets:** Send queues one KOT per printing station in the same transaction (`queueKot`, `services/print.ts`):
  NEW, then ADDED for items sent later; cancelling items queues a CANCEL slip with only those items; Reprint (order
  page, `kitchen.orders.reprint`) queues REPRINT copies. Qty shows the unit (1.5kg); width = the printer's characters
  per line; times in the business time zone.
- **Bytes:** `lib/print/escpos.ts` — ESC/POS (init, bold double-height header and Token lines, feed, partial cut, buzzer
  `ESC B 3 2`), Star line mode, or plain text; non-ASCII prints as "?".
- **Who prints** (jobs never sync — each job is printed from the database it was made in, exactly once):
  - desktop app, "This PC": `/api/print/run` (desktop only, job secret) prints the PC's own queue to its network printers
    over TCP 9100; the shell calls it every 2 s (`desktop/src/print-agent.ts`). Works with no internet.
  - website orders: a **print agent** — Settings › Printers › Print agents creates a key `BOPA-<business>-<secret>` (shown
    once); the desktop app's Printers › Print website orders… stores it (encrypted) and collects from
    `/api/print/jobs/claim` (printer-ready bytes + the location's live channel) the moment the website pings, every
    minute as a safety net (10 s while the live channel is down), and reports each job to `/api/print/jobs/[id]/ack`.
    An agent only collects its own location's jobs; the key's business part picks the company's database.
- **Failures:** 5 tries; a job that failed for good or waits over 90 s shows on the POS and the orders board ("Kitchen
  ticket not printed" — Retry / Dismiss, `printer.retry_jobs`). Settings › Printers › Test print follows the test page
  to "Printed" or the printer's reason.
- **Kitchen with only a printer (2026-11-06):** a station set to *Printer only* has no screen to confirm on, so the
  counter does it: the Simple POS ORDERS card of an order with an open item at such a station shows one big **⚖ WEIGH**
  button (`simple/SimpleWeighSheet.tsx`) — one row per item, keypad + kg chips, **✓ CONFIRM** per item
  (`confirmLineQtyAction` from the counter, needs `kitchen.confirm_from_counter`, Cashier role has it), then
  **✓ READY — COLLECT** opens the usual collect sheet. Orders at a screen station get WEIGH beside COLLECT (the cutter
  calls the weight out). An item sold by weight (or in kg / litres) can always be weighed here, whatever its *Station enters the actual quantity* tick says; other items without the tick just get ✓ READY; billed items confirm as they are. Printer-only
  stations are left off `/kds` and listed as "No screen" on Kitchen → Display screens.
- **Bluetooth printers (2026-11-19):** Settings › Printers › Connection type **Bluetooth** — a 58 / 80 mm thermal printer
  paired with a tablet or PC; **that device prints it**. On it (Android app, or the Windows app), Settings › Printers ›
  **Use on this device** (or **🖨 Connect printer** in the station screen's header) lists the paired printers and
  remembers the one picked (this app's storage on that device, per printer). From then on, while the app is open on any
  screen or the station screen, it collects that printer's tickets every 3 s (`claimBluetoothPrintsAction`: only
  printers it names, only `connection = 'bluetooth'` — the shop PC's runner and print agents never take them; a station
  unlocked with its PIN only its own location's) as printer-ready ESC/POS bytes, sends them over Bluetooth and reports
  each (`ackBluetoothPrintAction`; a failure is collected again, 5 tries, then "Kitchen ticket not printed" as for any
  printer). Test print works the same way. Works in every connection: Online, Shop PC and This tablet. Label printers (TSPL / ZPL)
  too — products.md §Labels.
  - **Android** (`BluetoothPrinters.kt`): Bluetooth Classic serial port (SPP, the standard service, then channel 1),
    512-byte pieces, one print at a time; asks once for **Nearby devices** (Android 12+), no scanning, so no location.
    The list leaves out headphones, phones, watches and computers.
  - **Windows** (`desktop/src/bluetooth.ts`): the printer's outgoing Bluetooth COM port, listed with the paired
    device's name and written with PowerShell's .NET SerialPort (no native module; a printer that is off can't hang the
    app — the helper is stopped after 30 s). A Mac writes to the printer's own serial channel
    (RFCOMM) by its Bluetooth address, through `osascript` and Apple's IOBluetooth — not `/dev/cu.<name>`, which can take
    a whole ticket without ever reaching the printer (seen 2026-12-30). A Mac that chose its printer before this must
    choose it again; two printers with the same name are told apart by the address beside it.
  - A Bluetooth printer takes one connection and reaches about 10 m: pair each one with the device beside it (the
    station's tablet, the counter PC). It prints only while the app is open on that device.
- **This tablet** (docs/24 §3.3f) now also prints its network printers' tickets itself (`tablet/host.ts` runs
  `/api/print/run` every 2 s, as the desktop shell does).
- **Not yet:** USB printers (use a network printer), Malayalam / ₹ on raw tickets (code page), station reassignment slips, Bluetooth Low Energy-only printers (BLE, no serial port).

#### Preparation instructions (2027-01-02)
Settings › POS settings › *Print the preparation instructions* prints the recipe's *How to prepare* under each item, on the station's printer and on the counter's kitchen slip. Off by default; each recipe can be left out on its own (modules/manufacturing.md § How to prepare).

### 3a. Printer for this counter (POS receipts, 2026-12-10)
Each POS counter remembers where its receipts go. Set it at POS › Screens › **Printer for this counter** (Simple: MORE) or Settings › Printers, with Test print.

| Counter | Where the receipt goes | Remembered in |
|---|---|---|
| Desktop app | a printer installed on that PC (USB or network), no dialog — docs/18 "Silent printing" | the app, per PC |
| Browser or Android tablet | a **network** printer from Settings › Printers, through the shop PC | cookie `pos_printer` = `<business>-<printer>` |
| Desktop app | a **Bluetooth** printer from Settings › Printers, no driver needed; the picture and queue of a browser counter, collected by this app itself ("Use on this device" in the same panel) or by the tablet or PC that holds it | cookie `pos_printer` |
| Browser, iPad or Android tablet | a **Bluetooth** printer from Settings › Printers, through the tablet or PC it is paired with (that device: "Use on this device", app open) | same cookie |
| Nothing chosen | the browser's print dialog, as before (the Android app does not print by itself) | — |

- **How a browser counter prints:** the browser draws the receipt page as a picture (docs/33 "Raster mode"), `sendReceiptPicture` puts it in `print_jobs`, and the shop PC's app or print agent sends it like a kitchen ticket. So the Quikpair app must be open on the shop PC. Routing is in `src/lib/print/counter.ts`.
- **When it fails:** the counter follows the job. Printer off, or no PC collects it in 20 seconds: the job is taken back first, then **Receipt not printed** offers Try again and Print here instead (the dialog). So a second copy can't come out, except when the PC already had the job; the message then says to look at the printer first. The bill is always saved.
- A printed picture is emptied from `print_jobs` at once (each is about 150 KB).
- If the browser can't draw the page, the print dialog opens. Arabic is never sent as text.
- Star and "text" printers are not offered (they can't take the picture).
- **Bluetooth (2026-12-30):** the same picture and queue; the device holding the printer collects it (§3 "Bluetooth printers"), at once when that is the counter's own tablet, else within 3 s. On an Android tablet the panel itself offers "Use on this device". In the desktop app the receipt list shows the installed printers and the Bluetooth ones; receipts go over Bluetooth, A4 invoices to the installed printer or the dialog. An older desktop app gives each print 10 s to be accepted, too short for a long bill on a slow printer; fixed in `desktop/src/bluetooth.ts` from the next desktop release.
- **Print on a saved bill (2026-12-30):** Print in the Sales list, on an opened bill, or "Print again" opens the receipt page, and on every device that page goes to the same printer (`pagePrinter`, `components/print/page-to-printer.ts`): it says "Sending to…", then "Printed on…", or why not, with **Print on another printer** for the dialog. Only the receipt of a billed sale; A4 pages, cancelled bills, token slips and template previews print as before.
- **USB printer on a browser counter:** use the desktop app. Workaround without it: make the printer the PC's default and start Chrome or Edge with `--kiosk-printing`; every print then goes to the default printer with no dialog and no error message. WebUSB was not built: Windows' own printer driver holds the printer, so it would need replacing on each PC.
- Tests: `tests/counter-printer.test.ts`.

### 4. Kitchen Display (KDS)
- A URL per station (`/kds/[stationId]`, device-login with a PIN, no full user account needed) showing live tickets as cards: token/table, elapsed time (colour escalation at configurable minutes, e.g. amber 10, red 20), items with qty/notes/modifiers, "ADDED"/"VOID" markers.
- **Real-time**: KDS subscribes to **Supabase Realtime** (Postgres changes on `kitchen_tickets` / `kitchen_ticket_lines`, filtered by `station_id`, RLS-protected); fallback to 3-second polling. (Hosting: Cloudflare + Supabase, see doc 10.) Sound on new ticket. Works on a cheap Android tablet / TV browser.
- **Actions from KDS** (the "feedback"): per line or whole ticket → **Start cooking** (`preparing`), **Ready** (`ready`), **Bump** (clear from screen, `served` or handed to counter). Optional **Recall** last bumped ticket. Optional **reject/out-of-stock** with reason → POS gets a notification and can void/replace the line.
- **Expo / pass screen** (optional second view): shows tickets that are `ready` across all stations for the counter/waiter to serve; mark **Served**.
- Prep-time: `products.preparation_time_minutes` used to show expected ready time and to sort/highlight late tickets.

### 4b. Quantity confirmation & billing flow (weigh-and-bill — chicken / fish / fresh counters)

The ordered quantity is often an **estimate** ("1.5 kg chicken"); the actual cut/weighed quantity (1.62 kg) is known only in the kitchen/cutting station. The station must be able to **edit the actual quantity per line**, and the sale must be billed on the actual figures.

**Two ways to sell, chosen per sale:**
| Path | When | Flow |
|---|---|---|
| **Direct sale** (no kitchen tick) | Packaged goods, ready stock | POS/invoice → finalise immediately (existing flow). |
| **Kitchen sale** (kitchen tick, or product/category flagged `requires_processing`) | Anything that must be cut, cooked, weighed, packed | **Sales Order** (confirmed) → kitchen ticket → station **confirms actual qty** per line → order becomes **Ready** → counter creates the invoice (or auto-invoices) on actual quantities. **An order with unconfirmed kitchen lines cannot be invoiced** (unless the user has `sale.finalise_without_kitchen_confirmation`). |

**Step by step**
1. **Order taken** at POS/sales screen as a **Sales Order** (`type = 'sales_order'`, status `confirmed`) with `is_kitchen_order = true`, token number, optional customer. Lines carry `ordered_quantity`. Optional **advance/prepayment** taken now (estimated total) — stored as a payment allocated to the order and moved to the invoice later.
2. **Send to kitchen** → tickets per station; stations see ordered qty, unit, notes ("skinless", "curry cut").
3. **Station confirms**: on the KDS each line has **Actual qty** (pre-filled with ordered qty; editable when the product is `qty_editable_in_kitchen` — weighable products; optional scale integration later). Rules: unit shown (kg/g/pcs), decimals per unit, **tolerance %** per product/station (e.g. ±25 %); outside tolerance → needs `kitchen.confirm_outside_tolerance` or a supervisor PIN; reason list (short weight, customer asked more, substituted). Actions: **Confirm** (single line) or **Confirm all** for the ticket; also **Partial** (confirm 1 kg now, remainder as a new ticket) and **Reject / out of stock** (line voided, POS notified).
3b. **Confirming from the counter (cashier), by permission** — the same confirmation can be done from the **Orders screen / POS orders board**, not only on the KDS:
   - The orders board lists all open kitchen orders (token, station, items, ordered qty, status, promised time). A cashier with **`kitchen.confirm_from_counter`** sees an editable **Actual qty** field and a **Confirm** button on each unconfirmed line (single line, whole order, or multi-select across orders → "Confirm selected"), using the counter's scale if one is attached or typing the weight. Same tolerance / reason / `kitchen.confirm_outside_tolerance` rules apply.
   - Without that permission the cashier sees the quantities read-only and waits for the station.
   - Every confirmation records **who** (user or station device) and **where** (`confirmed_from = station | counter`), so the variance report can separate kitchen-confirmed from counter-confirmed lines; the KDS updates instantly (the ticket line turns *ready* on the station screen too).
   - Typical use: small shop where the cutter shouts the weight and the cashier types it; or a supervisor correcting a station entry (`kitchen.reconfirm` to change an already-confirmed qty before invoicing, with reason).
   - Optional lock: setting `kitchen.station_confirm_only` forces station confirmation regardless of permission (for shops that want the scale reading at the station to be the only source).
4. On confirm: `kitchen_ticket_lines.confirmed_qty/confirmed_by/confirmed_at` (+ `confirmed_from`) written; `document_lines.quantity` updated to the actual qty (line and document totals recomputed by the service; price per unit unchanged). **Built (v1):** station confirm → line `preparing` ("weighed — in process", *Change weight* allowed), then **Complete** → `ready`; counter confirm goes straight to `ready`. If the order is already billed (direct POS pay or invoiced), weights are **locked**: the KDS shows PAID and only *Complete* — a different weight is refused with "cancel & rebill at the counter". Audit row `kitchen_events (event = qty_confirmed, ordered, confirmed, reason)`.
5. When every kitchen line of the order is `ready` or `voided` → sales order status `ready` and a **draft bill is auto-created** from the confirmed quantities; it appears in the cashier's **Pending bills** panel; token display shows "Ready".
6. **Billing**: per location setting `kitchen.billing_mode`:
   - `counter_confirms` (default): counter opens the order, sees ordered vs actual diff and new total, takes balance payment (or refunds excess of the prepayment), prints invoice → `final`. Stock out at actual qty.
   - `auto_finalise_on_ready`: when ready_to_bill and the order is already fully prepaid within tolerance, finalise automatically, print invoice + notify; any difference posted to the customer's due/wallet.
   - `bill_before_kitchen` (fast-food style): invoice finalised at order time, kitchen cannot edit qty (only status).
7. **Serving**: bump/served as before; invoice reprint available at the station if it has a printer.

**Edge cases**
- Customer walks away after cutting: order cancelled → **Add to stock** dialog (pick product from recipes, type qty) → stock added (§4d), or write-off if unusable.
- Multiple stations on one order: each confirms its own lines; the order waits for all.
- Adding items after confirmation → new ticket (kind `added`), order goes back to *pending* until confirmed.
- Prepayment larger than final: refund as change (cash) or leave in customer's wallet.
- Reports: **Ordered vs actual variance** by product/station/staff (catches short-weighing and over-serving); confirmation time per line.

**Why this is the right design**: the kitchen never touches the invoice, only the *order*; the invoice is created from confirmed facts, so stock, tax and profit are exact; every quantity change is attributed to a person with a reason; and direct sales stay one-step.

### 4c. Weighing scale integration (kitchen station and POS counter)

Goal: the station (or cashier) puts the item on the scale and the **Actual qty** fills itself — no typing, no mistakes, and the reading is auditable. Reference aipos has only weight-embedded barcodes (`weighing_scale_setting`: label prefix + SKU length + qty digits → `parseWeighingBarcode`); we keep that and add live scales.

**Four ways to get a weight, all feeding the same `confirmLineQuantity` / POS line qty:**

| Method | How it connects | Hardware | Notes |
|---|---|---|---|
| **A. Serial/USB scale via browser (Web Serial API)** | The KDS/POS browser (Chrome/Edge on a PC, Android box) opens the COM/USB port directly and reads the scale's ASCII stream | Most Indian bench/platform scales with RS-232 or USB-serial: Essae, Phoenix, Goldtech, CAS, Avery Berkel, generic "SUPER-SS" | Works offline, no agent needed; user clicks "Connect scale" once (browser permission), the app remembers the device. Not available on iOS Safari. |
| **B. Bluetooth scale (Web Bluetooth / BLE)** | Browser pairs with a BLE scale | BLE kitchen/retail scales | Same as A for tablets; Android Chrome supports it. |
| **C. Network scale via the print agent** | The scale is on Ethernet/Wi-Fi (or USB on the agent PC); the **print agent** reads it and publishes readings to Supabase Realtime channel `scale:<scale_id>` at 2–5 Hz (stable readings only, throttled) | Scales with LAN port; or any USB scale plugged into the agent PC/Raspberry Pi | One scale can be watched by several screens; works when the KDS runs on a device that can't open ports (iPad). |
| **D. Weight-embedded barcode (label scale)** | A label-printing scale prints EAN-13 like `2 SSSSS WWWWW C`; scanning at POS resolves product + weight | Prepacked counters (deli, fruit) | aipos feature kept: settings `label_prefix`, `sku_length`, `qty_int_length`, `qty_decimal_length`, `divider`; scanner input parsed before product search. |
| **E. Manual** | Type the weight | — | Always available; flagged `weight_source = manual` in the audit. |

**Scale profiles (protocol parsing)** — configured in Settings → Devices → Scales, or picked from built-ins:
```
scales (
  id, business_id, location_id, station_id (nullable = counter/POS), name,
  connection text,            -- web_serial | web_bluetooth | agent_serial | agent_network | barcode_label
  agent_id, host, port,       -- for agent_network
  serial jsonb,               -- {baud: 9600, data_bits: 8, parity: 'none', stop_bits: 1, vendor_id, product_id}
  protocol text,              -- 'generic_ascii' | 'essae' | 'cas_ap' | 'toledo_8142' | 'avery' | 'custom_regex'
  parse jsonb,                -- {regex: 'ST,GS,\s*([+-]?\d+\.\d+)\s*(kg|g)', stable_flag: 'ST', weight_group: 1, unit_group: 2, poll_command: 'W\r\n'}
  unit text,                  -- kg | g
  decimals smallint,          -- 3
  capacity numeric, min_weight numeric,
  is_active boolean
)
```
Most scales stream frames such as `ST,GS,+  1.620 kg` (ST = stable, US = unstable, GS = gross, NT = net) continuously; some need a poll command (`W\r\n`). The parser extracts (weight, unit, stable). Built-in profiles cover the common Indian brands; `custom_regex` handles the rest. A **"Scale test" screen** shows the raw frames so a new scale can be set up in minutes.

**Kitchen station flow with a scale**
1. Station opens a ticket line; the KDS shows a live weight widget: current reading, unit, **stable** indicator (green when the ST flag is on for ≥ 500 ms), Tare, Zero.
2. Press **Capture** (or configure **auto-capture on stable** when the reading is within the product's tolerance of the ordered qty): the stable reading becomes the Actual qty; conversion g↔kg to the product's unit; rounding to the unit's decimals.
3. **Tare/container**: product setting `default_tare_g` (tray weight) auto-subtracted; manual tare button.
4. **Multi-piece / cumulative weighing**: for "2 kg in 4 packets", Capture adds to a running total until Confirm.
5. Confirm → same rules as §4b (tolerance, permission, reason). `kitchen_ticket_lines.weight_source = scale`, `scale_id`, `raw_reading` (the exact frame) and `captured_at` stored for audit; variance report can filter manual vs scale.
6. If the scale disconnects mid-shift the widget turns grey and the qty field becomes manual (permission `kitchen.manual_weight` can be denied to force scale use).

**POS counter with a scale** (direct sales of weighable items): same widget in the line editor; a product with `sold_by_weight = true` opens the weight capture automatically when added; price = weight × price per kg; receipt prints net weight. Method D (label barcode) also works here for prepacked items.

**Data additions**
```sql
alter table products add column sold_by_weight boolean not null default false,
                     add column default_tare_g numeric(10,2);
alter table kitchen_ticket_lines add column weight_source text,      -- scale | barcode | manual
                                 add column scale_id bigint references scales(id),
                                 add column raw_reading text, add column captured_at timestamptz;
alter table document_lines add column weight_source text, add column scale_id bigint;   -- POS direct sales
-- business.settings.weighing_barcode = {prefix, sku_length, qty_int_length, qty_decimal_length}  (aipos weighing_scale_setting)
```

**Print agent additions**: `scales[]` in its config; reads serial/TCP, parses with the same profile, publishes `{scale_id, weight, unit, stable, at}` to Realtime (Broadcast, not DB rows — high frequency), and answers `tare`/`zero` commands sent from the KDS.

**Permissions**: `kitchen.use_scale`, `kitchen.manual_weight` (deny to force scale), `settings.devices` (scales, printers, agents).

**Legal note**: for trade, only stamped/verified scales (Legal Metrology) may be used for billing by weight; the app records which scale produced each reading so this can be shown.

### 4d. Cancelling kitchen orders & refunds (with permissions)

Cancellation depends on **how far the order has gone**; each step needs its own permission and a reason.

| Stage | Who / permission | What happens |
|---|---|---|
| **Before sending** (order `confirmed`, no ticket yet) | cashier, `sales_order.cancel` | order → `cancelled`, reservation released, advance refunded/left in wallet. No kitchen impact. |
| **Sent, not started** (ticket `sent`) | cashier, `kitchen.cancel_sent` | VOID slip prints at the station / KDS card turns red "CANCELLED"; lines `voided`; order cancelled or line removed (partial cancel of one item). |
| **In preparation / ready** (cutting begun or confirmed, not yet invoiced) | cashier, `kitchen.cancel_after_prep` (**in the Cashier role by default — no supervisor needed**) | VOID slip / KDS card cancelled; token removed. One dialog: **"Add to stock — which product, how much?"** listing products producible from the ordered item (from recipes); pick, type qty, Add. See below. |
| **Invoiced** (invoice already created) | `sale.cancel` or **sales return** flow (`sale.return.create`) | not a kitchen cancel any more: cancel the invoice (reverses stock, needs `sale.cancel`) or make a **return / credit note** for the returned items; kitchen lines already served stay as history. |
| **Delivered** and customer complains | `sale.return.create` + `sale.return.refund_cash` | return with reason (quality/wrong item), optional stock back as `not_resalable` → adjustment. |

**Cancel after processing — "Add to stock" (simple, recipe-driven)**
- After the kitchen has processed an order (line confirmed / ready) the cashier has one button: **Cancel order**. It asks a single question: **"Add the cut goods to stock? — which product, how much?"**
  1. **Product list** = the products that can be made from the ordered item, taken from the **manufacturing recipes** (every recipe where the ordered item is an ingredient → its outputs: e.g. from *Chicken (raw)* → Chicken curry cut, Chicken breast, Chicken skinless, Liver, Bones). No separate mapping to maintain; add a recipe once and it appears here. If no recipe exists, the list falls back to the ordered product itself.
  2. Cashier **selects the product** (searchable, most-used first) and **types the quantity** (pre-filled with the confirmed kg; can be split across several products: 1.2 kg breast + 0.3 kg bones).
  3. **Add** → stock of the chosen product(s) goes up by that quantity at the cost carried from the ordered item; the order is cancelled; reason recorded. Done.
  - In the background the system also deducts the same confirmed quantity of the ordered raw item, so stock is not double-counted (posted as one `stock_conversion` document: raw out, chosen products in — cost-neutral). The cashier never sees this; they only answer "which product, how much".
  - Skip / "Don't add to stock" tick = write-off (dropped, spoiled) with reason; gated by value only (`users.max_writeoff_amount`).
  - Permission: `kitchen.cancel_after_prep` — in the Cashier role by default; no supervisor.
- The added product is immediately sellable at its own price; the next kitchen ticket for it shows "X kg ready available" so it is not cut again.
- Reports: conversions per day (kg cut but not sold, by product), ready stock ageing, write-offs.

**Partial cancel**: cancel a single line or reduce its qty (before confirmation); a new "VOID/CHANGED" slip goes to the station; order totals recompute.

**Refunds** (money already taken as advance or full payment):
- On cancel, the order's payments are shown with three options: **Refund now** (cash/UPI/original method → a payment `direction = out`, needs `payment.refund`), **Keep as credit** in the customer's wallet (default for known customers), or **Convert to a new order** (advance moved to the replacement order).
- **Cash refund limits**: `payment.refund` up to `users.max_refund_amount`; above that `payment.refund_override` (supervisor PIN). Refund method restricted to the original method by default (`payment.refund_other_method` to change).
- Refund slip printed; register expected cash reduced; the cancellation and the refund appear on the order's activity tab and in the **cancellations & refunds report** (by reason, stage, user, station, value, stock written off vs re-used).
- Card/UPI gateway refunds via provider API when integrated (v1.5); until then recorded manually with reference.

**Reasons** (configurable, `kitchen_cancel_reasons`): customer left, customer changed mind, out of stock, wrong item entered, too late, quality issue, duplicate order, other (note required for *other*). Reasons flagged `staff_error` feed a staff-error KPI.

**Guards**: an order with a rider already out cannot be cancelled without `delivery.cancel_in_transit`; write-offs above `max_writeoff_amount` need `stock.adjust.approve`; cancelling a made-to-order line with a linked finished production releases the batch to free stock (see sales-orders.md); all cancels/refunds are audit-logged with before/after amounts.

**Data**: `documents.cancelled_at/cancelled_reason` (exists), `meta.cancel_stage`, `meta.stock_action` (`converted` | `kept` | `written_off`), `meta.conversion_document_id`; `documents.type = 'stock_conversion'` (raw out line + chosen product in lines, cost-neutral); product list comes from `recipe_ingredients` → `recipe_outputs` for the ordered variation (no extra mapping columns); `kitchen_cancel_reasons (business_id, code, name, is_staff_error, requires_note)`; refunds are `payments` rows with `is_refund = true`, `refund_of_payment_id`.

### 5. Order status visibility
- **Orders screen** (counter/waiter): all open kitchen orders with **ready-by time** (sortable, late badge, edit), **station** columns, per-line ordered/actual qty with **inline confirm (permission `kitchen.confirm_from_counter`)** and multi-select "Confirm selected" and status per line (`sent → preparing → ready → served`), token, table, age, waiter; filters by station; actions: Mark served, Add items (opens sale), **Move to station…** (whole order or selected lines), Print bill, Reprint KOT, Void.
- **POS** shows a small status badge on held/open orders (e.g. "2 ready").
- **Customer-facing token display** — full spec in §5b below.
- Status roll-up: order status = min of its kitchen lines; order `served` when all kitchen lines served or voided.
- **Built (v1) — hand-over step:** the orders board lists sales orders *and* direct-paid kitchen sales (`is_kitchen_order`), default view **Active** = not delivered & not cancelled. Once an order is billed and the kitchen is done it shows **To deliver** with a **Delivered ✓** button (`kitchen.orders.mark_served`) → `documents.delivery_status = 'delivered'`, `delivered_at` (also stamped on the parent order). Billing never clears the station screen; the cutter's *Done* (bump) does. Invoicing an order reuses its token and kitchen status (no second KOT).

### 5b. Customer-facing token display (queue screen)

A TV/tablet facing the waiting customers showing which tokens are being prepared and which are ready to collect. Route `/queue/[screenId]`, device-paired with a PIN (like KDS/CFD), full-screen, auto-reconnecting; also embeddable as the idle panel of the counter customer display.

**Layout (two columns, large type readable from 5 m)**
| PREPARING | READY — please collect |
|---|---|
| 041 · 043 · 044 (sorted oldest first, with station colour dot if several stations) | **040** · **042** (newest ready blinks 3× and is announced) |
Optional third strip: **NOW CALLING 042 → Counter 2** (when staff press *Call*). Footer ticker: promos / "average wait 8 min" / WhatsApp QR. Order type icon (dine-in / takeaway / delivery) and, if enabled, customer first name next to the token.

**States & rules**
- Token appears in PREPARING when the order is sent (or when `preparing` starts — setting); advance orders appear only after they are fired; optional "Ready by 12:40" under the token, moves to READY when all its kitchen lines are `ready` (or per-line ready shows "041 (2/3)" — setting `partial_ready_display`).
- **Announce**: on READY play a chime and optional **text-to-speech** ("Token forty-two ready") in the chosen language(s) (browser SpeechSynthesis; Malayalam/English/Hindi selectable); repeat on *Call* from KDS/orders screen (`kitchen.call_token`), with the counter/station name.
- Token leaves the screen when **served/bumped**, or after `ready_ttl_minutes` (e.g. 15) with a "collected?" reminder on the KDS, or when the order is cancelled.
- Screens can be scoped: whole location, one station, a station group, or an order type (separate takeaway board).
- Multiple screens per location (front counter, waiting area) — each a `display_screens` row with its own scope/settings.
- Offline/disconnect: shows last state with a "reconnecting…" badge; never shows stale tokens as ready beyond TTL.
- Privacy: token, plus for a named (non walk-in) customer their name, the last 4 digits of the phone and the order date/time; no items, no amounts. Only the phone ending leaves the server.
- **Built (v1) — design for walk-in customers who may not read well:** amber PREPARING (cooking-pot icon) | green READY (bag-with-tick icon, wider column), numbers sized to fill each tile, newest ready first and flashing; a full-screen green call-out of the number (chime + spoken "Token number … is ready") for ~7 s when a token turns ready; footer pictograms *your number → wait → ready → collect*. The station screen (KDS) uses the same colours: blue NEW → amber CUTTING → green READY, with header counts, per-item dots and icons.

**Customer's phone (optional)**: receipt/CFD shows a QR to `/t/[token-token]` (public, short-lived link) with the same status for that one order; optional WhatsApp/SMS "your order 042 is ready" via the Cloud API when READY (setting per location, `notify_on_ready`).

**Data**
```sql
create table display_screens (
  id bigint generated always as identity primary key,
  business_id bigint not null references businesses(id),
  location_id bigint not null references locations(id),
  name text not null,                         -- 'Waiting area TV'
  kind text not null default 'token_queue',   -- token_queue | promo | cfd_idle
  scope jsonb not null default '{}',          -- {station_ids: [1,2], order_types: ['takeaway']}
  settings jsonb not null default '{}',       -- {ready_ttl_minutes: 15, announce: true, tts_languages: ['ml','en'], show_names: false, partial_ready_display: true, columns: 2, theme, ticker: [...]}
  device_pin text, last_seen_at timestamptz,
  is_active boolean not null default true
);
-- documents.token_no + documents.kitchen_status feed the screen; kitchen_events gains event 'called' (token, station/counter, by)
-- share_links entity 'order_status' for the customer phone link
```
**Realtime**: the screen subscribes to Postgres changes on `documents` (token_no, kitchen_status, order_type) filtered by location, plus Broadcast `queue:<locationId>` for *call* events; fallback polling every 5 s.
**Settings** (per screen): TTL, announce/TTS languages, chime, show names, partial-ready, columns, theme/logo, ticker items, promo slots between calls.
**Permissions**: `kitchen.call_token`, `kitchen.queue_screen.access` (device), `settings.devices`.
**Reports**: time from ready → collected (customer wait after ready), uncollected tokens beyond TTL.

### 6. Reporting
- **Cancellations & refunds**: by reason / stage / user / station, value, refunded vs credited, stock written off vs re-used, staff-error rate.
- Kitchen performance: avg time sent→ready per station/product/hour, late tickets count, voids after send (with reason), tickets per hour, staff (who bumped), **station load** (tickets per station per hour) and **reassignments** (from → to, reason).
- **Ordered vs actual quantity variance** by product / station / staff / day (short-weight and over-serve detection), confirmations outside tolerance with reasons.
- Order type mix (dine-in/takeaway/delivery), table turnover (if tables used), item-wise sales already covered by sales reports.

### 7. Settings (per location)
- Order types enabled + default per location; packing charge rules; delivery zones / distance bands / free-above; COD allowed; rider assignment; service charge %.
- Default ready-by minutes (10), prep-time lead for advance orders, promised-time escalation thresholds, allow editing promised time.
- Allow counter confirmation (permission-based) / station-only lock.
- Scales per station/counter (see §4c), weighing-barcode format, auto-capture on stable, force-scale (deny manual weight).
- Enable kitchen; default send-to-kitchen; **billing mode** (counter_confirms | auto_finalise_on_ready | bill_before_kitchen); allow prepayment on orders; default qty tolerance %; abandoned-order action; order types enabled; token sequence reset (daily); escalation minutes; sound; KDS PIN per station; printer per station; counter printer for bills; auto-print bill on finalise; whether the KDS can void lines / edit quantities.

## Data model (additions)
```sql
create type kitchen_line_status as enum ('pending','sent','preparing','ready','served','voided');
-- order-level roll-up adds 'ready_to_bill' (all lines ready/voided, invoice not yet finalised)
create type print_job_status    as enum ('queued','sent','printed','failed','cancelled');

create table kitchen_stations (
  id bigint generated always as identity primary key,
  business_id bigint not null references businesses(id),
  location_id bigint not null references locations(id),
  name text not null, code text, color text,
  printer_id bigint,                                      -- fk printers
  has_display boolean not null default true,
  display_pin text,                                       -- hashed device PIN
  escalation_minutes int[] not null default '{10,20}',
  capacity_open_tickets int,                              -- hint for auto-balance & warnings
  status text not null default 'open',                    -- open | paused | closed
  sort_order int not null default 0,
  is_active boolean not null default true,
  deleted_at timestamptz
);
create table kitchen_station_scopes (                     -- optional: what a station may prepare
  station_id bigint references kitchen_stations(id) on delete cascade,
  category_id bigint references categories(id), product_id bigint references products(id)
);
alter table locations add column default_station_id bigint references kitchen_stations(id),
                      add column station_auto_balance boolean not null default false;
alter table users add column default_station_id bigint references kitchen_stations(id);

create table printers (                                   -- reference: printers
  id bigint generated always as identity primary key,
  business_id bigint not null references businesses(id),
  location_id bigint references locations(id),
  name text not null,
  connection text not null default 'network',             -- network | agent_usb | browser
  ip_address inet, port int not null default 9100,
  paper_width_mm smallint not null default 80, chars_per_line smallint not null default 48,
  profile text not null default 'escpos',                 -- escpos | star | text
  cut boolean not null default true, buzzer boolean not null default false,
  print_agent_id bigint,                                  -- which agent drives it
  is_active boolean not null default true
);
alter table kitchen_stations add foreign key (printer_id) references printers(id);

create table print_agents (
  id bigint generated always as identity primary key,
  business_id bigint not null references businesses(id),
  location_id bigint not null references locations(id),
  name text not null, api_key_hash text not null,
  last_seen_at timestamptz, version text, is_active boolean not null default true
);
alter table printers add foreign key (print_agent_id) references print_agents(id);

create table tables_ (                                    -- reference: res_tables (named tables_ to avoid keyword)
  id bigint generated always as identity primary key,
  business_id bigint not null references businesses(id),
  location_id bigint not null references locations(id),
  name text not null, capacity int, is_active boolean not null default true, deleted_at timestamptz
);

-- product / category routing & flags
alter table products   add column requires_processing boolean not null default false,
                       add column kitchen_station_id bigint references kitchen_stations(id),
                       add column preparation_time_minutes int;
alter table categories add column requires_processing boolean, add column kitchen_station_id bigint references kitchen_stations(id);

-- modifiers (reference: res_modifier_sets via products type='modifier')
create table modifier_sets (
  id bigint generated always as identity primary key,
  business_id bigint not null references businesses(id),
  name text not null, min_select int not null default 0, max_select int
);
create table modifier_options (
  id bigint generated always as identity primary key,
  modifier_set_id bigint not null references modifier_sets(id) on delete cascade,
  name text not null, price numeric(18,4) not null default 0, sort_order int not null default 0
);
create table product_modifier_sets (
  product_id bigint references products(id) on delete cascade,
  modifier_set_id bigint references modifier_sets(id) on delete cascade,
  primary key (product_id, modifier_set_id)
);

-- order-level fields on documents (type='sale')
create table delivery_zones (
  id bigint generated always as identity primary key,
  business_id bigint not null references businesses(id),
  location_id bigint not null references locations(id),
  name text not null,                              -- 'Zone A (0–3 km)', 'Kakkanad'
  charge numeric(18,4) not null default 0,
  free_above numeric(18,4),                        -- order value above which delivery is free
  min_order numeric(18,4),
  max_distance_km numeric(8,2),                    -- for distance-based auto-pick
  pincodes text[],                                 -- optional pin-code matching
  polygon jsonb,                                   -- optional map polygon (v1.5)
  eta_minutes int, is_active boolean not null default true
);
alter table documents add column order_type text,                    -- dine_in | takeaway | delivery
                      add column covers smallint,
                      add column delivery_address jsonb,             -- {line_1, line_2, landmark, city, pincode, lat, lng, phone, contact_name}
                      add column delivery_zone_id bigint references delivery_zones(id),
                      add column delivery_charge numeric(18,4) not null default 0,
                      add column packing_charge numeric(18,4) not null default 0,
                      add column delivery_status text,               -- pending | preparing | packed | out_for_delivery | delivered | failed | returned
                      add column delivery_person_id bigint references users(id),
                      add column delivered_at timestamptz, add column delivery_note text,
                      add column source text;                        -- pos | web | phone | whatsapp | swiggy | zomato
-- (delivery_charge and packing_charge are also included in other_charges for totals/tax; shipping_* legacy fields map here)
alter table products add column packing_charge numeric(18,4);
alter table documents add column promised_at timestamptz;                            -- delivery / ready-by date-time (default now + N min)
alter table documents add column station_id bigint references kitchen_stations(id),   -- order-level default/override station
alter table documents add column is_kitchen_order boolean not null default false,
                      add column order_type text,                 -- dine_in | takeaway | delivery
                      add column table_id bigint references tables_(id),
                      add column token_no text,
                      add column waiter_id bigint references users(id),
                      add column kitchen_status kitchen_line_status;   -- roll-up

-- line-level: only static flags go on document_lines; all kitchen *state* lives in kitchen_ticket_lines
alter table document_lines add column is_kitchen_item boolean not null default false,
                           add column ordered_quantity numeric(18,4),   -- as ordered; `quantity` becomes the confirmed/actual qty
                           add column modifiers jsonb,             -- [{option_id,name,price}] (or child lines, either)
                           add column kitchen_note text;
alter table products add column qty_editable_in_kitchen boolean not null default false,
                     add column kitchen_qty_tolerance_percent numeric(7,4);   -- null = station default

-- one ticket per (order send, station)
create table kitchen_tickets (
  id bigint generated always as identity primary key,
  business_id bigint not null references businesses(id),
  location_id bigint not null references locations(id),
  station_id bigint not null references kitchen_stations(id),
  document_id bigint not null references documents(id),
  ticket_no int not null,                                 -- per document: 1 = new, 2 = added...
  kind text not null default 'new',                       -- new | added | void | reprint | moved | time_updated
  moved_from_ticket_id bigint references kitchen_tickets(id),
  fire_at timestamptz,                                    -- when the ticket should appear on the KDS (advance orders); null = immediately
  status kitchen_line_status not null default 'sent',
  -- lines are in kitchen_ticket_lines
  created_by bigint references users(id),
  created_at timestamptz not null default now(),
  bumped_at timestamptz, bumped_by text                   -- KDS device / user
);
create index kitchen_tickets_station_open_idx on kitchen_tickets (station_id, status) where status in ('sent','preparing','ready');

-- per-line kitchen state (one row per document line per ticket; a line re-sent after void gets a new row)
create table kitchen_ticket_lines (
  id bigint generated always as identity primary key,
  ticket_id bigint not null references kitchen_tickets(id) on delete cascade,
  document_line_id bigint not null references document_lines(id),
  station_id bigint not null references kitchen_stations(id),
  quantity numeric(18,4) not null,                       -- ordered qty on this ticket
  confirmed_qty numeric(18,4),                           -- actual qty entered by the station
  confirmed_by text, confirmed_at timestamptz, confirm_reason text,
  confirmed_from text,                                   -- station | counter
  status kitchen_line_status not null default 'sent',     -- plus 'moved' when reassigned to another station
  moved_to_ticket_line_id bigint,
  sent_at timestamptz not null default now(), preparing_at timestamptz, ready_at timestamptz, served_at timestamptz, voided_at timestamptz,
  void_reason text
);
create index kitchen_ticket_lines_open_idx on kitchen_ticket_lines (station_id, status) where status in ('sent','preparing','ready');
create index kitchen_ticket_lines_docline_idx on kitchen_ticket_lines (document_line_id);
-- documents.kitchen_status is the roll-up (min status of open kitchen_ticket_lines), updated by the service.

create table print_jobs (
  id bigint generated always as identity primary key,
  business_id bigint not null references businesses(id),
  location_id bigint not null references locations(id),
  printer_id bigint not null references printers(id),
  kind text not null,                                     -- kot | bill | test | void
  payload bytea not null,                                 -- ESC/POS bytes (or text when profile=text)
  preview_text text,                                      -- for reprint/browser fallback
  ref_table text, ref_id bigint,                          -- kitchen_tickets / documents
  status print_job_status not null default 'queued',
  attempts int not null default 0, last_error text,
  created_at timestamptz not null default now(), printed_at timestamptz
);
create index print_jobs_queue_idx on print_jobs (printer_id, status, created_at) where status in ('queued','failed');

create table kitchen_events (                             -- audit + analytics
  id bigint generated always as identity primary key,
  ticket_id bigint references kitchen_tickets(id), line_id bigint references document_lines(id),
  event text not null,                                    -- sent | preparing | ready | served | voided | reprinted | rejected
  reason text, actor text, at timestamptz not null default now()
);
```

## Services (lib/services/kitchen.ts, print.ts)
| Function | Behaviour |
|---|---|
| `resolveStation(line, order, user, location)` | default-station resolution chain (line → order → product → category → user default → location default → auto-balance → first) |
| `resolveDeliveryCharge(locationId, address, orderValue)` | zone by pincode/polygon/distance → charge, free-above, min-order check |
| `setDeliveryStatus(documentId, status, actor, {riderId?, note?, gps?})` | pipeline validation, timestamps, rider notification, COD payment prompt on `delivered` |
| `resolvePromisedAt(order)` | now + max(location default, longest product prep time), unless set by the cashier; recompute on line changes if not manually overridden |
| `updatePromisedAt(documentId, at, actor)` | permission check, audit, `time_updated` ticket/slip to affected stations, re-sort KDS |
| `fireDueTickets()` | job (every minute): tickets with `fire_at <= now()` become visible + notification |
| `sendToKitchen(documentId, lineIds?)` | picks unsent kitchen lines, groups by resolved station, creates `kitchen_tickets` (kind new/added), sets line status `sent`, enqueues `print_jobs` per station printer, Realtime notify |
| `reassignStation(ticketLineIds, toStationId, actor, reason?)` | validates status/permission, marks old lines `moved`, creates ticket kind `moved` at target (+ print), optional MOVED slip at source, events |
| `setStationStatus(stationId, open|paused|closed)` | affects auto-balance and cashier warnings; bulk-move helper |
| `voidKitchenLines(lineIds, reason)` | status `voided`, ticket kind `void`, print job, event |
| `updateLineStatus(lineIds, status, actor)` | validates transition (sent→preparing→ready→served), timestamps, roll-up to document, notify |
| `confirmLineQuantity(ticketLineId, actualQty, actor, reason?)` | checks product `qty_editable_in_kitchen` + tolerance/permission, writes confirmed_qty, updates `document_lines.quantity` + totals on the draft, event, sets ready; roll-up → `ready_to_bill` when all lines done |
| `finaliseKitchenSale(documentId, payments)` | refuses if any kitchen line unconfirmed (unless override permission); shows ordered-vs-actual diff; settles prepayment difference; finalises sale (stock out at actual qty) |
| `bumpTicket(ticketId)` | marks all its lines ready/served per station setting |
| `reprintTicket(ticketId)` | new print job kind reprint |
| `renderKot(ticket)` / `renderBill(document)` | ESC/POS builder (`node-escpos`-style byte builder, no native deps) |
| `print.enqueue / claim(agent) / ack(jobId, ok, error)` | queue API used by agents; jobs older than N minutes marked failed |
| `nextToken(locationId)` | daily-reset sequence (reuses `number_sequences` with `reset_period = daily`) |

## API endpoints
- Realtime channel `kitchen_tickets:station_id=eq.<id>` (auth: station device JWT from PIN exchange).
- `POST /api/kds/[stationId]/lines/status` — from KDS device.
- Realtime `print_jobs` inserts for the agent's printers; fallback `GET /api/print/queue` + `POST /api/print/jobs/[id]/ack`.
- Token display: Realtime on `kitchen_ticket_lines.status` joined to the order token, for the location.

## Permissions
`kitchen.send`, `kitchen.cancel_sent`, `kitchen.cancel_after_prep` (default in Cashier role), `kitchen.cancel_reasons.manage`, `kitchen.change_order_type`, `delivery.assign_rider`, `delivery.update_status`, `delivery.view_own` (rider), `delivery.view_all`, `delivery.zones.manage`, `kitchen.edit_promised_time`, `kitchen.choose_station`, `kitchen.reassign_station`, `kitchen.reassign_in_progress`, `kitchen.void_after_send`, `kitchen.orders.view`, `kitchen.orders.mark_served`, `kitchen.kds.access` (device PIN), `kitchen.edit_quantity`, `kitchen.confirm_from_counter`, `kitchen.reconfirm`, `kitchen.confirm_outside_tolerance`, `sale.finalise_without_kitchen_confirmation`, `kitchen.settings`, `printer.manage`, `kitchen.report`.

## Optional add-ons (not in v1)
Table floor map & merge/split bills, reservations/bookings, waiter assignment with availability timer (reference `users.available_at`), service-staff commission, course sequencing ("fire mains"), online-order intake (WhatsApp/Swiggy/Zomato) into the same ticket flow, customer self-order QR menu.

## Reference mapping
| Reference | NextPOS |
|---|---|
| `transactions.is_kitchen_order`, `res_order_status`, `res_table_id`, `res_waiter_id` | `documents.is_kitchen_order`, `kitchen_status`, `table_id`, `waiter_id` |
| `transaction_sell_lines.res_line_order_status`, `res_service_staff_id`, `children_type='modifier'` | `kitchen_ticket_lines.status` (+timestamps), `document_lines.modifiers` / child lines |
| `res_tables` | `tables_` |
| `printers` (network/windows/linux, capability profiles) | `printers` + `print_agents` + `print_jobs` queue |
| `products.preparation_time_in_minutes` | `products.preparation_time_minutes` |
| Kitchen screen polling `refreshOrdersList` | SSE stream + `kitchen_tickets` |
| "Mark as cooked" / "Mark as served" | `updateLineStatus` transitions `preparing/ready/served` |

## Orders on the POS (built 2027-01-01, docs/43)
- The ORDER button, order bill, kitchen slip at the counter, and the Weigh rule are in Settings › POS settings, for both POS screens. With "This counter" the slip prints after the order bill and the station's own printer stays quiet for POS orders; orders from the website, QR menu and phones still print there.
- READY on an order card closes the kitchen's part at the weight ordered. An item sold by weight shows WEIGH instead.
- Tokens, and the token display, restart when the shop's day starts, not at midnight.
- Nothing on the screens says "cutting" any more: the app is for every kind of shop.
