import { REPAIR_MESSAGE_DEFAULTS, type RepairMessageEvent } from "@/lib/services/repair-settings";
import { SHARE_DEFAULTS, type ShareKind } from "@/lib/share-templates";

/**
 * Settings › Message templates (docs/modules/settings.md §Message templates): every message staff send to customers,
 * suppliers and staff on WhatsApp / SMS, with the words each can fill in. Pure: the settings screen, the senders, the
 * save service and the tests read it.
 *
 * Where the shop's own wording is kept in `businesses.settings` (no migration; wording saved on the older screens stays):
 *  - `repair.*` → `repair.messages`, `share.*` → `shareTemplates`, everything else → `messageTemplates`.
 * Automatic WhatsApp messages don't use these: they go out with the template approved in Meta (services/whatsapp.ts).
 */
export const MESSAGE_MAX = 1000;

type Money = (n: number) => string;
/** word → its button, and a sample value for the preview. `…_line` words bring their own punctuation and vanish when there is nothing to say. */
export const MESSAGE_WORDS: Record<string, { label: string; sample: string | ((m: Money) => string) }> = {
  customer: { label: "Customer name", sample: "Fathima" }, shop: { label: "Shop name", sample: "Our shop" }, shop_phone: { label: "Shop phone", sample: "98470 00000" },
  // repair
  device: { label: "Item", sample: "Samsung Galaxy A54" }, job_no: { label: "Job no.", sample: "JOB-26-0041" }, status: { label: "Status", sample: "diagnosing" },
  total: { label: "Total", sample: (m) => m(2500) }, due: { label: "Balance due", sample: (m) => m(1500) }, estimate: { label: "Estimate", sample: (m) => m(2200) },
  track_link: { label: "Tracking link", sample: "https://shop.example/t/8fk2" },
  promised: { label: "Promised date", sample: "31 Dec, 6:00 pm" }, warranty_until: { label: "Warranty until", sample: "28 Jan 2027" }, warranty_note: { label: "Warranty note", sample: "Covers the parts fitted" },
  promised_line: { label: "Promised date, if set", sample: " Promised by 31 Dec, 6:00 pm." }, due_line: { label: "Amount to pay, if any", sample: (m) => ` Amount to pay: ${m(1500)}.` }, warranty_line: { label: "Warranty, if any", sample: " Repair warranty till 28 Jan 2027." },
  // bills, statements, used devices
  docNo: { label: "Bill no.", sample: "INV-1042" }, amount: { label: "Amount", sample: (m) => m(2500) }, paid: { label: "Paid", sample: (m) => m(1000) }, date: { label: "Date", sample: "28 Dec 2026" },
  dueLine: { label: "Balance, if due", sample: (m) => ` — balance due ${m(1500)}` }, link: { label: "Link", sample: "https://shop.example/x7Qp" }, imei: { label: "IMEI", sample: "356789012345678" },
  google_link: { label: "Google review link", sample: "https://g.page/r/our-shop/review" },
  oldest_line: { label: "Oldest bill, if any", sample: " (oldest bill INV-0988 of 02 Dec 2026)" }, statement_line: { label: "Statement link, if any", sample: " Statement: https://shop.example/s/7dKe" },
  // rental
  rent_no: { label: "Rental no.", sample: "RNT-0117" }, from: { label: "From", sample: "02 Jan, 10:00 am" }, to: { label: "Until", sample: "05 Jan, 10:00 am" }, items_line: { label: "Item names, if any", sample: " for Canon R6, tripod" },
  deposit_line: { label: "Deposit, if any", sample: (m) => `, deposit ${m(5000)}` }, refundable_line: { label: "Refundable deposit, if any", sample: (m) => `, refundable deposit ${m(5000)}` }, bring_deposit_line: { label: "Bring the deposit, if any", sample: (m) => ` and the deposit of ${m(5000)}` },
  // purchases, staff
  supplier: { label: "Supplier name", sample: "Metro Spares" }, order_line: { label: "Order no., if any", sample: " (order PO-0231)" }, items: { label: "Item list", sample: "1. A54 display — 5\n2. USB-C port — 10" },
  staff: { label: "Staff name", sample: "Anil" }, period: { label: "Pay period", sample: "01 Dec 2026 – 31 Dec 2026" }, run_no: { label: "Payroll no.", sample: "PR-0012" }, gross: { label: "Gross pay", sample: (m) => m(22000) }, net: { label: "Net pay", sample: (m) => m(20500) },
  deductions_line: { label: "Deductions, if shown", sample: (m) => `\nDeductions: ${m(500)}` }, advance_line: { label: "Advance set off, if shown", sample: (m) => `\nAdvance set off: ${m(1000)}` },
};

export type MessageDef = {
  group: string; label: string; /** when it is used */ when: string; words: readonly string[]; /** also filled in, but not offered (wording saved earlier may use them) */ also?: readonly string[];
  text: string; /** the message is no use without this word */ need?: string; /** also sent automatically, with Meta's template */ auto?: true; /** optional modules it belongs to: listed only while all are on */ modules?: readonly string[];
};

const REPAIR_WORDS = ["customer", "device", "job_no", "status", "total", "due", "estimate", "track_link", "shop", "shop_phone"];
const REPAIR_ALSO = ["promised", "promised_line", "due_line", "warranty_line", "warranty_until", "warranty_note"];
const repair = (event: RepairMessageEvent, label: string, when: string, extra: string[] = [], need?: string): MessageDef =>
  ({ group: "Repair", label, when, words: [...REPAIR_WORDS, ...extra], also: REPAIR_ALSO, text: REPAIR_MESSAGE_DEFAULTS[event], need, auto: true, modules: ["repair"] });
const SHARE_WORDS = ["customer", "docNo", "amount", "paid", "dueLine", "link", "shop", "date"];
const share = (kind: ShareKind, label: string, when: string, need?: string, used?: true): MessageDef =>
  ({ group: "Sales", label, when, words: used ? [...SHARE_WORDS.filter((w) => w !== "date"), "device", "imei"] : SHARE_WORDS, also: ["due", "date", "device", "imei"], text: SHARE_DEFAULTS[kind], need, ...(used ? { modules: ["used_devices"] } : {}) });
const RENTAL_WORDS = ["customer", "rent_no", "from", "to", "total", "items_line", "deposit_line", "link", "shop"];
const rental = (label: string, when: string, text: string, need?: string, auto?: true, extra: string[] = []): MessageDef =>
  ({ group: "Rental", label, when, words: [...RENTAL_WORDS, ...extra], also: ["refundable_line", "bring_deposit_line"], text: `Hello {customer}, ${text}\n{link}\n— {shop}`, need, auto, modules: ["rental"] });

export const MESSAGE_KEYS = [
  "repair.received", "repair.estimate", "repair.waiting_approval", "repair.in_progress", "repair.waiting_parts", "repair.ready", "repair.delivered", "repair.cancelled", "repair.general",
  "feedback.repair", "feedback.ask", "feedback.google",
  "share.bill", "share.quote", "share.receipt", "share.usedSold", "share.usedBought",
  "contact.reminder", "contact.statement", "contact.investment",
  "rental.quote", "rental.confirmed", "rental.pickup", "rental.due_tomorrow", "rental.due_today", "rental.overdue", "rental.closed",
  "purchase.order", "staff.payslip",
] as const;
export type MessageKey = (typeof MESSAGE_KEYS)[number];

export const MESSAGES: Record<MessageKey, MessageDef> = {
  "repair.received": repair("received", "Job received", "After a new job is saved", ["promised_line"]),
  "repair.estimate": repair("estimate", "Estimate", "When the estimate is given"),
  "repair.waiting_approval": repair("waiting_approval", "Ask approval", "When the bill goes above the estimate", [], "track_link"),
  "repair.in_progress": repair("in_progress", "Work started", "Status changed to In progress"),
  "repair.waiting_parts": repair("waiting_parts", "Waiting for parts", "Status changed to Waiting for parts"),
  "repair.ready": repair("ready", "Ready to collect", "Status changed to Ready", ["due_line"]),
  "repair.delivered": repair("delivered", "Delivered", "After the item is handed back", ["warranty_line"]),
  "repair.cancelled": repair("cancelled", "Cancelled or returned", "When a job is cancelled or returned unrepaired"),
  "repair.general": repair("general", "Any other status", "Every other status change"),

  "feedback.repair": { group: "Feedback", label: "Feedback after a repair", when: "Send message in Repair CRM", words: ["customer", "device", "link", "shop"], need: "link", modules: ["feedback", "repair"],
    text: "Hi {customer}, how is your {device} after the repair? Could you tell us how we did? It takes 10 seconds: {link}" },
  "feedback.ask": { group: "Feedback", label: "Feedback, other", when: "Ask for feedback on a job, rental, used device or bill", words: ["customer", "link", "shop"], need: "link", auto: true, modules: ["feedback"],
    text: "Hi {customer}, thank you for choosing us! Could you tell us how we did? It takes 10 seconds: {link}" },
  "feedback.google": { group: "Feedback", label: "Google review", when: "Ask for Google review in Repair CRM", words: ["customer", "device", "google_link", "shop"], need: "google_link", modules: ["feedback", "repair"],
    text: "Hi {customer}, thank you for choosing us. Please rate us on Google: {google_link}" },

  "share.bill": share("bill", "Bill", "Sharing a bill", "link"),
  "share.quote": share("quote", "Quotation", "Sharing a quotation", "link"),
  "share.receipt": share("receipt", "Payment receipt", "Sharing a payment receipt"),
  "share.usedSold": share("usedSold", "Used device sold", "Sending the bill to the buyer", "link", true),
  "share.usedBought": share("usedBought", "Used device bought", "Sending the buy slip to the seller", "link", true),

  "contact.reminder": { group: "Customers", label: "Payment reminder", when: "Reminder to a customer who owes money", words: ["customer", "shop", "due", "oldest_line", "statement_line"], need: "due",
    text: "Dear {customer}, a gentle reminder from {shop}: your balance due is {due}{oldest_line}.{statement_line} Thank you." },
  "contact.statement": { group: "Customers", label: "Statement", when: "Sharing a customer's or supplier's statement", words: ["customer", "shop", "dueLine", "link"], need: "link",
    text: "Dear {customer}, your statement from {shop}{dueLine}: {link}" },
  "contact.investment": { group: "Customers", label: "Investment statement", when: "Sharing an investor's statement", words: ["customer", "shop", "link"], need: "link", modules: ["investments"],
    text: "Dear {customer}, your investment statement from {shop}: {link}" },

  "rental.quote": rental("Quote", "Sending a rental quote", "here is your rental quote {rent_no}{items_line}: {from} to {to}. Total {total}{refundable_line}. View and accept it here:", "link", true, ["refundable_line"]),
  "rental.confirmed": rental("Booking confirmed", "After a booking is confirmed", "your rental {rent_no} is booked for {from} to {to}. Total {total}{deposit_line}. Details:"),
  "rental.pickup": rental("Pickup reminder", "Before the rental starts", "a reminder that your rental {rent_no} starts {from}. Please bring your ID proof{bring_deposit_line}. Details:", undefined, undefined, ["bring_deposit_line"]),
  "rental.due_tomorrow": rental("Due back tomorrow", "The day before it is due", "a reminder that the items on rental {rent_no} are due back tomorrow, {to}. Need them longer? Reply to extend. Details:", undefined, true),
  "rental.due_today": rental("Due back today", "On the due day", "the items on rental {rent_no} are due back today by {to}. Late returns are charged at the rental rates. Details:"),
  "rental.overdue": rental("Overdue", "After the due time", "the items on rental {rent_no} were due back {to} and are now overdue. Please return them today — late charges apply until they are back. Details:", undefined, true),
  "rental.closed": rental("Closed", "After everything is returned", "thank you for renting with us. Rental {rent_no} is closed — total {total}. Your bill:"),

  "purchase.order": { group: "Purchases", label: "Order to supplier", when: "Sending a purchase order", words: ["supplier", "order_line", "items", "shop"], need: "items",
    text: "Hello {supplier},\n\nPlease send us these items{order_line}:\n{items}\n\nPlease confirm the price and the delivery date.\n\n{shop}" },
  "staff.payslip": { group: "Staff", label: "Payslip", when: "Sending a payslip", words: ["staff", "period", "run_no", "gross", "deductions_line", "advance_line", "net", "shop"], need: "net", modules: ["hrm"],
    text: "Payslip — {staff}\n{period} ({run_no})\nGross: {gross}{deductions_line}{advance_line}\nNet pay: {net}" },
};

/** The messages of the modules this business uses, in the order of the screen. */
export const messagesFor = (enabled: Record<string, boolean | undefined> | null | undefined): MessageKey[] =>
  MESSAGE_KEYS.filter((k) => (MESSAGES[k].modules ?? []).every((m) => !!enabled?.[m]));

type Settings = Record<string, unknown> | null | undefined;
const obj = (v: unknown): Record<string, unknown> => (v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : {});
/** Where a message's own wording is kept: the settings key (path) and the name inside it. */
export function messagePlace(key: MessageKey): { path: ["repair", "messages"] | ["shareTemplates"] | ["messageTemplates"]; name: string } {
  const [head, name] = key.split(".") as [string, string];
  if (head === "repair") return { path: ["repair", "messages"], name };
  if (head === "share") return { path: ["shareTemplates"], name };
  return { path: ["messageTemplates"], name: key };
}

/** Only the messages the shop changed (what the app hands every screen; the rest are the standard text). */
export function editedMessages(settings: Settings): Partial<Record<MessageKey, string>> {
  const out: Partial<Record<MessageKey, string>> = {};
  for (const k of MESSAGE_KEYS) {
    const { path, name } = messagePlace(k);
    const v = path.reduce<Record<string, unknown>>((o, p) => obj(o[p]), obj(settings))[name];
    if (typeof v === "string" && v.trim() && v !== MESSAGES[k].text) out[k] = v.slice(0, MESSAGE_MAX);
  }
  return out;
}

/** The `{words}` in a text, as typed. */
const wordsIn = (text: string) => [...text.matchAll(/\{(\w+)\}/g)].map((m) => m[1]!);

/** Why a text can't be saved, in plain words; null = fine. The screen and the server both ask this. */
export function messageProblem(key: MessageKey, text: string): string | null {
  const d = MESSAGES[key];
  if (!text.trim()) return "Write the message, or put back the standard text";
  if (text.trim().length > MESSAGE_MAX) return `Keep it under ${MESSAGE_MAX.toLocaleString("en-IN")} characters`;
  const known = new Set([...d.words, ...(d.also ?? [])].map((w) => w.toLowerCase())), used = wordsIn(text);
  const bad = used.find((w) => !known.has(w.toLowerCase()));
  if (bad) return `{${bad}} is not a word this message can fill in`;
  if (d.need && !used.some((w) => w.toLowerCase() === d.need!.toLowerCase())) return `“${MESSAGE_WORDS[d.need]!.label}” is missing. The message does not work without it.`;
  return null;
}

/**
 * Fill a text's `{words}` (capitals don't matter). A word this message doesn't know stays as typed, so a mistake shows.
 * An empty value takes the space before it along when punctuation follows ("Hello {customer}," → "Hello,").
 */
export function fillMessage(text: string, vars: Record<string, string | null | undefined>): string {
  const v = new Map(Object.entries(vars).map(([k, x]) => [k.toLowerCase(), x ?? ""]));
  return text.replace(/( ?)\{(\w+)\}(?=([,.!?:;])?)/g, (all, space: string, name: string, after?: string) => {
    const x = v.get(name.toLowerCase());
    return x === undefined ? all : x === "" && after ? "" : space + x;
  }).replace(/[ \t]+\n/g, "\n").trim();
}

/** The preview's sample values, in the business's money and with its name. */
export function sampleVars(key: MessageKey, m: Money, own: { shop: string; shop_phone?: string }): Record<string, string> {
  const d = MESSAGES[key];
  return Object.fromEntries([...d.words, ...(d.also ?? [])].map((w) => {
    if (w === "shop") return [w, own.shop];
    if (w === "shop_phone" && own.shop_phone) return [w, own.shop_phone];
    const s = MESSAGE_WORDS[w]!.sample;
    return [w, typeof s === "string" ? s : s(m)];
  }));
}
