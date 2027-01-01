/**
 * What a shop repairs (Settings › Repair › Items): a phone, a car, a washing machine, a drill… Each type brings its own
 * words and lists to New job: what its number is called (IMEI, registration no., serial no.), extra fields (kilometres,
 * fuel level), problem chips, what comes with it, condition questions, and whether a screen lock is asked.
 * Pure: no database, no "server-only". Kept in `businesses.settings.repair.itemTypes`; a job stores the type's key in
 * `repair_jobs.device_type` and the extra fields in `item_details`.
 */
export type ItemField = { key: string; label: string; kind: "text" | "number" | "pick"; choices?: string[]; unit?: string };
export type RepairItemType = {
  key: string; label: string; icon: string;
  /** offered on New job (old jobs keep their type when it is switched off) */
  on: boolean;
  /** the main number, kept in `imei` (it finds the earlier jobs and our own sale) and the second one, `imei_2` */
  idLabel: string; idHint: string; id2Label: string | null;
  brandHint: string; modelHint: string;
  /** ask for a PIN / password / pattern */
  lock: boolean;
  fields: ItemField[];
  /** its own lists; missing = the shop's main lists */
  problems?: string[]; accessories?: string[]; missing?: string[]; conditions?: string[]; risks?: string[]; qc?: string[];
};
export const ITEM_LISTS = ["problems", "accessories", "missing", "conditions", "risks", "qc"] as const;
export type ItemListKey = (typeof ITEM_LISTS)[number];

const T = (t: Pick<RepairItemType, "key" | "label" | "icon"> & Partial<RepairItemType>): RepairItemType => ({
  on: true, idLabel: "Serial no.", idHint: "Scan or type", id2Label: null, brandHint: "", modelHint: "", lock: false, fields: [], ...t,
});
const pick = (key: string, label: string, choices: string[]): ItemField => ({ key, label, kind: "pick", choices });
const num = (key: string, label: string, unit: string): ItemField => ({ key, label, kind: "number", unit });
const txt = (key: string, label: string): ItemField => ({ key, label, kind: "text" });

const FUEL = pick("fuel_level", "Fuel level", ["Empty", "¼", "½", "¾", "Full"]);
const APPLIANCE_RISKS = ["Old parts may break when opened", "More faults may show once opened"];
const SCREEN_RISKS = ["Data may be lost", "Already opened elsewhere"];

/** The first type is what New job opens with, until the user picks another (the browser remembers it). */
export const DEFAULT_ITEM_TYPES: RepairItemType[] = [
  T({ key: "phone", label: "Phone", icon: "📱", idLabel: "IMEI / serial", idHint: "Scan or *#06#", id2Label: "IMEI 2", brandHint: "Samsung", modelHint: "Galaxy A15", lock: true }),
  T({ key: "tablet", label: "Tablet", icon: "📟", idLabel: "Serial no. / IMEI", brandHint: "Apple", modelHint: "iPad 10", lock: true,
    problems: ["Display", "Battery", "Charging port", "Software", "Camera", "Other"], accessories: ["Charger", "Cover", "Pen", "Box"] }),
  T({ key: "laptop", label: "Laptop", icon: "💻", id2Label: "Service tag", brandHint: "Dell", modelHint: "Inspiron 15", lock: true,
    problems: ["Not powering on", "Display", "Keyboard", "Battery", "Charging", "Slow / OS", "Hinge", "Overheating", "Water damage", "Other"], accessories: ["Charger", "Bag", "Mouse", "Box"],
    missing: ["Charger", "Battery", "Hard disk / SSD", "Screws"], conditions: ["Powers on", "Screen cracked", "Keys missing", "Body cracked"],
    qc: ["Powers on", "Display", "Keyboard and touchpad", "Charging", "Wi-Fi / Bluetooth", "Speaker and mic", "Camera", "USB ports"] }),
  T({ key: "desktop", label: "Desktop", icon: "🖥", id2Label: "Service tag", brandHint: "HP", modelHint: "ProDesk 400", lock: true,
    problems: ["Not powering on", "No display", "Slow / OS", "Hard disk", "Noise / fan", "Restarts", "Other"], accessories: ["Power cable", "Keyboard", "Mouse", "Monitor"],
    missing: ["Power cable", "Hard disk / SSD", "RAM", "Side panel"], conditions: ["Powers on", "Display comes", "Body damaged"],
    qc: ["Powers on", "Display", "USB ports", "Network", "Sound", "Runs without restarting"] }),
  T({ key: "watch", label: "Smart watch", icon: "⌚", brandHint: "Apple", modelHint: "Watch SE", lock: true,
    problems: ["Display", "Battery", "Strap", "Not pairing", "Water damage", "Other"], accessories: ["Charger", "Strap", "Box"], missing: ["Strap", "Charger"] }),
  T({ key: "camera", label: "Camera", icon: "📷", id2Label: "Lens serial", brandHint: "Canon", modelHint: "EOS 200D",
    problems: ["Not powering on", "Lens", "Shutter", "Display", "Memory card", "Focus", "Water damage", "Other"], accessories: ["Battery", "Charger", "Lens", "Lens cap", "Strap", "Bag", "Memory card"],
    missing: ["Battery", "Lens cap", "Memory card"], conditions: ["Powers on", "Lens scratched", "Body damaged"], risks: SCREEN_RISKS, qc: ["Powers on", "Takes photos", "Focus", "Display", "Memory card read"] }),
  T({ key: "console", label: "Console", icon: "🎮", brandHint: "Sony", modelHint: "PlayStation 5",
    problems: ["Not powering on", "No picture", "Disc drive", "Overheating", "Controller", "Other"], accessories: ["Controller", "Power cable", "HDMI cable", "Game disc"],
    missing: ["Controller", "Power cable"], conditions: ["Powers on", "Picture comes", "Body damaged"], risks: SCREEN_RISKS, qc: ["Powers on", "Picture and sound", "Controller pairs", "Disc reads"] }),
  T({ key: "tv", label: "TV", icon: "📺", brandHint: "LG", modelHint: "43UP7500", fields: [num("screen", "Screen size", "in")],
    problems: ["No picture", "No sound", "Lines on screen", "Remote", "Board", "Other"], accessories: ["Remote", "Stand", "Power cable"],
    missing: ["Remote", "Stand", "Power cable"], conditions: ["Powers on", "Screen cracked", "Lines on screen"], risks: APPLIANCE_RISKS, qc: ["Picture", "Sound", "Remote works", "HDMI ports"] }),
  T({ key: "vehicle", label: "Car / van", icon: "🚗", idLabel: "Registration no.", idHint: "KL 07 AB 1234", id2Label: "Chassis no. (VIN)", brandHint: "Maruti Suzuki", modelHint: "Swift VXi 2019",
    fields: [num("kilometres", "Kilometres", "km"), FUEL, pick("fuel", "Fuel", ["Petrol", "Diesel", "CNG", "Hybrid", "Electric"]), txt("engine_no", "Engine no.")],
    problems: ["Service due", "Engine", "Brakes", "Clutch / gear", "Suspension", "AC", "Electrical", "Battery", "Tyres", "Dent / paint", "Accident", "Other"],
    accessories: ["Key", "Spare key", "RC book", "Insurance paper", "Spare wheel", "Jack and tools", "Stereo"],
    missing: ["Spare wheel", "Jack and tools", "RC book", "Spare key", "Floor mats"],
    conditions: ["Starts", "Scratches", "Dents", "Glass cracked", "Warning light on", "Tyres good"],
    risks: ["Our staff may test drive it", "More faults may show once opened", "Old or rusted parts may break", "Valuables left inside are not our responsibility"],
    qc: ["Test drive done", "Brakes", "Lights and horn", "Oils and coolant topped up", "No leaks", "No warning lights", "Cleaned"] }),
  T({ key: "two_wheeler", label: "Bike / scooter", icon: "🛵", idLabel: "Registration no.", idHint: "KL 07 AB 1234", id2Label: "Chassis no.", brandHint: "Honda", modelHint: "Activa 6G",
    fields: [num("kilometres", "Kilometres", "km"), FUEL, txt("engine_no", "Engine no.")],
    problems: ["Service due", "Not starting", "Engine", "Brakes", "Clutch / gear", "Chain", "Electrical", "Battery", "Tyres", "Accident", "Other"],
    accessories: ["Key", "Spare key", "RC book", "Helmet", "Tool kit"], missing: ["Helmet", "Tool kit", "RC book", "Mirror"],
    conditions: ["Starts", "Scratches", "Dents", "Mirrors OK", "Tyres good"],
    risks: ["Our staff may test ride it", "More faults may show once opened", "Old or rusted parts may break"],
    qc: ["Test ride done", "Brakes", "Lights and horn", "Chain set", "No leaks", "Tyre pressure"] }),
  T({ key: "bicycle", label: "Bicycle", icon: "🚲", on: false, idLabel: "Frame no.", brandHint: "Hero", modelHint: "Sprint 26T",
    problems: ["Puncture", "Brakes", "Gears", "Chain", "Wheel bent", "Service", "Other"], accessories: ["Lock", "Light", "Bottle holder"], missing: ["Lock", "Light", "Bell"],
    conditions: ["Rides", "Rusted", "Wheel bent"], risks: ["Old or rusted parts may break"], qc: ["Brakes", "Gears", "Tyre pressure", "Test ride done"] }),
  T({ key: "appliance", label: "Home appliance", icon: "🧺", brandHint: "Samsung", modelHint: "Washing machine 7 kg",
    fields: [pick("kind", "Kind", ["Washing machine", "Fridge", "Microwave / oven", "Mixer / grinder", "Dishwasher", "Water heater", "Water purifier", "Vacuum cleaner", "Iron", "Fan", "Other"])],
    problems: ["Not working", "Noise", "Leaking", "Not heating", "Not cooling", "Motor", "Board", "Door / lid", "Power cable", "Service", "Other"],
    accessories: ["Power cable", "Pipe", "Jar", "Tray / rack", "Remote"], missing: ["Power cable", "Pipe", "Jar", "Tray / rack"],
    conditions: ["Powers on", "Rusted", "Dents", "Leaking"], risks: APPLIANCE_RISKS, qc: ["Runs a full cycle", "No leaks", "No noise", "Earth / wiring safe"] }),
  T({ key: "ac", label: "Air conditioner", icon: "❄️", on: false, id2Label: "Outdoor unit serial", brandHint: "Daikin", modelHint: "Split 1.5 ton",
    fields: [pick("kind", "Kind", ["Split", "Window", "Cassette", "Portable"]), num("capacity", "Capacity", "ton")],
    problems: ["Not cooling", "Water leaking", "Gas leak", "Noise", "Not powering on", "Remote", "Service / cleaning", "Other"], accessories: ["Remote", "Stabiliser"], missing: ["Remote"],
    conditions: ["Powers on", "Cools", "Leaking water"], risks: APPLIANCE_RISKS, qc: ["Cooling checked", "Gas pressure", "No leaks", "Drain clear", "Remote works"] }),
  T({ key: "printer", label: "Printer", icon: "🖨", on: false, brandHint: "Canon", modelHint: "G2010", fields: [num("pages", "Page count", "pages")],
    problems: ["Not printing", "Paper jam", "Lines / faded", "Ink / toner", "Not connecting", "Scanner", "Other"], accessories: ["Power cable", "USB cable", "Cartridge"], missing: ["Power cable", "Cartridge"],
    conditions: ["Powers on", "Prints"], risks: APPLIANCE_RISKS, qc: ["Test page", "Scan", "Connects"] }),
  T({ key: "tool", label: "Machine / tool", icon: "🛠", brandHint: "Bosch", modelHint: "GSB 500 drill", fields: [num("hours", "Running hours", "h")],
    problems: ["Not starting", "Motor", "Gear", "Switch", "Power cable", "Bearing / noise", "Blade / bit", "Service", "Other"], accessories: ["Case", "Battery", "Charger", "Bits / blades", "Handle"], missing: ["Battery", "Charger", "Handle", "Guard"],
    conditions: ["Runs", "Rusted", "Body cracked", "Cable damaged"], risks: APPLIANCE_RISKS, qc: ["Runs under load", "Switch", "Guard fitted", "Cable safe"] }),
  T({ key: "audio", label: "Audio", icon: "🎧", on: false, brandHint: "JBL", modelHint: "Flip 6",
    problems: ["No sound", "Battery", "Charging", "Not pairing", "One side only", "Other"], accessories: ["Case", "Cable", "Remote"], missing: ["Case", "Cable"], conditions: ["Powers on", "Body damaged"], risks: APPLIANCE_RISKS, qc: ["Sound both sides", "Pairs", "Charging"] }),
  T({ key: "jewellery", label: "Watch / jewellery", icon: "💍", on: false, idLabel: "Serial / tag no.", brandHint: "Titan", modelHint: "Gents steel", fields: [num("weight", "Weight", "g"), txt("metal", "Metal and stones")],
    problems: ["Battery", "Strap", "Glass", "Not running", "Broken link", "Stone loose", "Resize", "Polish", "Other"], accessories: ["Box", "Extra links", "Certificate"], missing: ["Stone", "Extra links"],
    conditions: ["Running", "Glass scratched", "Stone missing"], risks: ["Old metal may mark or break", "Water resistance is not promised after opening"], qc: ["Weight checked", "Stones tight", "Runs for a day", "Cleaned"] }),
  T({ key: "furniture", label: "Furniture", icon: "🪑", on: false, idLabel: "Tag no.", brandHint: "", modelHint: "3-seat sofa", fields: [txt("material", "Material")],
    problems: ["Broken leg", "Loose joint", "Fabric / foam", "Polish", "Hinge / lock", "Other"], accessories: ["Cushions", "Screws"], missing: ["Cushions", "Screws"], conditions: ["Scratches", "Stains", "Broken"], risks: ["Colour may not match exactly"], qc: ["Firm", "Finish checked", "Cleaned"] }),
  T({ key: "other", label: "Other", icon: "📦", modelHint: "What is it?", problems: ["Not working", "Broken", "Service", "Other"], accessories: ["Box", "Cable", "Cover"], missing: [], conditions: ["Works", "Damaged outside"], risks: APPLIANCE_RISKS, qc: ["Works", "Cleaned"] }),
];

const slug = (v: unknown) => String(v ?? "").toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_+|_+$/g, "").slice(0, 40);
const str = (v: unknown, max: number) => (typeof v === "string" ? v.trim().slice(0, max) : "");
const list = (v: unknown) => (Array.isArray(v) ? [...new Set(v.map((x) => String(x).trim().slice(0, 80)).filter(Boolean))].slice(0, 40) : undefined);

export function cleanFields(v: unknown): ItemField[] {
  const seen = new Set<string>(); const out: ItemField[] = [];
  for (const x of Array.isArray(v) ? v : []) {
    if (!x || typeof x !== "object") continue;
    const f = x as Partial<ItemField>; const label = str(f.label, 40), key = slug(f.key) || slug(label);
    if (!label || !key || seen.has(key)) continue;
    const choices = f.kind === "pick" ? list(f.choices) : undefined;
    const kind = choices?.length ? "pick" : f.kind === "number" ? "number" : "text";
    seen.add(key);
    out.push({ key, label, kind, ...(kind === "pick" ? { choices } : {}), ...(kind === "number" && str(f.unit, 12) ? { unit: str(f.unit, 12) } : {}) });
  }
  return out.slice(0, 10);
}

/** The stored item types, cleaned; nothing stored = null (the caller then builds them from the defaults). */
export function cleanItemTypes(v: unknown): RepairItemType[] | null {
  if (!Array.isArray(v) || !v.length) return null;
  const seen = new Set<string>(); const out: RepairItemType[] = [];
  for (const x of v.slice(0, 40)) {
    if (!x || typeof x !== "object") continue;
    const r = x as Partial<RepairItemType>; const key = slug(r.key) || slug(r.label);
    if (!key || seen.has(key)) continue;
    seen.add(key);
    const base = DEFAULT_ITEM_TYPES.find((t) => t.key === key);
    const own = Object.fromEntries(ITEM_LISTS.map((k) => [k, list(r[k])]).filter(([, l]) => l !== undefined)) as Partial<Record<ItemListKey, string[]>>;
    out.push({
      key, label: str(r.label, 40) || base?.label || key, icon: str(r.icon, 8) || base?.icon || "📦", on: r.on !== false,
      idLabel: str(r.idLabel, 40) || base?.idLabel || "Serial no.", idHint: str(r.idHint, 40), id2Label: str(r.id2Label, 40) || null,
      brandHint: str(r.brandHint, 40), modelHint: str(r.modelHint, 40), lock: r.lock === true, fields: cleanFields(r.fields), ...own,
    });
  }
  if (!out.length) return null;
  if (!out.some((t) => t.on)) out[0] = { ...out[0]!, on: true };
  return out;
}

/**
 * Before a shop saves its own list: the defaults, with what it had set already — device types added or hidden for used
 * devices, and the per-type chips of the old settings.
 */
export function defaultItemTypes(used: unknown, typeChips: Record<string, { problems?: string[]; accessories?: string[] }>): RepairItemType[] {
  const usedTypes = (Array.isArray(used) ? used : []).filter((t): t is { key: string; label?: string; icon?: string; hidden?: boolean; idLabel?: string; extraIdLabel?: string | null } => !!t && typeof t === "object" && typeof (t as { key?: unknown }).key === "string");
  const out = DEFAULT_ITEM_TYPES.map((t) => { const u = usedTypes.find((x) => x.key === t.key); return u ? { ...t, label: str(u.label, 40) || t.label, icon: str(u.icon, 8) || t.icon, on: u.hidden !== true } : t; });
  const extra = usedTypes.filter((u) => slug(u.key) && !out.some((t) => t.key === u.key))
    .map((u) => T({ key: slug(u.key), label: str(u.label, 40) || u.key, icon: str(u.icon, 8) || "📦", on: u.hidden !== true, idLabel: str(u.idLabel, 40) || "Serial no.", id2Label: str(u.extraIdLabel, 40) || null }));
  const all = [...out.slice(0, -1), ...extra, out[out.length - 1]!];
  return all.map((t) => { const c = typeChips[t.key]; return c ? { ...t, ...(c.problems?.length ? { problems: c.problems } : {}), ...(c.accessories?.length ? { accessories: c.accessories } : {}) } : t; });
}

/** A job's item type; a type the shop removed later falls back to the built-in one, then to "Other". */
export function itemTypeOf(types: RepairItemType[], key: string | null | undefined): RepairItemType {
  const k = key || "phone";
  return types.find((t) => t.key === k) ?? DEFAULT_ITEM_TYPES.find((t) => t.key === k) ?? types.find((t) => t.key === "other") ?? DEFAULT_ITEM_TYPES[DEFAULT_ITEM_TYPES.length - 1]!;
}

/** Only the type's own fields, as short text; numbers stay numbers. */
export function cleanDetails(t: RepairItemType, raw: Record<string, string | number | null | undefined> | null | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  for (const f of t.fields) {
    const v = String(raw?.[f.key] ?? "").trim().slice(0, 120);
    if (!v) continue;
    if (f.kind === "number") { const n = v.replace(/,/g, ""); if (/^\d{1,12}(\.\d{1,4})?$/.test(n)) out[f.key] = n; continue; }
    out[f.key] = v;
  }
  return out;
}

const pretty = (k: string) => k.charAt(0).toUpperCase() + k.slice(1).replace(/_/g, " ");
/** A job's numbers and extra fields with their labels, for the job page, the job card and the receipt. */
export function itemFacts(t: RepairItemType, j: { imei: string | null; imei2: string | null; itemDetails?: Record<string, string> | null }): Array<{ label: string; value: string; code: boolean }> {
  const d = j.itemDetails ?? {};
  const known = new Set(t.fields.map((f) => f.key));
  return [
    ...(j.imei ? [{ label: t.idLabel, value: j.imei, code: true }] : []),
    ...(j.imei2 ? [{ label: t.id2Label ?? "Second no.", value: j.imei2, code: true }] : []),
    ...t.fields.filter((f) => d[f.key]).map((f) => ({ label: f.label, value: `${f.kind === "number" ? Number(d[f.key]).toLocaleString("en-IN") : d[f.key]}${f.unit ? ` ${f.unit}` : ""}`, code: false })),
    ...Object.entries(d).filter(([k, v]) => v && !known.has(k)).map(([k, v]) => ({ label: pretty(k), value: String(v), code: false })),
  ];
}

/** Extra fields as text, one per line, for Settings: "Kilometres (km)", "Fuel level: Empty, ½, Full", "Engine no." */
export const fieldsText = (fields: ItemField[]) => fields.map((f) => (f.kind === "pick" ? `${f.label}: ${(f.choices ?? []).join(", ")}` : f.kind === "number" ? `${f.label} (${f.unit ?? "number"})` : f.label)).join("\n");
export function parseFields(text: string, was: ItemField[] = []): ItemField[] {
  return cleanFields(text.split("\n").map((l) => l.trim()).filter(Boolean).map((l) => {
    const pickM = /^([^:]+):\s*(.+)$/.exec(l), numM = /^(.+?)\s*\(([^()]*)\)$/.exec(l);
    const label = (pickM?.[1] ?? numM?.[1] ?? l).trim();
    const key = was.find((f) => f.label.toLowerCase() === label.toLowerCase())?.key ?? slug(label);
    if (pickM) return { key, label, kind: "pick", choices: pickM[2]!.split(",").map((c) => c.trim()).filter(Boolean) };
    return numM ? { key, label, kind: "number", unit: numM[2] === "number" ? "" : numM[2] } : { key, label, kind: "text" };
  }));
}
