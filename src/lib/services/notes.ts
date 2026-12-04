"use server";
import { revalidatePath } from "next/cache";
import { getDb } from "@/lib/db/client";
import { action } from "@/lib/actions";
import { createDebitNoteTx, createPriceCreditTx, debitNoteSchema, priceCreditSchema } from "./notes-post";

/** docs/36 Phase B — "Lower the price" (credit note, price only) and "Charge more" (debit note) on a final bill. */
export const priceCreditAction = action({
  schema: priceCreditSchema,
  permission: "sale.return.create",
  run: async (input, session) => {
    const db = await getDb();
    const r = await db.transaction((tx) => createPriceCreditTx(tx, session, input));
    revalidatePath(`/sales/${input.saleId}`); revalidatePath("/sales"); revalidatePath("/sales/returns");
    return r;
  },
});

export const debitNoteAction = action({
  schema: debitNoteSchema,
  permission: "sale.edit_price",
  run: async (input, session) => {
    const db = await getDb();
    const r = await db.transaction((tx) => createDebitNoteTx(tx, session, input));
    revalidatePath(`/sales/${input.saleId}`); revalidatePath("/sales");
    return r;
  },
});
