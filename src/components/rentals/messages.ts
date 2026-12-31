import type { CountryRow } from "@/lib/countries";
import type { FillMessage } from "@/components/messages/MessageTemplates";
import { waLink as phoneWaLink } from "@/lib/phone-core";

/**
 * Rental click-to-chat messages (modules/rental.md §Messages): WhatsApp links built in the browser — nothing is sent
 * from the server. The link is the public quote / agreement page `/r/[token]`.
 */
export type RentalMsgKind = "quote" | "confirmed" | "pickup" | "due_tomorrow" | "due_today" | "overdue" | "closed";
export const MSG_LABEL: Record<RentalMsgKind, string> = {
  quote: "Send quote", confirmed: "Booking confirmed", pickup: "Pickup reminder", due_tomorrow: "Due back tomorrow", due_today: "Due back today", overdue: "Overdue", closed: "Thank you / closed",
};
export type RentalMsgData = { rentNo: string; customer: string; shop: string; startAt: string; endAt: string; total: string; deposit?: string; items?: string; link: string; timeZone: string };

/** The text for a rental: `fill` (useMessages) has the shop's own wording from Settings › Message templates. */
export function rentalMessage(kind: RentalMsgKind, d: RentalMsgData, fill: FillMessage): string {
  const when = (v: string) => new Intl.DateTimeFormat("en-IN", { timeZone: d.timeZone, day: "2-digit", month: "short", hour: "numeric", minute: "2-digit" }).format(new Date(v));
  return fill(`rental.${kind}`, {
    customer: d.customer.split(/\s+/)[0], rent_no: d.rentNo, from: when(d.startAt), to: when(d.endAt), total: d.total, link: d.link, shop: d.shop, items_line: d.items ? ` for ${d.items}` : "",
    deposit_line: d.deposit ? `, deposit ${d.deposit}` : "", refundable_line: d.deposit ? `, refundable deposit ${d.deposit}` : "", bring_deposit_line: d.deposit ? ` and the deposit of ${d.deposit}` : "",
  });
}

/** wa.me link with the business's dialling code (docs/06 §17) — `country` from useBusinessCountry(). */
export const waLink = (mobile: string | null | undefined, country: Pick<CountryRow, "dialCode" | "phoneValidation">, text: string) => phoneWaLink(mobile, country, text);
