/**
 * Share-message templates (modules/tax-and-invoice-templates.md §Share messages): the text the WhatsApp / share
 * buttons start with, editable in Settings › Message templates and saved in `businesses.settings.shareTemplates`.
 * Pure: lib/message-templates.ts, the share modal and the tests read it.
 */
export const SHARE_KINDS = ["bill", "quote", "receipt", "usedBought", "usedSold"] as const;
export type ShareKind = (typeof SHARE_KINDS)[number];

export const SHARE_PLACEHOLDERS = ["customer", "docNo", "amount", "due", "paid", "link", "shop", "date", "device", "imei"] as const;
export type SharePlaceholder = (typeof SHARE_PLACEHOLDERS)[number];

export const SHARE_DEFAULTS: Record<ShareKind, string> = {
  bill: "Dear {customer}, here is your invoice {docNo} from {shop} for {amount}{dueLine}.\n{link}\nThank you!",
  quote: "Dear {customer}, here is our quotation {docNo} from {shop} for {amount}.\n{link}\nPlease let us know to go ahead.",
  receipt: "Dear {customer}, we have received {paid} against {docNo}. Thank you!{dueLine}\n{link}\n— {shop}",
  // used phones (modules/used-devices.md §Share): the seller's buy slip, and the buyer's bill for the phone
  usedBought: "Hello {customer}, here is your buy slip {docNo} from {shop}.\n{device}\nIMEI {imei}\nPrice {amount}, paid {paid}{dueLine}\n{link}",
  usedSold: "Dear {customer}, thank you for buying {device} (IMEI {imei}) from {shop}. Your bill {docNo} for {amount}{dueLine}.\n{link}",
};

export type ShareTemplates = Record<ShareKind, string>;

/** The business's templates; a blank or missing one falls back to the default. */
export function shareTemplatesOf(settings: Record<string, unknown> | null | undefined): ShareTemplates {
  const saved = (settings?.shareTemplates ?? {}) as Partial<Record<ShareKind, unknown>>;
  return Object.fromEntries(SHARE_KINDS.map((k) => [k, typeof saved[k] === "string" && (saved[k] as string).trim() ? (saved[k] as string) : SHARE_DEFAULTS[k]])) as ShareTemplates;
}

/**
 * Fill `{name}` placeholders (case-insensitive). Unknown ones are left as typed so a typo shows. `{dueLine}` =
 * " — balance due {due}" when something is due, else nothing.
 */
export function fillTemplate(tpl: string, vars: Partial<Record<SharePlaceholder, string | null | undefined>> & { dueAmount?: number }): string {
  const due = vars.dueAmount ?? 0;
  const v: Record<string, string> = Object.fromEntries(SHARE_PLACEHOLDERS.map((k) => [k.toLowerCase(), vars[k] ?? ""]));
  v.dueline = due > 0.005 && vars.due ? ` — balance due ${vars.due}` : "";
  return tpl.replace(/\{(\w+)\}/g, (m, name: string) => (name.toLowerCase() in v ? v[name.toLowerCase()]! : m)).replace(/[ \t]+\n/g, "\n").trim();
}
