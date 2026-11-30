import "server-only";
import type { Session } from "@/lib/auth/session";
import type { Column, ReportResult, Row } from "@/lib/reports/types";
import type { Tx } from "./stock";
import { boughtSold, byBrand, marginSchemeSales, phonesReport, profitPerDevice, REPORT_STATUSES, usedDues, usedStock, type ReportStatus } from "./used-devices-reports";

/**
 * The used-phone reports as plain tables (lib/reports `ReportResult`), so the CSV export and the print page render
 * them the way every other report is exported (`toCsv`, `ReportTable`). One function per screen view; money the user
 * may not see stays blank, exactly as on screen.
 */
export const USED_REPORT_VIEWS = { phones: "All phones", dues: "Seller / buyer dues", stock: "Used stock", profit: "Profit per device", period: "Bought / sold", brand: "By brand / model", margin: "Margin-scheme sales" } as const;
export type UsedReportView = keyof typeof USED_REPORT_VIEWS;
/** views that don't use the dates: they show things as they are now */
export const UNDATED_VIEWS: UsedReportView[] = ["stock", "dues"];
export type UsedReportFilter = { from: string | null; to: string | null; q: string; status: ReportStatus | null; /** phones to list (the CSV asks for more than the screen) */ cap?: number };

const phone = (r: { brand: string | null; model: string | null; storage: string | null }) => [r.brand, r.model, r.storage].filter(Boolean).join(" ") || "—";
const statusWord = (st: string) => ({ in_stock: "In stock", in_repair: "In repair", sold: "Sold", returned: "Returned to seller", void: "Cancelled", scrapped: "Written off", damaged: "Damaged", lost: "Lost", held: "Kept for a customer" } as Record<string, string>)[st] ?? st;
const c = (key: string, label: string, kind?: Column["kind"], extra: Partial<Column> = {}): Column => ({ key, label, kind, ...extra });

export async function usedReportTable(db: Tx, session: Session, view: UsedReportView, f: UsedReportFilter): Promise<ReportResult> {
  // dated views need a window: "all" becomes a very wide one
  const from = f.from ?? "2000-01-01", to = f.to ?? "2999-12-31";
  if (view === "phones") {
    const r = await phonesReport(db, session, { from: f.from, to: f.to, q: f.q, status: f.status, cap: f.cap });
    return {
      columns: [c("boughtAt", "Bought", "date"), c("docNo", "UD no."), c("phone", "Phone", "text", { href: "_href" }), c("imei", "IMEI", "mono"), c("grade", "Grade"), c("status", "Status"), c("seller", "Seller"), c("sellerMobile", "Seller mobile"),
        c("buyPrice", "Price paid", "money"), c("paidToSeller", "Paid to seller", "money"), c("sellerDue", "Seller due", "money"),
        c("soldAt", "Sold", "date"), c("saleDocNo", "Bill", "text", { href: "_saleHref" }), c("buyer", "Buyer"), c("buyerMobile", "Buyer mobile"), c("soldFor", "Sold for", "money"), c("collected", "Collected", "money"), c("buyerDue", "Buyer due", "money"), c("profit", "Profit", "money")],
      rows: r.rows.map((x): Row => ({ boughtAt: x.boughtAt, docNo: x.docNo, phone: phone(x), _href: `/used-devices/${x.serialId}`, _saleHref: x.saleDocId ? `/sales/${x.saleDocId}` : null, imei: x.imei, grade: x.grade, status: statusWord(x.status), seller: x.sellerName, sellerMobile: x.sellerMobile,
        buyPrice: x.buyPrice, paidToSeller: x.paidToSeller, sellerDue: x.sellerDue, soldAt: x.soldAt, saleDocNo: x.saleDocNo, buyer: x.buyerName, buyerMobile: x.buyerMobile, soldFor: x.soldFor, collected: x.collected, buyerDue: x.buyerDue, profit: x.profit })),
      totals: { buyPrice: r.totals.bought, paidToSeller: r.totals.paidToSellers, sellerDue: r.totals.sellerDue, soldFor: r.totals.sales, collected: r.totals.collectedFromBuyers, buyerDue: r.totals.buyerDue, profit: r.totals.profit },
      kpis: [{ label: "Phones bought", value: String(r.totals.count), kind: "int" }, ...(r.totals.paidToSellers != null ? [{ label: "Paid to sellers", value: r.totals.paidToSellers, tone: "amber" as const }] : []),
        { label: "Phones sold", value: String(r.totals.soldCount), kind: "int" }, { label: "Collected from buyers", value: r.totals.collectedFromBuyers, tone: "green" }],
      note: [f.status ? `Status: ${REPORT_STATUSES[f.status]}` : "", f.q ? `Search: “${f.q}”` : ""].filter(Boolean).join(" · ") || undefined, truncated: r.truncated, count: r.total,
    };
  }
  if (view === "dues") {
    const r = await usedDues(db, session, f.q);
    return {
      columns: [c("side", "Who"), c("date", "Date", "date"), c("docNo", "Number", "text", { href: "_href" }), c("name", "Name"), c("mobile", "Mobile"), c("phones", "Phone"), c("total", "Total", "money"), c("paid", "Paid", "money"), c("due", "Due", "money"), c("days", "Days", "int", { noTotal: true })],
      rows: [...r.sellers, ...r.buyers].map((x): Row => ({ side: x.kind === "seller" ? "We owe the seller" : "Buyer owes us", date: x.date, docNo: x.docNo, _href: x.kind === "seller" ? `/purchases/${x.docId}` : `/sales/${x.docId}`, name: x.name ?? (x.kind === "buyer" ? "Walk-in customer" : null), mobile: x.mobile, phones: x.phones, total: x.total, paid: x.paid, due: x.due, days: x.days })),
      totals: null,
      kpis: [...(r.totals.sellerDue != null ? [{ label: `Due to sellers (${r.totals.sellerCount})`, value: r.totals.sellerDue, tone: "amber" as const }] : []), { label: `Due from buyers (${r.totals.buyerCount})`, value: r.totals.buyerDue, tone: "red" }],
    };
  }
  if (view === "stock") {
    const r = await usedStock(db, session);
    return {
      columns: [c("phone", "Phone", "text", { href: "_href" }), c("imei", "IMEI", "mono"), c("grade", "Grade"), c("status", "Status"), c("days", "Days", "int", { noTotal: true }), c("cost", "Cost", "money"), c("asking", "Asking", "money"), c("expected", "Expected profit", "money"), c("shop", "Shop")],
      rows: r.rows.map((x): Row => ({ phone: phone(x), _href: `/used-devices/${x.serialId}`, imei: x.imei, grade: x.grade, status: statusWord(x.status) + (x.status === "in_stock" && !x.listed ? " (not listed)" : ""), days: x.days, cost: x.cost, asking: x.askingPrice, expected: x.expectedProfit, shop: x.location })),
      totals: { cost: r.totals.value, asking: r.totals.asking, expected: r.totals.expectedProfit },
    };
  }
  if (view === "profit") {
    const r = await profitPerDevice(db, session, from, to);
    return {
      columns: [c("soldAt", "Sold", "date"), c("phone", "Phone", "text", { href: "_href" }), c("imei", "IMEI", "mono"), c("bill", "Bill", "text", { href: "_saleHref" }), c("customer", "Customer"), c("buy", "Paid", "money"), c("refurbish", "Refurbish", "money"), c("soldInc", "Sold for", "money"), c("soldExc", "Before tax", "money"), c("profit", "Profit", "money"), c("margin", "Margin %", "pct"), c("days", "Days", "int", { noTotal: true })],
      rows: r.rows.map((x): Row => ({ soldAt: x.soldAt, phone: phone(x), _href: `/used-devices/${x.serialId}`, _saleHref: `/sales/${x.saleDocId}`, imei: x.imei, bill: x.saleDocNo, customer: x.customer, buy: x.buyPrice, refurbish: x.refurbish, soldInc: x.soldInc, soldExc: x.soldExc, profit: x.profit, margin: x.marginPct, days: x.days })),
    };
  }
  if (view === "period") {
    const r = await boughtSold(db, session, from, to);
    return {
      columns: [c("period", r.byDay ? "Day" : "Month", r.byDay ? "date" : "text"), c("bought", "Bought", "int"), c("paid", "Paid", "money"), c("sold", "Sold", "int"), c("sales", "Sales", "money"), c("profit", "Profit", "money")],
      rows: r.rows.map((x): Row => ({ period: r.byDay ? x.period : x.period.slice(0, 7), bought: x.boughtCount, paid: x.boughtValue, sold: x.soldCount, sales: x.soldValue, profit: x.profit })),
    };
  }
  if (view === "brand") {
    const rows = await byBrand(db, session, from, to);
    return {
      columns: [c("brand", "Brand"), c("model", "Model"), c("bought", "Bought", "int"), c("sold", "Sold", "int"), c("inStock", "In stock", "int"), c("avgBuy", "Avg paid", "money", { noTotal: true }), c("avgSell", "Avg sold for", "money", { noTotal: true }), c("avgProfit", "Avg profit", "money", { noTotal: true }), c("avgDays", "Avg days to sell", "int", { noTotal: true })],
      rows: rows.map((x): Row => ({ brand: x.brand, model: x.model, bought: x.bought, sold: x.sold, inStock: x.inStock, avgBuy: x.avgBuy, avgSell: x.avgSell, avgProfit: x.avgProfit, avgDays: x.avgDays })),
    };
  }
  const r = await marginSchemeSales(db, session, from, to);
  return {
    columns: [c("date", "Date", "date"), c("bill", "Bill", "text", { href: "_href" }), c("customer", "Customer"), c("phone", "Phone"), c("imei", "IMEI", "mono"), c("sale", "Sale value", "money"), c("purchase", "Purchase value", "money"), c("margin", "Margin", "money"), c("taxable", "Taxable", "money"), c("tax", "Tax", "money")],
    rows: r.rows.map((x): Row => ({ date: x.date, _href: `/sales/${x.docId}`, bill: `${x.docNo ?? `#${x.docId}`}${x.docType === "sale_return" ? " (credit note)" : ""}`, customer: x.customer, phone: x.model, imei: x.imei, sale: x.saleValue, purchase: x.purchaseValue, margin: x.margin, taxable: x.taxable, tax: x.tax })),
    totals: r.totals ? { sale: r.totals.saleValue, purchase: r.totals.purchaseValue, margin: r.totals.margin, taxable: r.totals.taxable, tax: r.totals.tax } : null,
  };
}
