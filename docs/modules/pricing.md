# Module — Pricing Groups & Discounts

Reference: `SellingPriceGroupController`, `selling_price_groups`, `variation_group_prices`, `customer_groups`, `discounts`.

## Price groups
- Named lists (Retail, Wholesale, Distributor, Online). Each variation may have a price per group: **fixed** (inc. tax) or **percentage** off default.
- Assignment precedence: contact → customer group → sale-level choice → location default → variation default (see 06-business-rules §1).
- Permission `price_group.access.{id}` controls which groups a user can pick at POS; `access_default_selling_price` equivalent = `price_group.access.default`.

## Screens
- **/products/price-groups** — list with active toggle, count of priced variations, default-for-locations.
- **/products/price-groups/[id]/prices** — editable grid: Product · Variation · Default price · [Group price] · Type. Filters by category/brand; inline edit; paste from Excel; **Bulk update**: "set = default − 10 %" or "+ ₹5" for filtered rows with preview; Export/Import CSV (reference: `export-product-price`, `update-product-price`).
- **/contacts/groups** — customer group: discount % and/or default price group.
- **/products/discounts** — scheduled discounts: name, location, brand/category/products, price group restriction, type & amount, priority, start/end, applies to customer groups, active. Mass deactivate.

## Rules
- A percentage group price > 100 or fixed price < 0 rejected.
- Price shown in POS includes tax; hover shows exc. tax and margin % vs FIFO cost (permission `product.view_purchase_price`).
- Margin guard: setting `min_margin_percent`; sale below cost needs `sale.sell_below_cost`.
- When default price changes, percentage-type group prices follow automatically; fixed ones don't (show "stale" hint if older than default price change).

## Suggested extras
- Price history table (`variation_price_history`) for audit and "price on date" in old invoices — v1.5.
- Quantity-break prices (buy ≥ 10 → price X) — v2, add `min_qty` to `variation_prices` PK.
