"use server";
import { revalidatePath } from "next/cache";
import { getDb } from "@/lib/db/client";
import { action } from "@/lib/actions";
import { requirePermission } from "@/lib/auth/session";
import { PAGE_SIZE } from "@/lib/list-params";
import * as P from "@/lib/services/price-update";

/** Inventory › Price update (modules/pricing.md §Price update). Every action needs product.edit_prices. */

/** Next page of the grid (filters bound on the server page). */
export async function priceRowsPage(q: P.PriceListQuery, page: number) {
  const s = await requirePermission("product.edit_prices"); const db = await getDb();
  const r = await P.listPriceRows(db as never, s, { ...q, page, pageSize: PAGE_SIZE }); return { rows: r.rows, total: r.total };
}

/** The grid's floating Save: every edited row in one transaction. */
export const savePriceChangesAction = action({
  schema: P.priceChangesSchema, permission: "product.edit_prices",
  run: async (input, session) => {
    const db = await getDb();
    const r = await db.transaction((t) => P.applyPriceChanges(t as never, session, input.changes, "grid"));
    revalidatePath("/products"); revalidatePath("/inventory/prices");
    return r;
  },
});

/** "Update prices with Excel", step 1: the current prices of the listed items as rows for the file. */
export const exportPricesAction = action({
  schema: P.priceQuerySchema, permission: "product.edit_prices",
  run: async (q, session) => { const db = await getDb(); return P.priceExportRows(db as never, session, q); },
});

export const previewPriceFileAction = action({
  schema: P.priceFileSchema, permission: "product.edit_prices",
  run: async (input, session) => { const db = await getDb(); return P.previewPriceFile(db as never, session, input.table); },
});

export const applyPriceFileAction = action({
  schema: P.priceFileSchema, permission: "product.edit_prices",
  run: async (input, session) => {
    const db = await getDb();
    const r = await db.transaction((t) => P.applyPriceFile(t as never, session, input.table));
    revalidatePath("/products"); revalidatePath("/inventory/prices");
    return r;
  },
});
