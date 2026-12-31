import type { PayOptions } from "@/lib/store/pay";

/** docs/41 §5 — Razorpay's own payment window over the menu. Card and UPI details are typed there, never on our page. */
export type Paid = { orderId: string; paymentId: string; signature: string };
type Answer = { razorpay_order_id: string; razorpay_payment_id: string; razorpay_signature: string };
type Razorpay = new (o: Record<string, unknown>) => { open: () => void };
declare global { interface Window { Razorpay?: Razorpay } }

let loading: Promise<Razorpay> | null = null;
/** Their script, fetched once and only when somebody pays online. */
export function loadCheckout(): Promise<Razorpay> {
  if (window.Razorpay) return Promise.resolve(window.Razorpay);
  loading ??= new Promise<Razorpay>((done, fail) => {
    const el = document.createElement("script");
    el.src = "https://checkout.razorpay.com/v1/checkout.js"; el.async = true;
    el.onload = () => (window.Razorpay ? done(window.Razorpay) : fail(new Error("no Razorpay")));
    el.onerror = () => { el.remove(); fail(new Error("not loaded")); };
    document.head.appendChild(el);
  }).catch((e) => { loading = null; throw e; });
  return loading;
}

/** Opens the window; resolves with what it says was paid, or null when the guest closed it. Throws when it can't open. */
export async function openCheckout(p: PayOptions, color: string): Promise<Paid | null> {
  const Window = await loadCheckout();
  return new Promise((done) => {
    new Window({
      key: p.keyId, order_id: p.orderId, amount: p.amount, currency: p.currency, name: p.name, description: p.description, theme: { color },
      prefill: { ...(p.prefill.name ? { name: p.prefill.name } : {}), ...(p.prefill.contact ? { contact: p.prefill.contact } : {}) },
      handler: (r: Answer) => done({ orderId: r.razorpay_order_id, paymentId: r.razorpay_payment_id, signature: r.razorpay_signature }),
      modal: { ondismiss: () => done(null), confirm_close: true },
    }).open();
  });
}
