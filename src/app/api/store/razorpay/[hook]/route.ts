import { and, eq, sql } from "drizzle-orm";
import { getDb, schema as s } from "@/lib/db/client";
import { withBusiness } from "@/lib/db/tenant";
import { isDesktop } from "@/lib/runtime";
import { validWebhookSignature, type RzpPayment, type RzpRefund } from "@/lib/razorpay";
import { keysOf, webhookSecretOf } from "@/lib/services/online-pay";
import { settleRzpPayment } from "@/lib/store/pay";

/**
 * docs/27 §7d — Razorpay's webhook for one shop: `/api/store/razorpay/<business id>.<token>` (Online store › Online
 * payments shows it). Signed with the shop's webhook secret (X-Razorpay-Signature = HMAC-SHA256 of the raw body).
 *   payment.captured / payment.authorized / order.paid — the payment is recorded (once: the shop front's check may
 *     have done it already)
 *   payment.failed — the order shows "Payment not done"
 *   refund.processed / refund.failed — what became of a refund
 * Always 200 for a signed call that was understood, or Razorpay retries; 5xx only when recording failed, so it does.
 */
export const dynamic = "force-dynamic";

type Body = { event?: string; payload?: { payment?: { entity?: RzpPayment }; refund?: { entity?: RzpRefund } } };

export async function POST(req: Request, { params }: { params: Promise<{ hook: string }> }) {
  if (isDesktop()) return new Response("Not found", { status: 404 });
  const m = /^(\d{1,12})\.([0-9a-z]{20,40})$/.exec((await params).hook);
  if (!m) return new Response("not found", { status: 404 });
  const businessId = Number(m[1]), token = m[2]!;
  const raw = await req.text();
  if (raw.length > 256 * 1024) return new Response("too large", { status: 413 });
  return withBusiness(businessId, async () => {
    const db = await getDb();
    const [acc] = await db.select().from(s.ecomPaymentAccounts).where(and(eq(s.ecomPaymentAccounts.businessId, businessId), eq(s.ecomPaymentAccounts.webhookToken, token)));
    if (!acc) return new Response("not found", { status: 404 });
    const secret = await webhookSecretOf(acc);
    if (!secret || !(await validWebhookSignature(secret, raw, req.headers.get("x-razorpay-signature")))) return new Response("forbidden", { status: 403 });
    let body: Body;
    try { body = JSON.parse(raw); } catch { return new Response("bad json", { status: 400 }); }
    const ev = body.event ?? "";
    const pay = body.payload?.payment?.entity;
    try {
      if (pay?.order_id && ["payment.captured", "payment.authorized", "order.paid", "payment.failed"].includes(ev)) {
        const [op] = await db.select({ id: s.ecomOnlinePayments.id, status: s.ecomOnlinePayments.status }).from(s.ecomOnlinePayments)
          .where(and(eq(s.ecomOnlinePayments.businessId, businessId), eq(s.ecomOnlinePayments.rzpOrderId, pay.order_id), eq(s.ecomOnlinePayments.mode, acc.mode)));
        if (op && op.status !== "paid") {
          const keys = await keysOf(acc);
          // a failed attempt doesn't undo a later success: only an unpaid row is marked failed
          if (keys) await settleRzpPayment(businessId, op.id, keys, pay);
        }
      }
      const ref = body.payload?.refund?.entity;
      if (ref?.id && (ev === "refund.processed" || ev === "refund.failed")) {
        const receipt = /^r(\d+)$/.exec(ref.receipt ?? "")?.[1];
        await db.execute(sql`update ecom_online_payments set refunds = (
            select coalesce(jsonb_agg(case when (e->>'rzpRefundId' = ${ref.id} or e->>'paymentId' = ${receipt ?? ""})
              then e || jsonb_build_object('rzpRefundId', ${ref.id}::text, 'processed', ${ev === "refund.processed"}) else e end), '[]'::jsonb)
            from jsonb_array_elements(refunds) e)
          where business_id = ${businessId} and rzp_payment_id = ${ref.payment_id}`);
      }
    } catch (e) {
      console.error("razorpay webhook", { businessId, event: ev, error: e instanceof Error ? e.message : String(e) });
      return new Response("retry", { status: 500 });
    }
    return new Response("ok", { status: 200 });
  });
}
