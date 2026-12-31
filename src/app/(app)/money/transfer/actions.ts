"use server";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { action } from "@/lib/actions";
import { getDb } from "@/lib/db/client";
import { confirmTransferTx, takeBackTransferTx, transferSchema, transferTx } from "@/lib/services/transfers";

const fresh = () => { revalidatePath("/money", "layout"); revalidatePath("/payments", "layout"); revalidatePath("/accounts", "layout"); revalidatePath("/register"); };
const id = z.coerce.number().int().positive();

export const saveTransfer = action({
  schema: transferSchema, permission: "payment.create",
  run: async (input, session) => { const r = await (await getDb()).transaction((tx) => transferTx(tx, session, input)); fresh(); return r; },
});
export const confirmTransfer = action({
  schema: z.object({ id }), permission: "payment.create",
  run: async (input, session) => { const r = await (await getDb()).transaction((tx) => confirmTransferTx(tx, session, input.id)); fresh(); return r; },
});
export const takeBackTransfer = action({
  schema: z.object({ id, reason: z.string().trim().min(3, "Say why it is taken back").max(300) }), permission: "account.transfer",
  run: async (input, session) => { const r = await (await getDb()).transaction((tx) => takeBackTransferTx(tx, session, input.id, input.reason)); fresh(); return r; },
});
