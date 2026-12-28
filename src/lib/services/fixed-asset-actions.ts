"use server";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { action } from "@/lib/actions";
import { getDb } from "@/lib/db/client";
import { assetSchema, removeAssetTx, saveAssetTx } from "./fixed-assets";

/** Accounts › Fixed assets (modules/accounting.md §Fixed assets). */
export const saveAsset = action({
  schema: assetSchema, permission: "account.chart.manage",
  run: async (input, session) => {
    const db = await getDb();
    const res = await db.transaction((tx) => saveAssetTx(tx, session, input));
    revalidatePath("/accounts", "layout");
    return res;
  },
});

export const removeAsset = action({
  schema: z.object({ id: z.coerce.number().int() }), permission: "account.chart.manage",
  run: async ({ id }, session) => {
    const db = await getDb();
    const res = await db.transaction((tx) => removeAssetTx(tx, session, id));
    revalidatePath("/accounts", "layout");
    return res;
  },
});
