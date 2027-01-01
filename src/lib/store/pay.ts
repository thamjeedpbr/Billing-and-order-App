import "server-only";
import { and, desc, eq, sql } from "drizzle-orm";
import Decimal from "decimal.js";
import { getDb, schema as s } from "@/lib/db/client";
import { PUBLIC_TOKEN_RE } from "@/lib/db/tenant";
import { customerBalanceSql } from "@/lib/services/customer-balance";
import { autoAcceptOnline } from "@/lib/services/order-flow";
import { notifyOutsideOrder } from "@/lib/live";
import { keysOf, paymentAccountOf, recordOnlinePaymentTx, type Mode, type PaymentAccount } from "@/lib/services/online-pay";
import { rzp, toSubunits, validPaymentSignature, type RzpKeys, type RzpPayment } from "@/lib/razorpay";
import { readBody, StoreApiError, type StoreCtx } from "./api";
import { requireCustomer } from "./customers";

/**
 * docs/27 §7d — paying online from the shop front, with the shop's own Razorpay account (the keys of the store key's
 * mode: a test key only ever uses the test keys). The server makes the Razorpay order for its own amount (never the
 * shop front's), the shop front opens Razorpay's checkout with `pay`, and sends back what Razorpay gave it to
 * POST /pay/verify. The webhook (app/api/store/razorpay) records the same payment if the phone never comes back.
 */

const MIN = new Decimal(1); // Razorpay takes 1.00 at least

/** Who is paid: the parts of a StoreCtx that paying needs, so the QR menu (docs/41), which has no store key, can pay too. */
export type PayCtx = { businessId: number; mode: Mode; business: { currencyCode: string; name: string }; settings: { name: string } };
export type PayAccount = PaymentAccount & { keys: RzpKeys };

/** The shop's Razorpay account for this key's mode, when it can be used (connected, the secret readable). */
export async function storePayAccount(ctx: Pick<PayCtx, "businessId" | "mode">): Promise<(PaymentAccount & { keys: RzpKeys }) | null> {
  const a = await paymentAccountOf(await getDb(), ctx.businessId, ctx.mode);
  if (!a) return null;
  const keys = await keysOf(a);
  return keys ? { ...a, keys } : null;
}

/** What the shop front passes to Razorpay's checkout (docs/api/store-v1.md §10). */
export type PayOptions = {
  provider: "razorpay"; keyId: string; orderId: string; amount: number; currency: string; name: string; description: string;
  prefill: { name: string | null; contact: string | null; email: string | null };
};

type Start = { purpose: "order" | "bill" | "account"; documentId: number | null; contactId: number; amount: Decimal; receipt: string; description: string; /** instead of the customer's saved details (a QR guest never gets those back) */ prefill?: PayOptions["prefill"] };

/**
 * A Razorpay order for this amount, and its row here. An unpaid one made for the same thing and amount in the last
 * day is used again (a second tap, Try again), so the customer never has two open for one bill.
 */
export async function startPayment(ctx: PayCtx, acc: PayAccount, p: Start): Promise<PayOptions> {
  const amount = p.amount.toDecimalPlaces(2);
  if (amount.lt(MIN)) throw new StoreApiError(422, "NOTHING_TO_PAY", "There is nothing to pay online.");
  const db = await getDb();
  const op = s.ecomOnlinePayments;
  const [old] = await db.select().from(op).where(and(eq(op.businessId, ctx.businessId), eq(op.mode, ctx.mode), eq(op.purpose, p.purpose), eq(op.contactId, p.contactId),
    p.documentId ? eq(op.documentId, p.documentId) : sql`${op.documentId} is null`, eq(op.status, "created"), eq(op.amount, amount.toFixed(4)), sql`${op.createdAt} > now() - interval '1 day'`))
    .orderBy(desc(op.id)).limit(1);
  let orderId = old?.rzpOrderId;
  if (!orderId) {
    const r = await rzp.createOrder(acc.keys, { amount: toSubunits(amount.toFixed(2)), currency: ctx.business.currencyCode, receipt: p.receipt.slice(0, 40), notes: { purpose: p.purpose, ...(p.documentId ? { document: String(p.documentId) } : {}) } });
    if (!r.ok) {
      console.error("razorpay order", { businessId: ctx.businessId, status: r.status, error: r.error });
      throw new StoreApiError(502, "PAYMENT_UNAVAILABLE", "Online payment isn't working just now. Try again in a minute.");
    }
    orderId = r.data.id;
    await db.insert(op).values({ businessId: ctx.businessId, mode: ctx.mode, purpose: p.purpose, documentId: p.documentId, contactId: p.contactId, rzpOrderId: orderId, amount: amount.toFixed(4), currency: ctx.business.currencyCode });
  }
  const [c] = p.prefill ? [] : await db.select({ name: s.contacts.displayName, mobile: s.contacts.mobile, email: s.contacts.email }).from(s.contacts).where(eq(s.contacts.id, p.contactId));
  return {
    provider: "razorpay", keyId: acc.keyId, orderId, amount: toSubunits(amount.toFixed(2)), currency: ctx.business.currencyCode,
    name: ctx.settings.name || ctx.business.name, description: p.description,
    prefill: p.prefill ?? { name: c?.name ?? null, contact: c?.mobile ?? null, email: c?.email ?? null },
  };
}

const ORDER_PAYABLE = ["draft", "confirmed", "ready"];

/** The online order's Razorpay order, for its unpaid amount. Used right after POST /orders and by Try again. */
export async function startOrderPayment(ctx: StoreCtx, documentId: number): Promise<PayOptions> {
  const acc = await storePayAccount(ctx);
  if (!acc || !acc.onCheckout) throw new StoreApiError(422, "PAYMENT_UNAVAILABLE", "This store doesn't take payment online.");
  const db = await getDb();
  const [d] = await db.select().from(s.documents).where(and(eq(s.documents.id, documentId), eq(s.documents.businessId, ctx.businessId)));
  if (!d || !ORDER_PAYABLE.includes(d.status)) throw new StoreApiError(409, "NOT_PAYABLE", "This order can't be paid now.");
  if ((d.meta as { online?: { payment?: string } } | null)?.online?.payment !== "online") throw new StoreApiError(409, "NOT_PAYABLE", "This order is paid on delivery or at pickup.");
  const due = new Decimal(d.grandTotal).minus(d.paidTotal);
  if (due.lt(MIN)) throw new StoreApiError(409, "ALREADY_PAID", "This order is paid.");
  return startPayment(ctx, acc, { purpose: "order", documentId: d.id, contactId: d.contactId!, amount: due, receipt: `order-${d.docNo ?? d.id}`, description: d.docNo ? `Order ${d.docNo}` : "Online order" });
}

/** POST /me/bills/{id}/pay — pay one of the signed-in customer's bills online, for what is due on it. */
export async function payBill(ctx: StoreCtx, req: Request, publicId: string) {
  const me = await requireCustomer(ctx, req);
  if (!ctx.settings.accountBills) throw new StoreApiError(404, "NOT_FOUND", "This shop doesn't show bills online.");
  const acc = await storePayAccount(ctx);
  if (!acc || !acc.onBills) throw new StoreApiError(422, "PAYMENT_UNAVAILABLE", "This shop doesn't take bill payments online.");
  if (!PUBLIC_TOKEN_RE.test(publicId)) throw new StoreApiError(404, "NOT_FOUND", "No such bill.");
  const db = await getDb();
  const [d] = await db.select().from(s.documents).where(and(eq(s.documents.publicId, publicId), eq(s.documents.businessId, ctx.businessId), eq(s.documents.contactId, me.contactId), eq(s.documents.type, "sale"), eq(s.documents.status, "final")));
  if (!d) throw new StoreApiError(404, "NOT_FOUND", "No such bill.");
  const due = new Decimal(d.grandTotal).minus(d.paidTotal);
  if (due.lt(MIN)) throw new StoreApiError(409, "ALREADY_PAID", "This bill is paid.");
  return { pay: await startPayment(ctx, acc, { purpose: "bill", documentId: d.id, contactId: me.contactId, amount: due, receipt: `bill-${d.docNo ?? d.id}`, description: d.docNo ? `Bill ${d.docNo}` : "Bill" }) };
}

/** POST /me/account/pay — pay everything the customer owes (the To pay card); it clears the oldest bills first. */
export async function payAccount(ctx: StoreCtx, req: Request) {
  const me = await requireCustomer(ctx, req);
  if (!ctx.settings.accountBills) throw new StoreApiError(404, "NOT_FOUND", "This shop doesn't show bills online.");
  const acc = await storePayAccount(ctx);
  if (!acc || !acc.onBills) throw new StoreApiError(422, "PAYMENT_UNAVAILABLE", "This shop doesn't take bill payments online.");
  const db = await getDb();
  const [r] = await db.execute<{ balance: string }>(sql`select ${customerBalanceSql(me.contactId)}::text as balance`);
  const due = Decimal.max(new Decimal(r?.balance ?? 0), 0);
  if (due.lt(MIN)) throw new StoreApiError(409, "ALREADY_PAID", "Nothing is due.");
  return { pay: await startPayment(ctx, acc, { purpose: "account", documentId: null, contactId: me.contactId, amount: due, receipt: `account-${me.contactId}`, description: "Account payment" }) };
}

/** Take a Razorpay payment Razorpay says is authorized or captured: capture it when needed, then record it once. */
export async function settleRzpPayment(businessId: number, onlineId: number, keys: RzpKeys, p: RzpPayment): Promise<"paid" | "failed" | "pending"> {
  const db = await getDb();
  let pay = p;
  if (pay.status === "authorized") {
    const c = await rzp.capture(keys, pay.id, pay.amount, pay.currency);
    if (!c.ok) { if (c.retry) return "pending"; throw new StoreApiError(502, "PAYMENT_CHECK_FAILED", `Razorpay didn't take the payment: ${c.error}`); }
    pay = c.data;
  }
  if (pay.status === "captured") {
    await db.transaction((tx) => recordOnlinePaymentTx(tx, businessId, onlineId, pay));
    const [op] = await db.select({ purpose: s.ecomOnlinePayments.purpose, id: s.ecomOnlinePayments.documentId }).from(s.ecomOnlinePayments).where(eq(s.ecomOnlinePayments.id, onlineId));
    if (op?.purpose === "order" && op.id) {
      await autoAcceptOnline(businessId, op.id);
      const [d] = await db.select({ locationId: s.documents.locationId }).from(s.documents).where(eq(s.documents.id, op.id));
      if (d?.locationId) await notifyOutsideOrder(businessId, d.locationId); // the shop's screens show it paid (a QR order starts to ring now)
    }
    return "paid";
  }
  if (pay.status === "failed") {
    await db.update(s.ecomOnlinePayments).set({ status: "failed", rzpPaymentId: null, error: (pay.error_description ?? "Payment failed").slice(0, 300) })
      .where(and(eq(s.ecomOnlinePayments.id, onlineId), sql`${s.ecomOnlinePayments.status} <> 'paid'`));
    return "failed";
  }
  return "pending";
}

/**
 * What Razorpay's window gave the phone: the signature proves it came from there; the payment is then read back from
 * Razorpay and recorded. Safe to send twice. `documentId` = it must be for this order.
 */
export async function confirmPayment(ctx: PayCtx, v: { orderId: string; paymentId: string; signature: string }, documentId?: number): Promise<{ op: typeof s.ecomOnlinePayments.$inferSelect; status: "paid" | "failed" | "pending" }> {
  const db = await getDb();
  const [op] = await db.select().from(s.ecomOnlinePayments).where(and(eq(s.ecomOnlinePayments.rzpOrderId, v.orderId), eq(s.ecomOnlinePayments.businessId, ctx.businessId), eq(s.ecomOnlinePayments.mode, ctx.mode)));
  if (!op || (documentId && op.documentId !== documentId)) throw new StoreApiError(404, "NOT_FOUND", "No such payment.");
  if (op.status === "paid") return { op, status: "paid" };
  const acc = await storePayAccount(ctx);
  if (!acc) throw new StoreApiError(422, "PAYMENT_UNAVAILABLE", "This store doesn't take payment online.");
  if (!(await validPaymentSignature(acc.keys.keySecret, v.orderId, v.paymentId, v.signature))) throw new StoreApiError(400, "BAD_SIGNATURE", "This payment can't be confirmed: the signature doesn't match.", "razorpaySignature");
  const r = await rzp.payment(acc.keys, v.paymentId);
  if (!r.ok) throw new StoreApiError(502, "PAYMENT_CHECK_FAILED", "Razorpay can't be reached to confirm the payment. It will show as paid within a few minutes.");
  if (r.data.order_id !== v.orderId) throw new StoreApiError(400, "BAD_FIELD", "This payment is for another order.", "razorpayPaymentId");
  return { op, status: await settleRzpPayment(ctx.businessId, op.id, acc.keys, r.data) };
}

/**
 * Ask Razorpay whether an order was paid after all (the phone never came back, no webhook), and record it if so.
 * "unknown" = Razorpay can't say now: neither take money again nor drop the order.
 */
export async function recheckOrderPayment(businessId: number, documentId: number): Promise<"paid" | "unpaid" | "unknown"> {
  const db = await getDb();
  const ops = await db.select().from(s.ecomOnlinePayments).where(and(eq(s.ecomOnlinePayments.businessId, businessId), eq(s.ecomOnlinePayments.documentId, documentId), eq(s.ecomOnlinePayments.purpose, "order")));
  if (ops.some((o) => o.status === "paid")) return "paid";
  let sure = true;
  for (const op of ops) {
    const acc = await storePayAccount({ businessId, mode: op.mode });
    if (!acc) { sure = false; continue; }
    const r = await rzp.orderPayments(acc.keys, op.rzpOrderId);
    if (!r.ok) { sure = false; continue; }
    const p = r.data.items.find((x) => x.status === "captured") ?? r.data.items.find((x) => x.status === "authorized");
    if (!p) continue;
    try { if ((await settleRzpPayment(businessId, op.id, acc.keys, p)) === "paid") return "paid"; } catch (e) { console.error("razorpay recheck", { businessId, documentId, error: e instanceof Error ? e.message : String(e) }); }
    sure = false;
  }
  return sure ? "unpaid" : "unknown";
}

/**
 * POST /pay/verify — after Razorpay's checkout says it is paid: { razorpayOrderId, razorpayPaymentId,
 * razorpaySignature }. The signature proves it came from Razorpay's window; the payment is then read back from
 * Razorpay and recorded. Safe to send twice.
 */
export async function verifyPayment(ctx: StoreCtx, req: Request) {
  const body = await readBody(req);
  const str = (k: string, re: RegExp) => {
    const v = body[k];
    if (typeof v !== "string" || !re.test(v)) throw new StoreApiError(400, "BAD_FIELD", `Send ${k} as Razorpay gave it`, k);
    return v;
  };
  const orderId = str("razorpayOrderId", /^order_[A-Za-z0-9]{6,40}$/);
  const paymentId = str("razorpayPaymentId", /^pay_[A-Za-z0-9]{6,40}$/);
  const signature = str("razorpaySignature", /^[0-9a-fA-F]{64}$/);
  const { op, status } = await confirmPayment(ctx, { orderId, paymentId, signature });
  const db = await getDb();
  const [d] = op.documentId ? await db.select({ publicId: s.documents.publicId, type: s.documents.type }).from(s.documents).where(eq(s.documents.id, op.documentId)) : [];
  const [cur] = await db.select({ error: s.ecomOnlinePayments.error }).from(s.ecomOnlinePayments).where(eq(s.ecomOnlinePayments.id, op.id));
  return {
    status, purpose: op.purpose, amount: new Decimal(op.amount).toFixed(ctx.business.currencyPrecision),
    orderId: op.purpose === "order" ? d?.publicId ?? null : null, billId: op.purpose === "bill" ? d?.publicId ?? null : null,
    error: status === "failed" ? cur?.error ?? "The payment didn't go through." : null,
  };
}

/** The online-payment part of an order the customer sees (GET /orders/{id}). */
export async function orderPaymentOut(ctx: StoreCtx, d: { id: number; status: string; grandTotal: string; paidTotal: string; meta: unknown }) {
  const online = (d.meta as { online?: { payment?: string } } | null)?.online?.payment === "online";
  if (!online) return { paymentStatus: null, paidOnline: null, canPay: false };
  const db = await getDb();
  const ops = await db.select().from(s.ecomOnlinePayments).where(and(eq(s.ecomOnlinePayments.businessId, ctx.businessId), eq(s.ecomOnlinePayments.documentId, d.id), eq(s.ecomOnlinePayments.purpose, "order"))).orderBy(desc(s.ecomOnlinePayments.id));
  const paid = ops.filter((o) => o.status === "paid");
  const dp = ctx.business.currencyPrecision;
  const refunded = paid.flatMap((o) => o.refunds).filter((r) => r.status !== "failed").reduce((a, r) => a.plus(r.amount), new Decimal(0));
  const paidAmt = paid.reduce((a, o) => a.plus(o.amount), new Decimal(0));
  const due = new Decimal(d.grandTotal).minus(d.paidTotal);
  const status = paid.length ? (refunded.gte(paidAmt.minus(0.004)) ? "refunded" : "paid") : ops[0]?.status === "failed" ? "failed" : "pending";
  const last = paid[0];
  return {
    paymentStatus: status,
    paidOnline: last ? { amount: money(paidAmt, dp), refunded: refunded.gt(0) ? money(refunded, dp) : null, method: last.method, at: (last.paidAt ?? last.createdAt).toISOString(), reference: last.rzpPaymentId } : null,
    canPay: ORDER_PAYABLE.includes(d.status) && due.gte(MIN) && !paid.length,
  };
}

const money = (v: Decimal.Value, dp: number) => new Decimal(v).toFixed(dp);
