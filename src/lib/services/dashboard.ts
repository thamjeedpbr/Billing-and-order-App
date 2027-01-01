import "server-only";
import { dayStartOf, shopDay } from "@/lib/dates";
import { stockValueTotal } from "./stock-value";
import { sql, type SQL } from "drizzle-orm";
import { getDb } from "@/lib/db/client";
import { seesAllBranches } from "@/lib/auth/locations";
import { can, type Session } from "@/lib/auth/session";
import { localDate, resolveRange } from "@/lib/reports/range";
import { REAL_MONEY, window, locScope, dayClock } from "@/lib/reports/sql";
import { COGS_AT, COGS_FROM, COGS_LIVE, DISC_EXC, OUTSIDE_COST, SALE_CHARGES } from "./reports/profit";
import { num, type SPRec } from "@/lib/list-params";
import type { RangeKey, ReportFilters } from "@/lib/reports/types";

/**
 * modules/dashboard.md — one server function per widget. Every figure follows the report that owns it (same
 * documents, same statuses, same local-midnight windows and location scope), so a tile and its "view report" link
 * always agree: sales = final sales − final sale returns; receivable / payable = what is still open on final invoices
 * / received bills (ageing reports); stock value = open FIFO batches, else level × purchase price (stock value report);
 * gross profit = net sales exc tax − invoice discounts − money-only credit notes + round-off + charges collected − FIFO cost of goods − repair outside parts (the profit & loss gross profit).
 */

type Row = Record<string, string | number | null>;
const bidOf = (s: Session) => s.business!.id;
const tzOf = (s: Session) => s.business!.timeZone ?? "Asia/Kolkata";

export const DASH_RANGES: RangeKey[] = ["today", "week", "month", "this_month", "quarter", "fy"];

/** Dashboard URL → the filters every widget shares (range drives the chart and top lists; location drives all). */
export function dashFilters(session: Session, sp: SPRec): ReportFilters {
  const b = session.business!; const tz = tzOf(session), dayStart = dayStartOf(b), today = shopDay(new Date(), tz, dayStart);
  const r = resolveRange(sp, tz, b.fyStartMonth ?? 4, "month", dayStart);
  // Custom windows are capped so the chart never draws years of bars.
  const range = r.range === "all" || !r.from ? { from: localDate(tz, 29, Date.now() - dayStart * 3_600_000), to: today, range: "month" as const } : r;
  const loc = num(sp, "locationId");
  const allLoc = seesAllBranches(session);
  return { ...range, to: range.to || today, locationId: loc && (allLoc || session.locationIds.includes(loc)) ? loc : null, params: {}, tz, dayStart, sort: "", view: "", q: "" };
}

/** Which widgets / tiles this user may see: the dashboard.widget.* key AND the permission of the data behind it. */
export function dashAccess(s: Session) {
  const sales = can(s, "sale.view_all") || can(s, "report.sales");
  const receivable = can(s, "report.ageing_receivable") || can(s, "contact.customer.view_all");
  const payable = can(s, "report.ageing_payable") || can(s, "contact.supplier.view_all");
  return {
    kpis: can(s, "dashboard.widget.kpis"),
    tiles: {
      sales, receivable, payable,
      purchases: can(s, "purchase.view_all") || can(s, "report.purchases"),
      expenses: can(s, "expense.view_all") || can(s, "report.expenses"),
      stockValue: can(s, "report.stock_value"),
      profit: can(s, "report.profit_loss"),
    },
    revenue: can(s, "dashboard.widget.revenue") && sales,
    credit: can(s, "dashboard.widget.credit") && can(s, "report.ageing_receivable"),
    dues: can(s, "dashboard.widget.dues") && (receivable || payable),
    stock: can(s, "dashboard.widget.stock") && (can(s, "report.stock") || can(s, "stock.view")),
    recent: can(s, "dashboard.widget.recent") && (can(s, "sale.view_all") || can(s, "purchase.view_all") || can(s, "expense.view_all")),
    top: can(s, "dashboard.widget.top") && (can(s, "report.sales_items") || can(s, "report.sales")),
    system: can(s, "dashboard.widget.system") && (can(s, "settings.jobs.view") || can(s, "cash_register.view_all")),
  };
}
export type DashAccess = ReturnType<typeof dashAccess>;

const at = (f: ReportFilters, from: string, to: string): ReportFilters => ({ ...f, from, to });
const BILLED = sql`('received', 'partially_received')`;

/** Net sales (sales − returns, grand total) for a window. */
const netSales = (s: Session, f: ReportFilters) => sql`(select coalesce(sum(case when d.type = 'sale' then d.grand_total else -d.grand_total end), 0)
  from documents d where d.business_id = ${bidOf(s)} and d.type in ('sale', 'sale_return') and d.status = 'final' and ${window(f, "d.doc_date")} and ${locScope(s, f, "d.location_id")})`;
const invoiceCount = (s: Session, f: ReportFilters) => sql`(select count(*)::int
  from documents d where d.business_id = ${bidOf(s)} and d.type = 'sale' and d.status = 'final' and ${window(f, "d.doc_date")} and ${locScope(s, f, "d.location_id")})`;
const docTotal = (s: Session, f: ReportFilters, type: string, statuses: SQL) => sql`(select coalesce(sum(d.grand_total), 0)
  from documents d where d.business_id = ${bidOf(s)} and d.type = ${type} and d.asset_ledger_id is null and d.status in ${statuses} and ${window(f, "d.doc_date")} and ${locScope(s, f, "d.location_id")})`;
const openTotal = (s: Session, f: ReportFilters, billed: SQL) => sql`(select coalesce(sum(d.grand_total - d.paid_total), 0)
  from documents d where d.business_id = ${bidOf(s)} and ${billed} and d.grand_total - d.paid_total > 0.005 and ${locScope(s, f, "d.location_id")})`;
const CUST_BILLED = sql`d.type = 'sale' and d.status = 'final'`;
const SUPP_BILLED = sql`d.type = 'purchase' and d.status in ${BILLED}`;

function grossProfit(s: Session, f: ReportFilters) {
  const docs = sql`d.business_id = ${bidOf(s)} and d.type in ('sale', 'sale_return') and d.status = 'final' and ${window(f, "d.doc_date")} and ${locScope(s, f, "d.location_id")}`;
  const SIGN = sql`(case when d.type = 'sale_return' then -1 else 1 end)`;
  return sql`(
    (select coalesce(sum(${SIGN} * dl.quantity * dl.unit_price_exc), 0) from document_lines dl join documents d on d.id = dl.document_id where ${docs})
    - (select coalesce(sum(${SIGN} * (${DISC_EXC} - d.round_off - ${SALE_CHARGES}) + (case when d.meta->>'moneyOnly' = 'true' then d.subtotal else 0 end)), 0) from documents d where ${docs})
    - ${OUTSIDE_COST(sql`d.status = 'final' and d.business_id = ${bidOf(s)} and ${window(f, "d.doc_date")} and ${locScope(s, f, "d.location_id")}`)}
    - (select coalesce(sum(-m.quantity * coalesce(m.unit_cost, 0)), 0) from ${COGS_FROM}
        where m.business_id = ${bidOf(s)} and m.type in ('sale', 'sale_return') and ${COGS_LIVE} and ${window(f, COGS_AT)} and ${locScope(s, f, "m.location_id")}))`;
}

/** The stock ledger's value in scope — the same figure as the books and the stock report (stock-value.ts, review H10). */
function stockValue(s: Session, f: ReportFilters) {
  return stockValueTotal(bidOf(s), locScope(s, f, "m.location_id"));
}

/** Same calendar stretch one month back (1st → same day, clamped to that month's length). */
function prevMonthToDate(today: string) {
  const [y, m, d] = today.split("-").map(Number) as [number, number, number];
  const py = m === 1 ? y - 1 : y, pm = m === 1 ? 12 : m - 1;
  const last = new Date(Date.UTC(py, pm, 0)).getUTCDate();
  const mm = String(pm).padStart(2, "0");
  return { from: `${py}-${mm}-01`, to: `${py}-${mm}-${String(Math.min(d, last)).padStart(2, "0")}` };
}

// ---------------------------------------------------------------- KPI tiles
export type DashKpis = {
  today: string | null; todayCount: number | null; yesterday: string | null; month: string | null; prevMonth: string | null;
  purchases: string | null; expenses: string | null; profit: string | null; receivable: string | null; payable: string | null; stockValue: string | null;
};
export async function dashKpis(session: Session, f: ReportFilters, t: DashAccess["tiles"]): Promise<DashKpis> {
  const db = await getDb();
  const base = Date.now() - (f.dayStart ?? 0) * 3_600_000, today = localDate(f.tz, 0, base), yesterday = localDate(f.tz, 1, base), monthStart = `${today.slice(0, 7)}-01`;
  const T = at(f, today, today), Y = at(f, yesterday, yesterday), M = at(f, monthStart, today), P = at(f, prevMonthToDate(today).from, prevMonthToDate(today).to);
  const off = sql`null`;
  const [r] = await db.execute<Row>(sql`select
    ${t.sales ? netSales(session, T) : off} as today, ${t.sales ? invoiceCount(session, T) : off} as today_count,
    ${t.sales ? netSales(session, Y) : off} as yesterday,
    ${t.sales ? netSales(session, M) : off} as month, ${t.sales ? netSales(session, P) : off} as prev_month,
    ${t.purchases ? docTotal(session, M, "purchase", BILLED) : off} as purchases,
    ${t.expenses ? docTotal(session, M, "expense", sql`('final')`) : off} as expenses,
    ${t.profit ? grossProfit(session, M) : off} as profit,
    ${t.receivable ? openTotal(session, f, CUST_BILLED) : off} as receivable,
    ${t.payable ? openTotal(session, f, SUPP_BILLED) : off} as payable,
    ${t.stockValue ? stockValue(session, f) : off} as stock_value`);
  const str = (v: unknown) => (v == null ? null : String(v));
  return {
    today: str(r?.today), todayCount: r?.today_count == null ? null : Number(r.today_count), yesterday: str(r?.yesterday),
    month: str(r?.month), prevMonth: str(r?.prev_month), purchases: str(r?.purchases), expenses: str(r?.expenses), profit: str(r?.profit),
    receivable: str(r?.receivable), payable: str(r?.payable), stockValue: str(r?.stock_value),
  };
}

// ---------------------------------------------------------------- revenue chart
export type RevenuePoint = { day: string; invoices: number; net: number; collected: number };
export type RevenueSeries = { unit: "day" | "week" | "month"; points: RevenuePoint[] };
export async function revenueSeries(session: Session, f: ReportFilters): Promise<RevenueSeries> {
  const db = await getDb(); const bid = bidOf(session);
  const span = (Date.parse(f.to) - Date.parse(f.from)) / 86400000 + 1;
  const unit = span <= 62 ? "day" : span <= 190 ? "week" : "month";
  const U = sql.raw(`'${unit}'`); // whitelisted above
  const bucket = (col: string) => sql`date_trunc(${U}, ${dayClock(f, col)})::date`;
  const rows = await db.execute<Row>(sql`
    with b as (select g::date as day from generate_series(date_trunc(${U}, ${f.from}::date::timestamp), ${f.to}::date::timestamp, ${sql.raw(`interval '1 ${unit}'`)}) g),
    s as (
      select ${bucket("d.doc_date")} as day, count(*) filter (where d.type = 'sale')::int as invoices,
        sum(case when d.type = 'sale' then d.grand_total else -d.grand_total end) as net
      from documents d where d.business_id = ${bid} and d.type in ('sale', 'sale_return') and d.status = 'final' and ${window(f, "d.doc_date")} and ${locScope(session, f, "d.location_id")}
      group by 1),
    p as (
      select ${bucket("p.paid_at")} as day, sum(p.amount) as collected
      from payments p join contacts c on c.id = p.contact_id
      where p.business_id = ${bid} and p.deleted_at is null and p.direction = 'in' and not p.is_refund and not p.is_change_return and ${REAL_MONEY} and c.kind in ('customer', 'both')
        and ${window(f, "p.paid_at")} and ${locScope(session, f, "p.location_id")}
      group by 1)
    select b.day::text as day, coalesce(s.invoices, 0)::int as invoices, coalesce(s.net, 0) as net, coalesce(p.collected, 0) as collected
    from b left join s on s.day = b.day left join p on p.day = b.day order by b.day`);
  return { unit, points: rows.map((r) => ({ day: String(r.day), invoices: Number(r.invoices), net: Number(r.net), collected: Number(r.collected) })) };
}

// ---------------------------------------------------------------- credit analysis (receivables ageing)
export type CreditSummary = { buckets: Array<{ key: string; label: string; amount: number }>; total: number; customers: number; top: Array<{ id: number; name: string; total: number; oldest: string }> };
export async function creditSummary(session: Session, f: ReportFilters): Promise<CreditSummary> {
  const db = await getDb(); const bid = bidOf(session);
  const docDay = sql`(d.doc_date at time zone ${f.tz})::date`;
  const open = sql`select d.contact_id, d.grand_total - d.paid_total as due, ${docDay} as doc_day, ((now() at time zone ${f.tz})::date - coalesce(d.due_date, ${docDay})) as age
    from documents d where d.business_id = ${bid} and ${CUST_BILLED} and d.grand_total - d.paid_total > 0.005 and ${locScope(session, f, "d.location_id")}`;
  const [[t], top] = await Promise.all([
    db.execute<Row>(sql`with o as (${open}) select
      coalesce(sum(due) filter (where age < 0), 0) as not_due, coalesce(sum(due) filter (where age between 0 and 30), 0) as b0,
      coalesce(sum(due) filter (where age between 31 and 60), 0) as b1, coalesce(sum(due) filter (where age between 61 and 90), 0) as b2,
      coalesce(sum(due) filter (where age > 90), 0) as b3, coalesce(sum(due), 0) as total, count(distinct contact_id)::int as customers from o`),
    db.execute<Row>(sql`with o as (${open}) select c.id, c.display_name as name, sum(o.due) as total, min(o.doc_day)::text as oldest
      from o join contacts c on c.id = o.contact_id group by c.id, c.display_name order by total desc limit 5`),
  ]);
  const n = (k: string) => Number(t?.[k] ?? 0);
  return {
    buckets: [
      { key: "not_due", label: "Not yet due", amount: n("not_due") }, { key: "b0", label: "0–30 days", amount: n("b0") }, { key: "b1", label: "31–60", amount: n("b1") },
      { key: "b2", label: "61–90", amount: n("b2") }, { key: "b3", label: "Over 90", amount: n("b3") },
    ],
    total: n("total"), customers: n("customers"),
    top: top.map((r) => ({ id: Number(r.id), name: String(r.name), total: Number(r.total), oldest: String(r.oldest) })),
  };
}

// ---------------------------------------------------------------- pending payments
export type DueDoc = { id: number; docNo: string; contactId: number | null; contact: string; due: string; dueOn: string; daysOver: number; href: string };
export type PendingDues = { customers: DueDoc[] | null; suppliers: DueDoc[] | null; overdueIn: string; overdueOut: string };
export async function pendingDues(session: Session, f: ReportFilters, t: { receivable: boolean; payable: boolean }): Promise<PendingDues> {
  const db = await getDb(); const bid = bidOf(session);
  const q = (billed: SQL, path: string, walkIn: string) => db.execute<Row>(sql`
    with o as (
      select d.id, coalesce(d.doc_no, '#' || d.id) as doc_no, d.contact_id, coalesce(c.display_name, ${walkIn}) as contact, d.grand_total - d.paid_total as due,
        coalesce(d.due_date, (d.doc_date at time zone ${f.tz})::date) as due_on
      from documents d left join contacts c on c.id = d.contact_id
      where d.business_id = ${bid} and ${billed} and d.grand_total - d.paid_total > 0.005 and ${locScope(session, f, "d.location_id")})
    select o.*, o.due_on::text as due_on_text, ((now() at time zone ${f.tz})::date - o.due_on)::int as days_over,
      sum(o.due) filter (where o.due_on <= (now() at time zone ${f.tz})::date) over () as overdue
    from o order by o.due_on, o.id limit 6`).then((rows) => ({
      overdue: String(rows[0]?.overdue ?? 0),
      docs: rows.map((r) => ({ id: Number(r.id), docNo: String(r.doc_no), contactId: r.contact_id == null ? null : Number(r.contact_id), contact: String(r.contact), due: String(r.due), dueOn: String(r.due_on_text), daysOver: Number(r.days_over), href: `/${path}/${r.id}` })),
    }));
  const [c, s] = await Promise.all([t.receivable ? q(CUST_BILLED, "sales", "Walk-in") : null, t.payable ? q(SUPP_BILLED, "purchases", "—") : null]);
  return { customers: c?.docs ?? null, suppliers: s?.docs ?? null, overdueIn: c?.overdue ?? "0", overdueOut: s?.overdue ?? "0" };
}

// ---------------------------------------------------------------- stock alerts
export type StockAlerts = {
  low: Array<{ productId: number; product: string; location: string; qty: number; threshold: number }>; lowCount: number; outCount: number;
  expiring: Array<{ productId: number; product: string; lot: string | null; location: string; expiry: string; daysLeft: number; qty: number }>; expiringCount: number; expiredCount: number; expiringValue: string;
};
export async function stockAlerts(session: Session, f: ReportFilters): Promise<StockAlerts> {
  const db = await getDb(); const bid = bidOf(session);
  const today = sql`(now() at time zone ${f.tz})::date`;
  const [low, exp] = await Promise.all([
    db.execute<Row>(sql`
      with pl as (select x.product_id, x.location_id from product_locations x union select sl.product_id, sl.location_id from stock_levels sl),
      lv as (select sl.product_id, sl.location_id, sum(sl.qty_on_hand) as qty from stock_levels sl join variations v on v.id = sl.variation_id and v.deleted_at is null group by 1, 2),
      base as (
        select p.id as product_id, p.name as product, l.name as location, coalesce(lv.qty, 0) as qty, coalesce(x.reorder_level, p.reorder_level, p.alert_quantity) as threshold
        from pl join products p on p.id = pl.product_id join locations l on l.id = pl.location_id
        left join product_locations x on x.product_id = pl.product_id and x.location_id = pl.location_id
        left join lv on lv.product_id = pl.product_id and lv.location_id = pl.location_id
        where p.business_id = ${bid} and p.deleted_at is null and p.manage_stock and p.stock_from_variation_id is null and l.business_id = ${bid} and l.deleted_at is null
          and ${locScope(session, f, "pl.location_id")})
      select product_id, product, location, qty, threshold, count(*) over ()::int as n, count(*) filter (where qty <= 0) over ()::int as out_n
      from base where threshold is not null and qty <= threshold order by (threshold - qty) desc, product limit 6`),
    db.execute<Row>(sql`
      select p.id as product_id, p.name as product, sl.lot_number as lot, l.name as location, sl.expiry_date::text as expiry, (sl.expiry_date - ${today})::int as days_left, sl.qty_remaining as qty,
        count(*) over ()::int as n, count(*) filter (where sl.expiry_date < ${today}) over ()::int as expired_n, sum(sl.qty_remaining * sl.unit_cost) over () as value
      from stock_layers sl join variations v on v.id = sl.variation_id join products p on p.id = sl.product_id join locations l on l.id = sl.location_id
      where sl.business_id = ${bid} and sl.qty_remaining > 0 and sl.expiry_date is not null and sl.expiry_date <= ${today} + 30
        and p.deleted_at is null and v.deleted_at is null and p.stock_from_variation_id is null and ${locScope(session, f, "sl.location_id")}
      order by sl.expiry_date, p.name, sl.id limit 5`),
  ]);
  return {
    low: low.map((r) => ({ productId: Number(r.product_id), product: String(r.product), location: String(r.location), qty: Number(r.qty), threshold: Number(r.threshold) })),
    lowCount: Number(low[0]?.n ?? 0), outCount: Number(low[0]?.out_n ?? 0),
    expiring: exp.map((r) => ({ productId: Number(r.product_id), product: String(r.product), lot: r.lot == null ? null : String(r.lot), location: String(r.location), expiry: String(r.expiry), daysLeft: Number(r.days_left), qty: Number(r.qty) })),
    expiringCount: Number(exp[0]?.n ?? 0), expiredCount: Number(exp[0]?.expired_n ?? 0), expiringValue: String(exp[0]?.value ?? 0),
  };
}

// ---------------------------------------------------------------- recent activity
export type RecentDoc = { kind: "sale" | "purchase" | "expense"; id: number; docNo: string; contact: string | null; total: string; status: string; paymentStatus: string | null; at: string; href: string };
export async function recentDocs(session: Session, f: ReportFilters): Promise<RecentDoc[]> {
  const db = await getDb(); const bid = bidOf(session);
  const kinds: SQL[] = [];
  if (can(session, "sale.view_all")) kinds.push(sql`(d.type = 'sale' and d.status <> 'draft')`);
  if (can(session, "purchase.view_all")) kinds.push(sql`d.type = 'purchase'`);
  if (can(session, "expense.view_all")) kinds.push(sql`(d.type = 'expense' and d.status <> 'draft')`);
  if (!kinds.length) return [];
  const rows = await db.execute<Row>(sql`
    select d.type, d.id, coalesce(d.doc_no, '#' || d.id) as doc_no, c.display_name as contact, d.grand_total, d.status, d.payment_status, d.doc_date
    from documents d left join contacts c on c.id = d.contact_id
    where d.business_id = ${bid} and (${sql.join(kinds, sql` or `)}) and ${locScope(session, f, "d.location_id")}
    order by d.doc_date desc, d.id desc limit 8`);
  const path = { sale: "sales", purchase: "purchases", expense: "expenses" } as const;
  return rows.map((r) => {
    const kind = r.type as RecentDoc["kind"];
    return { kind, id: Number(r.id), docNo: String(r.doc_no), contact: r.contact == null ? null : String(r.contact), total: String(r.grand_total), status: String(r.status), paymentStatus: r.payment_status == null ? null : String(r.payment_status), at: new Date(String(r.doc_date)).toISOString(), href: `/${path[kind]}/${r.id}` };
  });
}

// ---------------------------------------------------------------- top products / customers
export type TopLists = { products: Array<{ id: number; name: string; qty: number; total: number }>; customers: Array<{ id: number; name: string; invoices: number; total: number }> };
export async function topLists(session: Session, f: ReportFilters): Promise<TopLists> {
  const db = await getDb(); const bid = bidOf(session);
  const docs = sql`d.business_id = ${bid} and d.type in ('sale', 'sale_return') and d.status = 'final' and ${window(f, "d.doc_date")} and ${locScope(session, f, "d.location_id")}`;
  const SIGN = sql`(case when d.type = 'sale_return' then -1 else 1 end)`;
  const [products, customers] = await Promise.all([
    db.execute<Row>(sql`select p.id, p.name, sum(${SIGN} * dl.quantity * dl.unit_multiplier) as qty, sum(${SIGN} * dl.line_total) as total
      from document_lines dl join documents d on d.id = dl.document_id join products p on p.id = dl.product_id
      where ${docs} group by p.id, p.name having sum(${SIGN} * dl.line_total) > 0 order by total desc limit 6`),
    db.execute<Row>(sql`select c.id, c.display_name as name, count(*) filter (where d.type = 'sale')::int as invoices, sum(${SIGN} * d.grand_total) as total
      from documents d join contacts c on c.id = d.contact_id
      where ${docs} group by c.id, c.display_name having sum(${SIGN} * d.grand_total) > 0 order by total desc limit 5`),
  ]);
  return {
    products: products.map((r) => ({ id: Number(r.id), name: String(r.name), qty: Number(r.qty), total: Number(r.total) })),
    customers: customers.map((r) => ({ id: Number(r.id), name: String(r.name), invoices: Number(r.invoices), total: Number(r.total) })),
  };
}

// ---------------------------------------------------------------- system: jobs + registers
export type SystemStatus = {
  jobs: { failed: number; stuck: number; queued: number; lastErrors: Array<{ id: number; kind: string; error: string | null; at: string }> } | null;
  registers: Array<{ id: number; user: string; location: string; openedAt: string; opening: string }> | null;
};
export async function systemStatus(session: Session, f: ReportFilters): Promise<SystemStatus> {
  const db = await getDb(); const bid = bidOf(session);
  const [jobs, errs, regs] = await Promise.all([
    can(session, "settings.jobs.view") ? db.execute<Row>(sql`select
        count(*) filter (where status = 'failed' and coalesce(finished_at, created_at) > now() - interval '7 days')::int as failed,
        count(*) filter (where status = 'running' and locked_at < now() - interval '15 minutes')::int as stuck,
        count(*) filter (where status = 'queued' and run_after < now() - interval '10 minutes')::int as queued
      from jobs where business_id = ${bid}`) : null,
    can(session, "settings.jobs.view") ? db.execute<Row>(sql`select id, kind, last_error, coalesce(finished_at, created_at) as at from jobs
      where business_id = ${bid} and status = 'failed' and coalesce(finished_at, created_at) > now() - interval '7 days' order by coalesce(finished_at, created_at) desc limit 3`) : null,
    can(session, "cash_register.view_all") ? db.execute<Row>(sql`select r.id, u.first_name || coalesce(' ' || u.last_name, '') as user_name, l.name as location, r.opened_at, r.opening_amount
      from cash_registers r join users u on u.id = r.user_id join locations l on l.id = r.location_id
      where r.business_id = ${bid} and r.status = 'open' and ${locScope(session, f, "r.location_id")} order by r.opened_at limit 6`) : null,
  ]);
  return {
    jobs: jobs ? {
      failed: Number(jobs[0]?.failed ?? 0), stuck: Number(jobs[0]?.stuck ?? 0), queued: Number(jobs[0]?.queued ?? 0),
      lastErrors: (errs ?? []).map((r) => ({ id: Number(r.id), kind: String(r.kind), error: r.last_error == null ? null : String(r.last_error), at: new Date(String(r.at)).toISOString() })),
    } : null,
    registers: regs ? regs.map((r) => ({ id: Number(r.id), user: String(r.user_name), location: String(r.location), openedAt: new Date(String(r.opened_at)).toISOString(), opening: String(r.opening_amount) })) : null,
  };
}

