import { z } from "zod";
import { readyIn, type GuestStage } from "./order";

/** docs/41 §8 — messages to phones: what a browser sends us, and the words. Pure: used by the pages, the service and the tests. */

/** What `PushSubscription.toJSON()` gives. Where it points is checked against the known push services (lib/web-push.ts). */
export const subscriptionSchema = z.object({ endpoint: z.string().url().max(1000), p256dh: z.string().regex(/^[A-Za-z0-9_-]{80,100}$/), auth: z.string().regex(/^[A-Za-z0-9_-]{20,30}$/) });
export type Subscription = z.infer<typeof subscriptionSchema>;
/** From a guest's phone: `sub: null` = no more messages, of any kind; `offers` = their yes or no to offers. Neither = how is it now? */
export const guestPushSchema = z.object({ device: z.string().regex(/^[A-Za-z0-9-]{16,64}$/), sub: subscriptionSchema.nullable().optional(), offers: z.boolean().optional() });

/** `tag`: a newer message about the same order replaces the older one. `offer`: this phone's key of an offer (lib/qr-menu/offers.ts). */
export type PushMessage = { title: string; body: string; url: string; tag: string; image?: string; offer?: string; /** the Android app keeps repair jobs apart from new orders */ kind?: "repair" };

export type Told = "accepted" | "ready" | "cancelled" | "refunded";
/**
 * What a guest still has to be told about an order, or null. `told`: what they already were; each once, and never
 * "accepted" after "ready". Their own cancelling is no news.
 */
export function guestNews(o: { stage: GuestStage; byGuest: boolean; unpaid: boolean; returning: boolean }, told: readonly string[]): Told | null {
  if (o.stage === "accepted") return told.includes("accepted") || told.includes("ready") ? null : "accepted";
  if (o.stage === "ready") return told.includes("ready") ? null : "ready";
  if (o.stage !== "cancelled" || o.byGuest || told.includes("refunded")) return null;
  return o.returning ? "refunded" : told.includes("cancelled") ? null : "cancelled";
}
/** The message on the lock screen: no names, no prices. */
export function guestWords(news: Told, o: { number: string | null; unpaid: boolean; /** the shop had accepted it */ accepted: boolean; /** they already heard it was cancelled */ knew: boolean; readyAt: string | null }, now: number): string {
  const order = o.number ? `Order ${o.number}` : "Your order", back = "Your money is on its way back to you.";
  if (news === "accepted") { const soon = readyIn(o.readyAt, now); return `${order} is accepted.${soon ? ` Ready ${soon}.` : ""}`; }
  if (news === "ready") return `${order} is ready.`;
  if (news === "refunded" && o.knew) return `${order}: ${back[0]!.toLowerCase()}${back.slice(1)}`;
  const end = o.unpaid ? `${order} wasn't paid in time, so the shop didn't get it.` : o.accepted ? `${order} was cancelled by the shop.` : `${order} was not accepted.`;
  return `${end} ${news === "refunded" ? back : o.unpaid ? "" : "Please ask the staff."}`.trim();
}

/** "Android · Chrome", from the browser's own description of itself. */
export function deviceOf(ua: string): { platform: string | null; browser: string | null } {
  const first = (list: Array<[RegExp, string]>) => list.find(([r]) => r.test(ua))?.[1] ?? null;
  return {
    platform: first([[/iPhone|iPod/, "iPhone"], [/iPad/, "iPad"], [/Android/, "Android"], [/Windows/, "Windows"], [/Mac OS X/, "Mac"], [/Linux|CrOS/, "Linux"]]),
    browser: first([[/SamsungBrowser/, "Samsung Internet"], [/EdgA?\/|EdgiOS/, "Edge"], [/OPR\/|Opera/, "Opera"], [/Firefox|FxiOS/, "Firefox"], [/Chrome|CriOS/, "Chrome"], [/Safari/, "Safari"]]),
  };
}
