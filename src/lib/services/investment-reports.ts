import "server-only";
import { sql } from "drizzle-orm";
import Decimal from "decimal.js";
import type { Session } from "@/lib/auth/session";
import { SALE_NET, splitProfit } from "./investment-deals";
import { investorTotals, walletSql } from "./investors";
import type { Tx } from "./stock";

/**
 * modules/investments.md Phase 4 — the investment portal's figures: every deal with what its stock has done (live while
 * open, frozen once settled), the same by product, per investor, and the investor's own statement. Read-only; the
 * dashboard and the reports both come from here.
 */

const D = (v: unknown) => new Decimal((v as string | number | null) ?? 0);
const m2 = (v: Decimal.Value) => new Decimal(v).toFixed(2);

export type DealFigStake = { investorId: number; name: string; amount: string; sharePct: string; stake: string; profit: string };
export type DealFig = {
  id: number; dealNo: string; status: "open" | "settled" | "cancelled"; createdAt: string; settledAt: string | null;
  purchaseId: number; purchaseNo: string | null; supplier: string | null; products: string;
  purchaseTotal: string; investorTotal: string;
  unitsIn: string; unitsLeft: string; leftValue: string; unitsSold: string; cost: string; sales: string; profit: string;
  toInvestors: string; owner: string; stakes: DealFigStake[];
};

export type DealFilter = { investorId?: number; status?: "open" | "settled" | "live"; settledFrom?: string; settledTo?: string; tz?: string };

/** Every deal that matches, with its figures — one query for the deals, one for their stock, one for the stakes. */
export async function dealFigures(db: Tx, session: Session, f: DealFilter = {}): Promise<DealFig[]> {
  const bid = session.business!.id;
  const tz = f.tz ?? session.business!.timeZone ?? "Asia/Kolkata";
  const conds = [sql`d.business_id = ${bid}`];
  if (f.status === "live" || !f.status) conds.push(sql`d.status <> 'cancelled'`);
  else conds.push(sql`d.status = ${f.status}`);
  if (f.investorId) conds.push(sql`exists (select 1 from investment_stakes st where st.deal_id = d.id and st.investor_id = ${f.investorId})`);
  if (f.settledFrom) conds.push(sql`(d.settled_at at time zone ${tz})::date >= ${f.settledFrom}::date`);
  if (f.settledTo) conds.push(sql`(d.settled_at at time zone ${tz})::date <= ${f.settledTo}::date`);
  const deals = await db.execute<{ id: number; deal_no: string; status: DealFig["status"]; created_at: string; settled_at: string | null; purchase_id: number; doc_no: string | null; supplier: string | null; grand_total: string; investor_total: string;
    settled_units: string | null; settled_cost: string | null; settled_sales: string | null; settled_profit: string | null; owner_profit: string | null }>(sql`
    select d.id, d.deal_no, d.status, d.created_at, d.settled_at, d.purchase_id, p.doc_no, c.display_name as supplier, p.grand_total, d.investor_total,
      d.settled_units, d.settled_cost, d.settled_sales, d.settled_profit, d.owner_profit
    from investment_deals d join documents p on p.id = d.purchase_id left join contacts c on c.id = p.contact_id
    where ${sql.join(conds, sql` and `)} order by d.id desc limit 1000`);
  if (!deals.length) return [];
  const pids = [...new Set(deals.map((d) => Number(d.purchase_id)))];
  const ids = deals.map((d) => Number(d.id));
  const [stock, stakes] = await Promise.all([
    db.execute<{ pid: number; units_in: string; units_left: string; left_value: string; products: string | null; units_sold: string | null; cost: string | null; sales: string | null }>(sql`
      with lay as (select l.id, l.source_document_id as pid, l.product_id, l.qty_in, l.qty_remaining, l.unit_cost from stock_layers l where l.business_id = ${bid} and l.source_document_id in ${pids}),
      al as (select lay.pid, sum(lay.qty_in) as units_in, sum(lay.qty_remaining) as units_left, sum(lay.qty_remaining * lay.unit_cost) as left_value, string_agg(distinct pr.name, ', ') as products
             from lay join products pr on pr.id = lay.product_id group by lay.pid),
      sold as (select lay.pid, (a.quantity - a.qty_returned) as q, a.unit_cost, ${SALE_NET} as net
               from stock_layer_allocations a join lay on lay.id = a.layer_id
               join document_lines dl on dl.id = a.document_line_id join documents d on d.id = dl.document_id
               where d.type = 'sale' and d.status = 'final' and a.quantity - a.qty_returned > 0),
      sg as (select pid, sum(q) as units_sold, sum(q * unit_cost) as cost, sum(q * coalesce(net, 0)) as sales from sold group by pid)
      select al.pid, al.units_in, al.units_left, al.left_value, al.products, sg.units_sold, sg.cost, sg.sales from al left join sg on sg.pid = al.pid`),
    db.execute<{ deal_id: number; investor_id: number; name: string; amount: string; share_pct: string; profit_amount: string }>(sql`
      select st.deal_id, st.investor_id, c.display_name as name, st.amount, st.share_pct, st.profit_amount from investment_stakes st
      join investors i on i.id = st.investor_id join contacts c on c.id = i.contact_id where st.deal_id in ${ids} order by st.id`),
  ]);
  const byPid = new Map(stock.map((r) => [Number(r.pid), r]));
  return deals.map((d): DealFig => {
    const st = byPid.get(Number(d.purchase_id));
    const total = D(d.grand_total);
    const own = stakes.filter((x) => Number(x.deal_id) === Number(d.id));
    const stakeOf = (amount: string) => (total.gt(0) ? D(amount).div(total).mul(100).toFixed(2) : "0.00");
    const base = {
      id: Number(d.id), dealNo: d.deal_no, status: d.status, createdAt: new Date(d.created_at).toISOString(), settledAt: d.settled_at ? new Date(d.settled_at).toISOString() : null,
      purchaseId: Number(d.purchase_id), purchaseNo: d.doc_no, supplier: d.supplier, products: st?.products ?? "", purchaseTotal: m2(total), investorTotal: m2(d.investor_total),
      unitsIn: D(st?.units_in).toString(),
    };
    if (d.status === "settled") {
      // frozen at settlement: what is left is the shop's now
      return { ...base, unitsLeft: "0", leftValue: "0.00", unitsSold: D(d.settled_units).toString(), cost: m2(D(d.settled_cost)), sales: m2(D(d.settled_sales)), profit: m2(D(d.settled_profit)), owner: m2(D(d.owner_profit)),
        toInvestors: m2(own.reduce((a, x) => a.plus(x.profit_amount), new Decimal(0))),
        stakes: own.map((x) => ({ investorId: Number(x.investor_id), name: x.name, amount: m2(x.amount), sharePct: D(x.share_pct).toString(), stake: stakeOf(x.amount), profit: m2(x.profit_amount) })) };
    }
    const profit = D(st?.sales).minus(D(st?.cost)).toDecimalPlaces(2);
    const split = splitProfit(profit, total, own.map((x) => ({ investorId: Number(x.investor_id), amount: x.amount, sharePct: x.share_pct })));
    const live = d.status === "open";
    return { ...base, unitsLeft: live ? D(st?.units_left).toString() : "0", leftValue: live ? m2(D(st?.left_value)) : "0.00", unitsSold: D(st?.units_sold).toString(), cost: m2(D(st?.cost)), sales: m2(D(st?.sales)), profit: m2(profit), owner: split.owner,
      toInvestors: m2(split.stakes.reduce((a, x) => a.plus(x.profit), new Decimal(0))),
      stakes: own.map((x, i) => ({ investorId: Number(x.investor_id), name: x.name, amount: m2(x.amount), sharePct: D(x.share_pct).toString(), stake: stakeOf(x.amount), profit: split.stakes[i]!.profit })) };
  });
}

export type PortalSummary = {
  investors: number; wallet: string; locked: string; invested: string; free: string;
  openDeals: number; settledDeals: number; unsoldValue: string;
  profit: string; toInvestors: string; owner: string; paidToInvestors: string;
};

/** The dashboard's figures: the money investors keep with us, and the profit to date (settled + so far on open deals). */
export async function portalSummary(db: Tx, session: Session, deals?: DealFig[]): Promise<PortalSummary> {
  const [t, all] = await Promise.all([investorTotals(db, session), deals ? Promise.resolve(deals) : dealFigures(db, session)]);
  const sum = (pick: (d: DealFig) => string, only?: DealFig["status"]) => m2(all.filter((d) => !only || d.status === only).reduce((a, d) => a.plus(pick(d)), new Decimal(0)));
  return {
    investors: t.count, wallet: t.wallet, locked: t.locked, invested: t.invested, free: t.free,
    openDeals: all.filter((d) => d.status === "open").length, settledDeals: all.filter((d) => d.status === "settled").length,
    unsoldValue: sum((d) => d.leftValue, "open"), profit: sum((d) => d.profit), toInvestors: sum((d) => d.toInvestors), owner: sum((d) => d.owner),
    paidToInvestors: sum((d) => d.toInvestors, "settled"),
  };
}

export type ProductFig = { productId: number; name: string; deals: number; unitsIn: string; unitsSold: string; unitsLeft: string; leftValue: string; sales: string; cost: string; profit: string };

/**
 * The stock bought with investors' money, by product: what came in, what has sold, what is left and the profit on it.
 * A settled deal counts the sales made up to its settlement; anything sold after that is the shop's.
 */
export async function productFigures(db: Tx, session: Session): Promise<ProductFig[]> {
  const bid = session.business!.id;
  const rows = await db.execute<{ product_id: number; name: string; deals: number; units_in: string; units_left: string; left_value: string; units_sold: string | null; cost: string | null; sales: string | null }>(sql`
    with lay as (select l.id, l.product_id, l.qty_in, case when dd.status = 'open' then l.qty_remaining else 0 end as left_q, l.unit_cost, dd.id as deal_id, dd.status, dd.settled_at
                 from stock_layers l join investment_deals dd on dd.purchase_id = l.source_document_id and dd.status <> 'cancelled'
                 where l.business_id = ${bid} and dd.business_id = ${bid}),
    al as (select product_id, count(distinct deal_id)::int as deals, sum(qty_in) as units_in, sum(left_q) as units_left, sum(left_q * unit_cost) as left_value from lay group by product_id),
    sold as (select lay.product_id, (a.quantity - a.qty_returned) as q, a.unit_cost, ${SALE_NET} as net
             from stock_layer_allocations a join lay on lay.id = a.layer_id
             join document_lines dl on dl.id = a.document_line_id join documents d on d.id = dl.document_id
             where d.type = 'sale' and d.status = 'final' and a.quantity - a.qty_returned > 0 and (lay.status = 'open' or d.created_at <= lay.settled_at)),
    sg as (select product_id, sum(q) as units_sold, sum(q * unit_cost) as cost, sum(q * coalesce(net, 0)) as sales from sold group by product_id)
    select al.product_id, pr.name, al.deals, al.units_in, al.units_left, al.left_value, sg.units_sold, sg.cost, sg.sales
    from al join products pr on pr.id = al.product_id left join sg on sg.product_id = al.product_id order by pr.name`);
  return rows.map((r) => {
    const sales = D(r.sales), cost = D(r.cost);
    return { productId: Number(r.product_id), name: r.name, deals: Number(r.deals), unitsIn: D(r.units_in).toString(), unitsSold: D(r.units_sold).toString(), unitsLeft: D(r.units_left).toString(),
      leftValue: m2(D(r.left_value)), sales: m2(sales), cost: m2(cost), profit: m2(sales.minus(cost)) };
  });
}

export type InvestorFig = { id: number; name: string; status: string; sharePct: string; wallet: string; locked: string; invested: string; free: string; openDeals: number; settledDeals: number; profitPaid: string; profitSoFar: string };

/** Each investor: their money with us, their deals, the profit paid and the profit so far on open deals. */
export async function investorFigures(db: Tx, session: Session, deals?: DealFig[]): Promise<InvestorFig[]> {
  const bid = session.business!.id;
  const [rows, all] = await Promise.all([
    db.execute<{ id: number; name: string; status: string; default_share_pct: string; wallet: string; locked: string; invested: string }>(sql`
      select i.id, c.display_name as name, i.status, i.default_share_pct, ${walletSql(sql`c.id`)} as wallet, i.locked_amount as locked, i.invested_amount as invested
      from investors i join contacts c on c.id = i.contact_id where i.business_id = ${bid} order by c.display_name`),
    deals ? Promise.resolve(deals) : dealFigures(db, session),
  ]);
  return rows.map((r) => {
    const mine = all.flatMap((d) => d.stakes.filter((x) => x.investorId === Number(r.id)).map((x) => ({ d, x })));
    const w = D(r.wallet), l = D(r.locked), inv = D(r.invested);
    const sum = (status: DealFig["status"]) => m2(mine.filter((m) => m.d.status === status).reduce((a, m) => a.plus(m.x.profit), new Decimal(0)));
    return { id: Number(r.id), name: r.name, status: r.status, sharePct: D(r.default_share_pct).toString(), wallet: m2(w), locked: m2(l), invested: m2(inv), free: m2(Decimal.max(w.minus(l).minus(inv), 0)),
      openDeals: mine.filter((m) => m.d.status === "open").length, settledDeals: mine.filter((m) => m.d.status === "settled").length, profitPaid: sum("settled"), profitSoFar: sum("open") };
  });
}

export type StatementLine = { id: number; at: string; kind: string; amount: string; lockedAfter: string; inDealsAfter: string; dealId: number | null; dealNo: string | null; purchaseId: number | null; purchaseNo: string | null; note: string | null; by: string | null };

/**
 * The investor's investment statement: every lock, unlock, money into a deal, money back and profit, oldest first, with
 * what was locked and what was in deals after each line. (The contact statement keeps only funds, own purchases, profit
 * and withdrawals — modules/investments.md §Statements.)
 */
export async function investorStatement(db: Tx, session: Session, investorId: number, f: { from?: string; to?: string; tz?: string } = {}): Promise<{ opening: { locked: string; inDeals: string }; lines: StatementLine[] }> {
  const bid = session.business!.id;
  const tz = f.tz ?? session.business!.timeZone ?? "Asia/Kolkata";
  const rows = await db.execute<{ id: number; created_at: string; kind: string; amount: string; locked_after: string; deal_id: number | null; deal_no: string | null; purchase_id: number | null; doc_no: string | null; note: string | null; by: string | null; day: string }>(sql`
    select e.id, e.created_at, e.kind, e.amount, e.locked_after, e.deal_id, d.deal_no, d.purchase_id, p.doc_no, e.note, u.first_name as by, (e.created_at at time zone ${tz})::date::text as day
    from investor_entries e left join investment_deals d on d.id = e.deal_id left join documents p on p.id = d.purchase_id left join users u on u.id = e.created_by
    where e.business_id = ${bid} and e.investor_id = ${investorId} order by e.id`); // entry order: a settlement may be dated earlier than when it was entered
  let inDeals = new Decimal(0), locked = new Decimal(0);
  const opening = { locked: "0.00", inDeals: "0.00" };
  const lines: StatementLine[] = [];
  for (const r of rows) {
    if (r.kind === "invest") inDeals = inDeals.plus(r.amount);
    else if (r.kind === "capital_return") inDeals = Decimal.max(inDeals.minus(r.amount), 0);
    locked = D(r.locked_after);
    if (f.to && r.day > f.to) break;
    if (f.from && r.day < f.from) { opening.locked = m2(locked); opening.inDeals = m2(inDeals); continue; }
    lines.push({ id: Number(r.id), at: new Date(r.created_at).toISOString(), kind: r.kind, amount: m2(r.amount), lockedAfter: m2(locked), inDealsAfter: m2(inDeals),
      dealId: r.deal_id == null ? null : Number(r.deal_id), dealNo: r.deal_no, purchaseId: r.purchase_id == null ? null : Number(r.purchase_id), purchaseNo: r.doc_no, note: r.note, by: r.by });
  }
  return { opening, lines };
}

export const ENTRY_LABEL: Record<string, string> = { lock: "Locked", unlock: "Unlocked", invest: "Put into a deal", capital_return: "Money back", profit: "Profit", payout: "Paid to them", loss: "Loss" };
