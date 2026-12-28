import "server-only";
import { sql } from "drizzle-orm";
import Decimal from "decimal.js";
import { can, type Session } from "@/lib/auth/session";
import type { Column, Kpi, ReportDef, ReportFilters, ReportResult, ReportView, Row } from "@/lib/reports/types";
import { NOT_ASSET, window } from "@/lib/reports/sql";
import { branchOverview, branchParts, branchScope, seesBranchOverview, type BranchFigures, type BranchParts, type BranchScope } from "@/lib/services/branches";
import { REPAIR_OPEN, REPAIR_STATUS_LABEL, repairSettings, statusLabels } from "@/lib/services/repair-settings";
import { STOCK_VALUE_BY_PAIR } from "@/lib/services/stock-value";
import { BILL_MONEY } from "./repair";
import { LOW_STOCK_CTES, OWN_STOCK } from "./stock";

/**
 * Branch reports (docs/modules/branches.md, mock-up docs/mockups/all-branches.html): one report, a tab per module, a
 * line per branch the user is given. A tab shows only when its module is on and the user holds the permission of its
 * figures; each figure counts as the module's own report counts it, so a line and the report it opens agree.
 */

type Tab = {
  label: string; hint: string; undated?: boolean;
  open: (s: Session, parts: BranchParts) => boolean;
  run: (s: Session, f: ReportFilters) => Promise<ReportResult>;
};
const D = (v: unknown) => new Decimal((v as string | number | null | undefined) ?? 0);
const on = (s: Session, module: string) => !!s.business?.enabledModules?.[module];
const branchId = (f: ReportFilters) => Number(f.params.branch) || f.locationId;

const money = (key: string, label: string, x: Partial<Column> = {}): Column => ({ key, label, kind: "money", ...x });
const int = (key: string, label: string, x: Partial<Column> = {}): Column => ({ key, label, kind: "int", ...x });

/** The report a branch's name opens, with the same dates. No link when the user may not open it. */
function opener(s: Session, f: ReportFilters, to: { report?: string; perm: string; path?: string; dated?: boolean }) {
  if (!to.perm.split("|").some((k) => can(s, k))) return () => null;
  const q = f.range === "custom" ? `&from=${f.from}&to=${f.to}` : `&range=${f.range}`;
  return (id: number | null) => (id == null ? null : to.path ? `${to.path}${id}${to.dated ? q : ""}` : `/reports/${to.report}?locationId=${id}${q}`);
}

type Line = { id: number | null; name: string; v: Record<string, unknown> };
/** Lines + a totals row + the tiles (`tiles`: column keys). `total` overrides sums that don't add up (an average). */
function table(sc: { every: boolean; one: boolean }, columns: Column[], lines: Line[], href: (id: number | null) => string | null, tiles: string[], x: { note?: string; total?: Row } = {}): ReportResult {
  const totals: Row = { branch: sc.one ? null : sc.every ? "All branches" : "Total of my branches" };
  for (const c of columns) if (!c.noTotal) totals[c.key] = lines.reduce((a, l) => a.plus(D(l.v[c.key])), D(0)).toFixed(c.kind === "int" ? 0 : c.kind === "qty" ? 3 : 2);
  Object.assign(totals, x.total);
  const kpis = tiles.flatMap((k): Kpi[] => {
    const c = columns.find((y) => y.key === k);
    if (!c) return [];
    const v = String(totals[k] ?? "0"), bad = (c.warn === "above" && Number(v) > 0) || (c.warn === "below" && Number(v) < 0);
    return [{ label: c.label, value: v, kind: c.kind as Kpi["kind"], tone: bad ? "red" : "neutral" }];
  });
  const cell = (c: Column, v: unknown) => (v == null && c.noTotal ? null : D(v).toFixed(c.kind === "int" ? 0 : c.kind === "qty" ? 3 : 2));
  return {
    columns: [{ key: "branch", label: "Branch", href: "_href" }, ...columns.map((c, i) => (i === columns.length - 1 ? { ...c, figure: true } : c))],
    rows: lines.map((l) => ({ branch: l.name, _href: href(l.id), ...Object.fromEntries(columns.map((c) => [c.key, cell(c, l.v[c.key])])) })),
    totals, kpis, note: x.note,
  };
}

/** Rows grouped by branch (`loc`) → one line per branch, and "Not tied to a branch" when it has something. */
function linesOf(sc: BranchScope, rows: Array<Record<string, unknown>>): Line[] {
  const at = (id: number | null) => Object.assign({}, ...rows.filter((r) => (r.loc == null ? null : Number(r.loc)) === id));
  const some = (v: Record<string, unknown>) => Object.entries(v).some(([k, x]) => k !== "loc" && Number(x));
  const lines: Line[] = sc.locs.map((l) => ({ id: l.id, name: l.name, v: at(l.id), active: l.active })).filter((l) => l.active || some(l.v));
  if (sc.every && some(at(null))) lines.push({ id: null, name: LOOSE, v: at(null) });
  return lines;
}
const LOOSE = "Not tied to a branch";

/** The tabs drawn from the shared overview (services/branches.ts). */
async function fromOverview(s: Session, f: ReportFilters, only: Array<keyof BranchParts>, columns: (p: BranchParts) => Column[], values: (b: BranchFigures) => Record<string, unknown>, to: Parameters<typeof opener>[2], tiles: string[], x: { note?: string; average?: boolean } = {}) {
  const o = await branchOverview(s, f, { only, branch: branchId(f) });
  const cols = columns(o.show);
  return table({ every: o.every, one: !!branchId(f) }, cols, o.branches.map((b) => ({ id: b.id, name: b.name, v: values(b) })), opener(s, f, to), tiles, { note: x.note, total: x.average ? { avg: values(o.total).avg as string } : undefined });
}
const average = (b: BranchFigures) => (b.sales?.bills ? D(b.sales.net).plus(b.sales.returns).div(b.sales.bills).toFixed(2) : null);

const TABS: Record<string, Tab> = {
  summary: {
    label: "Summary", hint: "The main figure of every module", open: (_s, p) => Object.values(p).some(Boolean),
    run: (s, f) => fromOverview(s, f, ["sales", "repairs", "collected", "due", "profit"], (p) => [
      ...(p.sales ? [money("sales", "Sales")] : []),
      ...(p.repairs ? [int("received", "Repairs received"), int("ready", "Repairs ready")] : []),
      ...(p.collected ? [money("collected", "Payment collected")] : []), ...(p.due ? [money("owe", "Customers owe")] : []),
      ...(p.profit ? [money("costs", "Expenses and losses"), money("net", "Net profit", { warn: "below" })] : []),
    ], (b) => ({ sales: b.sales?.net, received: b.repairs?.received, ready: b.repairs && (b.repairs.byStatus.ready ?? 0), collected: b.collected?.total, owe: b.due, costs: b.profit?.costs, net: b.profit?.net }),
    { path: "/reports/branches?branch=", dated: true, perm: "location.overview" }, ["sales", "received", "collected", "net"],
    { note: "Sales are final bills less returns, tax included. Repairs ready and Customers owe are as of now, the rest is for the dates chosen." }),
  },
  sales: {
    label: "Sales", hint: "Bills, returns and average bill", open: (_s, p) => p.sales,
    run: (s, f) => fromOverview(s, f, ["sales", "collected", "due"], (p) => [
      int("bills", "Bills"), money("returns", "Returns"), money("avg", "Average bill", { noTotal: true }),
      ...(p.collected ? [money("collected", "Collected")] : []), ...(p.due ? [money("owe", "Customers owe")] : []), money("sales", "Sales"),
    ], (b) => ({ bills: b.sales?.bills, returns: b.sales?.returns, avg: average(b), collected: b.collected?.total, owe: b.due, sales: b.sales?.net }),
    { report: "sales", perm: "report.sales|sale.view_own" }, ["sales", "bills", "returns", "owe"],
    { average: true, note: "Sales are final bills less returns, tax included. Customers owe is what is open on bills today, whatever the dates." }),
  },
  repairs: { label: "Repairs", hint: "Jobs by status, labour and profit", open: (_s, p) => p.repairs, run: repairs },
  payments: {
    label: "Payments", hint: "Money received from customers, by method", open: (_s, p) => p.collected,
    run: async (s, f) => {
      const o = await branchOverview(s, f, { only: ["collected", "due"], branch: branchId(f) });
      const methods = o.total.collected!.byMethod.map((m) => m.method);
      // a method whose branches cancel out is missing from the total but not from a branch
      for (const b of o.branches) for (const m of b.collected!.byMethod) if (!methods.includes(m.method)) methods.push(m.method);
      const cols = [...methods.map((m, i) => money(`m${i}`, m)), ...(o.show.due ? [money("owe", "Customers owe")] : []), money("collected", "Collected")];
      const lines = o.branches.map((b) => ({ id: b.id, name: b.name, v: { ...Object.fromEntries(methods.map((m, i) => [`m${i}`, b.collected!.byMethod.find((x) => x.method === m)?.amount ?? 0])), owe: b.due, collected: b.collected!.total } }));
      return table({ every: o.every, one: !!branchId(f) }, cols, lines, opener(s, f, { report: "collection-by-method", perm: "report.payments" }), ["collected", "m0", "m1", "owe"],
        { note: "Money received from customers less change and refunds given back. Transfers between accounts, capital and loans are left out." });
    },
  },
  profit: {
    label: "Profit & loss", hint: "The profit and loss of each branch", open: (_s, p) => p.profit,
    run: (s, f) => fromOverview(s, f, ["profit"], () => [money("income", "Income"), money("cogs", "Cost of goods"), money("gross", "Gross profit", { warn: "below" }), money("costs", "Expenses and losses"), money("net", "Net profit", { warn: "below" })],
      (b) => ({ income: b.profit!.income, cogs: D(b.profit!.income).minus(b.profit!.gross).toFixed(2), gross: b.profit!.gross, costs: b.profit!.costs, net: b.profit!.net }),
      { report: "profit-loss", perm: "report.profit_loss" }, ["income", "gross", "costs", "net"],
      { note: "The Profit & loss statement run for each branch, before tax. Costs entered without a branch (head-office rent) are on their own line, shown to people who have every branch." }),
  },
  purchases: { label: "Purchases", hint: "Bought from suppliers", open: (s) => can(s, "report.purchases"), run: purchases },
  expenses: { label: "Expenses", hint: "Expenses by kind", open: (s) => can(s, "report.expenses"), run: expenses },
  stock: { label: "Stock", hint: "What is on the shelf now", undated: true, open: (s) => can(s, "report.stock") || can(s, "report.stock_value"), run: stock },
  used: { label: "Used devices", hint: "Second-hand devices bought and sold", open: (s) => on(s, "used_devices") && can(s, "used_devices.report"), run: usedDevices },
  rental: { label: "Rental", hint: "Items out, income and deposits", open: (s) => on(s, "rental") && can(s, "rental.report.all"), run: rental },
};

async function repairs(s: Session, f: ReportFilters): Promise<ReportResult> {
  const branch = branchId(f), withMoney = can(s, "repair.report.all"), withProfit = withMoney && can(s, "repair.view_part_cost");
  const sc = await branchScope(s, branch);
  const [o, bills] = await Promise.all([
    branchOverview(s, f, { only: ["repairs"], branch }),
    withMoney ? sc.db.execute<Row>(sql`
      select ${sc.loc("j.location_id")} as loc, sum(bm.labour) as labour, sum(bm.labour + bm.parts - bm.cost) as profit
        from repair_jobs j join documents d on d.id = j.sale_document_id and d.status = 'final' ${BILL_MONEY}
       where j.business_id = ${sc.bid} and j.deleted_at is null and not j.is_internal and ${sc.mine("j.location_id")} and j.status = 'delivered' and ${window(f, "j.delivered_at")} group by 1`) : Promise.resolve([] as Row[]),
  ]);
  const labels = statusLabels(repairSettings(s.business!.settings));
  const has = (k: string) => o.branches.some((b) => b.repairs!.byStatus[k]);
  // the usual stages always, the others only when a job is in them; "delivered" has its own count, by delivery date
  const usual = ["received", "in_progress", "waiting_parts", "ready"];
  const order = Object.keys(REPAIR_STATUS_LABEL).filter((k) => k !== "delivered" && (usual.includes(k) || has(k)));
  const label = (k: string) => (k === "received" && labels[k] === REPAIR_STATUS_LABEL.received ? "Not started" : labels[k]!);
  const openNow = order.filter((k) => (REPAIR_OPEN as readonly string[]).includes(k)), closed = order.filter((k) => !openNow.includes(k));
  const cols = [
    int("in", "Received"), ...openNow.map((k) => int(`s_${k}`, label(k))), int("overdue", "Overdue", { warn: "above" }), int("out", "Delivered"), ...closed.map((k) => int(`s_${k}`, label(k))),
    ...(withMoney ? [money("labour", "Labour")] : []), ...(withProfit ? [money("profit", "Repair profit", { warn: "below" })] : []),
  ];
  const lines = o.branches.map((b): Line => {
    const m = bills.find((r) => (r.loc == null ? null : Number(r.loc)) === b.id);
    return { id: b.id, name: b.name, v: { in: b.repairs!.received, out: b.repairs!.delivered, overdue: b.repairs!.overdue, labour: m?.labour ?? 0, profit: m?.profit ?? 0, ...Object.fromEntries(order.map((k) => [`s_${k}`, b.repairs!.byStatus[k] ?? 0])) } };
  });
  return table({ every: o.every, one: !!branch }, cols, lines, opener(s, f, { path: "/repairs?loc=", perm: "repair.view_all" }), ["in", "out", "overdue", withProfit ? "profit" : "labour"],
    { note: `Received, delivered${closed.length ? `, ${closed.map((k) => label(k).toLowerCase()).join(", ")}` : ""}${withMoney ? ", labour and profit" : ""} are for the dates chosen; the other stages and overdue are as of now.${withMoney ? " Labour and profit are of delivered jobs, before tax." : ""}` });
}

async function purchases(s: Session, f: ReportFilters): Promise<ReportResult> {
  const sc = await branchScope(s, branchId(f)), owe = can(s, "report.ageing_payable") || can(s, "contact.supplier.view_all");
  const inside = window(f, "d.doc_date");
  const rows = await sc.db.execute<Row>(sql`
    select ${sc.loc("d.location_id")} as loc, count(*) filter (where ${inside})::int as n, coalesce(sum(d.grand_total) filter (where ${inside}), 0) as total,
      coalesce(sum(d.paid_total) filter (where ${inside}), 0) as paid, coalesce(sum(d.grand_total - d.paid_total) filter (where d.grand_total - d.paid_total > 0.005), 0) as owe
    from documents d where d.business_id = ${sc.bid} and d.type = 'purchase' and d.status in ('received', 'partially_received') and ${sc.mine("d.location_id")} group by 1`);
  return table(sc, [int("n", "Purchases"), money("paid", "Paid"), ...(owe ? [money("owe", "We owe")] : []), money("total", "Amount")], linesOf(sc, owe ? rows : rows.map(({ owe: _o, ...r }) => r)), opener(s, f, { report: "purchases", perm: "report.purchases" }), ["total", "n", "paid", "owe"],
    { note: `Purchases received in the dates chosen, tax included.${owe ? " We owe is what is open on purchases today, whatever the dates." : ""}` });
}

/** Expense heads with their own column; the rest go under Other. */
const HEADS = 6;
async function expenses(s: Session, f: ReportFilters): Promise<ReportResult> {
  const sc = await branchScope(s, branchId(f));
  const rows = await sc.db.execute<{ loc: number | null; head: string; v: string }>(sql`
    select ${sc.loc("d.location_id")} as loc, coalesce(ec.name, 'Uncategorised') as head, sum(d.grand_total) as v
    from documents d left join expense_categories ec on ec.id = d.expense_category_id
    where d.business_id = ${sc.bid} and d.type = 'expense' and d.status = 'final' and ${NOT_ASSET} and ${window(f, "d.doc_date")} and ${sc.mine("d.location_id")} group by 1, 2`);
  const by = new Map<string, Decimal>();
  for (const r of rows) by.set(r.head, (by.get(r.head) ?? D(0)).plus(D(r.v)));
  const heads = [...by].sort((a, b) => b[1].cmp(a[1]) || a[0].localeCompare(b[0])).map(([h]) => h);
  const own = heads.length <= HEADS + 1 ? heads : heads.slice(0, HEADS), rest = heads.length > own.length;
  const perBranch = new Map<number | null, Record<string, Decimal>>();
  const add = (o: Record<string, Decimal>, k: string, v: string) => { o[k] = (o[k] ?? D(0)).plus(D(v)); };
  for (const r of rows) {
    const id = r.loc == null ? null : Number(r.loc), o = perBranch.get(id) ?? {}, i = own.indexOf(r.head);
    add(o, i >= 0 ? `h${i}` : "other", r.v); add(o, "total", r.v); perBranch.set(id, o);
  }
  const cols = [...own.map((h, i) => money(`h${i}`, h)), ...(rest ? [money("other", "All other")] : []), money("total", "Total")];
  return table(sc, cols, linesOf(sc, [...perBranch].map(([loc, o]) => ({ loc, ...o }))), opener(s, f, { report: "expenses", perm: "report.expenses" }), ["total", "h0", "h1", "h2"],
    { note: "Expenses booked in the dates chosen, tax included. Shop assets are left out: they are not a cost." });
}

async function stock(s: Session, f: ReportFilters): Promise<ReportResult> {
  const sc = await branchScope(s, branchId(f)), value = can(s, "report.stock_value") || can(s, "product.view_stock_value");
  const [held, low] = await Promise.all([
    sc.db.execute<Row>(sql`with lay as (${STOCK_VALUE_BY_PAIR(sc.bid)})
      select sl.location_id as loc, sum(sl.qty_on_hand) as qty, count(*)::int as items, sum(coalesce(lay.cost_value, 0)) as value
      from stock_levels sl join variations v on v.id = sl.variation_id join products p on p.id = v.product_id
      left join lay on lay.variation_id = sl.variation_id and lay.location_id = sl.location_id
      where v.business_id = ${sc.bid} and ${OWN_STOCK} and sl.qty_on_hand <> 0 and ${sc.mine("sl.location_id")} group by 1`),
    sc.db.execute<Row>(sql`${LOW_STOCK_CTES(sc.bid, sc.mine("pl.location_id"))} select location_id as loc, count(*)::int as low from base where threshold is not null and qty_on_hand <= threshold group by 1`),
  ]);
  const known = new Set(sc.locs.map((l) => l.id)); // stock left in a deleted branch joins the "no branch" line
  const at = (r: Row) => (known.has(Number(r.loc)) ? Number(r.loc) : null);
  const merged = new Map<number | null, Record<string, unknown>>();
  for (const r of [...held, ...low]) { const id = at(r), o = merged.get(id) ?? { loc: id }; for (const k of ["qty", "items", "value", "low"]) if (r[k] != null) o[k] = D(o[k]).plus(D(r[k])); merged.set(id, o); }
  return table(sc, [int("items", "Items in stock"), { key: "qty", label: "Quantity", kind: "qty" }, int("low", "Low on stock", { warn: "above" }), ...(value ? [money("value", "Stock value")] : [])], linesOf(sc, [...merged.values()]),
    opener(s, f, { path: "/reports/stock?locationId=", perm: "report.stock" }), ["value", "items", "low"], { note: "As of now, valued at cost. An item kept in two branches counts once in each." });
}

async function usedDevices(s: Session, f: ReportFilters): Promise<ReportResult> {
  const sc = await branchScope(s, branchId(f)), cost = can(s, "used_devices.view_buy_price");
  const [bought, sold] = await Promise.all([
    sc.db.execute<Row>(sql`select ${sc.loc("d.location_id")} as loc, count(*)::int as bought, sum(d.grand_total) as paid from documents d
      where d.business_id = ${sc.bid} and d.type = 'purchase' and d.sub_type = 'used_buy' and d.status <> 'cancelled' and ${window(f, "d.doc_date")} and ${sc.mine("d.location_id")} group by 1`),
    sc.db.execute<Row>(sql`select ${sc.loc("sd.location_id")} as loc, count(*)::int as sold, sum(sl.unit_price_inc) as sales, sum(sl.unit_price_exc - coalesce(ps.unit_cost, 0)) as profit
      from used_device_details u join product_serials ps on ps.id = u.serial_id join document_lines sl on sl.id = ps.sale_line_id join documents sd on sd.id = sl.document_id
      where u.business_id = ${sc.bid} and ps.business_id = ${sc.bid} and ps.status = 'sold' and ${window(f, "ps.sold_at")} and ${sc.mine("sd.location_id")} group by 1`),
  ]);
  return table(sc, [int("bought", "Bought"), ...(cost ? [money("paid", "Bought for")] : []), int("sold", "Sold"), money("sales", "Sold for"), ...(cost ? [money("profit", "Profit", { warn: "below" })] : [])], linesOf(sc, [...bought, ...sold]), () => null,
    ["bought", "sold", "sales", "profit"], { note: `Devices bought and sold in the dates chosen.${cost ? " Profit is the selling price before tax less what the device cost, repairs to it included." : ""}` });
}

async function rental(s: Session, f: ReportFilters): Promise<ReportResult> {
  const sc = await branchScope(s, branchId(f));
  const [out, billed, held] = await Promise.all([
    sc.db.execute<Row>(sql`select ${sc.loc("r.location_id")} as loc, count(distinct r.id)::int as out_now, count(distinct r.id) filter (where b.end_at < now())::int as late
      from rental_bookings b join rental_orders r on r.id = b.rental_id where b.business_id = ${sc.bid} and r.business_id = ${sc.bid} and b.status = 'out' and ${sc.mine("r.location_id")} group by 1`),
    sc.db.execute<Row>(sql`select ${sc.loc("d.location_id")} as loc, count(*)::int as bills, sum(d.grand_total) as income from documents d
      where d.business_id = ${sc.bid} and d.type = 'sale' and d.sub_type = 'rental' and d.status = 'final' and ${window(f, "d.doc_date")} and ${sc.mine("d.location_id")} group by 1`),
    // as depositsHeldList (services/rental-reports.ts): deposits not yet used on a bill or given back
    sc.db.execute<Row>(sql`select ${sc.loc("h.location_id")} as loc, sum(h.held) as held from (
        select r.location_id, p.amount - coalesce((select sum(a.amount) from payment_allocations a where a.payment_id = p.id), 0)
          - coalesce((select sum(x.amount) from payments x where x.refund_of_payment_id = p.id and x.deleted_at is null), 0) as held
        from payments p join rental_orders r on r.id = p.ref_id and r.business_id = ${sc.bid}
        where p.business_id = ${sc.bid} and p.purpose = 'deposit' and p.direction = 'in' and not p.is_refund and p.deleted_at is null and p.ref_type = 'rental') h
      where h.held > 0.004 and ${sc.mine("h.location_id")} group by 1`),
  ]);
  return table(sc, [int("out_now", "Out now"), int("late", "Late to return", { warn: "above" }), int("bills", "Bills"), money("held", "Deposits held"), money("income", "Rent income")], linesOf(sc, [...out, ...billed, ...held]), () => null,
    ["out_now", "late", "income", "held"], { note: "Rent income is billed in the dates chosen, tax included. Rentals out, late ones and deposits are as of now." });
}

const viewOf = (value: string, t: Tab): ReportView => ({ value, label: t.label, hint: t.hint, undated: t.undated });
const viewsFor = (s: Session): ReportView[] => {
  if (!seesBranchOverview(s)) return [];
  const parts = branchParts(s);
  return Object.entries(TABS).filter(([, t]) => t.open(s, parts)).map(([k, t]) => viewOf(k, t));
};

export const BRANCH_REPORTS: ReportDef[] = [{
  slug: "branches", title: "Branch reports", group: "branches", perm: "location.overview", noLocation: true, defaultRange: "this_month", ranges: ["today", "week", "this_month", "fy"], tabsOnPhone: true,
  description: "Every module's figures side by side for the branches you are given: sales, repairs, payments, profit, purchases, expenses, stock.",
  views: Object.entries(TABS).map(([k, t]) => viewOf(k, t)),
  viewsFor,
  params: async (s) => {
    if (!seesBranchOverview(s)) return [];
    const { locs } = await branchScope(s);
    return locs.length > 1 ? [{ key: "branch", label: "Branch", any: `${allText(s)} (${locs.length})`, options: locs.map((l) => ({ value: String(l.id), label: l.name })) }] : [];
  },
  run: async (s, f) => {
    const open = viewsFor(s), view = open.find((v) => v.value === f.view)?.value ?? open[0]?.value;
    if (!view) return { columns: [{ key: "branch", label: "Branch" }], rows: [], totals: null, note: "You have no permission for any of these figures. Ask an administrator." };
    return TABS[view]!.run(s, f);
  },
}];
const allText = (s: Session) => (can(s, "location.access_all") ? "All branches" : "All my branches");
