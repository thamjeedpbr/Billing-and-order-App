import "server-only";
import Decimal from "decimal.js";
import { sql } from "drizzle-orm";
import { can, type Session } from "@/lib/auth/session";
import { getDb } from "@/lib/db/client";
import type { Column, Kpi, ParamDef, ReportDef, ReportFilters, ReportPdfData, ReportResult, Row } from "@/lib/reports/types";
import { fmt } from "@/components/documents/money";
import { dealFigures, dealItemWords, ENTRY_LABEL, investorFigures, investorItems, investorStatement, portalSummary, productFigures, type ItemLine } from "@/lib/services/investment-reports";
import { publicShop } from "@/lib/services/public-docs";
import { businessCountry } from "@/lib/countries";
import { showPhone } from "@/lib/phone-core";
import { taxWords } from "@/lib/tax-system";

/**
 * modules/investments.md Phase 4 — the investment reports on the shared report screen (print, CSV and the AI assistant
 * come with it). `investments.reports` opens the deals / products / investors / shop's earnings tabs;
 * `investments.statement` opens one investor's statement. Profit figures (sales, cost, profit and the split) show only
 * with `investments.profit.view`; without it the columns are left out and the earnings tab says so.
 */

const c = (key: string, label: string, kind?: Column["kind"], extra: Partial<Column> = {}): Column => ({ key, label, kind, ...extra });
/** Columns that tell profit — dropped for a user without investments.profit.view. */
const PROFIT_KEYS = new Set(["sales", "cost", "profit", "toInvestors", "owner", "profitPaid", "profitSoFar", "theirProfit", "stakeProfit", "theirShare"]);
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

/** A contact's phone as people write it, in the business's own country format (never assume +91). */
const phoneOf = (session: Session, mobile: string | null) => (mobile && !/^0+$/.test(mobile) ? showPhone(mobile, businessCountry(session.business)) : null);

async function investorOptions(session: Session): Promise<ParamDef[]> {
  const db = await getDb();
  const rows = await db.execute<{ id: number; name: string; mobile: string | null; status: string }>(sql`select i.id, c.display_name as name, c.mobile, i.status from investors i join contacts c on c.id = i.contact_id where i.business_id = ${session.business!.id} order by lower(c.display_name)`);
  const with_ = new Map((await investorFigures(db, session)).map((x) => [Number(x.id), x.wallet]));
  // a type-to-search box: by name or any part of the phone number
  return [{ key: "investor", label: "Investor", any: "Search investor by name or phone", search: true,
    options: rows.map((r) => ({ value: String(r.id), label: r.name, aside: with_.has(Number(r.id)) ? `${money(session, with_.get(Number(r.id))!)} with us` : undefined, hint: [phoneOf(session, r.mobile), r.status === "paused" ? "paused" : null].filter(Boolean).join(" · ") })) }];
}

/** One heading per deal on the Items tab and the PDF: the deal, its purchase, when, their money and stake, where it stands. */
function dealHeading(session: Session, l: ItemLine, tz: string, money: (v: string) => string) {
  const day = new Intl.DateTimeFormat("en-GB", { timeZone: tz, day: "2-digit", month: "2-digit", year: "numeric" }).format(new Date(l.createdAt));
  return [l.dealNo, l.purchaseNo, l.supplier, day, `their ${money(l.amount)} = ${Number(l.stake)}%${seeProfit(session) ? ` at ${l.sharePct}% of profit` : ""}`, STATUS[l.status] ?? l.status].filter(Boolean).join(" · ");
}

async function itemRows(session: Session, id: number, f: ReportFilters) {
  const db = await getDb();
  return investorItems(db, session, id, { from: f.from || undefined, to: f.to || undefined, tz: f.tz });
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
  if (f.view === "items") {
    const items = await itemRows(session, id, f);
    const m = (v: string) => money(session, v);
    return {
      kpis,
      columns: only(session, [c("deal", "Deal", "text", { group: true, band: true }), c("name", "Item"), c("qtyIn", "Bought", "qty"), c("unit", "Unit"), c("rate", "Rate", "money", { noTotal: true }), c("cost", "Item cost", "money"), c("theirMoney", "Their money", "money"),
        c("unitsSold", "Sold", "qty"), c("unitsLeft", "Left", "qty"), c("sales", "Sales (before tax)", "money"), c("profit", "Profit", "money"), c("theirShare", "Their share", "money")]),
      rows: items.map((l): Row => ({ deal: dealHeading(session, l, f.tz, m), name: l.name, qtyIn: l.qtyIn, unit: l.unit, rate: l.rate, cost: l.cost, theirMoney: l.theirMoney, unitsSold: l.unitsSold, unitsLeft: l.unitsLeft, sales: l.sales, profit: l.profit, theirShare: l.theirShare })),
      note: "Each item they put money into, deal by deal (deals made in these dates). Their money on an item = the deal's money spread over its items by cost; their share = the item's profit × stake × their %. A settled deal counts what sold up to settlement.",
    };
  }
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
  const { opening, lines, words } = await statementLines(session, id, f);
  return {
    kpis,
    columns: [c("at", "When", "datetime"), c("what", "What"), c("dealNo", "Deal", "mono"), c("items", "Items"), c("purchaseNo", "Purchase"), c("amount", "Amount", "money", { noTotal: true }), c("lockedAfter", "Locked after", "money", { noTotal: true }), c("inDealsAfter", "In deals after", "money", { noTotal: true }), c("note", "Note")],
    rows: [
      ...(f.from ? [{ at: null, what: "Opening", dealNo: null, items: null, purchaseNo: null, amount: null, lockedAfter: opening.locked, inDealsAfter: opening.inDeals, note: null } as Row] : []),
      ...lines.map((l): Row => ({ at: l.at, what: ENTRY_LABEL[l.kind] ?? l.kind, dealNo: l.dealNo, items: itemsOf(l, words), purchaseNo: l.purchaseNo, amount: l.amount, lockedAfter: l.lockedAfter, inDealsAfter: l.inDealsAfter, note: l.note })),
    ],
    totals: null,
    note: "Locking, money put into deals, money back and profit. Funds added and withdrawals are on the contact's statement and wallet.",
  };
}

/** The statement's lines (profit lines only with the profit key) and each deal's items in words. */
async function statementLines(session: Session, id: number, f: ReportFilters) {
  const db = await getDb();
  const st = await investorStatement(db, session, id, { from: f.from || undefined, to: f.to || undefined, tz: f.tz });
  const lines = seeProfit(session) ? st.lines : st.lines.filter((l) => l.kind !== "profit");
  const words = await dealItemWords(db, session.business!.id, [...new Set(lines.flatMap((l) => (l.dealId ? [l.dealId] : [])))]);
  return { opening: st.opening, lines, words };
}
/** Money into a deal names the items with their rate; money back and profit name the items; a pay-out none. */
const itemsOf = (l: { kind: string; dealId: number | null }, words: Map<number, { withRate: string; plain: string }>) =>
  !l.dealId || l.kind === "payout" ? null : l.kind === "invest" ? words.get(l.dealId)?.withRate ?? null : words.get(l.dealId)?.plain ?? null;

const pdfNum = (v: string | number | null | undefined) => Number(v ?? 0).toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const pdfQty = (v: string | number | null | undefined) => String(Number(Number(v ?? 0).toFixed(3)));
const pdfDay = (iso: string, tz: string) => new Intl.DateTimeFormat("en-GB", { timeZone: tz, day: "2-digit", month: "2-digit", year: "numeric" }).format(new Date(iso));

/** Download PDF (docs/mockups/investment-statement.html §3): the investor, the period, four figures, items by deal, every movement. */
async function statementPdf(session: Session, f: ReportFilters): Promise<ReportPdfData | { error: string }> {
  const id = Number(f.params.investor);
  if (!id) return { error: "Pick an investor first." };
  const db = await getDb(); const b = session.business!;
  const profit = seeProfit(session);
  const [inv] = await investorFigures(db, session).then((all) => all.filter((x) => x.id === id));
  if (!inv) return { error: "Investor not found." };
  const [who] = await db.execute<{ mobile: string | null; contact_id: number }>(sql`select c.mobile, c.id as contact_id from investors i join contacts c on c.id = i.contact_id where i.id = ${id} and i.business_id = ${b.id}`);
  const [items, st, shop] = await Promise.all([itemRows(session, id, f), statementLines(session, id, f), publicShop(b.id, { contactId: Number(who?.contact_id) || null })]);
  const plain = (v: string) => pdfNum(v);
  const itemCols = [{ label: "Item", w: 44 }, { label: "Bought", w: 15, right: true }, { label: "Rate", w: 17, right: true }, { label: "Their money", w: 22, right: true }, { label: "Sold", w: 13, right: true }, { label: "Left", w: 13, right: true },
    ...(profit ? [{ label: "Sales", w: 22, right: true }, { label: "Profit", w: 20, right: true }, { label: "Their share", w: 20, right: true }] : [])];
  const itemRowsPdf: ReportPdfData["sections"][number]["rows"] = [];
  let last = 0;
  const tot = { qty: new Decimal(0), money: new Decimal(0), sold: new Decimal(0), left: new Decimal(0), sales: new Decimal(0), profit: new Decimal(0), share: new Decimal(0) };
  for (const l of items) {
    if (l.dealId !== last) { itemRowsPdf.push({ cells: [dealHeading(session, l, f.tz, plain)], band: true }); last = l.dealId; }
    itemRowsPdf.push({ cells: [`${l.name}${l.unit ? ` (${l.unit})` : ""}`, pdfQty(l.qtyIn), pdfNum(l.rate), pdfNum(l.theirMoney), pdfQty(l.unitsSold), l.status === "open" ? pdfQty(l.unitsLeft) : "-", ...(profit ? [pdfNum(l.sales), pdfNum(l.profit), pdfNum(l.theirShare)] : [])] });
    tot.qty = tot.qty.plus(l.qtyIn); tot.money = tot.money.plus(l.theirMoney); tot.sold = tot.sold.plus(l.unitsSold); tot.left = tot.left.plus(l.unitsLeft); tot.sales = tot.sales.plus(l.sales); tot.profit = tot.profit.plus(l.profit); tot.share = tot.share.plus(l.theirShare);
  }
  if (items.length) itemRowsPdf.push({ cells: ["Total", pdfQty(tot.qty.toString()), "", pdfNum(tot.money.toString()), pdfQty(tot.sold.toString()), pdfQty(tot.left.toString()), ...(profit ? [pdfNum(tot.sales.toString()), pdfNum(tot.profit.toString()), pdfNum(tot.share.toString())] : [])], bold: true });
  const moveRows: ReportPdfData["sections"][number]["rows"] = [
    ...(f.from ? [{ cells: ["", "Opening", "", "", "", pdfNum(st.opening.locked), pdfNum(st.opening.inDeals)] }] : []),
    ...st.lines.map((l) => ({ cells: [pdfDay(l.at, f.tz), ENTRY_LABEL[l.kind] ?? l.kind, l.dealNo ?? "", itemsOf(l, st.words) ?? l.note ?? "", pdfNum(l.amount), pdfNum(l.lockedAfter), pdfNum(l.inDealsAfter)] })),
  ];
  const period = f.from || f.to ? `From : ${f.from ? pdfDay(`${f.from}T12:00:00Z`, "UTC") : "start"}   To : ${f.to ? pdfDay(`${f.to}T12:00:00Z`, "UTC") : "today"}` : "All time";
  return {
    filename: `investment-statement-${inv.name.replace(/[^a-z0-9]+/gi, "-").toLowerCase()}${f.from ? `-${f.from}` : ""}${f.to ? `-to-${f.to}` : ""}`,
    business: { name: b.name, address: shop?.address ?? null, taxLabel: b.taxLabel1 || taxWords(b).number, taxNumber: b.taxNumber1 ?? null },
    title: `Investment Statement   ${inv.name.toUpperCase()}`, who: [inv.name, phoneOf(session, who?.mobile ?? null)].filter(Boolean).join(" · "), period,
    figures: [{ label: "Money with us", value: pdfNum(inv.wallet) }, { label: "Locked", value: pdfNum(inv.locked) }, { label: "In deals", value: pdfNum(inv.invested) },
      profit ? { label: "Their profit", value: pdfNum(new Decimal(inv.profitPaid).plus(inv.profitSoFar).toString()) } : { label: "Free to spend", value: pdfNum(inv.free) }],
    sections: [
      { heading: "Items by deal", columns: itemCols, rows: itemRowsPdf, empty: "No deals made in these dates." },
      { heading: "Movements", columns: [{ label: "Date", w: 19 }, { label: "What", w: 25 }, { label: "Deal", w: 22 }, { label: "Items / note", w: 52 }, { label: "Amount", w: 22, right: true }, { label: "Locked", w: 22, right: true }, { label: "In deals", w: 22, right: true }],
        rows: moveRows, empty: "Nothing in these dates." },
    ],
    foot: `Amounts in ${b.currencyCode ?? "INR"}. Their share = the item's profit x stake x their %; a settled deal counts what sold up to settlement.`,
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
      { value: "items", label: "Items", hint: "each item in their deals, deal by deal" },
      { value: "deals", label: "Their deals", hint: "each deal they are in", undated: true },
    ],
    params: investorOptions,
    run: runStatement,
    pdf: statementPdf,
  },
];
