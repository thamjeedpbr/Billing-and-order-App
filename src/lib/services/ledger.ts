"use server";
import { revalidatePath } from "next/cache";
import { and, eq, isNull, sql } from "drizzle-orm";
import { z } from "zod";
import Decimal from "decimal.js";
import { ulid } from "ulid";
import { getDb } from "@/lib/db/client";
import * as s from "@/lib/db/schema";
import { action, AppError } from "@/lib/actions";
import { assertServerSession, type Session } from "@/lib/auth/session";
import { refreshPaid } from "./documents";
import { paymentMethodsFor } from "./sale-post";
import type { Tx } from "./stock";

/**
 * modules/contacts.md §Statement & sharing + modules/payments.md — one ledger per contact:
 * opening balance, invoices/bills (debit), returns (credit), payments (credit for customers / debit for suppliers).
 * Sign convention shown to the user: positive balance = they owe us (customer) / we owe them (supplier).
 */
export type LedgerRow = { at: string; kind: string; ref: string | null; docId: number | null; paymentId: number | null; note: string | null; debit: string; credit: string; balance: string; method?: string | null };

export async function contactLedger(tx: Tx, contactId: number, kind: "customer" | "supplier", range?: { from?: string; to?: string }) {
  const c = (await tx.select().from(s.contacts).where(eq(s.contacts.id, contactId)))[0];
  if (!c) throw new AppError("Contact not found");
  const rows = await tx.execute<{ at: string; kind: string; ref: string | null; doc_id: number | null; payment_id: number | null; note: string | null; amount: string; dir: number; method: string | null }>(sql`
    select d.doc_date as at, d.type as kind, d.doc_no as ref, d.id as doc_id, null::bigint as payment_id, d.notes as note, d.grand_total as amount,
           case when d.type in ('sale','purchase') then 1 else -1 end as dir, null::text as method
      from documents d where d.contact_id = ${contactId} and d.type in ${kind === "customer" ? sql`('sale','sale_return')` : sql`('purchase','purchase_return')`}
        and (d.status = 'final' or (d.type = 'purchase' and d.status in ('received', 'partially_received')))
    union all
    select p.paid_at, case when p.is_refund then 'refund' else 'payment' end, p.reference_no, (select pa.document_id from payment_allocations pa where pa.payment_id = p.id limit 1), p.id, p.note, p.amount,
           case when p.direction = ${kind === "customer" ? "in" : "out"} then -1 else 1 end, pm.name
      from payments p join payment_methods pm on pm.id = p.payment_method_id
      where p.contact_id = ${contactId} and p.deleted_at is null
    order by 1, 4 nulls last`);
  const openingSign = (c.openingBalanceType === "receivable") === (kind === "customer") ? 1 : -1;
  let bal = new Decimal(c.openingBalance).mul(openingSign);
  const out: LedgerRow[] = [];
  const from = range?.from ? new Date(range.from) : null, to = range?.to ? new Date(range.to + "T23:59:59") : null;
  // rows before `from` are folded into the opening balance
  let opening = bal;
  for (const r of rows) {
    const at = new Date(r.at); const amt = new Decimal(r.amount).mul(r.dir);
    if (from && at < from) { opening = opening.plus(amt); continue; }
    if (to && at > to) break;
    bal = (out.length ? bal : opening).plus(amt);
    out.push({ at: at.toISOString(), kind: r.kind, ref: r.ref, docId: r.doc_id, paymentId: r.payment_id, note: r.note, debit: amt.gt(0) ? amt.toFixed(2) : "", credit: amt.lt(0) ? amt.neg().toFixed(2) : "", balance: bal.toFixed(2), method: r.method });
  }
  if (!out.length) bal = opening;
  return { contact: c, opening: opening.toFixed(2), rows: out, closing: bal.toFixed(2), kind };
}

/** A purchase is owed once goods came in (received / partially received); a sale once it is final. */
const BILLED = (type: "sale" | "purchase") => type === "sale" ? eq(s.documents.status, "final") : sql`${s.documents.status} in ('received', 'partially_received')`;
/** Open (unsettled) documents for allocation, oldest first. */
async function openDocs(tx: Tx, contactId: number, type: "sale" | "purchase") {
  return tx.select({ id: s.documents.id, docNo: s.documents.docNo, docDate: s.documents.docDate, grandTotal: s.documents.grandTotal, paidTotal: s.documents.paidTotal })
    .from(s.documents).where(and(eq(s.documents.contactId, contactId), eq(s.documents.type, type), BILLED(type), sql`${s.documents.grandTotal} - ${s.documents.paidTotal} > 0.005`)).orderBy(s.documents.docDate, s.documents.id);
}
/** Same, row-locked — for allocating a payment (two settlements must not both fill the same due). */
async function openDocsLocked(tx: Tx, contactId: number, type: "sale" | "purchase") {
  return tx.select({ id: s.documents.id, docNo: s.documents.docNo, docDate: s.documents.docDate, grandTotal: s.documents.grandTotal, paidTotal: s.documents.paidTotal })
    .from(s.documents).where(and(eq(s.documents.contactId, contactId), eq(s.documents.type, type), BILLED(type), sql`${s.documents.grandTotal} - ${s.documents.paidTotal} > 0.005`)).orderBy(s.documents.docDate, s.documents.id).for("update");
}
export async function openDocsFor(session: Session, contactId: number, type: "sale" | "purchase") {
  assertServerSession(session);
  const db = await getDb(); const c = await db.query.contacts.findFirst({ where: and(eq(s.contacts.id, contactId), eq(s.contacts.businessId, session.business!.id)) });
  if (!c) return []; return openDocs(db, contactId, type);
}

const optInt = z.preprocess((v) => (v === "" || v == null ? null : v), z.coerce.number().int().nullable());
/** Receive from a customer (direction in) or pay a supplier (direction out); allocated oldest-first; any excess stays as unallocated advance. */
export const settleContact = action({
  schema: z.object({ contactId: z.coerce.number().int(), direction: z.enum(["in", "out"]), amount: z.coerce.number().positive("Amount must be > 0"), paymentMethodId: z.coerce.number().int(), accountId: optInt, paidAt: z.string().min(1), referenceNo: z.string().trim().nullable().default(null), note: z.string().trim().nullable().default(null),
    allocations: z.array(z.object({ documentId: z.coerce.number().int(), amount: z.coerce.number().min(0) })).nullable().default(null) }),
  permission: "payment.pay_contact_due",
  run: async (input, session) => {
    const db = await getDb(); const bid = session.business!.id;
    return db.transaction(async (tx) => {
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
      const [p] = await tx.insert(s.payments).values({ businessId: bid, locationId: session.user.defaultLocationId ?? null, contactId: c.id, direction: input.direction, paymentMethodId: input.paymentMethodId, accountId: input.accountId ?? m?.defaultAccountId ?? null, amount: String(input.amount), paidAt: new Date(input.paidAt), referenceNo: input.referenceNo, note: input.note, createdBy: session.user.id }).returning({ id: s.payments.id });
      for (const a of allocs) { await tx.insert(s.paymentAllocations).values({ paymentId: p!.id, documentId: a.documentId, amount: a.amount }); await refreshPaid(tx, a.documentId); }
      await tx.insert(s.auditLogs).values({ businessId: bid, userId: session.user.id, entity: "payment", entityId: p!.id, action: "created", changes: { contact: c.id, direction: input.direction, amount: input.amount, allocated: allocs.length, unallocated: remaining.toFixed(2) } });
      revalidatePath(`/contacts/${c.id}`); revalidatePath("/sales"); revalidatePath("/purchases");
      return { id: p!.id, allocated: allocs.length, unallocated: remaining.toFixed(2) };
    });
  },
});

/** Public magic link for the statement (docs: contacts.md §Sharing). Rotating invalidates old links. */
export const ensurePublicToken = action({
  schema: z.object({ contactId: z.coerce.number().int(), rotate: z.boolean().default(false) }), permission: "contact.share_statement",
  run: async ({ contactId, rotate }, session) => {
    const db = await getDb();
    const c = await db.query.contacts.findFirst({ where: and(eq(s.contacts.id, contactId), eq(s.contacts.businessId, session.business!.id)) });
    if (!c) throw new AppError("Contact not found");
    let token = c.publicToken;
    if (!token || rotate) { token = ulid().toLowerCase(); await db.update(s.contacts).set({ publicToken: token }).where(eq(s.contacts.id, contactId)); }
    revalidatePath(`/contacts/${contactId}`);
    return { token, url: `${process.env.APP_URL ?? ""}/s/${token}` };
  },
});
export async function contactByToken(token: string) {
  const db = await getDb();
  return db.query.contacts.findFirst({ where: and(eq(s.contacts.publicToken, token), isNull(s.contacts.deletedAt)) });
}
