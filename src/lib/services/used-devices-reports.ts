import "server-only";
import { sql, type SQL } from "drizzle-orm";
import Decimal from "decimal.js";
import { can, type Session } from "@/lib/auth/session";
import { localDay } from "@/lib/dates";
import type { Tx } from "./stock";

/**
 * Used-device reports (modules/used-devices.md §Reports) and the dashboard widget's figures. Read-only. Every query
 * is this business's and the user's shops; cost, profit and buy prices are blanked without `used_devices.view_buy_price`.
 * Dates are the shop's local days (from / to inclusive).
 */

const D = (v: Decimal.Value | null | undefined) => new Decimal(v ?? 0);
const m2 = (v: Decimal.Value | null | undefined) => D(v).toFixed(2);
const tzOf = (s: Session) => s.business!.timeZone || "Asia/Kolkata";
/** the user's shops (alias `ps` for the serial's shop, or any column given) */
const locs = (s: Session, col: SQL = sql`ps.location_id`) => (can(s, "location.access_all") ? sql`` : sql`and (${col} is null or ${col} in ${s.locationIds.length ? s.locationIds : [0]})`);
const day = (s: Session, col: SQL) => sql`(${col} at time zone ${tzOf(s)})::date`;

// ───────────────────────────── used stock ─────────────────────────────
export type StockRow = { serialId: number; imei: string; brand: string | null; model: string | null; storage: string | null; grade: string | null; status: string; listed: boolean; days: number; cost: string | null; askingPrice: string | null; expectedProfit: string | null; location: string | null };
export type AgeBucket = { label: string; count: number; value: string | null };
export const AGE_BUCKETS = [[0, 30, "0–30 days"], [31, 60, "31–60 days"], [61, 90, "61–90 days"], [91, 100000, "Over 90 days"]] as const;

/** Phones with us now (in stock or in repair): days held, cost, asking price, expected profit; totals and age buckets. */
export async function usedStock(db: Tx, session: Session) {
  const bid = session.business!.id;
  const rows = await db.execute<{ serial_id: number; imei: string; brand: string | null; model: string | null; storage: string | null; grade: string | null; status: string; listed: boolean; days: number; cost: string | null; asking: string | null; location: string | null }>(sql`
    select ps.id::int as serial_id, ps.serial_number as imei, b.name as brand, u.model, u.storage, u.grade, ps.status, u.listed,
           greatest(0, extract(day from now() - coalesce(ps.received_at, d.doc_date)))::int as days, ps.unit_cost::text as cost, u.asking_price::text as asking, l.name as location
      from used_device_details u join product_serials ps on ps.id = u.serial_id join documents d on d.id = u.purchase_document_id
      join products p on p.id = ps.product_id left join brands b on b.id = p.brand_id left join locations l on l.id = ps.location_id
     where u.business_id = ${bid} and ps.business_id = ${bid} and ps.status in ('in_stock', 'in_repair') ${locs(session)}
     order by days desc, ps.id`);
  const money = can(session, "used_devices.view_buy_price");
  const out: StockRow[] = rows.map((r) => ({
    serialId: Number(r.serial_id), imei: r.imei, brand: r.brand, model: r.model, storage: r.storage, grade: r.grade, status: r.status, listed: r.listed, days: Number(r.days),
    cost: money ? r.cost : null, askingPrice: r.asking, expectedProfit: money && r.asking != null && r.cost != null ? D(r.asking).minus(r.cost).toFixed(2) : null, location: r.location,
  }));
  const buckets: AgeBucket[] = AGE_BUCKETS.map(([lo, hi, label]) => {
    const inB = rows.filter((r) => r.days >= lo && r.days <= hi);
    return { label, count: inB.length, value: money ? m2(inB.reduce((a, r) => a.plus(D(r.cost)), new Decimal(0))) : null };
  });
  const value = rows.reduce((a, r) => a.plus(D(r.cost)), new Decimal(0));
  const asking = rows.reduce((a, r) => a.plus(D(r.asking)), new Decimal(0));
  return { rows: out, buckets, totals: { count: rows.length, value: money ? value.toFixed(2) : null, asking: asking.toFixed(2), expectedProfit: money ? asking.minus(value).toFixed(2) : null, avgDays: rows.length ? Math.round(rows.reduce((a, r) => a + Number(r.days), 0) / rows.length) : 0 } };
}

// ───────────────────────────── profit per device ─────────────────────────────
export type ProfitRow = { serialId: number; imei: string; brand: string | null; model: string | null; storage: string | null; grade: string | null; soldAt: string; saleDocId: number; saleDocNo: string | null; customer: string | null;
  buyPrice: string | null; refurbish: string | null; cost: string | null; soldInc: string; soldExc: string; profit: string | null; marginPct: number | null; days: number; marginScheme: boolean };

/** Phones sold in the period (still sold — a buyer return takes them out): bought, refurbish, sold, profit, margin %, days to sell. */
export async function profitPerDevice(db: Tx, session: Session, from: string, to: string) {
  const bid = session.business!.id;
  const rows = await db.execute<{ serial_id: number; imei: string; brand: string | null; model: string | null; storage: string | null; grade: string | null; sold_at: string; doc_id: number; doc_no: string | null; customer: string | null;
    buy: string; refurbish: string; cost: string; inc: string; exc: string; days: number; margin_scheme: boolean }>(sql`
    select ps.id::int as serial_id, ps.serial_number as imei, b.name as brand, u.model, u.storage, u.grade, ps.sold_at::text as sold_at, sd.id::int as doc_id, sd.doc_no, c.display_name as customer,
           u.buy_price::text as buy, u.refurbish_cost::text as refurbish, coalesce(ps.unit_cost, 0)::text as cost, sl.unit_price_inc::text as inc, sl.unit_price_exc::text as exc,
           greatest(0, extract(day from ps.sold_at - coalesce(ps.received_at, d.doc_date)))::int as days, (ml.document_line_id is not null) as margin_scheme
      from used_device_details u join product_serials ps on ps.id = u.serial_id join documents d on d.id = u.purchase_document_id
      join document_lines sl on sl.id = ps.sale_line_id join documents sd on sd.id = sl.document_id left join contacts c on c.id = sd.contact_id
      join products p on p.id = ps.product_id left join brands b on b.id = p.brand_id left join used_margin_lines ml on ml.document_line_id = sl.id
     where u.business_id = ${bid} and ps.business_id = ${bid} and ps.status = 'sold' and ${day(session, sql`ps.sold_at`)} between ${from}::date and ${to}::date ${locs(session, sql`sd.location_id`)}
     order by ps.sold_at, ps.id`);
  const money = can(session, "used_devices.view_buy_price");
  let sales = new Decimal(0), cost = new Decimal(0), daysSum = 0;
  const out: ProfitRow[] = rows.map((r) => {
    const profit = D(r.exc).minus(r.cost);
    sales = sales.plus(D(r.exc)); cost = cost.plus(D(r.cost)); daysSum += Number(r.days);
    return {
      serialId: Number(r.serial_id), imei: r.imei, brand: r.brand, model: r.model, storage: r.storage, grade: r.grade, soldAt: r.sold_at, saleDocId: Number(r.doc_id), saleDocNo: r.doc_no, customer: r.customer,
      buyPrice: money ? m2(r.buy) : null, refurbish: money ? m2(r.refurbish) : null, cost: money ? m2(r.cost) : null, soldInc: m2(r.inc), soldExc: m2(r.exc),
      profit: money ? profit.toFixed(2) : null, marginPct: money && D(r.exc).gt(0) ? profit.div(r.exc).mul(100).toDecimalPlaces(1).toNumber() : null, days: Number(r.days), marginScheme: r.margin_scheme,
    };
  });
  return { rows: out, totals: { count: rows.length, sales: sales.toFixed(2), cost: money ? cost.toFixed(2) : null, profit: money ? sales.minus(cost).toFixed(2) : null, avgDays: rows.length ? Math.round(daysSum / rows.length) : 0 } };
}

// ───────────────────────────── bought / sold by period ─────────────────────────────
export type PeriodRow = { period: string; boughtCount: number; boughtValue: string | null; soldCount: number; soldValue: string; profit: string | null };

/** By day (≤ 62 days) or by month: phones bought (used_buy purchases, not cancelled) and sold (serials sold then). */
export async function boughtSold(db: Tx, session: Session, from: string, to: string) {
  const bid = session.business!.id;
  const byDay = (Date.parse(to) - Date.parse(from)) / 86400000 <= 62;
  const unit = byDay ? sql`'day'` : sql`'month'`;
  const rows = await db.execute<{ period: string; bought_count: number; bought_value: string; sold_count: number; sold_value: string; profit: string }>(sql`
    with b as (
      select date_trunc(${unit}, ${day(session, sql`d.doc_date`)})::date as period, count(*)::int as n, sum(d.grand_total) as v
        from documents d where d.business_id = ${bid} and d.type = 'purchase' and d.sub_type = 'used_buy' and d.status <> 'cancelled'
         and ${day(session, sql`d.doc_date`)} between ${from}::date and ${to}::date ${locs(session, sql`d.location_id`)} group by 1
    ), s as (
      select date_trunc(${unit}, ${day(session, sql`ps.sold_at`)})::date as period, count(*)::int as n, sum(sl.unit_price_inc) as v, sum(sl.unit_price_exc - coalesce(ps.unit_cost, 0)) as p
        from used_device_details u join product_serials ps on ps.id = u.serial_id join document_lines sl on sl.id = ps.sale_line_id join documents sd on sd.id = sl.document_id
       where u.business_id = ${bid} and ps.business_id = ${bid} and ps.status = 'sold' and ${day(session, sql`ps.sold_at`)} between ${from}::date and ${to}::date ${locs(session, sql`sd.location_id`)} group by 1
    )
    select to_char(coalesce(b.period, s.period), 'YYYY-MM-DD') as period, coalesce(b.n, 0) as bought_count, coalesce(b.v, 0)::text as bought_value,
           coalesce(s.n, 0) as sold_count, coalesce(s.v, 0)::text as sold_value, coalesce(s.p, 0)::text as profit
      from b full join s on s.period = b.period order by 1`);
  const money = can(session, "used_devices.view_buy_price");
  const out: PeriodRow[] = rows.map((r) => ({ period: r.period, boughtCount: Number(r.bought_count), boughtValue: money ? m2(r.bought_value) : null, soldCount: Number(r.sold_count), soldValue: m2(r.sold_value), profit: money ? m2(r.profit) : null }));
  const sum = (k: "boughtValue" | "soldValue" | "profit") => out.reduce((a, r) => a.plus(D(r[k])), new Decimal(0)).toFixed(2);
  return { byDay, rows: out, totals: { boughtCount: out.reduce((a, r) => a + r.boughtCount, 0), boughtValue: money ? sum("boughtValue") : null, soldCount: out.reduce((a, r) => a + r.soldCount, 0), soldValue: sum("soldValue"), profit: money ? sum("profit") : null } };
}

// ───────────────────────────── by brand / model ─────────────────────────────
export type BrandRow = { brand: string; model: string | null; bought: number; sold: number; inStock: number; avgBuy: string | null; avgSell: string | null; avgProfit: string | null; avgDays: number | null };

/** Per brand + model: bought in the period, sold in the period, in stock now; averages over the sold ones. */
export async function byBrand(db: Tx, session: Session, from: string, to: string) {
  const bid = session.business!.id;
  const rows = await db.execute<{ brand: string; model: string | null; bought: number; sold: number; in_stock: number; avg_buy: string | null; avg_sell: string | null; avg_profit: string | null; avg_days: string | null }>(sql`
    select coalesce(b.name, 'Other') as brand, nullif(trim(u.model), '') as model,
           count(*) filter (where ${day(session, sql`d.doc_date`)} between ${from}::date and ${to}::date and d.status <> 'cancelled')::int as bought,
           count(*) filter (where ps.status = 'sold' and ${day(session, sql`ps.sold_at`)} between ${from}::date and ${to}::date)::int as sold,
           count(*) filter (where ps.status in ('in_stock', 'in_repair'))::int as in_stock,
           avg(u.buy_price) filter (where ${day(session, sql`d.doc_date`)} between ${from}::date and ${to}::date and d.status <> 'cancelled')::text as avg_buy,
           avg(sl.unit_price_inc) filter (where ps.status = 'sold' and ${day(session, sql`ps.sold_at`)} between ${from}::date and ${to}::date)::text as avg_sell,
           avg(sl.unit_price_exc - coalesce(ps.unit_cost, 0)) filter (where ps.status = 'sold' and ${day(session, sql`ps.sold_at`)} between ${from}::date and ${to}::date)::text as avg_profit,
           avg(extract(epoch from ps.sold_at - coalesce(ps.received_at, d.doc_date)) / 86400) filter (where ps.status = 'sold' and ${day(session, sql`ps.sold_at`)} between ${from}::date and ${to}::date)::text as avg_days
      from used_device_details u join product_serials ps on ps.id = u.serial_id join documents d on d.id = u.purchase_document_id
      join products p on p.id = ps.product_id left join brands b on b.id = p.brand_id
      left join document_lines sl on sl.id = ps.sale_line_id and ps.status = 'sold'
     where u.business_id = ${bid} and ps.business_id = ${bid} ${locs(session)}
     group by 1, 2
    having count(*) filter (where ${day(session, sql`d.doc_date`)} between ${from}::date and ${to}::date and d.status <> 'cancelled') > 0
        or count(*) filter (where ps.status = 'sold' and ${day(session, sql`ps.sold_at`)} between ${from}::date and ${to}::date) > 0
        or count(*) filter (where ps.status in ('in_stock', 'in_repair')) > 0
     order by 4 desc, 3 desc, 1, 2`);
  const money = can(session, "used_devices.view_buy_price");
  const m = (v: string | null) => (v == null ? null : m2(v));
  return rows.map((r): BrandRow => ({ brand: r.brand, model: r.model, bought: Number(r.bought), sold: Number(r.sold), inStock: Number(r.in_stock), avgBuy: money ? m(r.avg_buy) : null, avgSell: m(r.avg_sell), avgProfit: money ? m(r.avg_profit) : null, avgDays: r.avg_days == null ? null : Math.round(Number(r.avg_days)) }));
}

// ───────────────────────────── margin-scheme sales ─────────────────────────────
export type MarginRow = { docId: number; docNo: string | null; docType: string; date: string; customer: string | null; imei: string | null; model: string | null; saleValue: string; purchaseValue: string; margin: string; taxable: string; tax: string };

/**
 * Margin-scheme sales for GST filing (CGST rule 32(5)): sale value, purchase value (price paid to the seller), margin,
 * taxable value and tax on it, per invoice line — credit notes on such lines are negative. Needs view_buy_price.
 */
export async function marginSchemeSales(db: Tx, session: Session, from: string, to: string) {
  const bid = session.business!.id;
  if (!can(session, "used_devices.view_buy_price")) return { rows: [] as MarginRow[], totals: null };
  const rows = await db.execute<{ doc_id: number; doc_no: string | null; doc_type: string; doc_date: string; customer: string | null; imei: string | null; model: string | null; sign: number; qty: string; sale: string; buy: string; margin: string; taxable: string; tax: string; k: string }>(sql`
    select d.id::int as doc_id, d.doc_no, d.type as doc_type, d.doc_date::text as doc_date, c.display_name as customer, ps.serial_number as imei, concat_ws(' ', u.model, u.storage) as model,
           case when d.type = 'sale_return' then -1 else 1 end as sign, dl.quantity::text as qty,
           ml.sale_price::text as sale, ml.buy_price::text as buy, ml.margin::text as margin, ml.taxable::text as taxable, dl.unit_tax::text as tax,
           -- a bill discount also lowers the tax charged (documents.ts taxDiscountFactor)
           (select case when sum(x.quantity * x.unit_tax) > 0.0001 then least(d.tax_amount / sum(x.quantity * x.unit_tax), 1) else 1 end from document_lines x where x.document_id = d.id)::text as k
      from used_margin_lines ml
      -- the sale line itself, and the credit-note lines returned from it (found through the sale's returns: indexed)
      join lateral (
        select x.id, x.document_id, x.quantity, x.unit_tax from document_lines x where x.id = ml.document_line_id
        union all
        select x.id, x.document_id, x.quantity, x.unit_tax from documents r join document_lines x on x.document_id = r.id
         where r.parent_id = ml.document_id and r.type = 'sale_return' and x.source_line_id = ml.document_line_id) dl on true
      join documents d on d.id = dl.document_id
      left join contacts c on c.id = d.contact_id
      left join product_serials ps on ps.id = ml.serial_id left join used_device_details u on u.serial_id = ml.serial_id
     where ml.business_id = ${bid} and d.business_id = ${bid} and d.type in ('sale', 'sale_return') and d.status = 'final'
       and ${day(session, sql`d.doc_date`)} between ${from}::date and ${to}::date ${locs(session, sql`d.location_id`)}
     order by d.doc_date, d.id`);
  const out: MarginRow[] = rows.map((r) => {
    const f = D(r.qty).mul(r.sign);
    const k = D(r.k);
    return { docId: Number(r.doc_id), docNo: r.doc_no, docType: r.doc_type, date: r.doc_date, customer: r.customer, imei: r.imei, model: r.model || null,
      saleValue: m2(D(r.sale).mul(f)), purchaseValue: m2(D(r.buy).mul(f)), margin: m2(D(r.margin).mul(f)), taxable: m2(D(r.taxable).mul(f).mul(k)), tax: m2(D(r.tax).mul(f).mul(k)) };
  });
  const sum = (key: "saleValue" | "purchaseValue" | "margin" | "taxable" | "tax") => out.reduce((a, r) => a.plus(D(r[key])), new Decimal(0)).toFixed(2);
  return { rows: out, totals: { saleValue: sum("saleValue"), purchaseValue: sum("purchaseValue"), margin: sum("margin"), taxable: sum("taxable"), tax: sum("tax") } };
}

// ───────────────────────────── dashboard widget ─────────────────────────────
export type UsedWidgetData = { inStock: number; listed: number; inRepair: number; value: string | null; soldThisMonth: number; salesThisMonth: string; profitThisMonth: string | null; oldest: number };

/** Dashboard "Used phones" card: in stock now (listed / in repair), stock value, sold this month and its profit. */
export async function usedDevicesWidgetData(db: Tx, session: Session): Promise<UsedWidgetData> {
  const bid = session.business!.id;
  const today = localDay(new Date(), session.business!.timeZone);
  const monthStart = `${today.slice(0, 8)}01`;
  const [r] = await db.execute<{ in_stock: number; listed: number; in_repair: number; value: string; sold: number; sales: string; profit: string; oldest: number }>(sql`
    select count(*) filter (where ps.status = 'in_stock')::int as in_stock, count(*) filter (where ps.status = 'in_stock' and u.listed)::int as listed,
           count(*) filter (where ps.status = 'in_repair')::int as in_repair,
           coalesce(sum(ps.unit_cost) filter (where ps.status in ('in_stock', 'in_repair')), 0)::text as value,
           count(*) filter (where ps.status = 'sold' and ${day(session, sql`ps.sold_at`)} between ${monthStart}::date and ${today}::date)::int as sold,
           coalesce(sum(sl.unit_price_inc) filter (where ps.status = 'sold' and ${day(session, sql`ps.sold_at`)} between ${monthStart}::date and ${today}::date), 0)::text as sales,
           coalesce(sum(sl.unit_price_exc - coalesce(ps.unit_cost, 0)) filter (where ps.status = 'sold' and ${day(session, sql`ps.sold_at`)} between ${monthStart}::date and ${today}::date), 0)::text as profit,
           coalesce(max(extract(day from now() - ps.received_at)) filter (where ps.status in ('in_stock', 'in_repair')), 0)::int as oldest
      from used_device_details u join product_serials ps on ps.id = u.serial_id
      left join document_lines sl on sl.id = ps.sale_line_id and ps.status = 'sold'
     where u.business_id = ${bid} and ps.business_id = ${bid} ${locs(session)}`);
  const money = can(session, "used_devices.view_buy_price");
  return {
    inStock: Number(r?.in_stock ?? 0), listed: Number(r?.listed ?? 0), inRepair: Number(r?.in_repair ?? 0), value: money ? m2(r?.value) : null,
    soldThisMonth: Number(r?.sold ?? 0), salesThisMonth: m2(r?.sales), profitThisMonth: money ? m2(r?.profit) : null, oldest: Number(r?.oldest ?? 0),
  };
}
