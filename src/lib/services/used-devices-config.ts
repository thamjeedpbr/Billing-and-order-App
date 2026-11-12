import Decimal from "decimal.js";

/**
 * Settings › Used devices (modules/used-devices.md §8) and the pure helpers the buy screen and the service share:
 * the condition checklist, grade suggestion and the default asking / minimum price. No I/O — safe on the client.
 * Stored in `businesses.settings.used_devices` (jsonb); anything missing falls back to the defaults below.
 */
export type QuestionCategory = "health" | "functional" | "screen_body" | "accessories";
export const CATEGORY_LABEL: Record<QuestionCategory, string> = { health: "Health", functional: "Functional problems", screen_body: "Screen / body", accessories: "Locks & history" };

/** A yes/no question. Answer `true` = "yes, this problem is there"; `weight` points come off the 100 score. */
export type ConditionQuestion = { key: string; label: string; category: QuestionCategory; weight: number };
export type GradeBand = { grade: "A" | "B" | "C" | "D"; label: string; minScore: number };

export type UsedDeviceSettings = {
  productStyle: "generic" | "per_model";
  questions: ConditionQuestion[];
  grades: GradeBand[];
  idRequired: boolean;
  /** default asking price = paid × (1 + marginPercent / 100) */
  marginPercent: number;
  /** default minimum price = paid × (1 + minMarginPercent / 100) */
  minMarginPercent: number;
  /** checking warranty given on resale (0 = none); set on the used products as a warranty */
  warrantyDays: number;
  marginSchemeDefault: boolean;
  declarationText: string;
};

export const DEFAULT_QUESTIONS: ConditionQuestion[] = [
  { key: "battery_service", label: "Battery needs service / drains fast", category: "health", weight: 10 },
  { key: "overheating", label: "Gets hot", category: "health", weight: 8 },
  { key: "restarts", label: "Restarts or hangs by itself", category: "health", weight: 12 },
  { key: "water_damage", label: "Signs of water damage", category: "health", weight: 25 },
  { key: "touch_issue", label: "Touch not working well", category: "functional", weight: 25 },
  { key: "display_issue", label: "Lines / spots / dead pixels on display", category: "functional", weight: 25 },
  { key: "camera_issue", label: "Camera fault", category: "functional", weight: 12 },
  { key: "speaker_mic_issue", label: "Speaker / mic fault", category: "functional", weight: 10 },
  { key: "charging_issue", label: "Charging port fault", category: "functional", weight: 10 },
  { key: "network_issue", label: "No network / SIM not detected", category: "functional", weight: 20 },
  { key: "wifi_bt_issue", label: "Wi-Fi / Bluetooth fault", category: "functional", weight: 8 },
  { key: "buttons_issue", label: "Buttons not working", category: "functional", weight: 6 },
  { key: "biometric_issue", label: "Fingerprint / Face ID not working", category: "functional", weight: 8 },
  { key: "sensor_issue", label: "Proximity / other sensors fault", category: "functional", weight: 5 },
  { key: "screen_cracked", label: "Screen cracked", category: "screen_body", weight: 25 },
  { key: "screen_scratches", label: "Scratches on screen", category: "screen_body", weight: 6 },
  { key: "screen_replaced", label: "Screen replaced (not original)", category: "screen_body", weight: 8 },
  { key: "back_cracked", label: "Back glass cracked", category: "screen_body", weight: 12 },
  { key: "body_dents", label: "Dents on frame", category: "screen_body", weight: 6 },
  { key: "body_scratches", label: "Scratches on body", category: "screen_body", weight: 3 },
  { key: "account_locked", label: "iCloud / Google account still signed in", category: "accessories", weight: 40 },
  { key: "network_locked", label: "Locked to one network", category: "accessories", weight: 15 },
  { key: "opened_before", label: "Opened / repaired before", category: "accessories", weight: 5 },
  { key: "parts_replaced", label: "Other parts replaced", category: "accessories", weight: 6 },
];

export const DEFAULT_GRADES: GradeBand[] = [
  { grade: "A", label: "Like new", minScore: 90 },
  { grade: "B", label: "Good", minScore: 75 },
  { grade: "C", label: "Fair", minScore: 50 },
  { grade: "D", label: "Faulty", minScore: 0 },
];

export const DEFAULT_SETTINGS: UsedDeviceSettings = {
  productStyle: "generic",
  questions: DEFAULT_QUESTIONS,
  grades: DEFAULT_GRADES,
  idRequired: true,
  marginPercent: 20,
  minMarginPercent: 5,
  warrantyDays: 0,
  marginSchemeDefault: true,
  declarationText: "I am the owner of this device. It is not stolen, and I have the right to sell it. I have removed my accounts and data.",
};

export const INCLUDED_ITEMS = ["box", "bill", "charger", "cable", "cover", "earphones"] as const;
export const ID_TYPES = ["Aadhaar", "Driving licence", "Voter ID", "PAN", "Passport", "Other"] as const;
export const GRADES = ["A", "B", "C", "D"] as const;

/** The business's settings, filled in with the defaults (never trusts the shape of the stored jsonb). */
export function usedDeviceSettings(settings: Record<string, unknown> | null | undefined): UsedDeviceSettings {
  const raw = (settings?.used_devices ?? {}) as Partial<UsedDeviceSettings>;
  const n = (v: unknown, d: number) => (typeof v === "number" && Number.isFinite(v) ? v : d);
  const questions = Array.isArray(raw.questions) && raw.questions.length
    ? raw.questions.filter((q) => q && typeof q.key === "string" && typeof q.label === "string").map((q) => ({ key: q.key, label: q.label, category: (q.category in CATEGORY_LABEL ? q.category : "functional") as QuestionCategory, weight: n(q.weight, 0) }))
    : DEFAULT_QUESTIONS;
  const grades = Array.isArray(raw.grades) && raw.grades.length === 4
    ? DEFAULT_GRADES.map((g) => { const r = raw.grades!.find((x) => x?.grade === g.grade); return { grade: g.grade, label: typeof r?.label === "string" && r.label ? r.label : g.label, minScore: n(r?.minScore, g.minScore) }; })
    : DEFAULT_GRADES;
  return {
    productStyle: raw.productStyle === "per_model" ? "per_model" : "generic",
    questions, grades,
    idRequired: typeof raw.idRequired === "boolean" ? raw.idRequired : DEFAULT_SETTINGS.idRequired,
    marginPercent: n(raw.marginPercent, DEFAULT_SETTINGS.marginPercent),
    minMarginPercent: n(raw.minMarginPercent, DEFAULT_SETTINGS.minMarginPercent),
    warrantyDays: Math.max(0, Math.floor(n(raw.warrantyDays, 0))),
    marginSchemeDefault: typeof raw.marginSchemeDefault === "boolean" ? raw.marginSchemeDefault : DEFAULT_SETTINGS.marginSchemeDefault,
    declarationText: typeof raw.declarationText === "string" && raw.declarationText.trim() ? raw.declarationText : DEFAULT_SETTINGS.declarationText,
  };
}

/** 100 minus the weights of the problems answered "yes" (never below 0). */
export function conditionScore(questions: ConditionQuestion[], answers: Record<string, boolean | null | undefined>): number {
  const off = questions.reduce((a, q) => a + (answers[q.key] === true ? Math.max(0, q.weight) : 0), 0);
  return Math.max(0, 100 - off);
}

/** The grade whose band the score falls in (bands checked from the highest minimum down). */
export function suggestGrade(grades: GradeBand[], score: number): GradeBand["grade"] {
  const sorted = [...grades].sort((a, b) => b.minScore - a.minScore);
  return (sorted.find((g) => score >= g.minScore) ?? sorted[sorted.length - 1]!).grade;
}

export const gradeLabel = (grades: GradeBand[], g: string | null | undefined) => (g ? grades.find((x) => x.grade === g)?.label ?? g : null);

/** Default asking and minimum price from the price paid (rounded to whole rupees). */
export function defaultPrices(paid: Decimal.Value, s: Pick<UsedDeviceSettings, "marginPercent" | "minMarginPercent">) {
  const p = new Decimal(paid || 0);
  return {
    asking: p.mul(new Decimal(100).plus(s.marginPercent)).div(100).toDecimalPlaces(0, Decimal.ROUND_HALF_UP).toString(),
    min: p.mul(new Decimal(100).plus(s.minMarginPercent)).div(100).toDecimalPlaces(0, Decimal.ROUND_HALF_UP).toString(),
  };
}

/** The used product's name for a phone: one per brand (generic) or one per model (per_model). */
export function usedProductName(style: UsedDeviceSettings["productStyle"], brand: string, model?: string | null, storage?: string | null) {
  const b = brand.trim();
  if (style === "per_model" && model?.trim()) return `${b} ${model.trim()}${storage?.trim() ? ` ${storage.trim()}` : ""} – Used`;
  return `Used mobile – ${b}`;
}
