import "server-only";

/**
 * docs/27 §7d — the few Razorpay REST calls the store needs, with the shop's own keys (basic auth). Plain fetch, so it
 * runs on Workers and Node alike; tests stub `fetch`. Amounts go to Razorpay in the currency's smallest unit (paise).
 *   https://razorpay.com/docs/api/orders/ · /payments/ · /refunds/ · /payments/payment-gateway/web-integration/standard/
 */
const API = "https://api.razorpay.com/v1";

export type RzpKeys = { keyId: string; keySecret: string };
export type RzpResult<T> = { ok: true; data: T } | { ok: false; status: number; error: string; retry: boolean };

export type RzpOrder = { id: string; amount: number; currency: string; status: string; receipt?: string | null };
export type RzpPayment = { id: string; order_id: string | null; amount: number; currency: string; status: "created" | "authorized" | "captured" | "refunded" | "failed"; method?: string; error_description?: string | null; amount_refunded?: number };
export type RzpRefund = { id: string; payment_id: string; amount: number; status: "pending" | "processed" | "failed"; receipt?: string | null };

async function call<T>(keys: RzpKeys, method: "GET" | "POST", path: string, body?: Record<string, unknown>): Promise<RzpResult<T>> {
  let res: Response;
  try {
    res = await fetch(`${API}${path}`, {
      method,
      headers: { authorization: `Basic ${btoa(`${keys.keyId}:${keys.keySecret}`)}`, ...(body ? { "content-type": "application/json" } : {}) },
      body: body ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(15_000),
    });
  } catch (e) {
    return { ok: false, status: 0, error: `Razorpay can't be reached (${e instanceof Error ? e.message : "network"})`, retry: true };
  }
  const json = (await res.json().catch(() => null)) as (T & { error?: { description?: string; code?: string } }) | null;
  if (res.ok && json) return { ok: true, data: json };
  const why = json?.error?.description || `HTTP ${res.status}`;
  return { ok: false, status: res.status, error: res.status === 401 ? "The key ID or key secret is wrong (Razorpay said: authentication failed)" : why, retry: res.status >= 500 || res.status === 429 };
}

/** The smallest unit: ₹642.50 → 64250. Razorpay's zero-decimal currencies don't matter here (INR and similar). */
export const toSubunits = (amount: string | number, precision = 2) => Math.round(Number(amount) * 10 ** precision);
export const fromSubunits = (n: number, precision = 2) => (n / 10 ** precision).toFixed(precision);

export const rzp = {
  /** Check the keys: any authenticated read. */
  check: (k: RzpKeys) => call<{ items: unknown[] }>(k, "GET", "/payments?count=1"),
  createOrder: (k: RzpKeys, p: { amount: number; currency: string; receipt: string; notes?: Record<string, string> }) => call<RzpOrder>(k, "POST", "/orders", p),
  orderPayments: (k: RzpKeys, orderId: string) => call<{ items: RzpPayment[] }>(k, "GET", `/orders/${encodeURIComponent(orderId)}/payments`),
  payment: (k: RzpKeys, paymentId: string) => call<RzpPayment>(k, "GET", `/payments/${encodeURIComponent(paymentId)}`),
  capture: (k: RzpKeys, paymentId: string, amount: number, currency: string) => call<RzpPayment>(k, "POST", `/payments/${encodeURIComponent(paymentId)}/capture`, { amount, currency }),
  refund: (k: RzpKeys, paymentId: string, p: { amount: number; receipt: string; notes?: Record<string, string> }) => call<RzpRefund>(k, "POST", `/payments/${encodeURIComponent(paymentId)}/refund`, { ...p, speed: "normal" }),
  refunds: (k: RzpKeys, paymentId: string) => call<{ items: RzpRefund[] }>(k, "GET", `/payments/${encodeURIComponent(paymentId)}/refunds?count=100`),
};

async function hmacHex(secret: string, text: string): Promise<string> {
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const mac = new Uint8Array(await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(text)));
  return Array.from(mac, (x) => x.toString(16).padStart(2, "0")).join("");
}

function sameHex(a: string, b: string): boolean {
  const x = a.toLowerCase(), y = b.toLowerCase();
  if (x.length !== y.length) return false;
  let diff = 0;
  for (let i = 0; i < x.length; i++) diff |= x.charCodeAt(i) ^ y.charCodeAt(i);
  return diff === 0;
}

/** Checkout's success handler: razorpay_signature = HMAC-SHA256(order_id + "|" + payment_id, key secret). */
export async function validPaymentSignature(keySecret: string, orderId: string, paymentId: string, signature: string): Promise<boolean> {
  if (!signature || !/^[0-9a-f]{64}$/i.test(signature)) return false;
  return sameHex(await hmacHex(keySecret, `${orderId}|${paymentId}`), signature);
}

/** Webhooks: X-Razorpay-Signature = HMAC-SHA256(raw body, webhook secret). */
export async function validWebhookSignature(webhookSecret: string, raw: string, signature: string | null): Promise<boolean> {
  if (!signature || !/^[0-9a-f]{64}$/i.test(signature)) return false;
  return sameHex(await hmacHex(webhookSecret, raw), signature);
}

/** Key IDs look like rzp_test_… / rzp_live_…; the mode must match the row they are saved on. */
export const keyIdMode = (keyId: string): "test" | "live" | null => (/^rzp_test_[A-Za-z0-9]{6,40}$/.test(keyId) ? "test" : /^rzp_live_[A-Za-z0-9]{6,40}$/.test(keyId) ? "live" : null);
