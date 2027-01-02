# Module — Manufacturing (Production)

Reference: `Modules/Manufacturing` — `RecipeController`, `ProductionController`, `ManufacturingUtil`, tables `mfg_recipes`, `mfg_recipe_ingredients`, `mfg_ingredient_groups`, transaction types `production_purchase` / `production_sell`, `business.manufacturing_settings` (`ref_no_prefix`, `disable_editing_ingredient_qty`, `enable_updating_product_price`).

## Purpose
Turn raw materials (ingredients) into finished products. A **recipe / bill of materials (BOM)** says what goes into one batch; a **production order** consumes the ingredients from stock and adds finished goods to stock at a computed cost. Works for food (coconut oil, snacks), packaging/repacking (bulk → retail packs), assembly (kits), etc.

## Concepts
| Term | Meaning |
|---|---|
| **Recipe (BOM)** | A named batch definition: ingredients + quantities (+ waste %), grouped optionally (e.g. "Base", "Packing"), **one or more outputs** (primary product + by-products) with batch quantities, extra production cost (labour/power/packing), instructions. Reference allowed one output per variation; we allow many outputs per recipe and many recipes per product (e.g. "Copra → oil, 100 kg batch" and "Copra → oil, 500 kg batch"). |
| **Output / by-product** | Each output line: variation, batch quantity, unit, **cost share %** (how much of the batch cost it absorbs), `is_primary`. Example: 100 kg copra → **60 L coconut oil (85 %)** + **35 kg oil cake (15 %)**. Cost shares must total 100 %. |
| **Ingredient** | Any variation with `manage_stock = true` (raw material products are usually `not_for_selling = true`). Quantity in base unit or a sub-unit. |
| **Ingredient group** | Named section inside a recipe, purely for display/instructions (reference `mfg_ingredient_groups`). |
| **Production order** | A run of a recipe: planned quantity, actual ingredient quantities (pre-filled from recipe, editable unless setting disables), wasted units, production cost, lot/expiry of the output, location, date, status. |
| **Unit cost of an output** | (batch cost × output cost share %) ÷ (that output's good qty). Batch cost = Σ FIFO ingredient cost + production cost. Ingredient cost = actual FIFO allocation (reference uses static `dpp_inc_tax`). |

## Recipe ↔ product relationships (many-to-many, both directions)

| Relationship | Supported | How |
|---|---|---|
| **One product, many recipes** | Yes | e.g. "Coconut oil — 100 kg batch", "Coconut oil — 500 kg batch (expeller)", "Coconut oil — from dried copra vs fresh". `recipe_outputs` has no uniqueness on `variation_id`, only on `(recipe_id, variation_id)`. One of them can be marked **default for that variation** (`is_default_for_variation`) so the production screen pre-selects it; the operator can pick any other. |
| **One recipe, many products** | Yes | Multi-output (§ above): oil + oil cake from one batch. |
| **One ingredient, many recipes** | Yes | `recipe_ingredients` rows simply reference the variation; copra can be in 5 recipes. "Where used" tab on the product page lists recipes that consume it. |
| **A product that is both an output and an ingredient** (intermediate / semi-finished) | Yes | Recipe A: coconut → copra + husk. Recipe B: copra → oil + cake. Copra is output of A and ingredient of B. Each is produced by its own production order; stock flows through `stock_levels` in between. **Cycle protection**: saving a recipe runs a graph check (recursive CTE over recipe_outputs → recipe_ingredients) and rejects a recipe whose ingredient is, directly or indirectly, one of its own outputs. |
| **Nested production ("make sub-assemblies first")** | v2 | Auto-creating Recipe A's production when Recipe B is short of copra. In v1 the shortage check just tells you "copra short by 40 kg — produce or purchase". |
| **Recipe versioning** | v1 (light) | Editing a recipe changes future productions only; every production stores `meta.recipe_snapshot`, so old batches keep their ingredient list/costs. |

**Production without a recipe (ad-hoc)** — v1: the production form works with the recipe field empty; the operator adds inputs and outputs directly (one-off repacking, cutting a carcass, trial batches). Same stock/cost engine; `documents.meta.recipe_id` is null and the list shows "ad-hoc". Cost split between several ad-hoc outputs defaults to **by selling value** (each output's good qty × `sell_price_inc`; nothing priced → by qty; nothing at all → evenly; an unpriced by-product next to priced ones gets 0 %), worked out on save (`costSplit: "sale_value"`, meta `cost_allocation = by_sale_value`). The form can switch to typed shares (single output = 100 %).

**Make stock on the Simple POS** (counter-production.ts, mock-up docs/mockups/simple-make-stock.html): MORE › Make stock, for `manufacturing.production.create` with the module on. Pick an active recipe (never made or edited there) and type what went in (the first ingredient; the batch multiplier follows), weigh each output — or no recipe: list what went in and what came out. Weights only, no cost and no production cost. Recipe shares are read on the server; no recipe → by selling value. Final when the person has `production.finalise`, else a draft for the owner.

Selecting a recipe on a production order: search by **recipe name** or by **output product** (shows all recipes producing it, default first) or by **ingredient** ("what can I make with this?").

## Cost formula (reference `getRecipeTotal` / `getProductionCost`)
```
ingredients_cost = Σ (qty_i × multiplier_i × cost_i)            -- cost_i: FIFO cost at consumption (recipe preview uses variation.purchase_price_inc)
production_cost  = type = fixed      → extra_cost
                   type = percentage → ingredients_cost × extra_cost / 100
                   type = per_unit   → extra_cost × primary_output_qty
batch_cost       = ingredients_cost + production_cost
for each output o:
  good_qty_o     = actual_qty_o − wasted_units_o
  cost_o         = batch_cost × cost_share_o / 100
  unit_cost_o    = cost_o / good_qty_o
```
Cost-share methods (recipe setting `cost_allocation`): **`manual_percent`** (default; you type 85/15), **`by_sale_value`** (shares computed from each output's `sell_price × qty` — auto-updates when prices change), **`primary_only`** (by-products enter stock at zero cost; all cost on the primary — some businesses prefer this for oil cake). Shares are recalculated on each production from the recipe's method and stored on the document.

Worked example — coconut oil:
```
Ingredients: copra 100 kg × ₹95 (FIFO) = 9,500 ; production cost fixed ₹800 → batch_cost 10,300
Outputs (manual 85/15): oil 60 L (share 85 %) → cost 8,755 → ₹145.92 / L
                        oil cake 35 kg (share 15 %) → cost 1,545 → ₹44.14 / kg
If actual oil yield was 58 L with 1 L wasted: good 57 L → ₹153.60 / L (share unchanged)
```
Ingredient waste %: the qty consumed from stock = recipe qty × (1 + waste%/100) (reference stores `mfg_waste_percent` on the sell line; consumption uses entered qty — we make it explicit: show "net" and "gross incl. waste" columns).

## How to prepare (2027-01-02)
- A recipe's `instructions` are optional free text, up to 5,000 letters: *How to prepare* on the recipe, and on the product's Recipe page (`saveRecipeInstructions`, permission `manufacturing.recipe.update`).
- They print under the item on the kitchen slip when **both** say so: Settings › POS settings › *Print the preparation instructions* (`pos.orders.kotInstructions`, off until switched on) and the recipe's own *Print on the kitchen slip* (`recipes.print_instructions`, on by default). Kitchen printer and counter slip alike; never on a cancel slip.
- An item made by several recipes uses its default one, then the one it is the main product of, then the oldest (`services/recipe-instructions.ts`).

## Made when sold (`services/make-when-sold.ts`, 2027-01-02)
For a kitchen that cooks to order: selling a dish takes its ingredients out of stock, with no batch to enter.
- **Two switches, both needed.** Settings › Business › Manufacturing › *Take the ingredients out when a recipe item is sold* (`settings.manufacturing.make_when_sold`, **off until switched on**), and the recipe's own *Take the ingredients out when it is sold* (`recipes.make_when_sold`, on). Off by default because a shop that enters its batches after selling would count the ingredients twice.
- **Only what is missing is made.** Stock on hand is sold first. For the rest, a production of exactly that quantity is posted in the bill's transaction, before the bill takes its stock: ingredients out at their batch cost (with waste), the recipe's production cost in proportion, by-products in. So the sale carries the real cost and every profit report is right.
- It is a normal production with its own number, filed under the bill (`parent_id`, `meta.madeForSale`). Manufacturing › Productions lists them under *Made when sold*.
- Which recipe: the product's default one. Only its **primary output** is made this way; selling a by-product cooks nothing. Items with serial numbers, and lines sold from a picked batch, are left out.
- A product cut from a made one (a half plate) makes the part it takes. An ingredient with such a recipe of its own (a gravy) is made first.
- **Ingredient short:** follows *Allow negative stock billing*. On: it goes below zero and the bill warns. Off: the bill is refused, naming the dish and the ingredient. An ingredient never bought costs the purchase price on its product.
- **Cancel or edit the bill:** what was made for it is undone and the ingredients go back (an edit makes again what the new lines need). If something else has used that batch since, for example its by-product was sold, it stays and the dishes the bill gave back stay in stock. Merging bills moves it to the merged bill. It can't be cancelled by itself while the bill stands.
- **Return:** the dish goes back into stock like any returned item, and the next sale uses it. The ingredients don't come back; write the dish off as waste if it is thrown away.

## Profit of a recipe (`services/recipe-profit.ts`)
- **Estimate, at today's costs:** a material costs the average of its stock now, else the last stock that came in, else its purchase price; a cut item costs factor × the product it takes stock from. Materials with waste + production cost = the batch, split over the outputs by cost share. Profit = selling price without tax − that.
- **One sale** (product page and Recipe page): price without tax − the cost of the stock it takes. Nothing of a made product in stock: the recipe's cost. No cost known is said, never shown as 100 % profit.
- **What was really earned:** FIFO cost of each batch (Production panel, *Production profit*, *Profit by item*). Products that take their stock from a made product count at what they were really sold for: price ÷ the stock one of them takes (`lineStockUnits` in `lib/reports/sql.ts`), after the bill's discount.
- A made product sold before any batch is recorded leaves at no cost (or its last batch's) until a batch comes in. Selling does not use up the ingredients by itself; the Recipe page says how many were sold unmade.

## Screens
- **Product › Recipe** (`/products/<id>/recipe`): cost, profit, what goes in, what comes out, How to prepare; the recipe is edited or added there and comes back to the product.
- **/manufacturing/recipes** — table: Recipe name · Outputs (primary + by-products) · Ingredients count · Ingredients cost · Production cost · Batch cost · Unit cost per output · Margin % · Default flag. Filters: by output product, by ingredient. Actions: View, Edit, Duplicate (fast way to create the 500 kg variant of a 100 kg recipe), Set as default, Delete, "Update product cost price from recipe" (bulk; reference `update-product-prices`).
- **Product page → Recipes tab**: "Produced by" (recipes where it is an output) and "Used in" (recipes where it is an ingredient).
- **/manufacturing/recipes/new** — recipe name · **Outputs table** (variation, batch qty, unit, cost share %, primary tick; "+ add by-product"; shares must sum to 100 or choose by-sale-value/primary-only) · Ingredient lines grid (product search restricted to stock-managed items; qty; unit; waste %; current stock at location; unit cost; line cost; drag to reorder; group header rows with name + description) · Production cost (type + value) · Waste % on output · Instructions (rich text) · Live totals panel: ingredients cost, production cost, batch cost, unit cost, vs current selling price → margin.
- **/manufacturing/productions** — table: Date · Ref no · Product · Location · Planned qty · Wasted · Good qty · Unit cost · Total cost · Status (draft / in-progress / finalised / cancelled) · Added by. Filters: product, location, status, date. Summary cards: total produced value, total sold from production (reference report).
- **/manufacturing/productions/new** — Ref no (auto from sequence, prefix setting) · Date · Location · Recipe (search by name or by output product) · **Batch multiplier** (e.g. 2 × the 100 kg recipe) or primary output quantity → ingredient table auto-scaled, each line showing available stock (red if short), editable qty (permission/setting), waste % · **Outputs table**: expected qty (scaled), **actual qty** (editable — yields vary), wasted units, cost share %, lot no., expiry per output · Production cost (pre-filled from recipe, editable) · Notes/attachment · Buttons: **Save as draft** (no stock effect) / **Finalise** (stock moves) / Finalise & print batch sheet. Yield % (actual ÷ expected) shown per output and stored for the variance report.
- **/manufacturing/productions/[id]** — details, ingredient consumption with FIFO cost, output layer, print production sheet (instructions + quantities for the floor), Activity tab. Edit allowed while draft; finalised edit reverses and re-applies (same as sales).
- **/manufacturing/report** — per product/date: produced qty & cost, sold qty & value from produced stock, remaining, gross profit of manufactured items; ingredient consumption report (which raw materials used, how much, cost) — new.
- **Settings → Manufacturing** — ref no prefix / sequence, lock ingredient qty editing, auto-update finished product purchase price on finalise, default production cost type, allow producing without enough stock (blocked by default).

## Production order print
**Print production order** on a production (`/print/production/[id]`), and **Print production orders** on an approved plan (`/print/plan/[id]?as=orders`, one page per step, deepest first). The layout follows the paper order feed mills use (`components/manufacturing/ProductionOrderSheet.tsx`, data from `services/production-order.ts`):
- Details: recipe (and when it was created), order / batch no., product, starting date, planned production date, quantity, and Production completed (date, produced, wasted, required).
- Product strip: product ID (SKU), name, pack size and number of packs when the product has a second unit that is a pack of its base unit (Bag = 30 kg), mixing size (Σ materials when they share one unit), mixing number (batch multiplier), location.
- Raw materials: Sr no., item code (SKU), name, then the columns the sheet knows. A plan step or draft has planned qty, cost per unit and total, a blank "Total qty used" column and spare blank rows to write in. A finalised production made without a plan has the qty used, its FIFO cost per unit and total. A finalised production from a plan has planned and actual side by side, with the difference.
- Totals: raw materials, labour and production cost, total cost, cost per unit, cost per pack, selling price (needs `report.profit_loss`) and margin. Costs need `manufacturing.recipe.view_cost`; without it the sheet has a line to write the labour in instead.
- By (who made it), For (the customers whose sales orders the plan step is for, "+ stock" when part goes to stock), Approval.
- Arabic headings under the English ones when the company prints bilingual (Settings › Print templates), as in the sample; the company's header and logo come from its print settings.
- Planned costs: the plan's estimate. For a draft with no plan: today's stock cost at the location. Actual: what the finalised production booked.

## Stock effects (on finalise, one DB transaction)
1. For each ingredient line: `stock_movements` type `production_out` (−gross qty in base unit) + FIFO allocation → captures real cost.
2. Batch cost = Σ allocation costs + production cost. When the production cost is recorded as an expense ("it is entered nowhere else"), that expense is marked `capitalised = true`: the cost sits in the output's stock value and reaches the P&L as cost of goods when sold, so the FIFO P&L does not count it again as an expense (review H9).
3. For **each output line** (`is_output = true`): `stock_movements` type `production_in` (+good qty), new `stock_layers` row with `unit_cost = batch_cost × share / good_qty`, its own lot/expiry. Σ output layer values = batch cost (rounding difference goes to the primary output).
4. Wasted units per output: recorded on the output line (`wasted_qty`) — not added to stock; cost absorbed by that output's good units. Option v1.5: post waste as `adjustment_out` for waste reporting.
5. If setting on: update `variations.purchase_price_exc/inc` of **each** output to its new unit cost.
6. Cancel/edit: reverse both sides.

**Recipes also drive the kitchen "Add to stock" list**: when a processed kitchen order is cancelled, the cashier picks which product to add from the outputs of recipes that use the ordered item as an ingredient (kitchen-orders.md §4d). A one-recipe set-up like "Chicken (raw) → curry cut / breast / skinless / liver / bones" is enough.

**Production for order (make-to-order)**: a sales-order line short of stock can create a linked production order (qty = shortage, due = delivery time − lead time); on finalise the output is reserved for that order and the order line becomes ready; several orders can share one batch. Details in sales-orders.md §Production for order.

Production of a **combo/kit** product can reuse this module (recipe = kit contents, single output, no production cost) — "Assemble kits". **Disassembly** (e.g. buy whole coconut, split into copra + husk + water) is just a recipe with one ingredient and several outputs — no special feature needed.

## Data model (added to 03-database-schema.md)
```sql
create table recipes (                                   -- mfg_recipes (multi-output)
  id bigint generated always as identity primary key,
  business_id bigint not null references businesses(id),
  name text not null,                                    -- 'Copra → coconut oil (100 kg batch)'
  cost_allocation text not null default 'manual_percent',-- manual_percent | by_sale_value | primary_only
  production_cost_type text not null default 'fixed',    -- fixed | percentage | per_unit
  production_cost numeric(18,4) not null default 0,      -- extra_cost
  ingredients_cost numeric(18,4) not null default 0,     -- cached preview
  batch_cost numeric(18,4) not null default 0,           -- final_price
  instructions text,
  is_active boolean not null default true,
  created_by bigint references users(id),
  created_at timestamptz not null default now(), updated_at timestamptz, deleted_at timestamptz
);
create unique index recipes_name_uq on recipes (business_id, name) where deleted_at is null;

create table recipe_outputs (                            -- NEW: primary product + by-products
  id bigint generated always as identity primary key,
  recipe_id bigint not null references recipes(id) on delete cascade,
  product_id bigint not null references products(id),
  variation_id bigint not null references variations(id),
  quantity numeric(18,4) not null,                       -- batch output qty
  unit_id bigint references units(id), unit_multiplier numeric(18,4) not null default 1,
  cost_share_percent numeric(7,4) not null default 100,  -- used when cost_allocation = manual_percent
  is_primary boolean not null default false,
  is_default_for_variation boolean not null default false,   -- pre-selected recipe when producing this product
  sort_order int not null default 0,
  unique (recipe_id, variation_id)
);
create unique index recipe_outputs_primary_uq on recipe_outputs (recipe_id) where is_primary;
create unique index recipe_outputs_default_uq on recipe_outputs (variation_id) where is_default_for_variation;
-- service-layer rule: Σ cost_share_percent = 100 when cost_allocation = 'manual_percent'
create index recipe_outputs_variation_idx on recipe_outputs (variation_id);   -- 'which recipes make this product'
create index recipe_ingredients_variation_idx on recipe_ingredients (variation_id); -- 'where used'

-- cycle check (run in the recipe save transaction): does any ingredient of :recipe_id derive from its outputs?
-- with recursive chain(variation_id) as (
--   select variation_id from recipe_outputs where recipe_id = :recipe_id
--   union
--   select ri.variation_id from chain c
--     join recipe_outputs ro on ro.variation_id = c.variation_id
--     join recipe_ingredients ri on ri.recipe_id = ro.recipe_id
-- ) select 1 from chain where variation_id in (select variation_id from recipe_ingredients where recipe_id = :recipe_id);
create table recipe_ingredient_groups (                  -- mfg_ingredient_groups (now per recipe, ordered)
  id bigint generated always as identity primary key,
  recipe_id bigint not null references recipes(id) on delete cascade,
  name text not null, description text, sort_order int not null default 0
);
create table recipe_ingredients (                        -- mfg_recipe_ingredients
  id bigint generated always as identity primary key,
  recipe_id bigint not null references recipes(id) on delete cascade,
  group_id bigint references recipe_ingredient_groups(id) on delete set null,
  variation_id bigint not null references variations(id),
  quantity numeric(18,4) not null,
  unit_id bigint references units(id), unit_multiplier numeric(18,4) not null default 1,
  waste_percent numeric(7,4) not null default 0,
  sort_order int not null default 0
);
-- Production orders reuse `documents` (type = 'production') + `document_lines`:
--   header: doc_no, location, doc_date, status draft|final|cancelled, grand_total = batch cost,
--           meta: {recipe_id, batch_multiplier, production_cost, production_cost_type, cost_allocation, recipe_snapshot}
--   output lines (is_output = true), one per recipe_output: variation, expected_qty, quantity = actual good qty,
--           wasted_qty, cost_share_percent, unit_price_exc = unit cost, line_total = allocated cost, lot_number, expiry_date
--   ingredient lines (is_output = false): variation, gross qty, unit cost from FIFO, recipe_group_id, waste_percent
alter table document_lines add column is_output boolean not null default false;
alter table document_lines add column expected_qty numeric(18,4);           -- outputs: planned yield
alter table document_lines add column wasted_qty numeric(18,4) not null default 0;
alter table document_lines add column cost_share_percent numeric(7,4);      -- outputs: share used for this batch
alter table document_lines add column recipe_group_id bigint references recipe_ingredient_groups(id);
alter type doc_type add value 'production';
alter type stock_move_type add value 'production_in';
alter type stock_move_type add value 'production_out';
```
(Reference used two transactions — `production_purchase` + `production_sell` linked by `mfg_parent_production_purchase_id`; we use one document with an output line and ingredient lines. Simpler, and the ledger/report joins are trivial.)

## Permissions
`manufacturing.recipe.view|create|update|delete`, `manufacturing.production.view|create|update|finalise|delete`, `manufacturing.report`, `manufacturing.settings`, `manufacturing.edit_ingredient_qty`.

## Reports added to modules/reports.md
- **Production report**: per output product (oil and oil cake separately), batches, produced qty, allocated cost, avg unit cost, sold qty/value, remaining stock, profit.
- **Yield report**: expected vs actual qty per output per batch (e.g. oil yield % from copra), trend over time.
- **Ingredient consumption**: raw material, qty consumed, cost, by period/product.
- **Production variance**: recipe standard qty vs actual used per batch (waste analysis) — new.

## Suggested improvements over reference
1. Cost from **actual FIFO consumption**, not the static `dpp_inc_tax` → true batch cost.
1b. **Multi-output recipes in v1** (coconut oil + oil cake) with cost allocation by manual %, by sale value, or primary-only; actual yields per output; yield report.
2. **Stock check before finalising** with a clear "short by X" list, and one-click "Create purchase order for shortages".
4. **Multi-level BOM**: an ingredient can itself have a recipe → "produce sub-assemblies first" prompt — v2.
5. **Production planning**: optional module `mfg_planning` (needs Manufacturing) — plans from typed targets, sales orders, low stock or sales; works out raw materials through every recipe level, nets stock / other plans / purchase orders, and makes draft POs and productions. Spec: [production-planning.md](production-planning.md). A day-by-day planning board is v2.
6. Printable **batch sheet** with instructions, lot number, and QR for traceability (lot → which ingredients' lots were used, via `stock_layer_allocations`).
6. Recipe **versioning** (keep old costs on old productions) — store recipe snapshot in `documents.meta.recipe_snapshot`.
