import { z } from "zod";

/** docs/41 §8 — offers to guests who agreed: what staff fill in, and the words. Pure: used by the screens, the service and the tests. */

/** Beside the box a guest ticks; kept with their yes. */
export const OFFERS_TEXT = "Also send me offers";
export const OFFER_LIMITS = { title: 50, body: 150, days: 365, /** days ahead */ ahead: 60, /** a late start is dropped after this: "today, 12 to 4" is no use tomorrow */ lateMs: 6 * 60 * 60 * 1000 } as const;

export const audienceSchema = z.object({ who: z.enum(["all", "recent", "away"]), days: z.coerce.number({ message: "A number of days" }).int("Whole days").min(1, "At least 1 day").max(OFFER_LIMITS.days, `${OFFER_LIMITS.days} days at most`) });
/** all who agreed · recent = ordered in the last `days` · away = not since */
export type Audience = z.infer<typeof audienceSchema>;
export const audienceWords = (a: Audience) => { const d = a.days === 1 ? "1 day" : `${a.days} days`; return a.who === "all" ? "Everyone who agreed" : a.who === "recent" ? `Ordered in the last ${d}` : `No order for ${d}`; };

export type OfferStatus = "waiting" | "sending" | "sent" | "cancelled" | "missed";
export const OFFER_STATUS: Record<OfferStatus, string> = { waiting: "Waiting", sending: "Sending", sent: "Sent", cancelled: "Cancelled", missed: "Not sent, too late" };

/** From the message itself: it was opened, or "Stop offers" was tapped. */
export const offerSeenSchema = z.object({ key: z.string().regex(/^[0-9a-f-]{36}$/), do: z.enum(["open", "stop"]) });
