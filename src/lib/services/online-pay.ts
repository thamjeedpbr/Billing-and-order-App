import "server-only";
import { and, asc, eq, inArray, isNull, sql } from "drizzle-orm";
import Decimal from "decimal.js";
import { getDb, schema as s } from "@/lib/db/client";
import { open } from "@/lib/db/secret-box";
import type { Session } from "@/lib/auth/session";
import { AppError } from "@/lib/errors";
import { rzp, toSubunits, type RzpKeys, type RzpPayment } from "@/lib/razorpay";
import { refreshPaid } from "./documents";
import { settleContactTx } from "./settle-post";
import { issueAdvanceInvoiceTx } from "./advance-post";
import type { Tx } from "./stock";
import { logEvent } from "@/lib/db/log";

/**
 * docs/27 §7d — online payment with the shop's own Razorpay account: the posting side, shared by the Store API (pay,
 * check, webhook) and the staff screens (refund, cancel). A Razorpay payment becomes one `payments` row, method
 * "Razorpay", reference = Razorpay's payment id — once, whichever of the shop front's check and the webhook comes first
 * (the online payment row is locked, and Razorpay's payment id is unique per business). Refunds are a refund payment
 * row in the books at once and a `razorpay_refund` job that asks Razorpay (retried; a refund Razorpay refuses is taken
 * back off the books and shown on the order).
 */

export type Mode = "test" | "live";
export type PaymentAccount = typeof s.ecomPaymentAccounts.$inferSelect;
export type OnlinePayment = typeof s.ecomOnlinePayments.$inferSelect;
type Db = Awaited<ReturnType<typeof getDb>>;

export const REFUND_JOB = "razorpay_refund";

export async function paymentAccountOf(db: Tx | Db, businessId: number, mode: Mode): Promise<PaymentAccount | null> {
  const [a] = await (db as Db).select().from(s.ecomPaymentAccounts)
    .where(and(eq(s.ecomPaymentAccounts.businessId, businessId), eq(s.ecomPaymentAccounts.provider, "razorpay"), eq(s.ecomPaymentAccounts.mode, mode)));
  return a ?? null;
}

/** The keys to call Razorpay with; null when the saved secret can't be opened on this install (DB_CRED_KEY changed). */
export async function keysOf(a: PaymentAccount): Promise<RzpKeys | null> {
  // secrets are stored as "<sealed>|<last four>" (online-pay-settings.ts)
  try { return { keyId: a.keyId, keySecret: await open(a.keySecret.split("|")[0]!) }; } catch { return null; }
}

export async function webhookSecretOf(a: PaymentAccount): Promise<string | null> {
  if (!a.webhookSecret) return null;
  try { return await open(a.webhookSecret.split("|")[0]!); } catch { return null; }
}

/** The staff user online money is recorded under (`created_by` must be someone): the business's first active user. */
async function actorOf(tx: Tx, businessId: number): Promise<Session> {
  const [u] = await tx.select({ id: s.users.id }).from(s.users).where(and(eq(s.users.businessId, businessId), eq(s.users.isActive, true))).orderBy(asc(s.users.id)).limit(1);
  const [b] = await tx.select().from(s.businesses).where(eq(s.businesses.id, businessId));
  if (!u || !b) throw new AppError("This store can't take payments yet.");
  // a system posting: not tied to one shop, no staff permissions (the money goes to the account the admin set up)
  return { user: { id: u.id, defaultLocationId: null }, business: b, permissions: new Set(["location.access_all"]), denied: new Set<string>(), locationIds: [] } as unknown as Session;
}

/**
 * The "Razorpay" payment method (and a "Razorpay" bank-type account its money lands in until Razorpay pays the shop),
 * made the first time they are needed. Money in the day book shows under it; the payout to the bank is a transfer.
 */
export async function razorpayMethodTx(tx: Tx, businessId: number): Promise<{ methodId: number; accountId: number }> {
  const [m] = await tx.select({ id: s.paymentMethods.id, accountId: s.paymentMethods.defaultAccountId }).from(s.paymentMethods)
    .where(and(eq(s.paymentMethods.businessId, businessId), eq(s.paymentMethods.code, "razorpay"), isNull(s.paymentMethods.deletedAt)));
  if (m?.accountId) return { methodId: m.id, accountId: m.accountId };
  const [bank] = await tx.select({ id: s.accountTypes.id }).from(s.accountTypes).where(and(eq(s.accountTypes.businessId, businessId), eq(s.accountTypes.name, "Bank")));
  let [acc] = await tx.select({ id: s.paymentAccounts.id }).from(s.paymentAccounts).where(and(eq(s.paymentAccounts.businessId, businessId), eq(s.paymentAccounts.name, "Razorpay"), isNull(s.paymentAccounts.deletedAt)));
  if (!acc) [acc] = await tx.insert(s.paymentAccounts).values({ businessId, name: "Razorpay", accountTypeId: bank?.id ?? null, note: "Online payments taken through Razorpay, until Razorpay pays them out to the bank" }).returning({ id: s.paymentAccounts.id });
  if (m) {
    await tx.update(s.paymentMethods).set({ defaultAccountId: acc!.id }).where(eq(s.paymentMethods.id, m.id));
    return { methodId: m.id, accountId: acc!.id };
  }
  const [row] = await tx.insert(s.paymentMethods).values({
    businessId, name: "Razorpay", code: "razorpay", kind: "online", requiresReference: true, referenceLabel: "Razorpay payment id",
    allowedInPos: false, allowedInPurchase: false, isSystem: true, sortOrder: 7, defaultAccountId: acc!.id, accountTypeId: bank?.id ?? null,
  }).returning({ id: s.paymentMethods.id });
  return { methodId: row!.id, accountId: acc!.id };
}

const ORDER_OPEN = ["draft", "confirmed", "ready"];

/**
 * Record a Razorpay payment that Razorpay says is captured, for its online payment row. Idempotent: a second call
 * (the webhook after the shop front's check, or the other way round) finds it paid and does nothing.
 * Order: an advance on the order (on its bill when it is already billed). Bill: set against that bill (the rest stays
 * as an advance). Account: the customer's dues, oldest first, like a payment at the counter.
 */
export async function recordOnlinePaymentTx(tx: Tx, businessId: number, onlineId: number, p: RzpPayment): Promise<{ recorded: boolean; paymentId: number | null }> {
  const [op] = await tx.select().from(s.ecomOnlinePayments).where(and(eq(s.ecomOnlinePayments.id, onlineId), eq(s.ecomOnlinePayments.businessId, businessId))).for("update");
  if (!op) throw new AppError("No such online payment");
  if (op.status === "paid") return { recorded: false, paymentId: op.paymentId };
  if (p.status !== "captured") throw new AppError(`The payment is ${p.status} at Razorpay, not captured`);
  if (p.order_id !== op.rzpOrderId || p.amount !== toSubunits(op.amount) || p.currency !== op.currency) throw new AppError("This payment is for something else");
  const actor = await actorOf(tx, businessId);
  const { methodId, accountId } = await razorpayMethodTx(tx, businessId);
  const amount = new Decimal(op.amount);
  let paymentId: number;
  /** money no order or bill took, from a guest without a name on file */
  let nobodys = false;

  if (op.purpose === "order") {
    const [d] = await tx.select().from(s.documents).where(and(eq(s.documents.id, op.documentId!), eq(s.documents.businessId, businessId))).for("update");
    if (!d) throw new AppError("The order is gone");
    const [row] = await tx.insert(s.payments).values({
      businessId, locationId: d.locationId, contactId: op.contactId, direction: "in", paymentMethodId: methodId, accountId, amount: amount.toFixed(4),
      paidAt: new Date(), referenceNo: p.id, note: `Paid online${d.docNo ? ` for order ${d.docNo}` : ""}${p.method ? ` (${p.method})` : ""}`, createdBy: actor.user.id,
    }).returning({ id: s.payments.id });
    paymentId = row!.id;
    // an order still open takes it as its advance; billed, it goes on the bill's due; cancelled, it stays with the
    // customer (an advance) and is refunded below
    let target: number | null = null;
    if (ORDER_OPEN.includes(d.status)) target = d.id;
    else if (d.parentId) {
      const [bill] = await tx.select({ id: s.documents.id, due: sql<string>`(grand_total - paid_total)::text` }).from(s.documents).where(and(eq(s.documents.id, d.parentId), eq(s.documents.status, "final"))).for("update");
      if (bill && new Decimal(bill.due).gt(0.004)) target = bill.id;
    }
    if (target) {
      let put = amount;
      if (target !== d.id) { const [bill] = await tx.select({ due: sql<string>`(grand_total - paid_total)::text` }).from(s.documents).where(eq(s.documents.id, target)); put = Decimal.min(amount, bill!.due); }
      if (put.gt(0)) { await tx.insert(s.paymentAllocations).values({ paymentId, documentId: target, amount: put.toFixed(4) }); await refreshPaid(tx, target); }
      if (put.lt(amount)) nobodys = await isWalkIn(tx, op.contactId);
    } else nobodys = await isWalkIn(tx, op.contactId);
    // ZATCA Phase 2: whatever of it isn't on a bill (an open order's deposit, or kept by the customer) is an advance —
    // its advance tax invoice (docs/36 B2; only the part not set against a bill is invoiced)
    await issueAdvanceInvoiceTx(tx, actor, { paymentIds: [paymentId], what: d.docNo ? `order ${d.docNo}` : "order" });
    const meta = (d.meta ?? {}) as Record<string, unknown> & { online?: Record<string, unknown> };
    await tx.update(s.documents).set({ meta: { ...meta, online: { ...meta.online, paymentStatus: "paid" } }, updatedAt: new Date() }).where(eq(s.documents.id, d.id));
    await endUnpaidJobTx(tx, d.businessId, d.id);
  } else {
    const r = await settleContactTx(tx, actor, {
      contactId: op.contactId, direction: "in", amount: amount.toNumber(), paymentMethodId: methodId, accountId, paidAt: new Date().toISOString(),
      referenceNo: p.id, note: `Paid online${p.method ? ` (${p.method})` : ""}`,
      allocations: op.purpose === "bill" && op.documentId ? [{ documentId: op.documentId, amount: amount.toNumber() }] : null, applyTo: null,
    }, { anyBranch: true });
    paymentId = r.id;
  }
  await tx.update(s.ecomOnlinePayments).set({ status: "paid", rzpPaymentId: p.id, method: p.method ?? null, error: null, paymentId, paidAt: new Date() }).where(eq(s.ecomOnlinePayments.id, op.id));
  await logEvent(tx, { businessId, userId: null, entity: "payment", entityId: paymentId, action: "paid_online", changes: { purpose: op.purpose, documentId: op.documentId, amount: amount.toFixed(2), rzpPaymentId: p.id, mode: op.mode } });
  // paid for an order that was cancelled meanwhile: give it straight back
  if (op.purpose === "order") {
    const [d] = await tx.select({ status: s.documents.status }).from(s.documents).where(eq(s.documents.id, op.documentId!));
    if (d?.status === "cancelled") await requestRefundTx(tx, businessId, actor.user.id, op.id, null, "The order was cancelled before the payment came in");
    // already paid at the counter, by a guest on the walk-in customer: an advance there would belong to nobody
    else if (nobodys) await requestRefundTx(tx, businessId, actor.user.id, op.id, null, "The order was already paid at the shop");
  }
  return { recorded: true, paymentId };
}

const isWalkIn = async (tx: Tx, contactId: number) => !!(await tx.select({ d: s.contacts.isDefault }).from(s.contacts).where(eq(s.contacts.id, contactId)))[0]?.d;

/** What can still be refunded on an online payment, and the order allocation it may come out of. */
async function refundRoomTx(tx: Tx, op: OnlinePayment) {
  const [p] = await tx.select({ amount: s.payments.amount, opening: s.payments.openingAmount }).from(s.payments).where(eq(s.payments.id, op.paymentId!));
  const allocs = await tx.select({ documentId: s.paymentAllocations.documentId, amount: s.paymentAllocations.amount, type: s.documents.type, status: s.documents.status })
    .from(s.paymentAllocations).innerJoin(s.documents, eq(s.documents.id, s.paymentAllocations.documentId)).where(eq(s.paymentAllocations.paymentId, op.paymentId!));
  const [ref] = await tx.select({ n: sql<string>`coalesce(sum(amount), 0)::text` }).from(s.payments)
    .where(and(eq(s.payments.refundOfPaymentId, op.paymentId!), eq(s.payments.isRefund, true), isNull(s.payments.deletedAt)));
  const allocated = allocs.reduce((a, r) => a.plus(r.amount), new Decimal(0));
  const free = Decimal.max(new Decimal(p?.amount ?? 0).minus(p?.opening ?? 0).minus(allocated).minus(ref?.n ?? 0), 0);
  // an order not billed yet gives its advance back; money on a final bill needs a return (a credit note) first
  const fromOrders = allocs.filter((a) => a.type === "sales_order" && [...ORDER_OPEN, "cancelled"].includes(a.status));
  const room = fromOrders.reduce((x, a) => x.plus(a.amount), free);
  return { free, fromOrders, room };
}

/** How much of this online payment can be refunded now (0 when it isn't paid). */
export async function refundableTx(tx: Tx, op: OnlinePayment): Promise<Decimal> {
  if (op.status !== "paid" || !op.paymentId) return new Decimal(0);
  return (await refundRoomTx(tx, op)).room;
}

/**
 * Refund (part of) an online payment: `amount` null = all that can be. The money comes off the customer's advance
 * first, then off the unbilled order it was paid for; the refund row goes in the books now and Razorpay is asked by
 * the `razorpay_refund` job (run right after commit by the caller too, so staff see the answer).
 */
export async function requestRefundTx(tx: Tx, businessId: number, userId: number, onlineId: number, amount: Decimal | null, reason: string): Promise<{ refundPaymentId: number; amount: string } | null> {
  const [op] = await tx.select().from(s.ecomOnlinePayments).where(and(eq(s.ecomOnlinePayments.id, onlineId), eq(s.ecomOnlinePayments.businessId, businessId))).for("update");
  if (!op || op.status !== "paid" || !op.paymentId) throw new AppError("This online payment isn't paid");
  const { free, fromOrders, room } = await refundRoomTx(tx, op);
  const want = amount ?? room;
  if (want.lte(0.004)) { if (amount == null) return null; throw new AppError("Nothing left to refund on this payment"); }
  if (want.gt(room.plus(0.004))) throw new AppError(room.gt(0) ? `At most ${room.toFixed(2)} can be refunded now; the rest is on a bill — make a return for it first.` : "This payment is on a bill now — make a return for it first.", "amount");
  // off the advance first, then off the order(s)
  let left = Decimal.max(want.minus(free), 0);
  for (const a of fromOrders) {
    if (left.lte(0)) break;
    const take = Decimal.min(left, a.amount);
    const rest = new Decimal(a.amount).minus(take);
    if (rest.lte(0.004)) await tx.delete(s.paymentAllocations).where(and(eq(s.paymentAllocations.paymentId, op.paymentId), eq(s.paymentAllocations.documentId, a.documentId)));
    else await tx.update(s.paymentAllocations).set({ amount: rest.toFixed(4) }).where(and(eq(s.paymentAllocations.paymentId, op.paymentId), eq(s.paymentAllocations.documentId, a.documentId)));
    await refreshPaid(tx, a.documentId);
    left = left.minus(take);
  }
  const { methodId, accountId } = await razorpayMethodTx(tx, businessId);
  const [orig] = await tx.select({ locationId: s.payments.locationId }).from(s.payments).where(eq(s.payments.id, op.paymentId));
  const [row] = await tx.insert(s.payments).values({
    businessId, locationId: orig?.locationId ?? null, contactId: op.contactId, direction: "out", paymentMethodId: methodId, accountId, amount: want.toFixed(4),
    paidAt: new Date(), isRefund: true, refundOfPaymentId: op.paymentId, referenceNo: op.rzpPaymentId, note: `Refunded through Razorpay: ${reason}`.slice(0, 300), createdBy: userId,
  }).returning({ id: s.payments.id });
  const refunds = [...op.refunds, { paymentId: row!.id, amount: want.toFixed(2), status: "pending" as const, at: new Date().toISOString() }];
  await tx.update(s.ecomOnlinePayments).set({ refunds }).where(eq(s.ecomOnlinePayments.id, op.id));
  await tx.insert(s.jobs).values({ kind: REFUND_JOB, class: "light", payload: { onlineId: op.id, refundPaymentId: row!.id }, businessId, priority: 2, maxAttempts: 8, idempotencyKey: `rzp-refund:${businessId}:${row!.id}` }).onConflictDoNothing();
  await logEvent(tx, { businessId, userId, entity: "payment", entityId: row!.id, action: "refund_online", changes: { onlineId: op.id, amount: want.toFixed(2), reason } });
  return { refundPaymentId: row!.id, amount: want.toFixed(2) };
}

/** Every paid online payment for this order, refunded in full (cancelling it). Returns the refund rows made. */
export async function refundOrderOnlineTx(tx: Tx, businessId: number, userId: number, documentId: number, reason: string) {
  const ops = await tx.select({ id: s.ecomOnlinePayments.id }).from(s.ecomOnlinePayments)
    .where(and(eq(s.ecomOnlinePayments.businessId, businessId), eq(s.ecomOnlinePayments.documentId, documentId), eq(s.ecomOnlinePayments.purpose, "order"), eq(s.ecomOnlinePayments.status, "paid")));
  const out: Array<{ refundPaymentId: number; amount: string }> = [];
  for (const o of ops) { const r = await requestRefundTx(tx, businessId, userId, o.id, null, reason); if (r) out.push(r); }
  return out;
}

/** Ask Razorpay for refunds just recorded on an order; a blip is left to the razorpay_refund job. */
export async function sendOrderRefunds(businessId: number, documentId: number, made: Array<{ refundPaymentId: number }>) {
  if (!made.length) return;
  const db = await getDb();
  const ops = await db.select({ id: s.ecomOnlinePayments.id, refunds: s.ecomOnlinePayments.refunds }).from(s.ecomOnlinePayments).where(and(eq(s.ecomOnlinePayments.businessId, businessId), eq(s.ecomOnlinePayments.documentId, documentId)));
  for (const m of made) {
    const op = ops.find((x) => x.refunds.some((r) => r.paymentId === m.refundPaymentId));
    if (op) { try { await runRefund(businessId, op.id, m.refundPaymentId); } catch { /* the job retries */ } }
  }
}

/** What is paid online on this order and not refunded (for a cancel that must refund it). */
export async function onlinePaidOnOrder(tx: Tx, businessId: number, documentId: number): Promise<Decimal> {
  const ops = await tx.select().from(s.ecomOnlinePayments)
    .where(and(eq(s.ecomOnlinePayments.businessId, businessId), eq(s.ecomOnlinePayments.documentId, documentId), eq(s.ecomOnlinePayments.purpose, "order"), eq(s.ecomOnlinePayments.status, "paid")));
  let n = new Decimal(0);
  for (const o of ops) n = n.plus(await refundableTx(tx, o));
  return n;
}

/**
 * Billing an order paid online (sales-orders.ts): what was paid over the weighed bill is refunded through Razorpay or
 * kept as the customer's advance, as the shop's "When the bill is less" says (a walk-in's is always refunded). Returns the payment ids to keep.
 */
export async function keepExcessOf(tx: Tx, businessId: number, paymentIds: number[]): Promise<Set<number>> {
  if (!paymentIds.length) return new Set();
  const rows = await tx.select({ paymentId: s.ecomOnlinePayments.paymentId, whenLess: s.ecomPaymentAccounts.whenLess }).from(s.ecomOnlinePayments)
    .innerJoin(s.ecomPaymentAccounts, and(eq(s.ecomPaymentAccounts.businessId, s.ecomOnlinePayments.businessId), eq(s.ecomPaymentAccounts.mode, s.ecomOnlinePayments.mode)))
    .innerJoin(s.contacts, and(eq(s.contacts.id, s.ecomOnlinePayments.contactId), eq(s.contacts.isDefault, false)))
    .where(and(eq(s.ecomOnlinePayments.businessId, businessId), inArray(s.ecomOnlinePayments.paymentId, paymentIds)));
  return new Set(rows.filter((r) => r.whenLess === "keep").map((r) => r.paymentId!));
}

/** Refund rows billing just made against online payments (the excess over the bill): ask Razorpay for each. */
export async function onlineRefundsMadeTx(tx: Tx, businessId: number, rows: Array<{ id: number; refundOfPaymentId: number | null; amount: string }>) {
  for (const r of rows) {
    if (!r.refundOfPaymentId) continue;
    const [op] = await tx.select().from(s.ecomOnlinePayments).where(and(eq(s.ecomOnlinePayments.businessId, businessId), eq(s.ecomOnlinePayments.paymentId, r.refundOfPaymentId))).for("update");
    if (!op) continue;
    await tx.update(s.payments).set({ referenceNo: op.rzpPaymentId, note: "Paid online over the bill: refunded through Razorpay" }).where(eq(s.payments.id, r.id));
    await tx.update(s.ecomOnlinePayments).set({ refunds: [...op.refunds, { paymentId: r.id, amount: new Decimal(r.amount).toFixed(2), status: "pending", at: new Date().toISOString() }] }).where(eq(s.ecomOnlinePayments.id, op.id));
    await tx.insert(s.jobs).values({ kind: REFUND_JOB, class: "light", payload: { onlineId: op.id, refundPaymentId: r.id }, businessId, priority: 2, maxAttempts: 8, idempotencyKey: `rzp-refund:${businessId}:${r.id}` }).onConflictDoNothing();
  }
}

type JobRow = typeof s.jobs.$inferSelect;

/**
 * The `razorpay_refund` job: ask Razorpay to refund one refund row. Safe to repeat — Razorpay's refunds of the
 * payment are read first and one with this row's receipt counts as done. Refused for good (not a network blip): the
 * refund row is taken back off the books, so the money shows as the customer's advance again, and the order says why.
 */
export async function razorpayRefundJob(job: JobRow): Promise<{ done: true; result?: unknown }> {
  const raw = job as unknown as Record<string, unknown>;
  const businessId = Number(raw.businessId ?? raw.business_id);
  const attempts = Number(raw.attempts ?? 1), maxAttempts = Number(raw.maxAttempts ?? raw.max_attempts ?? 8);
  const p = job.payload as { onlineId?: number; refundPaymentId?: number };
  if (!businessId || !p?.onlineId || !p.refundPaymentId) return { done: true, result: { skipped: "bad payload" } };
  return runRefund(businessId, p.onlineId, p.refundPaymentId, attempts >= maxAttempts);
}

export async function runRefund(businessId: number, onlineId: number, refundPaymentId: number, lastTry = false): Promise<{ done: true; result?: unknown }> {
  const db = await getDb();
  const [op] = await db.select().from(s.ecomOnlinePayments).where(and(eq(s.ecomOnlinePayments.id, onlineId), eq(s.ecomOnlinePayments.businessId, businessId)));
  const entry = op?.refunds.find((r) => r.paymentId === refundPaymentId);
  if (!op || !entry || !op.rzpPaymentId) return { done: true, result: { skipped: "gone" } };
  if (entry.status !== "pending") return { done: true, result: { already: entry.status } };
  const acc = await paymentAccountOf(db, businessId, op.mode);
  const keys = acc ? await keysOf(acc) : null;
  const receipt = `r${refundPaymentId}`;
  const set = async (patch: Partial<typeof entry>, undo: boolean) => {
    await db.transaction(async (tx) => {
      const [cur] = await tx.select({ refunds: s.ecomOnlinePayments.refunds }).from(s.ecomOnlinePayments).where(eq(s.ecomOnlinePayments.id, op.id)).for("update");
      await tx.update(s.ecomOnlinePayments).set({ refunds: (cur?.refunds ?? []).map((r) => (r.paymentId === refundPaymentId ? { ...r, ...patch } : r)) }).where(eq(s.ecomOnlinePayments.id, op.id));
      if (undo) {
        await tx.update(s.payments).set({ deletedAt: new Date(), note: `Refund refused by Razorpay: ${patch.error ?? ""}`.slice(0, 300) }).where(eq(s.payments.id, refundPaymentId));
        await logEvent(tx, { businessId, userId: null, entity: "payment", entityId: refundPaymentId, action: "refund_online_failed", changes: { onlineId: op.id, error: patch.error } });
      }
    });
  };
  if (!keys) { await set({ status: "failed", error: "The Razorpay keys can't be read: save them again in Online store › Online payments" }, true); return { done: true, result: { error: "keys" } }; }
  const seen = await rzp.refunds(keys, op.rzpPaymentId);
  const had = seen.ok ? seen.data.items.find((r) => r.receipt === receipt) : undefined;
  if (had) { await set({ status: "sent", rzpRefundId: had.id }, false); return { done: true, result: { refund: had.id } }; }
  const r = await rzp.refund(keys, op.rzpPaymentId, { amount: toSubunits(entry.amount), receipt, notes: { refund_row: String(refundPaymentId) } });
  if (r.ok) { await set({ status: "sent", rzpRefundId: r.data.id }, false); return { done: true, result: { refund: r.data.id } }; }
  if (r.retry && !lastTry) throw new Error(r.error);
  await set({ status: "failed", error: r.error.slice(0, 300) }, true);
  return { done: true, result: { error: r.error } };
}

/**
 * Staff › online order › Refund (ecommerce.refund): `amount` of what was paid online for this order. Razorpay is asked
 * straight after (the job is the retry), so the answer shows at once.
 */
export async function refundForOrderTx(tx: Tx, session: Session, documentId: number, amount: Decimal, reason: string) {
  const bid = session.business!.id;
  const [d] = await tx.select({ id: s.documents.id }).from(s.documents).where(and(eq(s.documents.id, documentId), eq(s.documents.businessId, bid), eq(s.documents.type, "sales_order"))).for("update");
  if (!d) throw new AppError("Order not found");
  const ops = await tx.select().from(s.ecomOnlinePayments)
    .where(and(eq(s.ecomOnlinePayments.businessId, bid), eq(s.ecomOnlinePayments.documentId, documentId), eq(s.ecomOnlinePayments.status, "paid"))).orderBy(asc(s.ecomOnlinePayments.id));
  if (!ops.length) throw new AppError("Nothing was paid online for this order");
  let left = amount;
  const made: Array<{ onlineId: number; refundPaymentId: number; amount: string }> = [];
  for (const op of ops) {
    if (left.lte(0.004)) break;
    const room = await refundableTx(tx, op);
    const take = Decimal.min(room, left);
    if (take.lte(0.004)) continue;
    const r = await requestRefundTx(tx, bid, session.user.id, op.id, take, reason);
    if (r) { made.push({ onlineId: op.id, ...r }); left = left.minus(take); }
  }
  if (left.gt(0.004)) throw new AppError(made.length || amount.gt(left) ? `At most ${amount.minus(left).toFixed(2)} can be refunded now; the rest is on the bill — make a return for it first.` : "This payment is on the bill now — make a return for it first.", "amount");
  return made;
}

/** The online payments of an order, for the staff card. */
export async function onlinePaymentsOfOrder(businessId: number, documentId: number) {
  const db = await getDb();
  const rows = await db.select().from(s.ecomOnlinePayments)
    .where(and(eq(s.ecomOnlinePayments.businessId, businessId), eq(s.ecomOnlinePayments.documentId, documentId), eq(s.ecomOnlinePayments.purpose, "order"))).orderBy(asc(s.ecomOnlinePayments.id));
  const out = [];
  for (const r of rows) out.push({ ...r, refundable: r.status === "paid" ? (await db.transaction((tx) => refundableTx(tx, r))).toFixed(2) : "0.00" });
  return out;
}

/** docs/41 §5 — the job that drops a table's order still unpaid after 30 minutes. */
export const unpaidJobKey = (businessId: number, documentId: number) => `qr-unpaid:${businessId}:${documentId}`;
/** Paid, cancelled or paid to the staff instead: nothing left to drop. The job runner takes a few jobs at a time for every shop, so it shouldn't meet these. */
export async function endUnpaidJobTx(tx: Tx, businessId: number, documentId: number) {
  await tx.update(s.jobs).set({ status: "done", finishedAt: new Date() }).where(and(eq(s.jobs.idempotencyKey, unpaidJobKey(businessId, documentId)), eq(s.jobs.status, "queued")));
}
