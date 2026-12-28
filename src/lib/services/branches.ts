import "server-only";
import { sql, type SQL } from "drizzle-orm";
import Decimal from "decimal.js";
import { getDb } from "@/lib/db/client";
import { allLocations, myLocationsSql } from "@/lib/auth/locations";
import { can, type Session } from "@/lib/auth/session";
import { AppError } from "@/lib/errors";
import { window } from "@/lib/reports/sql";
import type { ReportFilters } from "@/lib/reports/types";
import { REPAIR_OPEN, REPAIR_STATUS_LABEL } from "@/lib/services/repair-settings";
import { grossOf, incomeOf, moduleBreakdown } from "./reports/profit-modules";

/**
 * Branch reports (docs/modules/branches.md; the tabs are in reports/branches.ts): one line per branch for the main-branch people (`location.overview`).
 * They see the branches they are given and no others: all of them with `location.access_all`, else the ones ticked on
 * their user (6 of 8 ticked = 6 lines, and totals of those 6). Each figure follows the report that owns it, so a number here and the
 * report it opens agree: sales = final bills less returns, tax included (dashboard); repairs = the Jobs summary, internal
 * jobs left out; profit = the Profit & loss statement run for that branch.
 * Whatever has no branch (business-wide rent, a payment without a shop) or sits in a deleted branch is its own line, so
 * the lines add up to the whole business; only someone with every branch sees that line.
 */
export type RepairFigures = { received: number; delivered: number; inShop: number; overdue: number; /** jobs in the shop now, and those closed in the period, by status */ byStatus: Record<string, number> };
export type ProfitFigures = { income: string; gross: string; costs: string; net: string };
export type BranchFigures = {
  /** null = not tied to a branch */ id: number | null; name: string; active: boolean;
  sales?: { net: string; bills: number; returns: string };
  repairs?: RepairFigures;
  collected?: { total: string; byMethod: Array<{ method: string; amount: string }> };
  /** still owed on final bills today, whatever the period */ due?: string;
  profit?: ProfitFigures;
};
export type BranchOverview = { branches: BranchFigures[]; total: BranchFigures; show: BranchParts; every: boolean };
export type BranchParts = { sales: boolean; repairs: boolean; collected: boolean; due: boolean; profit: boolean };

/** May open the screen: its own permission, and at least one branch to show. */
export const seesBranchOverview = (s: Session) => can(s, "location.overview") && (allLocations(s) || s.locationIds.length > 0);

/** Each column needs the permission of the figures behind it, as on the dashboard. */
export const branchParts = (s: Session): BranchParts => ({
  sales: can(s, "sale.view_all") || can(s, "report.sales"),
  repairs: !!s.business?.enabledModules?.repair && (can(s, "repair.view_all") || can(s, "repair.report.all")),
  collected: can(s, "payment.view_all") || can(s, "report.payments"),
  due: can(s, "report.ageing_receivable") || can(s, "contact.customer.view_all"),
  profit: can(s, "report.profit_loss"),
});

const OPEN = sql`(${sql.join(REPAIR_OPEN.map((x) => sql`${x}`), sql`, `)})`;
const CLOSED_AT = sql`coalesce(j.delivered_at, j.updated_at)`;
type Loc = number | null;
const D = (v: unknown) => new Decimal((v as string | number | null) ?? 0);

/**
 * The branches a person's figures cover, for every query behind the Branch reports. `branch` narrows to one of them; an
 * id they are not given matches nothing. Strictly their own — not `locScope`, which `report.view_all_locations` opens to
 * every branch.
 */
export async function branchScope(session: Session, branch: number | null = null) {
  if (!seesBranchOverview(session)) throw new AppError("You need permission: location.overview");
  const db = await getDb(), bid = session.business!.id;
  const mine = (col: string): SQL => (branch ? sql`(${myLocationsSql(session, col, { nullOpen: false })} and ${sql.raw(col)} = ${branch})` : myLocationsSql(session, col, { nullOpen: false }));
  /** the row's branch, null for a deleted one (its rows go to the "no branch" line) */
  const loc = (col: string): SQL => sql`(select l.id::int from locations l where l.id = ${sql.raw(col)} and l.business_id = ${bid} and l.deleted_at is null)`;
  const rows = await db.execute<{ id: number; name: string; is_active: boolean }>(sql`select id::int, name, is_active from locations where business_id = ${bid} and deleted_at is null and ${mine("id")} order by name, id`);
  return { db, bid, mine, loc, locs: rows.map((r) => ({ id: Number(r.id), name: r.name, active: r.is_active })), /** every branch, so the "no branch" line too */ every: allLocations(session) && !branch, one: !!branch };
}
export type BranchScope = Awaited<ReturnType<typeof branchScope>>;

/** `only`: the figures wanted (each still needs its permission), so a tab doesn't work out the others. */
export async function branchOverview(session: Session, period: ReportFilters, opts: { only?: Array<keyof BranchParts>; branch?: number | null } = {}): Promise<BranchOverview> {
  const { db, bid, mine: mineOnly, loc: LOC, locs, every } = await branchScope(session, opts.branch);
  const f: ReportFilters = { ...period, locationId: null, params: {} };
  const may = branchParts(session);
  const show = Object.fromEntries(Object.entries(may).map(([k, v]) => [k, v && (!opts.only || opts.only.includes(k as keyof BranchParts))])) as BranchParts;
  const none = <T>() => Promise.resolve([] as T[]);

  const [sales, due, money, jobs, jobFlow] = await Promise.all([
    show.sales ? db.execute<{ loc: Loc; net: string; bills: number; returns: string }>(sql`
      select ${LOC("d.location_id")} as loc, sum(case when d.type = 'sale' then d.grand_total else -d.grand_total end) as net,
        count(*) filter (where d.type = 'sale')::int as bills, coalesce(sum(d.grand_total) filter (where d.type = 'sale_return'), 0) as returns
      from documents d where d.business_id = ${bid} and d.type in ('sale', 'sale_return') and d.status = 'final' and ${window(f, "d.doc_date")} and ${mineOnly("d.location_id")} group by 1`) : none<never>(),
    show.due ? db.execute<{ loc: Loc; v: string }>(sql`
      select ${LOC("d.location_id")} as loc, sum(d.grand_total - d.paid_total) as v from documents d
      where d.business_id = ${bid} and d.type = 'sale' and d.status = 'final' and d.grand_total - d.paid_total > 0.005 and ${mineOnly("d.location_id")} group by 1`) : none<never>(),
    // from customers: receipts less the change and refunds given back; not transfers between accounts, capital or loans
    show.collected ? db.execute<{ loc: Loc; method: string; v: string }>(sql`
      select ${LOC("p.location_id")} as loc, pm.name as method, sum(case when p.direction = 'in' then p.amount else -p.amount end) as v
      from payments p join payment_methods pm on pm.id = p.payment_method_id
      where p.business_id = ${bid} and p.deleted_at is null and p.transfer_id is null and p.ledger_key is null and ${window(f, "p.paid_at")} and ${mineOnly("p.location_id")}
        and ((p.direction = 'in' and not p.is_refund and not p.is_change_return) or (p.direction = 'out' and (p.is_refund or p.is_change_return)))
      group by 1, pm.id, pm.name, pm.sort_order order by pm.sort_order, pm.name`) : none<never>(),
    show.repairs ? db.execute<{ loc: Loc; status: string; n: number }>(sql`
      select ${LOC("j.location_id")} as loc, j.status, count(*)::int as n from repair_jobs j
      where j.business_id = ${bid} and j.deleted_at is null and ${mineOnly("j.location_id")} and not j.is_internal and (j.status in ${OPEN} or ${window(f, CLOSED_AT)}) group by 1, 2`) : none<never>(),
    show.repairs ? db.execute<{ loc: Loc; received: number; delivered: number; overdue: number }>(sql`
      select ${LOC("j.location_id")} as loc, count(*) filter (where ${window(f, "j.created_at")})::int as received,
        count(*) filter (where j.status = 'delivered' and ${window(f, "j.delivered_at")})::int as delivered,
        count(*) filter (where j.status in ${OPEN} and j.status <> 'ready' and j.promised_at < now())::int as overdue
      from repair_jobs j where j.business_id = ${bid} and j.deleted_at is null and ${mineOnly("j.location_id")} and not j.is_internal group by 1`) : none<never>(),
  ]);

  const profitOf = async (locationId: number | null): Promise<ProfitFigures> => {
    const b = await moduleBreakdown(session, { ...f, locationId, params: { split: "none" } });
    let income = D(0), gross = D(0), own = D(0);
    for (const m of b.mods) { const x = b.fig[m]; income = income.plus(incomeOf(x)); gross = gross.plus(grossOf(x)); own = own.plus(x.staff).plus(x.losses); }
    const costs = own.plus(b.sharedTotal);
    return { income: income.toFixed(2), gross: gross.toFixed(2), costs: costs.toFixed(2), net: gross.minus(costs).toFixed(2) };
  };
  // the statement is several queries: a few branches at a time, not all of them at once
  const profits = new Map<Loc, ProfitFigures>();
  if (show.profit) {
    const todo: Loc[] = [...(every ? [null] : []), ...locs.map((l) => l.id)];
    for (let i = 0; i < todo.length; i += 3) await Promise.all(todo.slice(i, i + 3).map(async (id) => { profits.set(id, await profitOf(id)); }));
  }
  const addProfit = (k: keyof ProfitFigures) => locs.reduce((a, l) => a.plus(D(profits.get(l.id)?.[k])), D(0));
  const whole: ProfitFigures | undefined = !show.profit ? undefined : profits.get(null) ?? { income: addProfit("income").toFixed(2), gross: addProfit("gross").toFixed(2), costs: addProfit("costs").toFixed(2), net: addProfit("net").toFixed(2) };

  const line = (id: Loc | "all", name: string, active: boolean): BranchFigures => {
    const mine = <T extends { loc: Loc }>(rows: Iterable<T>) => [...rows].filter((r) => id === "all" || (r.loc == null ? null : Number(r.loc)) === id);
    const out: BranchFigures = { id: id === "all" ? null : id, name, active };
    const add = (xs: unknown[]) => xs.reduce((a: Decimal, x) => a.plus(D(x)), D(0));
    if (show.sales) { const r = mine(sales); out.sales = { net: add(r.map((x) => x.net)).toFixed(2), bills: r.reduce((a, x) => a + Number(x.bills), 0), returns: add(r.map((x) => x.returns)).toFixed(2) }; }
    if (show.due) out.due = add(mine(due).map((x) => x.v)).toFixed(2);
    if (show.collected) {
      const by = new Map<string, Decimal>();
      for (const x of mine(money)) by.set(x.method, (by.get(x.method) ?? D(0)).plus(D(x.v)));
      out.collected = { total: add([...by.values()]).toFixed(2), byMethod: [...by].filter(([, v]) => !v.isZero()).map(([method, v]) => ({ method, amount: v.toFixed(2) })) };
    }
    if (show.repairs) {
      const flow = mine(jobFlow), sum = (k: "received" | "delivered" | "overdue") => flow.reduce((a, x) => a + Number(x[k]), 0);
      const n = new Map<string, number>();
      for (const x of mine(jobs)) n.set(x.status, (n.get(x.status) ?? 0) + Number(x.n));
      const byStatus = Object.fromEntries(Object.keys(REPAIR_STATUS_LABEL).filter((k) => n.get(k)).map((k) => [k, n.get(k)!]));
      out.repairs = { received: sum("received"), delivered: sum("delivered"), overdue: sum("overdue"), inShop: REPAIR_OPEN.reduce((a, k) => a + (n.get(k) ?? 0), 0), byStatus };
    }
    if (show.profit) {
      if (id === "all") out.profit = whole;
      else if (id !== null) out.profit = profits.get(id);
      else {
        const rest = (k: keyof ProfitFigures) => D(whole![k]).minus(addProfit(k)).toFixed(2);
        out.profit = { income: rest("income"), gross: rest("gross"), costs: rest("costs"), net: rest("net") };
      }
    }
    return out;
  };
  const isEmpty = (b: BranchFigures) => !Number(b.sales?.net) && !b.sales?.bills && !Number(b.due) && !b.collected?.byMethod.length && !b.repairs?.received && !Object.keys(b.repairs?.byStatus ?? {}).length
    && !Number(b.profit?.income) && !Number(b.profit?.costs) && !Number(b.profit?.net);
  const branches = locs.map((l) => line(l.id, l.name, l.active)).filter((b) => b.active || !isEmpty(b));
  const loose = every ? line(null, "Not tied to a branch", true) : null;
  if (loose && !isEmpty(loose)) branches.push(loose);
  return { branches, total: line("all", every ? "All branches" : "Your branches", true), show, every };
}
