import type { CountryRow } from "@/lib/countries";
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


export function rentalMessage(kind: RentalMsgKind, d: RentalMsgData): string {
  const when = (v: string) => new Intl.DateTimeFormat("en-IN", { timeZone: d.timeZone, day: "2-digit", month: "short", hour: "numeric", minute: "2-digit" }).format(new Date(v));
  const hi = `Hello ${d.customer.split(/\s+/)[0] || ""},`.replace(" ,", ",");
  const tail = `\n${d.link}\n— ${d.shop}`;
  switch (kind) {
    case "quote": return `${hi} here is your rental quote ${d.rentNo}${d.items ? ` for ${d.items}` : ""}: ${when(d.startAt)} to ${when(d.endAt)}. Total ${d.total}${d.deposit ? `, refundable deposit ${d.deposit}` : ""}. View and accept it here:${tail}`;
    case "confirmed": return `${hi} your rental ${d.rentNo} is booked for ${when(d.startAt)} to ${when(d.endAt)}. Total ${d.total}${d.deposit ? `, deposit ${d.deposit}` : ""}. Details:${tail}`;
    case "pickup": return `${hi} a reminder that your rental ${d.rentNo} starts ${when(d.startAt)}. Please bring your ID proof${d.deposit ? ` and the deposit of ${d.deposit}` : ""}. Details:${tail}`;
    case "due_tomorrow": return `${hi} a reminder that the items on rental ${d.rentNo} are due back tomorrow, ${when(d.endAt)}. Need them longer? Reply to extend. Details:${tail}`;
    case "due_today": return `${hi} the items on rental ${d.rentNo} are due back today by ${when(d.endAt)}. Late returns are charged at the rental rates. Details:${tail}`;
    case "overdue": return `${hi} the items on rental ${d.rentNo} were due back ${when(d.endAt)} and are now overdue. Please return them today — late charges apply until they are back. Details:${tail}`;
    case "closed": return `${hi} thank you for renting with us. Rental ${d.rentNo} is closed — total ${d.total}. Your bill:${tail}`;
  }
}

/** wa.me link with the business's dialling code (docs/06 §17) — `country` from useBusinessCountry(). */
export const waLink = (mobile: string | null | undefined, country: Pick<CountryRow, "dialCode" | "phoneValidation">, text: string) => phoneWaLink(mobile, country, text);
