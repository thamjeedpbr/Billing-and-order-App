import { z } from "zod";
import { barcodeWidth, pickBarcode } from "@/lib/barcode";
import { labelTemplateSchema, MIN_MODULE_MM, type LabelEl, type LabelTemplate } from "@/lib/labels";
import { textWidth } from "@/lib/text-width";

/**
 * Repair print layouts (modules/repair.md §Print layouts): a job card or a sticker the shop arranges itself — the paper in mm and
 * where each field goes. `placeLayout` is the ONE engine: the editor, the page print and the label printer all draw the
 * elements it returns, so they agree. Pure — no I/O.
 */
export const LAYOUT_KINDS = ["card", "sticker"] as const;
export type LayoutKind = (typeof LAYOUT_KINDS)[number];

// ---------- the fields: name in the editor, and a sample for it ----------
export const LAYOUT_FIELDS = {
  jobNo: ["Job number", "JOB-26-0041"], batchNo: ["Batch number", "RB-26-0007"], itemNo: ["Item number in the batch", "1 of 2"],
  received: ["Received date", "28 Dec 2026"], receivedTime: ["Received date and time", "28 Dec 2026, 11:20 am"], promised: ["Promised date", "30 Dec 2026"], promisedTime: ["Promised date and time", "30 Dec 2026, 5:00 pm"],
  tech: ["Technician", "Anil"], takenBy: ["Taken in by", "Meera"], priority: ["Priority", "Urgent"],
  customer: ["Customer name", "Fathima K"], mobile: ["Mobile", "+91 98470 00002"], mobileEnd: ["Mobile, last 4 digits", "..0002"], address: ["Customer address", "12 Beach Road, Kozhikode"],
  item: ["Brand and model", "Samsung Galaxy A54"], itemType: ["Item type", "Phone"], colour: ["Colour", "Black"], imei: ["IMEI / serial number", "356789104512345"], imei2: ["Second number", "356789104512352"], refNo: ["Company job card ref.", "4178823901"], details: ["Other item details", "Storage: 128 GB"],
  problem: ["Problem", "Battery, Back glass. Drains fast since last week"], handed: ["Handed in with", "SIM tray, Cover"], missing: ["Not handed in", "Charger"], condition: ["Condition", "Screen cracked: no, Powers on: yes"], risks: ["Customer accepts", "Data may be lost"], warranty: ["Warranty job", "Warranty"], ownWarranty: ["Customer's own warranty", "Under warranty, bill seen"], ownWarrantyTill: ["Customer's own warranty ends", "30 Jun 2027"], lock: ["Screen lock given", "Given (pin)"], pickup: ["Pickup address", "12 Beach Road, Kozhikode"], drop: ["Drop address", "4 Hill View, Kozhikode"],
  estimate: ["Estimate", "2,400.00"], advance: ["Advance paid", "500.00"], total: ["Bill so far", "2,400.00"], balance: ["Balance", "1,900.00"],
  shop: ["Shop name", "City Mobile Care"], branch: ["Branch", "Main shop"], shopPhone: ["Shop phone", "+91 495 000 0000"], shopAddress: ["Shop address", "Beach Road, Kozhikode"], terms: ["Job card terms", "Please bring this job card when you collect the item."],
} as const satisfies Record<string, readonly [string, string]>;
export type LayoutField = keyof typeof LAYOUT_FIELDS;
export const LAYOUT_FIELD_KEYS = Object.keys(LAYOUT_FIELDS) as LayoutField[];
export const LAYOUT_GROUPS: Array<{ title: string; fields: LayoutField[] }> = [
  { title: "Job", fields: ["jobNo", "batchNo", "itemNo", "received", "receivedTime", "promised", "promisedTime", "tech", "takenBy", "priority"] },
  { title: "Customer", fields: ["customer", "mobile", "mobileEnd", "address", "pickup", "drop"] },
  { title: "Item", fields: ["item", "itemType", "colour", "imei", "imei2", "refNo", "details", "problem", "handed", "missing", "condition", "risks", "warranty", "ownWarranty", "ownWarrantyTill", "lock"] },
  { title: "Money", fields: ["estimate", "advance", "total", "balance"] },
  { title: "Shop", fields: ["shop", "branch", "shopPhone", "shopAddress", "terms"] },
];
/** Things to place that are not a field. A signature is a picture, so it is for the job card only. */
export const LAYOUT_EXTRAS = { text: "Your own words", bar: "Barcode of the job number", qr: "QR of the job number", track: "QR to track the job", sign: "Customer signature", line: "Line", box: "Box" } as const;
export type LayoutExtra = keyof typeof LAYOUT_EXTRAS;

/** What one job prints. `track` = its tracking link, `sign` = the customer's signature picture ("" = none). */
export type LayoutValues = Record<LayoutField, string> & { track: string; sign: string };
export const sampleValues = (over: Partial<LayoutValues> = {}): LayoutValues => ({
  ...(Object.fromEntries(LAYOUT_FIELD_KEYS.map((k) => [k, LAYOUT_FIELDS[k][1]])) as Record<LayoutField, string>), track: "https://example.com/t/sample-tracking-link", sign: "", ...over,
});

// ---------- the design ----------
const r2 = (n: number) => Math.round(n * 100) / 100;
const mm = (min: number, max: number) => z.coerce.number().min(min, `At least ${min} mm`).max(max, `At most ${max} mm`).transform(r2);
export const layoutElSchema = z.object({
  id: z.string().min(1).max(20),
  k: z.enum(["field", "text", "bar", "qr", "track", "sign", "line", "box"]),
  f: z.enum(LAYOUT_FIELD_KEYS as [LayoutField, ...LayoutField[]]).nullable().default(null),
  /** the words of "Your own words" */
  t: z.string().max(600).default(""),
  x: mm(0, 600), y: mm(0, 600), w: mm(0.2, 600), h: mm(0.2, 600),
  pt: z.coerce.number().min(4, "Letters of at least 4 pt").max(96, "Letters of at most 96 pt").default(9),
  b: z.boolean().default(false),
  al: z.enum(["left", "center", "right"]).default("left"),
  /** words before the value ("Job no: "), printed only when there is a value */
  pre: z.string().max(60).default(""),
  /** too long for its box: smaller letters, more lines, or cut */
  fit: z.enum(["shrink", "wrap", "cut"]).default("shrink"),
}).refine((e) => e.k !== "field" || !!e.f, { message: "Pick a field", path: ["f"] });
export type LayoutEl = z.infer<typeof layoutElSchema>;
export const layoutDesignSchema = z.object({
  w: mm(15, 420), h: mm(8, 600),
  /** stickers: how many across the roll, the gaps, and the backing paper each side */
  across: z.coerce.number().int().min(1).max(6).default(1), gap: mm(0, 30).default(0), side: mm(0, 30).default(0),
  rollGap: mm(0, 20).default(2), mark: z.enum(["gap", "blackmark", "continuous"]).default("gap"),
  /** job card: moves the whole print, for a printer that lands a little off the printed form */
  nx: mm(-50, 50).default(0), ny: mm(-50, 50).default(0),
  els: z.array(layoutElSchema).max(100, "At most 100 things on one layout").default([]),
});
export type LayoutDesign = z.infer<typeof layoutDesignSchema>;

/** A sticker's paper as a label template, so it goes through the same pages and label printers as every other label. */
export const stickerTemplate = (d: LayoutDesign, name: string): LabelTemplate => labelTemplateSchema.parse({
  name: name.slice(0, 60), media: "roll", labelWMm: d.w, labelHMm: d.h, across: d.across, colGapMm: d.gap, leftMm: d.side, rollGapMm: d.rollGap, rollMark: d.mark, fields: [],
});
/** Why this design can't be saved for its kind, or null. */
export function designProblem(kind: LayoutKind, d: LayoutDesign): { message: string; field: string } | null {
  if (kind !== "sticker") return null;
  if (d.w > 210) return { message: "A sticker can be at most 210 mm wide", field: "w" };
  if (d.h > 297) return { message: "A sticker can be at most 297 mm high", field: "h" };
  if (d.els.some((e) => e.k === "sign")) return { message: "A signature can't print on a sticker. Take it off the sticker.", field: "els" };
  return null;
}

// ---------- words over lines ----------
/** Words over lines no wider than `max` (in letter sizes); a word longer than a line is split. */
export function wrapText(s: string, max: number, bold: boolean): string[] {
  const out: string[] = [];
  for (const para of s.split(/\r?\n/)) {
    let line = "";
    for (let word of para.split(/\s+/).filter(Boolean)) {
      if (line && textWidth(`${line} ${word}`, bold) <= max) { line = `${line} ${word}`; continue; }
      if (line) { out.push(line); line = ""; }
      while (textWidth(word, bold) > max && [...word].length > 1) {
        const ch = [...word]; let n = 1;
        while (n < ch.length && textWidth(ch.slice(0, n + 1).join(""), bold) <= max) n++;
        out.push(ch.slice(0, n).join("")); word = ch.slice(n).join("");
      }
      line = word;
    }
    if (line) out.push(line);
  }
  return out;
}

// ---------- the engine ----------
export type LayoutPlaced = LabelEl | { kind: "image"; xMm: number; yMm: number; wMm: number; hMm: number; url: string };
const PT = 0.3528, LINE = 1.15, RULE = 0.3;
/** letters shrink to this much of their size, then the rest is cut */
const MIN_SHRINK = 0.6;
/** The words of a "next line" box: smaller letters once the lines don't fit its height, then cut. */
function wrapFit(words: string, e: LayoutEl, full: number) {
  for (let k = 1; ; k = Math.max(MIN_SHRINK, k - 0.05)) {
    const size = full * k, lines = wrapText(words, (e.w * 0.97) / size, e.b), room = Math.max(1, Math.floor(e.h / (size * LINE) + 0.02));
    if (lines.length <= room) return { size, lines, cut: false };
    if (k > MIN_SHRINK) continue;
    lines.length = room; lines[room - 1] = `${lines[room - 1]!.replace(/[\s.,]+$/, "")}...`;
    return { size, lines, cut: true };
  }
}
const wordsOf = (e: LayoutEl, v: LayoutValues) => { const value = (e.k === "text" ? e.t : v[e.f!]).trim(); return value && (e.k === "field" ? e.pre : "") + value; };
/** Does part of this text not print? "Cut it off" is the shop's own choice, so it does not count. */
function losesWords(e: LayoutEl, v: LayoutValues): boolean {
  if ((e.k !== "field" && e.k !== "text") || e.fit === "cut") return false;
  const words = wordsOf(e, v), full = Math.min(e.pt * PT, e.h / LINE);
  if (!words) return false;
  return e.fit === "wrap" ? wrapFit(words, e, full).cut : textWidth(words.replace(/\s+/g, " "), e.b) * full * MIN_SHRINK > e.w;
}

export const elName = (e: Pick<LayoutEl, "k" | "f">) => (e.k === "field" ? LAYOUT_FIELDS[e.f!][0] : LAYOUT_EXTRAS[e.k]);
const codeOf = (e: LayoutEl, v: LayoutValues) => (e.k === "track" ? v.track : v.jobNo);
const isCode = (e: LayoutEl) => e.k === "bar" || e.k === "qr" || e.k === "track";

/** One thing on the layout as printable elements; nothing when the job has no value for it. */
export function placeEl(e: LayoutEl, v: LayoutValues): LayoutPlaced[] {
  const box = { xMm: e.x, yMm: e.y, wMm: e.w, hMm: e.h };
  if (e.k === "line") return [{ kind: "rule", ...box }];
  if (e.k === "box") {
    const t = Math.min(RULE, e.w, e.h);
    return [{ kind: "rule", ...box, hMm: t }, { kind: "rule", ...box, yMm: r2(e.y + e.h - t), hMm: t }, { kind: "rule", ...box, wMm: t }, { kind: "rule", ...box, xMm: r2(e.x + e.w - t), wMm: t }];
  }
  if (e.k === "sign") return v.sign ? [{ kind: "image", ...box, url: v.sign }] : [];
  if (isCode(e)) {
    const b = pickBarcode(e.k === "bar" ? "C128" : "QR", codeOf(e, v));
    if (!b.value) return [];
    const side = Math.min(e.w, e.h);
    const at = b.type === "QR" ? { xMm: r2(e.x + (e.w - side) / 2), yMm: r2(e.y + (e.h - side) / 2), wMm: side, hMm: side } : box;
    return [{ kind: "bar", ...at, type: b.type, value: b.value, modules: barcodeWidth(b) }];
  }
  const words = wordsOf(e, v);
  if (!words) return [];
  let size = Math.min(e.pt * PT, e.h / LINE);
  const line = (text: string, i: number): LabelEl => ({ kind: "text", xMm: e.x, yMm: r2(e.y + i * size * LINE), wMm: e.w, hMm: r2(size), text, bold: e.b, ...(e.al === "center" ? {} : { align: e.al }) });
  if (e.fit === "wrap") {
    const fit = wrapFit(words, e, size);
    size = fit.size;
    return fit.lines.map(line);
  }
  const one = words.replace(/\s+/g, " ");
  if (e.fit === "shrink") { const need = textWidth(one, e.b) * size; if (need > e.w * 0.97) size *= Math.max(MIN_SHRINK, (e.w * 0.97) / need); }
  return [line(one, 0)];
}
export const placeLayout = (d: LayoutDesign, v: LayoutValues): LayoutPlaced[] => d.els.flatMap((e) => placeEl(e, v));
/** The same for a sticker: only what a label printer can print. */
export const placeSticker = (d: LayoutDesign, v: LayoutValues): LabelEl[] => placeLayout(d, v).filter((e): e is LabelEl => e.kind !== "image");

/** What would go wrong on paper, in words for the editor and the print page. */
export function layoutWarnings(d: LayoutDesign, v: LayoutValues): string[] {
  const out = new Set<string>();
  for (const e of d.els) {
    if (e.x + e.w > d.w + 0.05 || e.y + e.h > d.h + 0.05) out.add(`${elName(e)} goes past the edge of the paper`);
    if (losesWords(e, v)) out.add(`${elName(e)} is too long for its space, so the end is cut off. Make its box bigger or the letters smaller.`);
    if (!isCode(e)) continue;
    const p = placeEl(e, v)[0];
    if (p?.kind !== "bar") continue;
    const min = p.modules * MIN_MODULE_MM;
    if (p.wMm < min - 0.01) out.add(p.type === "QR" ? `${elName(e)} is too small to scan. Make it at least ${Math.ceil(min)} mm.` : `The barcode is too narrow to scan well. Make it at least ${Math.ceil(min)} mm wide, or use a QR code.`);
  }
  // Boxes and lines are meant to go around or under things; two pieces of text or a code must not share a space.
  const solid = d.els.filter((e) => e.k !== "box" && e.k !== "line");
  solid.forEach((a, i) => { for (const b of solid.slice(i + 1)) if (Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x) > 0.5 && Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y) > 0.5) out.add(`${elName(a)} and ${elName(b)} are on top of each other`); });
  return [...out];
}

// ---------- ready layouts to start from ----------
const el = (id: string, k: LayoutEl["k"], f: LayoutField | null, x: number, y: number, w: number, h: number, o: Partial<LayoutEl> = {}): LayoutEl => layoutElSchema.parse({ id, k, f, x, y, w, h, ...o });
const design = (p: Partial<LayoutDesign>) => layoutDesignSchema.parse(p);
const cardRow = (id: string, f: LayoutField, label: string, x: number, y: number, w: number): LayoutEl[] => [el(`${id}l`, "text", null, x, y, 24, 5, { t: label, pt: 9 }), el(id, "field", f, x + 25, y, w - 25, 5, { pt: 10, b: true })];
export const LAYOUT_STARTERS: Record<string, { kind: LayoutKind; name: string; hint: string; design: LayoutDesign }> = {
  "sticker-barcode": { kind: "sticker", name: "Sticker with barcode", hint: "50 × 30 mm: job number, barcode, customer, model, problem", design: design({ w: 50, h: 30, els: [
    el("a", "field", "jobNo", 2, 1.5, 27, 5, { pt: 12, b: true }), el("b", "field", "received", 30, 2, 18, 3.5, { pt: 7, al: "right" }), el("c", "bar", null, 1, 7, 48, 8.5),
    el("d", "field", "customer", 2, 16.5, 46, 4, { pt: 9 }), el("e", "field", "item", 2, 20.5, 46, 4, { pt: 9, b: true }), el("f", "field", "problem", 2, 24.7, 46, 4.6, { pt: 7, fit: "wrap" }) ] }) },
  "sticker-qr": { kind: "sticker", name: "Sticker with QR", hint: "50 × 25 mm: QR on the left, words beside it", design: design({ w: 50, h: 25, els: [
    el("a", "qr", null, 1.5, 3.5, 18, 18), el("b", "field", "jobNo", 21, 2, 27.5, 5, { pt: 12, b: true }), el("c", "field", "customer", 21, 7.5, 27.5, 4, { pt: 8 }), el("d", "field", "item", 21, 11.5, 27.5, 4, { pt: 8, b: true }),
    el("e", "field", "problem", 21, 15.5, 27.5, 5, { pt: 7, fit: "wrap" }), el("f", "field", "received", 21, 20.7, 27.5, 3.5, { pt: 7, pre: "In " }) ] }) },
  "card-form": { kind: "card", name: "My printed form", hint: "An empty A4 page: add a picture of your form and place the fields on it", design: design({ w: 210, h: 297 }) },
  "card-a5": { kind: "card", name: "Job card A5", hint: "A ready A5 job card on plain paper, to change as you like", design: design({ w: 148, h: 210, els: [
    el("shop", "field", "shop", 8, 8, 80, 8, { pt: 18, b: true }), el("sa", "field", "shopAddress", 8, 17, 80, 9, { pt: 9, fit: "wrap" }), el("sp", "field", "shopPhone", 8, 26.5, 80, 4.5, { pt: 9 }),
    el("no", "field", "jobNo", 90, 8, 50, 8, { pt: 18, b: true, al: "right" }), el("bar", "bar", null, 90, 17, 50, 11), el("l1", "line", null, 8, 33, 132, 0.4),
    ...cardRow("cu", "customer", "Customer", 8, 37, 80), ...cardRow("mo", "mobile", "Mobile", 8, 43, 80), ...cardRow("re", "received", "Received", 92, 37, 48), ...cardRow("pr", "promised", "Promised", 92, 43, 48),
    ...cardRow("tc", "tech", "Technician", 8, 49, 80), el("py", "field", "priority", 92, 49, 48, 5, { pt: 10, b: true, pre: "Priority: " }), el("l2", "line", null, 8, 56, 132, 0.2),
    ...cardRow("it", "item", "Item", 8, 59, 80), ...cardRow("co", "colour", "Colour", 92, 59, 48), ...cardRow("im", "imei", "IMEI / serial", 8, 65, 68), ...cardRow("i2", "imei2", "IMEI 2", 78, 65, 62),
    ...cardRow("ha", "handed", "Handed in", 8, 71, 68), ...cardRow("mi", "missing", "Not handed in", 78, 71, 62), ...cardRow("cn", "condition", "Condition", 8, 77, 132), ...cardRow("ri", "risks", "Customer accepts", 8, 83, 132),
    el("rf", "field", "refNo", 8, 89, 68, 5, { pt: 10, b: true, pre: "Company job card ref.: " }), el("lk", "field", "lock", 78, 89, 62, 5, { pt: 10, b: true, pre: "Lock: " }),
    el("ow", "field", "ownWarranty", 8, 95, 84, 5, { pt: 10, b: true }), el("ot", "field", "ownWarrantyTill", 94, 95, 46, 5, { pt: 10, b: true, pre: "Warranty till " }),
    el("pl", "text", null, 8, 102, 60, 5, { t: "Problem", pt: 9 }), el("pb", "box", null, 8, 107, 132, 30), el("p", "field", "problem", 10, 109, 128, 26, { pt: 11, fit: "wrap" }),
    ...cardRow("es", "estimate", "Estimate", 8, 141, 60), ...cardRow("ad", "advance", "Advance paid", 8, 147, 60), ...cardRow("ba", "balance", "Balance", 8, 153, 60), el("tr", "track", null, 116, 140, 24, 24), el("tl", "text", null, 116, 164, 24, 4, { t: "Scan to track", pt: 7, al: "center" }),
    el("te", "field", "terms", 8, 169, 132, 18, { pt: 8, fit: "wrap" }), el("si", "sign", null, 95, 188, 45, 13), el("sl", "line", null, 95, 201.5, 45, 0.2), el("st", "text", null, 95, 202.5, 45, 4, { t: "Customer signature", pt: 8, al: "center" }) ] }) },
};
export type StarterKey = string;
/** Common papers offered in the editor. */
export const PAPER_SIZES: Record<LayoutKind, Array<{ w: number; h: number; name: string }>> = {
  card: [{ w: 210, h: 297, name: "A4" }, { w: 148, h: 210, name: "A5" }, { w: 210, h: 148, name: "A5 sideways" }, { w: 105, h: 148, name: "A6" }, { w: 80, h: 200, name: "80 mm roll" }],
  sticker: [[38, 25], [50, 25], [50, 30], [58, 40], [75, 50], [100, 50]].map(([w, h]) => ({ w: w!, h: h!, name: "" })),
};

/** `?t=L12` on the sticker page: layout 12 (a plain number is a label template). */
export const layoutParam = (id: number) => `L${id}`;
export const layoutIdOf = (t: string | null | undefined) => { const m = /^L(\d{1,15})$/.exec(t ?? ""); return m ? Number(m[1]) : null; };
