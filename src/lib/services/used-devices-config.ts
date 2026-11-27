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
  /** what the shop buys: phone, laptop, camera… (docs/30 §1). Each has its own numbers, specs and checklist. */
  deviceTypes: DeviceType[];
};

/** A spec box on Buy. Keys `storage`, `ram`, `colour`, `battery` are kept in their own columns; the rest in `specs`. */
export type SpecKind = "text" | "pick" | "number";
export type SpecField = { key: string; label: string; kind: SpecKind; choices?: string[]; unit?: string };
export const CORE_SPECS = ["storage", "ram", "colour", "battery"] as const;
export type DeviceType = {
  key: string; label: string; icon: string; hidden: boolean;
  /** imei = 15 digits with the Luhn check (phones); serial = any serial / service number */
  idKind: "imei" | "serial";
  idLabel: string;
  /** a second number kept on the unit (IMEI 2, service tag, lens serial); null = not asked */
  extraIdLabel: string | null;
  specs: SpecField[];
  /** its own checklist; null = the shop's main (phone) checklist */
  questions: ConditionQuestion[] | null;
  /** "Came with" chips */
  included: string[];
  /** generic product name: "Used {word} – {brand}" */
  productWord: string;
  /** asking price margin for this type; null = the shop's default */
  marginPercent: number | null;
  /** refuse to save a buy until "data wiped / accounts removed" is ticked */
  requireWipe: boolean;
  /** show the "not reported stolen" tick */
  stolenCheck: boolean;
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


const pick = (key: string, label: string, choices: string[], unit?: string): SpecField => ({ key, label, kind: "pick", choices, ...(unit ? { unit } : {}) });
const text = (key: string, label: string): SpecField => ({ key, label, kind: "text" });
const num = (key: string, label: string, unit?: string): SpecField => ({ key, label, kind: "number", ...(unit ? { unit } : {}) });
const q = (key: string, label: string, category: QuestionCategory, weight: number): ConditionQuestion => ({ key, label, category, weight });
const STORAGE = ["16GB", "32GB", "64GB", "128GB", "256GB", "512GB", "1TB"];
const PC_STORAGE = ["128GB SSD", "256GB SSD", "512GB SSD", "1TB SSD", "500GB HDD", "1TB HDD"];
const RAM = ["2GB", "3GB", "4GB", "6GB", "8GB", "12GB", "16GB", "32GB"];
const BATTERY = num("battery", "Battery health", "%");
const COLOUR = text("colour", "Colour");

const LAPTOP_QUESTIONS: ConditionQuestion[] = [
  q("no_power", "Doesn't power on / restarts", "health", 40), q("battery_weak", "Battery below 80 % / swollen", "health", 15), q("overheating", "Gets hot / fan noise", "health", 8),
  q("keys_issue", "Keys not working", "functional", 10), q("trackpad_issue", "Trackpad fault", "functional", 10), q("ports_issue", "Port fault (USB / HDMI / charging)", "functional", 8),
  q("av_issue", "Webcam / mic / speaker fault", "functional", 8), q("wifi_bt_issue", "Wi-Fi / Bluetooth fault", "functional", 8),
  q("display_issue", "Lines / spots / dead pixels on display", "screen_body", 25), q("screen_cracked", "Screen cracked", "screen_body", 30), q("hinge_issue", "Hinge loose / broken", "screen_body", 12),
  q("body_dents", "Dents / cracks on body", "screen_body", 6), q("body_scratches", "Scratches on lid / body", "screen_body", 3),
  q("account_locked", "BIOS / Apple ID / Windows account locked", "accessories", 40), q("opened_before", "Opened / repaired before", "accessories", 5),
];
const DESKTOP_QUESTIONS: ConditionQuestion[] = [
  q("no_power", "Doesn't power on / restarts", "health", 40), q("overheating", "Gets hot / fan noise", "health", 8),
  q("ports_issue", "Port fault", "functional", 8), q("wifi_bt_issue", "Wi-Fi / Bluetooth fault", "functional", 5), q("disk_issue", "Disk errors / slow", "functional", 12),
  q("body_dents", "Dents / cracks on case", "screen_body", 4),
  q("account_locked", "BIOS / account locked", "accessories", 40), q("opened_before", "Opened / parts changed", "accessories", 5),
];
const WATCH_QUESTIONS: ConditionQuestion[] = [
  q("no_power", "Doesn't power on / restarts", "health", 40), q("battery_weak", "Battery drains fast", "health", 12),
  q("touch_issue", "Touch not working well", "functional", 25), q("sensor_issue", "Heart-rate / other sensor fault", "functional", 10), q("buttons_issue", "Crown / buttons not working", "functional", 8),
  q("screen_cracked", "Screen cracked", "screen_body", 30), q("screen_scratches", "Scratches on screen", "screen_body", 6), q("body_scratches", "Scratches on body", "screen_body", 3),
  q("account_locked", "Still paired / account locked", "accessories", 40),
];
const CAMERA_QUESTIONS: ConditionQuestion[] = [
  q("no_power", "Doesn't power on", "health", 40), q("battery_weak", "Battery weak", "health", 8),
  q("shutter_issue", "Shutter / autofocus fault", "functional", 20), q("sensor_spots", "Spots / dust on sensor", "functional", 10), q("buttons_issue", "Dials / buttons not working", "functional", 8),
  q("lens_issue", "Lens scratches / fungus / haze", "screen_body", 20), q("screen_cracked", "Screen cracked", "screen_body", 12), q("body_scratches", "Scratches / dents on body", "screen_body", 4),
  q("opened_before", "Opened / repaired before", "accessories", 5),
];
const CONSOLE_QUESTIONS: ConditionQuestion[] = [
  q("no_power", "Doesn't power on / restarts", "health", 40), q("overheating", "Gets hot / loud fan", "health", 10),
  q("disc_issue", "Disc drive fault", "functional", 15), q("ports_issue", "HDMI / USB port fault", "functional", 15), q("controller_issue", "Controller drift / buttons", "functional", 10),
  q("body_scratches", "Scratches / cracks on body", "screen_body", 4),
  q("account_locked", "Account still signed in / banned", "accessories", 30), q("opened_before", "Opened / repaired before", "accessories", 5),
];
const TV_QUESTIONS: ConditionQuestion[] = [
  q("no_power", "Doesn't power on", "health", 40),
  q("display_issue", "Lines / spots / dead pixels", "screen_body", 30), q("screen_cracked", "Panel cracked", "screen_body", 60), q("backlight_issue", "Dark patches / backlight fault", "screen_body", 20),
  q("ports_issue", "HDMI / USB port fault", "functional", 10), q("sound_issue", "No sound / distorted", "functional", 10), q("remote_issue", "Remote / smart apps not working", "functional", 6),
  q("opened_before", "Opened / repaired before", "accessories", 5),
];
const SIMPLE_QUESTIONS: ConditionQuestion[] = [
  q("no_power", "Doesn't work / power on", "health", 50), q("works_partly", "Works only partly", "functional", 20),
  q("body_damage", "Cracks / dents", "screen_body", 8), q("body_scratches", "Scratches", "screen_body", 3), q("opened_before", "Opened / repaired before", "accessories", 5),
];
const dtype = (t: Omit<DeviceType, "hidden" | "marginPercent" | "requireWipe" | "stolenCheck" | "extraIdLabel" | "idKind" | "idLabel"> & Partial<DeviceType>): DeviceType => ({
  hidden: false, marginPercent: null, requireWipe: false, stolenCheck: false, extraIdLabel: null, idKind: "serial", idLabel: "Serial no.", ...t,
});
export const DEFAULT_DEVICE_TYPES: DeviceType[] = [
  dtype({ key: "phone", label: "Phone", icon: "📱", idKind: "imei", idLabel: "IMEI 1", extraIdLabel: "IMEI 2", stolenCheck: true,
    specs: [pick("storage", "Storage", STORAGE), pick("ram", "RAM", RAM), COLOUR, BATTERY], questions: null, included: ["box", "bill", "charger", "cable", "cover", "earphones"], productWord: "mobile" }),
  dtype({ key: "tablet", label: "Tablet", icon: "📟", idLabel: "Serial no. / IMEI", stolenCheck: true,
    specs: [pick("storage", "Storage", STORAGE), pick("ram", "RAM", RAM), pick("network", "Network", ["Wi-Fi", "Wi-Fi + Cellular"]), COLOUR, BATTERY], questions: null, included: ["box", "bill", "charger", "cable", "cover", "pen"], productWord: "tablet" }),
  dtype({ key: "laptop", label: "Laptop", icon: "💻", extraIdLabel: "Service tag",
    specs: [text("processor", "Processor"), pick("ram", "RAM", RAM), pick("storage", "Storage", PC_STORAGE), num("screen", "Screen size", "in"), num("battery_cycles", "Battery cycles"), COLOUR],
    questions: LAPTOP_QUESTIONS, included: ["charger", "bag", "box", "bill"], productWord: "laptop" }),
  dtype({ key: "desktop", label: "Desktop", icon: "🖥", extraIdLabel: "Service tag",
    specs: [text("processor", "Processor"), pick("ram", "RAM", RAM), pick("storage", "Storage", PC_STORAGE), text("graphics", "Graphics")],
    questions: DESKTOP_QUESTIONS, included: ["keyboard", "mouse", "power cable", "monitor", "bill"], productWord: "desktop" }),
  dtype({ key: "watch", label: "Smart watch", icon: "⌚",
    specs: [text("size", "Case size"), pick("network", "Connectivity", ["GPS", "GPS + Cellular"]), COLOUR, BATTERY],
    questions: WATCH_QUESTIONS, included: ["charger", "strap", "box", "bill"], productWord: "watch" }),
  dtype({ key: "camera", label: "Camera", icon: "📷", extraIdLabel: "Lens serial",
    specs: [text("lens", "Lens"), num("shutter_count", "Shutter count")],
    questions: CAMERA_QUESTIONS, included: ["battery", "charger", "lens cap", "strap", "bag", "box"], productWord: "camera" }),
  dtype({ key: "console", label: "Console", icon: "🎮",
    specs: [pick("storage", "Storage", ["500GB", "825GB", "1TB", "2TB"]), pick("edition", "Edition", ["Disc", "Digital"])],
    questions: CONSOLE_QUESTIONS, included: ["controller", "power cable", "HDMI cable", "box"], productWord: "console" }),
  dtype({ key: "tv", label: "TV", icon: "📺",
    specs: [num("screen", "Screen size", "in"), pick("resolution", "Resolution", ["HD", "Full HD", "4K"]), pick("smart", "Smart TV", ["Yes", "No"])],
    questions: TV_QUESTIONS, included: ["remote", "stand", "wall mount", "box"], productWord: "TV" }),
  dtype({ key: "audio", label: "Audio", icon: "🎧", hidden: true,
    specs: [text("kind", "Kind"), COLOUR], questions: SIMPLE_QUESTIONS, included: ["case", "cable", "box"], productWord: "audio" }),
  dtype({ key: "other", label: "Other", icon: "📦", specs: [], questions: SIMPLE_QUESTIONS, included: ["box", "bill"], productWord: "device" }),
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
  deviceTypes: DEFAULT_DEVICE_TYPES,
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
    deviceTypes: cleanDeviceTypes(raw.deviceTypes),
  };
}

const str = (v: unknown, max: number) => (typeof v === "string" ? v.trim().slice(0, max) : "");
const slug = (v: unknown) => str(v, 40).toLowerCase().replace(/[^a-z0-9_]+/g, "_").replace(/^_+|_+$/g, "");
function cleanQuestions(v: unknown): ConditionQuestion[] {
  if (!Array.isArray(v)) return [];
  const seen = new Set<string>();
  return v.filter((x) => x && typeof x === "object").map((x) => {
    const r = x as Partial<ConditionQuestion>;
    return { key: slug(r.key), label: str(r.label, 120), category: (r.category && r.category in CATEGORY_LABEL ? r.category : "functional") as QuestionCategory, weight: Math.max(0, Math.min(100, Number(r.weight) || 0)) };
  }).filter((x) => x.key && x.label && !seen.has(x.key) && (seen.add(x.key), true));
}
/** The stored device types, cleaned; none stored = the defaults. Phone is always there (older devices are phones). */
export function cleanDeviceTypes(v: unknown): DeviceType[] {
  if (!Array.isArray(v) || !v.length) return DEFAULT_DEVICE_TYPES;
  const seen = new Set<string>();
  const out: DeviceType[] = [];
  for (const x of v) {
    if (!x || typeof x !== "object") continue;
    const r = x as Partial<DeviceType>;
    const key = slug(r.key);
    if (!key || seen.has(key)) continue;
    seen.add(key);
    const base = DEFAULT_DEVICE_TYPES.find((d) => d.key === key);
    const specKeys = new Set<string>();
    out.push({
      key, label: str(r.label, 40) || base?.label || key, icon: str(r.icon, 8) || base?.icon || "📦", hidden: r.hidden === true,
      idKind: r.idKind === "imei" ? "imei" : "serial",
      idLabel: str(r.idLabel, 40) || (r.idKind === "imei" ? "IMEI 1" : "Serial no."),
      extraIdLabel: str(r.extraIdLabel, 40) || null,
      specs: (Array.isArray(r.specs) ? r.specs : []).filter((f) => f && typeof f === "object").map((f) => {
        const kind: SpecKind = f.kind === "pick" || f.kind === "number" ? f.kind : "text";
        const choices = kind === "pick" && Array.isArray(f.choices) ? f.choices.map((c) => str(c, 40)).filter(Boolean).slice(0, 30) : undefined;
        return { key: slug(f.key), label: str(f.label, 40), kind, ...(choices ? { choices } : {}), ...(str(f.unit, 10) ? { unit: str(f.unit, 10) } : {}) };
      }).filter((f) => f.key && f.label && !specKeys.has(f.key) && (specKeys.add(f.key), true)).slice(0, 20),
      questions: r.questions === null || r.questions === undefined ? null : cleanQuestions(r.questions),
      included: (Array.isArray(r.included) ? r.included : []).map((i) => str(i, 40)).filter(Boolean).slice(0, 20),
      productWord: str(r.productWord, 30) || base?.productWord || "device",
      marginPercent: typeof r.marginPercent === "number" && Number.isFinite(r.marginPercent) && r.marginPercent >= 0 ? r.marginPercent : null,
      requireWipe: r.requireWipe === true, stolenCheck: r.stolenCheck === true,
    });
  }
  if (!out.some((t) => t.key === "phone")) out.unshift({ ...DEFAULT_DEVICE_TYPES[0]!, hidden: true });
  return out;
}

/** The type of a device (unknown key → Phone for old rows, else Other). */
export function deviceTypeOf(s: Pick<UsedDeviceSettings, "deviceTypes">, key: string | null | undefined): DeviceType {
  return s.deviceTypes.find((t) => t.key === (key || "phone")) ?? s.deviceTypes.find((t) => t.key === "other") ?? s.deviceTypes[0] ?? DEFAULT_DEVICE_TYPES[0]!;
}
/** The checklist a type uses. */
export const questionsFor = (s: Pick<UsedDeviceSettings, "questions">, t: DeviceType) => t.questions ?? s.questions;
/** "16GB · i5 11th · 14 in" — the specs worth showing in a list, in the type's order. */
export function specLine(t: DeviceType, core: { storage?: string | null; ram?: string | null; colour?: string | null; batteryHealth?: number | null }, specs: Record<string, string | number | null | undefined> | null | undefined) {
  return t.specs.map((f) => {
    const v = f.key === "battery" ? core.batteryHealth : f.key === "storage" || f.key === "ram" || f.key === "colour" ? core[f.key] : specs?.[f.key];
    if (v == null || v === "") return null;
    return f.key === "battery" ? `battery ${v}%` : f.unit ? `${v} ${f.unit}` : String(v);
  }).filter(Boolean).join(" · ");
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

/** Default prices with the type's own margin, when it has one. */
export const typePrices = (paid: Decimal.Value, s: Pick<UsedDeviceSettings, "marginPercent" | "minMarginPercent">, t: Pick<DeviceType, "marginPercent">) =>
  defaultPrices(paid, { marginPercent: t.marginPercent ?? s.marginPercent, minMarginPercent: s.minMarginPercent });

/** The used product's name: one per brand (generic) or one per model (per_model). */
export function usedProductName(style: UsedDeviceSettings["productStyle"], brand: string, model?: string | null, storage?: string | null, word = "mobile") {
  const b = brand.trim();
  if (style === "per_model" && model?.trim()) return `${b} ${model.trim()}${storage?.trim() ? ` ${storage.trim()}` : ""} – Used`;
  return `Used ${word.trim() || "device"} – ${b}`;
}
