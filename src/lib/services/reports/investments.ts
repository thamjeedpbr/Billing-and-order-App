import "server-only";
import Decimal from "decimal.js";
import { sql } from "drizzle-orm";
import { can, type Session } from "@/lib/auth/session";
import { getDb } from "@/lib/db/client";
import type { Column, Kpi, ParamDef, ReportDef, ReportFilters, ReportResult, Row } from "@/lib/reports/types";
import { fmt } from "@/components/documents/money";
import { dealFigures, ENTRY_LABEL, investorFigures, investorStatement, portalSummary, productFigures } from "@/lib/services/investment-reports";

/**
 * modules/investments.md Phase 4 — the investment reports on the shared report screen (print, CSV and the AI assistant
 * come with it). `investments.reports` opens the deals / products / investors / shop's earnings tabs;
 * `investments.statement` opens one investor's statement. Profit figures (sales, cost, profit and the split) show only
 * with `investments.profit.view`; without it the columns are left out and the earnings tab says so.
 */

const c = (key: string, label: string, kind?: Column["kind"], extra: Partial<Column> = {}): Column => ({ key, label, kind, ...extra });
/** Columns that tell profit — dropped for a user without investments.profit.view. */
const PROFIT_KEYS = new Set(["sales", "cost", "profit", "toInvestors", "owner", "profitPaid", "profitSoFar", "theirProfit", "stakeProfit"]);
const seeProfit = (s: Session) => can(s, "investments.profit.view");
const only = (s: Session, cols: Column[]) => (seeProfit(s) ? cols : cols.filter((x) => !PROFIT_KEYS.has(x.key)));
const STATUS: Record<string, string> = { open: "In stock", settled: "Settled", cancelled: "Undone" };
const money = (s: Session, v: string) => fmt(v, s.business!.currencySymbol);
const sum = (rows: Array<Record<string, unknown>>, k: string) => rows.reduce((a, r) => a.plus(String(r[k] ?? 0)), new Decimal(0)).toFixed(2);

async function runPortal(session: Session, f: ReportFilters): Promise<ReportResult> {
  const db = await getDb();
  const status = f.params.status === "open" || f.params.status === "settled" ? f.params.status : "live";
  const all = await dealFigures(db, session, { status: "live", tz: f.tz });
  const t = await portalSummary(db, session, all);
  const profit = seeProfit(session);
  const kpis: Kpi[] = [
    { label: "Investors' money with us", value: t.wallet, kind: "money", hint: `${t.investors} active · ${money(session, t.free)} free`, tone: "blue" },
    { label: "In deals", value: t.invested, kind: "money", hint: `${t.openDeals} open deal${t.openDeals === 1 ? "" : "s"}` },
    { label: "Unsold stock (at cost)", value: t.unsoldValue, kind: "money", hint: "bought with investors' money, not sold yet" },
    ...(profit ? [{ label: "Profit to date", value: t.profit, kind: "money" as const, tone: "green" as const, hint: `investors ${money(session, t.toInvestors)} · shop ${money(session, t.owner)}` }] : []),
  ];

  switch (f.view) {
    case "products": {
      const rows = await productFigures(db, session);
      return {
        kpis,
        columns: only(session, [c("name", "Product"), c("deals", "Deals", "int"), c("unitsIn", "Bought", "qty"), c("unitsSold", "Sold", "qty"), c("unitsLeft", "Left", "qty"), c("leftValue", "Unsold (at cost)", "money"), c("sales", "Sales (before tax)", "money"), c("cost", "Cost of what sold", "money"), c("profit", "Profit", "money")]),
        rows: rows.map((r): Row => ({ ...r, _href: `/products/${r.productId}` })),
        note: "Stock bought with investors' money, by product. A settled deal counts what sold up to its settlement; the split between investors and the shop is per deal (Deals tab).",
      };
    }
    case "investors": {
      const rows = await investorFigures(db, session, all);
      const link = can(session, "investments.view");
      return {
        kpis,
        columns: only(session, [c("name", "Investor", "text", link ? { href: "_href" } : {}), c("status", "Status"), c("wallet", "Money with us", "money"), c("locked", "Locked", "money"), c("invested", "In deals", "money"), c("free", "Free", "money"), c("openDeals", "Open deals", "int"), c("settledDeals", "Settled", "int"), c("profitPaid", "Profit paid", "money"), c("profitSoFar", "Profit so far (open)", "money")]),
        rows: rows.map((r): Row => ({ ...r, status: r.status === "paused" ? "Paused" : "Active", _href: `/investments/investors/${r.id}` })),
        note: "Money with us = their wallet: free + locked + in deals. Profit so far is on deals still open and is paid at settlement.",
      };
    }
    case "owner": {
      if (!profit) return { columns: [c("note", "")], rows: [], note: "Seeing the profit needs the permission “See investment profit and the shop's share”." };
      const rows = await dealFigures(db, session, { status: "settled", settledFrom: f.from || undefined, settledTo: f.to || undefined, tz: f.tz });
      const open = all.filter((d) => d.status === "open");
      return {
        kpis: [
          { label: "Shop's share (settled)", value: sum(rows, "owner"), kind: "money", tone: "green", hint: `${rows.length} deal${rows.length === 1 ? "" : "s"} settled in these dates` },
          { label: "Paid to investors", value: sum(rows, "toInvestors"), kind: "money", hint: "booked as “Investors' profit share” expenses" },
          { label: "Profit on those deals", value: sum(rows, "profit"), kind: "money" },
          { label: "Shop's share so far (open)", value: sum(open, "owner"), kind: "money", tone: "blue", hint: `${open.length} open deal${open.length === 1 ? "" : "s"}, not settled yet` },
        ],
        columns: [c("settledAt", "Settled", "date"), c("dealNo", "Deal", "mono", { href: "_href" }), c("products", "Products"), c("unitsSold", "Sold", "qty"), c("sales", "Sales (before tax)", "money"), c("cost", "Cost of what sold", "money"), c("profit", "Profit", "money"), c("toInvestors", "To investors", "money"), c("owner", "Shop's share", "money")],
        rows: rows.map((d): Row => ({ settledAt: d.settledAt, dealNo: d.dealNo, _href: `/purchases/${d.purchaseId}`, products: d.products, unitsSold: d.unitsSold, sales: d.sales, cost: d.cost, profit: d.profit, toInvestors: d.toInvestors, owner: d.owner })),
        note: "What the shop earned from deals settled in the dates chosen. The investors' part is already an expense in the profit and loss; the sales and cost are in the usual sales and profit reports.",
      };
    }
    default: {
      const rows = status === "live" ? all : all.filter((d) => d.status === status);
      return {
        kpis,
        columns: only(session, [c("dealNo", "Deal", "mono", { href: "_href" }), c("createdAt", "Made", "date"), c("purchaseNo", "Purchase"), c("supplier", "Supplier"), c("products", "Products"), c("investors", "Investors"), c("purchaseTotal", "Purchase total", "money"), c("investorTotal", "Investors' money", "money"),
          c("unitsSold", "Sold", "qty"), c("unitsLeft", "Left", "qty"), c("leftValue", "Unsold (at cost)", "money"), c("sales", "Sales (before tax)", "money"), c("cost", "Cost of what sold", "money"), c("profit", "Profit", "money"), c("toInvestors", "To investors", "money"), c("owner", "Shop's share", "money"), c("status", "Status")]),
        rows: rows.map((d): Row => ({ dealNo: d.dealNo, _href: `/purchases/${d.purchaseId}`, createdAt: d.createdAt, purchaseNo: d.purchaseNo, supplier: d.supplier, products: d.products,
          investors: d.stakes.map((x) => `${x.name} ${x.stake}% at ${x.sharePct}%`).join("; "), purchaseTotal: d.purchaseTotal, investorTotal: d.investorTotal,
          unitsSold: d.unitsSold, unitsLeft: d.unitsLeft, leftValue: d.leftValue, sales: d.sales, cost: d.cost, profit: d.profit, toInvestors: d.toInvestors, owner: d.owner, status: STATUS[d.status] ?? d.status })),
        note: "Open deals show the profit so far, worked out from the sales of their stock; settled deals show the figures frozen at settlement. Investors don't share a loss.",
      };
    }
  }
}

async function investorOptions(session: Session): Promise<ParamDef[]> {
  const db = await getDb();
  const rows = await db.execute<{ id: number; name: string }>(sql`select i.id, c.display_name as name from investors i join contacts c on c.id = i.contact_id where i.business_id = ${session.business!.id} order by lower(c.display_name)`);
  return [{ key: "investor", label: "Investor", any: "Pick an investor…", options: rows.map((r) => ({ value: String(r.id), label: r.name })) }];
}

async function runStatement(session: Session, f: ReportFilters): Promise<ReportResult> {
  const id = Number(f.params.investor);
  if (!id) return { columns: [c("note", "")], rows: [], note: "Pick an investor to see their investment statement." };
  const db = await getDb();
  const profit = seeProfit(session);
  const [inv] = await investorFigures(db, session).then((all) => all.filter((x) => x.id === id));
  if (!inv) return { columns: [c("note", "")], rows: [], note: "Investor not found." };
  const kpis: Kpi[] = [
    { label: "Money with us", value: inv.wallet, kind: "money", tone: "blue", hint: `${money(session, inv.free)} free to spend` },
    { label: "Locked", value: inv.locked, kind: "money" },
    { label: "In deals", value: inv.invested, kind: "money", hint: `${inv.openDeals} open deal${inv.openDeals === 1 ? "" : "s"}` },
    ...(profit ? [{ label: "Profit", value: new Decimal(inv.profitPaid).plus(inv.profitSoFar).toFixed(2), kind: "money" as const, tone: "green" as const, hint: `${money(session, inv.profitPaid)} paid · ${money(session, inv.profitSoFar)} so far` }] : []),
  ];
  if (f.view === "deals") {
    const deals = await dealFigures(db, session, { investorId: id, status: "live", tz: f.tz });
    return {
      kpis,
      columns: only(session, [c("dealNo", "Deal", "mono", { href: "_href" }), c("createdAt", "Made", "date"), c("products", "Products"), c("unitsIn", "Quantity", "qty"), c("purchaseTotal", "Purchase cost", "money"), c("amount", "Their money", "money"), c("stake", "Stake", "pct", { noTotal: true }), c("sharePct", "Their % of profit", "pct", { noTotal: true }),
        c("unitsSold", "Sold", "qty"), c("sales", "Sales (before tax)", "money"), c("profit", "Profit", "money"), c("theirProfit", "Their share", "money"), c("owner", "Shop's share", "money"), c("status", "Status")]),
      rows: deals.map((d): Row => { const st = d.stakes.find((x) => x.investorId === id)!; return {
        dealNo: d.dealNo, _href: can(session, "purchase.view_all") || can(session, "purchase.view_own") ? `/purchases/${d.purchaseId}` : null, createdAt: d.createdAt, products: d.products, unitsIn: d.unitsIn, purchaseTotal: d.purchaseTotal,
        amount: st.amount, stake: st.stake, sharePct: st.sharePct, unitsSold: d.unitsSold, sales: d.sales, profit: d.profit, theirProfit: st.profit, owner: d.owner, status: STATUS[d.status] ?? d.status }; }),
      note: "Open deals: profit so far, paid when the deal settles. Their share = profit × stake × their %.",
    };
  }
  const st = await investorStatement(db, session, id, { from: f.from || undefined, to: f.to || undefined, tz: f.tz });
  const lines = profit ? st.lines : st.lines.filter((l) => l.kind !== "profit");
  return {
    kpis,
    columns: [c("at", "When", "datetime"), c("what", "What"), c("dealNo", "Deal", "mono"), c("purchaseNo", "Purchase"), c("amount", "Amount", "money", { noTotal: true }), c("lockedAfter", "Locked after", "money", { noTotal: true }), c("inDealsAfter", "In deals after", "money", { noTotal: true }), c("note", "Note")],
    rows: [
      ...(f.from ? [{ at: null, what: "Opening", dealNo: null, purchaseNo: null, amount: null, lockedAfter: st.opening.locked, inDealsAfter: st.opening.inDeals, note: null } as Row] : []),
      ...lines.map((l): Row => ({ at: l.at, what: ENTRY_LABEL[l.kind] ?? l.kind, dealNo: l.dealNo, purchaseNo: l.purchaseNo, amount: l.amount, lockedAfter: l.lockedAfter, inDealsAfter: l.inDealsAfter, note: l.note })),
    ],
    totals: null,
    note: "Locking, money put into deals, money back and profit. Funds added and withdrawals are on the contact's statement and wallet.",
  };
}

export const INVESTMENT_REPORTS: ReportDef[] = [
  {
    slug: "investments", title: "Investment reports", group: "investments", module: "investments", perm: "investments.reports", noLocation: true,
    description: "Deals, the stock bought with investors' money by product, each investor, and what the shop earned",
    defaultRange: "fy", ranges: ["month", "this_month", "quarter", "fy", "all"],
    views: [
      { value: "deals", label: "Deals", hint: "every deal and what its stock has done", undated: true },
      { value: "products", label: "Products", hint: "the stock bought with investors' money", undated: true },
      { value: "investors", label: "Investors", hint: "money with us, deals and profit", undated: true },
      { value: "owner", label: "Shop's earnings", hint: "deals settled in the dates chosen" },
    ],
    params: async () => [{ key: "status", label: "Deals", any: "Open and settled", views: ["deals"], options: [{ value: "open", label: "Open" }, { value: "settled", label: "Settled" }] }],
    links: [{ label: "Investors", href: "/investments/investors", perm: "investments.view" }],
    run: runPortal,
  },
  {
    slug: "investment-statement", title: "Investment statement", group: "investments", module: "investments", perm: "investments.statement", noLocation: true,
    description: "One investor: locking, money into deals, money back and profit, and each of their deals",
    defaultRange: "all", ranges: ["month", "this_month", "quarter", "fy", "all"],
    views: [
      { value: "entries", label: "Statement", hint: "every movement of their investment money" },
      { value: "deals", label: "Their deals", hint: "each deal they are in", undated: true },
    ],
    params: investorOptions,
    run: runStatement,
  },
];
