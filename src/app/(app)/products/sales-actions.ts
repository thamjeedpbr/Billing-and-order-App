"use server";
import { z } from "zod";
import { action } from "@/lib/actions";
import { productSalesStats } from "@/lib/services/product-sales";

const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
/** Product page › Sales panel: one product's sales in a period (services/product-sales.ts). */
export const productSalesAction = action({
  schema: z.object({ productId: z.coerce.number().int().positive(), from: day, to: day }), permission: "report.sales_items",
  run: async (input, session) => productSalesStats(session, input.productId, input),
});
