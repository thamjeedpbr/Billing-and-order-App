"use server";
import { listProductions } from "./manufacturing";
import { requireSession, requirePermission } from "@/lib/auth/session";
import { PAGE_SIZE } from "@/lib/list-params";
import { listPurchases } from "./purchases";
import { listContacts } from "./contacts";
import { listProducts } from "./products";
import { listExpenses } from "./expenses";
import { stockReport, listStockDocs } from "./inventory";
import { listUsers } from "./users";
import { listSales } from "./sales";

/** One page of rows for the infinite-scroll grids. Filters are bound on the server page; the client only asks for `page`. */
export async function purchasesPage(q: Parameters<typeof listPurchases>[1], page: number) {
  const s = await requirePermission("purchase.view_all"); const r = await listPurchases(s, { ...q, page, pageSize: PAGE_SIZE }); return { rows: r.rows, total: r.total };
}
export async function contactsPage(q: Parameters<typeof listContacts>[1], page: number) {
  // no kind = both lists at once: that needs both permissions
  const kind = q.kind === "supplier" || q.kind === "customer" ? q.kind : undefined;
  const s = await requirePermission(kind === "supplier" ? "contact.supplier.view_all" : "contact.customer.view_all");
  if (!kind) await requirePermission("contact.supplier.view_all");
  const r = await listContacts(s, { ...q, kind, page, pageSize: PAGE_SIZE }); return { rows: r.rows, total: r.total };
}
export async function productsPage(q: Parameters<typeof listProducts>[1], page: number) {
  const s = await requirePermission("product.view"); const r = await listProducts(s, { ...q, page, pageSize: PAGE_SIZE }); return { rows: r.rows, total: r.total };
}
export async function expensesPage(q: Parameters<typeof listExpenses>[1], page: number) {
  const s = await requirePermission("expense.view_own"); const r = await listExpenses(s, { ...q, page }); return { rows: r.rows, total: r.total };
}
export async function stockPage(q: Parameters<typeof stockReport>[1], page: number) {
  const s = await requirePermission("stock.view"); const r = await stockReport(s, { ...q, page, pageSize: PAGE_SIZE }); return { rows: r.rows, total: r.total };
}
export async function stockDocsPage(type: "stock_adjustment" | "stock_transfer", q: Parameters<typeof listStockDocs>[2], page: number) {
  const s = await requirePermission(type === "stock_transfer" ? "stock.transfer.view" : "stock.adjust.view"); const r = await listStockDocs(s, type, { ...q, page }); return { rows: r.rows, total: r.total };
}
export async function usersPage(q: Parameters<typeof listUsers>[1], page: number) {
  const s = await requirePermission("user.view"); const r = await listUsers(s, { ...q, page, pageSize: PAGE_SIZE }); return { rows: r.rows, total: r.total };
}
export async function salesPage(q: Parameters<typeof listSales>[1], page: number) {
  const s = await requirePermission("sale.view_own"); const r = await listSales(s, { ...q, page, pageSize: PAGE_SIZE }); return { rows: r.rows, total: r.total };
}
export async function productionsPage(q: Parameters<typeof listProductions>[1], page: number) {
  const s = await requirePermission("manufacturing.production.view_all"); const r = await listProductions(s, { ...q, page, pageSize: PAGE_SIZE }); return { rows: r.rows, total: r.total };
}
