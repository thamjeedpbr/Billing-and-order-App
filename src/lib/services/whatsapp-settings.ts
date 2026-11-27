import type { CountryRow } from "@/lib/countries";
import { waNumber } from "@/lib/phone-core";
/**
 * Settings › Messaging: WhatsApp Cloud API auto-messages (docs/25, modules/repair.md §Messages, modules/rental.md
 * §Messages), kept in `businesses.settings.whatsapp` (jsonb). Pure: no database, no "server-only" — the settings screen
 * reads the same shape. Off by default; while off (or an event is off) the click-to-chat prompts work as before.
 *
 * The access token is stored sealed (lib/db/secret-box.ts, DB_CRED_KEY) and never sent to the browser.
 */
export const WA_EVENTS = ["repair_received", "repair_approval", "repair_ready", "repair_delivered", "repair_estimate", "repair_in_progress", "repair_waiting_parts", "repair_cancelled", "repair_status", "repair_warranty_ending", "rental_quote", "rental_due", "rental_overdue", "feedback_request"] as const;
export type WaEvent = (typeof WA_EVENTS)[number];

export const WA_EVENT_LABEL: Record<WaEvent, string> = {
  repair_received: "Repair — job received",
  repair_approval: "Repair — bill above estimate, needs approval",
  repair_ready: "Repair — ready to collect",
  repair_delivered: "Repair — delivered",
  repair_estimate: "Repair — estimate given",
  repair_in_progress: "Repair — work started",
  repair_waiting_parts: "Repair — waiting for parts",
  repair_cancelled: "Repair — cancelled / returned unrepaired",
  repair_status: "Repair — other status change (general)",
  repair_warranty_ending: "Repair — warranty ending soon (reminder)",
  rental_quote: "Rental — quote made",
  rental_due: "Rental — due back reminder (within 24 h)",
  rental_overdue: "Rental — overdue",
  feedback_request: "Feedback — ask the customer to rate us",
};

/**
 * The template's body variables {{1}}, {{2}}… in this order. The shop creates each template in Meta's WhatsApp
 * Manager with exactly these variables (the screen shows the list next to each event).
 */
export const WA_EVENT_PARAMS: Record<WaEvent, string[]> = {
  repair_received: ["customer", "job no", "device", "tracking link"],
  repair_approval: ["customer", "job no", "device", "new total", "estimate", "approval link"],
  repair_ready: ["customer", "job no", "device", "amount to pay", "tracking link"],
  repair_delivered: ["customer", "job no", "device", "bill total"],
  repair_estimate: ["customer", "job no", "device", "estimate", "tracking link"],
  repair_in_progress: ["customer", "job no", "device", "tracking link"],
  repair_waiting_parts: ["customer", "job no", "device", "tracking link"],
  repair_cancelled: ["customer", "job no", "device", "status"],
  repair_status: ["customer", "job no", "device", "status", "tracking link"],
  repair_warranty_ending: ["customer", "job no", "device", "warranty ends on", "tracking link"],
  rental_quote: ["customer", "rental no", "from", "to", "total", "quote link"],
  rental_due: ["customer", "rental no", "due back", "rental link"],
  rental_overdue: ["customer", "rental no", "was due back", "rental link"],
  feedback_request: ["customer", "what it was for", "feedback link"],
};

export const WA_DEFAULT_TEMPLATE: Record<WaEvent, string> = {
  repair_received: "repair_received", repair_approval: "repair_approval", repair_ready: "repair_ready", repair_delivered: "repair_delivered",
  repair_estimate: "repair_estimate", repair_in_progress: "repair_in_progress", repair_waiting_parts: "repair_waiting_parts", repair_cancelled: "repair_cancelled", repair_status: "repair_status_update", repair_warranty_ending: "repair_warranty_ending",
  rental_quote: "rental_quote", rental_due: "rental_due_back", rental_overdue: "rental_overdue", feedback_request: "feedback_request",
};

/** Which click-to-chat prompt on the job page an auto event replaces (repair-settings.ts message keys). */
export const WA_REPAIR_PROMPT: Partial<Record<WaEvent, string>> = { repair_received: "received", repair_approval: "waiting_approval", repair_ready: "ready", repair_delivered: "delivered",
  repair_estimate: "estimate", repair_in_progress: "in_progress", repair_waiting_parts: "waiting_parts", repair_cancelled: "cancelled", repair_status: "general" };

export type WaEventSetting = { on: boolean; template: string };
export type WhatsappSettings = {
  enabled: boolean;
  /** Meta → WhatsApp → API setup → "Phone number ID" (digits) */
  phoneNumberId: string;
  /** sealed (v1.…); null = not saved */
  accessToken: string | null;
  /** template language code as approved in Meta, e.g. en, en_US, hi, ml */
  language: string;
  /** added to a 10-digit mobile (no country code) */
  countryCode: string;
  /** the public address of the app for tracking / quote links, e.g. https://shop.example.com */
  linkBase: string;
  events: Record<WaEvent, WaEventSetting>;
};

const str = (v: unknown, max: number) => (typeof v === "string" ? v.trim().slice(0, max) : "");
const templateName = (v: unknown, d: string) => { const t = str(v, 512).toLowerCase(); return /^[a-z0-9_]+$/.test(t) ? t : d; };

/** The business's WhatsApp settings with defaults filled in. */
export function whatsappSettings(settings: Record<string, unknown> | null | undefined): WhatsappSettings {
  const w = ((settings ?? {}) as { whatsapp?: Record<string, unknown> }).whatsapp ?? {};
  const ev = (w.events ?? {}) as Record<string, { on?: unknown; template?: unknown } | undefined>;
  const lang = str(w.language, 15);
  const cc = str(w.countryCode, 4).replace(/\D/g, "");
  return {
    enabled: w.enabled === true,
    phoneNumberId: str(w.phoneNumberId, 40).replace(/\D/g, ""),
    accessToken: typeof w.accessToken === "string" && w.accessToken.startsWith("v1.") ? w.accessToken : null,
    language: /^[a-z]{2,3}(_[A-Za-z]{2,4})?$/.test(lang) ? lang : "en",
    // blank = the business's country decides (businesses.country_id, docs/06 §17); kept as an override for old settings
    countryCode: cc,
    linkBase: str(w.linkBase, 200).replace(/\/+$/, ""),
    events: Object.fromEntries(WA_EVENTS.map((e) => [e, { on: ev[e]?.on === true, template: templateName(ev[e]?.template, WA_DEFAULT_TEMPLATE[e]) }])) as Record<WaEvent, WaEventSetting>,
  };
}

/** Auto-messages are really going out for this event (switched on, configured, event on). */
export function waEventOn(settings: Record<string, unknown> | null | undefined, event: WaEvent): boolean {
  const w = whatsappSettings(settings);
  return w.enabled && !!w.phoneNumberId && !!w.accessToken && w.events[event].on;
}

/** The repair click-to-chat prompts that the auto-messages replace (the job page skips offering those). */
export function autoRepairPrompts(settings: Record<string, unknown> | null | undefined): string[] {
  return (Object.keys(WA_REPAIR_PROMPT) as WaEvent[]).filter((e) => waEventOn(settings, e)).map((e) => WA_REPAIR_PROMPT[e]!);
}

/**
 * The WhatsApp number for a stored mobile (docs/06 §17): a home number gets the business country's code (`country`,
 * or the old Messaging override `countryCode`), a "+" number keeps its own. Null for a placeholder ("-", zeros) or
 * anything too short to be a number.
 */
export function waRecipient(mobile: string | null | undefined, country: Pick<CountryRow, "dialCode" | "phoneValidation">, countryCode = ""): string | null {
  if (!mobile || /^[\s0-]*$/.test(mobile)) return null;
  const d = waNumber(mobile, countryCode ? { ...country, dialCode: countryCode } : country);
  return d.length >= 8 && d.length <= 15 && !/^0+$/.test(d) ? d : null;
}
