import "server-only";
import { sql, type SQL } from "drizzle-orm";
import { getDb } from "@/lib/db/client";
import { can, type Session } from "@/lib/auth/session";
import type { ReportDef, ReportFilters, ReportResult, Row } from "@/lib/reports/types";
import { window, locScope, n2 } from "@/lib/reports/sql";
import { repairSettings, statusLabels, REPAIR_OPEN, REPAIR_STATUS_LABEL } from "@/lib/services/repair-settings";

/**
 * Repair reports (modules/repair.md §Reports). Shown on `/repairs/reports` (the module's own page, so the shared
 * reports index stays untouched); each is a normal `ReportDef`, so the lead can add them to the registry later.
 *
 * Scope: `repair.report.all` sees every job at the user's locations; `repair.report.own` only jobs where the user is the
 * technician. Internal (refurbish) jobs are left out — they bill nothing. Money is before tax (`quantity × unit_price_exc`
 * on the bill lines); part cost is the FIFO cost frozen on the stock movements of the final bill.
 */

const MAX = 2000;
const OPEN_SQL = sql.raw(`('${REPAIR_OPEN.join("','")}')`);

/** May this user open the repair reports at all? */
export function canSeeRepairReports(session: Session) {
  return !!session.business?.enabledModules?.repair && (can(session, "repair.report.all") || can(session, "repair.report.own"));
}

function scope(session: Session, f: ReportFilters, alias = "j"): SQL {
  const own = can(session, "repair.report.all") ? sql`` : sql`and ${sql.raw(alias)}.technician_id = ${session.user.id}`;
  return sql`${sql.raw(alias)}.business_id = ${session.business!.id} and ${sql.raw(alias)}.deleted_at is null and not ${sql.raw(alias)}.is_internal
    and ${locScope(session, f, `${alias}.location_id`)} ${own}`;
}

/** Per final bill: labour (non-stock lines), parts revenue (stock lines), part cost (FIFO on its stock movements). Alias `bm`. */
const BILL_MONEY = sql`
  left join lateral (
    select coalesce(sum(dl.quantity * dl.unit_price_exc) filter (where not (p.manage_stock or p.stock_from_variation_id is not null)), 0) as labour,
           coalesce(sum(dl.quantity * dl.unit_price_exc) filter (where p.manage_stock or p.stock_from_variation_id is not null), 0) as parts,
           coalesce((select sum(-m.quantity * coalesce(m.unit_cost, 0)) from stock_movements m where m.document_id = d.id and m.type in ('sale', 'sale_return')), 0) as cost
      from document_lines dl join products p on p.id = dl.product_id
     where dl.document_id = d.id
  ) bm on true`;
const TECH = sql`coalesce(nullif(trim(coalesce(u.first_name, '') || ' ' || coalesce(u.last_name, '')), ''), 'Nobody')`;
const DAYS = (a: string, b: string) => sql.raw(`extract(epoch from (${b} - ${a})) / 86400.0`);

// ---------------------------------------------------------------- jobs summary
async function jobsSummary(session: Session, f: ReportFilters): Promise<ReportResult> {
  const db = await getDb();
  const labels = statusLabels(repairSettings(session.business!.settings));
  const rows = await db.execute<Row>(sql`
    select j.status, count(*)::int as jobs, coalesce(sum(d.grand_total), 0)::text as value,
           count(*) filter (where j.is_warranty)::int as warranty
      from repair_jobs j left join documents d on d.id = j.sale_document_id
     where ${scope(session, f)} and ${window(f, "j.created_at")}
     group by j.status`);
  const [k] = await db.execute<Row>(sql`
    select count(*) filter (where ${window(f, "j.created_at")})::int as received,
           count(*) filter (where j.status = 'delivered' and ${window(f, "j.delivered_at")})::int as delivered,
           round(avg(${DAYS("j.created_at", "j.delivered_at")}) filter (where j.status = 'delivered' and ${window(f, "j.delivered_at")})::numeric, 1) as turnaround,
           count(*) filter (where j.status in ${OPEN_SQL})::int as open_now,
           count(*) filter (where j.status in ${OPEN_SQL} and j.status <> 'ready' and j.promised_at < now())::int as overdue,
           count(*) filter (where j.reopened_from_job_id is not null and ${window(f, "j.created_at")})::int as reentries
      from repair_jobs j where ${scope(session, f)}`);
  const order = Object.keys(REPAIR_STATUS_LABEL);
  const out = [...rows].sort((a, b) => order.indexOf(String(a.status)) - order.indexOf(String(b.status)))
    .map((r) => ({ ...r, status: labels[String(r.status)] ?? r.status, value: n2(r.value) }));
  return {
    columns: [{ key: "status", label: "Status now" }, { key: "jobs", label: "Jobs", kind: "int" }, { key: "warranty", label: "Warranty jobs", kind: "int" }, { key: "value", label: "Bill value", kind: "money" }],
    rows: out,
    kpis: [
      { label: "Received", value: String(k?.received ?? 0), kind: "int", tone: "blue" },
      { label: "Delivered", value: String(k?.delivered ?? 0), kind: "int", tone: "green" },
      { label: "Avg turnaround", value: k?.turnaround != null ? `${k.turnaround} days` : "—", kind: "text", hint: "Received → delivered" },
      { label: "In shop now", value: String(k?.open_now ?? 0), kind: "int" },
      { label: "Overdue now", value: String(k?.overdue ?? 0), kind: "int", tone: Number(k?.overdue ?? 0) > 0 ? "red" : "neutral" },
      { label: "Came back", value: String(k?.reentries ?? 0), kind: "int", tone: Number(k?.reentries ?? 0) > 0 ? "amber" : "neutral" },
    ],
    note: "Rows: jobs received in the period, by the status they are in now. Bill value includes tax.",
  };
}

// ---------------------------------------------------------------- repair profit
async function repairProfit(session: Session, f: ReportFilters): Promise<ReportResult> {
  const db = await getDb();
  const showCost = can(session, "repair.view_part_cost");
  const rows = await db.execute<Row>(sql`
    select j.job_no, '/repairs/' || j.id as _href, j.delivered_at::text as delivered, c.display_name as customer, ${TECH} as technician,
           trim(coalesce(j.brand, '') || ' ' || coalesce(j.model, '')) as device,
           bm.labour::text as labour, bm.parts::text as parts, bm.cost::text as cost, (bm.labour + bm.parts - bm.cost)::text as profit,
           case when bm.labour + bm.parts > 0 then round((bm.labour + bm.parts - bm.cost) * 100 / (bm.labour + bm.parts), 1) end as margin
      from repair_jobs j join contacts c on c.id = j.contact_id left join users u on u.id = j.technician_id
      join documents d on d.id = j.sale_document_id and d.status = 'final'
      ${BILL_MONEY}
     where ${scope(session, f)} and j.status = 'delivered' and ${window(f, "j.delivered_at")}
     order by j.delivered_at desc limit ${MAX + 1}`);
  const truncated = rows.length > MAX; if (truncated) rows.length = MAX;
  const sum = (k: string) => rows.reduce((a, r) => a + Number(r[k] ?? 0), 0);
  const rev = sum("labour") + sum("parts"), profit = sum("profit");
  return {
    columns: [
      { key: "job_no", label: "Job", href: "_href" }, { key: "delivered", label: "Delivered", kind: "datetime" }, { key: "customer", label: "Customer" }, { key: "device", label: "Device" },
      { key: "technician", label: "Technician" }, { key: "labour", label: "Labour", kind: "money" }, { key: "parts", label: "Parts billed", kind: "money" },
      ...(showCost ? [{ key: "cost", label: "Part cost", kind: "money" as const }, { key: "profit", label: "Profit", kind: "money" as const }, { key: "margin", label: "Margin %", kind: "pct" as const, noTotal: true }] : []),
    ],
    rows: showCost ? [...rows] : rows.map(({ cost: _c, profit: _p, margin: _m, ...r }) => r),
    truncated,
    kpis: [
      { label: "Jobs delivered", value: String(rows.length), kind: "int" },
      { label: "Labour", value: sum("labour").toFixed(2), kind: "money", tone: "blue" },
      { label: "Parts billed", value: sum("parts").toFixed(2), kind: "money" },
      ...(showCost ? [{ label: "Profit", value: profit.toFixed(2), kind: "money" as const, tone: (profit >= 0 ? "green" : "red") as "green" | "red", hint: rev > 0 ? `${((profit * 100) / rev).toFixed(1)}% margin` : undefined }] : []),
    ],
    note: "Delivered jobs in the period. Amounts before tax; part cost is the FIFO cost of the parts that left stock with the bill. Later sales returns on a job bill are not taken off here.",
  };
}

// ---------------------------------------------------------------- parts used
async function partsUsed(session: Session, f: ReportFilters): Promise<ReportResult> {
  const db = await getDb();
  const showCost = can(session, "repair.view_part_cost");
  const rows = await db.execute<Row>(sql`
    select p.name as product, '/products/' || p.id as _href, sum(dl.quantity)::text as qty, count(distinct j.id)::int as jobs,
           sum(dl.quantity * dl.unit_price_exc)::text as billed,
           coalesce(sum((select sum(-m.quantity * coalesce(m.unit_cost, 0)) from stock_movements m where m.document_line_id = dl.id and m.type = 'sale')), 0)::text as cost
      from repair_jobs j join documents d on d.id = j.sale_document_id and d.status = 'final'
      join document_lines dl on dl.document_id = d.id join products p on p.id = dl.product_id
     where ${scope(session, f)} and j.status = 'delivered' and ${window(f, "j.delivered_at")} and (p.manage_stock or p.stock_from_variation_id is not null)
     group by p.id, p.name order by sum(dl.quantity) desc limit ${MAX}`);
  return {
    columns: [
      { key: "product", label: "Part", href: "_href" }, { key: "qty", label: "Qty used", kind: "qty" }, { key: "jobs", label: "Jobs", kind: "int", noTotal: true },
      { key: "billed", label: "Billed", kind: "money" }, ...(showCost ? [{ key: "cost", label: "Cost", kind: "money" as const }] : []),
    ],
    rows: showCost ? [...rows] : rows.map(({ cost: _c, ...r }) => r),
    note: "Parts on jobs delivered in the period (stock leaves at delivery). Billed before tax.",
  };
}

// ---------------------------------------------------------------- open jobs value
async function openJobsValue(session: Session, f: ReportFilters): Promise<ReportResult> {
  const db = await getDb();
  const labels = statusLabels(repairSettings(session.business!.settings));
  const showCost = can(session, "repair.view_part_cost");
  const rows = await db.execute<Row>(sql`
    select j.job_no, '/repairs/' || j.id as _href, j.status, c.display_name as customer, ${TECH} as technician,
           floor(${DAYS("j.created_at", "now()")})::int as age,
           coalesce((select sum(dl.quantity * v.purchase_price_exc) from document_lines dl join products p on p.id = dl.product_id join variations v on v.id = dl.variation_id
                      where dl.document_id = d.id and (p.manage_stock or p.stock_from_variation_id is not null)), 0)::text as parts_cost,
           coalesce(d.grand_total, 0)::text as bill,
           coalesce((select sum(pm.amount - pm.opening_amount - coalesce((select sum(a.amount) from payment_allocations a where a.payment_id = pm.id), 0)) from payments pm
                      where pm.business_id = j.business_id and pm.ref_type = 'repair_job' and pm.ref_id = j.id and pm.purpose = 'payment' and pm.direction = 'in' and not pm.is_refund and pm.deleted_at is null), 0)::text as advance
      from repair_jobs j join contacts c on c.id = j.contact_id left join users u on u.id = j.technician_id
      left join documents d on d.id = j.sale_document_id and d.status = 'draft'
     where ${scope(session, f)} and j.status in ${OPEN_SQL}
     order by j.created_at limit ${MAX}`);
  return {
    columns: [
      { key: "job_no", label: "Job", href: "_href" }, { key: "status", label: "Status" }, { key: "customer", label: "Customer" }, { key: "technician", label: "Technician" },
      { key: "age", label: "Days in shop", kind: "int", noTotal: true }, ...(showCost ? [{ key: "parts_cost", label: "Parts at cost", kind: "money" as const }] : []),
      { key: "bill", label: "Bill so far", kind: "money" }, { key: "advance", label: "Advance held", kind: "money" },
    ],
    rows: rows.map((r) => { const o: Row = { ...r, status: labels[String(r.status)] ?? r.status }; if (!showCost) delete o.parts_cost; return o; }),
    note: "Open jobs now. Parts at cost uses each part's current purchase price (stock leaves only at delivery). Bill so far includes tax.",
  };
}

// ---------------------------------------------------------------- advances held
async function advancesHeld(session: Session, f: ReportFilters): Promise<ReportResult> {
  const db = await getDb();
  const labels = statusLabels(repairSettings(session.business!.settings));
  const rows = await db.execute<Row>(sql`
    select j.job_no, '/repairs/' || j.id as _href, j.status, c.display_name as customer, c.mobile, a.taken::text as taken, a.left_amt::text as "left",
           floor(${DAYS("a.first_at", "now()")})::int as age
      from repair_jobs j join contacts c on c.id = j.contact_id
      join lateral (
        select sum(pm.amount) as taken, min(pm.paid_at) as first_at,
               sum(pm.amount - pm.opening_amount - coalesce((select sum(al.amount) from payment_allocations al where al.payment_id = pm.id), 0)) as left_amt
          from payments pm
         where pm.business_id = j.business_id and pm.ref_type = 'repair_job' and pm.ref_id = j.id and pm.purpose = 'payment' and pm.direction = 'in' and not pm.is_refund and pm.deleted_at is null
      ) a on a.left_amt > 0.005
     where ${scope(session, f)}
     order by a.first_at limit ${MAX}`);
  return {
    columns: [
      { key: "job_no", label: "Job", href: "_href" }, { key: "status", label: "Status" }, { key: "customer", label: "Customer" }, { key: "mobile", label: "Mobile", kind: "mono" },
      { key: "taken", label: "Advance taken", kind: "money" }, { key: "left", label: "Still held", kind: "money" }, { key: "age", label: "Days held", kind: "int", noTotal: true },
    ],
    rows: rows.map((r) => ({ ...r, status: labels[String(r.status)] ?? r.status })),
    note: "Repair advances not yet set against a bill — they sit in the customer's wallet. A closed job with money still held usually needs a refund.",
  };
}

// ---------------------------------------------------------------- technician performance
async function technicianPerformance(session: Session, f: ReportFilters): Promise<ReportResult> {
  const db = await getDb();
  const showCost = can(session, "repair.view_part_cost");
  const rows = await db.execute<Row>(sql`
    with done as (
      select j.technician_id, count(*)::int as delivered, avg(${DAYS("j.created_at", "j.delivered_at")}) as turnaround,
             coalesce(sum(bm.labour), 0) as labour, coalesce(sum(bm.parts), 0) as parts, coalesce(sum(bm.cost), 0) as cost
        from repair_jobs j left join documents d on d.id = j.sale_document_id and d.status = 'final'
        ${BILL_MONEY}
       where ${scope(session, f)} and j.status = 'delivered' and ${window(f, "j.delivered_at")}
       group by j.technician_id),
    back as (
      select o.technician_id, count(*)::int as reentries
        from repair_jobs j join repair_jobs o on o.id = j.reopened_from_job_id
       where ${scope(session, f, "o")} and j.deleted_at is null and ${window(f, "j.created_at")}
       group by o.technician_id),
    openj as (
      select j.technician_id, count(*)::int as open_now from repair_jobs j where ${scope(session, f)} and j.status in ${OPEN_SQL} group by j.technician_id),
    techs as (select technician_id from done union select technician_id from back union select technician_id from openj)
    select ${TECH} as technician, coalesce(done.delivered, 0) as delivered, round(done.turnaround::numeric, 1) as turnaround,
           coalesce(done.labour, 0)::text as labour, coalesce(done.parts, 0)::text as parts, (coalesce(done.parts, 0) - coalesce(done.cost, 0))::text as part_profit,
           coalesce(back.reentries, 0) as reentries, coalesce(openj.open_now, 0) as open_now
      from techs left join done on done.technician_id is not distinct from techs.technician_id
      left join back on back.technician_id is not distinct from techs.technician_id
      left join openj on openj.technician_id is not distinct from techs.technician_id
      left join users u on u.id = techs.technician_id
     order by coalesce(done.delivered, 0) desc`);
  return {
    columns: [
      { key: "technician", label: "Technician" }, { key: "delivered", label: "Delivered", kind: "int" }, { key: "turnaround", label: "Avg days", kind: "qty", noTotal: true },
      { key: "labour", label: "Labour", kind: "money" }, { key: "parts", label: "Parts billed", kind: "money" }, ...(showCost ? [{ key: "part_profit", label: "Part profit", kind: "money" as const }] : []),
      { key: "reentries", label: "Came back", kind: "int" }, { key: "open_now", label: "Open now", kind: "int" },
    ],
    rows: showCost ? [...rows] : rows.map(({ part_profit: _p, ...r }) => r),
    note: "Delivered in the period, by the job's technician. Came back = warranty / re-entry jobs opened in the period against this technician's earlier jobs. Amounts before tax.",
  };
}

// ---------------------------------------------------------------- re-entry rate
async function reentryRate(session: Session, f: ReportFilters): Promise<ReportResult> {
  const db = await getDb();
  const byProblem = f.view === "problem";
  const key = byProblem ? sql`pr.problem` : TECH;
  const from = byProblem ? sql`cross join lateral unnest(case when cardinality(j.problems) = 0 then array['(none)'] else j.problems end) as pr(problem)` : sql``;
  const rows = await db.execute<Row>(sql`
    select ${key} as name, count(*)::int as delivered,
           count(*) filter (where exists (select 1 from repair_jobs b where b.reopened_from_job_id = j.id and b.deleted_at is null))::int as came_back,
           count(*) filter (where exists (select 1 from repair_jobs b where b.reopened_from_job_id = j.id and b.deleted_at is null and b.is_warranty))::int as warranty
      from repair_jobs j left join users u on u.id = j.technician_id ${from}
     where ${scope(session, f)} and j.status = 'delivered' and ${window(f, "j.delivered_at")}
     group by 1 order by 2 desc limit ${MAX}`);
  const out = rows.map((r: Row) => ({ ...r, rate: Number(r.delivered) ? ((Number(r.came_back) * 100) / Number(r.delivered)).toFixed(1) : null }));
  const d = rows.reduce((a, r) => a + Number(r.delivered), 0), b = rows.reduce((a, r) => a + Number(r.came_back), 0);
  return {
    columns: [{ key: "name", label: byProblem ? "Problem" : "Technician" }, { key: "delivered", label: "Delivered", kind: "int", noTotal: byProblem }, { key: "came_back", label: "Came back", kind: "int", noTotal: byProblem },
      { key: "warranty", label: "Under warranty", kind: "int", noTotal: byProblem }, { key: "rate", label: "Re-entry %", kind: "pct", noTotal: true }],
    rows: out,
    kpis: byProblem ? [] : [{ label: "Re-entry rate", value: d ? ((b * 100) / d).toFixed(1) : "0", kind: "pct", tone: b ? "amber" : "green", hint: `${b} of ${d} delivered jobs came back` }],
    note: byProblem ? "A job with several problems counts once under each, so the rows do not add up to the total." : "Jobs delivered in the period and whether the device came back later (any time up to now).",
  };
}

export const REPAIR_REPORTS: ReportDef[] = [
  { slug: "repair-jobs-summary", title: "Jobs summary", group: "sales", module: "repair", perm: "repair.report.own", defaultRange: "this_month", description: "Jobs received by status now, delivered, turnaround, overdue and came-back counts.", run: jobsSummary },
  { slug: "repair-profit", title: "Repair profit", group: "sales", module: "repair", perm: "repair.report.own", defaultRange: "this_month", description: "Per delivered job: labour, parts billed, part cost, profit and margin.", run: repairProfit },
  { slug: "repair-parts-used", title: "Parts used", group: "sales", module: "repair", perm: "repair.report.own", defaultRange: "this_month", description: "Parts that went into delivered jobs: quantity, billed and cost.", run: partsUsed },
  { slug: "repair-open-value", title: "Open jobs value", group: "sales", module: "repair", perm: "repair.report.own", dated: false, description: "Every job still in the shop: age, parts at cost, bill so far and advance held.", run: openJobsValue },
  { slug: "repair-advances", title: "Advances held", group: "sales", module: "repair", perm: "repair.report.own", dated: false, description: "Repair advances still in customers' wallets, with job and age.", run: advancesHeld },
  { slug: "repair-technicians", title: "Technician performance", group: "sales", module: "repair", perm: "repair.report.own", defaultRange: "this_month", description: "Per technician: delivered, turnaround, labour, part profit, came back and open jobs.", run: technicianPerformance },
  { slug: "repair-reentry", title: "Re-entry rate", group: "sales", module: "repair", perm: "repair.report.own", defaultRange: "quarter", description: "Delivered jobs that came back, by technician or by problem.",
    views: [{ value: "technician", label: "By technician", hint: "Per technician of the first job" }, { value: "problem", label: "By problem", hint: "Per problem chip" }], run: reentryRate },
];
export const getRepairReport = (slug: string) => REPAIR_REPORTS.find((r) => r.slug === slug) ?? null;
