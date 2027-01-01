import { z } from "zod";
import type { LabelContent, LabelTemplate, SavedLabelTemplate } from "@/lib/labels";

/**
 * Labels other modules print on the shop's label templates (modules/products.md §Labels › Other labels): the used-phone
 * price tag (used-devices.md §3) and the repair job sticker (repair.md §2). Each has its own lines — built here — and is
 * placed by the labels engine (lib/labels.ts `layoutContent`), so it prints on a sheet, a roll, or a TSPL / ZPL label
 * printer exactly like a product label. Which template each uses is a setting (Settings › Labels,
 * `businesses.settings.labelUses`). Pure — no I/O.
 */
export const LABEL_USES = ["usedTag", "repairSticker"] as const;
export type LabelUse = (typeof LABEL_USES)[number];
export const LABEL_USE_NAME: Record<LabelUse, string> = { usedTag: "Used device price tag", repairSticker: "Repair job sticker" };

/** null = automatic (the default template, a roll one first); "builtin" = the fixed layout from before templates; a number = that template. */
export type LabelUseChoice = number | "builtin" | null;
export type LabelUses = Record<LabelUse, LabelUseChoice>;
const choice = z.preprocess((v) => (v === "" || v === undefined ? null : v === "builtin" ? v : Number(v)), z.union([z.literal("builtin"), z.number().int().positive(), z.null()]));
export const labelUsesSchema = z.object({ usedTag: choice.default(null), repairSticker: choice.default(null) });

export function labelUsesOf(settings: unknown): LabelUses {
  const raw = settings && typeof settings === "object" ? (settings as Record<string, unknown>).labelUses : null;
  const r = labelUsesSchema.safeParse(raw ?? {});
  return r.success ? r.data : { usedTag: null, repairSticker: null };
}

/**
 * The template a use prints on, or null for the built-in layout. `override` is the print page's `?t=` (a template id,
 * or "builtin"). Automatic: the default template when it is a roll, else the first roll template, else the default;
 * a shop with no templates keeps the built-in layout.
 */
export function templateForUse(list: SavedLabelTemplate[], choice: LabelUseChoice, override?: string | null): SavedLabelTemplate | null {
  if (override === "builtin") return null;
  const asked = override ? list.find((t) => t.id === Number(override)) : undefined;
  if (asked) return asked;
  if (choice === "builtin") return null;
  const chosen = typeof choice === "number" ? list.find((t) => t.id === choice) : undefined;
  if (chosen) return chosen;
  const def = list.find((t) => t.isDefault) ?? list[0];
  if (!def) return null;
  return def.media === "roll" ? def : list.find((t) => t.media === "roll") ?? def;
}

const join = (parts: Array<string | null | undefined | false>, sep: string) => parts.filter((p): p is string => !!p && !!p.trim()).join(sep);

// ---------- used phone price tag ----------
export type UsedTagData = {
  shop: string; model: string; storage: string | null; ram: string | null; colour: string | null;
  /** e.g. "A" and its name "Like new" */
  grade: string | null; gradeName: string | null; battery: number | null;
  imei: string; /** the asking price, already formatted with the currency sign; null = not priced */ price: string | null;
  /** the buy's number (UD-25-0012) */ udNo: string | null; warrantyDays: number;
};

/**
 * Model, storage / colour, grade, asking price, the IMEI as a Code 128 barcode (the POS finds the phone by scanning it)
 * with its digits, and the UD no. A label under 35 mm tall drops the shop name and warranty line and puts the grade
 * beside the storage. Separators are plain ASCII so a label printer's own font prints them.
 */
export function usedTagContent(d: UsedTagData, t: Pick<LabelTemplate, "labelHMm">): LabelContent {
  const compact = t.labelHMm < 35;
  const specs = join([d.storage, d.ram ? `${d.ram} RAM` : null, d.colour], ", ");
  const grade = d.grade ? join([`Grade ${d.grade}`, d.gradeName && d.gradeName !== d.grade ? d.gradeName : null, d.battery != null ? `Battery ${d.battery}%` : null], " - ") : "";
  const rows: LabelContent["rows"] = [];
  if (!compact) rows.push({ line: { text: d.shop, size: "S", bold: false } });
  rows.push({ line: { text: d.model, size: "M", bold: true } });
  if (compact) rows.push({ line: { text: join([specs, d.grade ? `Grade ${d.grade}` : null], " - "), size: "S", bold: false } });
  else rows.push({ line: { text: specs, size: "S", bold: false } }, { line: { text: grade, size: "S", bold: false } });
  if (d.price) rows.push({ line: { text: d.price, size: "L", bold: true } });
  rows.push({ bar: { want: "C128", code: d.imei } });
  if (d.udNo) rows.push({ line: { text: d.udNo, size: "S", bold: false } });
  if (!compact && d.warrantyDays > 0) rows.push({ line: { text: `${d.warrantyDays} days checking warranty`, size: "S", bold: false } });
  return { rows, showCodeText: true };
}

// ---------- repair job sticker ----------
export type StickerData = {
  jobNo: string; customer: string | null; /** the customer's mobile; null for an internal job */ mobile: string | null;
  device: string; problem: string | null; /** the words typed beside the picked problem */ note?: string | null; /** formatted dates */ received: string; promised: string | null; warranty: boolean;
};

/** The last four digits of a mobile ("..3210"): enough to match the bag to the customer, without the whole number. */
export const mobileTail = (m: string | null | undefined) => { const d = (m ?? "").replace(/\D/g, ""); return d.length >= 4 ? `..${d.slice(-4)}` : ""; };

/** The picked problems and the typed description as one line of words: "Battery, Display. Drains fast". */
export const problemText = (problems: string[], description: string | null | undefined) => [problems.join(", "), description?.trim()].filter(Boolean).join(". ");

/**
 * Job no. (large), customer and the mobile's last digits, device, problem, received / promised date, and a QR of the
 * job no. (scan it into the repairs search) — on the left, the lines beside it, on a label wider than it is tall.
 */
export function repairStickerContent(d: StickerData): LabelContent {
  return {
    qrSide: true,
    rows: [
      { bar: { want: "QR", code: d.jobNo } },
      { line: { text: d.jobNo, size: "L", bold: true } },
      { line: { text: join([d.customer, mobileTail(d.mobile)], " "), size: "S", bold: false } },
      { line: { text: d.device, size: "S", bold: true } },
      { line: { text: d.problem ?? "", size: "S", bold: false } },
      ...(d.note ? [{ line: { text: d.note, size: "S" as const, bold: false } }] : []),
      { line: { text: join([`In ${d.received}`, d.promised ? `Due ${d.promised}` : null, d.warranty ? "Warranty" : null], " - "), size: "S", bold: false } },
    ],
  };
}
