import { z } from "zod";
import type { DayHours } from "@/lib/store/rules";

/**
 * Order alerts (docs/modules/sales-orders.md §Order alerts): which new orders ring, how, for whom, and how an order is
 * accepted. The shop's choice lives in `businesses.settings.orderAlerts`; volume, vibration and on / off are each
 * device's own (lib/order-ring.ts). Pure: safe in the browser, in tests and at module scope.
 */
export const RINGS = ["until", "minute", "once"] as const;
export const SOUNDS = ["bell", "phone", "alarm"] as const;
export type RingMode = (typeof RINGS)[number];
export type RingSound = (typeof SOUNDS)[number];
export const READY_MINUTES = [10, 20, 30, 45, 60] as const;
export const MAX_REASONS = 12;

export const orderAlertsSchema = z.object({
  /** the alert as a whole */
  enabled: z.boolean(),
  online: z.boolean(),
  staff: z.boolean(),
  ring: z.enum(RINGS),
  sound: z.enum(SOUNDS),
  /** null = everyone who may accept orders */
  roleIds: z.array(z.number().int().positive()).max(100).nullable(),
  /** ring only inside the online store's opening hours */
  shopHours: z.boolean(),
  /** administrators who aren't among the roles hear an order nobody answered */
  owner: z.boolean(),
  ownerMinutes: z.number().int().min(1).max(60),
});
export const orderAcceptSchema = z.object({
  online: z.enum(["staff", "auto"]),
  /** orders sent from the POS: straight to the kitchen, or wait in New for someone to accept */
  staff: z.enum(["auto", "staff"]),
  /** accepting sets when the order will be ready */
  askTime: z.boolean(),
  minutes: z.number().int().min(1, "At least 1 minute").max(600, "Up to 600 minutes"),
  reasons: z.array(z.string().trim().min(1).max(80)).min(1, "Keep at least one reason").max(MAX_REASONS, `Up to ${MAX_REASONS} reasons`),
  /** an order for the walk-in customer may be billed and handed over unpaid; off = walk-ins pay in full */
  walkInUnpaid: z.boolean().default(false),
});
export type OrderAlerts = z.infer<typeof orderAlertsSchema>;
export type OrderAccept = z.infer<typeof orderAcceptSchema>;

export const DEFAULT_ALERTS: OrderAlerts = { enabled: true, online: true, staff: false, ring: "until", sound: "bell", roleIds: null, shopHours: false, owner: true, ownerMinutes: 5 };
export const DEFAULT_ACCEPT: OrderAccept = { online: "staff", staff: "auto", askTime: true, minutes: 20, reasons: ["Out of stock", "Shop is closing", "Too far to deliver", "Could not reach the customer"], walkInUnpaid: false };

const saved = (settings: Record<string, unknown> | null | undefined, key: string) => (settings?.[key] ?? {}) as Record<string, unknown>;
/** What is saved, with the defaults for anything missing or no longer valid. */
export function orderAlertsOf(settings: Record<string, unknown> | null | undefined): OrderAlerts {
  const r = orderAlertsSchema.safeParse({ ...DEFAULT_ALERTS, ...saved(settings, "orderAlerts") });
  return r.success ? r.data : DEFAULT_ALERTS;
}
export function orderAcceptOf(settings: Record<string, unknown> | null | undefined): OrderAccept {
  const r = orderAcceptSchema.safeParse({ ...DEFAULT_ACCEPT, ...saved(settings, "orderAccept") });
  return r.success ? r.data : DEFAULT_ACCEPT;
}

/** Minutes an order must wait before it alerts this person (0 = at once), or null when they get no alert. */
export function alertAfter(cfg: OrderAlerts, who: { roleIds: number[]; admin: boolean; accepts: boolean }): number | null {
  if (!cfg.enabled) return null;
  if (cfg.roleIds === null ? who.accepts : who.roleIds.some((r) => cfg.roleIds!.includes(r))) return 0;
  return cfg.owner && who.admin ? cfg.ownerMinutes : null;
}

const minutesOf = (hhmm: string) => { const [h, m] = hhmm.split(":").map(Number); return h! * 60 + m!; };
/** Is the shop open at `at`, in its own time zone? A day that closes after midnight runs into the next one. */
export function shopOpen(hours: DayHours[], at: Date, timeZone: string): boolean {
  const p = Object.fromEntries(new Intl.DateTimeFormat("en-GB", { timeZone, weekday: "short", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).formatToParts(at).map((x) => [x.type, x.value]));
  const day = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"].indexOf(p.weekday!), now = Number(p.hour) * 60 + Number(p.minute);
  const of = (d: number) => hours.find((h) => h.day === d);
  const today = of(day), before = of((day + 6) % 7);
  if (today && !today.closed) {
    const a = minutesOf(today.open), b = minutesOf(today.close);
    if (a === b || (a < b ? now >= a && now < b : now >= a)) return true;
  }
  if (before && !before.closed) { const a = minutesOf(before.open), b = minutesOf(before.close); if (b < a && now < b) return true; }
  return false;
}

/** One order in the alert. */
export type AlertOrder = {
  id: number; docNo: string | null; /** a POS sale paid before it is prepared has its own page */ sale: boolean;
  online: boolean; /** still to accept; false = it only tells you (staff orders sent straight to the kitchen, auto-accepted) */ toAccept: boolean;
  auto: boolean; orderType: string | null; customer: string | null; guest: boolean; total: string; payment: string | null; paidOnline: boolean; /** paid with test keys: no real money */ test?: boolean;
  /** the table or area a QR menu order came from */ table: string | null;
  place: string | null; notes: string | null; items: string[]; createdAt: string;
};
/** Can orders arrive from outside the shop: its online store, or the QR menu on its tables (docs/41)? */
export const outsideOrders = (modules: Record<string, boolean> | null | undefined) => !!(modules?.ecommerce || modules?.qr_menu);
/** Do new orders ever wait or ring here? Without an online store, and with staff orders neither ringing nor waiting, screens needn't ask. */
export const usesNewOrders = (alerts: OrderAlerts, accept: OrderAccept, store: boolean) => store || accept.staff === "staff" || (alerts.enabled && alerts.staff);
/** Can an alert ever come? */
export const canAlert = (alerts: OrderAlerts, store: boolean) => alerts.enabled && ((alerts.online && store) || alerts.staff);

/** `waiting` = every order in New, also those already looked at. */
export type OrderPoll = { /** the server's clock: a tablet's own may be wrong */ now: number; waiting: number; orders: AlertOrder[]; ready: Array<{ id: number; token: string }> };

/** Is this order making noise now? `heardAt` = when this device first saw it. */
export function ringing(o: Pick<AlertOrder, "auto">, mode: RingMode, heardAt: number, now: number): boolean {
  const m = o.auto ? "once" : mode;
  return m === "until" || now - heardAt < (m === "minute" ? 60_000 : 4_000);
}

export const PAY_WORDS: Record<string, string> = { cod: "Cash on delivery", pay_at_pickup: "Pay at pickup", online: "Paying online", later: "Pays later", cash: "Cash at the table" };
