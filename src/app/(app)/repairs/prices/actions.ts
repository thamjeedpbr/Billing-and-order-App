"use server";
import { revalidatePath } from "next/cache";
import { getDb } from "@/lib/db/client";
import { action } from "@/lib/actions";
import { requirePermission } from "@/lib/auth/session";
import { PAGE_SIZE } from "@/lib/list-params";
import * as P from "@/lib/services/repair-prices";
import type { Tx } from "@/lib/services/stock";

/**
 * Repairs › Repair prices (modules/repair.md §Repair prices). The action asks for the first permission; the service asks
 * for each kind of change it finds in the input (add, rename, remove, price, other price groups).
 */
async function tx<T>(fn: (t: Tx) => Promise<T>): Promise<T> { const db = await getDb(); return db.transaction((t) => fn(t)); }
const changed = () => { revalidatePath("/repairs/prices"); revalidatePath("/repairs/new"); };

/** Next page of the grid (filters bound on the server page). */
export async function repairPriceRowsPage(q: P.RepairPriceQuery, page: number) {
  const s = await requirePermission("repair.prices.open"); const db = await getDb();
  const r = await P.listRepairPrices(db as never, s, { ...q, page, pageSize: PAGE_SIZE }); return { rows: r.rows, total: r.total };
}
export const listedPricesAction = action({ schema: P.listedPricesSchema, permission: "repair.prices.change", run: async (i, s) => P.listedPrices((await getDb()) as never, s, i.query, i.key) });
export const saveRepairPricesAction = action({ schema: P.saveRepairPricesSchema, permission: "repair.prices.open", run: async (i, s) => { const r = await tx((t) => P.saveRepairPrices(t, s, i)); changed(); return r; } });
export const renameRepairBrandAction = action({ schema: P.renameBrandSchema, permission: "repair.models.rename", run: async (i, s) => { const r = await tx((t) => P.renameBrand(t, s, i)); changed(); return r; } });
export const removeRepairBrandAction = action({ schema: P.removeBrandSchema, permission: "repair.models.remove", run: async (i, s) => { const r = await tx((t) => P.removeBrand(t, s, i)); changed(); return r; } });
export const saveIssueAction = action({ schema: P.saveIssueSchema, permission: "repair.prices.open", run: async (i, s) => { const r = await tx((t) => P.saveIssue(t, s, i)); changed(); return r; } });
export const removeIssueAction = action({ schema: P.removeIssueSchema, permission: "repair.charge_types.manage", run: async (i, s) => { const r = await tx((t) => P.removeIssue(t, s, i)); changed(); return r; } });
/** By name, for the AI connector (lib/mcp/writes.ts). */
export const setRepairPricesAction = action({ schema: P.setPricesSchema, permission: "repair.prices.change", run: async (i, s) => { const r = await tx((t) => P.setPricesByName(t, s, i)); changed(); return r; } });
export const setRepairIssueAction = action({ schema: P.setIssueSchema, permission: "repair.prices.open", run: async (i, s) => { const r = await tx((t) => P.setIssueByName(t, s, i)); changed(); return r; } });

/** "+ Add new…" in the brand and model fields of a job. */
export const quickAddBrandAction = action({ schema: P.quickBrandSchema, permission: "repair.models.add", run: async (i, s) => { const r = await tx((t) => P.quickAddBrand(t, s, i)); changed(); return r; } });
export const quickAddModelAction = action({ schema: P.quickModelSchema, permission: "repair.models.add", run: async (i, s) => { const r = await tx((t) => P.quickAddModel(t, s, i)); changed(); return r; } });

// the online list is read before the transaction starts: a slow site must not hold database locks
export const deviceListBrandsAction = action({ schema: P.deviceKindSchema, permission: "repair.models.ready_list", run: async (i, s) => { const list = await P.deviceList(i.kind); return P.deviceListBrands((await getDb()) as never, s, i.kind, list); } });
export const addDeviceListAction = action({ schema: P.addDeviceListSchema, permission: "repair.models.ready_list", run: async (i, s) => { const list = await P.deviceList(i.kind); const r = await tx((t) => P.addDeviceList(t, s, i, list)); changed(); return r; } });

export const exportRepairPricesAction = action({ schema: P.repairPriceQuerySchema, permission: "repair.prices.download", run: async (q, s) => P.repairPriceExport((await getDb()) as never, s, q) });
export const previewRepairFileAction = action({ schema: P.repairFileSchema, permission: "repair.prices.upload", run: async (i, s) => P.previewRepairFile((await getDb()) as never, s, i.table, i.issues) });
export const applyRepairFileAction = action({ schema: P.repairFileSchema, permission: "repair.prices.upload", run: async (i, s) => { const r = await tx((t) => P.applyRepairFile(t, s, i.table, i.issues)); changed(); return r; } });
