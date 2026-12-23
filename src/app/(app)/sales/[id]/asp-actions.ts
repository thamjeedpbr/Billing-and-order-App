"use server";
import { revalidatePath } from "next/cache";
import { and, eq } from "drizzle-orm";
import { z } from "zod";
import { getDb } from "@/lib/db/client";
import * as s from "@/lib/db/schema";
import { action, AppError } from "@/lib/actions";
import { getSale } from "@/lib/services/sales";
import { aspOn, aspRefresh, queueAspTx } from "@/lib/services/asp";
import { pintAeOf } from "@/lib/services/pint-ae";
import type { Tx } from "@/lib/services/stock";

/** Sale page › UAE e-invoice: send a bill (or its credit note) to the ASP now, or ask the ASP where it is. */
const id = z.object({ id: z.coerce.number().int().positive() });

async function saleOf(session: Parameters<typeof getSale>[0], documentId: number) {
  const db = await getDb();
  const [d] = await db.select({ type: s.documents.type, parentId: s.documents.parentId }).from(s.documents).where(and(eq(s.documents.id, documentId), eq(s.documents.businessId, session.business!.id))).limit(1);
  const saleId = d?.type === "sale" ? documentId : d?.type === "sale_return" ? d.parentId : null;
  if (!saleId || !(await getSale(session, saleId))) throw new AppError("Bill not found");
  return saleId;
}

export const aspSendNowAction = action({
  schema: id, permission: "sale.einvoice",
  run: async ({ id }, session) => {
    if (!(await aspOn(session.business))) throw new AppError("Set up your ASP first (Settings › UAE VAT & e-invoicing).");
    const saleId = await saleOf(session, id);
    // someone is waiting for the answer: say what is missing now, not after the job has run
    const doc = await pintAeOf(session, id);
    if (doc?.problems.length) throw new AppError(`Not sent. Fix first: ${doc.problems.join(" · ")}`);
    const db = await getDb();
    const queued = await db.transaction((tx) => queueAspTx(tx as Tx, session.business, id, { force: true }));
    if (!queued) throw new AppError("This bill isn't a UAE e-invoice (the customer must be a business), or it was already delivered.");
    revalidatePath(`/sales/${saleId}`);
    return { ok: true };
  },
});

export const aspCheckAction = action({
  schema: id, permission: "sale.einvoice",
  run: async ({ id }, session) => {
    const saleId = await saleOf(session, id);
    const m = await aspRefresh(session.business!.id, id);
    revalidatePath(`/sales/${saleId}`);
    return m;
  },
});
