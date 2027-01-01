import "server-only";
import { sql } from "drizzle-orm";
import Decimal from "decimal.js";
import { getDb } from "@/lib/db/client";
import { can, type Session } from "@/lib/auth/session";
import type { Kpi, ReportFilters, ReportPanel, ReportResult, Row } from "@/lib/reports/types";
import { window, localDay } from "@/lib/reports/sql";
import { isPlModule, plModulesOn, plSplitSettings, PL_MODULE_LABELS, PL_MODULE_REPORT, PL_SPLIT_LABELS, PL_SPLIT_RULES, type PlModule, type PlSplitRule } from "@/lib/pl-modules";
import { COGS_AT, COGS_FROM, COGS_LIVE, DEAD_OUTPUT_COST, DISC_EXC, FINAL, LINE_EXC, MONEY_ONLY_AMOUNT, POINTS_USED, POINTS_VALUE, SALE_CHARGES, TRANSFER_LOSS, docsOf, movesOf } from "./profit";

/**
 * Profit & loss › By module (docs/mockups/pl-by-module.html). The same figures as the statement, split into the shop's
 * lines of business, so the modules' net profits add up to the statement's net profit:
 * - income and cost of goods follow the bill line: a repair bill (sub_type repair) → Repairs, a rental bill → Rentals,
 *   a used phone (products.is_used) → Used phones, the rest → Shop sales; a credit note follows its bill. The bill
 *   discount, round-off and charges are shared over the bill's lines by value. Outside repair parts go with their line.
 * - own costs: the pay of a person whose HR profile counts them under a module (staff_profiles.pl_module) — salary,
 *   benefits, commission paid and anything else entered "for" them, and the business share of their payroll deductions;
 *   stock lost on a rental (adjustment with meta.rentalId) → Rentals; other stock losses → Shop sales.
 * - shared costs: every other expense (rent, power, the pay of whole-business staff), split by the business's rule
 *   (settings.plModules.split or the "Split by" select): share of income, of gross profit, fixed percentages, or not split.
 * A module that is switched off has no line: its figures stay in Shop sales, and staff counted under it are shared.
 */

const SIGN = sql`(case when d.type = 'sale_return' then -1 else 1 end)`;
/** The bill's own kind (a credit note: its bill's). */
export const SUB = (d: string) => `coalesce(case when ${d}.type = 'sale_return' then (select pd.sub_type from documents pd where pd.id = ${d}.parent_id) end, ${d}.sub_type)`;
/** The module of a line (`p` = its product) or, with no line, of the bill. */
const MOD = (d: string, p: string | null) =>
  sql.raw(`(case ${SUB(d)} when 'repair' then 'repair' when 'rental' then 'rental' else ${p ? `case when ${p}.is_used then 'used' else 'shop' end` : `'shop'`} end)`);

type Fig = { bills: number; sales: Decimal; disc: Decimal; charges: Decimal; cogs: Decimal; outside: Decimal; staff: Decimal; losses: Decimal; points: Decimal; shared: Decimal };
const zero = (): Fig => ({ bills: 0, sales: new Decimal(0), disc: new Decimal(0), charges: new Decimal(0), cogs: new Decimal(0), outside: new Decimal(0), staff: new Decimal(0), losses: new Decimal(0), points: new Decimal(0), shared: new Decimal(0) });
export const incomeOf = (x: Fig) => x.sales.minus(x.disc).plus(x.charges);
export const grossOf = (x: Fig) => incomeOf(x).minus(x.cogs).minus(x.outside);
export const netOf = (x: Fig) => grossOf(x).minus(x.staff).minus(x.losses).minus(x.points).minus(x.shared);

type Person = { userId: number; name: string; module: PlModule | null; amount: Decimal };
export type ModuleBreakdown = {
  mods: PlModule[]; fig: Record<PlModule, Fig>; rule: PlSplitRule;
  /** shared costs by kind: the pay of whole-business staff, then every other expense head */
  shared: Array<{ label: string; amount: Decimal }>; sharedTotal: Decimal;
  /** each module's part of the shared costs (0–1); empty when not split */
  weights: Partial<Record<PlModule, Decimal>>;
  people: Person[];
};

/** The bill-line income CTE (`inc`: one row per bill × module with its weight `w` for the bill-level amounts). */
function incomeCte(session: Session, f: ReportFilters) {
  const sales = docsOf(session, f, "sale", FINAL), returns = docsOf(session, f, "sale_return", FINAL);
  return sql`
    lm as (select d.id, ${MOD("d", "p")} as module, sum(${SIGN} * ${LINE_EXC}) as v
      from document_lines dl join documents d on d.id = dl.document_id left join products p on p.id = dl.product_id
      where (${sales}) or (${returns}) group by 1, 2),
    lt as (select id, sum(abs(v)) as tot, count(*) as n from lm group by id),
    dd as (select d.id, d.type, d.doc_no, coalesce(d.parent_id, d.id) as bill_id, ${localDay(f, "d.doc_date")} as day, d.contact_id, ${MOD("d", null)} as fb,
        ${SIGN} * (${DISC_EXC} - d.round_off) + (case when d.type = 'sale_return' then ${MONEY_ONLY_AMOUNT} else 0 end) as disc, ${SIGN} * ${SALE_CHARGES} as charges
      from documents d where (${sales}) or (${returns})),
    inc as (select dd.*, coalesce(lm.module, dd.fb) as module, coalesce(lm.v, 0) as v,
        case when lm.id is null then 1 when lt.tot = 0 then 1.0 / lt.n else abs(lm.v) / lt.tot end as w
      from dd left join lm on lm.id = dd.id left join lt on lt.id = dd.id)`;
}

export async function moduleBreakdown(session: Session, f: ReportFilters): Promise<ModuleBreakdown> {
  const db = await getDb();
  const bid = session.business!.id;
  const mods = plModulesOn(session.business?.enabledModules);
  const on = (m: unknown): PlModule => (isPlModule(m) && mods.includes(m) ? m : "shop");
  const fig = Object.fromEntries(mods.map((m) => [m, zero()])) as Record<PlModule, Fig>;
  const sales = docsOf(session, f, "sale", FINAL);

  const [inc, cogs, outside, exp, losses, other, points] = await Promise.all([
    db.execute<{ module: string; bills: number; sales: string; disc: string; charges: string }>(sql`with ${incomeCte(session, f)}
      select module, count(distinct id) filter (where type = 'sale')::int as bills, sum(v) as sales, sum(disc * w) as disc, sum(charges * w) as charges from inc group by 1`),
    db.execute<{ module: string; v: string }>(sql`select ${MOD("cd", "p")} as module, sum(-m.quantity * coalesce(m.unit_cost, 0)) as v
      from ${COGS_FROM} left join products p on p.id = m.product_id
      where m.type in ('sale', 'sale_return') and ${COGS_LIVE} and ${movesOf(session, f, window(f, COGS_AT))} group by 1`),
    db.execute<{ module: string; v: string }>(sql`select ${MOD("d", "p")} as module, sum(dl.quantity * rc.unit_cost) as v
      from repair_line_costs rc join document_lines dl on dl.id = rc.document_line_id join documents d on d.id = dl.document_id left join products p on p.id = dl.product_id
      where d.type = 'sale' and ${sales} group by 1`),
    db.execute<{ uid: number | null; name: string | null; pl_module: string | null; run: string | null; rule: string | null; cat: string; amt: string }>(sql`
      select d.expense_for_user_id as uid, trim(u.first_name || ' ' || coalesce(u.last_name, '')) as name, sp.pl_module,
        case when d.meta ? 'payrollEmployerRuleId' then d.meta->>'payrollRunId' end as run, d.meta->>'payrollEmployerRuleId' as rule,
        coalesce(ec.name, 'Other expenses') as cat, sum(d.grand_total - d.tax_amount) as amt
      from documents d left join users u on u.id = d.expense_for_user_id
        left join staff_profiles sp on sp.user_id = d.expense_for_user_id and sp.business_id = d.business_id
        left join expense_categories ec on ec.id = d.expense_category_id
      where ${docsOf(session, f, "expense", FINAL)} group by 1, 2, 3, 4, 5, 6`),
    db.execute<{ module: string; v: string }>(sql`select case when ad.meta ? 'rentalId' then 'rental' else 'shop' end as module, sum(-m.quantity * coalesce(m.unit_cost, 0)) as v
      from stock_movements m left join documents ad on ad.id = m.document_id
      where m.type in ('adjustment_out', 'adjustment_in') and ${movesOf(session, f, window(f, "m.moved_at"))} group by 1`),
    db.execute<{ transfer: string; production: string }>(sql`select
      (select coalesce(sum(-(m.quantity * coalesce(m.unit_cost, 0))), 0) from stock_movements m join documents d on d.id = m.document_id where ${TRANSFER_LOSS(session, f)}) as transfer,
      (select coalesce(sum(${DEAD_OUTPUT_COST}), 0) from document_lines dl join documents d on d.id = dl.document_id where ${docsOf(session, f, "production", FINAL)}) as production`),
    // loyalty points used: under the kind of bill they paid (a return's or an edit's: its bill)
    db.execute<{ module: string; v: string }>(sql`select case coalesce(b.sub_type, pd.sub_type) when 'repair' then 'repair' when 'rental' then 'rental' else 'shop' end as module, sum(${POINTS_VALUE}) as v
      from payments p join payment_methods pm on pm.id = p.payment_method_id
        left join lateral (select d.id, d.parent_id, d.sub_type, d.type from payment_allocations pa join documents d on d.id = pa.document_id where pa.payment_id = p.id order by d.id limit 1) pd on true
        left join documents b on pd.type in ('sale_return', 'sale_revision') and b.id = pd.parent_id
      where ${POINTS_USED(session, f)} group by 1`),
  ]);

  for (const r of inc) { const x = fig[on(r.module)]; x.bills += Number(r.bills); x.sales = x.sales.plus(r.sales ?? 0); x.disc = x.disc.plus(r.disc ?? 0); x.charges = x.charges.plus(r.charges ?? 0); }
  for (const r of cogs) { const x = fig[on(r.module)]; x.cogs = x.cogs.plus(r.v ?? 0); }
  for (const r of outside) { const x = fig[on(r.module)]; x.outside = x.outside.plus(r.v ?? 0); }
  for (const r of losses) { const x = fig[on(r.module)]; x.losses = x.losses.plus(r.v ?? 0); }
  for (const r of points) { const x = fig[on(r.module)]; x.points = x.points.plus(r.v ?? 0); }
  fig.shop.losses = fig.shop.losses.plus(other[0]?.transfer ?? 0).plus(other[0]?.production ?? 0);

  // people: what was paid for each, and the module it counts under (null = whole business)
  const people = new Map<number, Person>();
  const person = (uid: number, name: string | null, mod: string | null) =>
    people.get(uid) ?? people.set(uid, { userId: uid, name: name ?? `#${uid}`, module: isPlModule(mod) && mods.includes(mod) ? mod : null, amount: new Decimal(0) }).get(uid)!;
  const sharedBy = new Map<string, Decimal>();
  const addShared = (label: string, a: Decimal) => sharedBy.set(label, (sharedBy.get(label) ?? new Decimal(0)).plus(a));
  const STAFF = "Pay of whole-business staff";
  const charge = (p: Person, a: Decimal) => { p.amount = p.amount.plus(a); if (p.module) fig[p.module].staff = fig[p.module].staff.plus(a); else addShared(STAFF, a); };

  // the business share of payroll deductions is one expense per rule: spread it over the people it was for
  const runs = [...new Set(exp.filter((r) => r.run && r.rule).map((r) => Number(r.run)))];
  const weightsOf = new Map<string, Array<{ uid: number; name: string | null; mod: string | null; amt: Decimal }>>();
  if (runs.length) {
    const w = await db.execute<{ run: string; rule: string; uid: number; name: string | null; pl_module: string | null; amt: string }>(sql`
      select pl.run_id::text as run, pld.rule_id::text as rule, pl.user_id as uid, trim(u.first_name || ' ' || coalesce(u.last_name, '')) as name, sp.pl_module, sum(pld.employer) as amt
      from payroll_line_deductions pld join payroll_lines pl on pl.id = pld.line_id left join users u on u.id = pl.user_id
        left join staff_profiles sp on sp.user_id = pl.user_id and sp.business_id = pl.business_id
      where pld.business_id = ${bid} and pld.employer > 0 and pl.run_id in (${sql.join(runs.map((r) => sql`${r}`), sql`, `)}) group by 1, 2, 3, 4, 5`);
    for (const r of w) { const k = `${r.run}:${r.rule}`; (weightsOf.get(k) ?? weightsOf.set(k, []).get(k)!).push({ uid: Number(r.uid), name: r.name, mod: r.pl_module, amt: new Decimal(r.amt) }); }
  }
  for (const r of exp) {
    const amt = new Decimal(r.amt ?? 0);
    if (r.uid != null) { charge(person(Number(r.uid), r.name, r.pl_module), amt); continue; }
    const ws = r.run && r.rule ? weightsOf.get(`${r.run}:${r.rule}`) : undefined;
    const tot = ws?.reduce((a, x) => a.plus(x.amt), new Decimal(0));
    if (!ws || !tot || tot.isZero()) { addShared(r.cat, amt); continue; }
    let left = amt;
    ws.forEach((x, i) => { const part = i === ws.length - 1 ? left : amt.mul(x.amt).div(tot); left = left.minus(part); charge(person(x.uid, x.name, x.mod), part); });
  }

  // share the costs nobody is tagged to
  const shared = [...sharedBy.entries()].map(([label, amount]) => ({ label, amount })).filter((x) => !x.amount.isZero())
    .sort((a, b) => (a.label === STAFF ? -1 : b.label === STAFF ? 1 : b.amount.comparedTo(a.amount)));
  const sharedTotal = shared.reduce((a, x) => a.plus(x.amount), new Decimal(0));
  const settings = plSplitSettings(session.business);
  const asked = f.params.split;
  const rule: PlSplitRule = (PL_SPLIT_RULES as readonly string[]).includes(asked ?? "") ? (asked as PlSplitRule) : settings.split;
  const pos = (d: Decimal) => Decimal.max(d, 0);
  const pick = (r: PlSplitRule): Partial<Record<PlModule, Decimal>> => Object.fromEntries(mods.map((m) => [m,
    r === "gross" ? pos(grossOf(fig[m])) : r === "fixed" ? new Decimal(Math.max(Number(settings.fixed?.[m] ?? 0), 0) || 0) : pos(incomeOf(fig[m]))]));
  let raw = rule === "none" ? {} : pick(rule);
  const sumOf = (w: Partial<Record<PlModule, Decimal>>) => Object.values(w).reduce((a: Decimal, x) => a.plus(x ?? 0), new Decimal(0));
  if (rule !== "none" && sumOf(raw).isZero()) raw = pick("income");
  if (rule !== "none" && sumOf(raw).isZero()) raw = { shop: new Decimal(1) };
  const W = sumOf(raw);
  const weights: Partial<Record<PlModule, Decimal>> = rule === "none" ? {} : Object.fromEntries(mods.map((m) => [m, (raw[m] ?? new Decimal(0)).div(W)]));
  if (rule !== "none") {
    // to the cent, the remainder on the biggest share, so the parts add up to the whole
    const order = [...mods].sort((a, b) => (weights[b] ?? new Decimal(0)).comparedTo(weights[a] ?? new Decimal(0)));
    let left = sharedTotal;
    for (const m of order.slice(1)) { const part = sharedTotal.mul(weights[m] ?? 0).toDecimalPlaces(2); fig[m].shared = part; left = left.minus(part); }
    fig[order[0]!].shared = left;
  }
  return { mods, fig, rule, shared, sharedTotal, weights, people: [...people.values()].filter((p) => !p.amount.isZero()).sort((a, b) => b.amount.comparedTo(a.amount)) };
}

const pctOf = (a: Decimal, b: Decimal) => (b.isZero() ? null : a.div(b).mul(100).toNumber());

/** The "By module" tab: one row per module; the row opens its panel (`?m=`). */
export async function profitByModule(session: Session, f: ReportFilters): Promise<ReportResult> {
  const b = await moduleBreakdown(session, f);
  const tot = zero();
  for (const m of b.mods) tot.bills += b.fig[m].bills;
  for (const m of b.mods) for (const k of ["sales", "disc", "charges", "cogs", "outside", "staff", "losses", "points", "shared"] as const) tot[k] = tot[k].plus(b.fig[m][k]);
  const notSplit = b.rule === "none" && !b.sharedTotal.isZero();
  const rows: Row[] = b.mods.map((m) => {
    const x = b.fig[m], income = incomeOf(x);
    return { module: PL_MODULE_LABELS[m], _panel: m, _shared: "shared", bills: x.bills, income: income.toFixed(2), cogs: x.cogs.plus(x.outside).toFixed(2), gross_profit: grossOf(x).toFixed(2),
      own_costs: x.staff.plus(x.losses).plus(x.points).toFixed(2), shared_costs: x.shared.toFixed(2), net_profit: netOf(x).toFixed(2), margin: pctOf(netOf(x), income) };
  });
  if (notSplit) rows.push({ module: "Shared costs (not split)", _panel: "shared", _shared: "shared", shared_costs: b.sharedTotal.toFixed(2), net_profit: b.sharedTotal.neg().toFixed(2) });
  const income = incomeOf(tot), gross = grossOf(tot), net = netOf(tot).minus(notSplit ? b.sharedTotal : 0);
  const kpis: Kpi[] = [
    { label: "Income", value: income.toFixed(2) },
    { label: "Gross profit", value: gross.toFixed(2), tone: gross.gte(0) ? "green" : "red" },
    { label: "Net profit", value: net.toFixed(2), tone: net.gte(0) ? "green" : "red" },
    { label: "Shared costs", value: b.sharedTotal.toFixed(2), hint: PL_SPLIT_LABELS[b.rule] },
  ];
  return {
    columns: [
      { key: "module", label: "Module", panel: "_panel" }, { key: "bills", label: "Bills", kind: "int" }, { key: "income", label: "Income", kind: "money" },
      { key: "cogs", label: "Cost of goods", kind: "money" }, { key: "gross_profit", label: "Gross profit", kind: "money" }, { key: "own_costs", label: "Own costs", kind: "money" },
      { key: "shared_costs", label: "Shared costs", kind: "money", panel: "_shared" }, { key: "net_profit", label: "Net profit", kind: "money" }, { key: "margin", label: "Net margin", kind: "pct", noTotal: true },
    ],
    rows,
    totals: { bills: String(tot.bills), income: income.toFixed(2), cogs: tot.cogs.plus(tot.outside).toFixed(2), gross_profit: gross.toFixed(2), own_costs: tot.staff.plus(tot.losses).plus(tot.points).toFixed(2),
      shared_costs: b.sharedTotal.toFixed(2), net_profit: net.toFixed(2), margin: pctOf(net, income) },
    kpis,
    note: "The statement's figures by line of business — the net profits add up to the statement's net profit. Income = sales less returns and bill discounts, with round-off and delivery / other charges; "
      + "a bill counts under Repairs or Rentals by its kind, a used phone under Used phones, the rest under Shop sales (a credit note follows its bill). Cost of goods is the FIFO cost of those lines, with outside parts bought for repair jobs. "
      + "Own costs = the pay of staff counted under the module (set on their HR profile: salary, benefits, commission, the business share of deductions) and its stock losses (lost or damaged rental units under Rentals), and the loyalty points used on its bills. "
      + `Every other expense — rent, power, the pay of whole-business staff — is shared: ${PL_SPLIT_LABELS[b.rule].toLowerCase()}. Click a module for the detail.`,
  };
}

/** The panel of one module (`?m=repair`) or of the shared costs (`?m=shared`). */
export async function profitModulePanel(session: Session, f: ReportFilters, key: string): Promise<ReportPanel | null> {
  if (key !== "shared" && !isPlModule(key)) return null;
  const b = await moduleBreakdown(session, f);
  const money = (d: Decimal) => d.toFixed(2);
  const sharedRows = (m: PlModule | null): ReportResult => ({
    columns: [{ key: "label", label: "Cost" }, { key: "amount", label: "Whole business", kind: "money" }, ...(m ? [{ key: "share", label: "This module's share", kind: "money" as const }] : [])],
    rows: b.shared.map((x) => ({ label: x.label, amount: money(x.amount), share: m ? money(x.amount.mul(b.weights[m] ?? 0)) : null })),
    note: b.rule === "none" ? "Not split: the shared costs stay on their own line." : `Split by ${PL_SPLIT_LABELS[b.rule].toLowerCase()}.`,
  });
  const payOk = can(session, "hrm.pay_details") || can(session, "hrm.payroll.approve");
  const staffRows = (m: PlModule | null): ReportResult => {
    const ps = b.people.filter((p) => p.module === m);
    return {
      columns: [{ key: "name", label: "Person", href: "_href" }, ...(payOk ? [{ key: "amount", label: "Pay and other costs", kind: "money" as const }] : [])],
      rows: ps.map((p) => ({ name: p.name, _href: `/staff/${p.userId}`, amount: payOk ? money(p.amount) : null })),
      note: (m ? "Staff whose HR profile counts them under this module" : "Staff counted under the whole business (shared)") + " — set it on Staff & HR › the person › Edit HR profile." + (payOk ? "" : " Amounts need the pay details permission."),
    };
  };

  if (key === "shared") {
    const split: ReportResult = {
      columns: [{ key: "module", label: "Module" }, { key: "weight", label: "Part", kind: "pct" }, { key: "share", label: "Shared costs", kind: "money" }],
      rows: b.mods.map((m) => ({ module: PL_MODULE_LABELS[m], weight: b.weights[m] ? b.weights[m]!.mul(100).toNumber() : null, share: money(b.fig[m].shared) })),
    };
    return {
      title: "Shared costs", subtitle: PL_SPLIT_LABELS[b.rule],
      kpis: [{ label: "Shared costs", value: money(b.sharedTotal) }],
      tabs: [{ label: "Costs", result: sharedRows(null) }, { label: "Split", result: split }, { label: "Staff", result: staffRows(null) }],
      settings: can(session, "settings.business") ? { kind: "pl-split", split: plSplitSettings(session.business).split, fixed: plSplitSettings(session.business).fixed ?? {}, modules: b.mods.map((m) => ({ value: m, label: PL_MODULE_LABELS[m] })) } : undefined,
    };
  }

  const m = key as PlModule;
  if (!b.mods.includes(m)) return null;
  const x = b.fig[m], income = incomeOf(x), gross = grossOf(x), net = netOf(x);
  const w = b.weights[m];
  const steps: NonNullable<ReportPanel["steps"]> = [
    { label: "Sales (before tax)", amount: money(x.sales) },
    ...(x.disc.gt(0) ? [{ label: "Bill discounts, round-off, money-only credit notes", amount: money(x.disc), less: true }] : x.disc.lt(0) ? [{ label: "Round-off", amount: money(x.disc.neg()) }] : []),
    ...(!x.charges.isZero() ? [{ label: "Delivery & other charges collected", amount: money(x.charges) }] : []),
    { label: "Income", amount: money(income), total: true },
    { label: m === "repair" ? "Parts from stock, at cost" : "Cost of goods sold", amount: money(x.cogs), less: true },
    ...(m === "repair" || !x.outside.isZero() ? [{ label: "Outside parts bought for jobs", amount: money(x.outside), less: true }] : []),
    { label: `Gross profit${income.isZero() ? "" : ` · ${gross.div(income).mul(100).toFixed(1)}%`}`, amount: money(gross), total: true },
    { label: "Pay of its staff", amount: money(x.staff), less: true },
    ...(!x.losses.isZero() || m === "rental" ? [{ label: m === "rental" ? "Units lost or damaged" : "Stock losses", amount: money(x.losses), less: true }] : []),
    ...(!x.points.isZero() ? [{ label: "Loyalty points used", amount: money(x.points), less: true }] : []),
    { label: b.rule === "none" ? "Shared costs (not split)" : `Shared costs, ${w ? w.mul(100).toFixed(2) : "0.00"}%`, amount: money(x.shared), less: true },
    { label: `Net profit${income.isZero() ? "" : ` · ${net.div(income).mul(100).toFixed(1)}% of income`}`, amount: money(net), total: true },
  ];
  return {
    title: PL_MODULE_LABELS[m], subtitle: "How its net profit is worked out",
    kpis: [{ label: "Income", value: money(income) }, { label: "Gross profit", value: money(gross), tone: gross.gte(0) ? "green" : "red" }, { label: "Net profit", value: money(net), tone: net.gte(0) ? "green" : "red" }],
    steps,
    tabs: [{ label: "Bills", result: await moduleBills(session, f, m, b.mods) }, { label: "Staff", result: staffRows(m) }, { label: "Shared costs", result: sharedRows(m) }],
    links: [PL_MODULE_REPORT[m]],
  };
}

/** The bills of one module in the window, newest first: its share of each bill's income, cost and profit. */
async function moduleBills(session: Session, f: ReportFilters, m: PlModule, mods: PlModule[]): Promise<ReportResult> {
  const db = await getDb();
  // a switched-off module's lines are in Shop sales
  const of = m === "shop" ? ["shop", ...["repair", "used", "rental"].filter((k) => !mods.includes(k as PlModule))] : [m];
  const inMod = (col: ReturnType<typeof MOD>) => sql`${col} in (${sql.join(of.map((k) => sql`${k}`), sql`, `)})`;
  const LIMIT = 200;
  const rows = await db.execute<Row & { total: number }>(sql`with ${incomeCte(session, f)},
    c as (select cd.id, sum(-m.quantity * coalesce(m.unit_cost, 0)) as v from ${COGS_FROM} left join products p on p.id = m.product_id
      where m.type in ('sale', 'sale_return') and ${COGS_LIVE} and ${movesOf(session, f, window(f, COGS_AT))} and ${inMod(MOD("cd", "p"))} group by 1),
    o as (select d.id, sum(dl.quantity * rc.unit_cost) as v from repair_line_costs rc join document_lines dl on dl.id = rc.document_line_id join documents d on d.id = dl.document_id
      left join products p on p.id = dl.product_id where d.type = 'sale' and ${docsOf(session, f, "sale", FINAL)} and ${inMod(MOD("d", "p"))} group by 1),
    b as (select inc.id, inc.type, inc.doc_no, inc.bill_id, inc.day, inc.contact_id, sum(inc.v - inc.disc * inc.w + inc.charges * inc.w) as income
      from inc where inc.module in (${sql.join(of.map((k) => sql`${k}`), sql`, `)}) group by 1, 2, 3, 4, 5, 6)
    select b.day, coalesce(b.doc_no, '#' || b.id) || case when b.type = 'sale_return' then ' (credit note)' else '' end as bill, '/sales/' || b.bill_id as _href, ct.display_name as customer,
      b.income, coalesce(c.v, 0) + coalesce(o.v, 0) as cost, b.income - coalesce(c.v, 0) - coalesce(o.v, 0) as profit, count(*) over ()::int as total
    from b left join c on c.id = b.id left join o on o.id = b.id left join contacts ct on ct.id = b.contact_id
    order by b.day desc, b.id desc limit ${LIMIT}`);
  const total = Number(rows[0]?.total ?? 0);
  return {
    columns: [{ key: "day", label: "Date", kind: "date" }, { key: "bill", label: "Bill", href: "_href" }, { key: "customer", label: "Customer" },
      { key: "income", label: "Income", kind: "money" }, { key: "cost", label: "Cost", kind: "money" }, { key: "profit", label: "Profit", kind: "money" }],
    rows: rows.map((r) => { const { total, ...rest } = r; void total; return rest; }), totals: null,
    note: total > LIMIT ? `The latest ${LIMIT} of ${total} bills.` : undefined,
  };
}
