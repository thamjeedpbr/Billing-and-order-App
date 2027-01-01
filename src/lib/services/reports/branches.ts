import "server-only";
import { sql } from "drizzle-orm";
import Decimal from "decimal.js";
import { allLocations } from "@/lib/auth/locations";
import { can, type Session } from "@/lib/auth/session";
import type { Column, Kpi, ReportDef, ReportFilters, ReportResult, ReportView, Row } from "@/lib/reports/types";
import { NOT_ASSET, window, dayBegins } from "@/lib/reports/sql";
import { branchOverview, branchParts, branchScope, seesBranchOverview, type BranchParts, type BranchScope } from "@/lib/services/branches";
import { REPAIR_OPEN, repairSettings, statusLabels } from "@/lib/services/repair-settings";
import { STOCK_VALUE_BY_PAIR } from "@/lib/services/stock-value";
import { BILL_MONEY } from "./repair";
import { incomeOf, moduleBreakdown, SUB } from "./profit-modules";
import { PL_MODULE_LABELS, type PlModule } from "@/lib/pl-modules";
import { comparePeriod, periodTarget, TARGET_INFO, TARGET_METRICS, targetPeriod, type BranchTargets, type TargetMetric } from "@/lib/branch-targets";
import { localDate } from "@/lib/reports/range";
import { sumRows } from "@/lib/reports/format";
import { fmtDate, money as money2 } from "@/lib/format";
import { LOW_STOCK_CTES, OWN_STOCK } from "./stock";

/**
 * Branch reports (docs/modules/branches.md, mock-ups docs/mockups/all-branches.html and branch-targets.html): one report, a tab per module, a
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
  for (const c of columns) if (!c.noTotal && c.kind !== "bar") totals[c.key] = lines.reduce((a, l) => a.plus(D(l.v[c.key])), D(0)).toFixed(c.kind === "int" ? 0 : c.kind === "qty" ? 3 : 2);
  Object.assign(totals, x.total);
  const kpis = tiles.flatMap((k): Kpi[] => {
    const c = columns.find((y) => y.key === k);
    if (!c) return [];
    const v = String(totals[k] ?? "0"), bad = (c.warn === "above" && Number(v) > 0) || (c.warn === "below" && Number(v) < 0);
    return [{ label: c.label, value: v, kind: c.kind as Kpi["kind"], tone: bad ? "red" : "neutral" }];
  });
  const cell = (c: Column, v: unknown) => (v == null && (c.noTotal || c.blank) ? null : D(v).toFixed(c.kind === "int" ? 0 : c.kind === "qty" ? 3 : 2));
  return {
    columns: [{ key: "branch", label: "Branch", href: "_href" }, ...columns.map((c, i) => (i === columns.length - 1 && !columns.some((x) => x.figure) ? { ...c, figure: true } : c))],
    rows: lines.map((l) => ({ branch: l.name, _href: href(l.id), ...Object.fromEntries(columns.flatMap((c) => (c.kind === "bar" ? barFields(c.key, l.v) : [[c.key, cell(c, l.v[c.key])]]))) })),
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

const rentalOn = (s: Session) => on(s, "rental") && can(s, "rental.report.all");
const TABS: Record<string, Tab> = {
  summary: { label: "Combined", hint: "Every branch and module together, against its target", open: (s, p) => p.sales || p.repairs || p.profit || rentalOn(s), run: combined },
  profit: { label: "Profit & loss", hint: "The full profit and loss, a column for each branch and one for all", open: (_s, p) => p.profit, run: profitLoss },
  sales: { label: "Sales", hint: "Sales against target and the period before", open: (_s, p) => p.sales, run: sales },
  repairs: { label: "Repairs", hint: "What came in, what was completed and what is still pending", open: (_s, p) => p.repairs, run: repairs },
  rental: { label: "Rental", hint: "Rent income against target, items out and deposits", open: rentalOn, run: rental },
  staff: { label: "Staff", hint: "Each person's sales and repairs, from every branch", open: (s, p) => p.sales || (p.repairs && can(s, "repair.report.all")), run: staff },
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
  purchases: { label: "Purchases", hint: "Bought from suppliers", open: (s) => can(s, "report.purchases"), run: purchases },
  expenses: { label: "Expenses", hint: "Expenses by kind", open: (s) => can(s, "report.expenses"), run: expenses },
  stock: { label: "Stock", hint: "What is on the shelf now", undated: true, open: (s) => can(s, "report.stock") || can(s, "report.stock_value"), run: stock },
  used: { label: "Used devices", hint: "Second-hand devices bought and sold", open: (s) => on(s, "used_devices") && can(s, "used_devices.report"), run: usedDevices },
};


const seesRepairMoney = (s: Session) => can(s, "repair.report.all");
const bar = (key: string, label: string): Column => ({ key, label, kind: "bar", noTotal: true });
const barFields = (key: string, v: Record<string, unknown>) => [key, `${key}_mark`, `${key}_note`, `${key}_bad`].map((k) => [k, v[k] ?? null]);

/** The targets of the branches shown, for the report's dates: a target, how much of it is reached, and the same for all of them together. */
async function targetsOf(s: Session, sc: BranchScope, f: ReportFilters) {
  const rows = await sc.db.execute<{ id: number; targets: BranchTargets | null }>(sql`select id::int, targets from locations where business_id = ${sc.bid} and deleted_at is null and is_active and ${sc.mine("id")}`);
  const p = targetPeriod(f, localDate(f.tz, 0, Date.now() - (f.dayStart ?? 0) * 3_600_000)), sym = s.business!.currencySymbol;
  const at = (m: TargetMetric, id: number | null) => (id === null ? null : periodTarget(rows.find((r) => Number(r.id) === id)?.targets, m, p));
  // whole rupees, rounded up: "Behind by 0" would read as a mistake
  const amount = (m: TargetMetric, v: Decimal) => { const n = v.ceil().toFixed(0); return TARGET_INFO[m].count ? n : money2(n, sym).replace(/\.00(?!\d)/, ""); };
  function reached(key: string, m: TargetMetric, got: Decimal, t: { target: Decimal; due: Decimal } | null): Record<string, string | number | null> {
    if (!t || !p) return { [key]: null };
    const pct = (v: Decimal) => v.div(t.target).mul(100).toFixed(1), short = (v: Decimal) => amount(m, v.minus(got));
    const [note, bad] = got.gte(t.target) ? ["Reached", 0] : p.from > p.today ? ["Not started", 0] : !p.open ? [`Short by ${short(t.target)}`, 1]
      : p.end === p.today ? [`${short(t.target)} to go`, 0] : got.gte(t.due) ? ["On track", 0] : [`Behind by ${short(t.due)}`, 1];
    return { [key]: pct(got), [`${key}_mark`]: p.open && p.end !== p.today ? pct(t.due) : null, [`${key}_note`]: note as string, [`${key}_bad`]: bad as number };
  }
  /** Together: only the branches that have a target, on both sides. */
  function all(m: TargetMetric, got: (id: number) => unknown) {
    let target = D(0), due = D(0), g = D(0), n = 0;
    for (const r of rows) { const t = at(m, Number(r.id)); if (!t) continue; target = target.plus(t.target); due = due.plus(t.due); g = g.plus(D(got(Number(r.id)))); n++; }
    return n ? { target, due, got: g, n } : null;
  }
  const value = (m: TargetMetric, t: { target: Decimal } | null) => (t ? t.target.toFixed(TARGET_INFO[m].count ? 0 : 2) : null);
  return {
    /** a target column is worth showing: there is one, or this person can set it */
    shown: (m: TargetMetric) => can(s, "location.targets") || rows.some((r) => at(m, Number(r.id))),
    line: (key: string, m: TargetMetric, id: number | null, got: unknown): Record<string, string | number | null> => ({ target: value(m, at(m, id)), ...reached(key, m, D(got), at(m, id)) }),
    total: (key: string, m: TargetMetric, got: (id: number) => unknown): Record<string, string | number | null> => { const t = all(m, got); const r = reached(key, m, t?.got ?? D(0), t), note = `${key}_note`;
      // some branches have no target: say so, or the total beside it reads as more than the bar shows
      return { target: value(m, t), ...r, ...(t && t.n < rows.length && r[note] ? { [note]: `${r[note]} (${t.n} of ${rows.length} branches)` } : {}) }; },
    behind: (m: TargetMetric, got: (id: number) => unknown) => { const xs = rows.filter((r) => at(m, Number(r.id))); return { of: xs.length, n: xs.filter((r) => reached("x", m, D(got(Number(r.id))), at(m, Number(r.id))).x_bad === 1).length }; },
    /** what the branches with a target still have to get, together */
    left: (m: TargetMetric, got: (id: number) => unknown) => { const t = all(m, got); return t && Decimal.max(t.target.minus(t.got), 0); },
    daysLeft: p?.open && p.end !== p.today ? Math.round((Date.parse(p.end) - Date.parse(p.today)) / 86400000) : null,
    today: p?.open && p.end !== p.today ? `The mark on each bar is where the branch should be today, ${fmtDate(p.today)}.` : "",
  };
}
const SOME_TARGETS = "Together, only the branches that have a target count towards the bar.";
const say = (...xs: Array<string | false | undefined>) => xs.filter(Boolean).join(" ");

// ── what was billed, by kind ──
type Billed = Record<"sales" | "repair" | "rental", { net: Decimal; bills: number; returns: Decimal }>;
/** Final bills less returns, tax included, by branch: repair and rental bills apart from the rest (a return follows its bill), as in the Profit & loss by module. */
const billKind = (s: Session, d = "d") => sql.raw(`(case ${SUB(d)} ${on(s, "repair") ? "when 'repair' then 'repair'" : ""} ${on(s, "rental") ? "when 'rental' then 'rental'" : ""} when '' then 'sales' else 'sales' end)`);
async function billed(s: Session, sc: BranchScope, f: Pick<ReportFilters, "from" | "to" | "tz">) {
  const rows = await sc.db.execute<{ loc: number | null; kind: keyof Billed; net: string; bills: number; returns: string }>(sql`
    select ${sc.loc("d.location_id")} as loc, ${billKind(s)} as kind, sum(case when d.type = 'sale' then d.grand_total else -d.grand_total end) as net,
      count(*) filter (where d.type = 'sale')::int as bills, coalesce(sum(d.grand_total) filter (where d.type = 'sale_return'), 0) as returns
    from documents d where d.business_id = ${sc.bid} and d.type in ('sale', 'sale_return') and d.status = 'final' and ${window(f as ReportFilters, "d.doc_date")} and ${sc.mine("d.location_id")} group by 1, 2`);
  return (id: number | null | "all"): Billed => Object.fromEntries((["sales", "repair", "rental"] as const).map((k) => {
    const r = rows.filter((x) => x.kind === k && (id === "all" || (x.loc == null ? null : Number(x.loc)) === id));
    return [k, { net: r.reduce((a, x) => a.plus(D(x.net)), D(0)), bills: r.reduce((a, x) => a + Number(x.bills), 0), returns: r.reduce((a, x) => a.plus(D(x.returns)), D(0)) }];
  })) as Billed;
}

// ── repairs: what came in, went out and is left ──
const OPEN = sql`(${sql.join(REPAIR_OPEN.map((x) => sql`${x}`), sql`, `)})`;
const CLOSED_AT = sql`coalesce(j.delivered_at, j.updated_at)`;
const DONE = sql`j.status = 'delivered'`;
/** In the shop when the dates start + received − completed − returned = in the shop when they end, whatever the dates. */
async function repairFlow(sc: BranchScope, f: ReportFilters) {
  const start = f.from ? dayBegins(f, sql`${f.from}::date`) : sql`'-infinity'::timestamptz`, end = f.to ? dayBegins(f, sql`${f.to}::date + 1`) : sql`'infinity'::timestamptz`;
  const closed = sql`j.status not in ${OPEN}`, inside = sql`${closed} and ${CLOSED_AT} >= ${start} and ${CLOSED_AT} < ${end}`;
  const rows = await sc.db.execute<Row>(sql`
    select ${sc.loc("j.location_id")} as loc,
      count(*) filter (where j.created_at < ${start} and not (${closed} and ${CLOSED_AT} < ${start}))::int as before,
      count(*) filter (where j.created_at >= ${start} and j.created_at < ${end})::int as received,
      count(*) filter (where ${DONE} and ${inside})::int as done, count(*) filter (where not (${DONE}) and ${inside})::int as returned,
      count(*) filter (where j.created_at < ${end} and not (${closed} and ${CLOSED_AT} < ${end}))::int as pending,
      count(*) filter (where j.status in ${OPEN} and j.status <> 'ready' and j.promised_at < now())::int as overdue,
      coalesce(sum(extract(epoch from (${CLOSED_AT} - j.created_at)) / 86400.0) filter (where ${DONE} and ${inside}), 0) as days
    from repair_jobs j where j.business_id = ${sc.bid} and j.deleted_at is null and not j.is_internal and ${sc.mine("j.location_id")} group by 1`);
  const n = (id: number | null | "all", k: string) => rows.filter((r) => id === "all" || (r.loc == null ? null : Number(r.loc)) === id).reduce((a, r) => a.plus(D(r[k])), D(0));
  return { rows, n: (id: number | null | "all", k: string) => n(id, k).toNumber(), avg: (id: number | null | "all") => { const d = n(id, "done"); return d.isZero() ? null : n(id, "days").div(d).toFixed(1); } };
}

// ── tabs ──
const change = (now: Decimal, was: Decimal) => (was.lte(0) ? null : now.minus(was).div(was).mul(100).toFixed(1));
const changeHint = (now: Decimal, was: Decimal, vs: string) => { const c = change(now, was); return c === null ? undefined : Number(c) === 0 ? `Same as ${vs}` : `${Number(c) > 0 ? "▲" : "▼"} ${Math.abs(Math.round(Number(c)))}% on ${vs}`; };

async function combined(s: Session, f: ReportFilters): Promise<ReportResult> {
  const branch = branchId(f), sc = await branchScope(s, branch), parts = branchParts(s);
  const show = { sales: parts.sales, repairs: parts.repairs, repair_income: parts.repairs && seesRepairMoney(s), rental_income: rentalOn(s), profit: parts.profit } satisfies Record<TargetMetric, boolean>;
  const [t, bill, flow, o] = await Promise.all([targetsOf(s, sc, f), billed(s, sc, f), show.repairs ? repairFlow(sc, f) : null, show.profit ? branchOverview(s, f, { only: ["profit"], branch }) : null]);
  type At = number | null | "all";
  const profit = (id: At) => D(id === "all" ? o?.total.profit?.net : o?.branches.find((b) => b.id === id)?.profit?.net);
  const got: Record<TargetMetric, (id: At) => Decimal> = { sales: (id) => bill(id).sales.net, repairs: (id) => D(flow?.n(id, "done")), repair_income: (id) => bill(id).repair.net, rental_income: (id) => bill(id).rental.net, profit };
  const mine = TARGET_METRICS.filter((m) => show[m]), text = (m: TargetMetric, v: Decimal) => v.toFixed(TARGET_INFO[m].count ? 0 : 2);
  const withTarget = mine.filter((m) => t.shown(m));
  const rows: Row[] = mine.map((m) => ({ module: TARGET_INFO[m].label, _kind: TARGET_INFO[m].count ? "int" : "money", got: text(m, got[m]("all")), ...(withTarget.includes(m) ? t.total("reached", m, got[m]) : {}) }));

  const ids: Array<{ id: number | null; name: string }> = sc.locs.filter((l) => l.active || mine.some((m) => !got[m](l.id).isZero()));
  if (sc.every && mine.some((m) => !got[m](null).isZero())) ids.push({ id: null, name: LOOSE });
  const cols: Column[] = [...(show.profit ? [money("profit", "Net profit", { warn: "below" })] : []), ...(show.sales ? [money("sales", "Sales")] : []), ...(show.repair_income ? [money("repair_income", "Repair income")] : []),
    ...(show.rental_income ? [money("rental_income", "Rental income")] : []), ...(show.repairs ? [int("repairs", "Repairs completed")] : []),
    ...(withTarget.includes("sales") ? [bar("sales_bar", "Sales target")] : []), ...(withTarget.includes("profit") ? [bar("profit_bar", "Profit target")] : [])];
  if (cols[0]) cols[0] = { ...cols[0], figure: true };
  const values = (id: At) => Object.fromEntries(mine.map((m) => [m, text(m, got[m](id))]));
  const bars = (id: number | null) => ({ ...t.line("sales_bar", "sales", id, got.sales(id)), ...t.line("profit_bar", "profit", id, got.profit(id)) });
  const each = table({ every: sc.every, one: !!branch }, cols, ids.map((b) => ({ id: b.id, name: b.name, v: { ...values(b.id), ...bars(b.id) } })), opener(s, f, { path: "/reports/branches?branch=", dated: true, perm: "location.overview" }), [],
    { total: { ...values("all"), ...t.total("sales_bar", "sales", got.sales), ...t.total("profit_bar", "profit", got.profit) } });
  const all = bill("all"), money3 = [show.sales && all.sales.net, show.repair_income && all.repair.net, show.rental_income && all.rental.net].filter((x): x is Decimal => !!x);
  const behind = show.sales ? t.behind("sales", got.sales) : { of: 0, n: 0 }, pt = show.profit ? t.total("x", "profit", got.profit).x : null;
  return {
    title: `Target reached, ${branch ? sc.locs[0]?.name ?? "" : sc.every ? "all branches" : "my branches"}`, fixed: true,
    columns: [{ key: "module", label: "Module" }, { key: "got", label: "Got", kind: "money", kindKey: "_kind", figure: true, warn: "below" }, ...(withTarget.length ? [{ key: "target", label: "Target", kind: "money" as const, kindKey: "_kind" }, bar("reached", "Reached")] : [])],
    rows, totals: null, sections: [{ title: "Branch by branch", columns: each.columns, rows: each.rows, totals: each.totals }],
    kpis: [
      ...(money3.length ? [{ label: "Total billed", value: money3.reduce((a, x) => a.plus(x), D(0)).toFixed(2), hint: ["Sales", show.repair_income && "repairs", show.rental_income && "rental"].filter(Boolean).join(", ") }] : []),
      ...(show.profit ? [{ label: "Net profit", value: profit("all").toFixed(2), tone: profit("all").lt(0) ? "red" as const : "neutral" as const, hint: pt == null ? undefined : `${Math.round(Number(pt))}% of target` }] : []),
      ...(flow ? [{ label: "Repairs completed", value: String(flow.n("all", "done")), kind: "int" as const, hint: `${flow.n("all", "pending")} pending${pendingWord(f)}` }] : []),
      ...(behind.of ? [{ label: "Behind target", value: `${behind.n} of ${behind.of}`, kind: "text" as const, tone: behind.n ? "red" as const : "neutral" as const, hint: "branches, on sales" }] : []),
    ],
    note: say(t.today, "Sales, repair and rental income are final bills less returns, tax included, each bill under its own kind. Net profit is the Profit & loss statement, before tax.", withTarget.length > 0 && !branch && SOME_TARGETS),
  };
}
const pendingWord = (f: ReportFilters) => (!f.to || f.to >= localDate(f.tz, 0, Date.now() - (f.dayStart ?? 0) * 3_600_000) ? " now" : " at the end");

async function sales(s: Session, f: ReportFilters): Promise<ReportResult> {
  const branch = branchId(f), sc = await branchScope(s, branch), prev = comparePeriod(f);
  const [t, now, was, whole] = await Promise.all([targetsOf(s, sc, f), billed(s, sc, f), prev ? billed(s, sc, { ...f, ...prev }) : null, branch ? branchScope(s).then((x) => billed(s, x, f)) : null]);
  const all = (whole ?? now)("all").sales.net, target = t.shown("sales");
  const v = (id: number | null | "all") => { const n = now(id).sales, w = was?.(id).sales.net ?? D(0); return { sales: n.net.toFixed(2), bills: n.bills, returns: n.returns.toFixed(2), avg: n.bills ? n.net.plus(n.returns).div(n.bills).toFixed(2) : null, was: w.toFixed(2), change: change(n.net, w), share: all.lte(0) ? null : n.net.div(all).mul(100).toFixed(1) }; };
  const got = (id: number) => now(id).sales.net, sum = t.total("reached", "sales", got), total = { ...v("all"), ...sum };
  const cols = [money("sales", "Sales", { figure: true }), ...(target ? [money("target", "Target", { blank: true }), bar("reached", "Reached")] : []), ...(prev ? [money("was", prev.label), { key: "change", label: "Change", kind: "pct" as const, noTotal: true, warn: "below" as const }] : []), { key: "share", label: "Share of total", kind: "pct" as const, noTotal: true }];
  const some = (id: number | null) => !!(now(id).sales.bills || !now(id).sales.returns.isZero() || (was && !was(id).sales.net.isZero()));
  const lines: Line[] = sc.locs.filter((l) => l.active || some(l.id)).map((l) => ({ id: l.id, name: l.name, v: { ...v(l.id), ...t.line("reached", "sales", l.id, got(l.id)) } }));
  if (sc.every && some(null)) lines.push({ id: null, name: LOOSE, v: { ...v(null), reached: null } });
  const to = opener(s, f, { report: "sales", perm: "report.sales|sale.view_own" }), scope = { every: sc.every, one: !!branch };
  const left = t.left("sales", got);
  const bills = table(scope, [int("bills", "Bills"), money("returns", "Returns"), money("avg", "Average bill", { noTotal: true }), money("sales", "Sales")], lines, to, [], { total: { avg: v("all").avg } });
  return {
    ...table(scope, cols, lines, to, [], { total, note: say(t.today, "Final bills less returns, tax included. Repair and rental bills are on their own tabs.", target && !branch && SOME_TARGETS) }),
    sections: [{ title: "Bills and returns", columns: bills.columns, rows: bills.rows, totals: bills.totals }],
    kpis: [{ label: "Sales", value: total.sales, hint: prev && was ? changeHint(now("all").sales.net, was("all").sales.net, prev.vs) : undefined },
      ...(left ? [{ label: "Target", value: String(sum.target) }, { label: "Still to get", value: left.toFixed(2), hint: t.daysLeft === null ? undefined : `${t.daysLeft} ${t.daysLeft === 1 ? "day" : "days"} left` }] : []),
      ...(prev && was ? [{ label: prev.label, value: was("all").sales.net.toFixed(2) }] : [])],
  };
}

async function repairs(s: Session, f: ReportFilters): Promise<ReportResult> {
  const branch = branchId(f), withMoney = seesRepairMoney(s), withProfit = withMoney && can(s, "repair.view_part_cost");
  const sc = await branchScope(s, branch), prev = comparePeriod(f);
  const [t, flow, before, bill, o, back, made, people] = await Promise.all([
    targetsOf(s, sc, f), repairFlow(sc, f), prev ? repairFlow(sc, { ...f, ...prev }) : null, withMoney ? billed(s, sc, f) : null, branchOverview(s, f, { only: ["repairs"], branch }), cameBack(sc, f),
    withMoney ? sc.db.execute<Row>(sql`
      select ${sc.loc("j.location_id")} as loc, sum(bm.labour) as labour, sum(bm.parts) as parts, sum(bm.labour + bm.parts - bm.cost) as profit
        from repair_jobs j join documents d on d.id = j.sale_document_id and d.status = 'final' ${BILL_MONEY}
       where j.business_id = ${sc.bid} and j.deleted_at is null and not j.is_internal and ${sc.mine("j.location_id")} and j.status = 'delivered' and ${window(f, "j.delivered_at")} group by 1`) : Promise.resolve([] as Row[]),
    withMoney ? staffRows(s, sc, f, { sales: false, repairs: true }) : null,
  ]);
  const labels = statusLabels(repairSettings(s.business!.settings)), scope = { every: sc.every, one: !!branch }, target = t.shown("repairs");
  const to = opener(s, f, { path: "/repairs?loc=", perm: "repair.view_all" }), now = pendingWord(f) === " now";
  const lines = linesOf(sc, [...flow.rows, ...made]).map((l): Line => ({ ...l, v: { ...l.v, days: flow.avg(l.id), income: bill?.(l.id).repair.net, ...t.line("reached", "repairs", l.id, flow.n(l.id, "done")),
    ...Object.fromEntries(REPAIR_OPEN.map((k) => [`s_${k}`, o.branches.find((b) => b.id === l.id)?.repairs?.byStatus[k] ?? 0])), inshop: o.branches.find((b) => b.id === l.id)?.repairs?.inShop ?? 0 } }));
  const main = table(scope, [int("done", "Completed", { figure: true }), ...(f.from ? [int("before", "At the start")] : []), int("received", "Received"), int("returned", "Returned"), int("pending", now ? "Pending now" : "Pending at the end"),
    int("overdue", "Overdue", { warn: "above" }), { key: "days", label: "Average days", kind: "qty", noTotal: true }, ...(withMoney ? [money("income", "Repair income")] : []), ...(target ? [int("target", "Target", { blank: true }), bar("reached", "Reached")] : [])], lines, to, [],
    { total: { days: flow.avg("all"), ...(withMoney ? { income: bill!("all").repair.net.toFixed(2) } : {}), ...t.total("reached", "repairs", (id) => flow.n(id, "done")) },
      note: say(t.today, `${f.from ? `In the shop at the start of ${fmtDate(f.from)} + received` : "Received"} − completed − returned = pending${now ? " now" : " at the end"}. Completed = handed back to the customer; returned = given back unrepaired or cancelled. Overdue is as of now.`, withMoney && "Repair income is repair bills less returns, tax included.") });
  const status = table(scope, [int("inshop", "Pending", { figure: true }), ...REPAIR_OPEN.map((k) => int(`s_${k}`, labels[k]!))], lines, to, []);
  const money3 = withMoney ? table(scope, [money("labour", "Labour"), money("parts", "Parts billed"), ...(withProfit ? [money("profit", "Repair profit", { warn: "below" })] : [])], lines, to, []) : null;
  const part = (title: string, r: ReportResult, note?: string) => ({ title, columns: r.columns, rows: r.rows, totals: r.totals, note });
  return {
    ...main,
    sections: [part("Pending now, by status", status), ...(people ? [part("By technician", people)] : []), ...(money3 ? [part(withProfit ? "Labour and profit" : "Labour and parts", money3, "Of the jobs completed in the dates chosen, before tax.")] : [])],
    kpis: [{ label: "Received", value: String(flow.n("all", "received")), kind: "int" }, { label: "Completed", value: String(flow.n("all", "done")), kind: "int", hint: before && prev ? changeHint(D(flow.n("all", "done")), D(before.n("all", "done")), prev.vs) : undefined },
      { label: now ? "Pending now" : "Pending at the end", value: String(flow.n("all", "pending")), kind: "int" }, { label: "Overdue", value: String(flow.n("all", "overdue")), kind: "int", tone: flow.n("all", "overdue") ? "red" : "neutral", hint: "past the promised date" },
      ...(flow.avg("all") ? [{ label: "Average days", value: flow.avg("all")!, kind: "qty" as const, hint: "to complete" }] : []), { label: "Came back", value: String(back.reduce((a, r) => a + Number(r.back), 0)), kind: "int", hint: "after delivery" }],
  };
}

/** Jobs opened in the dates against an earlier job, under that job's branch and technician (as Technician performance). */
const cameBack = (sc: BranchScope, f: ReportFilters) => sc.db.execute<{ loc: number | null; uid: number | null; back: number }>(sql`
  select ${sc.loc("o.location_id")} as loc, o.technician_id::int as uid, count(*)::int as back from repair_jobs j join repair_jobs o on o.id = j.reopened_from_job_id
  where o.business_id = ${sc.bid} and o.deleted_at is null and not o.is_internal and j.deleted_at is null and ${window(f, "j.created_at")} and ${sc.mine("o.location_id")} group by 1, 2`);

/**
 * A line per person and branch. A sale counts for who made the bill, a repair for its technician; a return for whoever had the bill.
 * The same bills and jobs as the branch lines, so the totals agree.
 */
async function staffRows(s: Session, sc: BranchScope, f: ReportFilters, want: { sales: boolean; repairs: boolean }): Promise<ReportResult> {
  const none = Promise.resolve([] as Row[]);
  const [sold, fixed, jobs, back] = await Promise.all([
    want.sales ? sc.db.execute<Row>(sql`
      select ${sc.loc("d.location_id")} as loc, coalesce(pd.created_by, d.created_by)::int as uid, count(*) filter (where d.type = 'sale')::int as bills, sum(case when d.type = 'sale' then d.grand_total else -d.grand_total end) as sales
      from documents d left join documents pd on pd.id = d.parent_id and d.type = 'sale_return'
      where d.business_id = ${sc.bid} and d.type in ('sale', 'sale_return') and d.status = 'final' and ${window(f, "d.doc_date")} and ${sc.mine("d.location_id")} and ${billKind(s)} = 'sales' group by 1, 2`) : none,
    want.repairs ? sc.db.execute<Row>(sql`
      select ${sc.loc("d.location_id")} as loc, (select j.technician_id::int from repair_jobs j where j.business_id = ${sc.bid} and j.sale_document_id = case when d.type = 'sale_return' then d.parent_id else d.id end order by j.id limit 1) as uid,
        sum(case when d.type = 'sale' then d.grand_total else -d.grand_total end) as income
      from documents d where d.business_id = ${sc.bid} and d.type in ('sale', 'sale_return') and d.status = 'final' and ${window(f, "d.doc_date")} and ${sc.mine("d.location_id")} and ${billKind(s)} = 'repair' group by 1, 2`) : none,
    want.repairs ? sc.db.execute<Row>(sql`
      select ${sc.loc("j.location_id")} as loc, j.technician_id::int as uid, count(*)::int as done, sum(extract(epoch from (${CLOSED_AT} - j.created_at)) / 86400.0) as days
      from repair_jobs j where j.business_id = ${sc.bid} and j.deleted_at is null and not j.is_internal and ${DONE} and ${window(f, CLOSED_AT)} and ${sc.mine("j.location_id")} group by 1, 2`) : none,
    want.repairs ? cameBack(sc, f) : none,
  ]);
  const people = new Map<string, Record<string, unknown>>();
  for (const r of [...sold, ...fixed, ...jobs, ...back] as Row[]) { const k = `${r.loc ?? ""}|${r.uid ?? ""}`; people.set(k, { ...people.get(k), ...r }); }
  const ids = [...new Set([...people.values()].flatMap((r) => (r.uid == null ? [] : [Number(r.uid)])))];
  const names = new Map((ids.length ? await sc.db.execute<{ id: number; name: string }>(sql`select id::int, trim(first_name || ' ' || coalesce(last_name, '')) as name from users where business_id = ${sc.bid} and id in (${sql.join(ids.map((i) => sql`${i}`), sql`, `)})`) : []).map((u) => [Number(u.id), u.name]));
  const branches = new Map(sc.locs.map((l) => [l.id, l.name]));
  const done = [...people.values()].reduce((a, r) => a + Number(r.done ?? 0), 0), days = [...people.values()].reduce((a: Decimal, r) => a.plus(D(r.days)), D(0));
  const rows = [...people.values()].map((r): Row => ({
    person: r.uid == null ? (r.sales == null ? "No technician" : "Nobody") : names.get(Number(r.uid)) ?? `#${r.uid}`, branch: r.loc == null ? LOOSE : branches.get(Number(r.loc)) ?? LOOSE,
    work: [r.sales != null && "Sales", (r.done != null || r.income != null || r.back != null) && "Repairs"].filter(Boolean).join(" and ").replace("and R", "and r"),
    ...(want.sales ? { bills: r.sales == null ? null : Number(r.bills), sales: r.sales == null ? null : D(r.sales).toFixed(2) } : {}),
    ...(want.repairs ? { done: r.done == null ? null : Number(r.done), income: r.income == null ? null : D(r.income).toFixed(2), avg_days: Number(r.done) ? D(r.days).div(Number(r.done)).toFixed(1) : null, back: r.back == null ? null : Number(r.back) } : {}),
  })).sort((a, b) => D(b.sales).plus(D(b.income)).cmp(D(a.sales).plus(D(a.income))) || Number(b.done ?? 0) - Number(a.done ?? 0) || String(a.person).localeCompare(String(b.person)));
  const columns: Column[] = [{ key: "person", label: want.sales ? "Staff" : "Technician" }, { key: "branch", label: "Branch" }, ...(want.sales && want.repairs ? [{ key: "work", label: "Work" }] : []),
    ...(want.sales ? [int("bills", "Bills"), money("sales", "Sales", { figure: true })] : []),
    ...(want.repairs ? [int("done", "Repairs completed", want.sales ? {} : { figure: true }), money("income", "Repair income"), { key: "avg_days", label: "Average days", kind: "qty" as const, noTotal: true }, int("back", "Came back")] : [])];
  return { columns, rows, totals: { ...sumRows(columns, rows), ...(done ? { avg_days: days.div(done).toFixed(1) } : {}) } };
}
async function staff(s: Session, f: ReportFilters): Promise<ReportResult> {
  const sc = await branchScope(s, branchId(f)), parts = branchParts(s), want = { sales: parts.sales, repairs: parts.repairs && seesRepairMoney(s) };
  const r = await staffRows(s, sc, f, want), tot = r.totals!;
  return { ...r, kpis: [{ label: "Staff", value: String(new Set(r.rows.map((x) => x.person)).size), kind: "int" }, ...(want.sales ? [{ label: "Sales", value: String(tot.sales) }] : []), ...(want.repairs ? [{ label: "Repairs completed", value: String(tot.done), kind: "int" as const }, { label: "Repair income", value: String(tot.income) }] : [])],
    note: say("Someone who worked in two branches has a line for each.", want.sales && "A sale counts for the person who made the bill.", want.repairs && "A repair counts for its technician; came back = jobs reopened in these dates against their earlier work.", "Tax included, less returns.", on(s, "rental") && "Rental bills are left out.") };
}

async function rental(s: Session, f: ReportFilters): Promise<ReportResult> {
  const branch = branchId(f), sc = await branchScope(s, branch), prev = comparePeriod(f);
  const [t, bill, was, out, held] = await Promise.all([
    targetsOf(s, sc, f), billed(s, sc, f), prev ? billed(s, sc, { ...f, ...prev }) : null,
    sc.db.execute<Row>(sql`select ${sc.loc("r.location_id")} as loc, count(distinct r.id)::int as out_now, count(distinct r.id) filter (where b.end_at < now())::int as late
      from rental_bookings b join rental_orders r on r.id = b.rental_id where b.business_id = ${sc.bid} and r.business_id = ${sc.bid} and b.status = 'out' and ${sc.mine("r.location_id")} group by 1`),
    // as depositsHeldList (services/rental-reports.ts): deposits not yet used on a bill or given back
    sc.db.execute<Row>(sql`select ${sc.loc("h.location_id")} as loc, sum(h.held) as held from (
        select r.location_id, p.amount - coalesce((select sum(a.amount) from payment_allocations a where a.payment_id = p.id), 0)
          - coalesce((select sum(x.amount) from payments x where x.refund_of_payment_id = p.id and x.deleted_at is null), 0) as held
        from payments p join rental_orders r on r.id = p.ref_id and r.business_id = ${sc.bid}
        where p.business_id = ${sc.bid} and p.purpose = 'deposit' and p.direction = 'in' and not p.is_refund and p.deleted_at is null and p.ref_type = 'rental') h
      where h.held > 0.004 and ${sc.mine("h.location_id")} group by 1`),
  ]);
  const got = (id: number) => bill(id).rental.net, target = t.shown("rental_income"), scope = { every: sc.every, one: !!branch }, sum = t.total("reached", "rental_income", got);
  const mine = [...out, ...held, ...[...sc.locs.map((l) => l.id), null].map((id) => ({ loc: id, bills: bill(id).rental.bills, income: bill(id).rental.net.toFixed(2) }))];
  const lines = linesOf(sc, mine).map((l): Line => ({ ...l, v: { ...l.v, ...t.line("reached", "rental_income", l.id, bill(l.id).rental.net) } }));
  const main = table(scope, [money("income", "Rental income", { figure: true }), ...(target ? [money("target", "Target", { blank: true }), bar("reached", "Reached")] : [])], lines, () => null, [],
    { total: sum, note: say(t.today, "Rental bills less returns, tax included.", target && !branch && SOME_TARGETS) });
  const more = table(scope, [int("out_now", "Out now", { figure: true }), int("late", "Late to return", { warn: "above" }), int("bills", "Bills"), money("held", "Deposits held")], lines, () => null, []);
  return { ...main, sections: [{ title: "Rentals and deposits", columns: more.columns, rows: more.rows, totals: more.totals, note: "Bills are for the dates chosen. Rentals out, late ones and deposits are as of now." }],
    kpis: [{ label: "Rental income", value: String(main.totals!.income), hint: was && prev ? changeHint(bill("all").rental.net, was("all").rental.net, prev.vs) : undefined }, ...(sum.target ? [{ label: "Target", value: String(sum.target) }] : []),
      { label: "Out now", value: String(more.totals!.out_now), kind: "int" }, { label: "Late to return", value: String(more.totals!.late), kind: "int", tone: Number(more.totals!.late) ? "red" : "neutral" }] };
}

/** The Profit & loss statement with a column for each branch, one for what has no branch, and one for all of them. */
const COST_LINES = 8;
async function profitLoss(s: Session, f: ReportFilters): Promise<ReportResult> {
  const branch = branchId(f), sc = await branchScope(s, branch);
  type Fig = Record<string, Decimal>;
  const cost = "cost:", own = "own";
  let mods: PlModule[] = ["shop"];
  const run = async (locationId: number | null): Promise<Fig> => {
    const b = await moduleBreakdown(s, { ...f, locationId, params: { split: "none" } }), v: Fig = {};
    mods = b.mods;
    for (const m of b.mods) { const x = b.fig[m]; v[`in:${m}`] = incomeOf(x); v[`of:${m}`] = x.cogs.plus(x.outside); v[own] = (v[own] ?? D(0)).plus(x.staff); v.losses = (v.losses ?? D(0)).plus(x.losses); v.points = (v.points ?? D(0)).plus(x.points); }
    for (const x of b.shared) v[cost + x.label] = x.amount;
    return v;
  };
  const by = new Map<number, Fig>(), todo: Array<number | null> = [...(sc.every ? [null] : []), ...sc.locs.map((l) => l.id)];
  let whole: Fig | null = null;
  // several queries each: a few branches at a time, not all of them at once
  for (let i = 0; i < todo.length; i += 3) await Promise.all(todo.slice(i, i + 3).map(async (id) => { const v = await run(id); if (id === null) whole = v; else by.set(id, v); }));
  const add = (figs: Fig[]) => { const v: Fig = {}; for (const g of figs) for (const [k, x] of Object.entries(g)) v[k] = (v[k] ?? D(0)).plus(x); return v; };
  const sum = add([...by.values()]), total: Fig = whole ?? sum;
  const loose: Fig = Object.fromEntries([...new Set([...Object.keys(total), ...Object.keys(sum)])].map((k) => [k, (total[k] ?? D(0)).minus(sum[k] ?? 0)]));
  const any = (v: Fig) => Object.values(v).some((x) => !x.isZero());
  const cols: Array<{ key: string; label: string; id: number | null; v: Fig }> = sc.locs.filter((l) => l.active || any(by.get(l.id)!)).map((l) => ({ key: `b${l.id}`, label: l.name, id: l.id, v: by.get(l.id)! }));
  if (sc.every && any(loose)) cols.push({ key: "loose", label: LOOSE, id: null, v: loose });
  const single = cols.length === 1;
  const all = { key: "all", label: single ? cols[0]!.label : sc.every ? "All branches" : "All my branches", v: single ? cols[0]!.v : total };

  const heads = [...new Set(Object.keys({ ...total, ...sum }).filter((k) => k.startsWith(cost)))].sort((a, b) => (total[b] ?? D(0)).cmp(total[a] ?? 0) || a.localeCompare(b));
  const shown = heads.length > COST_LINES ? heads.slice(0, COST_LINES - 1) : heads, rest = heads.slice(shown.length);
  const at = (...ks: string[]) => (v: Fig) => ks.reduce((a, k) => a.plus(v[k] ?? 0), D(0));
  const income = at(...mods.map((m) => `in:${m}`)), spent = at(...mods.map((m) => `of:${m}`)), costs = at(own, "losses", "points", ...heads);
  const gross = (v: Fig) => income(v).minus(spent(v)), net = (v: Fig) => gross(v).minus(costs(v));
  const row = (part: string, line: string, g: (v: Fig) => Decimal, strong = false): Row => ({ part, line, _strong: strong ? 1 : 0, all: g(all.v).toFixed(2), ...Object.fromEntries(cols.map((c) => [c.key, g(c.v).toFixed(2)])) });
  const E = "Expenses", R = "Result", some = (k: string) => [total, ...cols.map((c) => c.v)].some((v) => !(v[k] ?? D(0)).isZero());
  const rows: Row[] = [
    ...mods.filter((m) => m === "shop" || some(`in:${m}`)).map((m) => row("Income", PL_MODULE_LABELS[m], at(`in:${m}`))), row("Income", "Total income", income, true),
    ...mods.filter((m) => m === "shop" || some(`of:${m}`)).map((m) => row("Cost", `Cost of ${PL_MODULE_LABELS[m].toLowerCase()}`, at(`of:${m}`))), row("Cost", "Gross profit", gross, true),
    ...shown.map((k) => row(E, k.slice(cost.length), at(k))), ...(rest.length ? [row(E, "All other expenses", at(...rest))] : []), ...(some(own) ? [row(E, "Pay of staff counted under one module", at(own))] : []), ...(some("losses") ? [row(E, "Stock lost or damaged", at("losses"))] : []), ...(some("points") ? [row(E, "Loyalty points used", at("points"))] : []),
    row(E, "Total expenses", costs, true), row(R, "Net profit", net, true),
    { part: R, line: "Net profit %", _kind: "pct", ...Object.fromEntries([all, ...cols].map((c) => [c.key, income(c.v).lte(0) ? null : net(c.v).div(income(c.v)).mul(100).toFixed(2)])) },
  ];
  const t = await targetsOf(s, sc, f), got = (id: number) => net(by.get(id) ?? {});
  if (t.shown("profit")) {
    const line = Object.fromEntries(cols.map((c) => [c.key, t.line(c.key, "profit", c.id, net(c.v))])), sumT = t.total("all", "profit", got);
    rows.push({ part: R, line: "Profit target", all: sumT.target, ...Object.fromEntries(cols.map((c) => [c.key, line[c.key]!.target])) });
    rows.push(Object.assign({ part: R, line: "Target reached", _kind: "bar" }, sumT, ...Object.values(line), { target: undefined }));
  }
  return {
    fixed: true, rows, totals: null,
    columns: [{ key: "part", label: "Part", group: true }, { key: "line", label: "Line" }, ...(single ? [] : cols.map((c): Column => money(c.key, c.label, { kindKey: "_kind", warn: "below", wideOnly: true }))), money("all", all.label, { kindKey: "_kind", warn: "below", figure: true })],
    kpis: [{ label: "Total income", value: income(all.v).toFixed(2) }, { label: "Gross profit", value: gross(all.v).toFixed(2), tone: gross(all.v).lt(0) ? "red" : "neutral" }, { label: "Expenses", value: costs(all.v).toFixed(2) }, { label: "Net profit", value: net(all.v).toFixed(2), tone: net(all.v).lt(0) ? "red" : "neutral" }],
    note: say("The Profit & loss statement run for each branch, before tax.", sc.every && !branch && "Costs entered without a branch (head-office rent) have their own column.", t.shown("profit") && t.today, t.shown("profit") && !branch && SOME_TARGETS),
  };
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

const viewOf = (value: string, t: Tab): ReportView => ({ value, label: t.label, hint: t.hint, undated: t.undated });
const viewsFor = (s: Session): ReportView[] => {
  if (!seesBranchOverview(s)) return [];
  const parts = branchParts(s);
  return Object.entries(TABS).filter(([, t]) => t.open(s, parts)).map(([k, t]) => viewOf(k, t));
};

export const BRANCH_REPORTS: ReportDef[] = [{
  slug: "branches", title: "Branch reports", group: "branches", perm: "location.overview", noLocation: true, defaultRange: "this_month", ranges: ["today", "week", "this_month", "last_month", "fy"], tabsOnPhone: true,
  description: "Every branch you are given, together and side by side: targets, profit and loss, sales, repairs, rental, staff and more.",
  links: [{ label: "Set targets", href: "/settings/locations/targets", perm: "location.targets" }],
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
const allText = (s: Session) => (allLocations(s) ? "All branches" : "All my branches");
