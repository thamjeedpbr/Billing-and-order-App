import "server-only";
import { sql } from "drizzle-orm";
import Decimal from "decimal.js";
import { getDb } from "@/lib/db/client";
import { can, type Session } from "@/lib/auth/session";
import { inList } from "@/lib/reports/sql";

/**
 * Product page › Sales panel (modules/products.md §Screens): what one product sold in a period. Final sales net of
 * final returns, in the user's locations. Revenue = Σ qty × unit price before tax (after line discounts); cost = the
 * frozen FIFO cost on the stock movements of those lines (also when the item sells from another product's stock), so
 * profit never reads today's purchase price (docs/06 §4). Monthly trend = the last 12 months.
 */
export async function productSalesStats(session: Session, productId: number, q: { from: string; to: string }) {
  const db = await getDb();
  const bid = session.business!.id, tz = session.business!.timeZone ?? "Asia/Kolkata";
  const locs = can(session, "location.access_all") ? sql`true` : sql`d.location_id in ${inList(session.locationIds)}`;
  const win = sql`d.doc_date >= (${q.from}::date)::timestamp at time zone ${tz} and d.doc_date < (${q.to}::date + 1)::timestamp at time zone ${tz}`;
  const base = sql`from document_lines dl join documents d on d.id = dl.document_id
    where d.business_id = ${bid} and d.type in ('sale', 'sale_return') and d.status = 'final' and dl.product_id = ${productId} and ${locs}`;
  const SIGN = sql`(case when d.type = 'sale_return' then -1 else 1 end)`;
  const COST = sql`coalesce((select sum(-m.quantity * coalesce(m.unit_cost, 0)) from stock_movements m where m.business_id = ${bid} and m.document_line_id = dl.id and m.type in ('sale', 'sale_return')), 0)`;
  const [tot] = await db.execute<{ qty: string; revenue: string; cost: string; bills: number; returned: string; low: string | null; high: string | null }>(sql`
    select coalesce(sum(${SIGN} * dl.quantity), 0)::text as qty, coalesce(sum(${SIGN} * dl.quantity * dl.unit_price_exc), 0)::text as revenue,
      coalesce(sum(${COST}), 0)::text as cost, count(distinct d.id) filter (where d.type = 'sale')::int as bills,
      coalesce(sum(dl.quantity) filter (where d.type = 'sale_return'), 0)::text as returned,
      min(dl.unit_price_inc) filter (where d.type = 'sale' and dl.unit_price_inc > 0)::text as low, max(dl.unit_price_inc) filter (where d.type = 'sale')::text as high
    ${base} and ${win}`);
  const months = await db.execute<{ month: string; qty: string; revenue: string }>(sql`
    with m as (select to_char(gs, 'YYYY-MM') as month from generate_series(date_trunc('month', (now() at time zone ${tz})) - interval '11 months', date_trunc('month', (now() at time zone ${tz})), interval '1 month') gs)
    select m.month, coalesce(x.qty, 0)::text as qty, coalesce(x.revenue, 0)::text as revenue from m left join (
      select to_char(d.doc_date at time zone ${tz}, 'YYYY-MM') as month, sum(${SIGN} * dl.quantity) as qty, sum(${SIGN} * dl.quantity * dl.unit_price_exc) as revenue
      ${base} and d.doc_date >= date_trunc('month', (now() at time zone ${tz})) at time zone ${tz} - interval '11 months' group by 1) x on x.month = m.month
    order by m.month`);
  const customers = await db.execute<{ id: number; name: string; walk_in: boolean; qty: string; revenue: string; bills: number }>(sql`
    select c.id::int, c.display_name as name, c.is_default as walk_in, sum(${SIGN} * dl.quantity)::text as qty, sum(${SIGN} * dl.quantity * dl.unit_price_exc)::text as revenue, count(distinct d.id) filter (where d.type = 'sale')::int as bills
    from document_lines dl join documents d on d.id = dl.document_id join contacts c on c.id = d.contact_id
    where d.business_id = ${bid} and d.type in ('sale', 'sale_return') and d.status = 'final' and dl.product_id = ${productId} and ${locs} and ${win}
    group by c.id, c.display_name, c.is_default having sum(${SIGN} * dl.quantity * dl.unit_price_exc) > 0 order by sum(${SIGN} * dl.quantity * dl.unit_price_exc) desc limit 5`);
  // who bought it lately, at what price (every bill is linked)
  const recent = await db.execute<{ id: number; type: string; doc_no: string | null; at: string; customer: string | null; walk_in: boolean; qty: string; price: string }>(sql`
    select d.id::int, d.type, d.doc_no, d.doc_date::text as at, c.display_name as customer, coalesce(c.is_default, true) as walk_in, dl.quantity::text as qty, dl.unit_price_inc::text as price
    from document_lines dl join documents d on d.id = dl.document_id left join contacts c on c.id = d.contact_id
    where d.business_id = ${bid} and d.type in ('sale', 'sale_return') and d.status = 'final' and dl.product_id = ${productId} and ${locs} and ${win}
    order by d.doc_date desc, dl.id desc limit 10`);
  const qty = new Decimal(tot?.qty ?? 0), revenue = new Decimal(tot?.revenue ?? 0), cost = new Decimal(tot?.cost ?? 0);
  const showCost = can(session, "product.view_purchase_price");
  return {
    qty: qty.toFixed(3), revenue: revenue.toFixed(2), bills: Number(tot?.bills ?? 0), returned: new Decimal(tot?.returned ?? 0).toFixed(3),
    avgPrice: qty.gt(0) ? revenue.div(qty).toFixed(2) : null,
    lowPrice: tot?.low ?? null, highPrice: tot?.high ?? null,
    cost: showCost ? cost.toFixed(2) : null, profit: showCost ? revenue.minus(cost).toFixed(2) : null,
    margin: showCost && revenue.gt(0) ? revenue.minus(cost).div(revenue).mul(100).toFixed(1) : null,
    months: months.map((m) => ({ month: m.month, qty: Number(m.qty), revenue: Number(m.revenue) })),
    customers: customers.map((c) => ({ id: Number(c.id), name: c.walk_in ? "Walk-in customers" : c.name, qty: c.qty, revenue: c.revenue, bills: Number(c.bills) })),
    recent: recent.map((x) => ({ id: Number(x.id), isReturn: x.type === "sale_return", docNo: x.doc_no, at: x.at, customer: x.walk_in ? "Walk-in" : x.customer ?? "—", qty: x.qty, price: x.price })),
  };
}
export type ProductSalesStats = Awaited<ReturnType<typeof productSalesStats>>;
