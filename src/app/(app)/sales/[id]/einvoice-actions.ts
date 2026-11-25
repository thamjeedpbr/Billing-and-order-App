"use server";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { and, eq } from "drizzle-orm";
import * as s from "@/lib/db/schema";
import { getDb } from "@/lib/db/client";
import { action, AppError } from "@/lib/actions";
import type { Session } from "@/lib/auth/session";
import { getSale } from "@/lib/services/sales";
import { einvoiceBulkOf, einvoiceFileOf, ewbFileOf, markEwbCancelled, markIrnCancelled, saveEwb, saveIrn, saveTransport } from "@/lib/services/einvoice";

/** Sale page › E-invoice (India): portal files out, the IRN and e-way bill number back in (services/einvoice.ts). */
const id = z.object({ id: z.coerce.number().int().positive() });

/** A credit note is handled by whoever may see its bill. */
async function visible(session: Session, documentId: number) {
  const db = await getDb();
  const [d] = await db.select({ type: s.documents.type, parentId: s.documents.parentId }).from(s.documents).where(and(eq(s.documents.id, documentId), eq(s.documents.businessId, session.business!.id))).limit(1);
  const saleId = d?.type === "sale" ? documentId : d?.type === "sale_return" ? d.parentId : null;
  if (!saleId || !(await getSale(session, saleId))) throw new AppError("Bill not found");
  return saleId;
}
async function inTx<T>(session: Session, documentId: number, run: (tx: Parameters<Parameters<Awaited<ReturnType<typeof getDb>>["transaction"]>[0]>[0]) => Promise<T>) {
  const saleId = await visible(session, documentId);
  const db = await getDb();
  const out = await db.transaction(run);
  revalidatePath(`/sales/${saleId}`);
  return out;
}

export const einvoiceFileAction = action({ schema: id, permission: "sale.einvoice", run: async ({ id }, session) => inTx(session, id, (tx) => einvoiceFileOf(tx, session, id)) });

export const einvoiceBulkAction = action({
  schema: z.object({ days: z.coerce.number().int().min(1).max(180).default(30) }), permission: "sale.einvoice",
  run: async ({ days }, session) => { const db = await getDb(); return db.transaction((tx) => einvoiceBulkOf(tx, session, days)); },
});

export const saveIrnAction = action({
  schema: id.extend({ irn: z.string().max(80), ackNo: z.string().max(30), ackDate: z.string().max(40), signedQr: z.string().max(4000).default("") }),
  permission: "sale.einvoice",
  run: async ({ id, ...v }, session) => { await inTx(session, id, (tx) => saveIrn(tx, session, id, v)); return { ok: true }; },
});

export const cancelIrnAction = action({
  schema: id.extend({ reason: z.enum(["1", "2", "3", "4"]), remark: z.string().trim().max(100).default("") }),
  permission: "sale.einvoice",
  run: async ({ id, reason, remark }, session) => { await inTx(session, id, (tx) => markIrnCancelled(tx, session, id, reason, remark)); return { ok: true }; },
});

const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/).or(z.literal("")).default("");
export const saveTransportAction = action({
  schema: id.extend({
    mode: z.enum(["1", "2", "3", "4"]).default("1"),
    distance: z.coerce.number().int().min(0).max(4000).default(0),
    transporterId: z.string().trim().toUpperCase().max(15).default(""), transporterName: z.string().trim().max(100).default(""),
    docNo: z.string().trim().max(15).default(""), docDate: day,
    vehicleNo: z.string().trim().toUpperCase().max(20).default(""), vehicleType: z.enum(["R", "O"]).default("R"),
    exportPortPin: z.string().trim().max(6).default(""),
  }),
  permission: "sale.einvoice",
  run: async ({ id, ...t }, session) => {
    await inTx(session, id, (tx) => saveTransport(tx, session, id, {
      mode: t.mode, distance: t.distance, transporterId: t.transporterId || null, transporterName: t.transporterName || null,
      docNo: t.docNo || null, docDate: t.docDate || null, vehicleNo: t.vehicleNo || null, vehicleType: t.vehicleType, exportPortPin: t.exportPortPin || null,
    }));
    return { ok: true };
  },
});

export const ewbFileAction = action({ schema: id, permission: "sale.einvoice", run: async ({ id }, session) => inTx(session, id, (tx) => ewbFileOf(tx, session, id)) });

export const saveEwbAction = action({
  schema: id.extend({ ewbNo: z.string().max(20), ewbDate: z.string().max(40).default(""), validTill: z.string().max(40).default("") }),
  permission: "sale.einvoice",
  run: async ({ id, ...v }, session) => { await inTx(session, id, (tx) => saveEwb(tx, session, id, v)); return { ok: true }; },
});

export const cancelEwbAction = action({ schema: id, permission: "sale.einvoice", run: async ({ id }, session) => { await inTx(session, id, (tx) => markEwbCancelled(tx, session, id)); return { ok: true }; } });
