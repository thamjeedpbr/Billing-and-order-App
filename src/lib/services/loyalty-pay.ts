import "server-only";
import { and, eq, inArray, isNull, sql } from "drizzle-orm";
import Decimal from "decimal.js";
import * as s from "@/lib/db/schema";
import { AppError } from "@/lib/errors";
import { can, type Session } from "@/lib/auth/session";
import { localDay } from "@/lib/dates";
import { desktopKeepsOwnData } from "@/lib/runtime";
import { fmtPts, loyaltySettings, pointsPart, redeemLimit, redeemLimitOver, splitPoints } from "@/lib/loyalty-config";
import type { Tx } from "./stock";

/**
 * Paying with loyalty points (modules/loyalty.md §6). Points are a way of paying, not a discount: the bill keeps its
 * price and tax, and a payment of the built-in method "Points" (kind `loyalty`, no account) covers part of it, with a
 * `redeem` entry of −n points that names the payment. Books: Dr Loyalty rewards / Cr customer (gl.ts).
 *
 * The method is kept inactive, so no payment screen lists it: points are only ever taken here, with every check, and
 * only ever go back as points (payment-reverse.ts, returnPointsTx), never as money.
 */
export const POINTS_METHOD = { code: "loyalty_points", kind: "loyalty", name: "Points" } as const;

/** One customer's points change at a time. */
const lockPoints = (tx: Tx, contactId: number) => tx.execute(sql`select pg_advisory_xact_lock(hashtext('loyalty'), ${contactId}::int)`);

/** The business's Points method, made the first time points are used. */
async function pointsMethodTx(tx: Tx, bid: number): Promise<number> {
  const find = async () => (await tx.select({ id: s.paymentMethods.id }).from(s.paymentMethods)
    .where(and(eq(s.paymentMethods.businessId, bid), eq(s.paymentMethods.kind, POINTS_METHOD.kind), isNull(s.paymentMethods.deletedAt))).orderBy(s.paymentMethods.id).limit(1))[0]?.id;
  const have = await find();
  if (have) return have;
  await tx.execute(sql`select pg_advisory_xact_lock(hashtext('loyalty_method'), ${bid}::int)`);
  const again = await find();
  if (again) return again;
  const [m] = await tx.insert(s.paymentMethods).values({
    businessId: bid, name: POINTS_METHOD.name, code: POINTS_METHOD.code, kind: POINTS_METHOD.kind, isCash: false, isSystem: true, isActive: false, allowedInPos: false, allowedInPurchase: false, sortOrder: 900,
  }).returning({ id: s.paymentMethods.id });
  return m!.id;
}

/** Which of these payments were made with points. */
export async function pointsPaymentIds(tx: Tx, paymentIds: number[]): Promise<Set<number>> {
  if (!paymentIds.length) return new Set();
  const rows = await tx.select({ id: s.payments.id }).from(s.payments).innerJoin(s.paymentMethods, eq(s.paymentMethods.id, s.payments.paymentMethodId))
    .where(and(inArray(s.payments.id, paymentIds), eq(s.paymentMethods.kind, POINTS_METHOD.kind)));
  return new Set(rows.map((r) => r.id));
}

/** Money value of points set against a document itself (not net of what its returns gave back). */
export async function pointsAllocated(tx: Tx, documentId: number): Promise<Decimal> {
  const [r] = await tx.execute<{ v: string }>(sql`select coalesce(sum(pa.amount), 0)::text as v from payment_allocations pa join payments p on p.id = pa.payment_id join payment_methods pm on pm.id = p.payment_method_id
    where pa.document_id = ${documentId} and p.deleted_at is null and pm.kind = ${POINTS_METHOD.kind}`);
  return new Decimal(r?.v ?? 0);
}

/**
 * Points still spent on a bill, and their money value: what paid it, less what its returns and edits gave back. Read
 * from the points ledger through the payments on the bill, on its returns / revisions, and their mirror refunds.
 */
export async function pointsOnBill(tx: Tx, bid: number, saleId: number): Promise<{ points: Decimal; value: Decimal }> {
  const [r] = await tx.execute<{ points: string; value: string }>(sql`
    with a as (select distinct pa.payment_id as id from payment_allocations pa join documents d on d.id = pa.document_id where d.business_id = ${bid} and (d.id = ${saleId} or d.parent_id = ${saleId})),
         p as (select id from a union select x.id from payments x join a on x.refund_of_payment_id = a.id)
    select coalesce(-sum(e.points), 0)::text as points, coalesce(sum(e.value), 0)::text as value
      from loyalty_entries e where e.business_id = ${bid} and e.kind = 'redeem' and e.source_type = 'payment' and e.source_id in (select id from p)`);
  return { points: Decimal.max(new Decimal(r?.points ?? 0), 0), value: Decimal.max(new Decimal(r?.value ?? 0), 0) };
}

/** May this person take points as payment here? (module on, the right, and not a PC that keeps its own copy of the data: §11 Q5) */
export const mayRedeem = (session: Session) => Boolean(session.business?.enabledModules?.loyalty) && can(session, "loyalty.redeem") && !desktopKeepsOwnData();

/** The checks that don't depend on the bill, on the locked customer. `spentBefore` = points already used in the same payment. */
async function usablePointsTx(tx: Tx, session: Session, o: { contactId: number; points: Decimal.Value; spentBefore?: Decimal.Value }) {
  const bid = session.business!.id;
  const points = new Decimal(o.points).toDecimalPlaces(2);
  if (!session.business!.enabledModules?.loyalty) throw new AppError("Loyalty points are switched off", "points");
  if (!can(session, "loyalty.redeem")) throw new AppError("You need permission: loyalty.redeem (let customers pay with points)", "points");
  if (desktopKeepsOwnData()) throw new AppError("Points can only be used on the website: this PC may not have the customer's latest points", "points");
  const [c] = await tx.select({ isDefault: s.contacts.isDefault }).from(s.contacts).where(and(eq(s.contacts.id, o.contactId), eq(s.contacts.businessId, bid)));
  if (!c || c.isDefault) throw new AppError("Pick a customer to use points. A walk-in has none", "points");
  const [biz] = await tx.select({ settings: s.businesses.settings }).from(s.businesses).where(eq(s.businesses.id, bid));
  const cfg = loyaltySettings((biz?.settings ?? {}) as Record<string, unknown>);
  if (cfg.pointValue <= 0) throw new AppError("Set what one point is worth in Settings › Loyalty first", "points");
  await lockPoints(tx, o.contactId);
  const [b] = await tx.execute<{ p: string }>(sql`select coalesce(sum(points), 0)::text as p from loyalty_entries where business_id = ${bid} and contact_id = ${o.contactId}`);
  const balance = new Decimal(b?.p ?? 0);
  if (balance.plus(o.spentBefore ?? 0).lt(cfg.minRedeem)) throw new AppError(`Points can be used from ${fmtPts(cfg.minRedeem)} points. They have ${fmtPts(balance)}`, "points");
  if (points.gt(balance)) throw new AppError(`They have only ${fmtPts(balance)} points`, "points");
  if (!points.mod(cfg.redeemStep).isZero()) throw new AppError(`Use points in steps of ${fmtPts(cfg.redeemStep)}`, "points");
  return { cfg, balance, points };
}

/**
 * Check a number of points against the rules and the customer's balance, on the locked customer. Returns what they are
 * worth. `due` = what is left to pay before the points, `total` = the whole bill, `used` = points money already on it.
 */
export async function checkPointsTx(tx: Tx, session: Session, o: { contactId: number; points: Decimal.Value; due: Decimal.Value; total: Decimal.Value; used?: Decimal.Value; spentBefore?: Decimal.Value }): Promise<{ points: Decimal; value: Decimal }> {
  const { cfg, balance, points } = await usablePointsTx(tx, session, o);
  // the minimum is checked above, for the payment as a whole
  const most = redeemLimit({ ...cfg, minRedeem: 0 }, { balance, due: o.due, total: o.total, used: o.used ?? 0 });
  if (points.gt(most)) throw new AppError(most.gt(0) ? `At most ${fmtPts(most)} points can be used on this bill` : "No points can be used on this bill", "points");
  return { points, value: points.mul(cfg.pointValue).toDecimalPlaces(2) };
}

/** One bill's part of points used on several bills together. */
export type PointsTogether = { /** the advance on this bill, without the money paid now */ advance: Decimal; /** what its points are worth (splitPoints) */ value: Decimal; /** points used on the bills before it */ spentBefore: Decimal };

/** Check points for several new bills paid together, and say how many go on each (`dues` = left to pay on each before the points). */
export async function splitPointsTx(tx: Tx, session: Session, o: { contactId: number; points: Decimal.Value; dues: Decimal[] }) {
  const { cfg, balance, points } = await usablePointsTx(tx, session, o);
  const most = redeemLimitOver(cfg, balance, o.dues);
  if (points.gt(most)) throw new AppError(most.gt(0) ? `At most ${fmtPts(most)} points can be used on these bills` : "No points can be used on these bills", "points");
  return splitPoints(cfg, o.dues, points);
}

type PointsPayment = { documentId: number; contactId: number; locationId: number | null; points: Decimal; value: Decimal; at: Date; note: string;
  /** given back on a credit note, not spent */ back?: boolean; refType?: string | null; refId?: number | null };

/** One Points payment set fully against a document, and its entry in the points ledger. */
async function postPointsTx(tx: Tx, session: Session, o: PointsPayment) {
  const bid = session.business!.id;
  const [p] = await tx.insert(s.payments).values({
    businessId: bid, locationId: o.locationId, contactId: o.contactId, direction: o.back ? "out" : "in", isRefund: !!o.back, paymentMethodId: await pointsMethodTx(tx, bid), accountId: null,
    amount: o.value.toFixed(4), paidAt: o.at, note: o.note, refType: o.refType ?? null, refId: o.refId ?? null, createdBy: session.user.id,
  }).returning({ id: s.payments.id });
  await tx.insert(s.paymentAllocations).values({ paymentId: p!.id, documentId: o.documentId, amount: o.value.toFixed(4) });
  await tx.insert(s.loyaltyEntries).values({
    businessId: bid, contactId: o.contactId, kind: "redeem", points: (o.back ? o.points : o.points.neg()).toFixed(4), value: (o.back ? o.value.neg() : o.value).toFixed(4),
    sourceType: "payment", sourceId: p!.id, entryDate: localDay(o.at, session.business!.timeZone), note: o.back ? "Given back on a return" : null, createdBy: session.user.id,
  });
  return p!.id;
}

/** Spend checked points (checkPointsTx) on a bill. The caller refreshes paid_total and the bill's earned points. */
export const spendPointsTx = (tx: Tx, session: Session, o: Omit<PointsPayment, "note" | "back">) =>
  postPointsTx(tx, session, { ...o, note: `Paid with ${fmtPts(o.points)} points` });

/**
 * What a credit note on a bill is measured against: points still spent on it (`held` = their money value) and `worth` =
 * what has been paid for and not given back yet (the bill, less its other credit notes, less what is still owed).
 */
export async function pointsShareOf(tx: Tx, bid: number, saleId: number, exceptNoteId = 0) {
  const { points, value: held } = await pointsOnBill(tx, bid, saleId);
  const [r] = await tx.execute<{ due: string; worth: string }>(sql`
    select greatest(d.grand_total - d.paid_total, 0)::text as due,
           (d.grand_total - greatest(d.grand_total - d.paid_total, 0) - coalesce((select sum(r.grand_total) from documents r where r.parent_id = d.id and r.type = 'sale_return' and r.status = 'final' and r.id <> ${exceptNoteId}), 0))::text as worth
      from documents d where d.id = ${saleId} and d.business_id = ${bid}`);
  return { points, held, due: new Decimal(r?.due ?? 0), worth: Decimal.max(new Decimal(r?.worth ?? 0), 0) };
}

/**
 * A credit note gives value back on a bill that was partly paid with points: the same share of it goes back as points
 * (§6), and all that is left once the whole bill is given back. Call it before the note's credit is set against the bill.
 * `amount` = the note's value; `afterDue` = it first clears what is still owed, so only the rest is really given back.
 * Returns the money value given back as points.
 */
export async function returnPointsTx(tx: Tx, session: Session, o: { sale: { id: number; contactId: number | null; locationId: number | null }; noteId: number; noteNo: string | null; amount: Decimal.Value; afterDue?: boolean; at: Date; refType?: string | null; refId?: number | null }): Promise<Decimal> {
  const none = new Decimal(0);
  if (!o.sale.contactId) return none;
  const share = await pointsShareOf(tx, session.business!.id, o.sale.id, o.noteId);
  if (share.held.lte(0.004)) return none;
  const value = pointsPart(o.afterDue ? new Decimal(o.amount).minus(share.due) : o.amount, share.held, share.worth);
  if (value.lte(0.004)) return none;
  await lockPoints(tx, o.sale.contactId);
  const points = value.gte(share.held.minus(0.004)) ? share.points : share.points.mul(value).div(share.held).toDecimalPlaces(2);
  await postPointsTx(tx, session, { documentId: o.noteId, contactId: o.sale.contactId, locationId: o.sale.locationId, points, value, at: o.at, back: true, note: `${fmtPts(points)} points given back${o.noteNo ? ` on ${o.noteNo}` : ""}`, refType: o.refType, refId: o.refId });
  return value;
}

/**
 * The points side of a mirror payment (payment-reverse.ts): part or all of a Points payment is undone, so the points
 * move the other way, in proportion to what is still standing of that payment.
 */
export async function reversePointsTx(tx: Tx, session: Session, original: typeof s.payments.$inferSelect, mirrorId: number, amount: Decimal, at: Date, why: string) {
  const bid = session.business!.id;
  const [e] = await tx.execute<{ contact_id: number | null; points: string; value: string }>(sql`
    select max(contact_id)::int as contact_id, coalesce(sum(points), 0)::text as points, coalesce(sum(value), 0)::text as value from loyalty_entries
     where business_id = ${bid} and kind = 'redeem' and source_type = 'payment'
       and source_id in (select id from payments where business_id = ${bid} and (id = ${original.id} or refund_of_payment_id = ${original.id}))`);
  const value = new Decimal(e?.value ?? 0), points = new Decimal(e?.points ?? 0);
  if (!e?.contact_id || value.abs().lte(0.004)) return;
  await lockPoints(tx, e.contact_id);
  const back = amount.gte(value.abs().minus(0.004)) ? points.neg() : points.neg().mul(amount).div(value.abs()).toDecimalPlaces(2);
  await tx.insert(s.loyaltyEntries).values({
    businessId: bid, contactId: e.contact_id, kind: "redeem", points: back.toFixed(4), value: (value.gt(0) ? amount.neg() : amount).toFixed(4),
    sourceType: "payment", sourceId: mirrorId, entryDate: localDay(at, session.business!.timeZone), note: why.slice(0, 200), createdBy: session.user.id,
  });
}
