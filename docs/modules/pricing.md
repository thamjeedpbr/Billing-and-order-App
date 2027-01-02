# Module — Pricing Groups & Discounts

Reference: `SellingPriceGroupController`, `selling_price_groups`, `variation_group_prices`, `customer_groups`, `discounts`.

## Price groups
- Named lists (Retail, Wholesale, Distributor, Online). Each variation may have a price per group: **fixed** (inc. tax) or **percentage** off default.
- Assignment precedence: contact → customer group → sale-level choice → location default → variation default (see 06-business-rules §1).
- The customer form has the price group next to the mobile number; setting it needs `contact.customer.set_price_group`. It counts for products, repair charges and parts on a repair job (modules/repair.md §Repair prices).
- Permission `price_group.access.{id}` controls which groups a user can pick at POS; `access_default_selling_price` equivalent = `price_group.access.default`.

- **You saved** (2027-01-01): a sale or order on a price group keeps `documents.meta.groupSaving` (normal selling price × qty − line total, never below 0 per line, as of saving). Printed bills show "You saved ₹X" under the total, including any bill discount. Bills at normal prices print nothing.
- Simple POS: a row under the customer picks the price for this bill: **Normal price** or any price group (`pos.change_price_group`; without it, only the normal price and the customer's own). A walk-in starts on the normal price, a customer with a price group on theirs (marked ★). The cart is re-priced at once, and the next customer starts on their own price again. No price groups: no row. The Classic POS has the same choice as the price-group list.

## Screens
- **/products/price-groups** — list with active toggle, count of priced variations, default-for-locations.
- **/products/price-groups/[id]/prices** — editable grid: Product · Variation · Default price · [Group price] · Type. Filters by category/brand; inline edit; paste from Excel; **Bulk update**: "set = default − 10 %" or "+ ₹5" for filtered rows with preview; Export/Import CSV (reference: `export-product-price`, `update-product-price`).
- **/contacts/groups** — customer group: discount % and/or default price group.
- **/products/discounts** — scheduled discounts: name, location, brand/category/products, price group restriction, type & amount, priority, start/end, applies to customer groups, active. Mass deactivate.

## Price update (built 2026-11-28)
**Inventory › Price update** (`/inventory/prices`, permission `product.edit_prices`; linked from Products and Stock). Every priced item in one grid: a product's main item or each of its variations, plus variants that carry their own price (variants that follow their main item are not listed — they take its prices on save). Columns: Product (variation, category · brand) · SKU · Purchase price exc tax (only with `product.view_purchase_price`) · Selling price inc tax · one column per active price group. A "percentage off default" group price shows as the price it works out to; changing it stores a fixed price.
- Search (name, SKU, barcode, variation name), filters (category, brand, active / inactive / all) and sort on any column live in the URL; the first page is server-rendered, then infinite scroll.
- Every price is a text field. Changed fields turn yellow (red when not a number); edits are kept while you search, filter or sort, until saved or discarded. A floating **Save changes (n products)** button (Ctrl+S) saves them all in one transaction ("Saving…" with a spinner) and disappears when done. Selling ex-tax and margin are worked out as on the product form (nominal intra-state rate of the product's tax).
- **Update prices with Excel:** 1) download the listed items (current filters; every active item by default) as .xlsx or CSV — Name, Variation, SKU, Category, Brand, Purchase price (exc tax), Selling price (inc tax), "<group> (price group)" per group; 2) edit and upload (.xlsx or CSV); 3) a check shows, row by row, what will change (from → to) and the problems (SKU missing / unknown / twice, a variant that follows its main item, a value that is not a price); 4) apply — the good rows in one transaction, problem rows skipped (downloadable). Rows match on **SKU**; Name / Variation / Category / Brand are ignored on upload. A blank purchase or selling price is left as it is; a blank price-group cell means no special price (the default applies) — as the export writes it. Old .xls files are refused (save as .xlsx or CSV).
- Every save writes one `prices_updated` log line per product (`source`: `price_update_grid` / `price_update_file`).

## Rules
- A percentage group price > 100 or fixed price < 0 rejected.
- Price shown in POS includes tax; hover shows exc. tax and margin % vs FIFO cost (permission `product.view_purchase_price`).
- Margin guard: setting `min_margin_percent`; sale below cost needs `sale.sell_below_cost`.
- When default price changes, percentage-type group prices follow automatically; fixed ones don't (show "stale" hint if older than default price change).

## Suggested extras
- Price history table (`variation_price_history`) for audit and "price on date" in old invoices — v1.5.
- Quantity-break prices (buy ≥ 10 → price X) — v2, add `min_qty` to `variation_prices` PK.
