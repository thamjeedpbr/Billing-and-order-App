/**
 * Settings › Feedback (docs/30 §3), kept in `businesses.settings.feedback` (jsonb). Pure: no I/O — the settings screen,
 * the public page and the service share it. Anything missing falls back to the defaults below.
 */
import type { FeedbackSource } from "@/lib/db/schema/feedback";

export type FeedbackQuestion = { key: string; label: string; on: boolean };
/** when the link goes out after the event: at once (with the event's own message), after 2 hours, next day */
export const SEND_DELAYS = ["now", "2h", "1d"] as const;
export type SendDelay = (typeof SEND_DELAYS)[number];
export type SourceSettings = { on: boolean; delay: SendDelay; title: string; questions: FeedbackQuestion[] };
export type FeedbackSettings = {
  sources: Record<FeedbackSource, SourceSettings>;
  /** ordinary bills: ask a customer at most once in this many days */
  saleOnceInDays: number;
  recommend: boolean;
  comment: boolean;
  /** the customer may change the answer for this many days */
  editDays: number;
  lowRating: { on: boolean; atOrBelow: number; assignTo: number | null; withinDays: number };
  googleReviewUrl: string;
  googleAsk: boolean;
};

export const SOURCE_LABEL: Record<FeedbackSource, string> = { repair: "Repair delivered", rental: "Rental returned", used_device: "Used device sold", sale: "Any bill" };
export const SOURCE_SHORT: Record<FeedbackSource, string> = { repair: "Repairs", rental: "Rentals", used_device: "Used devices", sale: "Bills" };
export const DELAY_LABEL: Record<SendDelay, string> = { now: "Right away", "2h": "2 hours later", "1d": "Next day" };
export const DELAY_MS: Record<SendDelay, number> = { now: 0, "2h": 2 * 3600_000, "1d": 24 * 3600_000 };

const q = (key: string, label: string): FeedbackQuestion => ({ key, label, on: true });
export const DEFAULT_FEEDBACK: FeedbackSettings = {
  sources: {
    repair: { on: true, delay: "now", title: "How was your repair?", questions: [q("quality", "Repair quality"), q("on_time", "Ready on time"), q("staff", "Staff behaviour"), q("updates", "Kept me updated"), q("value", "Value for money")] },
    rental: { on: true, delay: "2h", title: "How was your rental?", questions: [q("condition", "Item condition"), q("easy", "Hand-over and return were easy"), q("value", "Value for money"), q("staff", "Staff behaviour")] },
    used_device: { on: true, delay: "1d", title: "How is your device?", questions: [q("as_described", "Device as described"), q("price", "Fair price"), q("staff", "Staff behaviour")] },
    sale: { on: false, delay: "1d", title: "How was your visit?", questions: [q("product", "Products"), q("price", "Prices"), q("service", "Service")] },
  },
  saleOnceInDays: 30,
  recommend: true,
  comment: true,
  editDays: 30,
  lowRating: { on: true, atOrBelow: 3, assignTo: null, withinDays: 1 },
  googleReviewUrl: "",
  googleAsk: true,
};

const str = (v: unknown, max: number) => (typeof v === "string" ? v.trim().slice(0, max) : "");
const int = (v: unknown, d: number, lo: number, hi: number) => { const n = Math.round(Number(v)); return Number.isFinite(n) ? Math.min(hi, Math.max(lo, n)) : d; };
const slug = (v: unknown) => str(v, 40).toLowerCase().replace(/[^a-z0-9_]+/g, "_").replace(/^_+|_+$/g, "");

/** Only http(s) links are kept (it becomes a button on a public page). */
export function cleanUrl(v: unknown): string {
  const s = str(v, 400);
  if (!s) return "";
  try { const u = new URL(s); return u.protocol === "https:" || u.protocol === "http:" ? u.toString() : ""; } catch { return ""; }
}

/** The business's feedback settings, filled in with the defaults (never trusts the stored jsonb). */
export function feedbackSettings(settings: Record<string, unknown> | null | undefined): FeedbackSettings {
  const raw = ((settings ?? {}) as { feedback?: Partial<FeedbackSettings> }).feedback ?? {};
  const rs = (raw.sources ?? {}) as Partial<Record<FeedbackSource, Partial<SourceSettings>>>;
  const sources = Object.fromEntries((Object.keys(DEFAULT_FEEDBACK.sources) as FeedbackSource[]).map((k) => {
    const d = DEFAULT_FEEDBACK.sources[k]; const r = rs[k] ?? {};
    const seen = new Set<string>();
    const qs = Array.isArray(r.questions)
      ? r.questions.filter((x) => x && typeof x === "object").map((x) => ({ key: slug(x.key), label: str(x.label, 80), on: x.on !== false })).filter((x) => x.key && x.label && !seen.has(x.key) && (seen.add(x.key), true)).slice(0, 10)
      : d.questions;
    return [k, { on: typeof r.on === "boolean" ? r.on : d.on, delay: (SEND_DELAYS as readonly string[]).includes(String(r.delay)) ? (r.delay as SendDelay) : d.delay, title: str(r.title, 80) || d.title, questions: qs }];
  })) as Record<FeedbackSource, SourceSettings>;
  const lr = (raw.lowRating ?? {}) as Partial<FeedbackSettings["lowRating"]>;
  return {
    sources,
    saleOnceInDays: int(raw.saleOnceInDays, DEFAULT_FEEDBACK.saleOnceInDays, 0, 365),
    recommend: typeof raw.recommend === "boolean" ? raw.recommend : DEFAULT_FEEDBACK.recommend,
    comment: typeof raw.comment === "boolean" ? raw.comment : DEFAULT_FEEDBACK.comment,
    editDays: int(raw.editDays, DEFAULT_FEEDBACK.editDays, 0, 365),
    lowRating: {
      on: typeof lr.on === "boolean" ? lr.on : DEFAULT_FEEDBACK.lowRating.on,
      atOrBelow: int(lr.atOrBelow, DEFAULT_FEEDBACK.lowRating.atOrBelow, 1, 4),
      assignTo: lr.assignTo != null && Number.isInteger(Number(lr.assignTo)) && Number(lr.assignTo) > 0 ? Number(lr.assignTo) : null,
      withinDays: int(lr.withinDays, DEFAULT_FEEDBACK.lowRating.withinDays, 0, 30),
    },
    googleReviewUrl: cleanUrl(raw.googleReviewUrl),
    googleAsk: typeof raw.googleAsk === "boolean" ? raw.googleAsk : DEFAULT_FEEDBACK.googleAsk,
  };
}

/** The star questions shown for a source (switched-on ones). */
export const askedQuestions = (s: FeedbackSettings, source: FeedbackSource) => s.sources[source].questions.filter((x) => x.on).map(({ key, label }) => ({ key, label }));

/** Average of the answered star questions, one decimal; null when none. */
export function aspectAverage(aspects: Record<string, number> | null | undefined): number | null {
  const v = Object.values(aspects ?? {}).filter((n) => Number.isFinite(n) && n >= 1 && n <= 5);
  return v.length ? Math.round((v.reduce((a, b) => a + b, 0) / v.length) * 10) / 10 : null;
}

/** Should this rating open a follow-up? */
export const needsFollowUp = (s: FeedbackSettings, rating: number) => s.lowRating.on && rating <= s.lowRating.atOrBelow;
/** what the history says when staff send the Google review link */
export const GOOGLE_ASK_NOTE = "Google review link sent";
/** Show the Google review button for this answer? */
export const showGoogle = (s: FeedbackSettings, rating: number) => s.googleAsk && !!s.googleReviewUrl && rating >= 4;

export const STAR_WORD = ["", "Very poor", "Poor", "Okay", "Good", "Excellent"] as const;
