# 09 — Reference → NextPOS Mapping

Use this for (a) reading the old code when you need a behaviour, (b) writing the one-time data migration from the `aipos` MySQL DB.

## Tables

| UltimatePOS (MySQL) | NextPOS (Postgres) | Notes |
|---|---|---|
| `business` | `businesses` | ~100 columns → core columns + `settings jsonb` (pos_settings, email/sms settings, custom_labels, common_settings, ref_no_prefixes) |
| `business_locations` | `locations` | `custom_field1..4` → `custom_fields`; `default_payment_accounts` (text json) → jsonb |
| `users` | `users` | HRM/essentials columns dropped |
| `roles`, `permissions`, `role_has_permissions`, `model_has_roles` | `roles`, `permissions`, `role_permissions`, `user_roles` | `location.N` perms → `user_locations`; `selling_price_group.N` → `price_group.access.{id}` |
| `contacts` | `contacts` + `contact_addresses` | `type` → `kind`; `contact_type` → `entity_type`; `contact_id` → `code`; `supplier_business_name` → `business_name`; `balance` dropped (derived); `shipping_address` → address row; `custom_field1..10` → jsonb; RP columns dropped |
| `customer_groups` | `customer_groups` | `amount`+`price_calculation_type` → `discount_percent` (only percentage kept); `selling_price_group_id` → `price_group_id` |
| `user_contact_access` | `user_contact_access` | same |
| `tax_rates`, `group_sub_taxes` | `tax_rates`, `tax_group_members` | `amount` → `rate` |
| `units` | `units` | same shape |
| `brands`, `categories` | same | `parent_id 0` → null |
| `products` | `products` (+`product_images`) | `enable_stock` → `manage_stock`; `tax` → `tax_id`; `product_custom_field1..20` → jsonb; woocommerce/repair/restaurant cols dropped |
| `product_locations` | `product_locations` | same |
| `product_racks` | `product_racks` | same |
| `variation_templates`, `variation_value_templates` | `attribute_sets`, `attribute_values` | |
| `product_variations` (+ `variations`) | `variations` | The two-level `product_variations` → `variations` is flattened: `attribute_values jsonb` records the axis/value |
| `variation_location_details` | `stock_levels` | rebuilt from migrated layers; cross-checked against this table |
| `opening_stock` transactions + remaining `purchase_lines` (qty − sold − adjusted − returned, with `lot_number`, `mfg_date`, `exp_date`, `purchase_price`) | `opening_stock` documents → `stock_layers` per batch at migration date | FIFO costs and expiry carry over exactly |
| `selling_price_groups` | `price_groups` | |
| `variation_group_prices` | `variation_prices` | `price_inc_tax` → `value`, `price_type` same |
| `discounts`, `discount_variations` | same | `spg` → `price_group_id`, `applicable_in_cg` → `applies_to_customer_groups` |
| `warranties`, `sell_line_warranties` | `warranties`, `document_line_warranties` | |
| `transactions` | `documents` | type map below |
| `transaction_sell_lines` | `document_lines` | `unit_price` → `unit_price_exc`, `unit_price_inc_tax` → `unit_price_inc`, `item_tax` → `unit_tax`, `so_line_id` → `source_line_id`, `sub_unit_id` → `unit_id` (+multiplier) |
| `purchase_lines` | `document_lines` + `stock_layers` | `purchase_price` → `unit_price_exc`; `quantity − quantity_sold − quantity_adjusted − quantity_returned` → `stock_layers.qty_remaining`; `po_line_id` → `source_line_id` |
| `stock_adjustment_lines` | `document_lines` | `unit_price` = last purchase cost |
| `transaction_sell_lines_purchase_lines` | `stock_layer_allocations` | `sell_line_id`/`stock_adjustment_line_id` → `document_line_id`; `purchase_line_id` → `layer_id` |
| `transaction_payments` | `payments` + `payment_allocations` | Rows with `transaction_id` → payment + one allocation; rows with `parent_id` → child allocations of parent payment; `is_return` → `is_change_return`; `payment_for` → `contact_id`; `is_advance` → payment with no allocation |
| `accounts`, `account_types`, `account_transactions` | `payment_accounts`, `account_types`, `account_transactions` (auto-written from payments; deposits/transfers manual) | modules/payments.md |
| `payment_types` + `Util::payment_types()` (cash/card/cheque/bank_transfer/other/custom_pay_1..7) + `custom_labels.payments` | `payment_methods` table | |
| `cash_registers`, `cash_register_transactions` | `cash_registers` (+ payments.cash_register_id) | |
| `invoice_schemes`, `reference_counts` | `number_sequences` | `scheme_type year` → pattern `{prefix}{yyyy}-{seq}`; `start_number+invoice_count` → `next_number` |
| `invoice_layouts` | `invoice_layouts` | columns → `config jsonb` |
| `expense_categories` | same | |
| `barcodes` | `businesses.settings.label_templates` | |
| `/customer-display` (`posDisplay`, `pos_settings.enable_customer_display`) | `/cfd/[terminalId]` + `pos_terminals` (BroadcastChannel / Realtime) | modules/sales.md |
| `business.weighing_scale_setting` + `parseWeighingBarcode` | `settings.weighing_barcode` + `scales` table (live scales added) | modules/kitchen-orders.md §4c |
| `media`, `document_and_notes` | `attachments` | |
| `activity_log` | `audit_logs` | |
| `mfg_recipes`, `mfg_recipe_ingredients`, `mfg_ingredient_groups` | `recipes`, `recipe_ingredients`, `recipe_ingredient_groups` | groups become per-recipe; `total_quantity` → `output_quantity`, `extra_cost` → `production_cost`, `final_price` → `batch_cost` |
| `transactions` type `production_purchase` + child `production_sell` | one `documents` row type `production` | purchase line → output line (`is_output`), sell lines → ingredient lines; `mfg_wasted_units`, `mfg_production_cost(_type)` → `meta` |
| `res_tables`, `res_product_modifier_sets`, `printers`, `transactions.is_kitchen_order/res_order_status/res_table_id/res_waiter_id`, `transaction_sell_lines.res_line_order_status` | see modules/kitchen-orders.md | Kitchen Orders module |
| `types_of_services`, `repair_*`, `essentials_*`, `pjt_*`, `zatca_*`, `woocommerce_*`, `cms_*`, `superadmin_*`, `subscriptions`, `bookings` | — | not migrated |

## `transactions.type/status` → `documents.type/status`

| Ref type | Ref status / flags | NextPOS |
|---|---|---|
| `sell` | `final` | `sale` / `final`, `sub_type` = `is_direct_sale ? 'invoice' : 'pos'` |
| `sell` | `draft`, `is_quotation=0`, `sub_status null` | `sale` / `draft` |
| `sell` | `draft`, `sub_status quotation/proforma` | `quotation` / `draft`, `sub_type` = sub_status |
| `sell` | `is_suspend=1` | `sale` / `draft`, `meta.suspended=true` |
| `sales_order` | `ordered/partial/completed` | `sales_order` |
| `sell_return` | `final` | `sale_return` / `final`, `parent_id` = `return_parent_id` |
| `purchase` | `ordered/pending/received` | `purchase` / same |
| `purchase_order` | `ordered/partial/completed` | `purchase_order` |
| `purchase_return` | `final` | `purchase_return`, `parent_id` = `return_parent_id` (null for combined) |
| `opening_stock` | `received` | `opening_stock` / `final` |
| `stock_adjustment` | `''` | `stock_adjustment` / `final`, `meta.adjustment_type` |
| `sell_transfer` + `purchase_transfer` | `final`/`received` | `stock_transfer` pair, `meta.to_location_id` |
| `expense` | `final` | `expense` / `final` |
| `opening_balance` | `final` | `opening_balance` / `final` |
| `ledger_discount` | `final` | `ledger_discount` / `final` |
| `production_purchase` (+ linked `production_sell`) | `received`/`final` or `pending`/`draft` | `production` / `final` or `draft` |
| repair sells, `mobile_pos` sub_type | — | mapped to `sale` |

## Routes → pages

| Ref route | NextPOS page |
|---|---|
| `/pos/create` | `/pos` |
| `/sells`, `/sells/create`, `/sells/{id}` | `/sales`, `/sales/new`, `/sales/[id]` |
| `/sells/drafts`, `/sells/quotations` | `/sales/drafts`, `/sales/quotations` |
| `/sell-return`, `/sell-return/add/{id}` | `/sales/returns`, `/sales/[id]/return` |
| `/purchases*`, `/purchase-order*`, `/purchase-return*` | `/purchases*`, `/purchases/orders*`, `/purchases/returns*` |
| `/contacts/customers`, `/contacts/suppliers`, `/contacts/{id}`, `/contacts/ledger` | `/contacts/customers`, `/contacts/suppliers`, `/contacts/[id]` (Ledger tab) |
| `/products*`, `/selling-price-group*`, `/discount*`, `/variation-templates*`, `/brands`, `/taxonomies`, `/units`, `/warranties`, `/labels/show` | `/products*`, `/products/price-groups`, `/products/discounts`, `/products/attributes`, `/products/brands`, `/products/categories`, `/products/units`, `/products/warranties`, `/products/labels` |
| `/stock-adjustments`, `/stock-transfers`, `/opening-stock`, `/products/stock-history/{id}` | `/inventory/adjustments`, `/inventory/transfers`, `/inventory/opening-stock`, `/inventory/history` |
| `/payments/*`, `/account/*`, `/cash-register/*` | `/payments`, `/payments/accounts`, `/payments/cash-register` |
| `/manufacturing/recipe*`, `/manufacturing/production*`, `/manufacturing/report`, `/manufacturing/settings` | `/manufacturing/recipes*`, `/manufacturing/productions*`, `/manufacturing/report`, `/settings/manufacturing` |
| `/restaurant/kitchen`, `/restaurant/orders`, `/restaurant/tables`, `/restaurant/modifiers`, `/printers` | `/kds/[station]`, `/kitchen/orders`, `/settings/kitchen` (stations, tables, modifiers, printers, agents) |
| `/reports/*` | `/reports/*` (see modules/reports.md) |
| `/business/settings`, `/business-location`, `/tax-rates`, `/invoice-schemes`, `/invoice-layouts`, `/users`, `/roles` | `/settings/*` |

## Quikpair → NextPOS (ideas only, no data migration)
| Quikpair | NextPOS |
|---|---|
| Lanes (`/api/lanes*`, `lane_id` on sales) | `lanes`, `lane_stops`, `trips`, `trip_stops`; `documents.lane_id/trip_id` |
| Customer/supplier statement WhatsApp share, public statement UUID links, temp PDF share | `share_links`, `share_logs`, `/s/[token]`, `renderPdfForShare` |
| Company settings → Message templates | `message_templates` (Liquid) — all in modules/contacts.md §Sharing |

## Migration script outline (`scripts/migrate-from-ultimatepos.ts`)
1. Read MySQL via `mysql2`; write Postgres via Drizzle in dependency order: businesses → locations → users/roles → taxes/units/brands/categories/customer_groups → contacts → attribute sets → products/variations → price groups/prices → documents (+lines) chronologically → stock layers from purchase lines → allocations → payments/allocations → number_sequences (set `next_number` = max+1) → recompute `stock_levels` and `documents.paid_total`.
2. Keep an `id_map` table `(entity, old_id, new_id)` for idempotent re-runs.
3. Validate: per location, `Σ stock_levels` = reference `variation_location_details`; per contact, derived due = reference ledger due; per document, totals equal.
