# Module — Products

Reference: `ProductController`, `products`, `variations`, `product_variations`, `variation_templates`, `units`, `brands`, `categories`, `warranties`, `barcodes`, `product_racks`.

## Concepts
- **Product** = catalogue entry. **Variation** = sellable/stockable SKU. Single products get one hidden variation. Variable products get one variation per attribute combination (Size × Colour). Combo products bundle other variations (`combo_items`).
- Prices, stock, barcodes, lines all reference `variation_id`.

## Screens
- **/products** — table: Image · Name · SKU · Category · Brand · Unit · Tax · Purchase price · Selling price · Stock (current location) · Status. Filters: category, brand, unit, tax, stock status (in/low/out), location, type, active. Bulk: edit (category/brand/tax/price group prices), activate, print labels, delete, export. Row expand shows variations with stock per location.
- **/products/new** — sections: Basics (name, SKU auto from prefix + sequence, barcode type, unit, secondary unit, brand, category, sub-category, HSN, description, images drag-drop) · Stock (manage stock toggle, alert qty, expiry, serials, warranty, locations available, racks) · Tax & price (tax rate, inc/exc) · **Type**: Single (purchase price exc/inc, margin %, selling price exc/inc — 4 linked inputs, editing any recalculates the others live) / Variable (pick attribute set → tick values → grid of variations with SKU, prices, per-variation image) / Combo (search variations, qty). · Price groups (grid: variation × group, fixed or %). · Custom fields. Buttons: Save · Save & add opening stock (opens the location × batch grid — inventory.md §Opening stock) · Save & new.
- **/products/[id]** — tabs: Overview · Variations & prices · Stock by location (with adjust shortcut) · Stock history (movements ledger with running qty) · Purchases · Sales · Activity.
- **/products/attributes** — attribute sets (Size: S/M/L/XL).
- **/products/brands** (Brands): the product brands; view `product.view`, change `product.brands.manage`. Brands and models for repairs are a list of their own: Repairs › Repair prices (modules/repair.md).
- **/products/categories** (tree, drag to reorder), **/products/units** (with sub-unit conversion), **/products/warranties**.
- **/products/price-groups** — see pricing.md.
- **/products/discounts** — see pricing.md.
- **/products/labels** — choose products/variations → qty per label → template (sheet/roll) → fields to print (name, price, SKU barcode, packing date) → PDF.
- **/products/import** — Excel (.xlsx) or CSV wizard: upload / paste → match columns → check every row → import the good rows. One row = one single product (variants and combos are added from /products/new). Sample CSV and a column guide on the page. Full field guide: §Import below.
- **Name in Arabic** (`products.name_ar`, migration 0088): a box under Product name, shown when the business is in an Arabic-speaking country (`ARABIC_COUNTRIES`, lib/tax-system.ts) or the product already has one. Printed under the name on A4 and 80 mm bills there (only while the bill line keeps the product's name — a typed-over line name prints alone), added to the ZATCA line name as "Name / الاسم", shown on the product page, and matched by every product search (product list, POS — on screen and on the server —, purchases, price update, labels, counter purchase / production, lookups). Import column `name_ar`. Network (ESC/POS text) receipts don't print it yet.
- **Quick add** — from POS/purchase line: name, unit, price, tax → creates single product with default variation.

**Recipe and profit (2027-01-02):** the product page shows *Profit on one sale* (also for the products that take their stock from this one) to people with `product.view_purchase_price` and `report.profit_loss`. With Manufacturing on, the *Recipe* button (key R) opens the product's recipe (modules/manufacturing.md).

## Variants
A single product can carry **variants**: types of the same item that staff need to tell apart, e.g. *Broiler fresh meat* → *Alpha*, *Shawai*. They are variations of the product with `base_variation_id` pointing at its core item (the DEFAULT variation).
- **Naming:** sold, printed and shown on the KDS as `Product - Variant` ("Broiler - Alpha"). The core item can still be sold on its own ("Broiler").
- **Price:** by default a variant uses the core item's price and price-group prices (`own_price = false`; `services/variants.ts syncVariantPrices` copies them after every price change: product form, price sheet, purchase receive). Tick **Own price** to price it separately.
- **Stock:** by default a variant sells from the core item's stock (`own_stock = false`; `stockTargetsFor` routes the sale/return to the core). Stock can't be received on it: purchase / adjustment / opening pickers hide it and `receiveStock` refuses. Tick **Own stock** to buy and count it separately (it must hold zero stock before switching back).
- **Product form:** a "Variants" card under the prices (single products only): name, SKU, barcode, Own price, Own stock.
- **POS:** grouped (default) = one tile per product, its variants as chips under it (tap the tile = core item, tap a chip = that variant; 5+ variants → "+N more" sheet); separate = every variant is its own tile. The choice is remembered per device. Search matches variant names too ("alpha" finds Broiler - Alpha). A cart line of an item with variants shows chips to switch it (Plain / Alpha / Shawai); a hand-changed rate is kept.
- **Detailed bill:** the product picker lists variants indented under their product.
- **Price groups:** a variant that follows the main price also takes the main item's price-group prices (Retail, Wholesale…); one with its own price has its own price-group columns on the form. The quick price editor lists the main item and own-priced variants only. The POS and the detailed bill both price lines by the bill's price group (the detailed bill re-prices untouched lines when the group changes).

## Featured
`variations.is_featured` — star (★) the main item or any variant on the product form. The POS shows a **★ Featured** tab before All and opens on it when anything is featured; a search always looks through every item. In grouped mode a featured main item shows its variants as chips; a featured variant whose main item isn't featured gets its own tile.

## Identity on the POS
Every product/variation shows **name + SKU** (and barcode) on tiles and in search; POS search matches name, Arabic name, SKU, barcode and the weighing-scale barcode; SKU is printed on labels, KOTs and bills (setting).

## Processing (kitchen / cutting) flag — the DB column
```sql
alter table products add column requires_processing boolean not null default false,   -- must go through a processing station before it can be billed
                     add column processing_type text,                                  -- cutting | cooking | packing | custom label (drives the KOT heading & default station)
                     add column processing_station_id bigint references kitchen_stations(id),   -- default station (optional; else category/location default)
                     add column preparation_time_minutes int;                          -- affects ready-by default
-- categories carry the same three columns as defaults for their products
```
- `requires_processing = true` (e.g. raw chicken, fish, whole birds, made-to-order snacks): the product can be sold **only through a sales order** → processing station confirms the actual quantity → then it can be billed. In the sell screen its tile shows a small ✂ badge; adding it turns the cart into an order automatically.
- `requires_processing = false` (eggs, masala, ready-cut stock): direct sale, billed immediately; still billable inside an order alongside processed items.
- Ready-cut products created from cancelled orders are normal (`false`) products.

## Batch & expiry tracking
`track_batches`, `track_expiry`, `shelf_life` (n days/months), `expiry_alert_days`; batch/expiry mandatory on purchase lines when set; FEFO selling; batch printed on invoice/labels. Full behaviour in inventory.md §Batch & expiry.

## Weighable products
`order_unit` (pcs / half / quarter / kg) vs `billing_unit` (kg) — order "2 pcs", bill on confirmed kg; keypad chips per product.
`sold_by_weight`, unit kg/g with decimals, `default_tare_g`, `qty_editable_in_kitchen`, `kitchen_qty_tolerance_percent`; weight-embedded barcodes printed by label scales are read at the counter (§Labels › Weighing-scale labels). See kitchen-orders.md §4b–4c.

## Serial numbers (idea from Quikpair `product_serials`; built in doc 25 phase M0)
For `enable_serial_numbers` products, each unit is a row:

```sql
create table product_serials (
  id bigint generated always as identity primary key,
  business_id bigint not null references businesses(id),
  product_id bigint not null references products(id),
  variation_id bigint references variations(id),
  serial_number text not null,            -- IMEI 1 for phones
  serial_2 text,                          -- IMEI 2
  location_id bigint references locations(id),
  status text not null default 'in_stock',-- in_stock | held | sold | returned | rented | in_repair | damaged | lost | under_maintenance | scrapped
  unit_cost numeric(18,4),                -- cost of this unit (= its layer's unit_cost)
  layer_id bigint references stock_layers(id),   -- own layer of qty 1 per serial
  purchase_line_id bigint references document_lines(id),
  sale_line_id bigint references document_lines(id),
  received_at timestamptz, sold_at timestamptz,
  warranty_until date,                    -- from the product's warranty on sale
  margin_scheme boolean not null default false,  -- used devices (GST rule 32(5))
  notes text,
  created_at timestamptz not null default now(), updated_at timestamptz,
  unique (business_id, serial_number)
);
create table product_serial_events (      -- append-only history
  id bigint generated always as identity primary key,
  business_id bigint not null, serial_id bigint not null references product_serials(id),
  event text not null,                    -- received | sold | returned | transferred | adjusted | rented | rental_returned | repair_in | repair_out | cost_added | status_changed
  document_id bigint references documents(id), ref_type text, ref_id bigint,
  from_status text, to_status text, location_id bigint, note text, user_id bigint,
  at timestamptz not null default now()
);
```

- **Purchase receive** creates rows (scan or paste a list; qty must equal the number of serials). Each serial gets its own stock layer of qty 1, so cost is exact per unit (docs/06 §4).
- **Sale / POS**: scan the serial in the product search (finds the product and adds that unit); qty = number of serials; a serial must be `in_stock` at that location. On a sale the serial becomes `sold`, `warranty_until` = sale date + the product's warranty.
- **Returns** set it back (`in_stock` or `returned`); **transfers** move `location_id`; **adjustments** set `scrapped` / `lost`.
- **Holds** (`serial_holds`: kind maintenance | quotation | sales_order, start/end) keep a unit from being sold or rented.
- **IMEI check**: products in a category marked *phone* require 15 digits + Luhn.
- **Search** "where is IMEI …" from F3 → serial page: product, status, location, cost (permission), warranty, full history (`product_serial_events`).
- **Backfill** from the old `document_lines.serial_numbers text[]`: conflicts (duplicates, a serial sold twice) are listed on Settings › Serial conflicts for an admin to fix; the array stays read-only for one release.
- Used by repair (warranty lookup, parts), used devices (each phone), rental (unit bookings). Permissions: `product.serials.view`, `product.serials.manage` (edit notes / status by hand, audited).

## Rules
- SKU unique per business; variation SKU unique globally (barcode lookup). Auto SKU: `sku_prefix + zero-padded id`; sub SKU `SKU-1, SKU-2`.
- Changing `manage_stock` from on→off with stock > 0 is blocked.
- Deleting a product with transactions → soft delete + inactive.
- `not_for_selling` hides from POS/sales search but allows purchases (raw materials, consumables).
- Purchase price update on purchase entry if `settings.update_price_from_purchase` (reference: `enable_editing_product_from_purchase`).
- Low stock = `qty_on_hand <= alert_quantity` at a location.

## Permissions
`product.view|create|update|delete|opening_stock|view_purchase_price|view_stock_value|import|labels|print_labels`, `brand.*`, `category.*`, `unit.*`, `attribute.*`.

## Quikpair parity additions (2026-11-13)
- **Barcode labels** (`product.print_labels`) — see §Labels below.
- **CSV import** (`product.import` + `product.create`): `/products/import` — paste or upload, sample CSV, column matching with aliases, server check per row (`checkImportRows`: name / unit / category / brand / tax / prices / duplicate SKU or barcode / existing SKU), problem rows downloadable, good rows imported in one transaction. Options: *update existing by SKU* (only non-blank cells change; needs `product.update`), *create missing categories and brands*. Opening qty → one opening-stock document through `stock.receiveStock` (needs `stock.opening.create`; new products only). Service `lib/services/product-import.ts`.
- **Sales panel** on the product page (`report.sales_items`): 30/90/365 days — qty, revenue before tax, bills, returns, average price, profit and margin from the frozen FIFO cost (only with `product.view_purchase_price`), 12-month trend, top 5 customers (`lib/services/product-sales.ts`).

## Labels

- **Templates** (`label_templates`, Settings › Labels, managed with `settings.labels`): sheet (page size, across × rows, top / left edge, gaps) or roll (across for 2-up / 3-up, side edge, gap / black mark / continuous), label size in mm, barcode kind, digits under the bars, price with or before tax, one custom line, and the lines (on/off, size S/M/L, bold, order): shop, name, variant, barcode, price, MRP (`custom_fields.mrp`), price per kg / L (weighed goods), SKU, batch, expiry, packed on, custom. One default per shop (partial unique index). New / Change / Duplicate / Set default / Delete; ready-made sizes (A4 65 / 40 / 24 / 21-up; rolls 38×25, 2-up 38×25, 50×25, 50×30, 100×50). The old single layout in `businesses.settings.labels` becomes the first template ("Shop labels") on first load, in code (`listLabelTemplates`).
- **One layout** (`lib/labels.ts layoutLabel`): every output — the preview, the browser print page, TSPL and ZPL — places the same elements at the same mm.
- **Label run** (`/products/labels`, `product.print_labels`): rows of item × labels (0 = skip), Set all to N, Use stock on hand (weighed goods: 1), per-row batch / expiry / packed-on / price group, add by search or scan (exact barcode / SKU first). Pick a template, "Change for this print" (anyone printing), "Save as template" / "Save to …" only with `settings.labels`. Preview of the whole first page with the page count; warnings: no code, code too long, bars under 0.25 mm, invalid EAN / UPC (printed as Code 128), too many lines. **Print = preview**: the run (rows + the template as changed) goes to the print tab through this browser's storage (`/labels?run=<id>`). Plain links (`/labels?items=` / `?doc=` / `?serials=` / `&t=`) use a saved template.
- **Entry points**: product list ticks, product page, purchase detail (received / partly received) and the "Stock is in — Print labels" offer after Receive (`?received=1`), opening stock / adjustment detail, IMEI / serial page and product › Serials ("Print IMEI labels": the barcode holds the IMEI). From a document: one row per item and batch from the stock layers it made (`stock_layers.source_document_id`), labels = received qty rounded up (weighed goods: 1), with that document's batch / expiry / made-on date.
- **Barcode kinds** (`lib/barcode`): Code 128, EAN-13, EAN-8, UPC-A (check digit validated; one digit short → completed), Code 39, QR. Per template, with a per-product override `products.barcode_type` (product form › Barcode on labels; C128 = follow the template). A value the kind can't carry prints as Code 128 with a warning.
- **One barcode, one item**: `variations_barcode_uq` (business, barcode) where not deleted and not blank; the product service names the product that already has it (`assertBarcodeFree`). Migration step clears later duplicates (oldest keeps it; cleared values logged in `audit_logs`, action `barcode_cleared`).
- **Generated barcodes**: product form › Barcode › Generate, and "Generate for N items without a barcode" on the label run (`product.update`). In-store EAN-13 `20` + 2 PC digits (00 = website, S3 → 03) + 8-digit number + check digit; the number comes from `number_sequences` doc type `barcode` (row lock via `nextNumber`), a code already used is skipped.
- **Maker's barcode + lookup** (product form, top card "Has its own barcode?", single products; `lib/barcode/lookup.ts`, `services/barcode-lookup.ts lookupBarcodeAction`, `product.create` or `product.update`): optional — scan (USB / Bluetooth scanner + Enter, camera, or typed) and Look up. The code is kept on the product whatever the lookup says, and its labels print that code (`barcodeValue`: barcode before SKU); a maker's EAN-13 / EAN-8 / UPC-A also sets "Barcode on labels" to that kind (when it was "As the label template says"). Checks, in order: already on an item here (link to it) → in-store code (prefix 2: Generate / scale labels, never looked up) or not an EAN / UPC (Code 128 text) → **Open Food Facts + Open Beauty Facts + Open Products Facts** (asked together; UPC-A padded to 13) → **UPCitemdb trial** (about 100 a day per server IP). Free, no keys. A found product fills only blank fields: name (+ pack size), brand (the shop's brand of that name, else a new one added on save — `brandName`, needs `product.brands.manage`), category / sub-category (`matchCategory`: a name in the source's category path), description, picture link (`products.image_url`, https only). "Not found" is said only when a source answered; all failing → "couldn't reach". Answers cached in the Workers edge cache (found 30 days, not found 1 day; none under `pnpm dev`). `/products/new?barcode=…` opens with the code looked up. **From a purchase** (`LineGrid` kind purchase, `product.create`): a barcode-shaped scan (8–14 digits) that no item has offers "Add new product with barcode …" as the first row, so a scanner's Enter or the camera opens it; `QuickProductModal` looks the code up, fills name / unit / brand / category, asks cost, selling price and tax, saves with `createProduct` (stock tracked, the code as its barcode) and adds the line. **Simple POS › Buy stock** (`SimplePurchaseSheet`, `pos/page.tsx` `addProduct` = `product.create`): Enter or the camera on the item search — one item with the code opens at once; a barcode no item has opens the same window (Modal `top`, over the sheet; the sheet leaves Esc to it), and Save goes straight to the quantity / price paid screen. **Scanner anywhere** (`components/shared/useScannerInput`, `createScanDetector`): a burst of keys under 40 ms apart + Enter (6+ characters) is a scan wherever the focus is; its Enter is swallowed and the text taken back out of the box it landed in. A new single product opens on the barcode box (the name box is focused on the first click on the form outside a field); a scan anywhere on the form fills the barcode and looks it up. On Buy stock (bill and item list) a scan adds the item at once — one more if it is on the bill, else 1 at the last price paid; an item with no price yet opens the quantity / price screen; a code matching several items shows them to pick. Not yet: a shared catalog of shop-added codes.
- **Scan to add** (2026-12-09; purchase and sale forms `LineGrid`, repair job › + Part, POS and Simple POS; `product.create`; `services/barcode-lookup.ts addScannedProductAction`): a maker's barcode (8–14 digits) that no item has — scanner Enter, camera, or the "Add new product with barcode …" row — is looked up and, **when the free lists know it**, made a product at once in the background: name, brand, category, picture from the lists; the shop's "pieces" unit (`pieceUnit`: pcs / piece / nos / each, or the only unit); stock tracked; no tax; cost and selling price 0. Its line is added like any other scan, nothing is asked. The line (repair: the picked part) shows a small **+ Add details** button: the same `QuickProductModal` in edit mode (`quickProductDetails` / `saveQuickProduct`, `product.update`; single products only) — name, unit, brand, category, sub-category, tax, cost (`product.view_purchase_price`), selling price, prefilled from what the line says; Update saves the product and refreshes the line (a rate already typed stays when the window leaves it blank). Prices otherwise fill themselves the usual way: a received purchase sets the product's cost from that purchase (and its selling price from the line's "New selling price"); on a sale the rate is typed on the line. Not found, couldn't reach the lists, or no pieces unit → the New product window opens as before (purchase, sale and repair). Selling a just-added item (0 in stock) needs Settings › POS › allow overselling (on by default). **POS / Simple POS** (`useCart` `addUnknown` → `PosScreen`): after the exact barcode / SKU / scale label / IMEI checks, an 8–14 digit code goes the same way — the new item joins the counter's list (`posItemsAction` by barcode) and the cart; its cart line shows **+ Add details** (`CartLines` / `SimpleCart`), and Update puts the new price, name and tax on the tile and on its lines (a typed-over rate stays when no price is set). The button is kept per page visit (not after a reload). Practice mode never makes products.
- **Weighing-scale labels** (Settings › Labels, `businesses.settings.scaleBarcode`): prefix (21–29; 20 is kept for generated codes), item-code digits, weight or price digits and decimals, weight or price. The item code matches the item's **scale code** (`variations.scale_plu`, Weighing scales module, docs/35) first, then the SKU (leading zeros ignored). The same setting is under Weighing scales › Scale settings.
- **Scanning** (POS, Simple POS — `lib/barcode/scan.ts resolveScan`): exact barcode → exact SKU (any case) → scale label (item code = scale code, then SKU; adds the weight; a price label adds price ÷ price per kg, `scaleQuantity`, decimal math to 3 places) → IMEI / serial → first name match. A SKU is never matched by part on Enter.
- **More than 500 items**: the POS page carries the first 500 by name (and every favourite); search, scan and a category tab ask the server for the rest (`posItemsAction`). A cart brought back after a reload keeps items past the 500; the server says which are no longer sold, and only those go. An empty grid says it is looking only until the server has answered.
- **Sale / purchase forms** (and orders, which use the sale form): Enter on a code-like entry (one word with a digit) or the camera button goes to `scanLineAction` → `services/line-scan.ts resolveLineScan`, which runs the same `resolveScan` over the rows that could match — so the order and the scale parsing are the POS's, not a copy. A scale label adds a line with the weight (a price label: price ÷ the bill's price-group price, else the default price; purchase: ÷ the selling price). Sale only: then an IMEI / serial in stock at the bill's shop (that unit, used-phone price and label as on the POS; a sold / elsewhere unit says why). Nothing found → the name search; a fast scanner's Enter waits for it instead of picking a stale row. The stock forms (adjustment, transfer, opening stock, production) still use the plain search.
- **Camera scan** (`components/shared/CameraScan.tsx`): BarcodeDetector where the browser has it (Chrome / Edge, Samsung Internet); otherwise (iPhone / iPad Safari, Firefox) ZXing (`@zxing/library`, pinned) from `shared/zxing-decoder.ts`, loaded by a dynamic import only then — a separate ~450 KB (~118 KB gzip) chunk, nothing in the page bundles. EAN-13/8, UPC-A/E, Code 128/39, ITF, QR, Data Matrix. Needs https (camera API). On: POS and Simple POS search (feeds the same Enter path), sale / purchase line entry, used phones list + buy form, repair New job.
- **Label printers** (Settings › Printers, profile `tspl` / `zpl`, dpi 203 / 300, darkness, speed, x / y nudge, gap; connection Network, **Bluetooth** or **USB on this computer**): "Print on it" queues a `print_jobs` row `kind = 'label'` whose payload is the printer's own commands; the shop PC / print agent sends them unchanged (`lib/print/bytes.ts`, no ESC/POS). Identical rows collapse to `PRINT 1,n` / `^PQn`. Test label, Calibrate (GAPDETECT / BLINEDETECT / `~JC`), Download .prn (here and on the label run). One box for all of it: `components/print/LabelPrinterBox.tsx` (label run, price tag, repair sticker).
- **Bluetooth label printers (2026-12-31):** the same queue and commands; the tablet or PC the printer is paired with collects and sends them (kitchen-orders.md §3 "Bluetooth printers"), with "Use on this device" in the label printer box and in Settings › Printers. Android app and the Windows / Mac app only; from a browser or iPad the job waits for that device. Test: `tests/label-bluetooth.test.ts`. Not tried on a real label printer.
- **Other scripts on a label printer**: built-in printer fonts are English only, so a line in Malayalam, Hindi, Arabic (or with ₹) is drawn by the BROWSER on a canvas at the printer's dpi (`lib/print/glyph-render.ts`), packed to 1 bit and sent with the request (`glyphs`: key = dpi + text box in dots + bold + align + words, so it lands on the line it was drawn for). The server still builds the commands (same code for the queue, .prn and USB) and embeds each picture as TSPL `BITMAP x,y,widthBytes,h,0,<bytes>` (inverted: TSPL prints 0 bits) or ZPL `^FO…^GFA,n,n,wb,<hex>^FS` (`lib/print/bitmap.ts`). Barcodes / QR stay native commands. With no picture (e.g. Test label) the currency sign becomes its code ("INR 120.00") or the line is left out and the screen says so — never "?". Commands with binary data are stored in `print_jobs.payload` as `\u0001b64,<base64>` (text columns can't hold NUL); `labelPayloadBytes` decodes either form.
- **USB on this computer** (`printers.connection = 'usb_local'`, label profiles only — a plain text value, no schema change): Chrome / Edge on a desktop write the same TSPL / ZPL bytes straight to the printer — WebUSB (bulk OUT endpoint) or Web Serial (a COM port, baud 9600–115200) — `lib/print/local-device.ts`. The first Print asks the browser to pick the device; it is remembered per printer in this browser (Change / Forget on the label run and Settings › Printers; Test label / Calibrate work the same way). The Windows / Mac app allows both on its own pages (docs/18 › What it adds over a browser tab). Other browsers (or plain http) are told so and keep Download .prn. Windows: the printer's vendor driver usually holds the USB port — WinUSB (Zadig) or a COM-port driver is needed; Mac: remove it from Printers & Scanners.
- **Other labels** (`lib/label-kinds.ts`, `services/label-uses.ts`): the used-phone price tag (`/used-devices/print/tag/[serialId]`, `?qty=`) and the repair job sticker (`/repairs/[id]/sticker`, `?one=1`) build their own lines (`LabelContent`) and are placed by the same engine (`layoutContent`) on a shop template — sheet or roll — and can go to a label printer (`printUseLabelsAction`, rebuilt on the server from the phone / job). Tag: model, storage / RAM / colour, grade (+ name, battery), asking price, IMEI Code 128 with digits, UD no. (under 35 mm tall: shop and warranty lines dropped, grade beside storage). Sticker: job no. (large), customer + last 4 digits of the mobile, device, problem, "In 13 Nov - Due 15 Nov", QR of the job no. on the left (`qrSide`, lines left-aligned). Settings › Labels › Other labels picks the template per label (`businesses.settings.labelUses`): Automatic = the default template if it is a roll, else the first roll, else the default; "Built-in layout" = the fixed layout from before (also used while the shop has no templates). `?t=<id>` / `?t=builtin` on the page switches for one print.

## Import
`/products/import` (permissions `product.import` + `product.create`). Service `lib/services/product-import.ts` (`checkImportRows`), columns and the on-page guide in `lib/product-import-shape.ts` (`IMPORT_COLUMN_DOCS`) and `components/products/ProductImportGuide.tsx` — keep the three and this section in step.

### Steps
1. **File** — upload an Excel file (.xlsx, first sheet) or a CSV, or paste. First line = headers. Old .xls files are refused with a note to save them as .xlsx. Comma, semicolon or tab separated; a UTF-8 BOM and quoted cells are fine. *Download sample Excel* (or CSV) gives the headers and two example rows.
2. **Match columns** — each header is matched to a field by name or alias (table below); change any match or set it to *skip*. Name and Unit must be matched (Unit not needed when *Update existing by SKU* is on).
3. **Check** — read-only. Every row is marked **new**, **update** or **problem** with the reasons. Problem rows can be downloaded as a CSV with a *Problem* column.
4. **Import** — the good rows are saved in one transaction (all re-checked at that moment); problem rows are skipped and reported. The result links the new products and the opening-stock document. When an update row turns *Track stock* on, purchases already received for that product come into stock, once, as on the product edit screen (`product-past-stock.ts`); the result says how many units. Units already sold are not taken off.

### Columns
**Required** = every *new* product needs it. On update rows nothing is required except the SKU; a blank cell always keeps the current value.

| Column (header) | Also matched | Required | What it is for | How to fill it | Blank on a new product |
|---|---|---|---|---|---|
| `name` | product, item, product name | **Yes** | Name shown when billing, on bills and labels | Text, ≤ 200 characters | Row rejected |
| `name_ar` | name in arabic, arabic name, product name arabic, arabic | No | The name in Arabic: printed under the name on bills in Arabic-speaking countries, sent to ZATCA as "Name / الاسم", found by search | Text, ≤ 200 characters; on update a blank cell keeps the old one | None |
| `sku` | code, item code | No | Own item code; search, labels, and the key for *update by SKU* | Unique in the file and the shop (case-insensitive) | Auto: SKU prefix + sequence, e.g. `P00042` |
| `barcode` | ean, upc | No | Pack barcode for scanning on POS / sales / purchases | Unique in the file and the shop. Format the column as Text in Excel to keep leading zeros | No barcode |
| `unit` | uom | **Yes** | How the item is counted (pcs, kg…) | Name or short name of an existing unit (Products › Units). Never created | Row rejected |
| `category` | — | No | Grouping for POS, filters, reports | Existing category name; new names need *Create missing categories and brands* | No category |
| `brand` | make | No | Maker, for filters and reports | Existing brand name; new names need *Create missing…* | No brand |
| `tax` | gst, tax rate, tax category | No | Tax charged on sale / purchase | Exact tax name from Settings › Taxes; `none` / `no` / `0` = no tax (on update: removes the tax). Never created | No tax |
| `hsn` | sac | No | HSN / SAC on tax invoices | Text / digits | None |
| `purchase_price` | purchase price, cost, cost price | No | Cost of one unit **before tax**; profit, stock value, opening-stock cost | Number ≥ 0; commas and a leading currency sign are stripped | 0 |
| `selling_price` | selling price, price, mrp, sale price, sell price | No | Price of one unit **with tax** | Number ≥ 0 | 0 |
| `alert_qty` | alert qty, minimum stock, reorder | No | Low-stock alert level | Number ≥ 0 | No alert |
| `manage_stock` | track stock, stock tracked, manage stock | No | Keep a stock count (say no for services) | yes / no, y / n, true / false, 1 / 0 | yes |
| `opening_qty` | opening stock, current_stock, stock, qty | No | Stock already in hand | Number ≥ 0; new stock-tracked products only; pick the location on the page | No stock |
| `description` | details, note | No | Longer notes | Text | None |

Prices: the purchase price inc tax, the selling price exc tax and the profit % are derived with the tax's nominal rate (intra-state, unregistered rule on today's date), same as the product form.

### Options
- **Update existing products by SKU** — a row whose SKU already exists updates that product (main item) instead of being a problem; only non-blank cells change. Needs `product.update`. `opening_qty` on these rows is ignored with a warning. Setting `manage_stock` to no fails the whole import if the product still holds stock.
- **Create missing categories and brands** — unknown names are created once each and shown as warnings in the check.
- **Opening stock at** (shown when `opening_qty` is matched) — the location; all quantities go in as **one** opening-stock document through `stock.receiveStock` at the purchase price. Needs `stock.opening.create` and access to that location.

### Limits
≤ 2,000 rows per import; ≤ 500 characters per cell. A duplicate SKU / barcode inside the file is a problem on the later row. Units and taxes are never created by the import. Each import writes one `product_import` log event (created / updated / skipped counts).

### Messages
| Message | Fix |
|---|---|
| Name is missing · Unit is missing | Fill the cell or match the column |
| Unit "…" not found — add it under Products › Units first | Use an existing unit name / short name |
| Category / Brand "…" not found | Fix the spelling, add it, or tick *Create missing…* |
| Tax "…" not found — use a tax name from Settings › Taxes | Exact tax name, or `none` |
| SKU … is already used by another product | New SKU, blank SKU, or tick *Update existing by SKU* |
| SKU / Barcode … is also on row N | Keep the code on one row only |
| Barcode … is already used by another product | Use another barcode |
| … is not a number · … can't be negative | Plain numbers ≥ 0 |
| Track stock must be yes or no | yes / no |
| Pick the location for opening stock | Choose *Opening stock at* |
| Opening qty on a product that does not track stock | Clear the qty or set track stock to yes |

## Phone and list additions (2026-12-10)
- List: **Low stock / Out of stock** filter (`?stock=low|out`), camera scan beside the search (`shared/ScanSearch.tsx`), search also finds a size's own code.
- Product page: **Adjust stock**, lowest and highest price sold, latest 10 bills.
- **Picture** (edit form, side panel; `services/product-picture.ts`, `product.update`, website only): JPG / PNG / WebP, saved at once into `products.image_url` without saving the rest of the form. Stored like the online store's pictures (kind `product`); the old file is deleted unless another product uses it.
