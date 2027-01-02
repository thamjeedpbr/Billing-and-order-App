import "server-only";
import { sql } from "drizzle-orm";
import { getDb } from "@/lib/db/client";
import type { Session } from "@/lib/auth/session";
import type { ReportDef, ReportFilters, ReportResult, Row } from "@/lib/reports/types";
import { window, dateWindow, locScope, pick, n2, saleNetPerStockUnit } from "@/lib/reports/sql";
import { getPlan } from "@/lib/services/planning";
import { planVariance } from "@/lib/services/plan-variance";

/**
 * Production costing and planning reports (modules/production-planning.md §Reports).
 *
 * A batch = one output line of a final production. Its cost is the line's `line_total` (raw materials at FIFO +
 * the recipe's production cost, split between outputs by cost share); its raw-material part is Σ input line_total ×
 * (output line_total / production grand_total). What a batch sold for comes from `stock_layer_allocations` on the
 * layer the batch received (stock_layers.source_line_id = the output line), net of returns, priced at the sale
 * line's net price per stock unit (a cut item's factor and the bill's discount counted) — the same revenue the "Profit by item" report uses.
 */

const bidOf = (s: Session) => s.business!.id;
const MAX = 2000;

/** One row per batch (output line) in the window, with its material / production split and what it sold for. */
const BATCHES = (session: Session, f: ReportFilters) => sql`
  with b as (
    select d.id as doc_id, coalesce(d.doc_no, '#' || d.id) as doc_no, d.doc_date, d.location_id, d.meta, dl.id as line_id, dl.product_id, dl.variation_id,
      dl.quantity * dl.unit_multiplier as made, dl.line_total as cost,
      dl.line_total / nullif(d.grand_total, 0) as share
    from document_lines dl join documents d on d.id = dl.document_id
    where d.business_id = ${bidOf(session)} and d.type = 'production' and d.status = 'final' and dl.is_output and dl.quantity > 0
      and ${window(f, "d.doc_date")} and ${locScope(session, f, "d.location_id")}
  )
  select b.*,
    coalesce((select sum(i.line_total) from document_lines i where i.document_id = b.doc_id and not i.is_output), 0) * coalesce(b.share, 1) as material_cost,
    coalesce(s.sold, 0) as sold, coalesce(s.revenue, 0) as revenue, coalesce(s.cogs, 0) as cogs,
    coalesce((select sum(sl.qty_remaining) from stock_layers sl where sl.source_line_id = b.line_id), 0) as remaining
  from b left join lateral (
    select sum(a.quantity - a.qty_returned) as sold,
      sum((a.quantity - a.qty_returned) * ${saleNetPerStockUnit("sdl", "sd")}) as revenue,
      sum((a.quantity - a.qty_returned) * a.unit_cost) as cogs
    from stock_layers sl join stock_layer_allocations a on a.layer_id = sl.id join document_lines sdl on sdl.id = a.document_line_id join documents sd on sd.id = sdl.document_id
    where sl.source_line_id = b.line_id and sd.type = 'sale' and sd.status = 'final'
  ) s on true`;

const pname = sql`p.name || case when v.name = 'DEFAULT' then '' else ' - ' || v.name end`;

// ---------------------------------------------------------------- production profit
async function productionProfit(session: Session, f: ReportFilters): Promise<ReportResult> {
  const db = await getDb();
  const byBatch = f.view === "batch";
  const rows = byBatch ? await db.execute<Row>(sql`
    select x.doc_no as batch, '/manufacturing/productions/' || x.doc_id as _href, x.doc_date as date, ${pname} as name, '/products/' || p.id as _phref,
      x.made, x.cost, x.cost / nullif(x.made, 0) as unit_cost, x.sold, x.revenue, x.cogs, x.revenue - x.cogs as profit,
      case when x.revenue > 0 then (x.revenue - x.cogs) * 100 / x.revenue end as margin,
      case when x.sold > 0 then (x.revenue - x.cogs) / x.sold end as per_unit, x.remaining
    from (${BATCHES(session, f)}) x join products p on p.id = x.product_id join variations v on v.id = x.variation_id
    order by x.doc_date desc, x.doc_id desc limit ${MAX + 1}`)
  : await db.execute<Row>(sql`
    select ${pname} as name, '/products/' || p.id as _href, count(*)::int as batches,
      sum(x.made) as made, sum(x.cost) as cost, sum(x.cost) / nullif(sum(x.made), 0) as unit_cost,
      sum(x.sold) as sold, sum(x.revenue) as revenue, sum(x.cogs) as cogs, sum(x.revenue - x.cogs) as profit,
      case when sum(x.revenue) > 0 then sum(x.revenue - x.cogs) * 100 / sum(x.revenue) end as margin,
      case when sum(x.sold) > 0 then sum(x.revenue - x.cogs) / sum(x.sold) end as per_unit,
      case when sum(x.sold) > 0 then sum(x.revenue) / sum(x.sold) end as avg_price, sum(x.remaining) as remaining
    from (${BATCHES(session, f)}) x join products p on p.id = x.product_id join variations v on v.id = x.variation_id
    group by p.id, p.name, v.id, v.name order by profit desc nulls last limit ${MAX + 1}`);
  const truncated = rows.length > MAX; if (truncated) rows.length = MAX;
  const sum = (k: string) => rows.reduce((a, r) => a + Number(r[k] ?? 0), 0);
  const rev = sum("revenue"), cogs = sum("cogs"), sold = sum("sold"), made = sum("made"), cost = sum("cost");
  return {
    columns: [
      ...(byBatch ? [{ key: "batch", label: "Batch", kind: "mono" as const, href: "_href" }, { key: "date", label: "Made", kind: "datetime" as const }, { key: "name", label: "Product", href: "_phref" }]
        : [{ key: "name", label: "Product", href: "_href" }, { key: "batches", label: "Batches", kind: "int" as const }]),
      { key: "made", label: "Made", kind: "qty" }, { key: "cost", label: "Production cost", kind: "money" }, { key: "unit_cost", label: "Cost / unit", kind: "money", noTotal: true },
      { key: "sold", label: "Sold", kind: "qty" }, ...(byBatch ? [] : [{ key: "avg_price", label: "Avg price", kind: "money" as const, noTotal: true }]),
      { key: "revenue", label: "Sales (exc tax)", kind: "money" }, { key: "cogs", label: "Cost of sold", kind: "money" },
      { key: "profit", label: "Profit", kind: "money" }, { key: "margin", label: "Margin", kind: "pct", noTotal: true }, { key: "per_unit", label: "Profit / unit", kind: "money", noTotal: true },
      { key: "remaining", label: "Left in stock", kind: "qty" },
    ],
    rows, truncated,
    kpis: [
      { label: "Made", value: made.toFixed(3), kind: "qty", hint: `cost ${n2(cost)}` },
      { label: "Sold", value: sold.toFixed(3), kind: "qty", hint: made ? `${((sold / made) * 100).toFixed(0)}% of what was made` : undefined },
      { label: "Sales (exc tax)", value: n2(rev) },
      { label: "Profit", value: n2(rev - cogs), tone: rev - cogs >= 0 ? "green" : "red" },
      { label: "Margin", value: String(rev ? ((rev - cogs) / rev) * 100 : 0), kind: "pct" },
    ],
    note: "Batches made in the period, followed to wherever they were sold (any date): what each unit cost to make — raw materials at FIFO plus the production cost — against what it sold for, net of returns. Units still in stock have no profit yet.",
  };
}

// ---------------------------------------------------------------- cost per unit by batch
async function batchCost(session: Session, f: ReportFilters): Promise<ReportResult> {
  const db = await getDb();
  const rows = await db.execute<Row>(sql`
    select ${pname} as product, '/products/' || p.id as _phref, x.doc_no as batch, '/manufacturing/productions/' || x.doc_id as _href, x.doc_date as date,
      x.meta ->> 'recipeName' as recipe, x.made,
      x.material_cost / nullif(x.made, 0) as material_unit, (x.cost - x.material_cost) / nullif(x.made, 0) as production_unit, x.cost / nullif(x.made, 0) as unit_cost,
      x.cost / nullif(x.made, 0) - lag(x.cost / nullif(x.made, 0)) over (partition by x.variation_id order by x.doc_date, x.doc_id) as change,
      x.material_cost, x.cost - x.material_cost as production_cost, x.cost
    from (${BATCHES(session, f)}) x join products p on p.id = x.product_id join variations v on v.id = x.variation_id
    order by p.name, v.name, x.doc_date desc, x.doc_id desc limit ${MAX + 1}`);
  const truncated = rows.length > MAX; if (truncated) rows.length = MAX;
  const up = rows.filter((r) => Number(r.change) > 0.005).length;
  return {
    columns: [
      { key: "product", label: "Product", href: "_phref", group: true }, { key: "batch", label: "Batch", kind: "mono", href: "_href" }, { key: "date", label: "Made", kind: "datetime" },
      { key: "recipe", label: "Recipe" }, { key: "made", label: "Made", kind: "qty" },
      { key: "material_unit", label: "Materials / unit", kind: "money", noTotal: true }, { key: "production_unit", label: "Production / unit", kind: "money", noTotal: true },
      { key: "unit_cost", label: "Cost / unit", kind: "money", noTotal: true }, { key: "change", label: "vs previous batch", kind: "money", noTotal: true },
      { key: "material_cost", label: "Materials", kind: "money" }, { key: "production_cost", label: "Production cost", kind: "money" }, { key: "cost", label: "Batch cost", kind: "money" },
    ],
    rows, truncated,
    kpis: [
      { label: "Batches", value: String(rows.length), kind: "int" },
      { label: "Materials", value: n2(rows.reduce((a, r) => a + Number(r.material_cost), 0)) },
      { label: "Production cost", value: n2(rows.reduce((a, r) => a + Number(r.production_cost), 0)) },
      { label: "Dearer than the batch before", value: String(up), kind: "int", tone: up ? "amber" : "neutral" },
    ],
    note: "Every batch of every product made in the period, newest first: what one unit cost — raw materials at the FIFO cost they left stock at, plus the recipe's production cost. 'vs previous batch' compares with the batch before it in the period.",
  };
}

// ---------------------------------------------------------------- raw materials per unit
async function materialBreakdown(session: Session, f: ReportFilters): Promise<ReportResult> {
  const db = await getDb();
  const rows = await db.execute<Row>(sql`
    with o as (
      select d.id as doc_id, dl.product_id, dl.variation_id, dl.quantity * dl.unit_multiplier as made, dl.line_total / nullif(d.grand_total, 0) as share
      from document_lines dl join documents d on d.id = dl.document_id
      where d.business_id = ${bidOf(session)} and d.type = 'production' and d.status = 'final' and dl.is_output and dl.quantity > 0
        and ${window(f, "d.doc_date")} and ${locScope(session, f, "d.location_id")}
    ), made as (select product_id, variation_id, sum(made) as made, count(*)::int as batches from o group by 1, 2)
    select ${pname} as product, '/products/' || p.id as _phref, mp.name || case when mv.name = 'DEFAULT' then '' else ' - ' || mv.name end as material, '/products/' || mp.id as _href,
      mu.short_name as unit, m.batches,
      sum(i.quantity * i.unit_multiplier * coalesce(o.share, 1)) as qty,
      sum(i.quantity * i.unit_multiplier * coalesce(o.share, 1)) / nullif(m.made, 0) as per_unit,
      sum(i.line_total * coalesce(o.share, 1)) as cost,
      sum(i.line_total * coalesce(o.share, 1)) / nullif(m.made, 0) as cost_per_unit,
      sum(i.line_total) / nullif(sum(i.quantity * i.unit_multiplier), 0) as avg_price
    from o join made m on m.product_id = o.product_id and m.variation_id = o.variation_id
      join document_lines i on i.document_id = o.doc_id and not i.is_output
      join products p on p.id = o.product_id join variations v on v.id = o.variation_id
      join products mp on mp.id = i.product_id join variations mv on mv.id = i.variation_id left join units mu on mu.id = mp.unit_id
    group by p.id, p.name, v.id, v.name, mp.id, mp.name, mv.name, mu.short_name, m.made, m.batches
    order by p.name, v.name, cost desc limit ${MAX + 1}`);
  const truncated = rows.length > MAX; if (truncated) rows.length = MAX;
  return {
    columns: [
      { key: "product", label: "Product", href: "_phref", group: true }, { key: "material", label: "Raw material", href: "_href" }, { key: "unit", label: "Unit" },
      { key: "batches", label: "Batches", kind: "int", noTotal: true }, { key: "qty", label: "Used", kind: "qty", noTotal: true }, { key: "per_unit", label: "Per unit made", kind: "qty", noTotal: true },
      { key: "avg_price", label: "Avg price", kind: "money", noTotal: true }, { key: "cost", label: "Cost", kind: "money" }, { key: "cost_per_unit", label: "Cost per unit made", kind: "money" },
    ],
    rows, truncated,
    kpis: [{ label: "Raw material cost", value: n2(rows.reduce((a, r) => a + Number(r.cost), 0)) }],
    note: "For each product made in the period: how much of every raw material went into one unit on average, and what that cost (FIFO). A batch with several outputs counts only this product's share.",
  };
}

// ---------------------------------------------------------------- plan vs actual
async function planVsActual(session: Session, f: ReportFilters): Promise<ReportResult> {
  const db = await getDb(); const bid = bidOf(session);
  const show = pick(f.params.show, ["all", "open", "late"] as const, "all");
  const today = new Date().toLocaleDateString("en-CA", { timeZone: f.tz });
  const rows = await db.execute<Row>(sql`
    select pp.plan_no, '/manufacturing/plans/' || pp.id as _href, pp.plan_date, coalesce(t.due_date, pp.due_date) as due, pp.status, l.name as location,
      pr.name || case when v.name = 'DEFAULT' then '' else ' - ' || v.name end as product, '/products/' || pr.id as _phref, t.quantity as planned,
      coalesce(m.made, 0) as made, least(coalesce(m.made, 0) * 100 / nullif(t.quantity, 0), 999) as pct,
      (select (s ->> 'estUnitCost')::numeric from jsonb_array_elements(coalesce(pp.snapshot -> 'steps', '[]'::jsonb)) s where s ->> 'key' = 't:' || t.uid::text limit 1) as est_unit,
      m.cost / nullif(m.made, 0) as actual_unit, m.last_made
    from production_plan_targets t join production_plans pp on pp.id = t.plan_id join locations l on l.id = pp.location_id
      join products pr on pr.id = t.product_id join variations v on v.id = t.variation_id
      left join lateral (
        select sum(dl.quantity * dl.unit_multiplier) as made, sum(dl.line_total) as cost, max(d.doc_date) as last_made
        from production_plan_links pl join documents d on d.id = pl.document_id join document_lines dl on dl.document_id = d.id and dl.is_output and dl.variation_id = t.variation_id
        where pl.plan_id = pp.id and pl.kind = 'production' and pl.step_key = 't:' || t.uid::text and d.status = 'final') m on true
    where pp.business_id = ${bid} and pp.deleted_at is null and pp.status <> 'cancelled' and ${dateWindow(f, "pp.plan_date")} and ${locScope(session, f, "pp.location_id")}
      ${show === "open" ? sql`and pp.status in ('draft', 'approved', 'in_production')` : show === "late" ? sql`and pp.status in ('draft', 'approved', 'in_production') and coalesce(t.due_date, pp.due_date) < ${today}::date and coalesce(m.made, 0) < t.quantity` : sql``}
    order by pp.plan_date desc, pp.id desc, t.sort_order limit ${MAX + 1}`);
  const truncated = rows.length > MAX; if (truncated) rows.length = MAX;
  for (const r of rows) {
    r.status = ({ draft: "Draft", approved: "Approved", in_production: "In production", done: "Done" } as Record<string, string>)[String(r.status)] ?? r.status;
    if (r.due && String(r.due) < today && Number(r.made) < Number(r.planned) && r.status !== "Done") r.status = `${r.status} · late`;
  }
  const planned = rows.reduce((a, r) => a + Number(r.planned), 0), made = rows.reduce((a, r) => a + Math.min(Number(r.made), Number(r.planned)), 0);
  const late = rows.filter((r) => String(r.status).endsWith("late")).length;
  return {
    columns: [
      { key: "plan_no", label: "Plan", kind: "mono", href: "_href" }, { key: "plan_date", label: "Planned", kind: "date" }, { key: "due", label: "Due", kind: "date" },
      { key: "product", label: "Product", href: "_phref" }, { key: "location", label: "Location" },
      { key: "planned", label: "Planned qty", kind: "qty" }, { key: "made", label: "Made", kind: "qty" }, { key: "pct", label: "Done", kind: "pct", noTotal: true },
      { key: "est_unit", label: "Est. cost / unit", kind: "money", noTotal: true }, { key: "actual_unit", label: "Actual cost / unit", kind: "money", noTotal: true },
      { key: "last_made", label: "Last made", kind: "datetime" }, { key: "status", label: "Status" },
    ],
    rows, truncated,
    kpis: [
      { label: "Planned", value: planned.toFixed(3), kind: "qty" }, { label: "Made", value: made.toFixed(3), kind: "qty" },
      { label: "Done", value: String(planned ? (made / planned) * 100 : 0), kind: "pct", tone: made >= planned ? "green" : "neutral" },
      { label: "Late", value: String(late), kind: "int", tone: late ? "red" : "neutral" },
    ],
    note: "One row per product of each plan made in the period (cancelled plans left out). Made = finalised productions created from the plan for that product. Est. cost is what the plan worked out when it was approved; actual is what the batches cost.",
  };
}

// ---------------------------------------------------------------- materials to buy
async function materialsToBuy(session: Session, f: ReportFilters): Promise<ReportResult> {
  const db = await getDb();
  const open = await db.execute<{ id: number; plan_no: string }>(sql`
    select id, plan_no from production_plans where business_id = ${bidOf(session)} and deleted_at is null and status in ('approved', 'in_production')
      and ${locScope(session, f, "location_id")} order by due_date nulls last, id limit 100`);
  // per material and location: what every approved plan there still needs, against stock (on hand less sales orders)
  // and purchase orders — the plans' own holds cancel out, since all of them are counted here
  const by = new Map<string, { row: Row; plans: Set<string> }>();
  for (const o of open) {
    const p = await getPlan(Number(o.id), session);
    if (!p) continue;
    for (const m of p.materials) {
      if (!(Number(m.needed) > 0) || m.make) continue;
      const key = `${m.variationId}:${p.location_id}`;
      const e = by.get(key) ?? { row: { material: m.name, _href: `/products/${m.productId}`, location: p.location_name, unit: m.unit, needed: 0, in_stock: Number(m.inStock), on_order: Number(m.onOrder), est_cost: 0 }, plans: new Set<string>() };
      e.row.needed = Number(e.row.needed) + Number(m.needed); e.row.est_cost = Number(e.row.est_cost) + Number(m.estCost ?? 0);
      e.plans.add(p.plan_no);
      by.set(key, e);
    }
  }
  const rows: Row[] = [...by.values()].map(({ plans, row: r }): Row => ({ ...r, short: Math.max(0, Number(r.needed) - Number(r.in_stock) - Number(r.on_order)).toFixed(4), plans: [...plans].join(", ") }))
    .sort((a, b) => Number(b.short) - Number(a.short) || String(a.material).localeCompare(String(b.material)));
  const short = rows.filter((r) => Number(r.short) > 0);
  return {
    columns: [
      { key: "material", label: "Raw material", href: "_href" }, { key: "location", label: "Location" }, { key: "unit", label: "Unit" }, { key: "needed", label: "Still needed", kind: "qty", noTotal: true },
      { key: "in_stock", label: "In stock", kind: "qty", noTotal: true }, { key: "on_order", label: "On order", kind: "qty", noTotal: true },
      { key: "short", label: "To buy", kind: "qty", noTotal: true }, { key: "est_cost", label: "Est. cost", kind: "money" }, { key: "plans", label: "Plans" },
    ],
    rows: f.params.show === "all" ? rows : short,
    kpis: [{ label: "Open plans", value: String(open.length), kind: "int" }, { label: "Items short", value: String(short.length), kind: "int", tone: short.length ? "red" : "green" }],
    note: "Every approved plan that is not finished: what its steps not made yet still need, against stock now (less what sales orders hold), counting purchase orders due in time. Buy from the plan page (Buy shortages).",
  };
}


// ---------------------------------------------------------------- plan variance: what the plan said vs what really happened
async function planVarianceReport(session: Session, f: ReportFilters): Promise<ReportResult> {
  const db = await getDb();
  const show = pick(f.params.show, ["done", "all"] as const, "done");
  const plans = await db.execute<{ id: number }>(sql`
    select id from production_plans where business_id = ${bidOf(session)} and deleted_at is null and status <> 'draft' and status <> 'cancelled'
      and ${dateWindow(f, "plan_date")} and ${locScope(session, f, "location_id")} order by plan_date desc, id desc limit 300`);
  const steps = (await planVariance(db, session, plans.map((p) => Number(p.id)))).filter((x) => show === "all" || x.state === "done");
  const n = (v: string | null | undefined) => (v == null ? null : Number(v));
  const stateLabel = { done: "Made", in_progress: "Draft", not_made: "Not made" } as const;
  const prodLinks = (x: (typeof steps)[number]) => x.productions.filter((d) => d.status === "final").map((d) => d.docNo ?? `#${d.id}`).join(", ");
  const firstFinal = (x: (typeof steps)[number]) => x.productions.find((d) => d.status === "final");
  const showCost = steps.some((x) => x.planned.totalCost != null) || !steps.length;

  if (f.view === "material") {
    const rows: Row[] = [];
    for (const x of steps) for (const m of x.materials) rows.push({
      plan_no: x.planNo, _href: `/manufacturing/plans/${x.planId}`, step: `${x.kind === "semi" ? "Make " : ""}${x.name}`, material: m.name, _mhref: `/products/${m.productId}`, unit: m.unit,
      planned: n(m.plannedQty), waste: n(m.wasteAllowance), used: n(m.actualQty), diff: n(m.diffQty),
      planned_cost: n(m.plannedCost), actual_cost: n(m.actualCost), diff_cost: n(m.diffCost),
      note: m.note === "extra" ? "Not in plan" : m.note === "not_used" ? "Not used" : x.state !== "done" ? stateLabel[x.state] : "",
    });
    const over = rows.filter((r) => Number(r.diff) > 0.00005).length;
    return {
      columns: [
        { key: "plan_no", label: "Plan", kind: "mono", href: "_href", group: true }, { key: "step", label: "Step" }, { key: "material", label: "Material", href: "_mhref" }, { key: "unit", label: "Unit" },
        { key: "planned", label: "Planned", kind: "qty" }, { key: "waste", label: "of which waste", kind: "qty" }, { key: "used", label: "Used", kind: "qty" }, { key: "diff", label: "Difference", kind: "qty" },
        ...(showCost ? [{ key: "planned_cost", label: "Planned cost", kind: "money" as const }, { key: "actual_cost", label: "Actual cost", kind: "money" as const }, { key: "diff_cost", label: "Cost difference", kind: "money" as const }] : []),
        { key: "note", label: "" },
      ],
      rows,
      kpis: [
        { label: "Materials", value: String(rows.length), kind: "int" },
        { label: "Used more than planned", value: String(over), kind: "int", tone: over ? "red" : "neutral" },
        ...(showCost ? [{ label: "Material cost difference", value: String(rows.reduce((a, r) => a + Number(r.diff_cost ?? 0), 0)), kind: "money" as const, tone: rows.reduce((a, r) => a + Number(r.diff_cost ?? 0), 0) > 0 ? "red" as const : "green" as const }] : []),
      ],
      note: "Planned = what the plan worked out when it was approved, with the recipe's waste allowance. Used = what the finalised productions really consumed. Positive difference = more than planned.",
    };
  }

  const rows: Row[] = steps.map((x) => ({
    plan_no: x.planNo, _href: `/manufacturing/plans/${x.planId}`, step: `${x.kind === "semi" ? "Make " : ""}${x.name}`, _shref: firstFinal(x) ? `/manufacturing/productions/${firstFinal(x)!.id}` : `/manufacturing/plans/${x.planId}`,
    productions: prodLinks(x) || stateLabel[x.state], unit: x.unit,
    planned: n(x.planned.qty), made: x.actual ? n(x.actual.qty) : null, diff: x.diff ? n(x.diff.qty) : null, wasted: x.actual ? n(x.actual.wasted) : null, yield: x.actual ? n(x.actual.yieldPct) : null,
    p_mat: n(x.planned.materialCost), a_mat: x.actual ? n(x.actual.materialCost) : null,
    p_pc: n(x.planned.productionCost), a_pc: x.actual ? n(x.actual.productionCost) : null,
    p_total: n(x.planned.totalCost), a_total: x.actual ? n(x.actual.totalCost) : null, d_total: x.diff ? n(x.diff.totalCost) : null,
    p_unit: n(x.planned.unitCost), a_unit: x.actual ? n(x.actual.unitCost) : null, d_unit: x.diff ? n(x.diff.unitCost) : null,
  }));
  const done = steps.filter((x) => x.actual);
  const sum = (k: (x: (typeof steps)[number]) => string | null | undefined) => done.reduce((a, x) => a + Number(k(x) ?? 0), 0);
  const dTotal = sum((x) => x.diff?.totalCost), short = done.filter((x) => Number(x.diff?.qty) < -0.00005).length;
  return {
    columns: [
      { key: "plan_no", label: "Plan", kind: "mono", href: "_href" }, { key: "step", label: "Step", href: "_shref" }, { key: "productions", label: "Production" }, { key: "unit", label: "Unit" },
      { key: "planned", label: "Planned qty", kind: "qty" }, { key: "made", label: "Made", kind: "qty" }, { key: "diff", label: "Qty difference", kind: "qty" }, { key: "wasted", label: "Wasted", kind: "qty" },
      { key: "yield", label: "Yield", kind: "pct", noTotal: true },
      ...(showCost ? [
        { key: "p_mat", label: "Materials planned", kind: "money" as const }, { key: "a_mat", label: "Materials actual", kind: "money" as const },
        { key: "p_pc", label: "Prod. cost planned", kind: "money" as const }, { key: "a_pc", label: "Prod. cost actual", kind: "money" as const },
        { key: "p_total", label: "Batch planned", kind: "money" as const }, { key: "a_total", label: "Batch actual", kind: "money" as const }, { key: "d_total", label: "Cost difference", kind: "money" as const },
        { key: "p_unit", label: "Planned / unit", kind: "money" as const, noTotal: true }, { key: "a_unit", label: "Actual / unit", kind: "money" as const, noTotal: true }, { key: "d_unit", label: "Difference / unit", kind: "money" as const, noTotal: true },
      ] : []),
    ],
    rows,
    kpis: [
      { label: "Steps made", value: String(done.length), kind: "int", hint: `of ${steps.length} shown` },
      { label: "Made less than planned", value: String(short), kind: "int", tone: short ? "red" : "neutral" },
      { label: "Wasted output", value: String(sum((x) => x.actual?.wasted)), kind: "qty" },
      ...(showCost ? [
        { label: "Planned cost", value: String(sum((x) => x.planned.totalCost)), kind: "money" as const },
        { label: "Actual cost", value: String(sum((x) => x.actual?.totalCost)), kind: "money" as const },
        { label: "Difference", value: String(dTotal), kind: "money" as const, tone: dTotal > 0.005 ? "red" as const : "green" as const, hint: dTotal > 0.005 ? "cost more than planned" : "within plan" },
      ] : []),
    ],
    note: "One row per plan step (plans dated in the period). Planned = worked out when the plan was approved; actual = the finalised productions made from that step, with every change entered in them — material used, wasted output, production cost. Positive cost difference = it cost more than planned.",
  };
}

export const PRODUCTION_COSTING_REPORTS: ReportDef[] = [
  { slug: "production-profit", title: "Production profit", group: "manufacturing", description: "What each made product cost per unit and what it sold for: profit and margin per product or per batch, following every batch to its sales.", perm: "report.profit_loss", module: "manufacturing", defaultRange: "month",
    views: [{ value: "product", label: "By product", hint: "One row per product made" }, { value: "batch", label: "By batch", hint: "One row per batch" }], run: productionProfit },
  { slug: "batch-cost", title: "Cost per unit by batch", group: "manufacturing", description: "Every batch of every product: raw materials and production cost per unit, and how it moved against the batch before.", perm: "report.production", module: "manufacturing", defaultRange: "month",
    run: batchCost },
  { slug: "material-cost-breakdown", title: "Raw materials per product", group: "manufacturing", description: "How much of each raw material goes into one unit of each product, and what it costs.", perm: "report.production", module: "manufacturing", defaultRange: "month",
    run: materialBreakdown },
  { slug: "plan-vs-actual", title: "Plan vs actual", group: "manufacturing", description: "Production plans: planned vs made per product, done %, late plans, estimated vs actual cost per unit.", perm: "mfg_planning.report", module: "mfg_planning", defaultRange: "month",
    links: [{ label: "Production plans", href: "/manufacturing/plans", perm: "mfg_planning.view" }],
    params: async () => [{ key: "show", label: "Show", options: [{ value: "all", label: "All plans" }, { value: "open", label: "Open plans" }, { value: "late", label: "Late only" }], default: "all" }], run: planVsActual },
  { slug: "plan-variance", title: "Plan variance — planned vs real", group: "manufacturing", description: "Each plan step: what the plan said (materials, waste allowance, labour and other production cost, output) against what the productions really used, made, wasted and cost.", perm: "mfg_planning.report", module: "mfg_planning", defaultRange: "month",
    views: [{ value: "step", label: "By step", hint: "Output and cost of each step" }, { value: "material", label: "By material", hint: "Each material: planned vs used" }],
    links: [{ label: "Production plans", href: "/manufacturing/plans", perm: "mfg_planning.view" }, { label: "Plan vs actual", href: "/reports/plan-vs-actual", perm: "mfg_planning.report" }],
    params: async () => [{ key: "show", label: "Show", options: [{ value: "done", label: "Made steps" }, { value: "all", label: "Every step" }], default: "done" }], run: planVarianceReport },
  { slug: "plan-materials", title: "Materials to buy for plans", group: "manufacturing", description: "Raw materials the approved plans still need, against free stock and purchase orders — what to buy now.", perm: "mfg_planning.report", module: "mfg_planning", dated: false,
    links: [{ label: "Production plans", href: "/manufacturing/plans", perm: "mfg_planning.view" }],
    params: async () => [{ key: "show", label: "Show", options: [{ value: "short", label: "Short only" }, { value: "all", label: "Everything needed" }], default: "short" }], run: materialsToBuy },
];
