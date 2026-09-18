import "server-only";
import { sql, type SQL } from "drizzle-orm";
import { getDb } from "@/lib/db/client";
import type { Session } from "@/lib/auth/session";
import type { ReportDef, ReportFilters, ReportResult, Row } from "@/lib/reports/types";
import { window, localDay, locScope, pick, optionRows, n2 } from "@/lib/reports/sql";

/**
 * Kitchen & order reports (modules/reports.md §Kitchen, modules/kitchen-orders.md). Every send creates a
 * `kitchen_tickets` row with one `kitchen_ticket_lines` row per item; a line moves sent → preparing → ready → served
 * (timestamps on the line, services/kitchen.ts), or is voided. A line moved to another station is closed as 'moved'
 * and re-sent as a new line, so it is skipped here to avoid double counting. Ticket lines carry no business_id —
 * scope comes through the ticket. Order types live on the sale (`documents.order_type`).
 */

const bidOf = (s: Session) => s.business!.id;
const MAX = 2000;

/** Ticket lines sent inside the window, at the user's locations, not moved away. */
function lineWhere(session: Session, f: ReportFilters): SQL {
  const station = Number(f.params.station) || null;
  return sql`kt.business_id = ${bidOf(session)} and tl.status <> 'moved'
    and ${window(f, "tl.sent_at")} and ${locScope(session, f, "kt.location_id")}
    ${station ? sql`and tl.station_id = ${station}` : sql``}`;
}

const LINE_JOINS = sql`
  from kitchen_ticket_lines tl
  join kitchen_tickets kt on kt.id = tl.ticket_id
  join kitchen_stations ks on ks.id = tl.station_id
  join document_lines dl on dl.id = tl.document_line_id
  join products p on p.id = dl.product_id`;

/** The line's allowed prep time (product's, else 15 min). */
const ALLOWED = sql`make_interval(mins => coalesce(p.preparation_time_minutes, 15))`;
/** Ready later than allowed, or still not ready (and not voided) after that long. */
const LATE = sql`(case when tl.ready_at is not null then tl.ready_at - tl.sent_at > ${ALLOWED} else tl.voided_at is null and now() - tl.sent_at > ${ALLOWED} end)`;
/** Everything the performance report aggregates, shared by the grouped query and the KPI query. */
const MEASURES = sql`
  count(distinct tl.ticket_id)::int as tickets, count(*)::int as lines,
  round(avg(extract(epoch from (tl.ready_at - tl.sent_at)) / 60) filter (where tl.ready_at is not null)::numeric, 1) as avg_minutes,
  round(max(extract(epoch from (tl.ready_at - tl.sent_at)) / 60) filter (where tl.ready_at is not null)::numeric, 1) as max_minutes,
  round(avg(extract(epoch from (tl.preparing_at - tl.sent_at)) / 60) filter (where tl.preparing_at is not null)::numeric, 1) as avg_start,
  count(*) filter (where ${LATE})::int as late,
  count(*) filter (where tl.voided_at is not null or tl.status = 'voided')::int as voided`;

const GROUPS = {
  station: { label: "Station", key: sql`ks.id`, name: sql`ks.name`, href: sql`null`, col: "Station" },
  product: { label: "Product", key: sql`p.id`,  name: sql`p.name`,  href: sql`'/products/' || p.id`, col: "Product" },
  hour:    { label: "Hour",    key: sql`null`, name: sql`null`, href: sql`null`, col: "Hour" },
  day:     { label: "Day",     key: sql`null`, name: sql`null`, href: sql`null`, col: "Day" },
} as const;
type GroupKey = keyof typeof GROUPS;
const GROUP_KEYS = Object.keys(GROUPS) as GroupKey[];

function groupExprs(g: GroupKey, f: ReportFilters) {
  const G = GROUPS[g];
  if (g === "hour") { const h = sql`extract(hour from (tl.sent_at at time zone ${f.tz}))::int`; return { ...G, key: h, name: sql`lpad(${h}::text, 2, '0') || ':00'` }; }
  if (g === "day") { const day = localDay(f, "tl.sent_at"); return { ...G, key: day, name: day }; }
  return G;
}

// ---------------------------------------------------------------- kitchen performance
async function kitchenPerformance(session: Session, f: ReportFilters): Promise<ReportResult> {
  const db = await getDb();
  const g = pick(f.params.groupBy, GROUP_KEYS, "station");
  const G = groupExprs(g, f);
  const rows = await db.execute<Row>(sql`
    select ${G.key}::text as gkey, ${G.name} as name, ${G.href} as _href, ${MEASURES}
    ${LINE_JOINS}
    where ${lineWhere(session, f)}
    group by 1, 2, 3 order by ${g === "hour" ? sql`min(${G.key})` : g === "day" ? sql`gkey desc` : sql`lines desc`} limit ${MAX + 1}`);
  const truncated = rows.length > MAX; if (truncated) rows.length = MAX;
  const [k] = await db.execute<Row>(sql`select ${MEASURES} ${LINE_JOINS} where ${lineWhere(session, f)}`);
  const lines = Number(k?.lines ?? 0), late = Number(k?.late ?? 0);
  return {
    columns: [
      { key: "name", label: G.col, kind: g === "day" ? "date" : g === "hour" ? "mono" : "text", href: "_href" },
      { key: "tickets", label: "Tickets", kind: "int", noTotal: g === "product" }, { key: "lines", label: "Lines", kind: "int" },
      { key: "avg_minutes", label: "Avg min to ready", kind: "qty", noTotal: true }, { key: "max_minutes", label: "Max min", kind: "qty", noTotal: true },
      { key: "avg_start", label: "Avg min to start", kind: "qty", noTotal: true },
      { key: "late", label: "Late lines", kind: "int" }, { key: "voided", label: "Voided", kind: "int" },
    ],
    rows, truncated,
    kpis: [
      { label: "Tickets", value: String(k?.tickets ?? 0), kind: "int" },
      { label: "Lines", value: String(lines), kind: "int" },
      { label: "Avg min to ready", value: String(k?.avg_minutes ?? 0), kind: "qty" },
      { label: "Late", value: String(late), kind: "int", hint: lines ? `${((late / lines) * 100).toFixed(1)}% of lines` : undefined, tone: late ? "red" : "green" },
      { label: "Voided", value: String(k?.voided ?? 0), kind: "int" },
    ],
    note: "Ticket lines by the time they were sent. Minutes to ready = sent → marked ready (lines not yet ready are left out of the averages); a line is late when that took longer than the product's prep time (15 min when unset), or it is still not ready after that long.",
  };
}

// ---------------------------------------------------------------- order types
const ORDER_LABEL = sql`case d.order_type when 'dine_in' then 'Dine-in' when 'takeaway' then 'Takeaway' when 'delivery' then 'Delivery' else 'Counter' end`;

async function orderTypes(session: Session, f: ReportFilters): Promise<ReportResult> {
  const db = await getDb();
  const rows = await db.execute<Row>(sql`
    select coalesce(d.order_type, 'counter') as gkey, ${ORDER_LABEL} as name,
      count(*)::int as orders, sum(d.grand_total) as sales, round(avg(d.grand_total)::numeric, 2) as avg_ticket,
      count(*) filter (where d.is_kitchen_order)::int as kitchen_orders,
      count(*) filter (where d.delivery_status = 'delivered')::int as delivered,
      round(avg(extract(epoch from (d.delivered_at - d.promised_at)) / 60) filter (where d.delivered_at is not null and d.promised_at is not null)::numeric, 1) as avg_minutes,
      count(*) filter (where d.delivered_at is not null and d.promised_at is not null and d.delivered_at > d.promised_at)::int as late
    from documents d
    where d.business_id = ${bidOf(session)} and d.type = 'sale' and d.status = 'final'
      and ${window(f, "d.doc_date")} and ${locScope(session, f, "d.location_id")}
    group by 1, 2 order by sales desc`);
  const orders = rows.reduce((a, r) => a + Number(r.orders), 0), sales = rows.reduce((a, r) => a + Number(r.sales), 0), late = rows.reduce((a, r) => a + Number(r.late), 0);
  return {
    columns: [
      { key: "name", label: "Order type" }, { key: "orders", label: "Orders", kind: "int" }, { key: "sales", label: "Sales", kind: "money" }, { key: "avg_ticket", label: "Avg ticket", kind: "money", noTotal: true },
      { key: "kitchen_orders", label: "Kitchen orders", kind: "int" }, { key: "delivered", label: "Delivered", kind: "int" },
      { key: "avg_minutes", label: "Avg min vs promised", kind: "qty", noTotal: true }, { key: "late", label: "Late", kind: "int" },
    ],
    rows,
    kpis: [
      { label: "Orders", value: String(orders), kind: "int" },
      { label: "Sales", value: n2(sales) },
      { label: "Avg ticket", value: n2(orders ? sales / orders : 0) },
      { label: "Kitchen orders", value: String(rows.reduce((a, r) => a + Number(r.kitchen_orders), 0)), kind: "int" },
      { label: "Late", value: String(late), kind: "int", tone: late ? "red" : "green" },
    ],
    note: "Final sales by order type (Counter = no order type set). Delivered = handed over / marked delivered; avg min vs promised = delivered − promised time (negative is early) over orders that have both; late = delivered after the promised time.",
  };
}

export const KITCHEN_REPORTS: ReportDef[] = [
  { slug: "kitchen-performance", title: "Kitchen performance", group: "kitchen", description: "Tickets, lines, minutes sent → ready, late and voided lines per station, product, hour or day.", perm: "report.kitchen", module: "kitchen", defaultRange: "week",
    params: async (s) => [
      { key: "groupBy", label: "Group by", options: GROUP_KEYS.map((k) => ({ value: k, label: GROUPS[k].label })), default: "station" },
      { key: "station", label: "Station", options: await optionRows(s, "kitchen_stations"), any: "All stations" },
    ], run: kitchenPerformance },
  { slug: "order-types", title: "Sales by order type", group: "kitchen", description: "Dine-in / takeaway / delivery / counter: orders, value, avg ticket, kitchen orders, delivered and late.", perm: "report.kitchen", module: "kitchen", defaultRange: "month",
    run: orderTypes },
];
