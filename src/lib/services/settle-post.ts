import "server-only";
import { and, eq, sql } from "drizzle-orm";
import { z } from "zod";
import Decimal from "decimal.js";
import * as s from "@/lib/db/schema";
import { AppError } from "@/lib/errors";
import type { Session } from "@/lib/auth/session";
import { refreshPaid } from "./documents";
import { paymentMethodsFor } from "./sale-post";
import type { Tx } from "./stock";

/**
 * Settling a contact's dues — the posting itself, kept out of the "use server" action file so it is not reachable
 * from the browser (docs/05). Both the counter's "Receive payment" and a van round's collection at a stop go through
 * it, so the allocation rules exist once.
 */

const optInt = z.preprocess((v) => (v === "" || v == null ? null : v), z.coerce.number().int().nullable());

const BILLED = (type: "sale" | "purchase") => type === "sale" ? eq(s.documents.status, "final") : sql`${s.documents.status} in ('received', 'partially_received')`;

/** Same, row-locked — for allocating a payment (two settlements must not both fill the same due). */
async function openDocsLocked(tx: Tx, contactId: number, type: "sale" | "purchase") {
  return tx.select({ id: s.documents.id, docNo: s.documents.docNo, docDate: s.documents.docDate, grandTotal: s.documents.grandTotal, paidTotal: s.documents.paidTotal })
    .from(s.documents).where(and(eq(s.documents.contactId, contactId), eq(s.documents.type, type), BILLED(type), sql`${s.documents.grandTotal} - ${s.documents.paidTotal} > 0.005`)).orderBy(s.documents.docDate, s.documents.id).for("update");
}

export const settleSchema = z.object({
  contactId: z.coerce.number().int(), direction: z.enum(["in", "out"]), amount: z.coerce.number().positive("Amount must be > 0"),
  paymentMethodId: z.coerce.number().int(), accountId: optInt, paidAt: z.string().min(1),
  referenceNo: z.string().trim().nullable().default(null), note: z.string().trim().nullable().default(null),
  allocations: z.array(z.object({ documentId: z.coerce.number().int(), amount: z.coerce.number().min(0) })).nullable().default(null),
});
export type SettleInput = z.infer<typeof settleSchema>;

/**
 * The posting itself, inside a caller-supplied transaction. Collecting on a van round is the same money movement as
 * receiving at the counter, so it reuses this rather than growing a second copy of the allocation rules; `stamp`
 * carries the lane / trip it happened on (modules/lanes-field-sales.md).
 */
export async function settleContactTx(tx: Tx, session: Session, input: SettleInput, stamp?: { laneId?: number | null; tripId?: number | null }) {
  const bid = session.business!.id;
  const c = await tx.query.contacts.findFirst({ where: and(eq(s.contacts.id, input.contactId), eq(s.contacts.businessId, bid)) });
  if (!c) throw new AppError("Contact not found");
  if (c.kind !== "both" && (c.kind === "supplier") !== (input.direction === "out")) throw new AppError(input.direction === "in" ? "This contact is a supplier — pay them instead" : "This contact is a customer — receive from them instead");
  const [m] = await paymentMethodsFor(tx, bid, [{ paymentMethodId: input.paymentMethodId, accountId: input.accountId, amount: input.amount, referenceNo: null, tendered: null }]);
  if (m?.kind === "credit") throw new AppError("'Credit' is not money — pick how it was paid", "paymentMethodId");
  const type = input.direction === "in" ? "sale" : "purchase";
  const docs = await openDocsLocked(tx, c.id, type);
  let remaining = new Decimal(input.amount); const allocs: Array<{ documentId: number; amount: string }> = [];
  if (input.allocations && input.allocations.length) {
    for (const a of input.allocations) { const d = docs.find((x) => x.id === a.documentId); if (!d || a.amount <= 0) continue; const due = new Decimal(d.grandTotal).minus(d.paidTotal); const amt = Decimal.min(new Decimal(a.amount), due, remaining); if (amt.lte(0)) continue; allocs.push({ documentId: d.id, amount: amt.toFixed(4) }); remaining = remaining.minus(amt); }
  } else {
    for (const d of docs) { if (remaining.lte(0)) break; const due = new Decimal(d.grandTotal).minus(d.paidTotal); const amt = Decimal.min(due, remaining); allocs.push({ documentId: d.id, amount: amt.toFixed(4) }); remaining = remaining.minus(amt); }
  }
  const [p] = await tx.insert(s.payments).values({ businessId: bid, locationId: session.user.defaultLocationId ?? null, contactId: c.id, direction: input.direction, paymentMethodId: input.paymentMethodId, accountId: input.accountId ?? m?.defaultAccountId ?? null, amount: String(input.amount), paidAt: new Date(input.paidAt), referenceNo: input.referenceNo, note: input.note, laneId: stamp?.laneId ?? null, tripId: stamp?.tripId ?? null, createdBy: session.user.id }).returning({ id: s.payments.id });
  for (const a of allocs) { await tx.insert(s.paymentAllocations).values({ paymentId: p!.id, documentId: a.documentId, amount: a.amount }); await refreshPaid(tx, a.documentId); }
  await tx.insert(s.auditLogs).values({ businessId: bid, userId: session.user.id, entity: "payment", entityId: p!.id, action: "created", changes: { contact: c.id, direction: input.direction, amount: input.amount, allocated: allocs.length, unallocated: remaining.toFixed(2) } });
  return { id: p!.id, contactId: c.id, allocated: allocs.length, unallocated: remaining.toFixed(2) };
}

