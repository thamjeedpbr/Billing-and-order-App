import Decimal from "decimal.js";
import { z } from "zod";
import type { GuestMenuData } from "./rules";

/**
 * docs/41 §5, §6, §9 — ordering from a table: the shop's choices, what a guest's phone sends, the limits, and how the
 * guest sees an order. Pure: used by the settings screen, the guest page, the service and the tests.
 */
export type AskFor = "off" | "optional" | "must";
export type QrPayment = "later" | "cash" | "online";
export type QrOrderSettings = {
  /** off = the menu can be read, not ordered from */
  on: boolean;
  name: AskFor;
  phone: AskFor;
  /** order without choosing a payment */
  payLater: boolean;
  cash: boolean;
  /** pay now with the shop's own Razorpay account; "test" uses its test keys: nobody is really charged */
  online: "off" | "on" | "test";
  /** the guest may cancel until the shop accepts */
  cancel: boolean;
  /** only in the shop's opening hours (the Online store's) */
  shopHours: boolean;
  /** after ordering, offer a message on the phone when the order changes */
  notify: boolean;
  /** beside it, an unticked box to get offers too */
  offers: boolean;
};
export const DEFAULT_ORDER: QrOrderSettings = { on: true, name: "optional", phone: "optional", payLater: true, cash: true, online: "off", cancel: true, shopHours: false, notify: true, offers: true };
const ask = z.enum(["off", "optional", "must"]);
export const qrOrderSchema = z.object({ on: z.boolean(), name: ask, phone: ask, payLater: z.boolean(), cash: z.boolean(), online: z.enum(["off", "on", "test"]), cancel: z.boolean(), shopHours: z.boolean(), notify: z.boolean(), offers: z.boolean() })
  .refine((v) => !v.on || v.payLater || v.cash || v.online === "on", { message: "Keep at least one way to pay on", path: ["payLater"] });
/** The saved choices, with the default for anything missing or wrong. */
export function qrOrderSettings(raw: unknown): QrOrderSettings {
  const r = qrOrderSchema.safeParse({ ...DEFAULT_ORDER, ...((raw ?? {}) as object) });
  return r.success ? r.data : DEFAULT_ORDER;
}

export const PAY_LABEL: Record<QrPayment, string> = { later: "Pay later", cash: "Cash at the table", online: "Pay now (UPI, card, net banking)" };
/** Cash on an order from a shared link, which nobody sits at. */
export const PICKUP_CASH = "Cash when you collect it";
/** The ways to pay, the first one picked for the guest. Paying with test keys is never the first. */
export const payments = (s: Pick<QrOrderSettings, "payLater" | "cash" | "online">): QrPayment[] =>
  [...(s.online === "on" ? ["online" as const] : []), ...(s.payLater ? ["later" as const] : []), ...(s.cash ? ["cash" as const] : []), ...(s.online === "test" ? ["online" as const] : [])];
/** An order to be paid online is dropped when the money isn't in after this long. */
export const UNPAID_MS = 30 * 60 * 1000;
/** … but not while the guest opened the payment window this recently. */
export const PAYING_MS = 10 * 60 * 1000;

export const ORDER_LIMITS = {
  lines: 50, quantity: 99, note: 120, name: 60,
  /** orders waiting to be accepted at once, from one phone and at one table */
  waitingPerDevice: 3, waitingPerTable: 6, /** a link is shared with many people */ waitingPerLink: 60,
  /** a shop's QR orders in 24 hours */
  perDay: 2000,
} as const;
/** The cart, and who the guest is, are forgotten by the phone after this long. */
export const CART_KEPT_MS = 4 * 60 * 60 * 1000;

const line = z.object({ id: z.number().int().positive(), qty: z.number().int().min(1).max(ORDER_LIMITS.quantity), note: z.string().trim().max(ORDER_LIMITS.note).default(""), /** what the guest was shown */ price: z.string().max(24) });
/** What the phone sends. The price is only compared: the server's own is charged. */
export const placeSchema = z.object({
  lines: z.array(line).min(1, "Your order is empty").max(ORDER_LIMITS.lines, `${ORDER_LIMITS.lines} different items at most`)
    .refine((l) => new Set(l.map((x) => x.id)).size === l.length, "The same item is there twice"),
  name: z.string().trim().max(ORDER_LIMITS.name).default(""), phone: z.string().trim().max(30).default(""),
  payment: z.enum(["later", "cash", "online"]),
  /** the prices on the guest's screen: the link's price group, or the normal ones */
  prices: z.enum(["group", "normal"]).default("normal"),
  /** one per cart: a double tap or a retry makes one order */
  key: z.string().regex(/^[A-Za-z0-9-]{16,64}$/), device: z.string().regex(/^[A-Za-z0-9-]{16,64}$/),
});
export type PlaceInput = z.infer<typeof placeSchema>;
/** What a guest can do with an order they placed. `verify` carries what Razorpay's window gave the phone. */
export const orderStepSchema = z.discriminatedUnion("do", [
  z.object({ do: z.literal("cancel") }), z.object({ do: z.literal("pay") }), z.object({ do: z.literal("check") }),
  z.object({ do: z.literal("switch"), payment: z.enum(["later", "cash"]) }),
  z.object({ do: z.literal("verify"), orderId: z.string().regex(/^order_[A-Za-z0-9]{6,40}$/), paymentId: z.string().regex(/^pay_[A-Za-z0-9]{6,40}$/), signature: z.string().regex(/^[0-9a-fA-F]{64}$/) }),
]);
export type OrderStep = z.infer<typeof orderStepSchema>;

/**
 * Ordered lines against the menu as guests see it now: only what is shown, on and at the same price passes. `own`: the
 * customer's price group. Both prices pass, as a guest may give their number only in the cart; they pay the group's,
 * unless it is more than the one they were shown.
 */
export function matchLines(menu: Pick<GuestMenuData, "items">, lines: PlaceInput["lines"], own?: ReadonlyMap<number, string>): { ok: true; lines: Array<{ id: number; qty: number; note: string; price: string }> } | { ok: false; message: string } {
  const byId = new Map(menu.items.flatMap((i) => i.choices.map((c) => [c.id, { c, name: i.choices.length > 1 ? `${i.name} (${c.name})` : i.name }] as const)));
  const out = [];
  for (const l of lines) {
    const x = byId.get(l.id);
    if (!x) return { ok: false, message: "An item in your order is no longer on the menu." };
    if (x.c.soldOut) return { ok: false, message: `${x.name} is sold out.` };
    const special = own?.get(l.id), sawSpecial = special !== undefined && Number(special) === Number(l.price);
    if (!sawSpecial && Number(x.c.price) !== Number(l.price)) return { ok: false, message: `The price of ${x.name} has changed.` };
    out.push({ id: l.id, qty: l.qty, note: l.note, price: special !== undefined && (sawSpecial || new Decimal(special).lt(x.c.price)) ? special : x.c.price });
  }
  return { ok: true, lines: out };
}

// ── How the guest sees an order ────────────────────────────────────────────────────────────────────────────────────

/** "paying": to be paid online first; the shop hears of it when the money is in. */
export type GuestStage = "paying" | "waiting" | "accepted" | "ready" | "done" | "cancelled";
/** An order's state for the guest. Billed early (paid before it is cooked) still waits for the kitchen. */
export function guestStage(d: { status: string; kitchenStatus: string | null; deliveryStatus: string | null }): GuestStage {
  if (d.status === "cancelled") return "cancelled";
  if (d.deliveryStatus === "delivered") return "done";
  if (d.status === "draft") return "waiting";
  if (d.status === "ready" || d.kitchenStatus === "ready" || d.kitchenStatus === "served") return "ready";
  if (d.status === "invoiced" && !d.kitchenStatus) return "done";
  return "accepted";
}
export type GuestOrder = {
  id: string; number: string | null; token: string | null; table: string | null; shop: string; sym: string; stage: GuestStage;
  /** cancelled: by the guest, not accepted, after it was accepted, or never paid; with a reason only when it is one of the shop's own list */
  ended: { by: "guest" | "refused" | "shop" | "unpaid"; reason: string | null } | null;
  /** when it should be ready, and the server's clock (a phone's own may be wrong) */
  readyAt: string | null; now: string; placedAt: string; payment: QrPayment | null; paid: boolean; canCancel: boolean;
  /** paid online: still to pay (and how else they may), paid, or on its way back to the guest */
  online: { state: "due" | "paid" | "returning"; test: boolean; instead: Array<"later" | "cash"> } | null;
  items: Array<{ name: string; qty: string; note: string | null; total: string }>; total: string;
};
/** One of a signed-in guest's earlier orders, in their list. */
export type PastOrder = { id: string; number: string | null; placedAt: string; total: string; stage: GuestStage; /** "2 × Tea, 1 × Biryani - Half" */ items: string };
/** "in about 12 minutes"; null = no time was given, or it has passed. */
export function readyIn(readyAt: string | null, nowMs: number): string | null {
  if (!readyAt) return null;
  const m = Math.ceil((new Date(readyAt).getTime() - nowMs) / 60_000);
  return m < 1 ? null : m < 60 ? `in about ${m} minute${m === 1 ? "" : "s"}` : `in about ${Math.floor(m / 60)} h${m % 60 ? ` ${m % 60} min` : ""}`;
}
/** A phone shows the guest's own orders this long. */
export const ORDERS_KEPT_MS = 12 * 60 * 60 * 1000;
