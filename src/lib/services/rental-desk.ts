import "server-only";
import { and, eq, isNull, sql } from "drizzle-orm";
import { z } from "zod";
import Decimal from "decimal.js";
import * as s from "@/lib/db/schema";
import { AppError } from "@/lib/errors";
import { can, type Session } from "@/lib/auth/session";
import { CONTACT_ID_TYPES } from "@/lib/contact-id";
import type { Tx } from "./stock";
import { paymentMethodsFor } from "./sale-post";
import { openRegisterFor } from "./register";
import { assertOpenPeriod } from "./period-lock";
import { spendableWallet, walletBalance, WALLET_TOP_UP } from "./customer-balance";
import { depositsHeld, refundDeposits } from "./shop-common";
import { syncDocumentCommissions } from "./commissions";
import { freeUnits, pickFreeUnit } from "./rental-availability";
import { quoteLine } from "./rental-pricing";
import { event, linesOf, lockRental, moneyOf, products, ratesFor, rentalAgentFor, rentalSettings, stampAgent, type Rental } from "./rental";
import { availabilityTx, type AvailRow } from "./rental-queries";
import { logEvent } from "@/lib/db/log";
import { assertAccountsMine } from "@/lib/auth/locations";

/**
 * Rental, round 2 (modules/rental.md §Booking desk, §Payment ledger, §Customer ID): the availability desk's prices,
 * a rental's money ledger and the standalone refund, the customer's ID on the contact, the Confirm unit picker, the
 * rental's commission agent, and the month calendar. Transaction functions on the caller's transaction, like rental.ts.
 */

const optInt = z.preprocess((v) => (v === "" || v == null ? null : v), z.coerce.number().int().nullable());
const text = z.preprocess((v) => (v === "" ? null : v), z.string().trim().nullable()).default(null);

// ───────────────────────────── availability desk ─────────────────────────────
export type DeskRow = AvailRow & {
  rates: Array<{ tier: string; hours: number; price: string }>;
  /** what one unit (or a qty of 1) costs for the window, from the cheapest mix of the item's tiers; null = no rates */
  price: string | null; label: string | null; hours: number | null; deposit: string;
};

/** The availability board with the price of the chosen window on every item. `q` matches name, SKU or barcode. */
export async function windowPricesTx(db: Tx, session: Session, q: { locationId: number; start: Date; end: Date; q?: string }): Promise<DeskRow[]> {
  const bid = session.business!.id;
  let rows = await availabilityTx(db, session, q);
  const term = q.q?.trim();
  if (term) {
    const like = `%${term}%`;
    const hit = await db.execute<{ id: number }>(sql`
      select p.id::int from products p
       where p.business_id = ${bid} and p.is_rentable and p.deleted_at is null
         and (p.name ilike ${like} or p.sku ilike ${like}
              or exists (select 1 from variations v where v.product_id = p.id and v.deleted_at is null and (v.barcode = ${term} or v.sku ilike ${like}))
              or exists (select 1 from product_serials ps where ps.product_id = p.id and ps.business_id = ${bid} and ps.serial_number ilike ${like}))`);
    const ids = new Set(hit.map((h) => Number(h.id)));
    rows = rows.filter((r) => ids.has(r.productId));
  }
  if (!rows.length) return [];
  const ids = rows.map((r) => r.productId);
  const [rates, prods] = await Promise.all([ratesFor(db, bid, ids), products(db, bid, ids)]);
  const grace = rentalSettings(session.business!.settings).graceMinutes;
  return rows.map((r) => {
    const rs = (rates.get(r.productId) ?? []).slice().sort((a, b) => a.hours - b.hours);
    const quote = rs.length ? quoteLine({ rates: rs, start: q.start, end: q.end, qty: 1, insurance: false, graceMinutes: grace }) : null;
    return { ...r, rates: rs.map((x) => ({ tier: x.tier, hours: x.hours, price: new Decimal(x.price).toFixed(2) })), price: quote?.rent ?? null, label: quote?.label ?? null, hours: quote?.hours ?? null, deposit: new Decimal(prods.get(r.productId)?.deposit ?? 0).toFixed(2) };
  });
}

// ───────────────────────────── payment ledger ─────────────────────────────
export type LedgerKind = "advance" | "deposit" | "bill_payment" | "wallet_used" | "advance_used" | "deposit_used" | "refund" | "deposit_refund" | "to_wallet";
export const LEDGER_LABEL: Record<LedgerKind, string> = {
  advance: "Advance", deposit: "Deposit taken", bill_payment: "Bill payment", wallet_used: "Paid from wallet", advance_used: "Advance set against the bill",
  deposit_used: "Deposit used for the bill", refund: "Refund", deposit_refund: "Deposit refund", to_wallet: "Left in the customer's wallet",
};
export type LedgerRow = {
  key: string; at: string; kind: LedgerKind;
  /** + money in, − money out; rows that only move money already taken (`moves: false`) carry the amount they moved */
  amount: string; moves: boolean; method: string | null; who: string | null; ref: string | null; billNo: string | null; note: string | null;
};

/** The bills of a rental: its own (draft / final) bill and its interim bills. */
async function billIds(db: Tx, r: Pick<Rental, "id" | "saleDocumentId">) {
  const rows = await db.select({ id: s.rentalInterimBills.documentId }).from(s.rentalInterimBills).where(eq(s.rentalInterimBills.rentalId, r.id));
  return [...new Set([...(r.saleDocumentId ? [r.saleDocumentId] : []), ...rows.map((x) => x.id)])];
}

/**
 * Every money movement of one rental, oldest first: advances and deposits taken, what was paid on its bills (new money,
 * the wallet, the advance, the deposit), refunds and deposit refunds, and money left in the customer's wallet.
 */
export async function rentalLedgerTx(db: Tx, bid: number, r: Pick<Rental, "id" | "saleDocumentId">): Promise<LedgerRow[]> {
  const docs = await billIds(db, r);
  const who = sql`nullif(trim(concat(u.first_name, ' ', coalesce(u.last_name, ''))), '')`;
  const tagged = await db.execute<{ id: number; at: string; kind: string; amount: string; method: string | null; who: string | null; ref: string | null; note: string | null }>(sql`
    select p.id::int, p.paid_at::text as at,
           case when p.purpose = 'deposit' and p.direction = 'in' then 'deposit' when p.purpose = 'deposit' then 'deposit_refund' when p.direction = 'in' then 'advance' else 'refund' end as kind,
           (case when p.direction = 'in' then p.amount else -p.amount end)::text as amount, pm.name as method, ${who} as who, p.reference_no as ref, p.note
      from payments p left join payment_methods pm on pm.id = p.payment_method_id left join users u on u.id = p.created_by
     where p.business_id = ${bid} and p.deleted_at is null and p.ref_type = 'rental' and p.ref_id = ${r.id}`);
  const allocs = docs.length ? await db.execute<{ id: number; doc_id: number; at: string; kind: string; amount: string; method: string | null; who: string | null; ref: string | null; doc_no: string | null; mine: boolean }>(sql`
    select p.id::int, d.id::int as doc_id,
           (case when p.ref_type = 'rental' and p.ref_id = ${r.id} then coalesce(d.finalised_at, d.doc_date)
                 when exists (select 1 from jsonb_array_elements(coalesce(d.meta->'walletPaid', '[]'::jsonb)) e where (e->>'paymentId')::bigint = p.id) then coalesce(d.finalised_at, d.doc_date)
                 else p.paid_at end)::text as at,
           case when p.ref_type = 'rental' and p.ref_id = ${r.id} then (case when p.purpose = 'deposit' then 'deposit_used' else 'advance_used' end)
                when exists (select 1 from jsonb_array_elements(coalesce(d.meta->'walletPaid', '[]'::jsonb)) e where (e->>'paymentId')::bigint = p.id) then 'wallet_used'
                else 'bill_payment' end as kind,
           pa.amount::text as amount, pm.name as method, ${who} as who, p.reference_no as ref, d.doc_no,
           (p.ref_type = 'rental' and p.ref_id = ${r.id}) as mine
      from payment_allocations pa join payments p on p.id = pa.payment_id join documents d on d.id = pa.document_id
      left join payment_methods pm on pm.id = p.payment_method_id left join users u on u.id = p.created_by
     where p.business_id = ${bid} and p.deleted_at is null and pa.document_id in ${docs}`) : [];
  const kept = await db.execute<{ id: number; at: string; amount: string | null; note: string | null; who: string | null }>(sql`
    select e.id::int, e.at::text, e.amount::text, e.note, ${who} as who from rental_events e left join users u on u.id = e.user_id
     where e.rental_id = ${r.id} and e.business_id = ${bid} and e.event = 'refund_wallet'`);
  const rows: LedgerRow[] = [
    ...tagged.map((t) => ({ key: `p${t.id}`, at: new Date(t.at).toISOString(), kind: t.kind as LedgerKind, amount: new Decimal(t.amount).toFixed(2), moves: true, method: t.method, who: t.who, ref: t.ref, billNo: null, note: t.note })),
    ...allocs.map((a) => ({ key: `a${a.id}-${a.doc_id}`, at: new Date(a.at).toISOString(), kind: a.kind as LedgerKind, amount: new Decimal(a.amount).toFixed(2), moves: a.kind === "bill_payment", method: a.kind === "bill_payment" ? a.method : null, who: a.who, ref: a.kind === "bill_payment" ? a.ref : null, billNo: a.doc_no, note: null })),
    ...kept.map((k) => ({ key: `e${k.id}`, at: new Date(k.at).toISOString(), kind: "to_wallet" as const, amount: new Decimal(k.amount ?? 0).toFixed(2), moves: false, method: null, who: k.who, ref: null, billNo: null, note: k.note })),
  ];
  return rows.sort((a, b) => (a.at < b.at ? -1 : a.at > b.at ? 1 : a.key.localeCompare(b.key)));
}

/** Money taken on the rental so far (in − out), from its ledger rows. */
export function ledgerTotals(rows: LedgerRow[]) {
  let moneyIn = new Decimal(0), moneyOut = new Decimal(0);
  for (const r of rows) if (r.moves) { const a = new Decimal(r.amount); if (a.gt(0)) moneyIn = moneyIn.plus(a); else moneyOut = moneyOut.minus(a); }
  return { in: moneyIn.toFixed(2), out: moneyOut.toFixed(2), net: moneyIn.minus(moneyOut).toFixed(2) };
}

/**
 * What the shop owes the customer on this rental right now:
 * - advance money not needed by the bill — all of what is left once the bill is final or the rental is cancelled /
 *   closed, else what is left beyond the (draft) bill's total, e.g. after an early return re-priced the rental;
 * - the deposit still held before handover (quote / booked) or once the rental is over (back and billed, closed, or
 *   cancelled), less what the bill still owes.
 * Money already "left in the wallet" (refund to wallet) is no longer owed here.
 */
export async function owedTx(tx: Tx, bid: number, r: Pick<Rental, "id" | "saleDocumentId" | "status" | "contactId">) {
  const m = await moneyOf(tx, bid, r);
  const over = r.status === "cancelled" || r.status === "closed";
  const billFinal = m.bill?.status === "final";
  const [k] = await tx.execute<{ kept: string }>(sql`select coalesce(sum(amount), 0)::text kept from rental_events where rental_id = ${r.id} and business_id = ${bid} and event = 'refund_wallet'`);
  const advLeft = Decimal.max(new Decimal(m.advanceLeft).minus(k?.kept ?? 0), 0);
  const billTotal = m.bill && m.bill.status === "draft" ? new Decimal(m.bill.total) : new Decimal(0);
  let advance = over || billFinal ? advLeft : m.bill ? Decimal.max(advLeft.minus(billTotal), 0) : new Decimal(0);
  // an advance is wallet money: never more than the wallet still holds
  advance = Decimal.min(advance, await spendableWallet(tx, r.contactId, "customer")); // not the part locked for investments
  const due = new Decimal(m.due ?? 0);
  // before handover (quote / booked) nothing can be charged against the deposit yet, so all of it may go back
  const notStarted = r.status === "draft" || r.status === "confirmed";
  const deposit = over || notStarted || (r.status === "returned" && billFinal) ? Decimal.max(new Decimal(m.held).minus(due), 0) : new Decimal(0);
  return { advance: advance.toFixed(2), deposit: deposit.toFixed(2), total: advance.plus(deposit).toFixed(2), money: m };
}

export const refundSchema = z.object({
  id: z.coerce.number().int(),
  /** cash = money handed back (any payment method); wallet = it stays with the shop as the customer's wallet money */
  to: z.enum(["cash", "wallet"]).default("cash"),
  /** null = everything owed */
  amount: z.preprocess((v) => (v === "" || v == null ? null : v), z.coerce.number().positive("Amount must be more than 0").nullable()).default(null),
  paymentMethodId: optInt.default(null), accountId: optInt.default(null), referenceNo: text, note: text,
});

/**
 * Give back what the customer is owed on a rental, at any status: the deposit first, then unused advance money.
 * - cash: a deposit refund payment (shop-common refundDeposits) and / or a refund payment for the advance;
 * - wallet: the deposit is paid out and put straight back in as wallet money through the account it came in by (so
 *   every account's balance is unchanged); an advance already is wallet money, so it is only marked as left there.
 * Balances are never edited: only payments are written.
 */
export async function refundRentalTx(tx: Tx, session: Session, input: z.infer<typeof refundSchema>) {
  const bid = session.business!.id;
  const r = await lockRental(tx, session, input.id);
  const owed = await owedTx(tx, bid, r);
  const total = new Decimal(owed.total);
  if (total.lte(0.005)) throw new AppError("Nothing is owed to the customer on this rental");
  const want = input.amount == null ? total : new Decimal(input.amount);
  if (want.gt(total.plus(0.005))) throw new AppError(`Only ${total.toFixed(2)} is owed to the customer`, "amount");
  const fromDeposit = Decimal.min(want, owed.deposit), fromAdvance = Decimal.min(want.minus(fromDeposit), owed.advance);
  if (fromDeposit.gt(0) && !can(session, "rental.deposit_refund")) throw new AppError("Refunding the deposit needs permission: rental.deposit_refund");
  const now = new Date();
  await assertOpenPeriod(tx, bid, now);
  const reg = await openRegisterFor(tx, session.user.id);
  const [c] = await tx.select({ name: s.contacts.displayName }).from(s.contacts).where(eq(s.contacts.id, r.contactId));
  if (input.to === "cash") {
    if (!input.paymentMethodId) throw new AppError("Pick how the money is given back", "paymentMethodId");
    await assertAccountsMine(tx, session, [input.accountId]);
    const [m] = await paymentMethodsFor(tx, bid, [{ paymentMethodId: input.paymentMethodId, accountId: input.accountId, amount: want.toNumber(), referenceNo: null, tendered: null }], { locationId: r.locationId });
    if (m?.kind === "credit") throw new AppError("'Credit' is not money — pick cash, bank, UPI…", "paymentMethodId");
    if (fromDeposit.gt(0)) await refundDeposits(tx, session, "rental", r.id, { amount: fromDeposit, paymentMethodId: input.paymentMethodId, accountId: input.accountId, contactId: r.contactId, locationId: r.locationId });
    if (fromAdvance.gt(0)) {
      const [p] = await tx.insert(s.payments).values({
        businessId: bid, locationId: r.locationId, contactId: r.contactId, direction: "out", isRefund: true, paymentMethodId: input.paymentMethodId,
        accountId: input.accountId ?? m?.defaultAccountId ?? null, cashRegisterId: reg?.id ?? null, amount: fromAdvance.toFixed(4), paidAt: now, referenceNo: input.referenceNo,
        note: `Rental refund — ${r.rentNo}${input.note ? ` · ${input.note}` : ""}`, purpose: "payment", refType: "rental", refId: r.id, createdBy: session.user.id,
      }).returning({ id: s.payments.id });
      await logEvent(tx, { businessId: bid, userId: session.user.id, entity: "payment", entityId: p!.id, action: "rental_refund", changes: { rentalId: r.id, amount: fromAdvance.toFixed(2) } });
    }
    await event(tx, session, r.id, "refunded", [fromDeposit.gt(0) ? `deposit ${fromDeposit.toFixed(2)}` : null, fromAdvance.gt(0) ? `advance ${fromAdvance.toFixed(2)}` : null, input.note].filter(Boolean).join(" · "), want);
  } else {
    if (fromDeposit.gt(0)) {
      // each held deposit goes out and comes straight back as wallet money, by the method and account it was taken with
      let left = fromDeposit;
      for (const d of await depositsHeld(tx, bid, "rental", r.id)) {
        if (left.lte(0.005)) break;
        const amt = Decimal.min(new Decimal(d.held), left);
        if (amt.lte(0)) continue;
        const [src] = await tx.select({ methodId: s.payments.paymentMethodId, accountId: s.payments.accountId }).from(s.payments).where(and(eq(s.payments.id, d.id), eq(s.payments.businessId, bid)));
        const base = { businessId: bid, locationId: r.locationId, contactId: r.contactId, paymentMethodId: src!.methodId, accountId: src!.accountId, cashRegisterId: reg?.id ?? null, amount: amt.toFixed(4), paidAt: now, createdBy: session.user.id };
        await tx.insert(s.payments).values({ ...base, direction: "out", isRefund: true, refundOfPaymentId: d.id, note: `Deposit moved to the wallet — ${r.rentNo}`, purpose: "deposit", refType: "rental", refId: r.id });
        await tx.insert(s.payments).values({ ...base, direction: "in", note: `${WALLET_TOP_UP} — ${c?.name ?? ""} · deposit from ${r.rentNo}` });
        left = left.minus(amt);
      }
    }
    // the timeline row is what marks advance money as left in the wallet (owedTx reads it)
    if (fromAdvance.gt(0)) await tx.insert(s.rentalEvents).values({ businessId: bid, rentalId: r.id, event: "refund_wallet", note: input.note, amount: fromAdvance.toFixed(4), userId: session.user.id, at: now });
    if (fromDeposit.gt(0)) await event(tx, session, r.id, "refunded", `deposit ${fromDeposit.toFixed(2)} moved to the customer's wallet${input.note ? ` · ${input.note}` : ""}`, fromDeposit);
  }
  // back and billed, nothing held any more: the rental is closed
  const after = await owedTx(tx, bid, r);
  let closed = false;
  if (r.status === "returned" && after.money.bill?.status === "final" && new Decimal(after.money.held).lte(0.005)) {
    await tx.update(s.rentalOrders).set({ status: "closed", closedAt: now, updatedAt: now }).where(eq(s.rentalOrders.id, r.id));
    await event(tx, session, r.id, "closed");
    closed = true;
  }
  return { id: r.id, refunded: want.toFixed(2), fromDeposit: fromDeposit.toFixed(2), fromAdvance: fromAdvance.toFixed(2), stillOwed: after.total, closed };
}

// ───────────────────────────── customer ID on the contact ─────────────────────────────
export const contactIdSchema = z.object({
  contactId: z.coerce.number().int(),
  idType: z.preprocess((v) => (v === "" ? null : v), z.enum(CONTACT_ID_TYPES).nullable()).default(null),
  idNumber: z.preprocess((v) => (v === "" ? null : v), z.string().trim().max(60).nullable()).default(null),
  /** true = "I have seen the ID" (stamps who and when); false = not verified */
  verified: z.boolean().default(false),
});

/** Save the ID type / number on a contact and mark it verified (who and when) or not. A changed ID is unverified again unless ticked. */
export async function saveContactIdTx(tx: Tx, session: Session, input: z.infer<typeof contactIdSchema>) {
  const bid = session.business!.id;
  const [c] = await tx.select({ id: s.contacts.id, idType: s.contacts.idType, idNumber: s.contacts.idNumber, at: s.contacts.idVerifiedAt, by: s.contacts.idVerifiedBy }).from(s.contacts)
    .where(and(eq(s.contacts.id, input.contactId), eq(s.contacts.businessId, bid), isNull(s.contacts.deletedAt))).for("update");
  if (!c) throw new AppError("Contact not found");
  if (input.verified && (!input.idType || !input.idNumber)) throw new AppError("Give the ID type and number before marking it verified", "idNumber");
  const same = (c.idType ?? null) === input.idType && (c.idNumber ?? null) === input.idNumber;
  const keep = input.verified && same && c.at;
  const now = new Date();
  await tx.update(s.contacts).set({
    idType: input.idType, idNumber: input.idNumber,
    idVerifiedAt: input.verified ? (keep ? c.at : now) : null, idVerifiedBy: input.verified ? (keep ? c.by : session.user.id) : null, updatedAt: now,
  }).where(eq(s.contacts.id, c.id));
  await logEvent(tx, { businessId: bid, userId: session.user.id, entity: "contact", entityId: c.id, action: "id_updated", changes: { idType: input.idType, verified: input.verified, changed: !same } });
  return { contactId: c.id, verified: input.verified };
}

export type ContactId = { idType: string | null; idNumber: string | null; verifiedAt: string | null; verifiedBy: string | null };
export async function contactIdOf(db: Tx, bid: number, contactId: number): Promise<ContactId> {
  const [c] = await db.execute<{ id_type: string | null; id_number: string | null; at: string | null; by: string | null }>(sql`
    select c.id_type, c.id_number, c.id_verified_at::text as at, nullif(trim(concat(u.first_name, ' ', coalesce(u.last_name, ''))), '') as by
      from contacts c left join users u on u.id = c.id_verified_by where c.id = ${contactId} and c.business_id = ${bid}`);
  return { idType: c?.id_type ?? null, idNumber: c?.id_number ?? null, verifiedAt: c?.at ? new Date(c.at).toISOString() : null, verifiedBy: c?.by ?? null };
}

// ───────────────────────────── rentals of one customer ─────────────────────────────
/** The contact page's Rentals section: open rentals, deposits held, overdue, lifetime rent, and the latest rentals. */
export async function contactRentalsTx(db: Tx, session: Session, contactId: number, limit = 8) {
  const bid = session.business!.id;
  const own = can(session, "rental.view_all") ? sql`` : sql`and r.created_by = ${session.user.id}`;
  const [k] = await db.execute<{ n: number; open: number; overdue: number; lifetime: string; held: string }>(sql`
    select count(*)::int n,
           count(*) filter (where r.status in ('confirmed', 'out', 'returned'))::int as open,
           count(*) filter (where exists (select 1 from rental_bookings b where b.rental_id = r.id and b.status = 'out' and b.end_at < now()))::int overdue,
           coalesce((select sum(d.grand_total) from documents d where d.business_id = ${bid} and d.contact_id = ${contactId} and d.type = 'sale' and d.sub_type = 'rental' and d.status = 'final'), 0)::text lifetime,
           coalesce((select sum(p.amount - coalesce((select sum(a.amount) from payment_allocations a where a.payment_id = p.id), 0)
                                 - coalesce((select sum(x.amount) from payments x where x.refund_of_payment_id = p.id and x.deleted_at is null), 0))
                       from payments p where p.business_id = ${bid} and p.contact_id = ${contactId} and p.purpose = 'deposit' and p.direction = 'in' and not p.is_refund and p.deleted_at is null and p.ref_type = 'rental'), 0)::text held
      from rental_orders r where r.business_id = ${bid} and r.contact_id = ${contactId} ${own}`);
  const rows = await db.execute<{ id: number; rent_no: string; status: string; start_at: string; end_at: string; items: string | null; overdue: boolean; total: string; paid: string | null; due: string | null }>(sql`
    select r.id::int, r.rent_no, r.status, r.start_at::text, r.end_at::text,
           (select string_agg(x.name || case when x.q > 1 then ' × ' || x.q else '' end, ', ' order by x.name) from (select p.name, sum(rl.qty)::int q from rental_lines rl join products p on p.id = rl.product_id where rl.rental_id = r.id group by p.name) x) as items,
           exists (select 1 from rental_bookings b where b.rental_id = r.id and b.status = 'out' and b.end_at < now()) as overdue,
           coalesce(d.grand_total, (select sum(rl.rent_amount + rl.insurance_amount + rl.late_fee + rl.damage_charge) from rental_lines rl where rl.rental_id = r.id), 0)::text as total,
           case when d.status = 'final' then d.paid_total::text end as paid,
           case when d.status = 'final' then greatest(d.grand_total - d.paid_total, 0)::text end as due
      from rental_orders r left join documents d on d.id = r.sale_document_id and d.status <> 'cancelled'
     where r.business_id = ${bid} and r.contact_id = ${contactId} ${own} order by r.id desc limit ${limit}`);
  return {
    count: Number(k?.n ?? 0), open: Number(k?.open ?? 0), overdue: Number(k?.overdue ?? 0), lifetime: new Decimal(k?.lifetime ?? 0).toFixed(2), held: new Decimal(k?.held ?? 0).toFixed(2),
    rows: rows.map((x) => ({ id: Number(x.id), rentNo: x.rent_no, status: x.status, startAt: new Date(x.start_at).toISOString(), endAt: new Date(x.end_at).toISOString(), items: x.items ?? "", overdue: x.overdue, total: x.total, paid: x.paid, due: x.due })),
  };
}

// ───────────────────────────── Confirm: the units that will be assigned ─────────────────────────────
export type ConfirmPick = { lineId: number; productId: number; name: string; assigned: { id: number; serial: string } | null; options: Array<{ id: number; serial: string }> };

/** For a quote: each unit-tracked line with no unit yet, the unit Confirm would pick, and the other free ones to choose from. */
export async function confirmPreviewTx(db: Tx, session: Session, rentalId: number): Promise<ConfirmPick[]> {
  const bid = session.business!.id;
  const [r] = await db.select().from(s.rentalOrders).where(and(eq(s.rentalOrders.id, rentalId), eq(s.rentalOrders.businessId, bid)));
  if (!r || r.status !== "draft") return [];
  const lines = await linesOf(db, r.id);
  const prods = await products(db, bid, lines.map((l) => l.productId));
  const used = lines.map((l) => l.serialId).filter((v): v is number => v != null);
  const out: ConfirmPick[] = [];
  for (const l of lines) {
    const p = prods.get(l.productId);
    if (!p || p.tracking !== "unit" || l.serialId) continue;
    const free = (await freeUnits(db, { businessId: bid, productIds: [l.productId], locationId: r.locationId, start: l.startAt, end: l.endAt, excludeRentalId: r.id })).filter((u) => u.free);
    const id = await pickFreeUnit(db, { businessId: bid, productId: l.productId, locationId: r.locationId, start: l.startAt, end: l.endAt, skip: used, excludeRentalId: r.id });
    if (id) used.push(id);
    const hit = free.find((u) => Number(u.id) === id);
    out.push({ lineId: l.id, productId: l.productId, name: p.name, assigned: id && hit ? { id, serial: hit.serial_number } : null, options: free.map((u) => ({ id: Number(u.id), serial: u.serial_number })) });
  }
  return out;
}

// ───────────────────────────── commission agent / insurance terms on a running rental ─────────────────────────────
export const detailsSchema = z.object({
  id: z.coerce.number().int(),
  /** undefined = leave as it is; null = whoever made the rental earns */
  commissionAgentId: optInt.optional(),
  /** undefined = leave as it is; null / "" = the item's / the shop's terms */
  insuranceTerms: z.preprocess((v) => (v === "" ? null : v), z.string().trim().max(5000).nullable()).optional(),
});

/** Change who earns the commission and / or this rental's own insurance terms after it was made (bills follow). */
export async function setRentalDetailsTx(tx: Tx, session: Session, input: z.infer<typeof detailsSchema>) {
  const bid = session.business!.id;
  const r = await lockRental(tx, session, input.id);
  if (r.status === "cancelled") throw new AppError("A cancelled rental can't change");
  const patch: Partial<Pick<Rental, "commissionAgentId" | "insuranceTerms">> = {};
  if (input.insuranceTerms !== undefined && (input.insuranceTerms ?? null) !== (r.insuranceTerms ?? null)) {
    if (r.status === "closed") throw new AppError("A closed rental's insurance terms can't change");
    patch.insuranceTerms = input.insuranceTerms ?? null;
    await event(tx, session, r.id, "updated", input.insuranceTerms ? "Insurance terms written for this rental" : "Insurance terms back to the shop's");
  }
  if (input.commissionAgentId !== undefined) {
    const agent = await rentalAgentFor(tx, session, input.commissionAgentId);
    if ((agent ?? null) !== (r.commissionAgentId ?? null)) {
      patch.commissionAgentId = agent;
      const [u] = agent ? await tx.select({ n: sql<string>`trim(${s.users.firstName} || ' ' || coalesce(${s.users.lastName}, ''))` }).from(s.users).where(eq(s.users.id, agent)) : [];
      await event(tx, session, r.id, "updated", agent ? `Commission agent: ${u?.n ?? agent}` : "Commission agent removed");
    }
  }
  if (!Object.keys(patch).length) return { id: r.id, changed: false };
  await tx.update(s.rentalOrders).set({ ...patch, updatedAt: new Date() }).where(eq(s.rentalOrders.id, r.id));
  if ("commissionAgentId" in patch) {
    // every bill of the rental follows, and the bills already final are credited to the new earner
    for (const id of await billIds(tx, r)) {
      await stampAgent(tx, { businessId: bid, commissionAgentId: patch.commissionAgentId ?? null }, id);
      await syncDocumentCommissions(tx, session, id);
    }
  }
  return { id: r.id, changed: true };
}

/** Who earns on a rental and what its bills have earned so far (null when the commissions module is off). */
export async function rentalCommissionTx(db: Tx, session: Session, r: Pick<Rental, "id" | "saleDocumentId" | "commissionAgentId" | "createdBy">) {
  if (!session.business!.enabledModules?.commissions) return null;
  const bid = session.business!.id;
  const earner = r.commissionAgentId ?? r.createdBy;
  const [u] = await db.select({ n: sql<string>`trim(${s.users.firstName} || ' ' || coalesce(${s.users.lastName}, ''))` }).from(s.users).where(eq(s.users.id, earner));
  const docs = await billIds(db, r);
  const [e] = docs.length ? await db.execute<{ amount: string; n: number }>(sql`
    select coalesce(sum(amount), 0)::text amount, count(*)::int n from commission_entries where business_id = ${bid} and source_type = 'document' and source_id in ${docs}`) : [];
  const [fin] = docs.length ? await db.execute<{ n: number }>(sql`select count(*)::int n from documents where business_id = ${bid} and id in ${docs} and status = 'final'`) : [];
  const [rule] = await db.execute<{ n: number }>(sql`select count(*)::int n from commission_rules where business_id = ${bid} and user_id = ${earner} and module = 'rental' and is_active`);
  const earned = new Decimal(e?.amount ?? 0);
  const state: "earned" | "no_rule" | "waiting" | "none" = Number(e?.n ?? 0) > 0 ? "earned" : !Number(rule?.n ?? 0) ? "no_rule" : Number(fin?.n ?? 0) > 0 ? "none" : "waiting";
  return { agentId: r.commissionAgentId ?? null, earnerId: earner, earner: u?.n ?? "—", picked: r.commissionAgentId != null, earned: earned.toFixed(2), state };
}

// ───────────────────────────── month calendar ─────────────────────────────
export type MonthBooking = { id: number; rentalId: number; rentNo: string; customer: string; mobile: string | null; productId: number; product: string; serial: string | null; qty: number; startAt: string; endAt: string; status: string; overdue: boolean; delivery: boolean };

/** Bookings at a fleet that touch [from, to): booked, out (an overdue one runs to now) and back — the Month view's bars. */
export async function calendarMonthTx(db: Tx, session: Session, q: { locationId: number; from: Date; to: Date; productId?: number | null }): Promise<MonthBooking[]> {
  const bid = session.business!.id;
  const own = can(session, "rental.view_all") ? sql`` : sql`and r.created_by = ${session.user.id}`;
  const rows = await db.execute<{ id: number; rental_id: number; rent_no: string; customer: string; mobile: string | null; product_id: number; product: string; serial: string | null; qty: string; start_at: string; end_at: string; status: string; overdue: boolean; delivery: boolean }>(sql`
    select b.id::int, r.id::int rental_id, r.rent_no, c.display_name customer, c.mobile, b.product_id::int, p.name product, ps.serial_number serial, b.qty::text, b.start_at::text,
           (case when b.status = 'out' then greatest(b.end_at, now()) when b.status = 'returned' and b.returned_at is not null then b.returned_at else b.end_at end)::text end_at,
           b.status, (b.status = 'out' and b.end_at < now()) overdue, coalesce((r.delivery ->> 'required')::boolean, false) delivery
      from rental_bookings b join rental_orders r on r.id = b.rental_id join contacts c on c.id = r.contact_id join products p on p.id = b.product_id
      left join product_serials ps on ps.id = b.serial_id
     where b.business_id = ${bid} and r.location_id = ${q.locationId} and b.status in ('held', 'out', 'returned') ${own}
       ${q.productId ? sql`and b.product_id = ${q.productId}` : sql``}
       and b.start_at < ${q.to.toISOString()}::timestamptz
       and (case when b.status = 'out' then greatest(b.end_at, now()) when b.status = 'returned' and b.returned_at is not null then b.returned_at else b.end_at end) > ${q.from.toISOString()}::timestamptz
     order by b.start_at, b.id`);
  return rows.map((x) => ({ id: Number(x.id), rentalId: Number(x.rental_id), rentNo: x.rent_no, customer: x.customer, mobile: x.mobile, productId: Number(x.product_id), product: x.product, serial: x.serial, qty: Number(x.qty), startAt: new Date(x.start_at).toISOString(), endAt: new Date(x.end_at).toISOString(), status: x.status, overdue: x.overdue, delivery: x.delivery }));
}

/** The rentable items (id, name) — the calendar's product filter and colour legend. */
export async function fleetProductsTx(db: Tx, bid: number): Promise<Array<{ id: number; name: string }>> {
  const rows = await db.execute<{ id: number; name: string }>(sql`select p.id::int, p.name from products p where p.business_id = ${bid} and p.is_rentable and p.deleted_at is null order by p.name limit 300`);
  return rows.map((r) => ({ id: Number(r.id), name: r.name }));
}
