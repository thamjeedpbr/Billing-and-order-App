import Decimal from "decimal.js";
import type { StoreSettings } from "./rules";

/**
 * docs/27 §7 / §7b — the online order's rules that the Store API, the shop front and the tests share. Pure: no
 * database, no "server-only", nothing kept per request (safe at module scope on Workers).
 */

export const ORDER = {
  /** lines in one cart */
  maxLines: 50,
  /** the customer's note to the shop */
  maxNote: 300,
  /** guest orders (no code) one number may place in an hour */
  guestPerPhoneHour: 3,
  /** guest orders from one connection in 24 hours */
  guestPerIpDay: 10,
  /** a retry with the same Idempotency-Key within this long gets the same order back */
  idempotencyKey: /^[A-Za-z0-9_-]{8,64}$/,
} as const;

export type OrderType = "delivery" | "pickup";
export type CartItem = { variationId: number; quantity: string };
export type Problem = { field: string; message: string };

/** `items: [{ variationId, quantity }]` → the cart, or what is wrong with it. The same variation twice is added up. */
export function parseCart(v: unknown): { ok: true; items: CartItem[] } | { ok: false; problem: Problem } {
  if (!Array.isArray(v) || !v.length) return { ok: false, problem: { field: "items", message: "The cart is empty" } };
  if (v.length > ORDER.maxLines) return { ok: false, problem: { field: "items", message: `${ORDER.maxLines} lines at most in one order` } };
  const byId = new Map<number, Decimal>();
  for (const [i, x] of v.entries()) {
    const it = (x ?? {}) as Record<string, unknown>;
    const id = Number(it.variationId);
    if (!Number.isInteger(id) || id < 1) return { ok: false, problem: { field: `items.${i}.variationId`, message: "variationId must be a variation's id" } };
    let q: Decimal;
    try { q = new Decimal(typeof it.quantity === "number" || typeof it.quantity === "string" ? it.quantity : NaN); } catch { q = new Decimal(NaN); }
    if (!q.isFinite() || q.lte(0) || q.gt(100_000)) return { ok: false, problem: { field: `items.${i}.quantity`, message: "quantity must be a number above 0" } };
    if (q.decimalPlaces() > 3) return { ok: false, problem: { field: `items.${i}.quantity`, message: "quantity has 3 decimals at most" } };
    byId.set(id, (byId.get(id) ?? new Decimal(0)).plus(q));
  }
  return { ok: true, items: [...byId].map(([variationId, q]) => ({ variationId, quantity: q.toString() })) };
}

/** The delivery charge on `subtotal`: nothing for pickup, nothing at or above "free above". */
export function deliveryChargeFor(type: OrderType, d: StoreSettings["delivery"], subtotal: Decimal.Value): Decimal {
  if (type !== "delivery") return new Decimal(0);
  if (d.freeAbove && new Decimal(subtotal).gte(d.freeAbove)) return new Decimal(0);
  return new Decimal(d.charge || 0);
}

/** How much is missing to reach the minimum order (delivery only), or null when there is enough. */
export function shortOfMinimum(type: OrderType, d: StoreSettings["delivery"], subtotal: Decimal.Value): Decimal | null {
  if (type !== "delivery" || !d.minOrder) return null;
  const short = new Decimal(d.minOrder).minus(subtotal);
  return short.gt(0) ? short : null;
}

/** May this store take orders of this kind with or without a code? (null = yes, else the error) */
export function checkoutRefusal(mode: StoreSettings["checkout"], signedIn: boolean): { code: string; message: string } | null {
  if (!signedIn && mode === "signin") return { code: "GUEST_CHECKOUT_OFF", message: "This store takes orders from signed-in customers only. Sign in with the WhatsApp code first." };
  return null;
}

// ── What the customer sees of an order ─────────────────────────────────────────────────────────────────────────────

export const CUSTOMER_STATUSES = ["placed", "confirmed", "ready", "billed", "delivered", "cancelled"] as const;
export type CustomerStatus = (typeof CUSTOMER_STATUSES)[number];
export const CUSTOMER_STATUS_TEXT: Record<CustomerStatus, string> = {
  placed: "Waiting for the shop to confirm",
  confirmed: "Confirmed — being prepared",
  ready: "Ready",
  billed: "Billed",
  delivered: "Delivered",
  cancelled: "Cancelled",
};

/** The sales order's status (and delivery status) as the customer sees it. */
export function customerStatus(status: string, deliveryStatus: string | null): CustomerStatus {
  if (status === "cancelled") return "cancelled";
  if (deliveryStatus === "delivered") return "delivered";
  if (status === "draft") return "placed";
  if (status === "invoiced" || status === "partially_invoiced") return "billed";
  if (status === "ready") return "ready";
  return "confirmed";
}

/** The customer may cancel only while the shop hasn't confirmed it yet. */
export const customerMayCancel = (status: string) => status === "draft";
