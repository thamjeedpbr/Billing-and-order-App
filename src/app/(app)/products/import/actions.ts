"use server";
import { revalidatePath } from "next/cache";
import { getDb } from "@/lib/db/client";
import { action } from "@/lib/actions";
import * as I from "@/lib/services/product-import";

/** Product CSV import (modules/products.md §Import): preview (read-only) and import (one transaction). */
export const previewProductImportAction = action({
  schema: I.importRowsSchema, permission: "product.import",
  run: async (input, session) => { const db = await getDb(); return I.previewProductImport(db as never, session, input.rows, input.options); },
});

export const importProductsAction = action({
  schema: I.importRowsSchema, permission: "product.import",
  run: async (input, session) => {
    const db = await getDb();
    const r = await db.transaction((t) => I.importProducts(t, session, input.rows, input.options));
    revalidatePath("/products"); if (r.openingDoc || r.stockAdded) revalidatePath("/inventory", "layout");
    return r;
  },
});
