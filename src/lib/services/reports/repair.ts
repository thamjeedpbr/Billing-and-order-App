import "server-only";
import { canSetTimeTargets } from "@/lib/services/branch-targets";
import { sql, type SQL } from "drizzle-orm";
import { getDb } from "@/lib/db/client";
import { can, type Session } from "@/lib/auth/session";
import type { ReportDef, ReportFilters, ReportResult, Row } from "@/lib/reports/types";
import { claimRowsSql } from "@/lib/services/repair-claims";
import { window, dateWindow, dayDate, locScope, n2, capRows } from "@/lib/reports/sql";
import { repairSettings, statusLabels, REPAIR_OPEN, REPAIR_STATUS_LABEL, type TimeTarget } from "@/lib/services/repair-settings";

/**
 * Repair reports (modules/repair.md §Reports), listed in the Reports hub under Repairs and run on `/reports/<slug>`.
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

/**
 * Per final bill: labour (non-stock lines), parts revenue (stock lines and outside parts), part cost (FIFO on its stock
 * movements plus what the outside parts cost — repair_line_costs). Revenue is after the job (bill) discount: each line
 * gives up the same share (1 − discount ÷ items total), as on the invoice. Alias `bm`.
 */
export const BILL_MONEY = sql`
  left join lateral (
    select coalesce(sum(dl.quantity * dl.unit_price_exc) filter (where not (p.manage_stock or p.stock_from_variation_id is not null) and rc.document_line_id is null), 0) * (case when d.subtotal > 0 then 1 - d.discount_amount / d.subtotal else 1 end) as labour,
           coalesce(sum(dl.quantity * dl.unit_price_exc) filter (where p.manage_stock or p.stock_from_variation_id is not null or rc.document_line_id is not null), 0) * (case when d.subtotal > 0 then 1 - d.discount_amount / d.subtotal else 1 end) as parts,
           coalesce((select sum(-m.quantity * coalesce(m.unit_cost, 0)) from stock_movements m where m.document_id = d.id and m.type in ('sale', 'sale_return')), 0)
             + coalesce(sum(dl.quantity * rc.unit_cost), 0) as cost
      from document_lines dl join products p on p.id = dl.product_id
      left join repair_line_costs rc on rc.document_line_id = dl.id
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
  const showCost = can(session, "repair.view_part_cost");
  const { rows, all, truncated, whole } = await capRows(f, sql`
    select j.job_no, '/repairs/' || j.id as _href, j.delivered_at::text as delivered, c.display_name as customer, ${TECH} as technician,
           trim(coalesce(j.brand, '') || ' ' || coalesce(j.model, '')) as device,
           bm.labour::text as labour, bm.parts::text as parts, bm.cost::text as cost, (bm.labour + bm.parts - bm.cost)::text as profit,
           case when bm.labour + bm.parts > 0 then round((bm.labour + bm.parts - bm.cost) * 100 / (bm.labour + bm.parts), 1) end as margin
      from repair_jobs j join contacts c on c.id = j.contact_id left join users u on u.id = j.technician_id
      join documents d on d.id = j.sale_document_id and d.status = 'final'
      ${BILL_MONEY}
     where ${scope(session, f)} and j.status = 'delivered' and ${window(f, "j.delivered_at")}
     order by j.delivered_at desc`, MAX, ["labour", "parts", "cost", "profit"]);
  const sum = (k: string) => all.reduce((a, r) => a + Number(r[k] ?? 0), 0);
  const rev = sum("labour") + sum("parts"), profit = sum("profit");
  return {
    columns: [
      { key: "job_no", label: "Job", href: "_href" }, { key: "delivered", label: "Delivered", kind: "datetime" }, { key: "customer", label: "Customer" }, { key: "device", label: "Device" },
      { key: "technician", label: "Technician" }, { key: "labour", label: "Labour", kind: "money" }, { key: "parts", label: "Parts billed", kind: "money" },
      ...(showCost ? [{ key: "cost", label: "Part cost", kind: "money" as const }, { key: "profit", label: "Profit", kind: "money" as const }, { key: "margin", label: "Margin %", kind: "pct" as const, noTotal: true }] : []),
    ],
    rows: showCost ? [...rows] : rows.map(({ cost: _c, profit: _p, margin: _m, ...r }) => r),
    truncated, whole,
    kpis: [
      { label: "Jobs delivered", value: String(all.length), kind: "int" },
      { label: "Labour", value: sum("labour").toFixed(2), kind: "money", tone: "blue" },
      { label: "Parts billed", value: sum("parts").toFixed(2), kind: "money" },
      ...(showCost ? [{ label: "Profit", value: profit.toFixed(2), kind: "money" as const, tone: (profit >= 0 ? "green" : "red") as "green" | "red", hint: rev > 0 ? `${((profit * 100) / rev).toFixed(1)}% margin` : undefined }] : []),
    ],
    note: "Delivered jobs in the period. Amounts before tax and after the job discount; part cost is the FIFO cost of the parts that left stock with the bill, plus what outside parts cost. Later sales returns on a job bill are not taken off here.",
  };
}

// ---------------------------------------------------------------- parts used
async function partsUsed(session: Session, f: ReportFilters): Promise<ReportResult> {
  const db = await getDb();
  const showCost = can(session, "repair.view_part_cost");
  const rows = await db.execute<Row>(sql`select * from (
    select p.name as product, '/products/' || p.id as _href, sum(dl.quantity)::text as qty, count(distinct j.id)::int as jobs,
           sum(dl.quantity * dl.unit_price_exc)::text as billed,
           coalesce(sum((select sum(-m.quantity * coalesce(m.unit_cost, 0)) from stock_movements m where m.document_line_id = dl.id and m.type = 'sale')), 0)::text as cost
      from repair_jobs j join documents d on d.id = j.sale_document_id and d.status = 'final'
      join document_lines dl on dl.document_id = d.id join products p on p.id = dl.product_id
     where ${scope(session, f)} and j.status = 'delivered' and ${window(f, "j.delivered_at")} and (p.manage_stock or p.stock_from_variation_id is not null)
       and not exists (select 1 from repair_line_costs rc where rc.document_line_id = dl.id)
     group by p.id, p.name
    union all
    -- outside parts (bought for the job, no stock): one row per name
    select coalesce(dl.description, 'Outside part') || ' (outside)' as product, null as _href, sum(dl.quantity)::text as qty, count(distinct j.id)::int as jobs,
           sum(dl.quantity * dl.unit_price_exc)::text as billed, sum(dl.quantity * rc.unit_cost)::text as cost
      from repair_jobs j join documents d on d.id = j.sale_document_id and d.status = 'final'
      join document_lines dl on dl.document_id = d.id join repair_line_costs rc on rc.document_line_id = dl.id
     where ${scope(session, f)} and j.status = 'delivered' and ${window(f, "j.delivered_at")}
     group by coalesce(dl.description, 'Outside part')
    ) x order by x.qty::numeric desc limit ${MAX}`);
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
           (coalesce((select sum(dl.quantity * v.purchase_price_exc) from document_lines dl join products p on p.id = dl.product_id join variations v on v.id = dl.variation_id
                      where dl.document_id = d.id and (p.manage_stock or p.stock_from_variation_id is not null)), 0)
            + coalesce((select sum(dl.quantity * rc.unit_cost) from document_lines dl join repair_line_costs rc on rc.document_line_id = dl.id where dl.document_id = d.id), 0))::text as parts_cost,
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

// ---------------------------------------------------------------- warranty claims
/**
 * Per bill line of a warranty job: what was billed and what it cost the shop. Part cost is the FIFO cost once the bill
 * is final, else the part's purchase price now; an outside part costs what was paid for it. `list_value` is the normal
 * price of a catalogue line (a service product or a part), so "given free" = list value − billed.
 */
const CLAIM_LINES = sql`
  select dl.id, dl.document_id, dl.product_id, dl.quantity, dl.description, p.name as product,
         (p.manage_stock or p.stock_from_variation_id is not null) as is_stock, rc.document_line_id is not null as is_outside,
         dl.quantity * dl.unit_price_exc as billed,
         case when p.sku like 'SVC-REPAIR-%' then null else dl.quantity * v.sell_price_exc end as list_value,
         case when rc.document_line_id is not null then dl.quantity * rc.unit_cost
              when p.manage_stock or p.stock_from_variation_id is not null then coalesce((select sum(-m.quantity * coalesce(m.unit_cost, 0)) from stock_movements m where m.document_line_id = dl.id and m.type = 'sale'), dl.quantity * v.purchase_price_exc)
              else 0 end as cost
    from document_lines dl join products p on p.id = dl.product_id join variations v on v.id = dl.variation_id
    left join repair_line_costs rc on rc.document_line_id = dl.id`;

/** Every time a repair warranty was claimed, fixed on the spot or as a new job, by claim date. */
async function claimHistory(session: Session, f: ReportFilters): Promise<ReportResult> {
  const db = await getDb();
  const from = sql`from ${claimRowsSql(session.business!.id, f.tz)} c join repair_jobs j on j.id = c.job_id`;
  const where = sql`${scope(session, f)} and ${dateWindow(f, "c.claimed_on")}`;
  const [k] = await db.execute<Row>(sql`select count(*)::int as claims, count(distinct c.job_id)::int as jobs, count(*) filter (where c.new_job_id is null)::int as spot ${from} where ${where}`);
  const { rows, truncated, whole } = await capRows(f, sql`
    select c.claimed_on::text as claimed_on, j.job_no, '/repairs/' || j.id as _href, ct.display_name as customer, trim(coalesce(j.brand, '') || ' ' || coalesce(j.model, '')) as device, j.imei,
           (select count(*) from ${claimRowsSql(session.business!.id, f.tz)} x where x.job_id = c.job_id and (x.claimed_on, x.created_at, coalesce(x.new_job_id, 0)) <= (c.claimed_on, c.created_at, coalesce(c.new_job_id, 0)))::int as claim_no,
           c.problem, coalesce(c.work_done, case when n.id is not null then 'New job ' || n.job_no end) as done, ${TECH} as technician
      ${from} join contacts ct on ct.id = j.contact_id left join repair_jobs n on n.id = c.new_job_id left join users u on u.id = j.technician_id
     where ${where} order by c.claimed_on desc, c.created_at desc, c.new_job_id desc nulls last`, MAX, []);
  return {
    columns: [{ key: "claimed_on", label: "Claimed on", kind: "date" }, { key: "job_no", label: "Job", href: "_href" }, { key: "customer", label: "Customer" }, { key: "device", label: "Item" }, { key: "imei", label: "Number" },
      { key: "claim_no", label: "Claim no.", kind: "int", noTotal: true }, { key: "problem", label: "Problem" }, { key: "done", label: "What was done" }, { key: "technician", label: "Technician" }],
    rows, truncated, whole,
    kpis: [{ label: "Claims", value: String(k?.claims ?? 0), kind: "int" }, { label: "Jobs claimed on", value: String(k?.jobs ?? 0), kind: "int" }, { label: "Fixed on the spot", value: String(k?.spot ?? 0), kind: "int" }],
    note: "Every claim on a repair warranty in the period, by the day it was claimed. Technician is the one on the first job. Claim no. counts the claims on that job.",
  };
}

async function warrantyClaims(session: Session, f: ReportFilters): Promise<ReportResult> {
  if (f.view === "history") return claimHistory(session, f);
  const db = await getDb();
  const showCost = can(session, "repair.view_part_cost");
  const where = sql`${scope(session, f)} and j.is_warranty and ${window(f, "j.created_at")}`;
  const note = "Warranty jobs taken in during the period: repairs that came back under warranty and claims on phones we sold. Labour given free = the normal price of the service lines less what was billed. Part cost is what the parts cost the shop (the stock cost once delivered). Amounts before tax.";
  const [k] = await db.execute<Row>(sql`
    select count(distinct j.id)::int as claims, count(distinct j.id) filter (where j.warranty_kind = 'product')::int as product_claims,
           coalesce(sum(l.cost) filter (where l.is_stock or l.is_outside), 0)::text as cost, coalesce(sum(l.billed), 0)::text as billed,
           coalesce(sum(greatest(l.list_value - l.billed, 0)) filter (where not l.is_stock and not l.is_outside), 0)::text as labour_free
      from repair_jobs j left join (${CLAIM_LINES}) l on l.document_id = j.sale_document_id where ${where}`);
  const kpis: ReportResult["kpis"] = [
    { label: "Warranty claims", value: String(k?.claims ?? 0), kind: "int", tone: Number(k?.claims ?? 0) > 0 ? "amber" : "green", hint: `${k?.product_claims ?? 0} on phones we sold` },
    { label: "Labour given free", value: n2(k?.labour_free ?? 0), kind: "money" },
    ...(showCost ? [{ label: "Parts at cost", value: n2(k?.cost ?? 0), kind: "money" as const, tone: "red" as const, hint: "What the parts cost the shop" }] : []),
    { label: "Billed to customers", value: n2(k?.billed ?? 0), kind: "money" },
  ];
  if (f.view === "part") {
    const rows = await db.execute<Row>(sql`
      select coalesce(case when l.is_outside then l.description || ' (outside)' end, l.product) as part, sum(l.quantity)::text as qty, count(distinct j.id)::int as jobs, sum(l.cost)::text as cost, sum(l.billed)::text as billed
        from repair_jobs j join (${CLAIM_LINES}) l on l.document_id = j.sale_document_id
       where ${where} and (l.is_stock or l.is_outside) group by 1 order by sum(l.cost) desc limit ${MAX}`);
    return { columns: [{ key: "part", label: "Part" }, { key: "qty", label: "Qty", kind: "qty" }, { key: "jobs", label: "Claims", kind: "int", noTotal: true }, ...(showCost ? [{ key: "cost", label: "Cost to the shop", kind: "money" as const }] : []), { key: "billed", label: "Billed", kind: "money" }],
      rows: showCost ? [...rows] : rows.map(({ cost: _c, ...r }) => r), kpis, note };
  }
  if (f.view === "technician") {
    // a repair that came back counts against the technician of the first job; a product claim against who works on it
    const rows = await db.execute<Row>(sql`
      select ${TECH} as technician, count(distinct j.id)::int as claims, coalesce(sum(l.cost) filter (where l.is_stock or l.is_outside), 0)::text as cost, coalesce(sum(l.billed), 0)::text as billed,
             coalesce(sum(greatest(l.list_value - l.billed, 0)) filter (where not l.is_stock and not l.is_outside), 0)::text as labour_free
        from repair_jobs j left join repair_jobs o on o.id = j.reopened_from_job_id left join users u on u.id = coalesce(o.technician_id, j.technician_id)
        left join (${CLAIM_LINES}) l on l.document_id = j.sale_document_id
       where ${where} group by 1 order by 2 desc limit ${MAX}`);
    return { columns: [{ key: "technician", label: "Technician" }, { key: "claims", label: "Claims", kind: "int" }, { key: "labour_free", label: "Labour given free", kind: "money" }, ...(showCost ? [{ key: "cost", label: "Parts at cost", kind: "money" as const }] : []), { key: "billed", label: "Billed", kind: "money" }],
      rows: showCost ? [...rows] : rows.map(({ cost: _c, ...r }) => r), kpis, note: `${note} A repair that came back is counted for the technician of the first job.` };
  }
  const labels = statusLabels(repairSettings(session.business!.settings));
  const { rows, truncated, whole } = await capRows(f, sql`
    select j.job_no, '/repairs/' || j.id as _href, j.created_at::text as received, c.display_name as customer, trim(coalesce(j.brand, '') || ' ' || coalesce(j.model, '')) as device,
           case when j.warranty_kind = 'product' then 'Phone we sold' else 'Repair came back' end as claim, o.job_no as first_job, ${TECH} as technician, j.status,
           coalesce(x.labour_free, 0)::text as labour_free, coalesce(x.cost, 0)::text as cost, coalesce(x.billed, 0)::text as billed
      from repair_jobs j join contacts c on c.id = j.contact_id left join repair_jobs o on o.id = j.reopened_from_job_id left join users u on u.id = j.technician_id
      left join lateral (select sum(l.cost) filter (where l.is_stock or l.is_outside) as cost, sum(l.billed) as billed, sum(greatest(l.list_value - l.billed, 0)) filter (where not l.is_stock and not l.is_outside) as labour_free
                           from (${CLAIM_LINES}) l where l.document_id = j.sale_document_id) x on true
     where ${where} order by j.created_at desc`, MAX, ["labour_free", "cost", "billed"]);
  return {
    columns: [{ key: "job_no", label: "Job", href: "_href" }, { key: "received", label: "Came in", kind: "datetime" }, { key: "customer", label: "Customer" }, { key: "device", label: "Device" }, { key: "claim", label: "Claim" },
      { key: "first_job", label: "First job" }, { key: "technician", label: "Technician" }, { key: "status", label: "Status" }, { key: "labour_free", label: "Labour given free", kind: "money" },
      ...(showCost ? [{ key: "cost", label: "Parts at cost", kind: "money" as const }] : []), { key: "billed", label: "Billed", kind: "money" }],
    rows: rows.map((r) => { const o: Row = { ...r, status: labels[String(r.status)] ?? r.status }; if (!showCost) delete o.cost; return o; }), truncated, whole, kpis, note,
  };
}

// ---------------------------------------------------------------- warranty expiring
async function warrantyExpiring(session: Session, f: ReportFilters): Promise<ReportResult> {
  const db = await getDb();
  const days = f.view === "30" ? 30 : f.view === "90" ? 90 : 7;
  const today = sql`(now() at time zone ${f.tz})::date`;
  const rows = await db.execute<Row>(sql`select * from (
    select j.job_no, '/repairs/' || j.id as _href, j.delivered_at::text as delivered, c.display_name as customer, c.mobile, trim(coalesce(j.brand, '') || ' ' || coalesce(j.model, '')) as device,
           'Whole repair' as covers, j.warranty_until::text as until, (j.warranty_until - ${today})::int as days_left, j.warranty_note as note
      from repair_jobs j join contacts c on c.id = j.contact_id
     where ${scope(session, f)} and j.status = 'delivered' and j.warranty_until >= ${today} and j.warranty_until <= ${today} + ${days}::int
    union all
    select j.job_no, '/repairs/' || j.id, j.delivered_at::text, c.display_name, c.mobile, trim(coalesce(j.brand, '') || ' ' || coalesce(j.model, '')),
           'Part: ' || coalesce(dl.description, p.name), w.warranty_until::text, (w.warranty_until - ${today})::int, null
      from repair_jobs j join contacts c on c.id = j.contact_id join repair_line_warranties w on w.job_id = j.id
      join document_lines dl on dl.id = w.document_line_id join products p on p.id = dl.product_id
     where ${scope(session, f)} and j.status = 'delivered' and w.warranty_until >= ${today} and w.warranty_until <= ${today} + ${days}::int
    ) x order by x.until, x.job_no limit ${MAX}`);
  return {
    columns: [{ key: "job_no", label: "Job", href: "_href" }, { key: "delivered", label: "Delivered", kind: "datetime" }, { key: "customer", label: "Customer" }, { key: "mobile", label: "Mobile", kind: "mono" }, { key: "device", label: "Device" },
      { key: "covers", label: "Covers" }, { key: "until", label: "Warranty till", kind: "date" }, { key: "days_left", label: "Days left", kind: "int", noTotal: true }, { key: "note", label: "Warranty note" }],
    rows: [...rows], totals: null,
    kpis: [{ label: `Ending in ${days} days`, value: String(rows.length), kind: "int", tone: rows.length ? "amber" : "green" }, { label: "Ending today", value: String(rows.filter((r) => Number(r.days_left) === 0).length), kind: "int" }],
    note: "Delivered jobs whose repair warranty — or a fitted part's own warranty — ends soon. Call the customer before it ends.",
  };
}

// ---------------------------------------------------------------- daily trend
async function dailyTrend(session: Session, f: ReportFilters): Promise<ReportResult> {
  const db = await getDb();
  const rows = await db.execute<Row>(sql`
    with r as (select ${dayDate(f, "j.created_at")} as day, count(*)::int as n from repair_jobs j where ${scope(session, f)} and ${window(f, "j.created_at")} group by 1),
         d as (select ${dayDate(f, "j.delivered_at")} as day, count(*)::int as n, coalesce(sum(doc.grand_total), 0) as value
                 from repair_jobs j left join documents doc on doc.id = j.sale_document_id and doc.status = 'final'
                where ${scope(session, f)} and j.status = 'delivered' and ${window(f, "j.delivered_at")} group by 1),
         -- the day it was cancelled or returned, from its history: a later note or edit moves updated_at, not this
         x as (select ${dayDate(f, "e.at")} as day, count(*)::int as n from repair_jobs j
                 cross join lateral (select coalesce((select max(h.at) from repair_status_events h where h.job_id = j.id and h.to_status = j.status and h.from_status is distinct from h.to_status), j.updated_at, j.created_at) as at) e
                where ${scope(session, f)} and j.status in ('cancelled','returned_unrepaired') and ${window(f, "e.at")} group by 1),
         days as (select day from r union select day from d union select day from x)
    select days.day::text as day, coalesce(r.n, 0) as received, coalesce(d.n, 0) as delivered, coalesce(x.n, 0) as closed, coalesce(d.value, 0)::text as billed
      from days left join r on r.day = days.day left join d on d.day = days.day left join x on x.day = days.day
     order by days.day desc limit ${MAX}`);
  const sum = (key: string) => rows.reduce((a, r) => a + Number(r[key] ?? 0), 0);
  return {
    columns: [{ key: "day", label: "Day", kind: "date" }, { key: "received", label: "Received", kind: "int" }, { key: "delivered", label: "Delivered", kind: "int" }, { key: "closed", label: "Cancelled / returned", kind: "int" }, { key: "billed", label: "Billed on delivery", kind: "money" }],
    rows: [...rows],
    kpis: [{ label: "Received", value: String(sum("received")), kind: "int", tone: "blue" }, { label: "Delivered", value: String(sum("delivered")), kind: "int", tone: "green" },
      { label: "Net in shop", value: String(sum("received") - sum("delivered") - sum("closed")), kind: "int", hint: "Received − delivered − cancelled / returned" }],
    note: "One row per day with any movement: devices taken in, handed back, and jobs cancelled or returned. Billed includes tax.",
  };
}

// ---------------------------------------------------------------- ageing of open jobs
async function openAgeing(session: Session, f: ReportFilters): Promise<ReportResult> {
  const db = await getDb();
  const age = sql`floor(${DAYS("j.created_at", "now()")})`;
  const bucket = sql`case when ${age} <= 7 then '0-7 days' when ${age} <= 14 then '8-14 days' when ${age} <= 30 then '15-30 days' else 'More than 30 days' end`;
  if (f.view === "jobs") {
    const labels = statusLabels(repairSettings(session.business!.settings));
    const rows = await db.execute<Row>(sql`
      select j.job_no, '/repairs/' || j.id as _href, ${bucket} as bucket, ${age}::int as age, j.status, c.display_name as customer, c.mobile, trim(coalesce(j.brand, '') || ' ' || coalesce(j.model, '')) as device,
             ${TECH} as technician, j.promised_at::text as promised, coalesce(d.grand_total, 0)::text as bill
        from repair_jobs j join contacts c on c.id = j.contact_id left join users u on u.id = j.technician_id left join documents d on d.id = j.sale_document_id
       where ${scope(session, f)} and j.status in ${OPEN_SQL} order by j.created_at limit ${MAX}`);
    return {
      columns: [{ key: "job_no", label: "Job", href: "_href" }, { key: "age", label: "Days in shop", kind: "int", noTotal: true }, { key: "bucket", label: "Age" }, { key: "status", label: "Status" }, { key: "customer", label: "Customer" },
        { key: "mobile", label: "Mobile", kind: "mono" }, { key: "device", label: "Device" }, { key: "technician", label: "Technician" }, { key: "promised", label: "Promised", kind: "datetime" }, { key: "bill", label: "Bill so far", kind: "money" }],
      rows: rows.map((r) => ({ ...r, status: labels[String(r.status)] ?? r.status })), note: "Every job still in the shop, oldest first.",
    };
  }
  const rows = await db.execute<Row>(sql`
    select ${bucket} as bucket, min(${age})::int as _o, count(*)::int as jobs, count(*) filter (where j.status = 'waiting_parts')::int as waiting_parts, count(*) filter (where j.status = 'waiting_approval')::int as waiting_approval,
           count(*) filter (where j.status = 'ready')::int as ready, count(*) filter (where j.status <> 'ready' and j.promised_at < now())::int as overdue, coalesce(sum(d.grand_total), 0)::text as bill
      from repair_jobs j left join documents d on d.id = j.sale_document_id
     where ${scope(session, f)} and j.status in ${OPEN_SQL} group by 1 order by 2`);
  const total = rows.reduce((a, r) => a + Number(r.jobs), 0);
  const old = rows.filter((r) => String(r.bucket).startsWith("More")).reduce((a, r) => a + Number(r.jobs), 0);
  return {
    columns: [{ key: "bucket", label: "In the shop for" }, { key: "jobs", label: "Jobs", kind: "int" }, { key: "waiting_parts", label: "Waiting for parts", kind: "int" }, { key: "waiting_approval", label: "Waiting approval", kind: "int" },
      { key: "ready", label: "Ready, not collected", kind: "int" }, { key: "overdue", label: "Overdue", kind: "int" }, { key: "bill", label: "Bill so far", kind: "money" }],
    rows: rows.map(({ _o, ...r }) => r),
    kpis: [{ label: "In shop now", value: String(total), kind: "int" }, { label: "More than 30 days", value: String(old), kind: "int", tone: old ? "red" : "green" }],
    note: "Open jobs now, by how long the device has been in the shop (from the day it came in).",
  };
}

// ---------------------------------------------------------------- every item, by its number
/**
 * One row per item: when it came in, who worked on it, what was done and fitted, when it was ready and handed back.
 * Grouped by branch. The view picks which date the period is about. Days to repair are calendar days on the shop's
 * clock, came in → ready (→ delivered when it was never marked ready).
 */
async function repairItems(session: Session, f: ReportFilters): Promise<ReportResult> {
  const showCost = can(session, "repair.view_part_cost");
  const at = f.view === "ready" ? "j.ready_at" : f.view === "delivered" ? "j.delivered_at" : "j.created_at";
  const day = (c: string) => sql`(${sql.raw(c)} at time zone ${f.tz})::date`;
  const qty = sql`case when l.quantity <> 1 then ' × ' || trim_scale(l.quantity) else '' end`;
  const { rows, all, truncated, whole } = await capRows(f, sql`
    select loc.name as branch, j.job_no, '/repairs/' || j.id as _href, j.created_at::text as received, coalesce(j.imei, '') as imei, coalesce(j.ref_no, '') as ref_no, coalesce(j.notes, '') as comment, trim(coalesce(j.brand, '') || ' ' || coalesce(j.model, '')) as device,
           c.display_name as customer, array_to_string(j.problems, ', ') as problem, ${TECH} as engineer, j.status, x.work, x.parts, j.ready_at::text as ready, j.delivered_at::text as delivered,
           ${day("coalesce(j.ready_at, j.delivered_at)")} - ${day("j.created_at")} as days,
           coalesce(x.cost, 0)::text as cost, case when d.status = 'final' then d.doc_no end as invoice, case when d.status = 'final' then d.grand_total end::text as billed
      from repair_jobs j join locations loc on loc.id = j.location_id join contacts c on c.id = j.contact_id left join users u on u.id = j.technician_id
      left join documents d on d.id = j.sale_document_id
      left join lateral (select string_agg(coalesce(l.description, l.product) || ${qty}, ', ' order by l.id) filter (where not l.is_stock and not l.is_outside) as work,
                                string_agg(coalesce(l.description, l.product) || ${qty}, ', ' order by l.id) filter (where l.is_stock or l.is_outside) as parts,
                                sum(l.cost) filter (where l.is_stock or l.is_outside) as cost
                           from (${CLAIM_LINES}) l where l.document_id = j.sale_document_id) x on true
     where ${scope(session, f)} and ${window(f, at)}
     order by loc.name, loc.id, ${sql.raw(at)}, j.id`, MAX, ["days", "cost", "billed", "ready", "delivered"]);
  const settings = repairSettings(session.business!.settings), labels = statusLabels(settings);
  const took = all.flatMap((r) => (r.days == null ? [] : [Number(r.days)]));
  return {
    columns: [
      { key: "branch", label: "Branch", group: true }, { key: "job_no", label: "Job", href: "_href" }, { key: "received", label: "Received", kind: "datetime" }, { key: "imei", label: "IMEI / serial no.", kind: "mono" },
      ...(settings.refLabel ? [{ key: "ref_no", label: settings.refLabel, kind: "mono" as const }] : []), { key: "device", label: "Item" }, { key: "customer", label: "Customer" }, { key: "problem", label: "Problem" }, { key: "comment", label: "Comment" }, { key: "engineer", label: "Engineer" }, { key: "status", label: "Status" }, { key: "work", label: "Work done" }, { key: "parts", label: "Parts used" },
      { key: "ready", label: "Ready", kind: "datetime" }, { key: "delivered", label: "Delivered", kind: "datetime" }, { key: "days", label: "Days to repair", kind: "int", noTotal: true, blank: true },
      ...(showCost ? [{ key: "cost", label: "Part cost", kind: "money" as const }] : []), { key: "invoice", label: "Invoice", kind: "mono" }, { key: "billed", label: "Invoice amount", kind: "money", blank: true },
    ],
    rows: rows.map((r) => { const o: Row = { ...r, status: labels[String(r.status)] ?? r.status }; if (!showCost) delete o.cost; return o; }), truncated, whole,
    kpis: [
      { label: "Items", value: String(all.length), kind: "int", tone: "blue" },
      { label: "Ready or delivered", value: String(took.length), kind: "int", tone: "green" },
      { label: "Avg days to repair", value: took.length ? (took.reduce((a, n) => a + n, 0) / took.length).toFixed(1) : "—", kind: "text", hint: "Received → ready" },
      { label: "Invoiced", value: all.reduce((a, r) => a + Number(r.billed ?? 0), 0).toFixed(2), kind: "money" },
    ],
    note: "Every item taken in for repair. Days to repair are counted from the day it came in to the day it was ready. The invoice amount includes tax and is there once the item is delivered. Part cost is what the parts cost the shop.",
  };
}

/**
 * How fast each branch repairs (modules/repair.md §Repair time): items that became ready in the period, by calendar days
 * on the shop's clock from the day they came in, against the two targets of Settings › Branch targets. An item handed
 * back without being marked ready counts from its delivery; cancelled and returned ones don't count.
 */
async function repairTime(session: Session, f: ReportFilters): Promise<ReportResult> {
  const db = await getDb(), [a, b] = repairSettings(session.business!.settings).timeTargets as [TimeTarget, TimeTarget];
  const days = sql`((coalesce(j.ready_at, j.delivered_at) at time zone ${f.tz})::date - (j.created_at at time zone ${f.tz})::date)`;
  const got = await db.execute<Row>(sql`
    select loc.name as branch, count(*)::int as done, count(*) filter (where ${days} <= ${a.days})::int as fast, count(*) filter (where ${days} <= ${b.days})::int as ok, coalesce(sum(${days}), 0)::int as days
      from repair_jobs j join locations loc on loc.id = j.location_id
     where ${scope(session, f)} and j.status in ('ready', 'delivered') and ${window(f, "coalesce(j.ready_at, j.delivered_at)")}
     group by loc.id, loc.name order by loc.name, loc.id`);
  const cell = (key: string, n: number, done: number, target: number) => { const p = (n * 100) / done; return { [key]: p.toFixed(1), [`${key}_mark`]: target, [`${key}_note`]: `${n} job${n === 1 ? "" : "s"}`, [`${key}_bad`]: Math.round(p) < target ? 1 : 0 }; };
  const line = (done: number, fast: number, ok: number, d: number): Row => ({ done, ...cell("fast", fast, done, a.pct), ...cell("ok", ok, done, b.pct), later: done - ok, avg: (d / done).toFixed(1) });
  const sum = (k: string) => got.reduce((n, r) => n + Number(r[k]), 0);
  const all = got.length ? line(sum("done"), sum("fast"), sum("ok"), sum("days")) : null;
  const within = (n: number) => `Within ${n} day${n === 1 ? "" : "s"}`;
  return {
    columns: [
      { key: "branch", label: "Branch" }, { key: "done", label: "Completed", kind: "int", figure: true },
      { key: "fast", label: `${within(a.days)} (target ${a.pct}%)`, kind: "bar", noTotal: true }, { key: "ok", label: `${within(b.days)} (target ${b.pct}%)`, kind: "bar", noTotal: true },
      { key: "later", label: "Later", kind: "int" }, { key: "avg", label: "Average days", kind: "qty", noTotal: true },
    ],
    rows: got.map((r) => ({ branch: r.branch, ...line(Number(r.done), Number(r.fast), Number(r.ok), Number(r.days)) })),
    totals: all,
    kpis: all ? [
      { label: "Completed", value: String(all.done), kind: "int", tone: "blue" },
      { label: within(a.days), value: `${Math.round(Number(all.fast))}%`, kind: "text", tone: all.fast_bad ? "red" : "green", hint: `target ${a.pct}%` },
      { label: within(b.days), value: `${Math.round(Number(all.ok))}%`, kind: "text", tone: all.ok_bad ? "red" : "green", hint: `target ${b.pct}%` },
      { label: "Average days", value: String(all.avg), kind: "text", hint: "Received → ready" },
    ] : [],
    note: `Items that became ready in these dates, counted from the day they came in to the day they were ready. An item that moved to another branch counts for the branch that has it now. Below the target is red. ${canSetTimeTargets(session) ? "Change the targets in Settings › Locations › Branch targets." : ""}`.trim(),
  };
}

export const REPAIR_REPORTS: ReportDef[] = [
  { slug: "repair-items", title: "Repairs by IMEI", group: "repair", module: "repair", perm: "repair.report.own|repair.report.all", defaultRange: "this_month", description: "Every item by branch: IMEI, received, engineer, work done, parts used, ready, delivered, days taken and invoice amount.",
    views: [{ value: "received", label: "By date received", hint: "Items that came in during the period" }, { value: "ready", label: "By date ready", hint: "Items that became ready in the period" }, { value: "delivered", label: "By date delivered", hint: "Items handed back in the period" }], run: repairItems },
  { slug: "repair-time", title: "Repair time by branch", group: "repair", module: "repair", perm: "repair.report.own|repair.report.all", defaultRange: "this_month", description: "Per branch: items completed, how many within each target time, how many later and the average days.", run: repairTime },
  { slug: "repair-jobs-summary", title: "Jobs summary", group: "repair", module: "repair", perm: "repair.report.own|repair.report.all", defaultRange: "this_month", description: "Jobs received by status now, delivered, turnaround, overdue and came-back counts.", run: jobsSummary },
  { slug: "repair-profit", title: "Repair profit", group: "repair", module: "repair", perm: "repair.report.own|repair.report.all", defaultRange: "this_month", description: "Per delivered job: labour, parts billed, part cost, profit and margin.", run: repairProfit },
  { slug: "repair-parts-used", title: "Parts used", group: "repair", module: "repair", perm: "repair.report.own|repair.report.all", defaultRange: "this_month", description: "Parts that went into delivered jobs: quantity, billed and cost.", run: partsUsed },
  { slug: "repair-open-value", title: "Open jobs value", group: "repair", module: "repair", perm: "repair.report.own|repair.report.all", dated: false, description: "Every job still in the shop: age, parts at cost, bill so far and advance held.", run: openJobsValue },
  { slug: "repair-advances", title: "Advances held", group: "repair", module: "repair", perm: "repair.report.own|repair.report.all", dated: false, description: "Repair advances still in customers' wallets, with job and age.", run: advancesHeld },
  { slug: "repair-technicians", title: "Technician performance", group: "repair", module: "repair", perm: "repair.report.own|repair.report.all", defaultRange: "this_month", description: "Per technician: delivered, turnaround, labour, part profit, came back and open jobs.", run: technicianPerformance },
  { slug: "repair-reentry", title: "Re-entry rate", group: "repair", module: "repair", perm: "repair.report.own|repair.report.all", defaultRange: "quarter", description: "Delivered jobs that came back, by technician or by problem.",
    views: [{ value: "technician", label: "By technician", hint: "Per technician of the first job" }, { value: "problem", label: "By problem", hint: "Per problem chip" }], run: reentryRate },
  { slug: "repair-warranty-claims", title: "Warranty claims", group: "repair", module: "repair", perm: "repair.report.own|repair.report.all", defaultRange: "this_month", description: "Warranty jobs in the period: labour given free and what the parts cost the shop, per job, technician or part.",
    views: [{ value: "jobs", label: "By job", hint: "One row per warranty job" }, { value: "technician", label: "By technician", hint: "Technician of the first job" }, { value: "part", label: "By part", hint: "Parts used on warranty jobs" }, { value: "history", label: "Claim history", hint: "Every claim with its date, also those fixed on the spot" }], run: warrantyClaims },
  { slug: "repair-warranty-expiring", title: "Warranty expiring", group: "repair", module: "repair", perm: "repair.report.own|repair.report.all", dated: false, description: "Delivered jobs whose repair or part warranty ends in the next 7, 30 or 90 days.",
    views: [{ value: "7", label: "Next 7 days", hint: "Ending this week" }, { value: "30", label: "Next 30 days", hint: "Ending this month" }, { value: "90", label: "Next 90 days", hint: "Ending this quarter" }], run: warrantyExpiring },
  { slug: "repair-daily-trend", title: "Daily trend", group: "repair", module: "repair", perm: "repair.report.own|repair.report.all", defaultRange: "this_month", description: "Per day: devices received, delivered and cancelled / returned.", run: dailyTrend },
  { slug: "repair-ageing", title: "Open jobs ageing", group: "repair", module: "repair", perm: "repair.report.own|repair.report.all", dated: false, description: "Jobs still in the shop by age: 0-7, 8-14, 15-30 and more than 30 days.",
    views: [{ value: "buckets", label: "By age", hint: "Counts per age band" }, { value: "jobs", label: "Job list", hint: "Every open job, oldest first" }], run: openAgeing },
];
export const getRepairReport = (slug: string) => REPAIR_REPORTS.find((r) => r.slug === slug) ?? null;
