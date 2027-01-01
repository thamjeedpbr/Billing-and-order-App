/**
 * Settings › Repair (modules/repair.md §11), kept in `businesses.settings.repair` (jsonb). Pure: no database, no
 * "server-only" — the screens read the same shape. Every field falls back to the defaults below.
 */
import { cleanItemTypes, defaultItemTypes, itemTypeOf, type RepairItemType } from "./repair-items";

export type RepairSettings = {
  /** "What's wrong" chips on New job */
  problems: string[];
  /** "Handed in with" chips */
  accessories: string[];
  /** risks the customer accepts */
  risks: string[];
  /** yes / no questions; the answer is kept in `repair_jobs.condition` under the question text */
  conditions: string[];
  /** repair warranty after delivery (days) */
  warrantyDays: number;
  /** the bill may go this % above the estimate before the job waits for the customer's approval */
  overrunPct: number;
  /** default inspection charge offered on Cancel / Return unrepaired */
  inspectionCharge: number;
  /** printed on the job card */
  cardTerms: string;
  /** printed under the delivery receipt / job card after repair */
  afterTerms: string;
  /** the shop's own words for each status (the keys stay fixed: reports and messages depend on them) */
  statusLabels: Record<string, string>;
  /** a warranty re-entry job: labour defaults to 0, parts at cost / 0 / the normal price */
  warrantyLabour: "free" | "normal";
  warrantyParts: "cost" | "free" | "normal";
  /** a product-warranty claim (a phone we sold, still under its warranty): its own pricing rule */
  productWarrantyLabour: "free" | "normal";
  productWarrantyParts: "cost" | "free" | "normal";
  /** saved warranty terms offered at Deliver ("Covers the same fault only", …) */
  warrantyTerms: string[];
  /** the delivery receipt lists the parts fitted (with serials) */
  receiptShowParts: boolean;
  /** the "warranty ending" WhatsApp reminder goes out this many days before the warranty ends (Settings › Messaging switches it on) */
  warrantyNudgeDays: number;
  /** WhatsApp click-to-chat text per event; {customer} {job_no} {device} {status} {total} {due} {estimate} {promised} {track_link} {shop} {shop_phone} {warranty_until} {warranty_note} */
  messages: Record<RepairMessageEvent, string>;
  /** what "Job card" prints on (?format= on the page overrides it) */
  cardFormat: CardFormat;
  /** sticker size on the label printer, mm */
  stickerSize: string;
  /** the customer must sign on screen before the device is handed back */
  signatureAtDelivery: boolean;
  // ── docs/30 §2 (round 4) ──
  /** "Not handed in" chips: what the customer kept (printed on the job card) */
  missingItems: string[];
  /** per device type (used-devices device type keys): its own problem / accessory chips; missing = the lists above */
  typeChips: Record<string, { problems?: string[]; accessories?: string[] }>;
  /** what the shop repairs: phones, cars, appliances… each with its own fields and lists (repair-items.ts) */
  itemTypes: RepairItemType[];
  /** the issues of Repairs › Repair prices, put here by the job screens (never saved): offered first under "What's wrong" */
  issues?: Array<{ name: string; usedFor: string[] | null }>;
  /** brand and model on a job: typed freely, or only picked from Repairs › Repair prices */
  brandModel: "free" | "list";
  /** what the box for another company's job number is called ("Samsung job card ref."); "" = the box is not used */
  refLabel: string;
  /** how fast repairs should be: % of them done within so many days, the same for every branch (Settings › Branch targets) */
  timeTargets: TimeTarget[];
  /** promised time for each priority, in hours from intake (0 = staff pick it); express adds a charge line suggestion */
  priority: { normalHours: number; urgentHours: number; expressHours: number; expressCharge: number };
  /** QC checklist before Ready: the technician ticks it; `secondUser` = someone else must sign it off */
  qc: { on: boolean; required: boolean; secondUser: boolean; items: string[] };
};
export type TimeTarget = { days: number; pct: number };
export const REF_LABEL_MAX = 40;
export const PRIORITIES = ["normal", "urgent", "express"] as const;
export type RepairPriority = (typeof PRIORITIES)[number];
export const PRIORITY_LABEL: Record<RepairPriority, string> = { normal: "Normal", urgent: "Urgent", express: "Express" };
import type { RepairQc } from "@/lib/db/schema/shop-modules";
export type { RepairQc };

export const REPAIR_MESSAGE_EVENTS = ["received", "estimate", "waiting_approval", "in_progress", "waiting_parts", "ready", "delivered", "cancelled", "general"] as const;
export type RepairMessageEvent = (typeof REPAIR_MESSAGE_EVENTS)[number];
export const REPAIR_MESSAGE_LABEL: Record<RepairMessageEvent, string> = {
  received: "Job received", estimate: "Estimate", waiting_approval: "Ask approval (bill above estimate)", in_progress: "Work started", waiting_parts: "Waiting for parts",
  ready: "Ready to collect", delivered: "Delivered", cancelled: "Cancelled / returned", general: "General status update",
};
export const REPAIR_MESSAGE_DEFAULTS: Record<RepairMessageEvent, string> = {
  received: "Hello {customer}, we have received your {device} for repair (job {job_no}).{promised_line} Track it here: {track_link} — {shop}",
  estimate: "Hello {customer}, the repair of your {device} (job {job_no}) will cost about {estimate}. Reply OK to go ahead. Track it here: {track_link} — {shop}",
  waiting_approval: "Hello {customer}, the repair of your {device} (job {job_no}) now comes to {total}, above the estimate {estimate}. Please approve on this link or reply OK: {track_link} — {shop}",
  ready: "Hello {customer}, your {device} (job {job_no}) is ready to collect.{due_line} Track it here: {track_link} — {shop} {shop_phone}",
  delivered: "Thank you {customer}! Your {device} (job {job_no}) was delivered. Bill {total}.{warranty_line} — {shop}",
  cancelled: "Hello {customer}, your {device} (job {job_no}) is {status}. Please collect it. — {shop} {shop_phone}",
  in_progress: "Hello {customer}, we have started work on your {device} (job {job_no}). Track it here: {track_link} — {shop}",
  waiting_parts: "Hello {customer}, your {device} (job {job_no}) is waiting for a part. We will tell you when it arrives. Track it here: {track_link} — {shop}",
  general: "Hello {customer}, your {device} (job {job_no}) is now: {status}. Track it here: {track_link} — {shop}",
};
/** Job card papers: the full page with the customer slip, one tight page, the same on A5, and the receipt roll. */
export const CARD_FORMATS = [["a4", "A4 with customer slip"], ["compact", "A4 one page"], ["a5", "A5 one page"], ["80", "80 mm roll"]] as const;
export type CardFormat = (typeof CARD_FORMATS)[number][0];
export const STICKER_SIZES = ["38x25", "50x25", "50x30", "58x40"] as const;

export const REPAIR_DEFAULTS: RepairSettings = {
  problems: ["Display", "Battery", "Charging port", "Water damage", "Software", "Camera", "Speaker / Mic", "Back glass", "Other"],
  accessories: ["SIM tray", "Cover", "Charger", "Memory card", "Box", "Warranty card"],
  risks: ["Data may be lost", "Display may not survive", "Already opened elsewhere"],
  conditions: ["Screen cracked", "Back cracked", "Powers on", "Touch works"],
  warrantyDays: 30,
  overrunPct: 10,
  inspectionCharge: 0,
  cardTerms: "Items not collected within 30 days of the promised date are not our responsibility. We are not responsible for data loss. Please bring this job card when you collect it.",
  afterTerms: "Repair warranty covers the same fault and the parts fitted. Physical or water damage is not covered.",
  statusLabels: {},
  warrantyLabour: "free",
  warrantyParts: "cost",
  productWarrantyLabour: "free",
  productWarrantyParts: "cost",
  warrantyTerms: ["Covers the same fault only", "Covers the parts fitted", "No warranty on physical or water damage"],
  receiptShowParts: true,
  warrantyNudgeDays: 7,
  messages: { ...REPAIR_MESSAGE_DEFAULTS },
  cardFormat: "a4",
  stickerSize: "50x25",
  signatureAtDelivery: false,
  missingItems: ["Back cover", "SIM tray", "Battery", "Stylus", "Memory card", "Charger", "Remote"],
  typeChips: {
    laptop: { problems: ["Not powering on", "Display", "Keyboard", "Battery", "Charging", "Slow / OS", "Hinge", "Overheating", "Water damage", "Other"], accessories: ["Charger", "Bag", "Mouse", "Box"] },
    tablet: { problems: ["Display", "Battery", "Charging port", "Software", "Camera", "Other"], accessories: ["Charger", "Cover", "Pen", "Box"] },
    watch: { problems: ["Display", "Battery", "Strap", "Not pairing", "Water damage", "Other"], accessories: ["Charger", "Strap", "Box"] },
    tv: { problems: ["No picture", "No sound", "Lines on screen", "Remote", "Board", "Other"], accessories: ["Remote", "Stand", "Power cable"] },
  },
  itemTypes: defaultItemTypes(null, {}),
  brandModel: "free",
  refLabel: "Company job card ref.",
  timeTargets: [{ days: 3, pct: 70 }, { days: 5, pct: 95 }],
  priority: { normalHours: 0, urgentHours: 24, expressHours: 4, expressCharge: 0 },
  qc: { on: false, required: false, secondUser: false, items: ["Powers on", "Display and touch", "Charging", "Calls and mic", "Speaker", "Cameras", "Wi-Fi / Bluetooth", "Buttons", "Face / fingerprint"] },
};

const list = (v: unknown, d: string[]) => (Array.isArray(v) ? v.map((x) => String(x).trim()).filter(Boolean).slice(0, 40) : d);
const num = (v: unknown, d: number, max: number) => { const n = Number(v); return Number.isFinite(n) && n >= 0 ? Math.min(n, max) : d; };
const text = (v: unknown, d: string) => (typeof v === "string" ? v.slice(0, 2000) : d);

/** The business's repair settings with defaults filled in. */
export function repairSettings(settings: Record<string, unknown> | null | undefined): RepairSettings {
  const r = ((settings ?? {}) as { repair?: Record<string, unknown> }).repair ?? {};
  const d = REPAIR_DEFAULTS;
  return {
    problems: list(r.problems, d.problems),
    accessories: list(r.accessories, d.accessories),
    risks: list(r.risks, d.risks),
    conditions: list(r.conditions, d.conditions),
    warrantyDays: Math.round(num(r.warrantyDays, d.warrantyDays, 3650)),
    overrunPct: num(r.overrunPct, d.overrunPct, 1000),
    inspectionCharge: num(r.inspectionCharge, d.inspectionCharge, 1e7),
    cardTerms: text(r.cardTerms, d.cardTerms),
    afterTerms: text(r.afterTerms, d.afterTerms),
    statusLabels: labels(r.statusLabels),
    warrantyLabour: r.warrantyLabour === "normal" ? "normal" : "free",
    warrantyParts: r.warrantyParts === "free" || r.warrantyParts === "normal" ? r.warrantyParts : "cost",
    // a product-warranty claim follows the repair-warranty rule until the shop sets its own
    productWarrantyLabour: r.productWarrantyLabour === "normal" || r.productWarrantyLabour === "free" ? r.productWarrantyLabour : r.warrantyLabour === "normal" ? "normal" : "free",
    productWarrantyParts: r.productWarrantyParts === "free" || r.productWarrantyParts === "normal" || r.productWarrantyParts === "cost" ? r.productWarrantyParts : r.warrantyParts === "free" || r.warrantyParts === "normal" ? r.warrantyParts : "cost",
    warrantyTerms: Array.isArray(r.warrantyTerms) ? r.warrantyTerms.map((x) => String(x).trim().slice(0, 300)).filter(Boolean).slice(0, 20) : d.warrantyTerms,
    receiptShowParts: r.receiptShowParts !== false,
    warrantyNudgeDays: Math.max(1, Math.round(num(r.warrantyNudgeDays, d.warrantyNudgeDays, 90))),
    messages: Object.fromEntries(REPAIR_MESSAGE_EVENTS.map((e) => {
      const m = (r.messages as Record<string, unknown> | undefined)?.[e];
      return [e, typeof m === "string" && m.trim() ? m.slice(0, 1000) : REPAIR_MESSAGE_DEFAULTS[e]];
    })) as Record<RepairMessageEvent, string>,
    cardFormat: CARD_FORMATS.find(([k]) => k === r.cardFormat)?.[0] ?? d.cardFormat,
    stickerSize: (STICKER_SIZES as readonly string[]).includes(String(r.stickerSize)) ? String(r.stickerSize) : d.stickerSize,
    signatureAtDelivery: r.signatureAtDelivery === true,
    missingItems: list(r.missingItems, d.missingItems),
    typeChips: typeChips(r.typeChips, d.typeChips),
    itemTypes: cleanItemTypes(r.itemTypes) ?? defaultItemTypes(((settings ?? {}) as { used_devices?: { deviceTypes?: unknown } }).used_devices?.deviceTypes, typeChips(r.typeChips, {})),
    brandModel: r.brandModel === "list" ? "list" : "free",
    refLabel: typeof r.refLabel === "string" ? r.refLabel.trim().slice(0, REF_LABEL_MAX) : d.refLabel,
    timeTargets: timeTargets(r.timeTargets) ?? d.timeTargets,
    priority: (() => { const p = (r.priority ?? {}) as Record<string, unknown>; return {
      normalHours: Math.round(num(p.normalHours, d.priority.normalHours, 2400)), urgentHours: Math.round(num(p.urgentHours, d.priority.urgentHours, 2400)),
      expressHours: Math.round(num(p.expressHours, d.priority.expressHours, 2400)), expressCharge: num(p.expressCharge, d.priority.expressCharge, 1e7) }; })(),
    qc: (() => { const q = (r.qc ?? {}) as Record<string, unknown>; return { on: q.on === true, required: q.on === true && q.required === true, secondUser: q.on === true && q.secondUser === true, items: list(q.items, d.qc.items) }; })(),
  };
}

/** Two targets, the shorter time first; anything else = not set. */
function timeTargets(v: unknown): TimeTarget[] | null {
  if (!Array.isArray(v) || v.length !== 2) return null;
  const out = v.map((x) => ({ days: Math.round(Number(x?.days)), pct: Math.round(Number(x?.pct)) }));
  return out.every((x) => x.days >= 1 && x.days <= 365 && x.pct >= 1 && x.pct <= 100) && out[0]!.days < out[1]!.days ? out : null;
}

function typeChips(v: unknown, d: RepairSettings["typeChips"]): RepairSettings["typeChips"] {
  if (!v || typeof v !== "object") return d;
  const out: RepairSettings["typeChips"] = {};
  for (const [k, c] of Object.entries(v as Record<string, unknown>).slice(0, 40)) {
    if (!/^[a-z0-9_]{1,40}$/.test(k) || !c || typeof c !== "object") continue;
    const x = c as Record<string, unknown>;
    out[k] = { ...(Array.isArray(x.problems) ? { problems: list(x.problems, []) } : {}), ...(Array.isArray(x.accessories) ? { accessories: list(x.accessories, []) } : {}) };
  }
  return out;
}

/** The lists for an item type: its own when it has them, else the shop's main ones. */
export function chipsFor(s: RepairSettings, deviceType: string | null | undefined) {
  const t = itemTypeOf(s.itemTypes, deviceType);
  const issues = (s.issues ?? []).filter((i) => !i.usedFor || i.usedFor.includes(t.key)).map((i) => i.name), listed = new Set(issues.map((x) => x.toLowerCase()));
  return {
    type: t, problems: [...issues, ...(t.problems?.length ? t.problems : s.problems).filter((x) => !listed.has(x.toLowerCase()))], accessories: t.accessories ?? s.accessories, missing: t.missing ?? s.missingItems,
    risks: t.risks ?? s.risks, conditions: t.conditions ?? s.conditions, qc: t.qc?.length ? t.qc : s.qc.items,
  };
}

/** The promised time a priority gives (null = staff pick it). */
export function promisedFor(s: RepairSettings, p: RepairPriority, from = new Date()): Date | null {
  const h = p === "express" ? s.priority.expressHours : p === "urgent" ? s.priority.urgentHours : s.priority.normalHours;
  return h > 0 ? new Date(from.getTime() + h * 3600_000) : null;
}

/** Is the QC done (and signed off when a second user is needed)? */
export function qcDone(s: RepairSettings, qc: RepairQc | null | undefined) {
  if (!qc?.at) return false;
  return !s.qc.secondUser || !!qc.signedAt;
}

/** Only known status keys, short trimmed labels; blank = the default label. */
function labels(v: unknown): Record<string, string> {
  if (!v || typeof v !== "object") return {};
  const out: Record<string, string> = {};
  for (const [k, l] of Object.entries(v as Record<string, unknown>)) if (k in REPAIR_STATUS_LABEL && typeof l === "string" && l.trim()) out[k] = l.trim().slice(0, 40);
  return out;
}

/** Status key → the shop's label (Settings › Repair), else the default. */
export function statusLabels(s: Pick<RepairSettings, "statusLabels">): Record<string, string> {
  return { ...REPAIR_STATUS_LABEL, ...s.statusLabels };
}

export type RepairMessageVars = {
  customer: string; job_no: string; device: string; status: string; total: string; due: string; estimate: string; promised: string;
  track_link: string; shop: string; shop_phone: string; warranty: string;
  /** the repair warranty's last day and what it covers ("" when the job has none) */
  warranty_until?: string; warranty_note?: string;
};
/**
 * Fill a message template. `{x_line}` helpers expand to a short sentence only when the value is there (no "Due: ₹0").
 * Unknown `{words}` stay as typed, so a typo is visible in the preview.
 */
export function renderRepairMessage(template: string, v: RepairMessageVars & { hasDue?: boolean }) {
  const lines: Record<string, string> = {
    promised_line: v.promised ? ` Promised by ${v.promised}.` : "",
    due_line: v.hasDue ? ` Amount to pay: ${v.due}.` : "",
    warranty_line: v.warranty ? ` Repair warranty till ${v.warranty}.` : "",
  };
  v = { warranty_until: v.warranty, warranty_note: "", ...v };
  return template.replace(/\{([a-z_]+)\}/gi, (all, word: string) => { const k = word.toLowerCase(); return k in lines ? lines[k]! : k in v ? String((v as Record<string, unknown>)[k] ?? "") : all; }).replace(/[ \t]{2,}/g, " ").trim();
}

/** The message that fits a job's status now. */
export function messageEventFor(status: string): RepairMessageEvent {
  if (status === "waiting_approval") return "waiting_approval";
  if (status === "in_progress") return "in_progress";
  if (status === "waiting_parts") return "waiting_parts";
  if (status === "ready") return "ready";
  if (status === "delivered") return "delivered";
  if (status === "cancelled" || status === "returned_unrepaired") return "cancelled";
  return "received";
}

export const REPAIR_STATUS_LABEL: Record<string, string> = {
  received: "Received", diagnosing: "Diagnosing", waiting_approval: "Waiting approval", waiting_parts: "Waiting for parts",
  in_progress: "In progress", ready: "Ready", delivered: "Delivered", cancelled: "Cancelled", returned_unrepaired: "Returned unrepaired",
};
export const REPAIR_OPEN = ["received", "diagnosing", "waiting_approval", "waiting_parts", "in_progress", "ready"] as const;
export const REPAIR_CLOSED = ["delivered", "cancelled", "returned_unrepaired"] as const;
export const isOpenStatus = (s: string) => (REPAIR_OPEN as readonly string[]).includes(s);
export const LOCK_TYPES = ["none", "pin", "password", "pattern"] as const;
export type LockType = (typeof LOCK_TYPES)[number];

// ───────────────────────────── warranty ─────────────────────────────
/** The quick picks at Deliver (days). 0 = no warranty. */
export const WARRANTY_CHOICES = [[0, "No warranty"], [7, "1 week"], [30, "1 month"], [90, "3 months"], [180, "6 months"], [365, "1 year"]] as const;
/** A product warranty (the `warranties` master: 6 months, 1 year…) in days, as the part-warranty default. */
export function warrantyDaysOf(duration: number | null | undefined, unit: string | null | undefined): number | null {
  const n = Number(duration);
  if (!Number.isFinite(n) || n <= 0) return null;
  const u = String(unit ?? "months").toLowerCase();
  return Math.round(n * (u.startsWith("day") ? 1 : u.startsWith("week") ? 7 : u.startsWith("year") ? 365 : 30));
}
/** "3 months" / "45 days" / "1 year" for a number of warranty days. */
export function warrantyDaysText(days: number | null | undefined): string {
  const n = Number(days);
  if (!Number.isFinite(n) || n <= 0) return "No warranty";
  const hit = WARRANTY_CHOICES.find(([d]) => d === n);
  if (hit) return hit[1];
  if (n % 365 === 0) return `${n / 365} years`;
  if (n % 30 === 0) return `${n / 30} months`;
  return `${n} days`;
}
/** Whole days from `today` to `until` (both YYYY-MM-DD): 0 = ends today, negative = ended. */
export function daysLeft(until: string, today: string): number {
  return Math.round((Date.parse(`${until}T00:00:00Z`) - Date.parse(`${today}T00:00:00Z`)) / 86_400_000);
}
/** "Under warranty: 12 days left" / "Warranty ends today" / "Warranty ended 3 days ago". */
export function warrantyStateText(until: string | null | undefined, today: string): string {
  if (!until) return "No warranty";
  const n = daysLeft(until, today);
  if (n > 0) return `Under warranty: ${n} day${n === 1 ? "" : "s"} left`;
  if (n === 0) return "Under warranty: ends today";
  return `Warranty ended ${-n} day${n === -1 ? "" : "s"} ago`;
}
export const REPAIR_WARRANTY_FILTERS = [["claims", "Warranty claims (came back)"], ["claimed", "Delivered — warranty claimed"], ["active", "Delivered — under warranty"], ["ending", "Warranty ending in 7 days"], ["intake", "Customer's own warranty"]] as const;
export type RepairWarrantyFilter = (typeof REPAIR_WARRANTY_FILTERS)[number][0];
