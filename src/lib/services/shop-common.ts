import "server-only";
import { and, eq, isNull, sql } from "drizzle-orm";
import Decimal from "decimal.js";
import * as s from "@/lib/db/schema";
import { AppError } from "@/lib/errors";
import type { Session } from "@/lib/auth/session";
import { refreshPaid } from "./documents";
import { paymentMethodsFor } from "./sale-post";
import type { Tx } from "./stock";
import { openRegisterFor } from "./register";
import { assertOpenPeriod } from "./period-lock";
import { logEvent } from "@/lib/db/log";
import { assertAccountsMine } from "@/lib/auth/locations";
import { issueAdvanceInvoiceTx } from "./advance-post";

/**
 * Pieces shared by the shop-type modules (docs/25): Repair, Used devices, Rental. Not a "use server" file — nothing
 * here is callable from the browser.
 */

/** 22 random URL-safe characters: the public tracking / quote link (`/t/[token]`, `/r/[token]`). */
export function newPublicToken(): string {
  const abc = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";
  return Array.from(crypto.getRandomValues(new Uint8Array(22)), (b) => abc[b % 64]).join("");
}

/**
 * A non-stock product a module bills its own charges on: "Repair service" (free-text labour), "Rental charges" (rent,
 * insurance, late fee, damage). One per business, found by its fixed SKU, made on first use.
 */
export async function serviceProduct(tx: Tx, businessId: number, kind: "repair_service" | "rental_charge" | "advance"): Promise<{ productId: number; variationId: number }> {
  // "advance": the line of an advance tax invoice (docs/36 Phase B2) — never sold, only named on that invoice
  const sku = `${kind === "repair_service" ? "SVC-REPAIR" : kind === "advance" ? "SVC-ADVANCE" : "SVC-RENTAL"}-${businessId}`;
  const name = kind === "repair_service" ? "Repair service" : kind === "advance" ? "Advance payment" : "Rental charges";
  const [hit] = await tx.select({ productId: s.products.id, variationId: s.variations.id }).from(s.products)
    .innerJoin(s.variations, eq(s.variations.productId, s.products.id))
    .where(and(eq(s.products.businessId, businessId), eq(s.products.sku, sku), isNull(s.products.deletedAt))).limit(1);
  if (hit) return hit;
  // a piece unit when there is one (not whatever unit comes first — "L", "kg")
  let [unit] = await tx.select({ id: s.units.id }).from(s.units).where(and(eq(s.units.businessId, businessId), isNull(s.units.deletedAt)))
    .orderBy(sql`lower(${s.units.shortName}) in ('pcs', 'pc', 'nos', 'piece', 'unit') desc`, s.units.id).limit(1);
  if (!unit) [unit] = await tx.insert(s.units).values({ businessId, name: "Piece", shortName: "pc", allowDecimal: true }).returning({ id: s.units.id });
  const [p] = await tx.insert(s.products).values({ businessId, name, sku, unitId: unit!.id, type: "single", manageStock: false, notForSelling: true, isActive: true }).returning({ id: s.products.id });
  const [v] = await tx.insert(s.variations).values({ businessId, productId: p!.id, name: "DEFAULT", sku: `${sku}-V`, sellPriceInc: "0", sellPriceExc: "0", purchasePriceExc: "0", purchasePriceInc: "0", profitPercent: "0", isActive: true }).returning({ id: s.variations.id });
  return { productId: p!.id, variationId: v!.id };
}

/** The business's own "Own shop" contact: internal repair jobs (refurbishing a used phone) are booked to it. */
export async function ownShopContact(tx: Tx, businessId: number): Promise<number> {
  const [hit] = await tx.select({ id: s.contacts.id }).from(s.contacts)
    .where(and(eq(s.contacts.businessId, businessId), eq(s.contacts.code, "OWN-SHOP"), isNull(s.contacts.deletedAt))).limit(1);
  if (hit) return hit.id;
  const [c] = await tx.insert(s.contacts).values({ businessId, kind: "customer", code: "OWN-SHOP", displayName: "Own shop", firstName: "Own shop", mobile: "-" }).returning({ id: s.contacts.id });
  return c!.id;
}

export type MoneyIn = { paymentMethodId: number; accountId: number | null; amount: number; referenceNo?: string | null };

/**
 * Money taken from a customer for a job / rental and not (yet) set against a bill:
 * - `purpose: "payment"` — an advance: it is the customer's wallet (customer-balance.ts walletBalance) and is applied
 *   to the bill at delivery / settle;
 * - `purpose: "deposit"` — held for the customer, kept out of the wallet; refunded or applied at settle (rental).
 */
export async function takeMoney(tx: Tx, session: Session, o: MoneyIn & { contactId: number; locationId: number; purpose: "payment" | "deposit"; refType: "repair_job" | "rental"; refId: number; note?: string | null; taxCategoryId?: number | null }) {
  const bid = session.business!.id;
  if (!(o.amount > 0)) throw new AppError("Amount must be more than 0", "amount");
  await assertAccountsMine(tx, session, [o.accountId]);
  const [m] = await paymentMethodsFor(tx, bid, [{ paymentMethodId: o.paymentMethodId, accountId: o.accountId, amount: o.amount, referenceNo: null, tendered: null }], { locationId: o.locationId });
  if (m?.kind === "credit") throw new AppError("'Credit' is not money — pick how it was paid", "paymentMethodId");
  const at = new Date();
  await assertOpenPeriod(tx, bid, at);
  const reg = await openRegisterFor(tx, session.user.id);
  const [p] = await tx.insert(s.payments).values({
    businessId: bid, locationId: o.locationId, contactId: o.contactId, direction: "in", paymentMethodId: o.paymentMethodId,
    accountId: o.accountId ?? m?.defaultAccountId ?? null, amount: new Decimal(o.amount).toFixed(4), paidAt: at, referenceNo: o.referenceNo ?? null,
    note: o.note ?? null, cashRegisterId: reg?.id ?? null, purpose: o.purpose, refType: o.refType, refId: o.refId, createdBy: session.user.id,
  }).returning({ id: s.payments.id });
  await logEvent(tx, { businessId: bid, userId: session.user.id, entity: "payment", entityId: p!.id, action: o.purpose === "deposit" ? "deposit_taken" : "advance_taken", changes: { refType: o.refType, refId: o.refId, amount: o.amount } });
  // ZATCA Phase 2: an advance (not a refundable deposit) gets its advance tax invoice now (docs/36 Phase B2)
  if (o.purpose === "payment") await issueAdvanceInvoiceTx(tx, session, { paymentIds: [p!.id], taxCategoryId: o.taxCategoryId ?? null, what: o.note ?? null });
  return p!.id;
}

/** Deposit payments for a record still held: amount − set against bills − refunded. */
export async function depositsHeld(tx: Tx, businessId: number, refType: "rental", refId: number) {
  return tx.execute<{ id: number; held: string }>(sql`
    select p.id::int as id, (p.amount
      - coalesce((select sum(a.amount) from payment_allocations a where a.payment_id = p.id), 0)
      - coalesce((select sum(r.amount) from payments r where r.refund_of_payment_id = p.id and r.deleted_at is null), 0))::text as held
      from payments p
     where p.business_id = ${businessId} and p.purpose = 'deposit' and p.direction = 'in' and not p.is_refund and p.deleted_at is null
       and p.ref_type = ${refType} and p.ref_id = ${refId}
     order by p.id`);
}

/** Set held deposit money against a bill (how a kept deposit becomes income: the bill's lines are the income). */
export async function applyDeposits(tx: Tx, businessId: number, refType: "rental", refId: number, documentId: number, want: Decimal.Value) {
  let left = new Decimal(want);
  for (const d of await depositsHeld(tx, businessId, refType, refId)) {
    if (left.lte(0.005)) break;
    const amt = Decimal.min(new Decimal(d.held), left);
    if (amt.lte(0)) continue;
    // a deposit partly used on this bill already (its bill was edited up since) adds to that part
    await tx.insert(s.paymentAllocations).values({ paymentId: d.id, documentId, amount: amt.toFixed(4) })
      .onConflictDoUpdate({ target: [s.paymentAllocations.paymentId, s.paymentAllocations.documentId], set: { amount: sql`${s.paymentAllocations.amount} + excluded.amount` } });
    left = left.minus(amt);
  }
  await refreshPaid(tx, documentId);
  return new Decimal(want).minus(left);
}

/** Deposit money a bill uses (newest first). */
async function depositsOn(tx: Tx, businessId: number, refType: "rental", refId: number, documentId: number) {
  return tx.execute<{ id: number; amount: string }>(sql`
    select p.id::int as id, a.amount::text as amount from payment_allocations a join payments p on p.id = a.payment_id
     where a.document_id = ${documentId} and p.business_id = ${businessId} and p.purpose = 'deposit' and p.deleted_at is null and p.ref_type = ${refType} and p.ref_id = ${refId}
     order by p.id desc`);
}
/** How much of a bill was paid with the record's deposit. */
export const depositUsedOn = async (tx: Tx, businessId: number, refType: "rental", refId: number, documentId: number) =>
  (await depositsOn(tx, businessId, refType, refId, documentId)).reduce((a, d) => a.plus(d.amount), new Decimal(0));

/** Take deposit money off a bill again (the bill came down): it is held once more, to use or refund. Returns what was freed. */
export async function releaseDeposits(tx: Tx, businessId: number, refType: "rental", refId: number, documentId: number, want: Decimal.Value) {
  let left = new Decimal(want);
  for (const d of await depositsOn(tx, businessId, refType, refId, documentId)) {
    if (left.lte(0.005)) break;
    const cut = Decimal.min(d.amount, left), rest = new Decimal(d.amount).minus(cut);
    const key = and(eq(s.paymentAllocations.paymentId, d.id), eq(s.paymentAllocations.documentId, documentId));
    if (rest.lt(0.00005)) await tx.delete(s.paymentAllocations).where(key);
    else await tx.update(s.paymentAllocations).set({ amount: rest.toFixed(4) }).where(key);
    left = left.minus(cut);
  }
  await refreshPaid(tx, documentId);
  return new Decimal(want).minus(left);
}

/** Give held deposit money back (a refund payment pointing at each deposit it comes from). */
export async function refundDeposits(tx: Tx, session: Session, refType: "rental", refId: number, o: { amount: Decimal.Value; paymentMethodId: number; accountId: number | null; contactId: number; locationId: number }) {
  const bid = session.business!.id;
  let left = new Decimal(o.amount);
  if (left.lte(0)) return new Decimal(0);
  await assertAccountsMine(tx, session, [o.accountId]);
  const [m] = await paymentMethodsFor(tx, bid, [{ paymentMethodId: o.paymentMethodId, accountId: o.accountId, amount: left.toNumber(), referenceNo: null, tendered: null }], { locationId: o.locationId });
  if (m?.kind === "credit") throw new AppError("'Credit' is not money — pick how the deposit was given back", "paymentMethodId");
  const reg = await openRegisterFor(tx, session.user.id);
  for (const d of await depositsHeld(tx, bid, refType, refId)) {
    if (left.lte(0.005)) break;
    const amt = Decimal.min(new Decimal(d.held), left);
    if (amt.lte(0)) continue;
    await tx.insert(s.payments).values({
      businessId: bid, locationId: o.locationId, contactId: o.contactId, direction: "out", isRefund: true, refundOfPaymentId: d.id,
      paymentMethodId: o.paymentMethodId, accountId: o.accountId ?? m?.defaultAccountId ?? null, cashRegisterId: reg?.id ?? null,
      amount: amt.toFixed(4), paidAt: new Date(), note: "Deposit refund", purpose: "deposit", refType, refId, createdBy: session.user.id,
    });
    left = left.minus(amt);
  }
  return new Decimal(o.amount).minus(left);
}

/** Unallocated advance money taken for one record (what the wallet will apply at delivery / settle). */
export async function advancesFor(tx: Tx, businessId: number, refType: "repair_job" | "rental", refId: number) {
  const [r] = await tx.execute<{ taken: string; left: string }>(sql`
    select coalesce(sum(p.amount), 0)::text as taken,
           coalesce(sum(p.amount - p.opening_amount - coalesce((select sum(a.amount) from payment_allocations a where a.payment_id = p.id), 0)), 0)::text as "left"
      from payments p
     where p.business_id = ${businessId} and p.purpose = 'payment' and p.direction = 'in' and not p.is_refund and p.deleted_at is null
       and p.ref_type = ${refType} and p.ref_id = ${refId}`);
  // advance money given back for this record (rental-desk refundRentalTx): no longer there to apply
  const [back] = await tx.execute<{ refunded: string }>(sql`
    select coalesce(sum(p.amount), 0)::text as refunded from payments p
     where p.business_id = ${businessId} and p.purpose = 'payment' and p.direction = 'out' and p.is_refund and p.deleted_at is null
       and p.ref_type = ${refType} and p.ref_id = ${refId}`);
  const left = new Decimal(r?.left ?? 0).minus(back?.refunded ?? 0);
  return { taken: r?.taken ?? "0", left: left.toFixed(4), refunded: back?.refunded ?? "0" };
}
