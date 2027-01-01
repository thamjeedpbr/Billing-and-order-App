"use server";
import { revalidatePath } from "next/cache";
import { action } from "@/lib/actions";
import { getDb } from "@/lib/db/client";
import type { Session } from "@/lib/auth/session";
import { correctPaymentSchema, correctPaymentTx, type CorrectPaymentInput } from "./payment-correct";

async function save(input: CorrectPaymentInput, session: Session, type: "sale" | "purchase") {
  const db = await getDb();
  const r = await db.transaction((tx) => correctPaymentTx(tx, session, input, type));
  revalidatePath(type === "sale" ? "/sales" : "/purchases", "layout"); revalidatePath("/repairs", "layout"); revalidatePath("/contacts", "layout"); revalidatePath("/accounts", "layout");
  return r;
}
/** Fix payment on a sale or a repair bill (payment-correct.ts). */
export const correctSalePayment = action({ schema: correctPaymentSchema, permission: "payment.update", run: (i, session) => save(i, session, "sale") });
/** Fix payment on a purchase: also needs the right to pay suppliers (checked in the service). */
export const correctPurchasePayment = action({ schema: correctPaymentSchema, permission: "purchase.edit_payment", run: (i, session) => save(i, session, "purchase") });
