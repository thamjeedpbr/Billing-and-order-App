"use server";
import { listProductions } from "./manufacturing";
import { listPlans } from "./planning";
import { requirePermission, requireSession, can, ForbiddenError } from "@/lib/auth/session";
import { listCommissionEntries } from "./commissions";
import { PAGE_SIZE } from "@/lib/list-params";
import { listPurchases, listPurchaseLines } from "./purchases";
import { listContacts } from "./contacts";
import { listProducts } from "./products";
import { listExpenses } from "./expenses";
import { stockReport, listStockDocs, stockHistory, batchReport } from "./inventory";
import { listSalesOrders } from "./sales-orders";
import { listTrips } from "./trips";
import { listGuests } from "./push";
import { listOffers } from "./offers";
import { registerHistory } from "./register";
import { listUsers } from "./users";
import { listSales, listSaleLines } from "./sales";
import { listReturns, type ReturnKind } from "./returns";

/** One page of rows for the infinite-scroll grids. Filters are bound on the server page; the client only asks for `page`. */
export async function purchasesPage(q: Parameters<typeof listPurchases>[1], page: number) {
  const s = await requirePermission("purchase.view_all"); const r = await listPurchases(s, { ...q, noCount: page > 1, page, pageSize: PAGE_SIZE }); return { rows: r.rows, total: r.total };
}
export async function contactsPage(q: Parameters<typeof listContacts>[1], page: number) {
  // no kind = both lists at once: that needs both permissions
  const kind = q.kind === "supplier" || q.kind === "customer" ? q.kind : undefined;
  const s = await requirePermission(kind === "supplier" ? "contact.supplier.view_all" : "contact.customer.view_all");
  if (!kind) await requirePermission("contact.supplier.view_all");
  const r = await listContacts(s, { ...q, noCount: page > 1, kind, page, pageSize: PAGE_SIZE }); return { rows: r.rows, total: r.total };
}
export async function productsPage(q: Parameters<typeof listProducts>[1], page: number) {
  const s = await requirePermission("product.view"); const r = await listProducts(s, { ...q, noCount: page > 1, page, pageSize: PAGE_SIZE }); return { rows: r.rows, total: r.total };
}
export async function expensesPage(q: Parameters<typeof listExpenses>[1], page: number) {
  const s = await requirePermission("expense.view_own"); const r = await listExpenses(s, { ...q, page }); return { rows: r.rows, total: r.total };
}
export async function stockPage(q: Parameters<typeof stockReport>[1], page: number) {
  const s = await requirePermission("stock.view"); const r = await stockReport(s, { ...q, noCount: page > 1, page, pageSize: PAGE_SIZE }); return { rows: r.rows, total: r.total };
}
export async function stockDocsPage(type: "stock_adjustment" | "stock_transfer", q: Parameters<typeof listStockDocs>[2], page: number) {
  const s = await requirePermission(type === "stock_transfer" ? "stock.transfer.view" : "stock.adjust.view"); const r = await listStockDocs(s, type, { ...q, page }); return { rows: r.rows, total: r.total };
}
export async function usersPage(q: Parameters<typeof listUsers>[1], page: number) {
  const s = await requirePermission("user.view"); const r = await listUsers(s, { ...q, page, pageSize: PAGE_SIZE }); return { rows: r.rows, total: r.total };
}
export async function salesPage(q: Parameters<typeof listSales>[1], page: number) {
  const s = await requirePermission("sale.view_own"); const r = await listSales(s, { ...q, noCount: page > 1, page, pageSize: PAGE_SIZE }); return { rows: r.rows, total: r.total };
}
export async function saleLinesPage(q: Parameters<typeof listSaleLines>[1], page: number) {
  const s = await requirePermission("sale.view_own"); const r = await listSaleLines(s, { ...q, noCount: page > 1, page, pageSize: PAGE_SIZE }); return { rows: r.rows, total: r.total };
}
export async function purchaseLinesPage(q: Parameters<typeof listPurchaseLines>[1], page: number) {
  const s = await requirePermission("purchase.view_all"); const r = await listPurchaseLines(s, { ...q, page, pageSize: PAGE_SIZE }); return { rows: r.rows, total: r.total };
}
export async function plansPage(q: Parameters<typeof listPlans>[1], page: number) {
  const s = await requirePermission("mfg_planning.view"); const r = await listPlans(s, { ...q, page, pageSize: PAGE_SIZE }); return { rows: r.rows, total: r.total };
}
export async function productionsPage(q: Parameters<typeof listProductions>[1], page: number) {
  const s = await requirePermission("manufacturing.production.view_all"); const r = await listProductions(s, { ...q, page, pageSize: PAGE_SIZE }); return { rows: r.rows, total: r.total };
}
export async function salesOrdersPage(q: Parameters<typeof listSalesOrders>[1], page: number) {
  const s = await requirePermission("sales_order.view_all"); const r = await listSalesOrders(s, { ...q, page, pageSize: PAGE_SIZE }); return { rows: r.rows, total: r.total };
}
export async function tripsPage(q: Parameters<typeof listTrips>[1], page: number) {
  const s = await requirePermission("lanes.view"); const r = await listTrips(s, { ...q, page, pageSize: PAGE_SIZE }); return { rows: r.rows, total: r.total };
}
export async function guestsPage(q: { q?: string; messages?: string }, page: number) {
  const s = await requirePermission("qr_menu.guests"); const r = await listGuests(s, { ...q, page, pageSize: PAGE_SIZE }); return { rows: r.rows, total: r.total };
}
export async function offersPage(page: number) {
  const s = await requirePermission("qr_menu.offers"); const r = await listOffers(s, { page, pageSize: PAGE_SIZE }); return { rows: r.rows, total: r.total };
}
export async function stockHistoryPage(q: Parameters<typeof stockHistory>[1], page: number) {
  const s = await requirePermission("stock.history"); const r = await stockHistory(s, { ...q, page, pageSize: PAGE_SIZE }); return { rows: r.rows, total: r.total };
}
export async function batchesPage(q: Parameters<typeof batchReport>[1], page: number) {
  const s = await requirePermission("stock.batches.view"); const r = await batchReport(s, { ...q, page, pageSize: PAGE_SIZE }); return { rows: r.rows, total: r.total };
}
export async function registerHistoryPage(page: number) {
  const s = await requirePermission("cash_register.view_own"); const r = await registerHistory(s, { page, pageSize: PAGE_SIZE }); return { rows: r.rows, total: r.total };
}
export async function returnsPage(type: ReturnKind, q: Parameters<typeof listReturns>[2], page: number) {
  // `type` arrives from the browser like any action argument: only the two return lists, never another document type.
  if (type !== "sale_return" && type !== "purchase_return") throw new Error("Unknown list");
  const s = await requirePermission(type === "sale_return" ? "sale.return.view" : "purchase.return.view"); const r = await listReturns(s, type, { ...q, page, pageSize: PAGE_SIZE }); return { rows: r.rows, total: r.total };
}
export async function commissionEntriesPage(q: { from?: string; to?: string; userId?: number | null }, page: number) {
  const s = await requireSession();
  if (!can(s, "commissions.view_own") && !can(s, "commissions.view_all")) throw new ForbiddenError("commissions.view_own");
  const r = await listCommissionEntries(s, { ...q, page, pageSize: PAGE_SIZE }); return { rows: r.rows, total: r.total };
}

/** Ledger statement entries, a page at a time (/accounts/ledger): the running balance carries over from earlier pages. */
const LEDGER_PAGE = 100; // not exported: a "use server" file exports async functions only
export async function ledgerLinesPage(key: string, range: { from: string | null; to: string | null }, page: number) {
  const s = await requirePermission("account.view");
  const { seesAllBranches } = await import("@/lib/auth/locations");
  if (!seesAllBranches(s)) throw new ForbiddenError("report.view_all_locations");
  const { ledgerStatement } = await import("./gl");
  const ok = (d: string | null) => (d && /^\d{4}-\d{2}-\d{2}$/.test(d) ? d : null);
  const r = await ledgerStatement(s, String(key), { from: ok(range.from), to: ok(range.to) }, { page, size: LEDGER_PAGE });
  return { rows: r.lines, total: r.total };
}

/** Rental items & rates, a page at a time (search and the For rent / All products tab are bound on the page). */
export async function rentalItemsPage(q: { q?: string; all?: boolean }, page: number) {
  const s = await requirePermission("rental.rates.manage");
  const { rentalItems } = await import("./rental-queries");
  return rentalItems(s, { q: q.q, all: !!q.all, page, pageSize: PAGE_SIZE });
}

/** /payments/accounts/[id]: the account's statement, newest first, a page at a time (balances as of each entry). */
export async function accountStatementPage(id: number, range: { from?: string; to?: string }, page: number) {
  const s = await requirePermission("account.view");
  const { paymentAccountStatement } = await import("./account-statement");
  const st = await paymentAccountStatement(s, id, { from: range.from, to: range.to, page: { page, size: PAGE_SIZE, newest: true } });
  return { rows: [...st.rows].reverse(), total: st.total };
}

/**
 * The contact page's statement: one page (100, from the latest entry back; `items` adds each bill's lines) or, for
 * the CSV export, `"all"` of the period. The contact must be this business's, and the user must see that side.
 */
export async function contactStatementPage(contactId: number, side: "customer" | "supplier", range: { from?: string; to?: string; items?: boolean }, page: number | "all") {
  const s = await requirePermission("contact.view_ledger");
  const perm = side === "supplier" ? "contact.supplier.view_all" : "contact.customer.view_all";
  if (!can(s, perm)) throw new ForbiddenError(perm);
  const [{ getDb }, { contactLedger }, schema, { and, eq }] = await Promise.all([import("@/lib/db/client"), import("./ledger"), import("@/lib/db/schema"), import("drizzle-orm")]);
  const db = await getDb();
  const [c] = await db.select({ id: schema.contacts.id }).from(schema.contacts).where(and(eq(schema.contacts.id, contactId), eq(schema.contacts.businessId, s.business!.id)));
  if (!c) return { rows: [], total: 0 };
  const l = await contactLedger(db, c.id, side, { from: range.from || undefined, to: range.to || undefined, items: !!range.items, page: page === "all" ? undefined : { page, size: 100 } });
  return { rows: l.rows, total: l.total };
}

/** The contact statement's whole period, for its CSV export. */
export async function contactStatementRows(contactId: number, side: "customer" | "supplier", range: { from?: string; to?: string; items?: boolean }) {
  return (await contactStatementPage(contactId, side, range, "all")).rows;
}
