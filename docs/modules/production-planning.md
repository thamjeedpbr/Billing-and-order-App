# Module — Production planning (v1)

Status: **spec, not built** (2026-12-05). Mock-up: `docs/mockups/production-planning.html`. Builds on [manufacturing.md](manufacturing.md) (recipes, productions) and [sales-orders.md](sales-orders.md) §Production for order.

## Purpose
Answer "what do I need to make this?" before anything is made. The owner says *what* and *how much* ("100 kg coconut oil by Friday"), the plan uses the recipes to work out every raw material needed, checks it against stock, and turns the gaps into draft purchase orders and draft productions in the right order. Nothing in a plan moves stock or money; only the productions and purchases it creates do, through the existing services.

## Switching it on
- Optional module **`mfg_planning`** — "Production planning" · "Plan what to make, work out raw materials, buy and make the shortages".
- `MODULE_REGISTRY` entry with **`requires: ["manufacturing"]`** (same pattern as `lane_reports` → `lanes`). Settings › Modules shows it greyed with "Needs Manufacturing" while Manufacturing is off; switching Manufacturing off switches planning off with it (its permissions vanish because they are gated by the module key).
- Plan check: available on any plan that has Manufacturing (docs/19). Super admin › Plans lists it under Manufacturing.

## Words on screen
Plan · What to make · Materials needed · In stock · Held by other plans · On order · Short · Buy · Make · Approve · Start · Done. Never "MRP", "BOM explosion", "netting" in the UI (they appear in this doc only).

## Concepts
| Term | Meaning |
|---|---|
| **Plan** | A numbered record (`PLN-26-0001`): location, due date, status, notes. Holds one or more **targets**. |
| **Target** (what to make) | A finished or semi-finished product + qty + recipe (default recipe pre-filled, can be changed) + optional due date per line + where it came from (by hand / sales order / low stock / forecast). |
| **Step** | One production the plan needs, worked out from the targets: recipe, batch multiplier, outputs expected. A target whose recipe needs a semi-finished item that is short adds a **sub-step** before it ("Make 160 kg copra first"). |
| **Material** | A raw material (no recipe, or recipe not used) with: needed · in stock · held by other plans · on order · **short**. |
| **Hold** | While a plan is *Approved* or *In production*, the raw materials it still needs are counted as **held** for it. Other plans see them as "Held by other plans". A hold is a soft count, not a stock reservation — the POS and productions can still use the stock. |

## The calculation (one pure function, unit-tested)
`planRequirements(targets, recipes, stock, holds, onOrder) → { steps, materials }` in `src/lib/services/planning-calc.ts`, `decimal.js` only.

1. **Batches per target.** Multiplier = target qty ÷ recipe primary-output batch qty. Rounding setting per plan: *exact* (default, 1.6 batches) or *whole batches* (round up to 2; the extra output is shown as "spare").
2. **Gross needs.** For every recipe ingredient: `recipe qty × unit multiplier × (1 + waste%/100) × batch multiplier`, converted to the base unit. Same formula the production form uses, so a plan and the production it creates agree.
3. **Go down the levels.** If an ingredient is a product with a **default recipe** and the plan setting *Make semi-finished items* is on (default on), compare its need with its free stock (step 4); the **shortfall** becomes a sub-step with its own recipe, and that recipe's ingredients are added to the needs. Repeat until only raw materials are left. The existing recipe cycle check guarantees this ends; a depth cap of 10 guards anyway. A semi-finished item with enough stock is used from stock and not expanded.
4. **Free stock per material** (at the plan's location):
   `free = on hand − held by other plans`, where *on hand* = `stock_levels.qty_on_hand` (minus `qty_reserved` for sales orders) and *held by other plans* = Σ remaining needs of other Approved / In-production plans at that location.
   `short = max(0, needed − free − on order)`, where *on order* = open purchase-order lines (`purchase_order`, not received) due on or before the plan's due date.
5. **By-products** of steps (oil cake) are listed as "Also made" — never counted against needs in v1.
6. **Cost preview** (`manufacturing.recipe.view_cost` only): needs × current FIFO cost (last cost for items with no stock) + recipe production cost → estimated cost per target and per unit. Hidden server-side without the key, like recipe costs.

The calculation runs live on the plan screen (draft) and again on Approve; Approve stores a **snapshot** of steps and materials on the plan so later recipe edits don't silently change an approved plan. "Refresh numbers" recomputes from current recipes and stock (asks first if the plan is approved).

## Where targets come from
| Source | How |
|---|---|
| **By hand** | Product + qty (+ due). Search by product, or by recipe name. |
| **Reverse: "What can I make?"** | Pick a raw material and qty ("100 kg copra") → for each active recipe that uses it: how much of each output that qty allows, limited by the other ingredients in stock (the limiting one is named). "Add to plan" adds the chosen one as a target. |
| **Sales orders** | "Add from sales orders": open sales-order lines for products that have a recipe and are short (`ordered − delivered − available > 0`), grouped by product with the order numbers and delivery dates. Ticked lines become targets linked to those lines (`plan_target_links`). This is the planning end of sales-orders.md §Production for order; when the plan's production is finalised the linked lines follow that section's rules. |
| **Low stock** | "Add low-stock items": products with a recipe whose stock is below `reorder_level` (location row first, then product); qty = `reorder_quantity` or up to reorder level. |
| **Forecast** | "Add from sales": products with a recipe; qty = average daily sales over the last N days (default 28) × days to cover (default 7) − free stock. Shown with the numbers used, editable. |

## Statuses
`draft → approved → in_production → done`, and `cancelled` from any status before done.

| Status | What it means / allows |
|---|---|
| **Draft** | Editable; numbers live; holds nothing. |
| **Approved** | Targets locked (unlock = back to draft, needs `mfg_planning.approve`); snapshot stored; materials **held**; Buy and Make buttons active. |
| **In production** | Set automatically when the first linked production is finalised. Holds shrink as productions consume materials. |
| **Done** | Set automatically when every target's made qty ≥ planned qty, or by hand ("Close plan" — the rest is dropped, holds released). |
| **Cancelled** | Holds released. Draft productions and draft purchase orders it created are listed with "Cancel these too?" (ticked by default for drafts; finalised ones are never touched). |

## Turning the plan into work
**Buy shortages** → one **draft purchase order per supplier**. Supplier = the supplier on the material's last purchase (any location); materials never bought go into one PO with no supplier, for the buyer to choose. Qty = short, rounded up to the product's `reorder_quantity` multiple if the setting *Round to order qty* is on. Expected date = plan due date − 1 day. The POs link back to the plan (`plan_links`) and show "From plan PLN-…". Needs `purchase.create` as well as `mfg_planning.convert`.

**Make** → **draft productions**, one per step, sub-steps first, each with the recipe, batch multiplier and location from the plan, `meta.plan_id`, `meta.plan_step`. The production list and form show "Plan PLN-… · step 2 of 3". Drafts are ordinary productions: the operator still weighs actual quantities and finalises with `manufacturing.production.finalise`. Make creates only steps not already made into a production; running it twice adds nothing.

Optionally **Make for one target** (button on a target row) when the materials for that one are ready.

## Following the plan
- Each target row: planned · made (Σ good qty of the primary output of finalised linked productions) · left · progress bar · linked productions (refs, status).
- Each material row after approval: still needed (= held: needs of steps not finalised yet) · free stock · on order (including the plan's own POs) · short. The Steps tab shows used vs recipe per finalised step (from its `production_out` lines).
- "Ready to make" badge on a step when its materials are all in free stock.
- Plans list warns in red when due date has passed and status is not Done.

## Plan vs real life
A production made from a plan stays connected to it (`production_plan_links`, kind `production`, with the step key). The plan never changes after approval; **real life is entered in the production**, which stays an ordinary draft until finalised:
- **Edit** the draft: material really used (more, less, an extra material, one left out), expected vs actual output and **wasted** output, the **production cost** (labour, power, other charges) and whether that cost is already an expense elsewhere or is added now. The form shows a "From plan PLN-…" banner, the planned qty beside each material (with + / − as you type) and the planned production cost under the cost box.
- **Production page**: "Plan vs actual" for its step — made, wasted output, the plan's material waste allowance, raw materials, production cost, batch cost and cost per unit: planned · actual · difference; then every material planned · of which waste · used · difference, with costs. Several productions for one step are added together. The Details box links the plan.
- **Plan page**: "Plan vs actual — what really happened", the same table for every step with a finalised production.
- Made less than planned: the plan stays In production for the rest; make it (Make again) or Close the plan.
- Planned figures come from the snapshot taken at approval: material qty with the recipe's waste %, the material's estimated cost (bought: est. cost ÷ need; semi-finished: what its own step makes it for), the recipe's production cost. Actual = the finalised productions' lines (FIFO cost of each material, grand total − materials = production cost, output line cost ÷ good qty = cost per unit). `services/plan-variance.ts`, `components/manufacturing/planning/StepVariance.tsx`; costs need `manufacturing.recipe.view_cost`.

**P&L stays in step.** A production only moves value between stock items, plus its production cost. With periodic stock (gl.ts), that cost raises stock value and so shows as profit until the money is recorded as an expense. That is why the production form asks whether the cost is already an expense ("Yes, it is" = salary or power entered elsewhere; "No, add it now" = an unpaid Production cost expense saved with the batch). Done that way, once the goods are sold the P&L net change = sales − materials − production cost = the profit in **Production profit** and on the product page (`tests/plan-variance-pnl.test.ts`, `tests/production-pnl.test.ts`).

## Screens (desktop; conventions in CLAUDE.md, ui-refresh rules)
- **Manufacturing › Plans** `/manufacturing/plans` — `PageHeader` + `Toolbar` + infinite grid: Plan no · Date · Due · Location · What to make (first target + "+2") · Progress · Short (count, red if > 0) · Status. Tabs: Open (draft/approved/in production) · Done · Cancelled · All. Filters in the URL: product, location, due range. F2 new.
- **New / edit plan** `/manufacturing/plans/new`, `/[id]/edit` — `EditorLayout`. Main: **What to make** grid (product · recipe · qty · unit · due · source chip) with "+ Add", "From sales orders", "Low stock", "From sales", "What can I make?". Below, live: **Materials needed** table and **Steps** list (sub-steps indented). Side panel: location, due date, whole batches toggle, make semi-finished toggle, notes, cost preview. Footer: Save draft (Ctrl+S) · Approve.
- **Plan page** `/manufacturing/plans/[id]` — `RecordHeader` (number, status pill, due, location; actions: Buy shortages · Make · Print · Refresh numbers · Cancel). Tabs: **Overview** (targets with progress, materials with short in red), **Steps** (productions created, sub-steps first), **Purchases** (POs created, received or not), **Activity**.
- **Print** `/print/doc/plan/<id>` — floor sheet: targets, steps in order, materials to pick per step with location stock. A built-in template in `components/print/templates` (follow docs/34 and record it there).
- **What can I make?** — `Modal` on the plan editor and on the Recipes list toolbar.
- **Product page › Recipes tab** gets "In open plans: 2 (needs 140 kg)" for raw materials.
- POS/tablet: nothing in v1.

## Data model (new migration)
```sql
create table production_plans (
  id bigint generated always as identity primary key,
  business_id bigint not null references businesses(id),
  location_id bigint not null references locations(id),
  plan_no text not null,                                   -- nextNumber(docType 'production_plan'), prefix PLN-
  plan_date date not null, due_date date,
  status text not null default 'draft',                    -- draft | approved | in_production | done | cancelled
  whole_batches boolean not null default false,
  make_semi_finished boolean not null default true,
  notes text,
  snapshot jsonb,                                          -- steps + materials at approval (planning-calc output)
  approved_by bigint references users(id), approved_at timestamptz,
  created_by bigint references users(id),
  created_at timestamptz not null default now(), updated_at timestamptz, deleted_at timestamptz
);
create unique index production_plans_no_uq on production_plans (business_id, plan_no);
create index production_plans_open_idx on production_plans (business_id, location_id) where status in ('approved','in_production');

create table production_plan_targets (
  id bigint generated always as identity primary key,
  plan_id bigint not null references production_plans(id) on delete cascade,
  business_id bigint not null references businesses(id),
  product_id bigint not null references products(id),
  variation_id bigint not null references variations(id),
  recipe_id bigint references recipes(id),
  quantity numeric(18,4) not null,                         -- base unit
  unit_id bigint references units(id), unit_multiplier numeric(18,4) not null default 1,
  due_date date,
  source text not null default 'manual',                   -- manual | sales_order | low_stock | forecast | what_can_i_make
  sort_order int not null default 0
);

create table production_plan_target_links (                -- target ← sales-order lines it covers
  target_id bigint not null references production_plan_targets(id) on delete cascade,
  document_line_id bigint not null references document_lines(id),
  quantity numeric(18,4) not null,
  primary key (target_id, document_line_id)
);

create table production_plan_links (                       -- documents the plan created
  plan_id bigint not null references production_plans(id) on delete cascade,
  document_id bigint not null references documents(id),
  kind text not null,                                      -- production | purchase_order
  step_key text,                                           -- productions: which step (stable key from planning-calc)
  primary key (plan_id, document_id)
);
create index production_plan_links_doc_idx on production_plan_links (document_id);
```
- Plans are not `documents`: they move no stock or money and have no lines in the ledger sense. Numbering still uses `nextNumber()` with docType `production_plan` (`DEFAULT_SEQUENCES` entry, prefix `PLN-`), inside the save transaction.
- **Holds are computed, not stored**: what an open plan still holds = the snapshot needs of its steps whose production is not finalised yet (a finalised step has taken its materials out of stock, so it holds nothing; a cancelled production puts its step back). No writes to `stock_levels` (CLAUDE.md: stock moves only through stock.ts).
- `documents.meta.plan_id` on productions created by a plan (also in `production_plan_links`, which is what queries use).

## Services and actions
- `src/lib/services/planning-calc.ts` — pure `planRequirements`, `whatCanIMake`. Unit tests (no DB): one level, two levels (coconut → copra → oil), waste %, sub-units, whole batches, stock covering a semi-finished item, holds from other plans, on-order netting, by-products not counted, cycle depth cap.
- `src/lib/services/planning.ts` — `savePlan`, `approvePlan`, `reopenPlan`, `cancelPlan`, `closePlan`, `buyShortages`, `makeSteps`, `refreshPlan`, `listPlans`, `getPlan`, loaders for the sources (sales orders, low stock, forecast). All writes in one transaction; `AppError` for user-facing refusals ("Approve the plan first", "Recipe … is inactive", "No shortages to buy").
- Production finalise / cancel (`manufacturing.ts`) call `syncPlanProgress(tx, planId)` when `meta.plan_id` is set: moves Approved → In production, → Done when all targets are met.
- Actions in `src/app/(app)/manufacturing/plans/actions.ts` via `action()`; list page action in `list-actions.ts`.
- Background: none needed in v1.

## Permissions (prefix = module key, so the module gate covers them)
`mfg_planning.view`, `mfg_planning.create`, `mfg_planning.update`, `mfg_planning.approve`, `mfg_planning.convert` (Buy / Make), `mfg_planning.cancel` (dangerous), `mfg_planning.delete` (dangerous, drafts only), `mfg_planning.report`. Costs on the plan need `manufacturing.recipe.view_cost`. Buy needs `purchase.create` too; Make needs `manufacturing.production.create`. Default roles: Owner/Admin all; Manager all but delete; Production staff view only.

## Settings (Settings › Business › Manufacturing, a "Planning" section shown when the module is on)
Plan number prefix · default "whole batches" · default "make semi-finished items" · forecast days of sales (28) and days to cover (7) · round purchases to order qty (off) · count purchase orders due by the plan date as "on order" (on).

## Reports (group `manufacturing`, in the main Reports page)
Planning (`module: "mfg_planning"`, perm `mfg_planning.report`) — `services/reports/production-costing.ts`:
- **Plan vs actual** (`plan-vs-actual`) — one row per plan target: planned, made, done %, due, estimated (at approval) vs actual cost per unit, status with "late". Show: all / open / late only — this is also the late-plans list.
- **Plan variance — planned vs real** (`plan-variance`) — what the plan said against what really happened. *By step*: planned qty, made, difference, wasted, yield; materials, production cost, batch cost and cost / unit planned vs actual, with the difference. *By material*: each material planned (of which waste allowance) vs used, cost planned vs actual, "not in plan" / "not used". Show: made steps / every step. Plans dated in the period.
- **Materials to buy for plans** (`plan-materials`) — every approved, unfinished plan's remaining needs per raw material and location vs stock and purchase orders; short only or everything.

Production costing (`module: "manufacturing"`) — for every made product, built since planning was added:
- **Production profit** (`production-profit`, perm `report.profit_loss`) — batches made in the period followed to their sales through the FIFO layer each batch received (`stock_layer_allocations`, net of returns): made, cost / unit, sold, sales (exc tax), cost of sold, profit, margin, profit / unit, left in stock. Views: by product / by batch.
- **Cost per unit by batch** (`batch-cost`, perm `report.production`) — every batch: raw materials / unit, production cost / unit, cost / unit and the change against the batch before.
- **Raw materials per product** (`material-cost-breakdown`, perm `report.production`) — per product, how much of each raw material goes into one unit and what it costs.

## Product page › Production
Shown on a product that a recipe makes or that a production has made (`components/products/ProductProductionPanel.tsx`, `services/product-costing.ts`; needs `manufacturing.production.view_all`):
- The recipes that make it (★ = default) and open plans it is in.
- Totals: made, left, average cost / unit, sold, profit, margin, profit / unit.
- **Current batch** on top: every raw material the batch used, the share used per 1 unit, its cost and cost per unit, then raw materials + production cost = cost of the batch and cost per unit; what the batch sold for and its profit.
- **History**: every earlier batch in a table (materials / unit, production / unit, cost / unit with the change against now, sold, profit, margin), and each batch's raw materials under "Raw materials of every batch".
- A batch with several outputs counts only this product's share (its output line_total ÷ the production's grand total). Costs need `manufacturing.recipe.view_cost`; sales and profit also need `report.profit_loss`.

## Business rules
- **Sync (desktop and tablet, docs/18, docs/24):** integer ids differ in each database, so a plan never keeps one database's ids where sync can't translate them. Step keys are global — `t:<target uid>`, `s:<variation uid>` — in the snapshot, in `production_plan_links.step_key` and in a production's `meta.planStep`; the snapshot also stores the uid of every id inside it (`uids`), and `localSnapshot` reads it back in this database's ids. The link tables are scoped through their plan / target (`lib/db/scope.ts`). `tests/sync-planning.test.ts`: approved on the website, made on a PC, done on both.
- Quantities are in each product's base unit, as the production form uses them (a recipe line's unit multiplier is not applied).
- Buy shortages creates purchase orders (status Ordered); when Settings › Business › Purchases requires the supplier's bill no., the dialog asks for one per supplier.
- A plan never changes stock, costs or accounts. Deleting a draft plan leaves nothing behind.
- A product that is cut to order (docs/17 decision 2026-09-18) can't be a target, same rule as recipe outputs.
- Locked books (period lock) don't block plans; they still block finalising productions dated in a locked period.
- Branch access: a user sees plans only for locations they can access; Buy creates POs for the plan's location.
- Multiple outputs: the target is the **primary** output of its recipe; picking a by-product as a target uses a recipe where it is an output and computes batches from its qty (with a warning that the primary output follows).

## Out of v1 (v2 ideas)
Day-by-day planning board (drag steps across days), recipe batch size limits and lead times, machine/line capacity, hard reservation of raw-material batches, auto-transfer requests from other locations, plan templates (weekly repeat).

## Build order
1. Migration + schema + module/permission registration + seed (`pnpm db:seed`).
2. `planning-calc.ts` with tests.
3. Plan editor + list + plan page (draft → approve), sources: by hand and What can I make?
4. Buy shortages, Make steps, production finalise sync, progress.
5. Sources: sales orders, low stock, forecast.
6. Print sheet, reports, settings, docs/17 update.
