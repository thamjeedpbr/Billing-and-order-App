/**
 * The built-in templates (docs/33 §2): what each is for, its paper, the document kinds it prints, its defaults over
 * the base settings, and the keys its country locks. A company picks one per document kind (print_assignments) and
 * may save its own settings over it (print_templates); `countryPack` is what a business prints with until it chooses.
 */
import type { ComponentType } from "react";
import type { DocKind, Paper } from "@/lib/print/doc";
import type { Lock, SectionKey, TemplateDefaults } from "@/lib/print/settings";
import type { TemplateProps } from "./page";
import { A4Standard, A4_STANDARD_SECTIONS } from "./a4-standard";
import { A4Saudi, A4_SAUDI_REQUIRED, A4_SAUDI_SECTIONS } from "./a4-saudi";
import { A4SaudiGrid, A4_SAUDI_GRID_REQUIRED, A4_SAUDI_GRID_SECTIONS } from "./a4-saudi-grid";
import { A4Uae, A4_UAE_REQUIRED, A4_UAE_SECTIONS } from "./a4-uae";
import { A4India, A4_INDIA_REQUIRED, A4_INDIA_SECTIONS } from "./a4-india";
import { A4Minimal, A4_MINIMAL_SECTIONS } from "./a4-minimal";
import { T80Standard, T80_STANDARD_SECTIONS } from "./t80-standard";
import { T80Saudi, T80SaudiTop, T80_SAUDI_REQUIRED, T80_SAUDI_SECTIONS } from "./t80-saudi";
import { T80India, T80_INDIA_SECTIONS } from "./t80-india";
import { T80Market, T80_MARKET_AE_REQUIRED, T80_MARKET_IN_REQUIRED, T80_MARKET_SA_REQUIRED, T80_MARKET_SECTIONS } from "./t80-market";
import { BOTTOM_LAYOUT } from "@/components/print/blocks/a4";

/** Kinds that carry lines and totals (invoices, notes, orders) — the templates here print these. */
export const COMMERCIAL_KINDS: DocKind[] = ["sale_invoice", "pos_bill", "credit_note", "debit_note", "advance_invoice", "quotation", "sales_order", "delivery_note", "purchase_order", "goods_received", "purchase_return"];
const SALES_TAX: DocKind[] = ["sale_invoice", "pos_bill", "credit_note", "debit_note", "advance_invoice"];

export type TemplateDef = {
  name: string;
  description: string;
  paper: Paper;
  /** the country this template is made for (a badge; any business may still pick it) */
  country?: "SA" | "AE" | "IN";
  kinds: DocKind[];
  defaults: TemplateDefaults;
  locks: Lock[];
  /** its sections in its own order: what Layout lets the company drag and hide */
  sections: readonly SectionKey[];
  /** sections the country needs: they print even when hidden */
  required?: readonly SectionKey[];
  Component: ComponentType<TemplateProps>;
};

/** The ruled e-invoice's look: black rules, grey label cells, payments beside the totals. */
const SAUDI_GRID = {
  dateFormat: "yyyy-mm-dd", columns: { sku: true }, footer: { signature: false }, qr: { size: "large" },
  style: { accent: "#000000", ink: "#222222", muted: "#555555", line: "#999999", headBg: "#f2f2f2", margin: 8 },
  layout: { join: ["totals"], widths: { "sec:payments": 43, "sec:totals": 57 } },
} as const satisfies TemplateDefaults;

export const TEMPLATES = {
  "a4.standard": { name: "Standard", description: "Clean A4 for any country and document; QR bottom-left.", paper: "a4", kinds: COMMERCIAL_KINDS, defaults: { layout: BOTTOM_LAYOUT }, locks: [], sections: A4_STANDARD_SECTIONS, Component: A4Standard },
  "a4.saudi": {
    name: "Saudi · boxed bilingual", description: "ZATCA tax and simplified invoice, credit and debit note; every field boxed in English and Arabic.", paper: "a4", country: "SA",
    kinds: [...SALES_TAX, "quotation"],
    defaults: { style: { language: "bilingual" }, totals: { words: "both" }, party: { nationalAddress: true }, qr: { size: "large" }, layout: { join: ["qr", "totals"], stack: ["notes"] } },
    locks: [
      { key: "party.showTaxNo", value: true, reason: "ZATCA: a tax invoice shows the buyer's VAT number" },
      { key: "header.showTaxNo", value: true, reason: "ZATCA: the seller's VAT number is on every invoice" },
      { key: "qr.kind", value: "auto", reason: "ZATCA: the QR is required on every invoice and note" },
    ],
    sections: A4_SAUDI_SECTIONS, required: A4_SAUDI_REQUIRED,
    Component: A4Saudi,
  },
  // the plain ruled e-invoice (docs/34): one layout, English with Arabic or Arabic alone
  "a4.saudi-grid": {
    name: "Saudi · ruled e-invoice", description: "Black and grey grid in English and Arabic: unit price, discount, VAT % and VAT per line, payments beside totals, and a bank · QR · address box at the foot.", paper: "a4", country: "SA",
    kinds: [...SALES_TAX, "quotation"], defaults: { ...SAUDI_GRID, totals: { words: "both" } },
    locks: [
      { key: "style.language", value: "bilingual", reason: "This template's language; ZATCA needs Arabic on every invoice" },
      { key: "party.showTaxNo", value: true, reason: "ZATCA: a tax invoice shows the buyer's VAT number" },
      { key: "header.showTaxNo", value: true, reason: "ZATCA: the seller's VAT number is on every invoice" },
      { key: "qr.kind", value: "auto", reason: "ZATCA: the QR is required on every invoice and note" },
    ],
    sections: A4_SAUDI_GRID_SECTIONS, required: A4_SAUDI_GRID_REQUIRED,
    Component: A4SaudiGrid,
  },
  "a4.saudi-grid-ar": {
    name: "Saudi · ruled e-invoice, Arabic", description: "The ruled e-invoice in Arabic alone, right to left; items by their Arabic name.", paper: "a4", country: "SA",
    kinds: [...SALES_TAX, "quotation"], defaults: { ...SAUDI_GRID, totals: { words: "ar" } },
    locks: [
      { key: "style.language", value: "ar", reason: "This template's language; ZATCA needs Arabic on every invoice" },
      { key: "party.showTaxNo", value: true, reason: "ZATCA: a tax invoice shows the buyer's VAT number" },
      { key: "header.showTaxNo", value: true, reason: "ZATCA: the seller's VAT number is on every invoice" },
      { key: "qr.kind", value: "auto", reason: "ZATCA: the QR is required on every invoice and note" },
    ],
    sections: A4_SAUDI_GRID_SECTIONS, required: A4_SAUDI_GRID_REQUIRED,
    Component: A4SaudiGrid,
  },
  "a4.uae": {
    name: "UAE · FTA tax invoice", description: "Supplier and customer TRN up front, VAT per line, VAT total in AED.", paper: "a4", country: "AE",
    kinds: COMMERCIAL_KINDS, defaults: { layout: BOTTOM_LAYOUT },
    locks: [
      { key: "header.showTaxNo", value: true, reason: "FTA: a tax invoice shows the supplier's TRN" },
      { key: "columns.taxPerLine", value: true, reason: "FTA: VAT rate and amount on every line" },
    ],
    sections: A4_UAE_SECTIONS, required: A4_UAE_REQUIRED,
    Component: A4Uae,
  },
  "a4.india": {
    name: "India · GST tax invoice", description: "GSTIN and state, place of supply, HSN, CGST + SGST or IGST, HSN summary, IRN; original / duplicate copies.", paper: "a4", country: "IN",
    kinds: COMMERCIAL_KINDS, defaults: { layout: BOTTOM_LAYOUT },
    locks: [
      { key: "columns.hsn", value: true, reason: "GST: HSN / SAC is required on a tax invoice" },
      { key: "party.showTaxNo", value: true, reason: "GST: the recipient's GSTIN when registered" },
    ],
    sections: A4_INDIA_SECTIONS, required: A4_INDIA_REQUIRED,
    Component: A4India,
  },
  "a4.minimal": { name: "Minimal · letterhead", description: "Your letterhead and light lines, for quotations, delivery notes and receipts.", paper: "a4", kinds: COMMERCIAL_KINDS, defaults: { columns: { taxPerLine: false }, totals: { taxSummary: false }, layout: BOTTOM_LAYOUT }, locks: [], sections: A4_MINIMAL_SECTIONS, Component: A4Minimal },
  "t80.standard": { name: "Standard 80 / 58 mm", description: "The counter bill; QR bottom-centre. Pick 58 mm under Style.", paper: "thermal", kinds: COMMERCIAL_KINDS, defaults: { style: { font: "mono" } }, locks: [], sections: T80_STANDARD_SECTIONS, Component: T80Standard },
  "t80.saudi": {
    name: "Saudi 80 mm · bilingual", description: "Simplified tax invoice / credit note: standard header with VAT and CR no., English and Arabic rows, boxed total, large QR.", paper: "thermal", country: "SA",
    kinds: SALES_TAX, defaults: { style: { language: "bilingual", font: "sans" } }, sections: T80_SAUDI_SECTIONS, required: T80_SAUDI_REQUIRED,
    locks: [{ key: "qr.kind", value: "auto", reason: "ZATCA: the QR is required on every simplified invoice" }],
    Component: T80Saudi,
  },
  "t80.saudi-top": {
    name: "Saudi 80 mm · title on top", description: "Simplified tax invoice / credit note with the heading in English and Arabic on one line at the top, then name, address, VAT and CR no. — as most Saudi shops print it.", paper: "thermal", country: "SA",
    kinds: SALES_TAX, defaults: { style: { language: "bilingual", font: "sans" } }, sections: T80_SAUDI_SECTIONS, required: T80_SAUDI_REQUIRED,
    locks: [{ key: "qr.kind", value: "auto", reason: "ZATCA: the QR is required on every simplified invoice" }],
    Component: T80SaudiTop,
  },
  "t80.india": {
    name: "India GST 80 mm", description: "HSN per line, CGST / SGST summary, Bill of supply when no GST.", paper: "thermal", country: "IN",
    kinds: COMMERCIAL_KINDS, defaults: { style: { font: "mono" } }, locks: [{ key: "columns.hsn", value: true, reason: "GST: HSN / SAC on a tax invoice" }],
    sections: T80_INDIA_SECTIONS, required: ["title"],
    Component: T80India,
  },
  // the supermarket receipt (docs/34): one layout, three countries' defaults and locks
  "t80.market-india": {
    name: "India · supermarket 80 mm", description: "Numbered lines with code, qty × MRP, GST % and HSN; GST table by rate (CGST / SGST); payments side by side.", paper: "thermal", country: "IN",
    kinds: COMMERCIAL_KINDS, defaults: { style: { font: "sans" }, columns: { sku: true } },
    locks: [{ key: "columns.hsn", value: true, reason: "GST: HSN / SAC on a tax invoice" }],
    sections: T80_MARKET_SECTIONS, required: T80_MARKET_IN_REQUIRED,
    Component: T80Market,
  },
  "t80.market-saudi": {
    name: "Saudi · supermarket 80 mm", description: "The supermarket layout in English and Arabic: VAT and CR no., VAT table by rate, ZATCA QR.", paper: "thermal", country: "SA",
    kinds: SALES_TAX, defaults: { style: { language: "bilingual", font: "sans" }, columns: { sku: true }, qr: { size: "large" } },
    locks: [{ key: "qr.kind", value: "auto", reason: "ZATCA: the QR is required on every simplified invoice" }],
    sections: T80_MARKET_SECTIONS, required: T80_MARKET_SA_REQUIRED,
    Component: T80Market,
  },
  "t80.market-uae": {
    name: "UAE · supermarket 80 mm", description: "The supermarket layout with the TRN, VAT 5% per line and a VAT table; English and Arabic.", paper: "thermal", country: "AE",
    kinds: COMMERCIAL_KINDS, defaults: { style: { language: "bilingual", font: "sans" }, columns: { sku: true } },
    locks: [{ key: "header.showTaxNo", value: true, reason: "FTA: a tax invoice shows the supplier's TRN" }],
    sections: T80_MARKET_SECTIONS, required: T80_MARKET_AE_REQUIRED,
    Component: T80Market,
  },
} as const satisfies Record<string, TemplateDef>;

export type TemplateKey = keyof typeof TEMPLATES;
export const TEMPLATE_KEYS = Object.keys(TEMPLATES) as TemplateKey[];
export const isTemplateKey = (k: unknown): k is TemplateKey => typeof k === "string" && k in TEMPLATES;
export const templateDef = (k: TemplateKey): TemplateDef => TEMPLATES[k];

/** Standard fallback for a paper. */
export const fallbackFor = (paper: Paper): TemplateKey => (paper === "a4" ? "a4.standard" : "t80.standard");

/** The country pack (docs/33 §4.4): the template a document kind prints with when the company chose none. */
export function countryPack(country: string, kind: DocKind, paper: Paper): TemplateKey {
  const tax = SALES_TAX.includes(kind);
  if (paper === "thermal") {
    if (country === "SA" && tax) return "t80.saudi";
    if (country === "IN" && tax) return "t80.india";
    return "t80.standard";
  }
  if (kind === "quotation" || kind === "delivery_note" || kind === "payment_receipt") return "a4.minimal";
  if (country === "SA" && tax) return "a4.saudi";
  if (country === "AE") return "a4.uae";
  if (country === "IN") return "a4.india";
  return "a4.standard";
}

/** A key that prints this kind on this paper, else the standard one. */
export function usable(key: TemplateKey | null | undefined, kind: DocKind, paper: Paper): TemplateKey {
  if (key) {
    const d = templateDef(key);
    if (d.paper === paper && d.kinds.includes(kind)) return key;
  }
  return fallbackFor(paper);
}
