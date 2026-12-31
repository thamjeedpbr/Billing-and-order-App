import { normaliseSerial, isValidImei } from "@/lib/serials";
import { readPrice, tidyName } from "@/lib/repair-price-shape";
import type { RepairItemType } from "@/lib/services/repair-items";

/**
 * Repair jobs from Excel (modules/repair.md §Import from Excel). Pure: the screens read the file with it, the server
 * checks customers and numbers (services/repair-import.ts). One row = one item; a customer's items are the rows with
 * the same mobile number.
 */

/** The most items one batch (one customer, one visit) holds: New job, the import and the AI connector. */
export const BATCH_MAX = 50;
/** The most rows read from one file. */
export const IMPORT_MAX = 500;

export type RepairField = "name" | "countryCode" | "mobile" | "deviceType" | "brand" | "model" | "imei" | "imei2" | "colour" | "problems" | "description" | "accessoriesIn" | "estimate" | "refNo" | "notes";
type FieldDef = { key: RepairField; label: string; customer?: true; aliases: string[]; width: number };
/** In the order of the ready-made file. `aliases`: other headings that mean the same. */
export const REPAIR_FIELDS: FieldDef[] = [
  { key: "name", label: "Customer name", customer: true, width: 22, aliases: ["customer", "name", "client", "client name", "party", "party name", "contact name", "owner"] },
  { key: "countryCode", label: "Country code", customer: true, width: 13, aliases: ["code", "dial code", "dialling code", "dialing code", "country", "isd", "isd code", "std code"] },
  { key: "mobile", label: "Mobile", customer: true, width: 16, aliases: ["mobile number", "mobile no", "phone", "phone number", "phone no", "contact", "contact number", "contact no", "customer mobile", "customer phone", "whatsapp", "whatsapp number", "whatsapp no", "number"] },
  { key: "deviceType", label: "Kind of item", width: 14, aliases: ["item type", "type", "kind", "category", "item", "device type", "product type"] },
  { key: "brand", label: "Brand", width: 14, aliases: ["make", "company", "manufacturer", "brand name"] },
  { key: "model", label: "Model", width: 20, aliases: ["device", "model name", "model no", "model number", "product", "product name", "device name", "device model", "item name"] },
  { key: "imei", label: "IMEI / serial no.", width: 20, aliases: ["imei", "imei 1", "imei1", "imei no", "imei number", "serial", "serial no", "serial number", "sn", "s n", "imei serial", "registration no", "reg no", "vehicle no", "vehicle number"] },
  { key: "imei2", label: "Second number", width: 20, aliases: ["imei 2", "imei2", "second imei", "service tag", "chassis no", "vin"] },
  { key: "colour", label: "Colour", width: 12, aliases: ["color"] },
  { key: "problems", label: "What's wrong", width: 26, aliases: ["problem", "problems", "issue", "issues", "fault", "faults", "complaint", "complaints", "defect"] },
  { key: "description", label: "Description", width: 28, aliases: ["problem description", "details", "remarks", "remark"] },
  { key: "accessoriesIn", label: "Handed in with", width: 20, aliases: ["accessories", "received with", "accessories received"] },
  { key: "estimate", label: "Estimated cost", width: 14, aliases: ["estimate", "cost", "price", "amount", "charge", "charges", "estimated price", "estimated amount"] },
  { key: "refNo", label: "Job card ref.", width: 20, aliases: ["job card ref no", "job card reference", "job card no", "job card number", "ref", "ref no", "reference", "reference no", "reference number", "samsung job card ref", "samsung job card", "samsung ref"] },
  { key: "notes", label: "Comment", width: 20, aliases: ["staff note", "note", "notes", "internal note", "comments"] },
];
/** The columns this shop has: `refLabel` = what it calls the other company's job number, "" = it doesn't use that box. */
export const repairFields = (refLabel?: string): FieldDef[] => (refLabel === "" ? REPAIR_FIELDS.filter((f) => f.key !== "refNo") : REPAIR_FIELDS.map((f) => (f.key === "refNo" && refLabel ? { ...f, label: refLabel, aliases: [f.label, ...f.aliases] } : f)));
const MAX: Partial<Record<RepairField, number>> = { name: 120, brand: 80, model: 120, imei: 40, imei2: 40, colour: 40, refNo: 60, description: 2000, notes: 2000 };
const norm = (v: string) => v.toLowerCase().replace(/[’']/g, "").replace(/[^\p{L}\p{N}]+/gu, " ").trim();

export type ColumnMap = Partial<Record<RepairField, number>>;
/** Which column holds what, from the headings: a field's own name first, then the other names it goes by. */
export function matchColumns(header: string[], types: Pick<RepairItemType, "idLabel" | "id2Label">[] = [], refLabel?: string): ColumnMap {
  const heads = header.map(norm), out: ColumnMap = {}, used = new Set<number>();
  const take = (key: RepairField, names: string[]) => {
    if (out[key] != null) return;
    for (const n of names.map(norm)) { const i = heads.findIndex((h, at) => h !== "" && h === n && !used.has(at)); if (i >= 0) { out[key] = i; used.add(i); return; } }
  };
  const fields = repairFields(refLabel);
  for (const f of fields) take(f.key, [f.label]);
  // the shop's own words for the number ("Registration no.")
  take("imei", types.map((t) => t.idLabel)); take("imei2", types.flatMap((t) => (t.id2Label ? [t.id2Label] : [])));
  for (const f of fields) take(f.key, f.aliases);
  return out;
}

/**
 * The table without what stands above the headings (a title, empty lines). `top` = the row Excel shows for the heading.
 * The headings are the first row with two known names, else the first row with anything in it.
 */
export function findHeading(rows: string[][], types: Pick<RepairItemType, "idLabel" | "id2Label">[] = [], refLabel?: string): { table: string[][]; top: number } {
  const filled = (r: string[]) => r.some((c) => c.trim() !== "");
  const named = rows.slice(0, 20).findIndex((r) => Object.keys(matchColumns(r, types, refLabel)).length >= 2), at = named >= 0 ? named : rows.findIndex(filled);
  if (at < 0) return { table: [], top: 1 };
  let end = rows.length; while (end > at + 1 && !filled(rows[end - 1]!)) end--;
  return { table: rows.slice(at, end), top: at + 1 };
}

/**
 * A number kept as text: Excel writes long ones as 3.56789012345678E+14. null = it was shortened and digits are lost.
 */
export function wholeNumber(v: string): string | null {
  const t = v.trim().replace(/^'/, "");
  const e = /^(\d(?:[.,]\d+)?)e\+?(\d{1,2})$/i.exec(t);
  if (e) {
    const digits = e[1]!.replace(/[.,]/, ""), zeros = Number(e[2]) - (digits.length - 1);
    return digits.length < 9 || zeros < 0 ? null : digits + "0".repeat(zeros);
  }
  return t.replace(/^(\d+)\.0+$/, "$1");
}

const words = (v: string, known: string[]) => {
  const out: string[] = [];
  for (const w of v.split(/[,;|\n]+/).map(tidyName).filter(Boolean)) {
    const as = known.find((k) => k.toLowerCase() === w.toLowerCase()) ?? w;
    if (!out.some((x) => x.toLowerCase() === as.toLowerCase())) out.push(as);
  }
  return out;
};
/** Words people write for a kind of item, beside the shop's own name for it. */
const KIND_WORDS: Record<string, string[]> = {
  phone: ["mobile", "mobile phone", "smartphone", "cell phone", "handset"], tablet: ["tab", "ipad"], laptop: ["notebook", "macbook"], desktop: ["pc", "computer", "cpu"],
  watch: ["smartwatch", "watch"], tv: ["television"], vehicle: ["car", "van", "vehicle"], two_wheeler: ["bike", "scooter", "motorcycle", "motorbike", "two wheeler"], appliance: ["appliance"], ac: ["ac", "air con"],
};
export function kindOf<T extends Pick<RepairItemType, "key" | "label" | "on">>(types: T[], typed: string): T | undefined {
  const on = types.filter((t) => t.on), k = norm(typed);
  return on.find((t) => norm(t.label) === k || norm(t.key) === k) ?? on.find((t) => KIND_WORDS[t.key]?.includes(k));
}

export type ImportItem = { deviceType: string; brand: string; model: string; imei: string; imei2: string; colour: string; problems: string[]; description: string; accessoriesIn: string[]; estimate: string; refNo: string; notes: string };
export type ImportLine = {
  /** the row number Excel shows */ row: number;
  item: ImportItem; customer: { name: string; countryCode: string; mobile: string };
  /** stops the row */ problems: string[];
  /** worth a look, the row still goes in */ notes: string[];
};
/** What the reader needs of Settings › Repair: the kinds of item and the words offered for each. */
export type ImportWords = { types: Array<Pick<RepairItemType, "key" | "label" | "on" | "idLabel" | "id2Label"> & { problems: string[]; accessories: string[] }>; /** what the shop calls the other company's job number, "" = not used */ refLabel?: string };

/** The file's rows → items. `table[0]` is the heading. A row with no customer belongs to the customer above it. */
export function readRepairRows(table: string[][], map: ColumnMap, w: ImportWords, opts: { customers: boolean; /** the row of the heading */ top?: number }): ImportLine[] {
  const first = w.types.find((t) => t.on) ?? w.types[0]!;
  const label = (k: RepairField) => repairFields(w.refLabel || undefined).find((f) => f.key === k)!.label;
  const seen = new Map<string, number>(); const out: ImportLine[] = [];
  let above: { row: number; customer: ImportLine["customer"] } | null = null;
  for (const [i, r] of table.slice(1).entries()) {
    const row = i + 1 + (opts.top ?? 1), problems: string[] = [], notes: string[] = [];
    const cell = (k: RepairField) => { const at = map[k]; return at == null ? "" : (r[at] ?? "").trim(); };
    const text = (k: RepairField) => { const v = k === "description" || k === "notes" ? cell(k) : tidyName(cell(k)), max = MAX[k]!; if (v.length > max) problems.push(`${label(k)} is too long (${max} letters at most)`); return v; };
    const number = (k: RepairField) => { const v = wholeNumber(cell(k)); if (v == null) problems.push(`Excel shortened the ${label(k)} (${cell(k)}). Set the column to Text and type it again`); return v ?? ""; };
    if (![...Object.keys(map)].some((k) => cell(k as RepairField))) continue;

    const typed = cell("deviceType"), kind = typed ? kindOf(w.types, typed) : first;
    if (!kind) problems.push(`"${typed}" is not a kind of item in Settings › Repair`);
    const type = kind ?? first;
    let imei = number("imei"), imei2 = number("imei2");
    const refNo = tidyName(number("refNo"));
    const two = /^(\d{15})\s*[/,;\s]\s*(\d{15})$/.exec(imei); // both IMEIs in one cell
    if (two) { imei = two[1]!; imei2 ||= two[2]!; }
    for (const [k, v] of [["imei", imei], ["imei2", imei2], ["refNo", refNo]] as const) if (v.length > MAX[k]!) problems.push(`${label(k)} is too long`);
    const price = readPrice(cell("estimate"));
    if (!price.ok) problems.push(`"${cell("estimate")}" is not an amount`);
    const item: ImportItem = {
      deviceType: type.key, brand: text("brand"), model: text("model"), imei, imei2, colour: text("colour"),
      problems: words(cell("problems"), type.problems), description: text("description"), accessoriesIn: words(cell("accessoriesIn"), type.accessories),
      estimate: price.ok ? price.value : "", refNo, notes: text("notes"),
    };
    if ([...item.problems, ...item.accessoriesIn].some((x) => x.length > 80)) problems.push("Write long text in Description: a problem or accessory is 80 letters at most");
    if (item.problems.length > 40 || item.accessoriesIn.length > 40) problems.push("Too many problems or accessories in one row");
    if (!item.brand && !item.model && !item.imei && !item.problems.length && !item.description) problems.push("Nothing about the item: fill the brand, model, number or what's wrong");
    const no = normaliseSerial(imei);
    if (no) {
      const before = seen.get(no);
      if (before) problems.push(`Same number as row ${before}`); else seen.set(no, row);
      if (type.key === "phone" && /^\d{15}$/.test(no) && !isValidImei(no)) notes.push("Check the IMEI, a digit looks wrong");
    }

    let customer = { name: text("name"), countryCode: number("countryCode"), mobile: number("mobile") };
    if (opts.customers) {
      if (customer.name || customer.mobile) above = { row, customer };
      else if (above) { customer = above.customer; notes.push(`No customer in this row, taken from row ${above.row}`); }
    } else customer = { name: "", countryCode: "", mobile: "" };
    out.push({ row, item, customer, problems, notes });
  }
  return out;
}

/** The ready-made file: the headings with two example customers, and a sheet with the words the shop uses. */
export function templateSheets(w: ImportWords, opts: { customers: boolean; dialCode: string; phoneExample: string }) {
  const fields = repairFields(w.refLabel).filter((f) => opts.customers || !f.customer), types = w.types.filter((t) => t.on);
  const kind = types.find((t) => t.key === "phone") ?? types[0]!, p = (i: number) => kind.problems[i] ?? "";
  const other = opts.phoneExample.replace(/\d$/, (d) => String((Number(d) + 1) % 10));
  const rows: Array<Partial<Record<RepairField, string>>> = [
    { name: "Rahul", countryCode: `+${opts.dialCode}`, mobile: opts.phoneExample, deviceType: kind.label, brand: "Samsung", model: "Galaxy A15", imei: "356789012345672", colour: "Black", problems: [p(0), p(1)].filter(Boolean).join(", "), description: "Fell on the floor", accessoriesIn: kind.accessories[0] ?? "", estimate: "1500" },
    { name: "Rahul", countryCode: `+${opts.dialCode}`, mobile: opts.phoneExample, deviceType: kind.label, brand: "Apple", model: "iPhone 13", imei: "353456789012348", colour: "Blue", problems: p(1), estimate: "2500" },
    { name: "City Mobiles", countryCode: `+${opts.dialCode}`, mobile: other, deviceType: kind.label, brand: "Xiaomi", model: "Redmi Note 12", imei: "861234567890127", problems: p(2) },
  ];
  const deep = Math.max(...types.map((t) => t.problems.length), 1);
  return [
    { sheet: "Repairs", widths: fields.map((f) => f.width), rows: [fields.map((f) => f.label), ...rows.slice(0, opts.customers ? 3 : 2).map((r) => fields.map((f) => r[f.key] ?? ""))] },
    // the heading of each column is a kind of item, under it what can be wrong with it
    { sheet: "Kinds and problems", widths: types.map(() => 20), rows: [types.map((t) => t.label), ...Array.from({ length: deep }, (_, i) => types.map((t) => t.problems[i] ?? ""))] },
  ];
}
/** Every row of the ready-made file still there: someone uploaded the examples. */
export const isExample = (l: ImportLine) => ["356789012345672", "353456789012348", "861234567890127"].includes(l.item.imei) && ["Galaxy A15", "iPhone 13", "Redmi Note 12"].includes(l.item.model);
