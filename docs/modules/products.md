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
- **/products/brands**, **/products/categories** (tree, drag to reorder), **/products/units** (with sub-unit conversion), **/products/warranties**.
- **/products/price-groups** — see pricing.md.
- **/products/discounts** — see pricing.md.
- **/products/labels** — choose products/variations → qty per label → template (sheet/roll) → fields to print (name, price, SKU barcode, packing date) → PDF.
- **/products/import** — wizard (same as contacts). Template CSV downloadable. Supports variable products via rows sharing a parent SKU. Opening stock import separately.
- **Quick add** — from POS/purchase line: name, unit, price, tax → creates single product with default variation.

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
Every product/variation shows **name + SKU** (and barcode) on tiles and in search; POS search matches name, SKU, barcode and the weighing-scale barcode; SKU is printed on labels, KOTs and bills (setting).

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
`sold_by_weight`, unit kg/g with decimals, `default_tare_g`, `qty_editable_in_kitchen`, `kitchen_qty_tolerance_percent`; optional weight-embedded barcode SKU (5-digit code printed by label scales). See kitchen-orders.md §4b–4c.

## Serial numbers (idea from Quikpair `product_serials`)
For `enable_serial_numbers` products, each unit is a row: `product_serials (business_id, product_id, variation_id, serial_number, status in_stock|held|sold|returned|scrapped, location_id, purchase_line_id, sale_line_id, received_at, sold_at, warranty_until, notes)`, unique `(business_id, serial_number)`. Purchase receive creates rows; sale requires picking/scanning serials (qty = number of serials); returns flip status back; **holds** (`product_serial_holds`: serial reserved for a quotation/sales order until expiry). Serial search across the business ("where is IMEI …"); serial history on the product page.

## Rules
- SKU unique per business; variation SKU unique globally (barcode lookup). Auto SKU: `sku_prefix + zero-padded id`; sub SKU `SKU-1, SKU-2`.
- Changing `manage_stock` from on→off with stock > 0 is blocked.
- Deleting a product with transactions → soft delete + inactive.
- `not_for_selling` hides from POS/sales search but allows purchases (raw materials, consumables).
- Purchase price update on purchase entry if `settings.update_price_from_purchase` (reference: `enable_editing_product_from_purchase`).
- Low stock = `qty_on_hand <= alert_quantity` at a location.

## Permissions
`product.view|create|update|delete|opening_stock|view_purchase_price|view_stock_value|import|labels`, `brand.*`, `category.*`, `unit.*`, `attribute.*`.
