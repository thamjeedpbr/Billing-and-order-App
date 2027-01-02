import "server-only";
import { sql, type SQL } from "drizzle-orm";
import type { Session } from "@/lib/auth/session";
import type { ReportDef, ReportFilters, ReportResult } from "@/lib/reports/types";
import { window, localDay, locScope, pick, n2, capRows } from "@/lib/reports/sql";

/**
 * Manufacturing reports (modules/reports.md §Manufacturing, modules/manufacturing.md §Reports). A production is a
 * document of type 'production' (draft | final | cancelled); its output lines have `is_output = true`, its inputs
 * `is_output = false`. When it is finalised (services/manufacturing.ts) every input is issued FIFO as a
 * `production_out` movement and its cost written to the line (`line_total`, rate in `unit_price_exc`); the batch cost
 * (Σ inputs + overhead) is split across the outputs by `cost_share_percent` and lands on each output line's
 * `line_total` / `unit_price_exc` and on its `production_in` movement's `unit_cost`. The reports read the line
 * columns: they equal Σ movement qty × unit_cost and also hold the share of an output whose good qty was zero.
 */

const bidOf = (s: Session) => s.business!.id;
const MAX = 2000;

/** Final productions inside the window and the user's locations. */
function docWhere(session: Session, f: ReportFilters): SQL {
  return sql`d.business_id = ${bidOf(session)} and d.type = 'production' and d.status = 'final'
    and ${window(f, "d.doc_date")} and ${locScope(session, f, "d.location_id")}`;
}

const GROUPS = {
  product:    { label: "Product",    key: sql`p.id`, name: sql`p.name`, href: sql`'/products/' || p.id`, col: "Product" },
  production: { label: "Production", key: sql`d.id`, name: sql`coalesce(d.doc_no, '#' || d.id)`, href: sql`'/manufacturing/productions/' || d.id`, col: "Production" },
  day:        { label: "Day",        key: sql`null`, name: sql`null`, href: sql`null`, col: "Day" },
} as const;
type GroupKey = keyof typeof GROUPS;
const GROUP_KEYS = Object.keys(GROUPS) as GroupKey[];
const groupParam = { key: "groupBy", label: "Group by", options: GROUP_KEYS.map((k) => ({ value: k, label: GROUPS[k].label })), default: "product" };

function groupExprs(g: GroupKey, f: ReportFilters) {
  const G = GROUPS[g];
  if (g !== "day") return G;
  const day = localDay(f, "d.doc_date");
  return { ...G, key: day, name: day };
}
const nameCol = (g: GroupKey, G: { col: string }) => ({ key: "name", label: G.col, kind: g === "day" ? ("date" as const) : ("text" as const), href: "_href" });

const LINE_JOINS = sql`
  from document_lines dl
  join documents d on d.id = dl.document_id
  join products p on p.id = dl.product_id`;

// ---------------------------------------------------------------- production
async function production(session: Session, f: ReportFilters): Promise<ReportResult> {
  const bid = bidOf(session);
  const g = pick(f.params.groupBy, GROUP_KEYS, "product");
  const G = groupExprs(g, f);
  // Sold / remaining are per product, so they only make sense on the product grouping.
  const perProduct = g === "product";
  const { rows, all, truncated, whole } = await capRows(f, sql`
    select ${G.key}::text as gkey, ${G.name} as name, ${G.href} as _href,
      count(distinct d.id)::int as batches,
      sum(dl.quantity * dl.unit_multiplier) as produced,
      sum(dl.wasted_qty) as wasted,
      sum(dl.line_total) as cost,
      case when sum(dl.quantity * dl.unit_multiplier) > 0 then sum(dl.line_total) / sum(dl.quantity * dl.unit_multiplier) end as unit_cost,
      ${perProduct ? sql`
        (select coalesce(sum(-m.quantity), 0) from stock_movements m
          where m.business_id = ${bid} and m.product_id = p.id and m.type in ('sale', 'sale_return')
            and ${window(f, "m.moved_at")} and ${locScope(session, f, "m.location_id")}) as sold_qty,
        (select coalesce(sum(case when sd.type = 'sale_return' then -sl.line_total else sl.line_total end), 0)
          from document_lines sl join documents sd on sd.id = sl.document_id
          where sd.business_id = ${bid} and sd.type in ('sale', 'sale_return') and sd.status = 'final'
            -- its own lines, and those of items that take their stock from it (as sold_qty counts them)
            and (sl.product_id = p.id or exists (select 1 from stock_movements m where m.document_line_id = sl.id and m.product_id = p.id and m.type in ('sale', 'sale_return')))
            and ${window(f, "sd.doc_date")} and ${locScope(session, f, "sd.location_id")}) as sold_value,
        (select coalesce(sum(st.qty_on_hand), 0) from stock_levels st where st.product_id = p.id and ${locScope(session, f, "st.location_id")}) as remaining`
      : sql`null::numeric as sold_qty, null::numeric as sold_value, null::numeric as remaining`}
    ${LINE_JOINS}
    where dl.is_output and ${docWhere(session, f)}
    group by 1, 2, 3${perProduct ? sql`, p.id` : sql``}
    order by ${g === "day" ? sql`gkey desc` : sql`cost desc`}`, MAX, ["produced", "wasted", "cost", "sold_qty", "sold_value", "remaining", "batches"]);
  const produced = all.reduce((a, r) => a + Number(r.produced), 0), cost = all.reduce((a, r) => a + Number(r.cost), 0);
  const batches = perProduct ? null : all.reduce((a, r) => a + Number(r.batches), 0);
  return {
    columns: [
      nameCol(g, G), { key: "batches", label: "Batches", kind: "int", noTotal: perProduct },
      { key: "produced", label: "Produced qty", kind: "qty" }, { key: "wasted", label: "Wasted qty", kind: "qty" },
      { key: "cost", label: "Cost", kind: "money" }, { key: "unit_cost", label: "Avg unit cost", kind: "money", noTotal: true },
      { key: "sold_qty", label: "Sold qty", kind: "qty" }, { key: "sold_value", label: "Sold value", kind: "money" }, { key: "remaining", label: "In stock", kind: "qty" },
    ],
    rows, truncated, whole,
    kpis: [
      ...(batches == null ? [] : [{ label: "Batches", value: String(batches), kind: "int" as const }]),
      { label: "Produced", value: produced.toFixed(3), kind: "qty" },
      { label: "Wasted", value: all.reduce((a, r) => a + Number(r.wasted), 0).toFixed(3), kind: "qty" },
      { label: "Cost", value: n2(cost) },
      { label: "Avg unit cost", value: n2(produced ? cost / produced : 0) },
      ...(perProduct ? [{ label: "Sold value", value: n2(all.reduce((a, r) => a + Number(r.sold_value), 0)), tone: "green" as const }] : []),
    ],
    note: perProduct
      ? "Finalised productions only. Cost = the batch cost (ingredients at FIFO + overhead) allocated to each output; sold qty/value are that product's net sales in the same window (any batch), in stock is its current level in the chosen locations."
      : "Finalised productions only. Cost = the batch cost (ingredients at FIFO + overhead) allocated to the outputs. Group by product to see sold qty/value and stock on hand.",
  };
}

// ---------------------------------------------------------------- ingredient consumption
async function ingredientConsumption(session: Session, f: ReportFilters): Promise<ReportResult> {
  const g = pick(f.params.groupBy, GROUP_KEYS, "product");
  const G = groupExprs(g, f);
  const { rows, all, truncated, whole } = await capRows(f, sql`
    select ${G.key}::text as gkey, ${G.name} as name, ${G.href} as _href,
      count(distinct d.id)::int as productions,
      sum(dl.quantity * dl.unit_multiplier) as qty,
      sum(dl.line_total) as cost,
      case when sum(dl.quantity * dl.unit_multiplier) > 0 then sum(dl.line_total) / sum(dl.quantity * dl.unit_multiplier) end as unit_cost
    ${LINE_JOINS}
    where not dl.is_output and ${docWhere(session, f)}
    group by 1, 2, 3 order by ${g === "day" ? sql`gkey desc` : sql`cost desc`}`, MAX, ["qty", "cost", "productions"]);
  const qty = all.reduce((a, r) => a + Number(r.qty), 0), cost = all.reduce((a, r) => a + Number(r.cost), 0);
  return {
    columns: [
      nameCol(g, { col: g === "product" ? "Ingredient" : G.col }), { key: "productions", label: "Productions", kind: "int", noTotal: g === "product" },
      { key: "qty", label: "Qty used", kind: "qty" }, { key: "cost", label: "Cost", kind: "money" }, { key: "unit_cost", label: "Avg unit cost", kind: "money", noTotal: true },
    ],
    rows, truncated, whole,
    kpis: [
      ...(g === "product" ? [] : [{ label: "Productions", value: String(all.reduce((a, r) => a + Number(r.productions), 0)), kind: "int" as const }]),
      { label: "Qty used", value: qty.toFixed(3), kind: "qty" },
      { label: "Cost", value: n2(cost) },
    ],
    note: "Ingredients issued by finalised productions, at the FIFO cost frozen when they left stock (an input that went short is costed at its last known cost).",
  };
}

// ---------------------------------------------------------------- variance
async function productionVariance(session: Session, f: ReportFilters): Promise<ReportResult> {
  const { rows, all, truncated, whole } = await capRows(f, sql`
    select d.id, coalesce(d.doc_no, '#' || d.id) as doc_no, '/manufacturing/productions/' || d.id as _href, d.doc_date,
      p.name as product, '/products/' || p.id as _phref,
      dl.expected_qty as expected, dl.quantity as actual, dl.wasted_qty as wasted,
      (dl.quantity - dl.expected_qty) as variance,
      case when dl.expected_qty <> 0 then (dl.quantity - dl.expected_qty) * 100 / dl.expected_qty end as variance_pct
    ${LINE_JOINS}
    where dl.is_output and dl.expected_qty is not null and ${docWhere(session, f)}
    order by d.doc_date desc, d.id desc, dl.line_no`, MAX, ["expected", "actual", "wasted", "variance"]);
  const expected = all.reduce((a, r) => a + Number(r.expected), 0), actual = all.reduce((a, r) => a + Number(r.actual), 0), wasted = all.reduce((a, r) => a + Number(r.wasted), 0);
  const under = all.filter((r) => Number(r.variance) < 0).length;
  return {
    columns: [
      { key: "doc_no", label: "Production", kind: "mono", href: "_href" }, { key: "doc_date", label: "Date", kind: "datetime" }, { key: "product", label: "Product", href: "_phref" },
      { key: "expected", label: "Expected", kind: "qty" }, { key: "actual", label: "Actual", kind: "qty" }, { key: "wasted", label: "Wasted", kind: "qty" },
      { key: "variance", label: "Variance", kind: "qty" }, { key: "variance_pct", label: "Variance %", kind: "pct", noTotal: true },
    ],
    rows, truncated, whole,
    totals: { doc_no: "Total", expected: expected.toFixed(3), actual: actual.toFixed(3), wasted: wasted.toFixed(3), variance: (actual - expected).toFixed(3), variance_pct: expected ? ((actual - expected) / expected) * 100 : null },
    kpis: [
      { label: "Output lines", value: String(all.length), kind: "int" },
      { label: "Expected", value: expected.toFixed(3), kind: "qty" },
      { label: "Actual", value: actual.toFixed(3), kind: "qty" },
      { label: "Yield", value: String(expected ? (actual / expected) * 100 : 0), kind: "pct", tone: actual >= expected ? "green" : "amber" },
      { label: "Under target", value: String(under), kind: "int", tone: under ? "red" : "neutral" },
    ],
    note: "One row per output of each finalised production: expected = the recipe's yield for the batch, actual = good qty received into stock, wasted = spoiled qty written off. Variance = actual − expected.",
  };
}

export const MANUFACTURING_REPORTS: ReportDef[] = [
  { slug: "production", title: "Production report", group: "manufacturing", description: "Batches, produced and wasted qty, allocated cost and avg unit cost per output product, production or day — with what was sold and what is left.", perm: "report.production", module: "manufacturing", defaultRange: "month",
    links: [{ label: "Productions", href: "/manufacturing/productions", perm: "manufacturing.production.view_all" }],
    params: async () => [groupParam], run: production },
  { slug: "ingredient-consumption", title: "Ingredient consumption", group: "manufacturing", description: "Raw materials used by finalised productions: qty, FIFO cost and avg unit cost per ingredient, production or day.", perm: "report.production", module: "manufacturing", defaultRange: "month",
    params: async () => [groupParam], run: ingredientConsumption },
  { slug: "production-variance", title: "Production variance", group: "manufacturing", description: "Expected vs actual yield per output line, with wastage and variance %.", perm: "report.production", module: "manufacturing", defaultRange: "month",
    run: productionVariance },
];
