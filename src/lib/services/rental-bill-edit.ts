import "server-only";
import { and, eq, sql } from "drizzle-orm";
import { z } from "zod";
import Decimal from "decimal.js";
import * as s from "@/lib/db/schema";
import { AppError } from "@/lib/errors";
import { getDb } from "@/lib/db/client";
import { can, type Session } from "@/lib/auth/session";
import { inMyLocations } from "@/lib/auth/locations";
import { logEvent } from "@/lib/db/log";
import type { Tx } from "./stock";
import { editFinalSaleTx, paymentSchema, requireAccounts, saleSchema, saleTotalTx } from "./sale-post";
import { advancesFor, applyDeposits, depositUsedOn, refundDeposits, releaseDeposits, serviceProduct } from "./shop-common";
import { spendableWallet, spendWallet } from "./customer-balance";
import { refundContactTx } from "./settle-post";
import { refreshPaid } from "./documents";
import { finalBillEditState } from "./bill-edit-state";
import { addonsOf, applyDiscount, buildBill, event, linesOf, lockRental, moneyOf, products, type Rental } from "./rental";

/**
 * Edit bill on a rental that is billed (docs/modules/rental.md §Edit bill): correct the rent, late fee, damage and
 * discount. The rental's own figures change and the bill is built again from them, then the normal edit of a billed
 * invoice does the work (editFinalSaleTx: edit limit, returns, signed e-invoices, locked months, commission).
 *
 * Money: a lower total frees deposit money first — it is held again, to refund or use — and only then other payments,
 * which become the customer's advance. A higher total can be paid from the deposit still held and the customer's advance.
 */
const amount = z.coerce.number().min(0, "An amount can't be less than 0").max(1e11);
export const editRentalBillSchema = z.object({
  id: z.coerce.number().int(),
  /** the whole rent of each item (what interim bills charged is part of it), its late fee and damage / loss charge */
  lines: z.array(z.object({ lineId: z.coerce.number().int(), rent: amount, lateFee: amount, damage: amount })).min(1),
  /** damaged / missing add-on charges */
  addons: z.array(z.object({ id: z.coerce.number().int(), charge: amount })).default([]),
  /** left out = unchanged */
  discount: z.object({ type: z.enum(["fixed", "percentage"]), value: amount }).nullable().default(null),
  useDeposit: z.boolean().default(false), useAdvance: z.boolean().default(false),
  payments: z.array(paymentSchema).default([]),
  /** paid too much: hand it back now, by this method (null = the deposit stays held, the rest is the customer's advance) */
  giveBack: z.object({ paymentMethodId: z.coerce.number().int(), accountId: z.coerce.number().int().nullable().default(null) }).nullable().default(null),
  note: z.preprocess((v) => (v === "" ? null : v), z.string().trim().max(300).nullable()).default(null),
});
export type EditRentalBillInput = z.infer<typeof editRentalBillSchema>;

const same = (a: Decimal.Value, b: Decimal.Value) => new Decimal(a).minus(b).abs().lt(0.005);
const m2 = (v: Decimal.Value) => new Decimal(v).toFixed(2);

/** Everything up to saving: rights, the changed figures, the new bill and what happens to the money. Writes nothing. */
async function plan(tx: Tx, session: Session, input: EditRentalBillInput) {
  const bid = session.business!.id;
  const r = await lockRental(tx, session, input.id);
  if (!can(session, "sale.update")) throw new AppError("You need permission: sale.update (edit a billed invoice)");
  if ((r.status !== "returned" && r.status !== "closed") || !r.saleDocumentId) throw new AppError("Only a rental that is back and billed can be changed here", undefined, "CONFLICT");
  const [doc] = await tx.select().from(s.documents).where(and(eq(s.documents.id, r.saleDocumentId), eq(s.documents.businessId, bid))).for("update");
  if (!doc || doc.status !== "final") throw new AppError("This rental is not billed yet — use Bill & settle", undefined, "CONFLICT");

  const cur = await linesOf(tx, r.id), addons = await addonsOf(tx, r.id);
  const names = await products(tx, bid, cur.map((l) => l.productId));
  const ids = new Set(input.lines.map((l) => l.lineId));
  if (ids.size !== input.lines.length || ids.size !== cur.length || cur.some((l) => !ids.has(l.id)) || input.addons.some((a) => !addons.some((x) => x.id === a.id)))
    throw new AppError("The rental was changed meanwhile — reload it and try again", undefined, "CONFLICT");
  const said: string[] = [];
  const lines = cur.map((l) => {
    const n = input.lines.find((x) => x.lineId === l.id)!;
    const name = names.get(l.productId)?.name ?? "Item";
    const rent = !same(n.rent, l.rentAmount), late = !same(n.lateFee, l.lateFee), damage = !same(n.damage, l.damageCharge);
    if (rent) {
      if (!can(session, "rental.edit_price")) throw new AppError("Changing the rent needs permission: rental.edit_price", "lines");
      if (new Decimal(n.rent).lt(new Decimal(l.billedRent ?? 0).minus(0.005))) throw new AppError(`${name}: ${m2(l.billedRent ?? 0)} of the rent is already on interim bills — it can't be less than that`, "lines");
      said.push(`${name} rent ${m2(l.rentAmount)} → ${m2(n.rent)}`);
    }
    if (late) {
      if (!can(session, "rental.waive_late_fee")) throw new AppError("Changing a late fee needs permission: rental.waive_late_fee", "lines");
      said.push(`${name} late fee ${m2(l.lateFee)} → ${m2(n.lateFee)}`);
    }
    if (damage) {
      if (!can(session, "rental.charge_damage")) throw new AppError("Changing a damage charge needs permission: rental.charge_damage", "lines");
      said.push(`${name} damage ${m2(l.damageCharge)} → ${m2(n.damage)}`);
    }
    return { ...l, rentAmount: rent ? m2(n.rent) : l.rentAmount, lateFee: late ? m2(n.lateFee) : l.lateFee, damageCharge: damage ? m2(n.damage) : l.damageCharge, rentChanged: rent, lateChanged: late, changed: rent || late || damage };
  });
  const extras = addons.map((a) => {
    const n = input.addons.find((x) => x.id === a.id);
    if (!n || same(n.charge, a.charge)) return { ...a, changed: false };
    if (!can(session, "rental.charge_damage")) throw new AppError("Changing a damage charge needs permission: rental.charge_damage", "addons");
    said.push(`${a.name} charge ${m2(a.charge)} → ${m2(n.charge)}`);
    return { ...a, charge: m2(n.charge), changed: true };
  });
  // the discount
  const dType = input.discount && input.discount.value > 0 ? input.discount.type : null;
  const discChanged = !!input.discount && ((r.discountType && Number(r.discountValue) > 0 ? r.discountType : null) !== dType || !same(dType ? input.discount.value : 0, r.discountType ? r.discountValue : 0));
  if (discChanged) {
    if (!can(session, "rental.discount") && !can(session, "rental.edit_price")) throw new AppError("Changing the discount needs permission: rental.discount", "discount");
    if (dType === "percentage" && input.discount!.value > 100) throw new AppError("Discount can't be more than 100%", "discount");
  }
  const rr: Rental = discChanged ? { ...r, discountType: dType, discountValue: new Decimal(dType ? input.discount!.value : 0).toFixed(4) } : r;

  // the bill again from those figures; its number, date and everything else on it stay
  const svc = await serviceProduct(tx, bid, "rental_charge");
  const b = await buildBill(tx, bid, rr, lines, extras, svc.variationId);
  const sale = saleSchema.parse({ id: doc.id, status: "final", subType: "rental", contactId: doc.contactId, locationId: doc.locationId, priceGroupId: doc.priceGroupId, docDate: new Date(doc.docDate).toISOString(), referenceNo: doc.referenceNo, notes: doc.notes,
    shippingCharges: doc.shippingCharges ?? 0, otherCharges: doc.otherCharges ?? [], staffNote: doc.staffNote, lines: b.lines,
    ...(b.discount > 0 ? { discountType: "fixed", discountValue: b.discount } : { discountType: null, discountValue: 0 }), payments: input.payments });
  const total = new Decimal(await saleTotalTx(tx, session, sale, new Date(doc.docDate)));

  // the money
  const held = new Decimal((await moneyOf(tx, bid, r)).held);
  const wallet = Decimal.max(await spendableWallet(tx, r.contactId, "customer"), 0);
  const diff = total.minus(doc.paidTotal);
  const short = Decimal.max(diff, 0), over = Decimal.max(diff.neg(), 0);
  const mayDeposit = can(session, "rental.deposit_apply");
  const fromAdvance = input.useAdvance ? Decimal.min(wallet, short) : new Decimal(0);
  const fromDeposit = input.useDeposit && mayDeposit ? Decimal.min(held, short.minus(fromAdvance)) : new Decimal(0);
  const overDeposit = Decimal.min(over, await depositUsedOn(tx, bid, "rental", r.id, doc.id));
  return { r, doc, lines, extras, said, discChanged, dType, sale, total, held, wallet, mayDeposit, short, over, fromAdvance, fromDeposit, overDeposit };
}

/** What Edit bill would do. Nothing is saved. */
export async function previewRentalBillEdit(tx: Tx, session: Session, input: EditRentalBillInput) {
  const p = await plan(tx, session, { ...input, payments: [] });
  return {
    changed: p.said.length > 0 || p.discChanged, was: m2(p.doc.grandTotal), total: m2(p.total), paid: m2(p.doc.paidTotal),
    /** left to collect after what the ticks use */ due: m2(p.short.minus(p.fromAdvance).minus(p.fromDeposit)), short: m2(p.short),
    advance: m2(p.wallet), fromAdvance: m2(p.fromAdvance), deposit: p.mayDeposit ? m2(p.held) : "0.00", fromDeposit: m2(p.fromDeposit),
    over: m2(p.over), overDeposit: m2(p.overDeposit), overAdvance: m2(p.over.minus(p.overDeposit)),
  };
}

export async function editRentalBill(tx: Tx, session: Session, input: EditRentalBillInput) {
  const bid = session.business!.id;
  const p = await plan(tx, session, input); const { r, doc } = p;
  if (!p.said.length && !p.discChanged) throw new AppError("Nothing was changed on the bill");
  if (!input.note) throw new AppError("Say why the bill is changed", "note");
  const overAdvance = p.over.minus(p.overDeposit);
  if (input.giveBack) {
    if (p.overDeposit.gt(0.004) && !can(session, "rental.deposit_refund")) throw new AppError("Refunding the deposit needs permission: rental.deposit_refund");
    if (overAdvance.gt(0.004) && !can(session, "payment.refund")) throw new AppError("You need permission: payment.refund");
  }
  await requireAccounts(tx, bid, r.locationId, [...input.payments, ...(input.giveBack ? [input.giveBack] : [])]);

  // the rental's own figures: its page, reports and agreement read them
  for (const l of p.lines) if (l.changed) {
    await tx.update(s.rentalLines).set({ rentAmount: l.rentAmount, lateFee: l.lateFee, damageCharge: l.damageCharge, ...(l.rentChanged ? { priceOverride: l.rentAmount, overrideReason: input.note } : {}) }).where(eq(s.rentalLines.id, l.id));
    if (l.lateChanged) await shareLateFee(tx, l.id, l.lateFee);
  }
  for (const a of p.extras) if (a.changed) await tx.update(s.rentalOrderAddons).set({ charge: a.charge }).where(eq(s.rentalOrderAddons.id, a.id));
  if (p.discChanged) await applyDiscount(tx, session, r, { type: p.dType ?? "fixed", value: p.dType ? input.discount!.value : 0, reason: input.note });

  const advBefore = new Decimal((await advancesFor(tx, bid, "rental", r.id)).left);
  // paid too much: the deposit comes off the bill first and is held again; editFinalSaleTx frees the rest
  if (p.overDeposit.gt(0.004)) await releaseDeposits(tx, bid, "rental", r.id, doc.id, p.overDeposit);
  const res = await editFinalSaleTx(tx, session, p.sale, { covered: p.fromAdvance.plus(p.fromDeposit) });
  if (p.fromAdvance.gt(0.004)) { await spendWallet(tx, r.contactId, doc.id, p.fromAdvance, "customer", { refType: "rental", refIds: [r.id] }); await refreshPaid(tx, doc.id); }
  if (p.fromDeposit.gt(0.004)) await applyDeposits(tx, bid, "rental", r.id, doc.id, p.fromDeposit);

  let depositBack = new Decimal(0), advanceBack = new Decimal(0);
  const freed = new Decimal(res.keptAsAdvance);
  if (input.giveBack) {
    const how = input.giveBack;
    if (p.overDeposit.gt(0.004)) depositBack = await refundDeposits(tx, session, "rental", r.id, { amount: p.overDeposit, paymentMethodId: how.paymentMethodId, accountId: how.accountId, contactId: r.contactId, locationId: r.locationId });
    // the part that was this rental's advance is refunded on the rental, so its "advance left" stays right; the rest on the customer
    const mine = Decimal.max(Decimal.min(new Decimal((await advancesFor(tx, bid, "rental", r.id)).left).minus(Decimal.max(advBefore, 0)), freed), 0);
    for (const [amt, onRental] of [[mine, true], [freed.minus(mine), false]] as const) {
      if (amt.lte(0.004)) continue;
      const back = await refundContactTx(tx, session, { contactId: r.contactId, side: "customer", amount: amt.toDecimalPlaces(2).toNumber(), paymentMethodId: how.paymentMethodId, accountId: how.accountId, paidAt: new Date().toISOString(), referenceNo: null, note: `Refund — rental ${r.rentNo} · bill changed from ${m2(doc.grandTotal)} to ${m2(res.grandTotal)}`, documentId: null }, { locationId: r.locationId });
      if (onRental) await tx.update(s.payments).set({ refType: "rental", refId: r.id }).where(and(eq(s.payments.id, back.id), eq(s.payments.businessId, bid)));
      advanceBack = advanceBack.plus(amt);
    }
  }

  const m = await moneyOf(tx, bid, r);
  const depositHeld = input.giveBack ? new Decimal(0) : p.overDeposit, kept = freed.minus(advanceBack);
  const money = [p.fromAdvance.gt(0) ? `${m2(p.fromAdvance)} from the advance` : null, p.fromDeposit.gt(0) ? `${m2(p.fromDeposit)} from the deposit` : null,
    depositBack.gt(0) ? `deposit refunded ${m2(depositBack)}` : null, advanceBack.gt(0) ? `${m2(advanceBack)} given back` : null,
    depositHeld.gt(0) ? `${m2(depositHeld)} back to the deposit held` : null, kept.gt(0) ? `${m2(kept)} kept as advance` : null, Number(m.due ?? 0) > 0 ? `due ${m.due}` : null];
  await event(tx, session, r.id, "bill_edited", [`Bill ${res.docNo}: ${m2(doc.grandTotal)} → ${m2(res.grandTotal)}`, ...p.said, ...money, input.note].filter(Boolean).join(" · "), res.grandTotal);
  await logEvent(tx, { businessId: bid, userId: session.user.id, entity: "rental", entityId: r.id, action: "bill_edited", changes: { bill: res.docNo, from: m2(doc.grandTotal), to: m2(res.grandTotal), lines: p.said, reason: input.note } });
  // closed = nothing held: a deposit that is held again opens the rental until it is refunded; one used up closes it
  const holds = new Decimal(m.held).gt(0.005);
  if (r.status === "closed" && holds) await tx.update(s.rentalOrders).set({ status: "returned", closedAt: null, updatedAt: new Date() }).where(eq(s.rentalOrders.id, r.id));
  else if (r.status === "returned" && !holds) {
    await tx.update(s.rentalOrders).set({ status: "closed", closedAt: new Date(), updatedAt: new Date() }).where(eq(s.rentalOrders.id, r.id));
    await event(tx, session, r.id, "closed");
  }
  return { id: r.id, billId: doc.id, docNo: res.docNo, total: m2(res.grandTotal), due: m.due ?? "0.00", refunded: m2(depositBack.plus(advanceBack)), depositHeld: m2(depositHeld), kept: m2(kept) };
}

/** A line's new late fee on its bookings (each came back at its own time): in the same shares, the last takes the rest. */
async function shareLateFee(tx: Tx, lineId: number, fee: Decimal.Value) {
  const rows = await tx.select({ id: s.rentalBookings.id, fee: s.rentalBookings.lateFee }).from(s.rentalBookings).where(and(eq(s.rentalBookings.rentalLineId, lineId), eq(s.rentalBookings.status, "returned"))).orderBy(s.rentalBookings.id);
  const was = rows.reduce((a, b) => a.plus(b.fee), new Decimal(0));
  let left = new Decimal(fee);
  for (const [i, b] of rows.entries()) {
    const part = i === rows.length - 1 ? left : was.gt(0) ? new Decimal(fee).mul(b.fee).div(was).toDecimalPlaces(2) : new Decimal(0);
    await tx.update(s.rentalBookings).set({ lateFee: part.toFixed(4) }).where(eq(s.rentalBookings.id, b.id));
    left = left.minus(part);
  }
}

/** Is Edit bill offered on this rental, and if not, what locks it. */
export async function rentalBillEditState(session: Session, r: Pick<Rental, "status" | "saleDocumentId">) {
  if ((r.status !== "returned" && r.status !== "closed") || !r.saleDocumentId) return { can: false, why: null };
  return finalBillEditState(session, r.saleDocumentId);
}

/** The billed rental whose last bill this is, when this person may open it (its interim bills are not edited). */
export async function billRentalId(session: Session, documentId: number): Promise<number | null> {
  const [r] = await (await getDb()).select().from(s.rentalOrders).where(and(eq(s.rentalOrders.businessId, session.business!.id), eq(s.rentalOrders.saleDocumentId, documentId), sql`${s.rentalOrders.status} in ('returned', 'closed')`)).limit(1);
  return r && (can(session, "rental.view_all") || (can(session, "rental.view_own") && r.createdBy === session.user.id)) && inMyLocations(session, r.locationId) ? r.id : null;
}
