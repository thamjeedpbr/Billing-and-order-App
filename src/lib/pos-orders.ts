import { z } from "zod";
import { counterState, type CounterOrder, type CounterState } from "./orders";

/**
 * Orders at the counter, on the Simple and the Classic POS (docs/43 §3): the ORDER button, what prints with an order,
 * and when Weigh shows. The shop's choice lives in `businesses.settings.pos.orders`. With the button off the POS sells
 * as it always did. Pure: safe in the browser, in tests and at module scope.
 */
export const posOrdersSchema = z.object({
  /** off = bills only (and kitchen items as before); beside = ORDER next to PAY; only = every cart is an order, paid later */
  button: z.enum(["off", "beside", "only"]),
  /** print the order bill when an order is taken */
  printBill: z.boolean(),
  /** the words on top of it: "Order bill", "Estimate"… */
  heading: z.string().trim().min(1, "Write a heading").max(40, "Up to 40 letters"),
  /** the branch's UPI code on the order bill (India) */
  qr: z.boolean(),
  /** the kitchen's slip for an order taken on the POS: none, the station's own printer, or after the order bill here */
  kot: z.enum(["off", "kitchen", "counter"]),
  /** what the slip at this counter lists */
  kotItems: z.enum(["kitchen", "all"]),
  /** the recipe's preparation instructions under each item on every kitchen slip; a recipe can opt out of it */
  kotInstructions: z.boolean().default(false),
  /** the bill once the money is taken */
  afterPay: z.enum(["always", "ask", "never"]),
  weigh: z.enum(["weight", "always", "never"]),
});
export type PosOrders = z.infer<typeof posOrdersSchema>;

export const DEFAULT_POS_ORDERS: PosOrders = { button: "off", printBill: true, heading: "Order bill", qr: false, kot: "kitchen", kotItems: "kitchen", kotInstructions: false, afterPay: "always", weigh: "weight" };

/** What is saved, with the defaults for anything missing or no longer valid. */
export function posOrdersOf(settings: Record<string, unknown> | null | undefined): PosOrders {
  const pos = (settings?.pos ?? {}) as Record<string, unknown>;
  const r = posOrdersSchema.safeParse({ ...DEFAULT_POS_ORDERS, ...((pos.orders ?? {}) as Record<string, unknown>) });
  return r.success ? r.data : DEFAULT_POS_ORDERS;
}

/** Settings › POS settings as one form: the order choices, the cash register rule and the hour the shop's day starts. */
export const posSettingsSchema = z.object({ orders: posOrdersSchema, requireRegister: z.boolean(), dayStart: z.coerce.number().int().min(0).max(11) });
export type PosSettings = z.infer<typeof posSettingsSchema>;

/** Nothing is ordered or billed at a counter until its cash register is open (`settings.pos.require_register`). */
export const registerRequired = (settings: Record<string, unknown> | null | undefined) => (settings?.pos as Record<string, unknown> | undefined)?.require_register === true;

/** The slips that come out of this counter's printer when an order is taken. The button off = none, as before. */
export function orderSlips(cfg: PosOrders): { bill: boolean; kot: boolean } {
  return cfg.button === "off" ? { bill: false, kot: false } : { bill: cfg.printBill, kot: cfg.kot === "counter" };
}
/** May the kitchen station's own printer print an order taken on the POS? */
export const stationPrints = (cfg: PosOrders) => cfg.button === "off" || cfg.kot === "kitchen";

/** The UPI payment a code on paper opens: the amount still to pay. Null when nothing is due or the shop has no UPI ID. */
export function upiLink(v: { upiId: string | null | undefined; name: string; amount: number; note: string }): string | null {
  if (!v.upiId || !(v.amount > 0.005)) return null;
  // %20, not "+": some UPI apps show the plus signs
  const q = (o: Record<string, string>) => Object.entries(o).map(([k, x]) => `${k}=${encodeURIComponent(x)}`).join("&");
  return `upi://pay?${q({ pa: v.upiId, pn: v.name, am: v.amount.toFixed(2), cu: "INR", tn: v.note.slice(0, 50) })}`;
}

/** What the cashier may do with an order card. `readyKitchen` / `readyPlain`: Ready on an order with / without kitchen items. */
export type OrderCan = { weigh: boolean; readyKitchen: boolean; readyPlain: boolean; /** sale.finalise_without_kitchen_confirmation */ billEarly: boolean };
export type OrderForButtons = CounterOrder & { toWeigh?: boolean | null; atStation?: boolean | null };

/**
 * The buttons of an open order on both POS screens (docs/43 §3.3): one middle step (Weigh or Ready) while it is being
 * made, PAY until it is settled, COMPLETED once it is settled and ready. Somebody who may do neither middle step can
 * still pay or complete it (completing asks first).
 */
export function orderButtons(o: OrderForButtons, cfg: PosOrders, can: OrderCan): { state: CounterState; middle: "weigh" | "ready" | null; pay: boolean; complete: boolean } {
  const state = counterState(o);
  const ready = state === "ready" || state === "ready_paid", settled = state === "ready_paid" || state === "preparing_paid";
  if (ready) return { state, middle: null, pay: !settled, complete: settled };
  const weigh = can.weigh && (cfg.weigh === "weight" ? !!o.toWeigh : cfg.weigh === "always" && !!o.atStation);
  const middle = weigh ? "weigh" : (o.kitchenStatus ? can.readyKitchen : can.readyPlain) ? "ready" : null;
  const early = can.billEarly || (cfg.button !== "off" && !o.toWeigh);
  return { state, middle, pay: !settled && (early || !middle), complete: settled && !middle };
}
