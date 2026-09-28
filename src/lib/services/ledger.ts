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
import { moneyReturnSchema, moneyReturnTx, openingDueFor, openingFirstDefault, refundContactTx, refundSchema, settleContactTx, settleSchema } from "./settle-post";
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
        -- paying an expense (rent, a repair, a customer's delivery charge…) is not trade with the contact
        and not exists (select 1 from payment_allocations ea join documents ed on ed.id = ea.document_id where ea.payment_id = p.id and ed.type = 'expense')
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
export async function openDocsFor(session: Session, contactId: number, type: "sale" | "purchase") {
  assertServerSession(session);
  const db = await getDb(); const c = await db.query.contacts.findFirst({ where: and(eq(s.contacts.id, contactId), eq(s.contacts.businessId, session.business!.id)) });
  if (!c) return []; return openDocs(db, contactId, type);
}

/** Receive from a customer (direction in) or pay a supplier (direction out); allocated oldest-first; any excess stays as unallocated advance. */
export const settleContact = action({
  schema: settleSchema,
  permission: "payment.pay_contact_due",
  run: async (input, session) => {
    const db = await getDb();
    const res = await db.transaction((tx) => settleContactTx(tx, session, input));
    revalidatePath(`/contacts/${res.contactId}`); revalidatePath("/sales"); revalidatePath("/purchases");
    return res;
  },
});

/**
 * Several methods at once (cash + UPI …) from the payment sheet: one payment per method, all in one transaction so a
 * split is recorded whole or not at all. Each is allocated oldest-first, so the second continues where the first stopped.
 */
const splitSchema = z.object({
  contactId: z.coerce.number().int(), direction: z.enum(["in", "out"]), paidAt: z.string().min(1),
  note: z.string().trim().max(200).nullable().default(null),
  applyTo: z.enum(["opening", "invoices"]).nullable().default(null),
  lines: z.array(z.object({
    paymentMethodId: z.coerce.number().int(), accountId: z.coerce.number().int().nullable().default(null),
    amount: z.coerce.number().positive("Amount must be > 0"), referenceNo: z.string().trim().nullable().default(null),
  })).min(1, "Enter an amount"),
});
export const settleContactSplit = action({
  schema: splitSchema,
  permission: "payment.pay_contact_due",
  run: async ({ lines, ...input }, session) => {
    const db = await getDb();
    const res = await db.transaction(async (tx) => {
      let unallocated = new Decimal(0), opening = new Decimal(0), total = new Decimal(0);
      for (const l of lines) {
        const r = await settleContactTx(tx, session, { ...input, ...l, referenceNo: l.referenceNo || null, note: input.note, allocations: null });
        unallocated = unallocated.plus(r.unallocated); opening = opening.plus(r.opening); total = total.plus(l.amount);
      }
      return { contactId: input.contactId, total: total.toFixed(2), opening: opening.toFixed(2), unallocated: unallocated.toFixed(2) };
    });
    revalidatePath(`/contacts/${res.contactId}`); revalidatePath("/contacts/customers"); revalidatePath("/contacts/suppliers"); revalidatePath("/sales"); revalidatePath("/purchases");
    return res;
  },
});

/** For the payment sheet: opening balance still owed and whether the business clears it first by default. */
export const settleOptions = action({
  schema: z.object({ contactId: z.coerce.number().int(), direction: z.enum(["in", "out"]) }),
  permission: "payment.pay_contact_due",
  run: async ({ contactId, direction }, session) => {
    const db = await getDb();
    const c = await db.query.contacts.findFirst({ where: and(eq(s.contacts.id, contactId), eq(s.contacts.businessId, session.business!.id)) });
    if (!c) throw new AppError("Contact not found");
    const due = await openingDueFor(db, session.business!.id, c, direction);
    return { openingDue: due.toFixed(2), openingFirst: openingFirstDefault(session.business!.settings) };
  },
});

const touchContact = (contactId: number) => {
  revalidatePath(`/contacts/${contactId}`); revalidatePath("/contacts/customers"); revalidatePath("/contacts/suppliers");
};

/** Give money back: a customer's advance / credit, or a supplier returning an advance we paid (settle-post.ts). */
export const refundContact = action({
  schema: refundSchema, permission: "payment.refund",
  run: async (input, session) => {
    const db = await getDb();
    const res = await db.transaction((tx) => refundContactTx(tx, session, input));
    touchContact(res.contactId);
    return res;
  },
});

/** A return in money only (no items): credit note for a customer, debit note for a supplier; optionally paid out now. */
export const moneyReturn = action({
  schema: moneyReturnSchema, permission: "payment.refund",
  run: async (input, session) => {
    const db = await getDb();
    const res = await db.transaction((tx) => moneyReturnTx(tx, session, input));
    touchContact(res.contactId); revalidatePath("/reports/sales-returns"); revalidatePath("/reports/purchase-returns");
    return res;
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
