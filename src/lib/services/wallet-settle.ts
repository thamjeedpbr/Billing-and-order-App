import "server-only";
import { issueAdvanceInvoiceTx } from "./advance-post";
import { and, asc, eq, inArray, sql } from "drizzle-orm";
import { z } from "zod";
import Decimal from "decimal.js";
import * as s from "@/lib/db/schema";
import { AppError } from "@/lib/actions";
import { can, type Session } from "@/lib/auth/session";
import { logEvent } from "@/lib/db/log";
import { refreshPaid } from "./documents";
import { spendWallet, type WalletSide } from "./customer-balance";
import type { Tx } from "./stock";
import { settleContactTx } from "./settle-post";
import { stampVoucherTx } from "./money-post";
import { moneyAmount } from "@/lib/money-input";

/**
 * Set the contact's wallet (advances) against their open bills, oldest first, up to `max` (all of it when null).
 * Customer: billed invoices this user may see; supplier: received purchases in this user's locations. No money moves —
 * only which bill the earlier payment is set against (spendWallet). Returns what was used and on which bills.
 */
export async function spendWalletOnOpenBillsTx(tx: Tx, session: Session, contactId: number, side: WalletSide, max: Decimal.Value | null = null) {
  const bid = session.business!.id; const sup = side === "supplier";
  if (!can(session, sup ? "purchase.add_payment" : "sale.add_payment")) throw new AppError(`You may not pay ${sup ? "purchases" : "bills"} from the wallet`);
  const [c] = await tx.select({ isDefault: s.contacts.isDefault }).from(s.contacts).where(and(eq(s.contacts.id, contactId), eq(s.contacts.businessId, bid))).for("update");
  if (!c || (!sup && c.isDefault)) throw new AppError(sup ? "Supplier not found" : "Customer not found");
  const conds = [eq(s.documents.businessId, bid), eq(s.documents.contactId, contactId), sql`${s.documents.grandTotal} - ${s.documents.paidTotal} > 0.005`,
    ...(sup ? [eq(s.documents.type, "purchase"), inArray(s.documents.status, ["received", "partially_received"])] : [eq(s.documents.type, "sale"), eq(s.documents.status, "final")])];
  const open = await tx.select().from(s.documents).where(and(...conds)).orderBy(asc(s.documents.docDate), asc(s.documents.id));
  const mine = open.filter((d) => {
    if (d.locationId != null && !can(session, "location.access_all") && !session.locationIds.includes(d.locationId)) return false;
    return sup || can(session, "sale.view_all") || d.createdBy === session.user.id; // same visibility as the sales list
  });
  let left = max == null ? null : new Decimal(max);
  let total = new Decimal(0); const bills: string[] = [];
  for (const d of mine) {
    if (left && left.lte(0.004)) break;
    const owes = new Decimal(d.grandTotal).minus(d.paidTotal);
    const used = await spendWallet(tx, contactId, d.id, left ? Decimal.min(owes, left) : owes, side);
    if (used.lte(0.004)) break; // wallet empty
    await refreshPaid(tx, d.id);
    total = total.plus(used); bills.push(d.docNo ?? `#${d.id}`);
    if (left) left = left.minus(used);
  }
  if (total.gt(0.004)) await logEvent(tx, { businessId: bid, userId: session.user.id, entity: "contact", entityId: contactId, action: "paid_from_wallet", changes: { amount: total.toFixed(2), bills } });
  return { total, bills };
}

/** What the wallet can pay right now: the spendable wallet, capped at what this user's open bills still owe. */
export async function openBillsDueTx(tx: Tx, session: Session, contactId: number, side: WalletSide) {
  const bid = session.business!.id; const sup = side === "supplier";
  const conds = [eq(s.documents.businessId, bid), eq(s.documents.contactId, contactId), sql`${s.documents.grandTotal} - ${s.documents.paidTotal} > 0.005`,
    ...(sup ? [eq(s.documents.type, "purchase"), inArray(s.documents.status, ["received", "partially_received"])] : [eq(s.documents.type, "sale"), eq(s.documents.status, "final")])];
  const open = await tx.select({ grandTotal: s.documents.grandTotal, paidTotal: s.documents.paidTotal, locationId: s.documents.locationId, createdBy: s.documents.createdBy }).from(s.documents).where(and(...conds));
  return open.filter((d) => (d.locationId == null || can(session, "location.access_all") || session.locationIds.includes(d.locationId)) && (sup || can(session, "sale.view_all") || d.createdBy === session.user.id))
    .reduce((a, d) => a.plus(new Decimal(d.grandTotal).minus(d.paidTotal)), new Decimal(0));
}

/**
 * Receive from a customer / pay a supplier from the payment sheet: several methods at once (cash + UPI …), one payment
 * per method, all in one transaction so a split is recorded whole or not at all. Each is allocated oldest-first, so the
 * second continues where the first stopped. `wallet`: part paid from the contact's wallet, set against their open bills
 * before the new money — so the new money pays what is left (opening balance / bills), and no money moves for it.
 */
export const splitSchema = z.object({
  contactId: z.coerce.number().int(), direction: z.enum(["in", "out"]), paidAt: z.string().min(1),
  note: z.string().trim().max(200).nullable().default(null),
  applyTo: z.enum(["opening", "invoices"]).nullable().default(null),
  lines: z.array(z.object({
    paymentMethodId: z.coerce.number().int(), accountId: z.coerce.number().int().nullable().default(null),
    amount: moneyAmount("Amount must be > 0"), referenceNo: z.string().trim().nullable().default(null),
  })).default([]),
  wallet: z.coerce.number().min(0).default(0),
  /** ZATCA: the VAT of any part kept as an advance (its advance tax invoice) */
  taxCategoryId: z.preprocess((v) => (v === "" || v == null ? null : v), z.coerce.number().int().nullable()).default(null),
}).refine((v) => v.lines.length > 0 || v.wallet > 0.004, { message: "Enter an amount", path: ["lines"] });

export async function settleContactSplitTx(tx: Tx, session: Session, { lines, wallet, taxCategoryId, ...input }: z.infer<typeof splitSchema>) {
  let unallocated = new Decimal(0), opening = new Decimal(0), total = new Decimal(0); const ids: number[] = [];
  let fromWallet = new Decimal(0);
  if (wallet > 0.004) {
    const used = await spendWalletOnOpenBillsTx(tx, session, input.contactId, input.direction === "out" ? "supplier" : "customer", wallet);
    if (new Decimal(wallet).minus(used.total).gt(0.01)) throw new AppError(`Only ${used.total.toFixed(2)} of the wallet can go on open bills — change the wallet amount`);
    fromWallet = used.total;
  }
  for (const l of lines) {
    const r = await settleContactTx(tx, session, { ...input, ...l, referenceNo: l.referenceNo || null, note: input.note, allocations: null, advanceLater: true });
    unallocated = unallocated.plus(r.unallocated); opening = opening.plus(r.opening); total = total.plus(l.amount); ids.push(r.id);
  }
  // ZATCA: what is kept as an advance gets one advance tax invoice for the whole split
  const adv = input.direction === "in" && unallocated.gt(0.004) ? await issueAdvanceInvoiceTx(tx, session, { paymentIds: ids, taxCategoryId, what: input.note }) : null;
  // one receipt / payment voucher for the whole split (cash + UPI … = one RV)
  const voucher = await stampVoucherTx(tx, session, { direction: input.direction, paymentIds: ids, note: input.note });
  return { contactId: input.contactId, total: total.toFixed(2), wallet: fromWallet.toFixed(2), opening: opening.toFixed(2), unallocated: unallocated.toFixed(2), voucherNo: voucher?.docNo ?? null, advanceDocNo: adv?.docNo ?? null };
}
